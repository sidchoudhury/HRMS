// Front Desk — Courier Management: inward receipts (hand-over by HRMS acknowledgement, OTP or signature), outward dispatches
// (manual tracking updates; a tracking link only when the provider master has a template), pending collection, register and
// expenses. `MyCouriers` is the employee self-service view used on "My Front Desk".
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, ExternalLink, FileDown, KeyRound, MapPin, Package, PackageCheck, PackageOpen, PenLine, Plus, Printer, RotateCcw, Send, Settings as Cog, Truck, UserCheck, X } from 'lucide-react';
import { api, downloadFile } from '../../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr, addDays } from '../../lib/format.ts';
import { Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table, Tabs, useForm } from '../../components/ui.tsx';
import { CaptureField, EmployeePicker, FdFile, ModuleOff, ScanDialog, StatusBadge, esc, newIdemKey, printHtml, useFdMeta } from '../../components/fd.tsx';
import type { EmpOpt, FdMeta } from '../../components/fd.tsx';
import { CIN_STATUS, COUT_STATUS, PACKAGE_CONDITIONS, PAYMENT_MODES_COURIER } from '../../../shared/frontDesk.ts';

type Row = Record<string, any>;
type TabKey = 'inward' | 'outward' | 'pending' | 'register';
const TABS: TabKey[] = ['inward', 'outward', 'pending', 'register'];
const Sel = ({ value, onChange, options, label, placeholder }: { value: string; onChange: (v: string) => void; options: (string | [string, string])[]; label: string; placeholder?: string }) => (
  <select aria-label={label} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
    {placeholder !== undefined && <option value="">{placeholder}</option>}
    {options.map((o) => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
  </select>
);

export default function Couriers() {
  const meta = useFdMeta();
  const [sp, setSp] = useSearchParams();
  const tab = (TABS.includes(sp.get('tab') as TabKey) ? sp.get('tab') : 'inward') as TabKey;
  const setTab = (t: TabKey) => setSp((p) => { const n = new URLSearchParams(p); n.set('tab', t); n.delete('status'); n.delete('q'); return n; }, { replace: true });
  if (!meta) return <Spinner />;
  if (!meta.settings.modules.couriers) return <ModuleOff name="Courier management" />;
  const desk = meta.scope.edit && meta.scope.mode !== 'security';
  return (
    <div className="space-y-4" data-testid="fd-couriers">
      <PageHeader title="Courier Management" subtitle="Inward receipts, employee hand-over, outward dispatches and courier expenses" icon={Package} />
      <Tabs tabs={[{ key: 'inward', label: 'Inward Courier' }, { key: 'outward', label: 'Outward Courier' }, { key: 'pending', label: 'Pending Collection' }, { key: 'register', label: 'Courier Register' }]} value={tab} onChange={setTab} />
      {tab === 'inward' && <InwardTab meta={meta} desk={desk} status={sp.get('status') ?? ''} q0={sp.get('q') ?? ''} />}
      {tab === 'outward' && <OutwardTab meta={meta} desk={desk} status={sp.get('status') ?? ''} q0={sp.get('q') ?? ''} />}
      {tab === 'pending' && <PendingTab meta={meta} desk={desk} />}
      {tab === 'register' && <RegisterTab meta={meta} q0={sp.get('q') ?? ''} />}
      {tab !== 'register' && <ProviderMaster meta={meta} />}
    </div>
  );
}

function ProviderMaster({ meta }: { meta: FdMeta }) {
  const { user } = useAuth();
  const list = meta.settings.couriers.companies;
  return (
    <Card data-testid="courier-providers">
      <CardHeader title="Courier providers" subtitle="Tracking links appear only for providers with a tracking URL template; tracking is otherwise updated manually." icon={Truck}
        actions={meta.scope.configure || user?.role === 'super_admin' ? <Link to="/front-desk/settings" className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:underline dark:text-emerald-400"><Cog className="size-4" />Edit in Front Desk Settings</Link> : undefined} />
      <div className="flex flex-wrap gap-2 px-5 pb-5">
        {list.map((c) => <span key={c.name} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700">{c.name}{c.tracking_url ? <span className="ml-1 text-emerald-600">· tracking link</span> : <span className="muted ml-1">· manual</span>}</span>)}
        {!list.length && <span className="muted text-sm">No providers configured.</span>}
      </div>
    </Card>
  );
}

// ═════════ INWARD ═════════
function InwardTab({ meta, desk, status, q0 }: { meta: FdMeta; desk: boolean; status: string; q0: string }) {
  const [q, setQ] = useState(q0);
  const [st, setSt] = useState(status || 'open');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { data, loading, error, reload } = useApi<Row[]>('/front-desk/couriers/in', { q, status: st }, [q, st]);
  return (
    <Card>
      <CardHeader title="Inward couriers" subtitle="Search by receipt number, AWB, sender or employee" icon={PackageOpen}
        actions={desk ? <Button icon={Plus} onClick={() => setAdding(true)}>Receive courier</Button> : undefined} />
      <div className="flex flex-wrap gap-2 px-5 pb-3">
        <input className="input max-w-xs" aria-label="Search inward couriers" placeholder="Receipt no, AWB, sender, employee…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="w-52"><Sel label="Inward status" value={st} onChange={setSt} options={[['open', 'At the desk (open)'], ['all', 'All statuses'], ...Object.entries(CIN_STATUS)]} /></div>
      </div>
      {error ? <div className="px-5 pb-5"><ErrorBox message={error} /></div> : loading && !data ? <Spinner /> : !data?.length ? <Empty title="No inward couriers" hint={desk ? 'Use “Receive courier” when a parcel arrives.' : undefined} icon={PackageOpen} /> : (
        <Table head={['Receipt', 'Received', 'Recipient', 'From', 'Package', 'Status', '']}>
          {data.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={() => setOpen(r.id)}>
              <td className="font-mono text-xs">{r.receipt_no}</td>
              <td className="text-xs">{fmtDateTime(r.received_at)}</td>
              <td><div className="font-medium">{r.recipient_name}</div><div className="muted text-xs">{r.recipient_code} · {r.department ?? '—'}</div></td>
              <td><div>{r.sender_name}</div><div className="muted text-xs">{r.courier_company}{r.awb ? ` · ${r.awb}` : ''}</div></td>
              <td className="text-xs">{r.package_type}{r.packages > 1 ? ` × ${r.packages}` : ''}<div className="muted">{r.package_condition}</div></td>
              <td><StatusBadge status={r.status} labels={CIN_STATUS} />{r.open && r.age_hours >= 24 && <div className="mt-0.5 text-xs text-amber-600">{r.age_hours} h waiting</div>}</td>
              <td><Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}>Open</Button></td>
            </tr>
          ))}
        </Table>
      )}
      <ReceiveModal open={adding} meta={meta} onClose={() => setAdding(false)} onDone={(r) => { setAdding(false); reload(); setOpen(r.id); }} />
      {open && <InwardDetail id={open} meta={meta} desk={desk} onClose={() => setOpen(null)} onChanged={reload} />}
    </Card>
  );
}

function ReceiveModal({ open, meta, onClose, onDone }: { open: boolean; meta: FdMeta; onClose: () => void; onDone: (r: Row) => void }) {
  const { toast, fail } = useToast();
  const st = meta.settings.couriers;
  const branches = meta.branches.filter((b) => meta.scope.all || meta.scope.branches.includes(b.id));
  const init = { branch_id: branches.length === 1 ? branches[0].id : '', courier_company: st.companies[0]?.name ?? '', other: '', awb: '', sender_name: '', sender_company: '', sender_phone: '', package_type: st.package_types[0] ?? '', packages: '1', package_condition: 'Good', storage_location: '', remarks: '' };
  const f = useForm(init);
  const [emp, setEmp] = useState<EmpOpt | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [scan, setScan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const key = useRef(newIdemKey());
  useEffect(() => { if (open) { f.setV(init); setEmp(null); setPhoto(null); setErr(''); key.current = newIdemKey(); } }, [open]); // eslint-disable-line
  const save = async () => {
    setErr('');
    if (!f.v.sender_name.trim()) return setErr('Sender name is required.');
    if (!emp) return setErr('Select the recipient employee.');
    if (st.photo === 'mandatory' && !photo) return setErr('A parcel photograph is required.');
    setBusy(true);
    try {
      const company = f.v.courier_company === '__other' ? `Other: ${f.v.other.trim()}` : f.v.courier_company;
      const r = await api.post('/front-desk/couriers/in', { ...f.v, courier_company: company, recipient_employee_id: emp.id, packages: Number(f.v.packages), photo, idempotency_key: key.current, branch_id: f.v.branch_id || undefined });
      toast(`${r.receipt_no} recorded; ${r.recipient_name} has been notified.`);
      onDone(r);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not save'); fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Receive courier" subtitle="The receipt number and time are assigned by the server; the recipient is notified immediately."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={PackageCheck} loading={busy} onClick={save}>Save receipt</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {branches.length > 1 && <Field label="Branch" required><Sel label="Branch" value={f.v.branch_id} onChange={(v) => f.set('branch_id', v)} placeholder="Choose branch" options={branches.map((b) => [b.id, b.name] as [string, string])} /></Field>}
        <Field label="Courier company" required><Sel label="Courier company" value={f.v.courier_company} onChange={(v) => f.set('courier_company', v)} options={[...st.companies.map((c) => c.name), ['__other', 'Other…'] as [string, string]]} /></Field>
        {f.v.courier_company === '__other' && <Field label="Other company name" required><input className="input" {...f.bind('other')} /></Field>}
        <Field label="AWB / tracking number" hint="Scan the barcode or type it"><div className="flex gap-2"><input className="input" aria-label="AWB" {...f.bind('awb')} /><Button variant="secondary" onClick={() => setScan(true)}>Scan</Button></div></Field>
        <Field label="Sender name" required><input className="input" aria-label="Sender name" {...f.bind('sender_name')} /></Field>
        <Field label="Sender company"><input className="input" {...f.bind('sender_company')} /></Field>
        <Field label="Sender contact"><input className="input" inputMode="tel" {...f.bind('sender_phone')} /></Field>
        <div className="sm:col-span-2"><EmployeePicker label="Recipient employee" required value={emp} onChange={setEmp} branch={f.v.branch_id || undefined} /></div>
        {emp && <Info label="Department" value={emp.department ?? '—'} />}
        <Field label="Package type" required><Sel label="Package type" value={f.v.package_type} onChange={(v) => f.set('package_type', v)} options={st.package_types} /></Field>
        <Field label="Number of packages" required><input className="input" type="number" min={1} max={500} {...f.bind('packages')} /></Field>
        <Field label="Condition" required><Sel label="Condition" value={f.v.package_condition} onChange={(v) => f.set('package_condition', v)} options={[...PACKAGE_CONDITIONS]} /></Field>
        <Field label="Storage location"><input className="input" placeholder="e.g. Rack B-2" {...f.bind('storage_location')} /></Field>
        <Field label="Remarks" className="sm:col-span-2"><input className="input" {...f.bind('remarks')} /></Field>
        {st.photo !== 'disabled' && <div className="sm:col-span-2"><Field label={`Parcel photo${st.photo === 'mandatory' ? ' (required)' : ''}`}><CaptureField label="Parcel photo" value={photo} onChange={setPhoto} required={st.photo === 'mandatory'} /></Field></div>}
      </div>
      {err && <p role="alert" className="mt-3 text-sm text-rose-600">{err}</p>}
      <ScanDialog open={scan} onClose={() => setScan(false)} onResult={(t) => { f.set('awb', t); setScan(false); }} title="Scan AWB barcode" />
    </Modal>
  );
}

function History({ items }: { items: Row[] }) {
  if (!items?.length) return null;
  return (
    <ol className="space-y-1.5 border-l border-slate-200 pl-4 text-sm dark:border-slate-700">
      {items.map((h, i) => <li key={i}><span className="font-medium">{h.action}</span>{h.note ? <span> — {h.note}</span> : null}{h.reason ? <span> — {h.reason}</span> : null}<div className="muted text-xs">{fmtDateTime(h.at)} · {h.by}</div></li>)}
    </ol>
  );
}

export function SignaturePad({ onChange }: { onChange: (d: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const inked = useRef(false);
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [(e.clientX - r.left) * (e.currentTarget.width / r.width), (e.clientY - r.top) * (e.currentTarget.height / r.height)]; };
  useEffect(() => { const c = ref.current!.getContext('2d')!; c.fillStyle = '#fff'; c.fillRect(0, 0, 600, 200); c.lineWidth = 2.5; c.lineCap = 'round'; c.strokeStyle = '#0f172a'; }, []);
  const clear = () => { const c = ref.current!.getContext('2d')!; c.fillStyle = '#fff'; c.fillRect(0, 0, 600, 200); inked.current = false; onChange(null); };
  return (
    <div>
      <canvas ref={ref} width={600} height={200} aria-label="Signature pad" data-testid="signature-pad" className="h-36 w-full touch-none rounded-xl border border-slate-300 bg-white dark:border-slate-600"
        onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture(e.pointerId); const c = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); c.beginPath(); c.moveTo(x, y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const c = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); c.lineTo(x, y); c.stroke(); inked.current = true; }}
        onPointerUp={() => { drawing.current = false; if (inked.current) onChange(ref.current!.toDataURL('image/png')); }} />
      <div className="mt-1 flex justify-between text-xs"><span className="muted">Collector signs inside the box</span><button type="button" className="font-semibold text-slate-600 hover:underline" onClick={clear}>Clear</button></div>
    </div>
  );
}

function InwardDetail({ id, meta, desk, onClose, onChanged }: { id: string; meta: FdMeta; desk: boolean; onClose: () => void; onChanged: () => void }) {
  const { toast, fail } = useToast();
  const { data: r, loading, error, reload, setData } = useApi<Row>(`/front-desk/couriers/in/${id}`);
  const [mode, setMode] = useState<'' | 'otp' | 'signature' | 'action' | 'correct'>('');
  const [otp, setOtp] = useState('');
  const [sig, setSig] = useState<string | null>(null);
  const [onBehalf, setOnBehalf] = useState<EmpOpt | null>(null);
  const [action, setAction] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const cfg = meta.settings.couriers.ack_method;
  const admin = meta.scope.mode === 'admin';
  const done = (x: Row, msg: string) => { setData(x); setMode(''); setOtp(''); setSig(null); setReason(''); setOnBehalf(null); toast(msg); onChanged(); };
  const call = async (fn: () => Promise<Row>, msg: string) => { setBusy(true); try { done(await fn(), msg); } catch (e) { fail(e); reload(); } finally { setBusy(false); } };
  const sendOtp = async () => { setBusy(true); try { const x = await api.post(`/front-desk/couriers/in/${id}/otp`); toast(`A 6-digit code was sent to ${x.sent_to} in HRMS. Ask them for it.`); setMode('otp'); reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  if (loading && !r) return <Modal open onClose={onClose} title="Courier"><Spinner /></Modal>;
  if (error || !r) return <Modal open onClose={onClose} title="Courier"><ErrorBox message={error ?? 'Not found'} /></Modal>;
  const canOtp = cfg === 'any' || cfg === 'otp', canSig = cfg === 'any' || cfg === 'signature';
  return (
    <Modal open onClose={onClose} size="lg" title={<span className="font-mono">{r.receipt_no}</span>} subtitle={`Received ${fmtDateTime(r.received_at)} by ${r.received_by_name ?? '—'}`}>
      <div className="space-y-4" data-testid="courier-in-detail">
        <div className="flex flex-wrap items-center gap-2"><StatusBadge status={r.status} labels={CIN_STATUS} />{r.on_behalf_of ? <span className="text-xs text-violet-600">Collected on behalf</span> : null}{r.otp_pending && <span className="text-xs text-sky-600">OTP sent · awaiting code</span>}</div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Info label="Recipient" value={`${r.recipient_name} (${r.recipient_code})`} />
          <Info label="Department" value={r.department ?? '—'} />
          <Info label="Branch" value={r.branch_name} />
          <Info label="Courier" value={`${r.courier_company}${r.awb ? ` · ${r.awb}` : ''}`} />
          <Info label="Sender" value={[r.sender_name, r.sender_company].filter(Boolean).join(', ')} />
          {r.sender_phone && <Info label="Sender contact" value={r.sender_phone} />}
          <Info label="Package" value={`${r.package_type} × ${r.packages} · ${r.package_condition}`} />
          <Info label="Storage" value={r.storage_location ?? '—'} />
          {r.authorised_name && <Info label="Authorised collector" value={r.authorised_name} />}
          {r.collected_at && <Info label="Collected" value={`${fmtDateTime(r.collected_at)} by ${r.collected_by_name}`} />}
          {r.ack_method && <Info label="Verified by" value={r.ack_method === 'self' ? 'HRMS acknowledgement' : r.ack_method === 'otp' ? 'OTP' : 'Signature'} />}
          {r.remarks && <Info label="Remarks" value={r.remarks} />}
        </div>
        <div className="flex flex-wrap gap-3">
          {r.photo_key && <FdFile kind="cin" id={r.id} field="photo_key" alt="Parcel photo" className="h-24 w-24 rounded-lg" />}
          {r.signature_key && <FdFile kind="cin" id={r.id} field="signature_key" alt="Collector signature" className="h-24 w-48 rounded-lg border bg-white" />}
        </div>
        {desk && r.open && (
          <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 dark:border-slate-700">
            {canOtp && <Button icon={KeyRound} loading={busy && mode === ''} onClick={sendOtp}>{r.otp_pending ? 'Resend OTP' : 'Hand over with OTP'}</Button>}
            {r.otp_pending && canOtp && mode !== 'otp' && <Button variant="secondary" onClick={() => setMode('otp')}>Enter OTP</Button>}
            {canSig && <Button variant="secondary" icon={PenLine} onClick={() => setMode('signature')}>Hand over with signature</Button>}
            {cfg === 'self' && <p className="muted text-sm">The recipient acknowledges collection in HRMS (My Front Desk).</p>}
            <Button variant="softDanger" onClick={() => { setMode('action'); setAction(r.status === 'damaged' ? 'release_damaged' : 'refuse'); }}>More…</Button>
          </div>
        )}
        {desk && r.status === 'collected' && <div className="border-t border-slate-200 pt-3 dark:border-slate-700"><Button variant="secondary" icon={Check} loading={busy} onClick={() => call(() => api.post(`/front-desk/couriers/in/${id}/action`, { action: 'close' }), 'Courier closed')}>Close record</Button></div>}
        {(mode === 'otp' || mode === 'signature') && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <EmployeePicker label="Collected by (leave empty if the recipient collects)" value={onBehalf} onChange={setOnBehalf} />
            {onBehalf && mode === 'signature' && r.authorised_employee_id !== onBehalf.id && <p className="text-xs text-amber-700">With a signature, a colleague may collect only if {r.recipient_name} authorised them in HRMS. Otherwise use the recipient’s OTP.</p>}
            {mode === 'otp' ? <Field label="6-digit code from the recipient"><input className="input w-40 font-mono tracking-widest" inputMode="numeric" maxLength={6} aria-label="OTP" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} /></Field> : <SignaturePad onChange={setSig} />}
            <div className="flex gap-2"><Button icon={UserCheck} loading={busy} disabled={mode === 'otp' ? otp.length !== 6 : !sig}
              onClick={() => call(() => api.post(`/front-desk/couriers/in/${id}/collect`, { method: mode, otp, signature: sig, collected_by_employee_id: onBehalf?.id }), 'Handed over')}>Confirm hand-over</Button>
              <Button variant="ghost" onClick={() => setMode('')}>Cancel</Button></div>
          </div>
        )}
        {mode === 'action' && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <Sel label="Action" value={action} onChange={setAction} options={r.status === 'damaged' ? [['release_damaged', 'Release for collection'], ['refuse', 'Refuse'], ['return_to_sender', 'Return to sender']] : [['refuse', 'Refuse delivery'], ['return_to_sender', 'Return to sender'], ['mark_damaged', 'Mark damaged (hold)']]} />
            {action !== 'release_damaged' && <Field label="Reason" required><input className="input" aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
            <div className="flex gap-2"><Button variant="danger" loading={busy} disabled={action !== 'release_damaged' && !reason.trim()} onClick={() => call(() => api.post(`/front-desk/couriers/in/${id}/action`, { action, reason }), 'Updated')}>Confirm</Button><Button variant="ghost" onClick={() => setMode('')}>Cancel</Button></div>
          </div>
        )}
        {admin && !r.open && mode !== 'correct' && <Button size="sm" variant="ghost" icon={PenLine} onClick={() => setMode('correct')}>Administrator correction</Button>}
        {mode === 'correct' && <CorrectBox fields={[['storage_location', 'Storage location'], ['remarks', 'Remarks'], ['sender_name', 'Sender name'], ['sender_company', 'Sender company'], ['awb', 'AWB']]} row={r}
          onCancel={() => setMode('')} onSave={(changes, why) => call(() => api.post(`/front-desk/couriers/in/${id}/correct`, { changes, reason: why }), 'Correction recorded')} busy={busy} />}
        <div><h4 className="mb-2 text-sm font-semibold">History</h4><History items={r.history} /></div>
      </div>
    </Modal>
  );
}

function CorrectBox({ fields, row, onSave, onCancel, busy }: { fields: [string, string][]; row: Row; onSave: (c: Row, reason: string) => void; onCancel: () => void; busy: boolean }) {
  const [field, setField] = useState(fields[0][0]);
  const [val, setVal] = useState(String(row[fields[0][0]] ?? ''));
  const [why, setWhy] = useState('');
  return (
    <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950/30">
      <p className="text-xs text-amber-800 dark:text-amber-300">Completed records are locked. A correction keeps the old and new values in the history and the audit trail.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Sel label="Field" value={field} onChange={(v) => { setField(v); setVal(String(row[v] ?? '')); }} options={fields} />
        <input className="input" aria-label="New value" value={val} onChange={(e) => setVal(e.target.value)} />
      </div>
      <input className="input" aria-label="Correction reason" placeholder="Reason for the correction (required)" value={why} onChange={(e) => setWhy(e.target.value)} />
      <div className="flex gap-2"><Button size="sm" loading={busy} disabled={why.trim().length < 5} onClick={() => onSave({ [field]: val }, why)}>Save correction</Button><Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </div>
  );
}

// ═════════ PENDING COLLECTION ═════════
function PendingTab({ meta, desk }: { meta: FdMeta; desk: boolean }) {
  const { data, loading, error, reload } = useApi<Row[]>('/front-desk/couriers/in', { status: 'open' });
  const [open, setOpen] = useState<string | null>(null);
  const levels = meta.settings.couriers.reminder_hours;
  const rows = useMemo(() => [...(data ?? [])].sort((a, z) => a.received_at.localeCompare(z.received_at)), [data]);
  const over = rows.filter((r) => (r.age_hours as number) >= Math.min(...levels)).length;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Awaiting collection" value={rows.length} icon={PackageOpen} tone="amber" />
        <Stat label={`Over ${Math.min(...levels)} hours`} value={over} icon={RotateCcw} tone="rose" />
        <Stat label="Reminder schedule" value={levels.map((h) => `${h} h`).join(' · ')} icon={Send} tone="slate" hint="Each level once; the last one escalates to the manager and desk" />
      </div>
      <Card>
        <CardHeader title="Pending collection" subtitle="Oldest first" icon={PackageOpen} />
        {error ? <div className="px-5 pb-5"><ErrorBox message={error} /></div> : loading && !data ? <Spinner /> : !rows.length ? <Empty title="Nothing waiting at the desk" icon={PackageCheck} /> : (
          <Table head={['Receipt', 'Waiting', 'Recipient', 'Package', 'Storage', 'Status', '']}>
            {rows.map((r) => { const h = (r.age_hours as number); return (
              <tr key={r.id}>
                <td className="font-mono text-xs">{r.receipt_no}</td>
                <td className={h >= Math.max(...levels) ? 'font-semibold text-rose-600' : h >= Math.min(...levels) ? 'text-amber-600' : ''}>{h} h</td>
                <td>{r.recipient_name}<div className="muted text-xs">{r.department ?? '—'}</div></td>
                <td className="text-xs">{r.package_type} × {r.packages}</td>
                <td className="text-xs">{r.storage_location ?? '—'}</td>
                <td><StatusBadge status={r.status} labels={CIN_STATUS} /></td>
                <td><Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{desk ? 'Hand over' : 'View'}</Button></td>
              </tr>
            ); })}
          </Table>
        )}
      </Card>
      {open && <InwardDetail id={open} meta={meta} desk={desk} onClose={() => setOpen(null)} onChanged={reload} />}
    </div>
  );
}

// ═════════ OUTWARD ═════════
function OutwardTab({ meta, desk, status, q0 }: { meta: FdMeta; desk: boolean; status: string; q0: string }) {
  const [q, setQ] = useState(q0);
  const [st, setSt] = useState(status || 'open');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { data, loading, error, reload } = useApi<Row[]>('/front-desk/couriers/out', { q, status: st }, [q, st]);
  return (
    <Card>
      <CardHeader title="Outward couriers" subtitle="Employee requests and desk entries; tracking is updated manually from the courier’s information" icon={Truck}
        actions={desk ? <Button icon={Plus} onClick={() => setAdding(true)}>New dispatch</Button> : undefined} />
      <div className="flex flex-wrap gap-2 px-5 pb-3">
        <input className="input max-w-xs" aria-label="Search outward couriers" placeholder="Dispatch no, AWB, recipient, city…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="w-52"><Sel label="Outward status" value={st} onChange={setSt} options={[['open', 'Open'], ['all', 'All statuses'], ...Object.entries(COUT_STATUS)]} /></div>
      </div>
      {error ? <div className="px-5 pb-5"><ErrorBox message={error} /></div> : loading && !data ? <Spinner /> : !data?.length ? <Empty title="No outward couriers" icon={Truck} /> : (
        <Table head={['Dispatch', 'Recipient', 'Requested by', 'Courier', 'Expected', 'Charges', 'Status', '']}>
          {data.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={() => setOpen(r.id)}>
              <td className="font-mono text-xs">{r.dispatch_no}<div className="muted">{fmtDate(r.created_at)}</div></td>
              <td><div className="font-medium">{r.recipient_name}</div><div className="muted text-xs">{r.city}, {r.state} {r.pincode}</div></td>
              <td className="text-xs">{r.requester_name ?? 'Front desk'}<div className="muted">{r.department ?? ''}</div></td>
              <td className="text-xs">{r.courier_company ?? '—'}{r.awb ? <div className="font-mono">{r.awb}</div> : null}</td>
              <td className={`text-xs ${r.overdue ? 'font-semibold text-rose-600' : ''}`}>{r.expected_delivery ? fmtDate(r.expected_delivery) : '—'}</td>
              <td className="text-xs">{inr(r.charges)}</td>
              <td><StatusBadge status={r.status} labels={COUT_STATUS} /></td>
              <td><Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}>Open</Button></td>
            </tr>
          ))}
        </Table>
      )}
      <DispatchForm open={adding} meta={meta} mode="desk" onClose={() => setAdding(false)} onDone={(r) => { setAdding(false); reload(); setOpen(r.id); }} />
      {open && <OutwardDetail id={open} meta={meta} desk={desk} onClose={() => setOpen(null)} onChanged={reload} />}
    </Card>
  );
}

function DispatchForm({ open, meta, mode, onClose, onDone, packageTypes }: { open: boolean; meta: FdMeta | null; mode: 'desk' | 'self'; onClose: () => void; onDone: (r: Row) => void; packageTypes?: string[] }) {
  const { today } = useApp();
  const { toast, fail } = useToast();
  const types = packageTypes ?? meta?.settings.couriers.package_types ?? [];
  const branches = meta ? meta.branches.filter((b) => meta.scope.all || meta.scope.branches.includes(b.id)) : [];
  const init = { branch_id: branches.length === 1 ? branches[0].id : '', recipient_name: '', recipient_company: '', recipient_phone: '', address: '', city: '', state: '', pincode: '', package_description: '', package_type: types[0] ?? '', quantity: '1', weight_kg: '', expected_delivery: '', remarks: '' };
  const f = useForm(init);
  const [emp, setEmp] = useState<EmpOpt | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const key = useRef(newIdemKey());
  useEffect(() => { if (open) { f.setV(init); setEmp(null); setErr(''); key.current = newIdemKey(); } }, [open]); // eslint-disable-line
  const save = async () => {
    setErr('');
    if (!/^[1-9]\d{5}$/.test(f.v.pincode)) return setErr('Enter a valid 6-digit PIN code.');
    setBusy(true);
    try {
      const body = { ...f.v, quantity: Number(f.v.quantity), weight_kg: f.v.weight_kg || null, requested_by_employee_id: emp?.id, idempotency_key: key.current, branch_id: f.v.branch_id || undefined };
      const r = await api.post(mode === 'self' ? '/front-desk/my/couriers/out' : '/front-desk/couriers/out', body);
      toast(mode === 'self' ? `${r.dispatch_no} sent to the front desk` : `${r.dispatch_no} created`);
      onDone(r);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not save'); fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="lg" title={mode === 'self' ? 'Request a courier dispatch' : 'New outward dispatch'} subtitle="The dispatch number is assigned automatically"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Send} loading={busy} onClick={save}>{mode === 'self' ? 'Send request' : 'Create dispatch'}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === 'desk' && branches.length > 1 && <Field label="Branch" required><Sel label="Branch" value={f.v.branch_id} onChange={(v) => f.set('branch_id', v)} placeholder="Choose branch" options={branches.map((b) => [b.id, b.name] as [string, string])} /></Field>}
        {mode === 'desk' && <div className="sm:col-span-2"><EmployeePicker label="Requesting employee (optional)" value={emp} onChange={setEmp} branch={f.v.branch_id || undefined} /></div>}
        <Field label="Recipient name" required><input className="input" aria-label="Recipient name" {...f.bind('recipient_name')} /></Field>
        <Field label="Recipient company"><input className="input" {...f.bind('recipient_company')} /></Field>
        <Field label="Recipient mobile"><input className="input" inputMode="tel" aria-label="Recipient mobile" {...f.bind('recipient_phone')} /></Field>
        <Field label="Address" required className="sm:col-span-2"><textarea className="input" rows={2} aria-label="Address" {...f.bind('address')} /></Field>
        <Field label="City" required><input className="input" aria-label="City" {...f.bind('city')} /></Field>
        <Field label="State" required><input className="input" aria-label="State" {...f.bind('state')} /></Field>
        <Field label="PIN code" required><input className="input" inputMode="numeric" maxLength={6} aria-label="PIN code" {...f.bind('pincode')} /></Field>
        <Field label="Package type" required><Sel label="Package type" value={f.v.package_type} onChange={(v) => f.set('package_type', v)} options={types} /></Field>
        <Field label="Package description" required className="sm:col-span-2"><input className="input" aria-label="Package description" {...f.bind('package_description')} /></Field>
        <Field label="Quantity"><input className="input" type="number" min={1} {...f.bind('quantity')} /></Field>
        <Field label="Weight (kg)"><input className="input" type="number" step="0.01" min={0} {...f.bind('weight_kg')} /></Field>
        <Field label="Needed by / expected delivery"><input className="input" type="date" min={today} {...f.bind('expected_delivery')} /></Field>
        <Field label="Remarks"><input className="input" {...f.bind('remarks')} /></Field>
      </div>
      {err && <p role="alert" className="mt-3 text-sm text-rose-600">{err}</p>}
    </Modal>
  );
}

const MOVES: Record<string, [string, string][]> = {
  requested: [['ready', 'Mark ready'], ['cancelled', 'Cancel']], ready: [['cancelled', 'Cancel']],
  dispatched: [['in_transit', 'In transit'], ['delayed', 'Delayed'], ['undelivered', 'Undelivered'], ['lost', 'Lost'], ['returned', 'Returned'], ['note', 'Add tracking note']],
  in_transit: [['delayed', 'Delayed'], ['undelivered', 'Undelivered'], ['lost', 'Lost'], ['returned', 'Returned'], ['note', 'Add tracking note']],
  delayed: [['in_transit', 'In transit'], ['undelivered', 'Undelivered'], ['lost', 'Lost'], ['returned', 'Returned'], ['note', 'Add tracking note']],
  undelivered: [['in_transit', 'Re-attempt (in transit)'], ['lost', 'Lost'], ['returned', 'Returned'], ['note', 'Add tracking note']],
  delivered: [['closed', 'Close']], returned: [['closed', 'Close']], cancelled: [['closed', 'Close']], lost: [['closed', 'Close']],
};

function OutwardDetail({ id, meta, desk, onClose, onChanged }: { id: string; meta: FdMeta; desk: boolean; onClose: () => void; onChanged: () => void }) {
  const { today } = useApp();
  const { toast, fail } = useToast();
  const { data: r, loading, error, reload, setData } = useApi<Row>(`/front-desk/couriers/out/${id}`);
  const [mode, setMode] = useState<'' | 'dispatch' | 'update' | 'deliver' | 'correct'>('');
  const st = meta.settings.couriers;
  const d = useForm({ courier_company: st.companies[0]?.name ?? '', other: '', awb: '', charges: '', payment_mode: PAYMENT_MODES_COURIER[0] as string, expected_delivery: '', weight_kg: '' });
  const [receipt, setReceipt] = useState<string | null>(null);
  const [move, setMove] = useState('');
  const [note, setNote] = useState('');
  const [deliveredDate, setDeliveredDate] = useState(today);
  const [pod, setPod] = useState<string | null>(null);
  const [scan, setScan] = useState(false);
  const [busy, setBusy] = useState(false);
  const call = async (fn: () => Promise<Row>, msg: string) => { setBusy(true); try { setData(await fn()); setMode(''); setNote(''); toast(msg); onChanged(); } catch (e) { fail(e); reload(); } finally { setBusy(false); } };
  if (loading && !r) return <Modal open onClose={onClose} title="Dispatch"><Spinner /></Modal>;
  if (error || !r) return <Modal open onClose={onClose} title="Dispatch"><ErrorBox message={error ?? 'Not found'} /></Modal>;
  const moves = MOVES[r.status] ?? [];
  return (
    <Modal open onClose={onClose} size="lg" title={<span className="font-mono">{r.dispatch_no}</span>} subtitle={`Created ${fmtDateTime(r.created_at)}${r.requester_name ? ` · requested by ${r.requester_name}` : ''}`}>
      <div className="space-y-4" data-testid="courier-out-detail">
        <div className="flex flex-wrap items-center gap-2"><StatusBadge status={r.status} labels={COUT_STATUS} />{r.overdue && <span className="text-xs font-semibold text-rose-600">Past expected delivery</span>}
          {r.tracking_url && <a href={r.tracking_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"><ExternalLink className="size-3.5" />Track on {r.courier_company}</a>}</div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Info label="Recipient" value={[r.recipient_name, r.recipient_company].filter(Boolean).join(', ')} />
          {r.recipient_phone && <Info label="Mobile" value={r.recipient_phone} />}
          <Info label="Address" value={`${r.address}, ${r.city}, ${r.state} ${r.pincode}`} />
          <Info label="Package" value={`${r.package_type} × ${r.quantity}${r.weight_kg ? ` · ${r.weight_kg} kg` : ''}`} />
          <Info label="Contents" value={r.package_description} />
          <Info label="Department" value={r.department ?? '—'} />
          <Info label="Courier" value={r.courier_company ? `${r.courier_company}${r.awb ? ` · ${r.awb}` : ''}` : '—'} />
          <Info label="Charges" value={r.charges != null ? `${inr(r.charges)}${r.payment_mode ? ` (${r.payment_mode})` : ''}` : '—'} />
          <Info label="Expected delivery" value={r.expected_delivery ? fmtDate(r.expected_delivery) : '—'} />
          {r.dispatched_at && <Info label="Dispatched" value={`${fmtDateTime(r.dispatched_at)} by ${r.dispatched_by}`} />}
          {r.delivered_at && <Info label="Delivered" value={fmtDate(r.delivered_at)} />}
          {r.remarks && <Info label="Remarks" value={r.remarks} />}
        </div>
        <div className="flex flex-wrap gap-3">
          {r.receipt_key && <FdFile kind="cout" id={r.id} field="receipt_key" alt="Courier receipt" className="h-24 w-24 rounded-lg" />}
          {r.pod_key && <FdFile kind="cout" id={r.id} field="pod_key" alt="Proof of delivery" className="h-24 w-24 rounded-lg" />}
        </div>
        <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 dark:border-slate-700">
          {desk && ['requested', 'ready'].includes(r.status) && <Button icon={Truck} onClick={() => { d.setV({ ...d.v, expected_delivery: r.expected_delivery ?? '', weight_kg: r.weight_kg ?? '' }); setMode('dispatch'); }}>Dispatch</Button>}
          {desk && ['dispatched', 'in_transit', 'delayed', 'undelivered'].includes(r.status) && <Button icon={PackageCheck} onClick={() => setMode('deliver')}>Confirm delivery</Button>}
          {desk && moves.length > 0 && <Button variant="secondary" icon={MapPin} onClick={() => { setMove(moves[0][0]); setMode('update'); }}>Update status</Button>}
          <Button variant="secondary" icon={Printer} onClick={() => printReceipt(r)}>Dispatch receipt</Button>
          <Button variant="secondary" icon={Printer} onClick={() => printLabel(r, meta)}>Address label</Button>
          {meta.scope.mode === 'admin' && ['delivered', 'closed', 'returned', 'lost', 'cancelled'].includes(r.status) && <Button variant="ghost" icon={PenLine} onClick={() => setMode('correct')}>Administrator correction</Button>}
        </div>
        {mode === 'dispatch' && (
          <div className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2 dark:bg-slate-800/60">
            <Field label="Courier company" required><Sel label="Dispatch courier company" value={d.v.courier_company} onChange={(v) => d.set('courier_company', v)} options={[...st.companies.map((c) => c.name), ['__other', 'Other…'] as [string, string]]} /></Field>
            {d.v.courier_company === '__other' && <Field label="Other company"><input className="input" {...d.bind('other')} /></Field>}
            <Field label="AWB / tracking number" required={d.v.courier_company !== 'Hand delivery'}><div className="flex gap-2"><input className="input" aria-label="Dispatch AWB" {...d.bind('awb')} /><Button variant="secondary" onClick={() => setScan(true)}>Scan</Button></div></Field>
            <Field label="Charges (₹)"><input className="input" type="number" min={0} step="0.01" aria-label="Charges" {...d.bind('charges')} /></Field>
            <Field label="Payment mode"><Sel label="Payment mode" value={d.v.payment_mode} onChange={(v) => d.set('payment_mode', v)} options={[...PAYMENT_MODES_COURIER]} /></Field>
            <Field label="Expected delivery"><input className="input" type="date" min={today} aria-label="Expected delivery" {...d.bind('expected_delivery')} /></Field>
            <Field label="Weight (kg)"><input className="input" type="number" step="0.01" {...d.bind('weight_kg')} /></Field>
            <div className="sm:col-span-2"><Field label="Courier receipt (photo or PDF)"><CaptureField label="Courier receipt" value={receipt} onChange={setReceipt} pdf /></Field></div>
            <div className="flex gap-2 sm:col-span-2"><Button icon={Truck} loading={busy} onClick={() => call(() => api.post(`/front-desk/couriers/out/${id}/dispatch`, { ...d.v, courier_company: d.v.courier_company === '__other' ? `Other: ${d.v.other}` : d.v.courier_company, charges: d.v.charges === '' ? null : Number(d.v.charges), receipt }), 'Dispatched; requester notified')}>Confirm dispatch</Button><Button variant="ghost" onClick={() => setMode('')}>Cancel</Button></div>
            <ScanDialog open={scan} onClose={() => setScan(false)} onResult={(t) => { d.set('awb', t); setScan(false); }} title="Scan AWB barcode" />
          </div>
        )}
        {mode === 'update' && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <Sel label="Tracking update" value={move} onChange={setMove} options={moves} />
            <Field label="Note (what the courier reported)" required={!['ready', 'in_transit', 'closed'].includes(move)}><input className="input" aria-label="Tracking note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="flex gap-2"><Button loading={busy} onClick={() => call(() => api.post(`/front-desk/couriers/out/${id}/update`, { status: move, note }), 'Status updated')}>Save update</Button><Button variant="ghost" onClick={() => setMode('')}>Cancel</Button></div>
          </div>
        )}
        {mode === 'deliver' && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <Field label="Delivered on" required><input className="input w-48" type="date" max={today} aria-label="Delivered on" value={deliveredDate} onChange={(e) => setDeliveredDate(e.target.value)} /></Field>
            <Field label="Proof of delivery (optional)"><CaptureField label="Proof of delivery" value={pod} onChange={setPod} pdf /></Field>
            <div className="flex gap-2"><Button icon={Check} loading={busy} onClick={() => call(() => api.post(`/front-desk/couriers/out/${id}/deliver`, { delivered_date: deliveredDate, pod }), 'Marked delivered; requester notified')}>Confirm delivery</Button><Button variant="ghost" onClick={() => setMode('')}>Cancel</Button></div>
          </div>
        )}
        {mode === 'correct' && <CorrectBox fields={[['charges', 'Charges (₹)'], ['payment_mode', 'Payment mode'], ['awb', 'AWB'], ['weight_kg', 'Weight (kg)'], ['remarks', 'Remarks']]} row={r}
          onCancel={() => setMode('')} onSave={(changes, why) => call(() => api.post(`/front-desk/couriers/out/${id}/correct`, { changes, reason: why }), 'Correction recorded')} busy={busy} />}
        <div><h4 className="mb-2 text-sm font-semibold">Tracking history</h4><History items={r.history} /></div>
      </div>
    </Modal>
  );
}

function printReceipt(r: Row) {
  const rows: [string, unknown][] = [['Dispatch no', r.dispatch_no], ['Branch', r.branch_name], ['Requested by', r.requester_name ?? 'Front desk'], ['Department', r.department], ['Recipient', [r.recipient_name, r.recipient_company].filter(Boolean).join(', ')],
    ['Address', `${r.address}, ${r.city}, ${r.state} – ${r.pincode}`], ['Mobile', r.recipient_phone], ['Contents', r.package_description], ['Package', `${r.package_type} × ${r.quantity}${r.weight_kg ? `, ${r.weight_kg} kg` : ''}`],
    ['Courier', r.courier_company], ['AWB', r.awb], ['Charges', r.charges != null ? inr(r.charges) : ''], ['Payment mode', r.payment_mode], ['Dispatched', r.dispatched_at ? fmtDateTime(r.dispatched_at) : 'Not yet dispatched'],
    ['Expected delivery', r.expected_delivery ? fmtDate(r.expected_delivery) : ''], ['Status', COUT_STATUS[r.status as keyof typeof COUT_STATUS] ?? r.status]];
  printHtml(`Dispatch receipt ${r.dispatch_no}`, `<h2 style="margin:0 0 4px">Courier dispatch receipt</h2><p style="margin:0 0 12px;color:#555">${esc(r.dispatch_no)}</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px">${rows.filter(([, v]) => v).map(([k, v]) => `<tr><td style="padding:5px 8px;border:1px solid #ccc;width:32%;font-weight:600">${esc(k)}</td><td style="padding:5px 8px;border:1px solid #ccc">${esc(v)}</td></tr>`).join('')}</table>
    <p style="margin-top:36px;display:flex;justify-content:space-between;font-size:12px"><span>Dispatched by: ${esc(r.dispatched_by ?? '')}</span><span>Signature: ____________________</span></p>`);
}
function printLabel(r: Row, meta: FdMeta) {
  const size = meta.settings.branding.label_size;
  const css = size === 'A4' ? '@page { size: A4; margin: 15mm }' : size === '100x150' ? '@page { size: 100mm 150mm; margin: 5mm }' : '@page { size: A6; margin: 6mm }';
  printHtml(`Label ${r.dispatch_no}`, `<div style="border:2px solid #000;padding:10px;font-family:Arial,sans-serif">
    <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px">To</div>
    <div style="font-size:18px;font-weight:700;margin:2px 0">${esc(r.recipient_name)}</div>${r.recipient_company ? `<div style="font-size:14px">${esc(r.recipient_company)}</div>` : ''}
    <div style="font-size:14px;margin-top:4px;white-space:pre-line">${esc(r.address)}</div><div style="font-size:14px">${esc(r.city)}, ${esc(r.state)}</div>
    <div style="font-size:22px;font-weight:700;letter-spacing:3px;margin:6px 0">PIN ${esc(r.pincode)}</div>${r.recipient_phone ? `<div style="font-size:13px">Mobile: ${esc(r.recipient_phone)}</div>` : ''}
    <hr style="border:0;border-top:1px dashed #000;margin:8px 0"/><div style="font-size:11px">From: ${esc(r.branch_name)} · Ref ${esc(r.dispatch_no)}${r.awb ? ` · AWB ${esc(r.awb)}` : ''}</div>
    <div style="font-size:11px">${esc(r.package_type)} × ${esc(r.quantity)}${r.weight_kg ? ` · ${esc(r.weight_kg)} kg` : ''}</div></div>`, css);
}

// ═════════ REGISTER & EXPENSES ═════════
function RegisterTab({ meta, q0 }: { meta: FdMeta; q0: string }) {
  const { today } = useApp();
  const { fail } = useToast();
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  useEffect(() => { setFrom(addDays(today, -30)); setTo(today); }, [today]);   // follow the server's date once it has loaded
  const [q, setQ] = useState(q0);
  const [kind, setKind] = useState<'in' | 'out'>('in');
  const { data, loading, error } = useApi<Row[]>(`/front-desk/couriers/${kind}`, { from, to, q, status: 'all', limit: 500 }, [from, to, q, kind]);
  const showExp = meta.scope.mode !== 'security';
  const exp = useApi<Row>(showExp ? '/front-desk/couriers/expenses' : null, { from, to }, [from, to]);
  const [open, setOpen] = useState<{ kind: 'in' | 'out'; id: string } | null>(null);
  const exportIt = (fmt: 'xlsx' | 'pdf') => downloadFile(`/front-desk/reports/${kind === 'in' ? 'courier-inward-register' : 'courier-outward-register'}`, `courier-${kind === 'in' ? 'inward' : 'outward'}-register-${from}-to-${to}.${fmt}`, { from, to, format: fmt }).catch(fail);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Courier register" subtitle="Every inward and outward courier in the period, with its full history" icon={Package}
          actions={meta.scope.export ? <div className="flex gap-2"><Button size="sm" variant="secondary" icon={FileDown} onClick={() => exportIt('xlsx')}>Excel</Button><Button size="sm" variant="secondary" icon={FileDown} onClick={() => exportIt('pdf')}>PDF</Button></div> : undefined} />
        <div className="flex flex-wrap items-end gap-2 px-5 pb-3">
          <div className="w-40"><Sel label="Register" value={kind} onChange={(v) => setKind(v as 'in' | 'out')} options={[['in', 'Inward'], ['out', 'Outward']]} /></div>
          <Field label="From"><input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          <input className="input max-w-xs" aria-label="Search register" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {error ? <div className="px-5 pb-5"><ErrorBox message={error} /></div> : loading && !data ? <Spinner /> : !data?.length ? <Empty title="No couriers in this period" icon={Package} /> : kind === 'in' ? (
          <Table head={['Receipt', 'Received', 'Recipient', 'Sender', 'Courier / AWB', 'Status', 'Collected']}>
            {data.map((r) => <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={() => setOpen({ kind: 'in', id: r.id })}><td className="font-mono text-xs">{r.receipt_no}</td><td className="text-xs">{fmtDateTime(r.received_at)}</td><td>{r.recipient_name}</td><td className="text-xs">{r.sender_name}</td><td className="text-xs">{r.courier_company}{r.awb ? ` · ${r.awb}` : ''}</td><td><StatusBadge status={r.status} labels={CIN_STATUS} /></td><td className="text-xs">{r.collected_at ? `${fmtDateTime(r.collected_at)} · ${r.collected_by_name}` : '—'}</td></tr>)}
          </Table>
        ) : (
          <Table head={['Dispatch', 'Created', 'Recipient', 'City', 'Courier / AWB', 'Charges', 'Status']}>
            {data.map((r) => <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={() => setOpen({ kind: 'out', id: r.id })}><td className="font-mono text-xs">{r.dispatch_no}</td><td className="text-xs">{fmtDate(r.created_at)}</td><td>{r.recipient_name}</td><td className="text-xs">{r.city}</td><td className="text-xs">{r.courier_company ?? '—'}{r.awb ? ` · ${r.awb}` : ''}</td><td className="text-xs">{inr(r.charges)}</td><td><StatusBadge status={r.status} labels={COUT_STATUS} /></td></tr>)}
          </Table>
        )}
      </Card>
      {showExp && exp.data && (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="courier-expenses">
          <Card><CardHeader title="Expenses by department" subtitle={`${fmtDate(exp.data.from)} – ${fmtDate(exp.data.to)} · ${exp.data.shipments} shipment(s) · ${inr(exp.data.total, '₹0')}`} />
            {!exp.data.by_department.length ? <Empty title="No dispatch charges in this period" /> : <Table head={['Department', 'Shipments', 'Charges']}>{exp.data.by_department.map((g: Row) => <tr key={g.key}><td>{g.key}</td><td>{g.shipments}</td><td>{inr(g.amount, '₹0')}</td></tr>)}</Table>}</Card>
          <Card><CardHeader title="Monthly courier cost" />
            {!exp.data.by_month.length ? <Empty title="No dispatch charges in this period" /> : <Table head={['Month', 'Shipments', 'Charges']}>{exp.data.by_month.map((g: Row) => <tr key={g.key}><td>{g.key}</td><td>{g.shipments}</td><td>{inr(g.amount, '₹0')}</td></tr>)}</Table>}</Card>
        </div>
      )}
      {open?.kind === 'in' && <InwardDetail id={open.id} meta={meta} desk={false} onClose={() => setOpen(null)} onChanged={() => undefined} />}
      {open?.kind === 'out' && <OutwardDetail id={open.id} meta={meta} desk={false} onClose={() => setOpen(null)} onChanged={() => undefined} />}
    </div>
  );
}

// ═════════ EMPLOYEE SELF-SERVICE ═════════
export function MyCouriers() {
  const { toast, fail } = useToast();
  const { data, loading, error, reload } = useApi<Row>('/front-desk/my/couriers');
  const [req, setReq] = useState(false);
  const [confirm, setConfirm] = useState<Row | null>(null);
  const [auth, setAuth] = useState<Row | null>(null);
  const [colleague, setColleague] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const opts = useApi<Row[]>(auth ? '/employees/options' : null, undefined, [auth?.id]);
  if (loading && !data) return <Spinner />;
  if (error) return /module_disabled|switched off/i.test(error) ? null : <ErrorBox message={error} />;
  if (!data) return null;
  const waiting = data.inward.filter((r: Row) => r.open);
  const act = async (fn: () => Promise<unknown>, msg: string) => { setBusy(true); try { await fn(); toast(msg); setConfirm(null); setAuth(null); reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <div className="space-y-4" data-testid="my-couriers">
      <Card>
        <CardHeader title="Couriers for me" subtitle={waiting.length ? `${waiting.length} waiting at the front desk` : 'Nothing waiting at the front desk'} icon={PackageOpen} />
        {!data.inward.length ? <Empty title="No couriers received for you yet" icon={PackageOpen} /> : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {data.inward.map((r: Row) => (
              <div key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{r.package_type}{r.packages > 1 ? ` × ${r.packages}` : ''} from {r.sender_name}{r.sender_company ? `, ${r.sender_company}` : ''}</div>
                  <div className="muted text-xs">{r.receipt_no} · {r.courier_company}{r.awb ? ` · ${r.awb}` : ''} · received {fmtDateTime(r.received_at)} at {r.branch_name}{r.recipient_employee_id !== data.me && r.recipient_name ? ` · for ${r.recipient_name}` : ''}</div>
                  {r.collected_at && <div className="muted text-xs">Collected {fmtDateTime(r.collected_at)} by {r.collected_by_name}</div>}
                  {r.authorised_name && r.open && <div className="text-xs text-violet-600">Authorised collector: {r.authorised_name}</div>}
                </div>
                <StatusBadge status={r.status} labels={CIN_STATUS} />
                {r.open && data.ack_method !== 'otp' && data.ack_method !== 'signature' && <Button size="sm" icon={Check} onClick={() => setConfirm(r)}>I have collected it</Button>}
                {r.open && (data.ack_method === 'otp' || data.ack_method === 'signature') && <span className="muted text-xs">Collect at the desk ({data.ack_method === 'otp' ? 'you will receive a code' : 'signature'})</span>}
                {r.open && !r.on_behalf_of && r.authorised_employee_id !== undefined && <Button size="sm" variant="ghost" icon={UserCheck} onClick={() => { setAuth(r); setColleague(r.authorised_employee_id ?? ''); }}>Someone else will collect</Button>}
              </div>
            ))}
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="My outgoing couriers" subtitle="Ask the front desk to send a document or parcel" icon={Truck} actions={<Button size="sm" icon={Plus} onClick={() => setReq(true)}>Request dispatch</Button>} />
        {!data.outward.length ? <Empty title="No dispatch requests" icon={Truck} /> : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {data.outward.map((r: Row) => (
              <div key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{r.recipient_name}, {r.city} {r.pincode}</div>
                  <div className="muted text-xs">{r.dispatch_no} · {r.package_description}{r.courier_company ? ` · ${r.courier_company}` : ''}{r.awb ? ` · AWB ${r.awb}` : ''}{r.expected_delivery ? ` · expected ${fmtDate(r.expected_delivery)}` : ''}{r.delivered_at ? ` · delivered ${fmtDate(r.delivered_at)}` : ''}</div>
                </div>
                <StatusBadge status={r.status} labels={COUT_STATUS} />
                {r.tracking_url && <a href={r.tracking_url} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-emerald-700 hover:underline">Track</a>}
                {['requested', 'ready'].includes(r.status) && <Button size="sm" variant="ghost" icon={X} loading={busy} onClick={() => act(() => api.post(`/front-desk/my/couriers/out/${r.id}/cancel`), 'Request cancelled')}>Cancel</Button>}
              </div>
            ))}
          </div>
        )}
      </Card>
      <DispatchForm open={req} meta={null} mode="self" packageTypes={data.package_types} onClose={() => setReq(false)} onDone={() => { setReq(false); reload(); }} />
      <Modal open={!!confirm} onClose={() => setConfirm(null)} size="sm" title="Confirm collection" subtitle={confirm ? `${confirm.receipt_no} · ${confirm.package_type} from ${confirm.sender_name}` : ''}
        footer={<><Button variant="secondary" onClick={() => setConfirm(null)}>Not yet</Button><Button icon={Check} loading={busy} onClick={() => act(() => api.post(`/front-desk/my/couriers/in/${confirm!.id}/acknowledge`), 'Collection acknowledged')}>Yes, I have it</Button></>}>
        <p className="text-sm">Confirm only after the parcel is in your hands. This is recorded with the time and cannot be undone.</p>
      </Modal>
      <Modal open={!!auth} onClose={() => setAuth(null)} size="sm" title="Authorise a colleague to collect" subtitle={auth?.receipt_no}
        footer={<><Button variant="secondary" onClick={() => setAuth(null)}>Cancel</Button><Button loading={busy} onClick={() => act(() => api.post(`/front-desk/my/couriers/in/${auth!.id}/authorise`, { employee_id: colleague || null }), colleague ? 'Colleague authorised' : 'Authorisation withdrawn')}>Save</Button></>}>
        <Field label="Colleague"><select className="input" aria-label="Colleague" value={colleague} onChange={(e) => setColleague(e.target.value)}><option value="">— Nobody (I will collect) —</option>{(opts.data ?? []).filter((e) => e.id !== data.me).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
      </Modal>
    </div>
  );
}
