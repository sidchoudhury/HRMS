// Camera capture and profile-photo editing, shared by desktop, tablet and the mobile app.
// The camera only runs while this screen is open and visible, after the person presses a button; it is stopped as soon
// as the screen closes. Nothing is captured in the background.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, RefreshCcw, RotateCcw, RotateCw, SwitchCamera, Upload, Trash2, Check, X, ZoomIn } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useToast } from '../lib/ctx.tsx';
import { fileToBitmap, renderSquare, fit, jpeg, thumbOf } from '../lib/image.ts';
import type { View } from '../lib/image.ts';
import { Button, Modal } from './ui.tsx';
import { AuthImg } from './AuthImg.tsx';

export interface Capture { data: string; thumb: string; token: string; source: 'camera' }

function cameraError(e: unknown): string {
  const n = (e as DOMException)?.name;
  if (!window.isSecureContext) return 'The camera only works on a secure (https) connection.';
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser cannot use the camera.';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera permission was denied. Allow the camera for this site in your browser or phone settings, then try again.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera was found on this device.';
  if (n === 'NotReadableError' || n === 'AbortError') return 'The camera is being used by another app, or it could not be started.';
  return (e as Error)?.message || 'The camera could not be started.';
}

const EXCEPTIONS = ['Camera permission denied', 'No camera on this device', 'Camera not working', 'Poor network: photo could not be sent'];

/**
 * Live camera capture. `purpose` is sent to the server, which returns a one-time capture token that must accompany the
 * photo. `onUnavailable` (attendance) lets the person continue without a photo by giving a reason; `onSkip` is offered
 * when a photo is optional.
 */
export function CameraCapture({ open, onClose, purpose, employeeId, title = 'Take a photo', subtitle, facing = 'user', maxSide = 720, onCapture, onUnavailable, onSkip, busy }: {
  open: boolean; onClose: () => void; purpose: 'punch_in' | 'punch_out' | 'profile'; employeeId?: string | null; title?: string; subtitle?: string;
  facing?: 'user' | 'environment'; maxSide?: number; onCapture: (c: Capture) => void; onUnavailable?: (reason: string) => void; onSkip?: () => void; busy?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [face, setFace] = useState(facing);
  const [state, setState] = useState<'starting' | 'live' | 'shot' | 'error'>('starting');
  const [err, setErr] = useState('');
  const [shot, setShot] = useState<{ data: string; thumb: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [cams, setCams] = useState(0);
  const [why, setWhy] = useState('');
  const [askWhy, setAskWhy] = useState(false);

  const stop = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; }, []);
  const start = useCallback(async (f: 'user' | 'environment') => {
    stop(); setState('starting'); setErr('');
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('');
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: f, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
      stream.current = s;
      if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => {}); }
      setCams((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length);
      setState('live');
    } catch (e) { setErr(cameraError(e)); setState('error'); }
  }, [stop]);

  useEffect(() => {
    if (!open) { stop(); return; }
    setShot(null); setAskWhy(false); setWhy(''); setFace(facing); setToken(null);
    let live = true;
    api.post<{ token: string }>('/photos/capture-token', { purpose, ...(employeeId ? { employee_id: employeeId } : {}) })
      .then((t) => { if (live) setToken(t.token); }, (e) => { if (live) { setErr(e.message); setState('error'); } });
    start(facing);
    const hide = () => { if (document.hidden) stop(); };   // never keep the camera on in a hidden tab
    document.addEventListener('visibilitychange', hide);
    return () => { live = false; stop(); document.removeEventListener('visibilitychange', hide); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const take = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const k = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
    const g = c.getContext('2d')!;
    g.save();
    if (face === 'user') { g.translate(c.width, 0); g.scale(-1, 1); }   // keep the selfie as the person saw it in the preview
    g.drawImage(v, 0, 0, c.width, c.height);
    g.restore();
    setShot({ data: jpeg(c, 0.8), thumb: thumbOf(c, 128) });
    setState('shot');
    stop();
  };
  const switchCam = () => { const f = face === 'user' ? 'environment' : 'user'; setFace(f); start(f); };

  return (
    <Modal open={open} onClose={() => { stop(); onClose(); }} title={title} subtitle={subtitle} size="md"
      footer={
        state === 'shot' ? <><Button variant="secondary" icon={RefreshCcw} onClick={() => { setShot(null); start(face); }}>Retake</Button>
          <Button icon={Check} loading={busy} disabled={!token} onClick={() => shot && token && onCapture({ ...shot, token, source: 'camera' })}>Use this photo</Button></>
        : <><Button variant="secondary" onClick={() => { stop(); onClose(); }}>Cancel</Button>
          {onSkip && <Button variant="secondary" onClick={() => { stop(); onSkip(); }}>Continue without photo</Button>}
          {state === 'live' && <Button icon={Camera} onClick={take}>Capture</Button>}</>
      }>
      <div className="space-y-3">
        <div className="relative mx-auto aspect-[4/3] w-full overflow-hidden rounded-2xl bg-slate-900">
          <video ref={video} playsInline muted autoPlay aria-label="Live camera preview"
            className={`h-full w-full object-cover ${face === 'user' ? '-scale-x-100' : ''} ${state === 'live' ? '' : 'hidden'}`} />
          {state === 'shot' && shot && <img src={shot.data} alt="Captured photo" className="h-full w-full object-cover" />}
          {state === 'starting' && <p className="absolute inset-0 flex items-center justify-center text-sm text-slate-300">Starting the camera… allow camera access if your browser asks.</p>}
          {state === 'error' && <p role="alert" className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-amber-200">{err}</p>}
          {state === 'live' && <span className="absolute top-2 left-2 flex items-center gap-1.5 rounded-full bg-rose-600/90 px-2 py-0.5 text-[11px] font-bold text-white"><span className="size-1.5 animate-pulse rounded-full bg-white" />Camera on</span>}
          {state === 'live' && cams > 1 && <button type="button" onClick={switchCam} aria-label="Switch camera" className="absolute right-2 bottom-2 rounded-full bg-black/50 p-2.5 text-white"><SwitchCamera className="size-5" /></button>}
        </div>
        {onUnavailable && state !== 'shot' && (
          askWhy || state === 'error' ? (
            <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
              <p className="font-semibold text-amber-900 dark:text-amber-200">Can't take a photo? Continue with a reason. Your manager will review it.</p>
              <div className="flex flex-wrap gap-1.5">{EXCEPTIONS.map((x) => <button key={x} type="button" onClick={() => setWhy(x)} className={`rounded-full border px-2.5 py-1 text-xs ${why === x ? 'border-amber-600 bg-amber-600 text-white' : 'border-amber-300 dark:border-amber-500/40'}`}>{x}</button>)}</div>
              <input aria-label="Reason" className="input" placeholder="Reason" maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} />
              <Button size="sm" variant="secondary" loading={busy} disabled={!why.trim()} onClick={() => { stop(); onUnavailable(why.trim()); }}>Continue without photo</Button>
            </div>
          ) : <button type="button" className="text-xs font-semibold text-slate-500 underline" onClick={() => setAskWhy(true)}>Camera not working?</button>
        )}
        <p className="muted text-[11px]">The photo is taken only when you press Capture, and is stored privately with this record. The server records the time.</p>
      </div>
    </Modal>
  );
}

/** Profile photo: upload or camera, then crop (drag), zoom and rotate, preview, save, replace or remove. */
export function ProfilePhotoModal({ open, onClose, employeeId, name, currentPhoto, onSaved }: { open: boolean; onClose: () => void; employeeId: string; name?: string; currentPhoto?: string | null; onSaved?: (photoId: string | null) => void }) {
  const { reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const [src, setSrc] = useState<(ImageBitmap | HTMLCanvasElement) | null>(null);
  const [source, setSource] = useState<'upload' | 'camera'>('upload');
  const [token, setToken] = useState<string | null>(null);
  const [cam, setCam] = useState(false);
  const [v, setV] = useState<View>({ zoom: 1, x: 0, y: 0, rotate: 0 });
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const PREVIEW = 280;

  useEffect(() => { if (!open) { setSrc(null); setV({ zoom: 1, x: 0, y: 0, rotate: 0 }); setToken(null); } }, [open]);
  useEffect(() => {
    if (!src || !canvas.current) return;
    const c = renderSquare(src as any, v, PREVIEW);
    const g = canvas.current.getContext('2d')!;
    g.clearRect(0, 0, PREVIEW, PREVIEW); g.drawImage(c, 0, 0);
  }, [src, v]);

  const pick = async (f?: File) => {
    if (!f) return;
    try { setSrc(await fileToBitmap(f)); setSource('upload'); setToken(null); setV({ zoom: 1, x: 0, y: 0, rotate: 0 }); } catch (e) { fail(e); }
  };
  const save = async () => {
    if (!src) return;
    setBusy(true);
    try {
      const k = 512 / PREVIEW;
      const out = renderSquare(src as any, { ...v, x: v.x * k, y: v.y * k }, 512);
      const r = await api.put<{ photo_id: string }>(`/employees/${employeeId}/photo`, { data: jpeg(out, 0.85), thumb: thumbOf(out, 128), source, token });
      await reloadMeta();
      toast('Profile photo saved.');
      onSaved?.(r.photo_id); onClose();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!confirm('Remove this profile photo?')) return;
    setBusy(true);
    try { await api.del(`/employees/${employeeId}/photo`); await reloadMeta(); toast('Profile photo removed.'); onSaved?.(null); onClose(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const img = (data: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = data; });

  return (
    <>
      <Modal open={open && !cam} onClose={onClose} title="Profile photo" subtitle={name ? `${name} · shown in the directory, org chart and approvals` : undefined} size="md"
        footer={<>
          {currentPhoto && !src && <Button variant="danger" icon={Trash2} loading={busy} onClick={remove}>Remove photo</Button>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {src && <Button icon={Check} loading={busy} onClick={save}>Save photo</Button>}
        </>}>
        {!src ? (
          <div className="space-y-4">
            {currentPhoto && <div className="flex justify-center"><AuthImg id={currentPhoto} size="full" className="size-40 rounded-full" alt="Current profile photo" /></div>}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 p-5 text-sm font-semibold hover:border-emerald-500 dark:border-slate-700">
                <Upload className="size-6 text-emerald-600" />{currentPhoto ? 'Replace from device' : 'Upload from device'}
                <span className="muted text-[11px] font-normal">JPEG, PNG or WebP</span>
                <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Choose photo file" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              <button type="button" onClick={() => setCam(true)} className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 p-5 text-sm font-semibold hover:border-emerald-500 dark:border-slate-700">
                <Camera className="size-6 text-emerald-600" />Take a photo<span className="muted text-[11px] font-normal">Front or rear camera</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="muted text-center text-xs">Drag to position · zoom and rotate · the circle shows what others see</p>
            <div className="relative mx-auto touch-none overflow-hidden rounded-xl select-none" style={{ width: PREVIEW, height: PREVIEW }}
              onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y }; }}
              onPointerMove={(e) => { const d = drag.current; if (d) setV((p) => ({ ...p, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y })); }}
              onPointerUp={() => { drag.current = null; }}>
              <canvas ref={canvas} width={PREVIEW} height={PREVIEW} className="rounded-xl" aria-label="Photo crop preview" />
              <div className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-white" style={{ boxShadow: '0 0 0 999px rgba(15,23,42,.45)' }} />
            </div>
            <div className="flex items-center gap-3">
              <ZoomIn className="size-4 text-slate-500" />
              <input type="range" aria-label="Zoom" min={1} max={3} step={0.01} value={v.zoom} onChange={(e) => setV({ ...v, zoom: Number(e.target.value) })} className="flex-1 accent-emerald-600" />
              <Button size="sm" variant="secondary" icon={RotateCcw} aria-label="Rotate left" onClick={() => setV({ ...v, rotate: (v.rotate + 270) % 360 })} />
              <Button size="sm" variant="secondary" icon={RotateCw} aria-label="Rotate right" onClick={() => setV({ ...v, rotate: (v.rotate + 90) % 360 })} />
            </div>
            <button type="button" className="text-xs font-semibold text-slate-500 underline" onClick={() => setSrc(null)}><X className="mr-1 inline size-3" />Choose a different photo</button>
          </div>
        )}
      </Modal>
      <CameraCapture open={open && cam} onClose={() => setCam(false)} purpose="profile" employeeId={employeeId} title="Take a profile photo" maxSide={1280}
        onCapture={async (c) => { try { const i = await img(c.data); setSrc(fit(i as any, 1280)); setSource('camera'); setToken(c.token); setV({ zoom: 1, x: 0, y: 0, rotate: 0 }); setCam(false); } catch (e) { fail(e); } }} />
    </>
  );
}
