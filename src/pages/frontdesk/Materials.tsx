// Front Desk — Material Inward / Outward Register: entries with printable material gate passes (QR), outward approval,
// returnable tracking with partial returns, and the pending-returns register. Records are never deleted.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlarmClock, ArrowDownToLine, ArrowUpFromLine, Ban, CheckCircle2, ClipboardCheck, Package, Plus, Printer, RefreshCw, RotateCcw, ShieldCheck, Undo2, XCircle } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../../lib/ctx.tsx';
import { fmtDate, fmtDateTime } from '../../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table, Tabs } from '../../components/ui.tsx';
import { CaptureField, EmployeePicker, FdFile, ModuleOff, QrCode, ScanInput, StatusBadge, esc, newIdemKey, printHtml, qrDataUrl, useFdMeta } from '../../components/fd.tsx';
import type { EmpOpt, FdMeta } from '../../components/fd.tsx';
import { MATERIAL_UNITS, MAT_STATUS } from '../../../shared/frontDesk.ts';

export interface MatRow {
  id: string; pass_no: string; qr: string; branch_id: string; branch_name: string; direction: 'in' | 'out'; txn_at: string; description: string; category: string; quantity: number; unit: string;
  serial_no: string | null; asset: { id: string; collection: string; label: string; tag: string | null } | null; item_condition: string | null; vendor: string | null; carrier_name: string | null;
  carrier_phone: string | null; vehicle_no: string | null; responsible: { id: string; code: string; name: string; designation: string | null } | null; department: string | null; purpose: string | null;
  returnable: boolean; expected_return: string | null; returned_qty: number; outstanding: number; actual_return_at: string | null; status: string; approval_status: string; approved_by: string | null;
  approved_at: string | null; approval_note: string | null; has_photo: boolean; has_challan: boolean; receptionist_name: string | null; remarks: string | null; overdue: boolean; exit_verified: boolean;
  can_approve: boolean; created_at: string;
  history?: { at: string; by: string; action: string; note?: string; reason?: string; quantity?: number }[]; returns?: { id: string; quantity: number; returned_at: string; item_condition: string | null; received_by_name: string; remarks: string | null }[];
}
type TabKey = 'inward' | 'outward' | 'pending';

export async function printMaterialPass(m: MatRow, title = 'MATERIAL GATE PASS') {
  const img = await qrDataUrl(m.qr, 220);
  const row = (k: string, v: unknown) => `<tr><th style="width:38%">${esc(k)}</th><td>${esc(v ?? '—')}</td></tr>`;
  printHtml(`Material pass ${m.pass_no}`, `<div style="max-width:170mm;margin:0 auto;border:2px solid #0f172a;border-radius:10px;padding:14px">
    <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start"><div><p class="muted" style="margin:0;font-size:11px;letter-spacing:.2em">${esc(title)}</p>
    <h2 style="margin:4px 0">${m.direction === 'in' ? 'Material Inward' : 'Material Outward'} · ${esc(m.pass_no)}</h2><p class="muted" style="margin:0;font-size:12px">${esc(m.branch_name)} · ${esc(fmtDateTime(m.txn_at))}</p></div>
    <img src="${img}" style="width:34mm;height:34mm"/></div>
    <table style="margin-top:10px">${row('Description', m.description)}${row('Category', m.category)}${row('Quantity', `${m.quantity} ${m.unit}`)}${row('Serial / asset no.', [m.serial_no, m.asset?.label].filter(Boolean).join(' / ') || '—')}
    ${row('Condition', m.item_condition)}${row(m.direction === 'in' ? 'From / vendor' : 'Purpose', m.direction === 'in' ? m.vendor : m.purpose)}${row('Carrier', [m.carrier_name, m.carrier_phone, m.vehicle_no].filter(Boolean).join(' · ') || '—')}
    ${row('Responsible employee', m.responsible ? `${m.responsible.name} (${m.responsible.code})` : '—')}${row('Department', m.department)}${row('Returnable', m.returnable ? `Yes — return by ${fmtDate(m.expected_return)}` : 'No')}
    ${row('Approval', m.approval_status === 'not_required' ? 'Not required' : `${m.approval_status}${m.approved_by ? ' by ' + m.approved_by : ''}`)}${row('Status', MAT_STATUS[m.status] ?? m.status)}${row('Recorded by', m.receptionist_name)}</table>
    <div style="display:flex;justify-content:space-between;margin-top:36px;font-size:11px"><span>Carrier signature</span><span>Security</span><span>Authorised signatory</span></div></div>`);
}

function CreateModal({ open, onClose, meta, direction, onDone }: { open: boolean; onClose: () => void; meta: FdMeta; direction: 'in' | 'out'; onDone: (m: MatRow) => void }) {
  const { fail } = useToast();
  const { today, branch: appBranch } = useApp();
  const { user } = useAuth();
  const st = meta.settings.materials;
  const defBranch = [appBranch, user?.branch_id, meta.branches.length === 1 ? meta.branches[0].id : ''].find((b) => b && meta.branches.some((x) => x.id === b)) ?? '';
  const blank = { branch_id: defBranch, description: '', category: st.categories[0] ?? '', quantity: '1', unit: 'Nos', serial_no: '', item_condition: 'Good', vendor: '', carrier_name: '', carrier_phone: '', vehicle_no: '', purpose: '', returnable: false, expected_return: '', remarks: '' };
  const [f, setF] = useState(blank);
  const [emp, setEmp] = useState<EmpOpt | null>(null);
  const [asset, setAsset] = useState<{ id: string; label: string } | null>(null);
  const [assetQ, setAssetQ] = useState('');
  const [assets, setAssets] = useState<{ id: string; label: string }[]>([]);
  const [photo, setPhoto] = useState<string | null>(null);
  const [challan, setChallan] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newIdemKey());
  useEffect(() => { if (open) { setF(blank); setEmp(null); setAsset(null); setPhoto(null); setChallan(null); setKey(newIdemKey()); } }, [open]); // eslint-disable-line
  useEffect(() => { if (!assetQ) { setAssets([]); return; } const t = setTimeout(() => api.get<{ id: string; label: string }[]>('/front-desk/materials/assets', { q: assetQ }).then(setAssets, () => setAssets([])), 200); return () => clearTimeout(t); }, [assetQ]);
  const approval = direction === 'out' && (st.outward_approval === 'always' || (st.outward_approval === 'returnable' && f.returnable));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const r = await api.post<MatRow>('/front-desk/materials', { ...f, direction, quantity: Number(f.quantity), responsible_employee_id: emp?.id ?? null, asset_id: asset?.id ?? null, photo, challan, idempotency_key: key });
      onDone(r);
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open={open} onClose={onClose} size="xl" title={direction === 'in' ? 'Record material inward' : 'Create material outward pass'} subtitle={approval ? 'This outward pass needs approval before the material can leave.' : undefined}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => (document.getElementById('mat-form') as HTMLFormElement).requestSubmit()}>{approval ? 'Submit for approval' : 'Save & print pass'}</Button></>}>
      <form id="mat-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {meta.branches.length > 1 && <Field label="Branch" required><select className="input" required value={f.branch_id} onChange={set('branch_id')}><option value="">Select…</option>{meta.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
        <Field label="Material description" required className="sm:col-span-2"><input className="input" required maxLength={300} value={f.description} onChange={set('description')} /></Field>
        <Field label="Category" required><select className="input" required value={f.category} onChange={set('category')}>{st.categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <div className="grid grid-cols-2 gap-2"><Field label="Quantity" required><input type="number" min="0.001" step="any" className="input" required value={f.quantity} onChange={set('quantity')} /></Field>
          <Field label="Unit" required><select className="input" value={f.unit} onChange={set('unit')}>{MATERIAL_UNITS.map((u) => <option key={u}>{u}</option>)}</select></Field></div>
        <Field label="Serial / asset number"><input className="input" maxLength={80} value={f.serial_no} onChange={set('serial_no')} /></Field>
        <Field label="Link company asset / tool (optional)">
          {asset ? <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"><span>{asset.label}</span><button type="button" className="muted hover:text-rose-600" aria-label="Clear asset" onClick={() => setAsset(null)}><XCircle className="size-4" /></button></div>
            : <div className="relative"><input className="input" placeholder="Search asset tag or tool ID" value={assetQ} onChange={(e) => setAssetQ(e.target.value)} />
              {!!assets.length && <div className="absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">{assets.map((a) => <button type="button" key={a.id} className="block w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => { setAsset(a); setAssetQ(''); setAssets([]); }}>{a.label}</button>)}</div>}</div>}
        </Field>
        <Field label="Condition"><select className="input" value={f.item_condition} onChange={set('item_condition')}>{['New', 'Good', 'Fair', 'Damaged', 'Under repair'].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <div className="sm:col-span-2 lg:col-span-1"><span className="label">{direction === 'in' ? 'Received for (employee)' : 'Responsible employee'}{direction === 'out' && <span className="text-rose-500"> *</span>}</span><EmployeePicker value={emp} onChange={setEmp} branch={f.branch_id || undefined} label="Responsible employee" required={direction === 'out'} />{emp?.department && <p className="muted mt-1 text-[11px]">Department: {emp.department}</p>}</div>
        {direction === 'in' && <Field label="Received from / vendor"><input className="input" maxLength={120} value={f.vendor} onChange={set('vendor')} /></Field>}
        <Field label="Carrier name"><input className="input" maxLength={120} value={f.carrier_name} onChange={set('carrier_name')} /></Field>
        <Field label="Carrier phone"><input className="input" inputMode="tel" maxLength={15} value={f.carrier_phone} onChange={set('carrier_phone')} /></Field>
        <Field label="Vehicle number"><input className="input" maxLength={15} placeholder="MH12AB1234" value={f.vehicle_no} onChange={set('vehicle_no')} /></Field>
        <Field label="Purpose" className="sm:col-span-2"><input className="input" maxLength={300} value={f.purpose} onChange={set('purpose')} /></Field>
        <div className="flex items-end gap-3"><label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={f.returnable} onChange={(e) => setF({ ...f, returnable: e.target.checked })} />Returnable</label>
          {f.returnable && <Field label="Expected return" required className="flex-1"><input type="date" className="input" required min={today} value={f.expected_return} onChange={set('expected_return')} /></Field>}</div>
        {st.photo !== 'disabled' && <div><span className="label">Material photo{st.photo === 'mandatory' && <span className="text-rose-500"> *</span>}</span><CaptureField value={photo} onChange={setPhoto} label="Material photo" required={st.photo === 'mandatory'} /></div>}
        <div><span className="label">Challan / invoice</span><CaptureField value={challan} onChange={setChallan} label="Challan" pdf /></div>
        <Field label="Remarks" className="sm:col-span-2 lg:col-span-3"><textarea className="input" rows={2} maxLength={500} value={f.remarks} onChange={set('remarks')} /></Field>
      </form>
    </Modal>
  );
}

type Ask = { kind: 'approve' | 'reject' | 'cancel' | 'close' | 'verify' } | { kind: 'return' };
function DetailModal({ id, onClose, meta, onChanged }: { id: string | null; onClose: () => void; meta: FdMeta; onChanged: () => void }) {
  const d = useApi<MatRow>(id ? `/front-desk/materials/${id}` : null, undefined, [id]);
  const { toast, fail } = useToast();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [note, setNote] = useState('');
  const [qty, setQty] = useState('');
  const [cond, setCond] = useState('Good');
  const [busy, setBusy] = useState(false);
  const m = d.data;
  const security = meta.scope.mode === 'security';
  const doIt = async () => {
    if (!ask || !m) return;
    setBusy(true);
    try {
      if (ask.kind === 'approve' || ask.kind === 'reject') await api.post(`/front-desk/materials/${m.id}/decision`, { decision: ask.kind, note });
      else if (ask.kind === 'return') await api.post(`/front-desk/materials/${m.id}/returns`, { quantity: Number(qty), item_condition: cond, remarks: note, idempotency_key: newIdemKey() });
      else if (ask.kind === 'cancel') await api.post(`/front-desk/materials/${m.id}/cancel`, { reason: note });
      else if (ask.kind === 'close') await api.post(`/front-desk/materials/${m.id}/close`, { remarks: note });
      else await api.post(`/front-desk/materials/${m.id}/verify-exit`, {});
      toast({ approve: 'Approved.', reject: 'Rejected.', return: 'Return recorded.', cancel: 'Pass cancelled.', close: 'Entry closed.', verify: 'Exit verified.' }[ask.kind]);
      setAsk(null); setNote(''); setQty(''); d.reload(); onChanged();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const canReturn = !!m && meta.scope.edit && m.returnable && ['out', 'partially_returned', 'open'].includes(m.status) && m.outstanding > 0;
  return (
    <Modal open={!!id} onClose={onClose} size="lg" title={m ? `${m.direction === 'in' ? 'Inward' : 'Outward'} ${m.pass_no}` : 'Material pass'} subtitle={m ? `${m.branch_name} · ${fmtDateTime(m.txn_at)}` : undefined}
      footer={m && <>
        <Button variant="secondary" icon={Printer} onClick={() => printMaterialPass(m, meta.settings.branding.pass_title === 'VISITOR PASS' ? 'MATERIAL GATE PASS' : meta.settings.branding.pass_title)}>Print pass</Button>
        {m.can_approve && meta.scope.approve && <><Button variant="softDanger" icon={XCircle} onClick={() => setAsk({ kind: 'reject' })}>Reject</Button><Button icon={CheckCircle2} onClick={() => setAsk({ kind: 'approve' })}>Approve</Button></>}
        {m.direction === 'out' && meta.scope.edit && !m.exit_verified && !['pending_approval', 'rejected', 'cancelled'].includes(m.status) && <Button variant="soft" icon={ShieldCheck} onClick={() => setAsk({ kind: 'verify' })}>Verify exit</Button>}
        {canReturn && <Button icon={Undo2} onClick={() => { setQty(String(m.outstanding)); setAsk({ kind: 'return' }); }}>Record return</Button>}
        {!security && meta.scope.edit && m.status === 'open' && !m.returnable && <Button variant="soft" icon={ClipboardCheck} onClick={() => setAsk({ kind: 'close' })}>Close</Button>}
        {!security && meta.scope.edit && ['pending_approval', 'open', 'out'].includes(m.status) && m.returned_qty === 0 && !m.exit_verified && <Button variant="ghost" icon={Ban} onClick={() => setAsk({ kind: 'cancel' })}>Cancel pass</Button>}
      </>}>
      {d.loading && !m ? <Spinner /> : d.error ? <ErrorBox message={d.error} /> : m && (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-start gap-4">
            <QrCode value={m.qr} size={110} label={`QR for ${m.pass_no}`} />
            <div className="min-w-0 flex-1">
              <p className="text-lg font-bold">{m.description}</p>
              <p className="muted text-sm">{m.quantity} {m.unit} · {m.category}{m.serial_no ? ` · S/N ${m.serial_no}` : ''}</p>
              <div className="mt-2 flex flex-wrap gap-2"><StatusBadge status={m.status} labels={MAT_STATUS} />{m.returnable && <Badge tone="info" label={`Outstanding ${m.outstanding} ${m.unit}`} />}{m.overdue && <Badge tone="bad" label="Return overdue" />}{m.exit_verified && <Badge tone="good" label="Exit verified" />}</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Info label="Responsible" value={m.responsible ? `${m.responsible.name} (${m.responsible.code})` : '—'} /><Info label="Department" value={m.department ?? '—'} />
            <Info label="Linked asset" value={m.asset?.label ?? '—'} /><Info label={m.direction === 'in' ? 'From / vendor' : 'Purpose'} value={(m.direction === 'in' ? m.vendor : m.purpose) ?? '—'} />
            <Info label="Carrier" value={[m.carrier_name, m.carrier_phone, m.vehicle_no].filter(Boolean).join(' · ') || '—'} /><Info label="Condition" value={m.item_condition ?? '—'} />
            <Info label="Expected return" value={m.returnable ? fmtDate(m.expected_return) : 'Not returnable'} /><Info label="Returned" value={m.returnable ? `${m.returned_qty} ${m.unit}${m.actual_return_at ? ` · ${fmtDateTime(m.actual_return_at)}` : ''}` : '—'} />
            <Info label="Approval" value={m.approval_status === 'not_required' ? 'Not required' : `${m.approval_status}${m.approved_by ? ` · ${m.approved_by}` : ''}${m.approval_note ? ` — ${m.approval_note}` : ''}`} />
            <Info label="Recorded by" value={m.receptionist_name ?? '—'} /><Info label="Remarks" value={m.remarks ?? '—'} />
          </div>
          {(m.has_photo || m.has_challan) && <div className="flex flex-wrap gap-4">{m.has_photo && <FdFile kind="mat" id={m.id} field="photo_key" alt="material photo" className="size-24 rounded-lg" />}{m.has_challan && <FdFile kind="mat" id={m.id} field="challan_key" alt="challan" link />}</div>}
          {!!m.returns?.length && <div><p className="label">Returns</p><Table head={['When', 'Quantity', 'Condition', 'Received by', 'Remarks']}>{m.returns.map((r) => <tr key={r.id}><td className="td">{fmtDateTime(r.returned_at)}</td><td className="td">{r.quantity} {m.unit}</td><td className="td">{r.item_condition ?? '—'}</td><td className="td">{r.received_by_name}</td><td className="td">{r.remarks ?? '—'}</td></tr>)}</Table></div>}
          <div><p className="label">History</p><ol className="space-y-1 text-sm">{(m.history ?? []).map((x, i) => <li key={i}><span className="muted text-xs">{fmtDateTime(x.at)}</span> · <b>{x.action}</b> · {x.by}{x.note ? ` — ${x.note}` : ''}{x.reason ? ` — ${x.reason}` : ''}{x.quantity ? ` (${x.quantity})` : ''}</li>)}</ol></div>
        </div>
      )}
      <Modal open={!!ask} onClose={() => setAsk(null)} size="sm" title={ask ? { approve: 'Approve outward pass', reject: 'Reject outward pass', return: 'Record return', cancel: 'Cancel material pass', close: 'Close inward entry', verify: 'Verify exit at gate' }[ask.kind] : ''}
        footer={<><Button variant="secondary" onClick={() => setAsk(null)}>Back</Button><Button loading={busy} variant={ask?.kind === 'reject' || ask?.kind === 'cancel' ? 'danger' : 'primary'} onClick={doIt}>Confirm</Button></>}>
        {ask?.kind === 'return' && m && <div className="grid gap-3"><p className="text-sm">Outstanding: <b>{m.outstanding} {m.unit}</b>. A partial return is allowed; more than the outstanding quantity is refused.</p>
          <Field label="Quantity returned" required><input type="number" className="input" min="0.001" step="any" max={m.outstanding} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Condition"><select className="input" value={cond} onChange={(e) => setCond(e.target.value)}>{['Good', 'Fair', 'Damaged', 'Incomplete'].map((c) => <option key={c}>{c}</option>)}</select></Field></div>}
        {ask?.kind === 'verify' && <p className="text-sm">Confirm the material matches this pass and is leaving now.</p>}
        {ask?.kind === 'approve' && <p className="mb-2 text-sm">Allow this material to leave the premises?</p>}
        {ask && ask.kind !== 'verify' && <Field label={ask.kind === 'reject' || ask.kind === 'cancel' ? 'Reason (required)' : 'Remarks'}><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
      </Modal>
    </Modal>
  );
}

export default function Materials() {
  const meta = useFdMeta();
  const [sp, setSp] = useSearchParams();
  const { toast, fail } = useToast();
  const tab = (['inward', 'outward', 'pending'].includes(sp.get('tab') ?? '') ? sp.get('tab') : 'inward') as TabKey;
  const status = sp.get('status') ?? '';
  const [q, setQ] = useState('');
  const [create, setCreate] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const on = !!meta?.settings.modules.materials;
  const list = useApi<MatRow[]>(on ? '/front-desk/materials' : null, { tab, status: status || undefined, q: q || undefined }, [tab, status]);
  const pend = useApi<MatRow[]>(on ? '/front-desk/materials' : null, { tab: 'pending' });
  const appr = useApi<MatRow[]>(on ? '/front-desk/materials' : null, { tab: 'approvals' });
  if (!meta) return <Spinner />;
  if (!on) return <ModuleOff name="Material Register" />;
  const nav = (t: TabKey, s = '') => { const n = new URLSearchParams(); n.set('tab', t); if (s) n.set('status', s); setSp(n, { replace: true }); };
  const refresh = () => { list.reload(); pend.reload(); appr.reload(); };
  const canCreate = meta.scope.create && meta.scope.mode !== 'security';
  const verify = async (code: string) => {
    setVerifying(true);
    try { const r = await api.get<{ id: string; kind: string }>('/front-desk/verify', { code }); if (r.kind !== 'material') throw new Error('This code is not a material pass.'); setOpen(r.id); } catch (e) { fail(e); } finally { setVerifying(false); }
  };
  const rows = list.data ?? [];
  const statuses = tab === 'inward' ? ['open', 'partially_returned', 'returned', 'closed', 'cancelled'] : tab === 'outward' ? ['pending_approval', 'out', 'partially_returned', 'returned', 'closed', 'rejected', 'cancelled'] : [];
  return (
    <>
      <PageHeader title="Material Register" icon={Package} subtitle="Material inward and outward with gate passes, approvals and returnable tracking."
        actions={<div className="flex gap-2"><Button variant="secondary" icon={RefreshCw} onClick={refresh}>Refresh</Button>
          {canCreate && <><Button variant="secondary" icon={ArrowDownToLine} onClick={() => { nav('inward'); setCreate(true); }}>Inward</Button><Button icon={ArrowUpFromLine} onClick={() => { nav('outward'); setCreate(true); }}>Outward</Button></>}</div>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Pending returns" value={pend.data?.length ?? '—'} icon={RotateCcw} tone="sky" onClick={() => nav('pending')} />
        <Stat label="Overdue returns" value={pend.data ? pend.data.filter((m) => m.overdue).length : '—'} icon={AlarmClock} tone="rose" onClick={() => nav('pending', 'overdue')} />
        <Stat label="Awaiting approval" value={appr.data?.length ?? '—'} icon={ClipboardCheck} tone="amber" onClick={() => nav('outward', 'pending_approval')} />
        <Card className="flex items-center p-3"><div className="w-full"><ScanInput onSubmit={verify} busy={verifying} placeholder="Scan QR or MAT-… number" label="Material pass number" /></div></Card>
      </div>
      <Tabs<TabKey> value={tab} onChange={(t) => nav(t)} tabs={[{ key: 'inward', label: 'Material Inward' }, { key: 'outward', label: 'Material Outward', count: appr.data?.length }, { key: 'pending', label: 'Pending Returns', count: pend.data?.length }]} />
      <Card>
        <CardHeader title={{ inward: 'Material inward register', outward: 'Material outward register', pending: 'Pending returns' }[tab]} subtitle={status ? `Filter: ${status === 'overdue' ? 'Overdue' : MAT_STATUS[status] ?? status}` : undefined}
          actions={<div className="flex flex-wrap items-end gap-2">
            {tab === 'pending' ? <Field label="Show"><select className="input" aria-label="Status filter" value={status} onChange={(e) => nav(tab, e.target.value)}><option value="">All outstanding</option><option value="overdue">Overdue only</option></select></Field>
              : <Field label="Status"><select className="input" aria-label="Status filter" value={status} onChange={(e) => nav(tab, e.target.value)}><option value="">All</option>{statuses.map((s) => <option key={s} value={s}>{MAT_STATUS[s]}</option>)}</select></Field>}
            <Field label="Search"><input className="input" placeholder="Pass no., item, serial, employee" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          </div>} />
        {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} /></div> : !rows.length ? <Empty icon={Package} title="No entries" hint={tab === 'pending' ? 'No returnable material is outstanding.' : 'Nothing recorded for this filter yet.'} /> : (
          <Table head={['Pass', 'Material', 'Qty', tab === 'inward' ? 'From' : 'Responsible', 'Return', 'Status', '']}>
            {rows.map((m) => (
              <tr key={m.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40" onClick={() => setOpen(m.id)}>
                <td className="td"><p className="font-mono text-xs font-bold">{m.pass_no}</p><p className="muted text-xs">{fmtDateTime(m.txn_at)}</p></td>
                <td className="td"><p className="font-semibold">{m.description}</p><p className="muted text-xs">{m.category}{m.serial_no ? ` · ${m.serial_no}` : ''}{m.asset ? ` · ${m.asset.label}` : ''}</p></td>
                <td className="td">{m.quantity} {m.unit}{m.returnable && m.returned_qty > 0 && <p className="muted text-xs">Returned {m.returned_qty}</p>}</td>
                <td className="td">{tab === 'inward' ? (m.vendor ?? '—') : m.responsible ? <>{m.responsible.name}<p className="muted text-xs">{m.responsible.code} · {m.department ?? ''}</p></> : '—'}</td>
                <td className="td text-xs">{m.returnable ? <>{fmtDate(m.expected_return)}{m.overdue && <p className="font-semibold text-rose-600">Overdue</p>}{m.outstanding > 0 && <p className="muted">Outstanding {m.outstanding}</p>}</> : 'Non-returnable'}</td>
                <td className="td"><StatusBadge status={m.status} labels={MAT_STATUS} /></td>
                <td className="td text-right"><Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setOpen(m.id); }}>Open</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <CreateModal open={create} onClose={() => setCreate(false)} meta={meta} direction={tab === 'outward' ? 'out' : 'in'}
        onDone={(m) => { setCreate(false); refresh(); toast(m.status === 'pending_approval' ? `${m.pass_no} submitted for approval.` : `${m.pass_no} recorded.`); if (m.status !== 'pending_approval') void printMaterialPass(m); else setOpen(m.id); }} />
      <DetailModal id={open} onClose={() => setOpen(null)} meta={meta} onChanged={refresh} />
    </>
  );
}

/** Employee self-service: material passes in my name (read-only) */
export function MyMaterials() {
  const mine = useApi<MatRow[]>('/front-desk/my/materials');
  const rows = mine.data ?? [];
  return (
    <Card>
      <CardHeader title="Material in my name" icon={Package} subtitle="Returnable items must be returned by the expected date." />
      {mine.loading && !mine.data ? <Spinner /> : mine.error ? <div className="p-4"><ErrorBox message={mine.error} /></div> : !rows.length ? <Empty icon={Package} title="No material passes" hint="Material issued to or received for you appears here." /> : (
        <Table head={['Pass', 'Material', 'Qty', 'Return by', 'Outstanding', 'Status']}>
          {rows.map((m) => (
            <tr key={m.id}>
              <td className="td"><p className="font-mono text-xs font-bold">{m.pass_no}</p><p className="muted text-xs">{m.direction === 'in' ? 'Inward' : 'Outward'} · {fmtDate(m.txn_at)}</p></td>
              <td className="td">{m.description}<p className="muted text-xs">{m.category}</p></td>
              <td className="td">{m.quantity} {m.unit}</td>
              <td className="td">{m.returnable ? fmtDate(m.expected_return) : '—'}{m.overdue && <p className="text-xs font-semibold text-rose-600">Overdue</p>}</td>
              <td className="td">{m.returnable ? `${m.outstanding} ${m.unit}` : '—'}</td>
              <td className="td"><StatusBadge status={m.status} labels={MAT_STATUS} /></td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
