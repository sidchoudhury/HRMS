// Front Desk shared UI: settings/scope hook, QR code rendering, QR / barcode scanning (camera or USB wedge scanner),
// searchable employee picker, photo / document capture, private file preview, status badges and print helpers.
import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { Camera, FileUp, QrCode as QrIcon, ScanLine, Search, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi } from '../lib/ctx.tsx';
import { Badge, Button, Modal } from './ui.tsx';
import type { FdSettings } from '../../shared/frontDesk.ts';

export interface FdMeta {
  settings: FdSettings; scope: { mode: string; all: boolean; branches: string[]; create: boolean; edit: boolean; approve: boolean; export: boolean; configure: boolean };
  branches: { id: string; code: string; name: string }[]; me: { name: string; employee_id: string | null }; is_employee: boolean;
}
/** Front desk settings (masters, switches) and the caller's scope; `null` while loading */
export function useFdMeta(): FdMeta | null { return useApi<FdMeta>('/front-desk/meta').data ?? null; }

export const newIdemKey = (): string => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export function StatusBadge({ status, labels }: { status?: string | null; labels: Record<string, string> }) {
  return <Badge status={status ?? ''} label={labels[status ?? ''] ?? status ?? '—'} />;
}

/** QR code drawn locally (no external service). The value is an opaque FD:<kind>:<token> string. */
export function QrCode({ value, size = 128, label }: { value: string; size?: number; label?: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => { let live = true; QRCode.toDataURL(value, { margin: 1, width: size * 2, errorCorrectionLevel: 'M' }).then((u) => { if (live) setSrc(u); }, () => setSrc('')); return () => { live = false; }; }, [value, size]);
  return src ? <img src={src} width={size} height={size} alt={label ?? 'QR code'} className="rounded bg-white p-1" /> : <span style={{ width: size, height: size }} className="inline-block animate-pulse rounded bg-slate-200" />;
}

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
/** Camera scanner: uses the browser BarcodeDetector (QR and 1D barcodes) when available, otherwise decodes QR codes with jsQR.
 *  A USB / Bluetooth barcode scanner works without this dialog: it types into the search box and presses Enter. */
export function ScanDialog({ open, onClose, onResult, title = 'Scan QR code or barcode' }: { open: boolean; onClose: () => void; onResult: (text: string) => void; title?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | null = null, live = true, timer = 0;
    const W = window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector };
    const det: Detector | null = W.BarcodeDetector ? new W.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'itf', 'codabar'] }) : null;
    const canvas = document.createElement('canvas');
    const tick = async () => {
      const v = video.current;
      if (!live || !v || !v.videoWidth) { timer = window.setTimeout(tick, 250); return; }
      try {
        let text = '';
        if (det) text = (await det.detect(v))[0]?.rawValue ?? '';
        else {
          canvas.width = v.videoWidth; canvas.height = v.videoHeight;
          const g = canvas.getContext('2d', { willReadFrequently: true })!; g.drawImage(v, 0, 0);
          text = jsQR(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data ?? '';
        }
        if (text && live) { live = false; onResult(text.trim()); onClose(); return; }
      } catch { /* keep scanning */ }
      timer = window.setTimeout(tick, 200);
    };
    (async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('The camera needs a secure (https) connection. Type the number or use a USB scanner instead.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (!live) { stream.getTracks().forEach((t) => t.stop()); return; }
        if (video.current) { video.current.srcObject = stream; await video.current.play().catch(() => {}); }
        setErr(''); tick();
      } catch (e) {
        const n = (e as { name?: string }).name;
        setErr(n === 'NotAllowedError' ? 'Camera permission was denied. Allow the camera in the browser settings, or type the number instead.'
          : n === 'NotFoundError' ? 'No camera was found on this device. Type the number or use a USB scanner.' : (e as Error).message || 'The camera could not be started.');
      }
    })();
    return () => { live = false; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open={open} onClose={onClose} title={title} subtitle="Hold the code steady in front of the camera." size="sm">
      {err ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{err}</p>
        : <div className="relative overflow-hidden rounded-xl bg-black"><video ref={video} muted playsInline className="aspect-[4/3] w-full object-cover" /><div className="pointer-events-none absolute inset-8 rounded-lg border-2 border-emerald-400/80" /></div>}
    </Modal>
  );
}

/** Text box for pass / receipt / AWB numbers with a camera-scan button. Enter submits (works with keyboard-wedge scanners). */
export function ScanInput({ onSubmit, placeholder = 'Scan or type a pass number', label = 'Pass number', busy, autoFocus }: { onSubmit: (text: string) => void; placeholder?: string; label?: string; busy?: boolean; autoFocus?: boolean }) {
  const [v, setV] = useState('');
  const [scan, setScan] = useState(false);
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSubmit(v.trim()); }}>
      <input aria-label={label} className="input" placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} autoFocus={autoFocus} />
      <Button type="button" variant="secondary" icon={ScanLine} onClick={() => setScan(true)} aria-label="Scan with camera">Scan</Button>
      <Button type="submit" icon={Search} loading={busy}>Verify</Button>
      <ScanDialog open={scan} onClose={() => setScan(false)} onResult={(t) => { setV(t); onSubmit(t); }} />
    </form>
  );
}

export interface EmpOpt { id: string; code: string; name: string; designation: string | null; department: string | null; branch_id: string; branch_name: string | null; photo_id: string | null }
/** Searchable employee picker limited to the operator's front desk branches (name, code and department only). */
export function EmployeePicker({ value, onChange, branch, label = 'Employee', required, disabled }: { value: EmpOpt | null; onChange: (e: EmpOpt | null) => void; branch?: string; label?: string; required?: boolean; disabled?: boolean }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<EmpOpt[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    if (!open) return;
    const n = ++seq.current;
    const t = setTimeout(() => { api.get<EmpOpt[]>('/front-desk/employees', { q, ...(branch ? { branch } : {}) }).then((r) => { if (n === seq.current) setOpts(r); }, () => { if (n === seq.current) setOpts([]); }); }, 180);
    return () => clearTimeout(t);
  }, [q, open, branch]);
  if (value) return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-700">
      <span className="min-w-0 text-sm"><span className="font-semibold">{value.name}</span> <span className="muted">· {value.code}{value.department ? ` · ${value.department}` : ''}</span></span>
      {!disabled && <button type="button" aria-label={`Clear ${label}`} className="muted hover:text-rose-600" onClick={() => onChange(null)}><X className="size-4" /></button>}
    </div>
  );
  return (
    <div className="relative">
      <input aria-label={label} required={required} disabled={disabled} className="input" placeholder="Search name, employee ID or department" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && (
        <div role="listbox" className="absolute z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
          {!opts.length ? <p className="muted p-2 text-xs">No matching employee in your branches.</p> : opts.map((o) => (
            <button type="button" role="option" aria-selected="false" key={o.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(o); setQ(''); setOpen(false); }}
              className="block w-full rounded-lg px-2.5 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800">
              <span className="font-semibold">{o.name}</span> <span className="muted">· {o.code}</span><span className="muted block text-xs">{[o.designation, o.department, o.branch_name].filter(Boolean).join(' · ')}</span>
            </button>))}
        </div>
      )}
    </div>
  );
}

const readFile = (f: File): Promise<string> => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
async function shrinkImage(dataUrl: string, maxSide = 1024): Promise<string> {
  const img = new Image(); img.src = dataUrl; await img.decode();
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}
/** Photo (camera or upload) or document (image / PDF upload) field that yields a data: URL, with preview. */
export function CaptureField({ value, onChange, label, pdf = false, camera = true, required }: { value: string | null; onChange: (v: string | null) => void; label: string; pdf?: boolean; camera?: boolean; required?: boolean }) {
  const [cam, setCam] = useState(false);
  const [err, setErr] = useState('');
  const pick = async (f?: File | null) => {
    if (!f) return; setErr('');
    if (f.size > 8e6) { setErr('The file is larger than 8 MB.'); return; }
    try { const d = await readFile(f); onChange(f.type === 'application/pdf' ? d : await shrinkImage(d)); } catch { setErr('The file could not be read.'); }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {value ? (value.startsWith('data:application/pdf') ? <span className="rounded-lg bg-slate-100 px-2 py-1 text-xs dark:bg-slate-800">PDF attached</span> : <img src={value} alt={label} className="size-16 rounded-lg object-cover" />) : null}
        {camera && <Button type="button" size="sm" variant="secondary" icon={Camera} onClick={() => setCam(true)}>{value ? 'Retake' : 'Camera'}</Button>}
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"><FileUp className="size-4" />Upload<input type="file" className="sr-only" aria-label={`Upload ${label}`} accept={pdf ? 'image/*,application/pdf' : 'image/*'} onChange={(e) => pick(e.target.files?.[0])} /></label>
        {value && <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>Remove</Button>}
        {required && !value && <span className="text-xs text-amber-600">Required</span>}
      </div>
      {err && <p role="alert" className="mt-1 text-xs text-rose-600">{err}</p>}
      <SimpleCamera open={cam} onClose={() => setCam(false)} onShot={(d) => { onChange(d); setCam(false); }} title={label} />
    </div>
  );
}
export function SimpleCamera({ open, onClose, onShot, title }: { open: boolean; onClose: () => void; onShot: (dataUrl: string) => void; title: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [err, setErr] = useState('');
  const stop = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; }, []);
  useEffect(() => {
    if (!open) { stop(); return; }
    (async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(''), { name: 'Insecure' });
        stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
        if (video.current) { video.current.srcObject = stream.current; await video.current.play().catch(() => {}); }
        setErr('');
      } catch (e) {
        const n = (e as { name?: string }).name;
        setErr(n === 'NotAllowedError' ? 'Camera permission was denied. Use Upload instead, or allow the camera in the browser settings.' : n === 'NotFoundError' ? 'No camera found. Use Upload instead.' : 'The camera is not available here. Use Upload instead.');
      }
    })();
    return stop;
  }, [open, stop]);
  const take = () => {
    const v = video.current; if (!v?.videoWidth) return;
    const k = Math.min(1, 900 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    stop(); onShot(c.toDataURL('image/jpeg', 0.82));
  };
  return (
    <Modal open={open} onClose={() => { stop(); onClose(); }} title={title} size="sm" footer={!err && <Button icon={Camera} onClick={take}>Capture</Button>}>
      {err ? <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">{err}</p>
        : <video ref={video} muted playsInline className="aspect-[4/3] w-full rounded-xl bg-black object-cover" />}
    </Modal>
  );
}

/** Private front desk attachment fetched with the session token */
export function FdFile({ kind, id, field, alt, className = 'size-16 rounded-lg', link }: { kind: string; id: string; field: string; alt: string; className?: string; link?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [type, setType] = useState('');
  useEffect(() => {
    let live = true, u = '';
    api.blob(`/front-desk/files/${kind}/${id}/${field}`).then((b) => { if (live) { u = URL.createObjectURL(b); setType(b.type); setUrl(u); } }, () => {});
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [kind, id, field]);
  if (!url) return <span className={`inline-block animate-pulse bg-slate-200 dark:bg-slate-700 ${className}`} />;
  if (type === 'application/pdf' || link) return <a href={url} target="_blank" rel="noreferrer" className="text-sm font-semibold text-emerald-700 underline dark:text-emerald-400">Open {alt}</a>;
  return <img src={url} alt={alt} className={`${field.startsWith("signature") ? "object-contain" : "object-cover"} ${className}`} />;
}

/** Opens a print window with the given HTML body (passes, labels, receipts). Uses only local content. */
export function printHtml(title: string, body: string, pageCss = '@page { size: A4; margin: 12mm }'): void {
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) { alert('Allow pop-ups for this site to print.'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title.replace(/</g, '')}</title><style>${pageCss}
    body{font-family:system-ui,Segoe UI,Arial,sans-serif;color:#0f172a;margin:0} .muted{color:#64748b} table{border-collapse:collapse;width:100%} td,th{border:1px solid #cbd5e1;padding:4px 6px;font-size:11px;text-align:left}
    </style></head><body>${body}<script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`);
  w.document.close();
}
export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const qrDataUrl = (value: string, size = 160): Promise<string> => QRCode.toDataURL(value, { margin: 1, width: size, errorCorrectionLevel: 'M' });

export function ModuleOff({ name }: { name: string }) {
  return <div className="card p-8 text-center"><QrIcon className="mx-auto mb-2 size-8 text-slate-400" /><p className="font-semibold">{name} is switched off</p><p className="muted text-sm">An administrator can switch it on in Front Desk → Settings.</p></div>;
}
