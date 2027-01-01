// Front Desk — Visitor Management (non-customer visitors only; customer walk-ins and enquiries belong to the CRM).
// Tabs: New Visitor · Expected Visitors · Visitors Inside · Visitor Register · Check in / out by pass. Honours ?tab= and ?status=.
// Named export MyVisitors: the employee self-service panel (pre-register, approve / reject own visitors).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarClock, Check, ClipboardList, DoorOpen, LogIn, LogOut, Pencil, Printer, RefreshCw, Search, ShieldCheck, UserPlus, Users, X } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useApi, useApp, useToast } from '../../lib/ctx.tsx';
import { fmtDateTime } from '../../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Table, Tabs } from '../../components/ui.tsx';
import { CaptureField, EmployeePicker, FdFile, ModuleOff, QrCode, ScanInput, StatusBadge, esc, newIdemKey, printHtml, qrDataUrl, useFdMeta } from '../../components/fd.tsx';
import type { EmpOpt, FdMeta } from '../../components/fd.tsx';
import { VISIT_STATUS, fdQr } from '../../../shared/frontDesk.ts';

type Visit = Record<string, any>;
type TabKey = 'new' | 'expected' | 'inside' | 'register' | 'checkout';
const TAB_KEYS: TabKey[] = ['new', 'expected', 'inside', 'register', 'checkout'];
const ID_STATUSES = ['Not verified', 'Verified — Driving licence', 'Verified — Voter ID', 'Verified — Passport', 'Verified — Company ID card', 'Verified — Other photo ID'];
/** datetime-local values are IST wall time (the application's time zone) */
const istInput = (v: string): string | null => (v ? `${v}:00+05:30` : null);
const istLocal = (iso: Date): string => new Date(iso.getTime() + 5.5 * 3600e3).toISOString().slice(0, 16);

// ───────── printing ─────────
async function photoDataUrl(v: Visit): Promise<string | null> {
  if (!v.has_photo) return null;
  try {
    const b = await api.blob(`/front-desk/files/visit/${v.id}/photo_key`);
    return await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => res(null); r.readAsDataURL(b); });
  } catch { return null; }
}
export async function printVisitorPass(v: Visit, meta: FdMeta, company: Record<string, string>): Promise<void> {
  if (!v.qr_token) throw new Error('This pass cannot be printed in its current status.');
  const br = meta.settings.branding;
  const [qr, photo] = await Promise.all([qrDataUrl(fdQr('V', v.qr_token), 220), meta.settings.visitors.photo !== 'disabled' ? photoDataUrl(v) : Promise.resolve(null)]);
  const logo = br.show_logo ? `<img src="${location.origin}/favicon.svg" alt="" style="height:28px;width:28px">` : '';
  const row = (k: string, val: unknown) => `<tr><th style="width:34%;background:#f8fafc">${esc(k)}</th><td>${esc(val || '—')}</td></tr>`;
  printHtml(`${v.pass_no} — ${br.pass_title}`, `
    <div style="padding:6mm;border:2px solid #0f172a;border-radius:8px;height:calc(100% - 4mm);box-sizing:border-box">
      <div style="display:flex;align-items:center;gap:8px;border-bottom:1px solid #cbd5e1;padding-bottom:4px">${logo}<div><div style="font-weight:700;font-size:13px">${esc(company.name || 'INDO HRMS')}</div><div class="muted" style="font-size:10px">${esc(v.branch_name)}</div></div>
        <div style="margin-left:auto;font-weight:800;font-size:14px;letter-spacing:.06em">${esc(br.pass_title)}</div></div>
      <div style="display:flex;gap:8px;margin:6px 0">
        ${photo ? `<img src="${photo}" alt="" style="width:26mm;height:32mm;object-fit:cover;border-radius:4px;border:1px solid #cbd5e1">` : ''}
        <div style="flex:1"><div style="font-size:18px;font-weight:800">${esc(v.name)}</div><div class="muted" style="font-size:11px">${esc(v.company || '')}</div>
          <div style="font-family:monospace;font-size:13px;font-weight:700;margin-top:4px">${esc(v.pass_no)}</div></div>
        <img src="${qr}" alt="QR" style="width:30mm;height:30mm">
      </div>
      <table>${row('To meet', v.host_name)}${row('Department', v.department)}${row('Branch', v.branch_name)}${row('Visit date', fmtDateTime(v.checked_in_at || v.expected_arrival || v.created_at))}${row('Valid until', v.valid_until ? fmtDateTime(v.valid_until) : `${meta.settings.visitors.pass_validity_hours} h after check-in`)}${row('Accompanying', v.accompanying)}</table>
      <p style="font-size:9px;margin-top:6px" class="muted">${esc(br.footer_note)}</p>
    </div>`, `@page { size: ${br.label_size === 'A4' ? 'A4' : 'A6'}; margin: 4mm } table td,table th{font-size:10px}`);
}
function printEvacuation(data: { generated_at: string; rows: Visit[]; visitors: number; headcount: number }, company: Record<string, string>) {
  const byBranch = new Map<string, Visit[]>();
  for (const v of data.rows) byBranch.set(v.branch_name, [...(byBranch.get(v.branch_name) ?? []), v]);
  const sections = [...byBranch.entries()].map(([b, rows]) => `<h3 style="margin:12px 0 4px">${esc(b)} — ${rows.length} visitors, ${rows.reduce((n, v) => n + 1 + (v.accompanying || 0), 0)} people</h3>
    <table><thead><tr><th>#</th><th>Pass</th><th>Visitor</th><th>Company</th><th>Host</th><th>Accompanying</th><th>Checked in</th><th>Mobile</th><th>Present ✓</th></tr></thead><tbody>
    ${rows.map((v, i) => `<tr><td>${i + 1}</td><td>${esc(v.pass_no)}</td><td>${esc(v.name)}</td><td>${esc(v.company)}</td><td>${esc(v.host_name)}</td><td>${esc(v.accompanying)}</td><td>${esc(fmtDateTime(v.checked_in_at))}</td><td>${esc(v.mobile)}</td><td></td></tr>`).join('')}</tbody></table>`).join('');
  printHtml('Emergency evacuation list — visitors', `<div style="padding:4mm"><h2 style="margin:0">${esc(company.name || 'INDO HRMS')} — Emergency evacuation list (visitors)</h2>
    <p class="muted" style="margin:2px 0 8px">Generated ${esc(fmtDateTime(data.generated_at))} · ${data.visitors} visitors inside · total headcount ${data.headcount} (incl. accompanying persons)</p>
    ${sections || '<p>No visitors are checked in.</p>'}</div>`);
}

// ───────── page ─────────
export default function Visitors() {
  const meta = useFdMeta();
  const [sp, setSp] = useSearchParams();
  if (!meta) return <Spinner />;
  if (!meta.settings.modules.visitors) return <ModuleOff name="Visitor Management" />;
  const sec = meta.scope.mode === 'security';
  const canRegister = meta.scope.create && !sec;
  const tabs = ([
    canRegister && { key: 'new', label: 'New Visitor' }, { key: 'expected', label: 'Expected Visitors' }, { key: 'inside', label: 'Visitors Inside' },
    { key: 'register', label: 'Visitor Register' }, meta.scope.edit && { key: 'checkout', label: 'Check in / out by pass' },
  ].filter(Boolean)) as { key: TabKey; label: string }[];
  const asked = sp.get('tab') as TabKey | null;
  const tab: TabKey = asked && TAB_KEYS.includes(asked) && tabs.some((t) => t.key === asked) ? asked : tabs[0].key;
  const go = (k: TabKey) => setSp(k === 'register' && sp.get('status') ? { tab: k, status: sp.get('status')! } : { tab: k }, { replace: true });
  return (
    <div data-testid="fd-visitors">
      <PageHeader title="Visitor Management" subtitle={sec ? 'Security view — verify passes, check visitors in and out, and see who is inside.' : 'Register, approve, check in and check out non-customer visitors. Customer walk-ins are handled in the CRM.'} icon={Users} />
      <Tabs tabs={tabs} value={tab} onChange={go} />
      {tab === 'new' && <NewVisitor meta={meta} onDone={() => go('inside')} />}
      {(tab === 'expected' || tab === 'inside' || tab === 'register') && <VisitList key={tab} tab={tab} meta={meta} status={tab === 'register' ? sp.get('status') ?? '' : ''}
        onStatus={(st) => setSp(st ? { tab, status: st } : { tab }, { replace: true })} />}
      {tab === 'checkout' && <ByPass meta={meta} />}
    </div>
  );
}

// ───────── new visitor ─────────
const blank = { mobile: '', name: '', company: '', category: '', purpose: '', accompanying: '0', vehicle_no: '', expected_departure: '', remarks: '', id_verification: '', check_in: true };
function NewVisitor({ meta, onDone }: { meta: FdMeta; onDone: () => void }) {
  const { toast, fail } = useToast();
  const { company } = useApp();
  const st = meta.settings.visitors;
  const [f, setF] = useState({ ...blank });
  const [host, setHost] = useState<EmpOpt | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [known, setKnown] = useState<{ found: boolean; name?: string; company?: string; visits?: number; active_pass?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdemKey());
  const [done, setDone] = useState<Visit | null>(null);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const needsApproval = st.approval_required === 'always' || (st.approval_required === 'categories' && st.approval_categories.includes(f.category));
  useEffect(() => {
    const m = f.mobile.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(m)) { setKnown(null); return; }
    let live = true;
    api.get('/front-desk/visitors/lookup', { mobile: m }).then((r) => {
      if (!live) return;
      setKnown(r);
      if (r.found) setF((x) => ({ ...x, name: x.name || r.name || '', company: x.company || r.company || '' }));
    }, () => live && setKnown(null));
    return () => { live = false; };
  }, [f.mobile]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!host) { toast('Select the person to meet.', 'err'); return; }
    if (st.photo === 'mandatory' && !photo) { toast('A visitor photograph is required.', 'err'); return; }
    setBusy(true);
    try {
      const v = await api.post<Visit>('/front-desk/visits', {
        ...f, host_employee_id: host.id, branch_id: host.branch_id, photo: photo ?? undefined, accompanying: Number(f.accompanying || 0),
        expected_departure: istInput(f.expected_departure), id_verification: st.id_verification ? f.id_verification : undefined, check_in: f.check_in && !needsApproval, idempotency_key: idem,
      });
      setDone(v); setF({ ...blank }); setHost(null); setPhoto(null); setKnown(null); setIdem(newIdemKey());
      toast(v.status === 'awaiting_approval' ? `Pass ${v.pass_no} created — waiting for ${v.host_name}'s approval` : v.status === 'checked_in' ? `${v.name} checked in · ${v.pass_no}` : `Pass ${v.pass_no} registered`);
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  return (
    <Card className="p-5">
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-2" data-testid="fd-visitor-form">
        <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 md:col-span-2 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200"><ShieldCheck className="mr-1 inline size-4" />{st.privacy_notice}</div>
        <Field label="Visitor mobile" required hint={known?.found ? `Returning visitor · ${known.visits} earlier visit(s)` : undefined}>
          <input className="input" inputMode="numeric" autoComplete="off" value={f.mobile} onChange={set('mobile')} required placeholder="10-digit mobile" />
        </Field>
        <Field label="Visitor name" required><input className="input" value={f.name} onChange={set('name')} required maxLength={120} /></Field>
        {known?.active_pass && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800 md:col-span-2 dark:bg-amber-500/10 dark:text-amber-300"><AlertTriangle className="mr-1 inline size-4" />This visitor already has an active pass ({known.active_pass}). Check it out or cancel it before registering a new visit.</p>}
        <Field label="Company / organisation"><input className="input" value={f.company} onChange={set('company')} maxLength={120} /></Field>
        <Field label="Visitor category" required>
          <select className="input" value={f.category} onChange={set('category')} required><option value="">Select…</option>{st.categories.map((c) => <option key={c}>{c}</option>)}</select>
        </Field>
        <Field label="Purpose of visit" required className="md:col-span-2"><input className="input" value={f.purpose} onChange={set('purpose')} required maxLength={300} /></Field>
        <div className="md:col-span-2"><EmployeePicker label="Person to meet" required value={host} onChange={setHost} /></div>
        {host && <p className="muted -mt-2 text-xs md:col-span-2">Department: {host.department ?? '—'} · Branch: {host.branch_name ?? '—'}</p>}
        <Field label="Accompanying persons"><input className="input" type="number" min={0} max={50} value={f.accompanying} onChange={set('accompanying')} /></Field>
        <Field label="Vehicle number"><input className="input uppercase" value={f.vehicle_no} onChange={set('vehicle_no')} maxLength={15} placeholder="Optional" /></Field>
        <Field label="Expected departure" hint="Used for overstay alerts"><input className="input" type="datetime-local" value={f.expected_departure} onChange={set('expected_departure')} /></Field>
        {st.id_verification && <Field label="ID verification" hint="Record the status only — never the document number">
          <select className="input" value={f.id_verification} onChange={set('id_verification')}><option value="">Not recorded</option>{ID_STATUSES.map((x) => <option key={x}>{x}</option>)}</select></Field>}
        {st.photo !== 'disabled' && <div className="md:col-span-2"><span className="label">Visitor photo{st.photo === 'mandatory' && <span className="text-rose-500"> *</span>}</span><CaptureField label="Visitor photo" value={photo} onChange={setPhoto} required={st.photo === 'mandatory'} /></div>}
        <Field label="Remarks" className="md:col-span-2"><textarea className="input" rows={2} value={f.remarks} onChange={set('remarks')} maxLength={500} /></Field>
        <div className="flex flex-wrap items-center justify-between gap-3 md:col-span-2">
          {needsApproval ? <p className="text-xs text-amber-700 dark:text-amber-300">This category needs the host's approval before check-in. The host is notified immediately.</p>
            : <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.check_in} onChange={(e) => setF((x) => ({ ...x, check_in: e.target.checked }))} />Check the visitor in now</label>}
          <Button type="submit" icon={UserPlus} loading={busy}>Register visitor</Button>
        </div>
      </form>
      <Modal open={!!done} onClose={() => setDone(null)} title={`Pass ${done?.pass_no ?? ''}`} subtitle={done ? VISIT_STATUS[done.status] : ''}
        footer={<><Button variant="secondary" onClick={() => setDone(null)}>Register another</Button>{done?.status === 'checked_in' && <Button variant="secondary" onClick={() => { setDone(null); onDone(); }}>Visitors inside</Button>}
          {done?.qr_token && <Button icon={Printer} onClick={() => printVisitorPass(done, meta, company).catch(fail)}>Print pass</Button>}</>}>
        {done && <div className="flex items-center gap-4">{done.qr_token && <QrCode value={fdQr('V', done.qr_token)} size={120} label="Visitor pass QR" />}
          <div className="text-sm"><p className="text-lg font-bold">{done.name}</p><p className="muted">{done.company}</p><p>To meet <b>{done.host_name}</b> · {done.department}</p><StatusBadge status={done.status} labels={VISIT_STATUS} /></div></div>}
      </Modal>
    </Card>
  );
}

// ───────── lists ─────────
function VisitList({ tab, meta, status, onStatus }: { tab: 'expected' | 'inside' | 'register'; meta: FdMeta; status: string; onStatus: (s: string) => void }) {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useApi<{ rows: Visit[]; total: number; page_size: number }>('/front-desk/visits', { tab, status: status || undefined, q: term || undefined, from: from || undefined, to: to || undefined, page }, [tab, status, term, from, to, page]);
  const [open, setOpen] = useState<Visit | null>(null);
  const { company } = useApp();
  const { fail } = useToast();
  const [evac, setEvac] = useState(false);
  const rows = data?.rows ?? [];
  const printEvac = async () => { setEvac(true); try { printEvacuation(await api.get('/front-desk/visits/evacuation'), company); } catch (e) { fail(e); } finally { setEvac(false); } };
  const statuses = tab === 'register' ? ['', ...Object.keys(VISIT_STATUS), 'overstay'] : tab === 'expected' ? ['', 'awaiting_approval', 'approved', 'registered'] : [];
  return (
    <Card>
      <CardHeader title={tab === 'expected' ? 'Expected visitors' : tab === 'inside' ? 'Visitors inside' : 'Visitor register'} icon={tab === 'inside' ? DoorOpen : tab === 'expected' ? CalendarClock : ClipboardList}
        subtitle={tab === 'inside' && data ? `${data.total} visitors · ${rows.reduce((n, v) => n + 1 + (v.accompanying || 0), 0)} people incl. accompanying` : data ? `${data.total} record(s)` : undefined}
        actions={<div className="flex gap-2">{tab === 'inside' && <Button variant="danger" size="sm" icon={AlertTriangle} loading={evac} onClick={printEvac}>Emergency evacuation list</Button>}<Button variant="secondary" size="sm" icon={RefreshCw} onClick={reload}>Refresh</Button></div>} />
      <form className="flex flex-wrap items-end gap-2 border-b border-slate-100 px-5 pb-4 dark:border-slate-800" onSubmit={(e) => { e.preventDefault(); setPage(1); setTerm(q.trim()); }}>
        <Field label="Search" className="min-w-48 flex-1"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, pass no., company, host" /></Field>
        {statuses.length > 0 && <Field label="Status"><select aria-label="Status filter" className="input" value={status} onChange={(e) => { setPage(1); onStatus(e.target.value); }}>
          {statuses.map((s) => <option key={s} value={s}>{s === '' ? 'All' : s === 'overstay' ? 'Overstaying' : VISIT_STATUS[s]}</option>)}</select></Field>}
        {tab === 'register' && <><Field label="From"><input className="input" type="date" value={from} onChange={(e) => { setPage(1); setFrom(e.target.value); }} /></Field>
          <Field label="To"><input className="input" type="date" value={to} onChange={(e) => { setPage(1); setTo(e.target.value); }} /></Field></>}
        <Button type="submit" variant="secondary" icon={Search}>Search</Button>
      </form>
      {error ? <div className="p-5"><ErrorBox message={error} /></div> : loading && !data ? <Spinner /> : !rows.length
        ? <Empty title={tab === 'inside' ? 'No visitors are inside right now' : tab === 'expected' ? 'No expected visitors' : 'No visits match these filters'} hint={tab === 'expected' ? 'Visitors registered at the desk or pre-registered by employees appear here until they arrive.' : undefined} />
        : <Table head={['Pass', 'Visitor', 'Host', tab === 'expected' ? 'Expected' : 'Checked in', tab === 'register' ? 'Checked out' : 'Accompanying', 'Status', '']}>
          {rows.map((v) => (
            <tr key={v.id} className={v.overstay ? 'bg-rose-50/60 dark:bg-rose-500/5' : ''}>
              <td className="td font-mono text-xs"><button type="button" className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400" onClick={() => setOpen(v)} aria-label={`Open ${v.pass_no}`}>{v.pass_no}</button></td>
              <td className="td"><div className="font-semibold">{v.name}</div><div className="muted text-xs">{[v.company, v.category, v.mobile].filter(Boolean).join(' · ')}</div></td>
              <td className="td"><div>{v.host_name ?? '—'}</div><div className="muted text-xs">{v.department} · {v.branch_name}</div></td>
              <td className="td text-xs">{fmtDateTime(tab === 'expected' ? v.expected_arrival : v.checked_in_at)}</td>
              <td className="td text-xs">{tab === 'register' ? fmtDateTime(v.checked_out_at) : v.accompanying}</td>
              <td className="td"><StatusBadge status={v.status} labels={VISIT_STATUS} />{v.overstay && <span className="ml-1"><Badge tone="rose" label="Overstay" /></span>}</td>
              <td className="td text-right"><Button size="sm" variant="soft" onClick={() => setOpen(v)}>Open</Button></td>
            </tr>
          ))}
        </Table>}
      {data && data.total > data.page_size && <div className="flex items-center justify-end gap-2 p-3 text-sm">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><span>Page {page} of {Math.ceil(data.total / data.page_size)}</span>
        <Button size="sm" variant="secondary" disabled={page * data.page_size >= data.total} onClick={() => setPage(page + 1)}>Next</Button></div>}
      {open && <VisitDetail visit={open} meta={meta} onClose={() => setOpen(null)} onChanged={(v) => { setOpen(v); reload(); }} />}
    </Card>
  );
}

// ───────── detail + actions ─────────
type Pending = { kind: 'reject' | 'checkout' | 'cancel' | 'no_show' | 'approve' | 'checkin'; title: string; needReason: boolean } | null;
function VisitDetail({ visit, meta, onClose, onChanged }: { visit: Visit; meta: FdMeta; onClose: () => void; onChanged: (v: Visit) => void }) {
  const { toast, fail } = useToast();
  const { company } = useApp();
  const [v, setV] = useState<Visit>(visit);
  const [ask, setAsk] = useState<Pending>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  useEffect(() => { api.get<Visit>(`/front-desk/visits/${visit.id}`).then(setV, () => {}); }, [visit.id]);
  const s = meta.scope, sec = s.mode === 'security';
  const act = async (p: NonNullable<Pending>) => {
    setBusy(true);
    try {
      const url = `/front-desk/visits/${v.id}`;
      const out = p.kind === 'checkin' ? await api.post<Visit>(`${url}/check-in`) : p.kind === 'checkout' ? await api.post<Visit>(`${url}/check-out`, { reason })
        : p.kind === 'approve' || p.kind === 'reject' ? await api.post<Visit>(`${url}/decision`, { decision: p.kind, reason: reason || undefined })
          : await api.post<Visit>(`${url}/cancel`, { reason: reason || undefined, no_show: p.kind === 'no_show' });
      setV(out); onChanged(out); setAsk(null); setReason('');
      toast(`${out.name}: ${VISIT_STATUS[out.status]}`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const canCheckIn = s.edit && (v.status === 'approved' || v.status === 'registered');
  const pendingStates = ['registered', 'awaiting_approval', 'approved'];
  return (
    <Modal open onClose={onClose} size="lg" title={<span className="flex items-center gap-2">{v.name} <StatusBadge status={v.status} labels={VISIT_STATUS} /></span>} subtitle={`${v.pass_no} · ${v.branch_name}`}
      footer={<>
        {v.qr_token && !sec && <Button variant="secondary" icon={Printer} onClick={() => printVisitorPass(v, meta, company).catch(fail)}>Print pass</Button>}
        {s.mode === 'admin' && <Button variant="secondary" icon={Pencil} onClick={() => setEdit(true)}>Correct record</Button>}
        {s.approve && v.status === 'awaiting_approval' && <><Button variant="softDanger" icon={X} onClick={() => setAsk({ kind: 'reject', title: 'Reject this visit?', needReason: true })}>Reject</Button>
          <Button variant="soft" icon={Check} onClick={() => setAsk({ kind: 'approve', title: 'Approve this visit?', needReason: false })}>Approve</Button></>}
        {s.edit && !sec && pendingStates.includes(v.status) && <><Button variant="ghost" onClick={() => setAsk({ kind: 'no_show', title: 'Mark as no-show?', needReason: false })}>No-show</Button>
          <Button variant="ghost" onClick={() => setAsk({ kind: 'cancel', title: 'Cancel this visit?', needReason: true })}>Cancel visit</Button></>}
        {canCheckIn && <Button icon={LogIn} onClick={() => setAsk({ kind: 'checkin', title: `Check in ${v.name}?`, needReason: false })}>Check in</Button>}
        {s.edit && v.status === 'checked_in' && <Button icon={LogOut} onClick={() => setAsk({ kind: 'checkout', title: 'Manual check-out', needReason: true })}>Check out</Button>}
      </>}>
      <div className="grid gap-4 md:grid-cols-[auto_1fr]">
        <div className="flex flex-col items-center gap-2">
          {v.has_photo && <FdFile kind="visit" id={v.id} field="photo_key" alt="Visitor photo" className="h-32 w-28 rounded-xl" />}
          {v.qr_token && <QrCode value={fdQr('V', v.qr_token)} size={112} label="Visitor pass QR" />}
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <Info label="Mobile" value={v.mobile ?? '—'} /><Info label="Company" value={v.company ?? '—'} /><Info label="Category" value={v.category} />
          <Info label="Purpose" value={v.purpose} /><Info label="Person to meet" value={`${v.host_name ?? '—'}${v.host_code ? ` (${v.host_code})` : ''}`} /><Info label="Department" value={v.department ?? '—'} />
          <Info label="Accompanying" value={v.accompanying} /><Info label="Vehicle" value={v.vehicle_no ?? '—'} /><Info label="Expected arrival" value={fmtDateTime(v.expected_arrival)} />
          <Info label="Expected departure" value={fmtDateTime(v.expected_departure)} /><Info label="Checked in" value={fmtDateTime(v.checked_in_at)} /><Info label="Checked out" value={fmtDateTime(v.checked_out_at)} />
          <Info label="Valid until" value={fmtDateTime(v.valid_until)} /><Info label="Receptionist" value={v.receptionist_name ?? '—'} /><Info label="Source" value={v.source === 'pre_registered' ? 'Pre-registered by host' : 'Front desk'} />
          {v.id_verification && <Info label="ID verification" value={v.id_verification} />}
          {v.decision_by && <Info label={v.status === 'rejected' ? 'Rejected by' : 'Approved by'} value={`${v.decision_by}${v.decision_reason ? ` — ${v.decision_reason}` : ''}`} />}
          {v.checkout_reason && <Info label="Check-out reason" value={v.checkout_reason} />}
          {v.remarks && <Info label="Remarks" value={v.remarks} />}
          {v.retention_purged && <Info label="Retention" value="Personal data purged" />}
        </div>
      </div>
      {v.overstay && <p className="mt-3 rounded-lg bg-rose-50 p-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"><AlertTriangle className="mr-1 inline size-4" />Overstaying — past the expected departure or pass validity.</p>}
      {!!v.history?.length && <div className="mt-4"><p className="label">History</p><ol className="space-y-1 text-xs">{v.history.slice().reverse().map((e: any, i: number) => (
        <li key={i} className="flex flex-wrap gap-x-2"><span className="muted">{fmtDateTime(e.at)}</span><b>{e.action}</b><span>{e.by}</span>{e.reason && <span className="muted">— {e.reason}</span>}</li>))}</ol></div>}
      <Modal open={!!ask} onClose={() => { setAsk(null); setReason(''); }} size="sm" title={ask?.title ?? ''}
        footer={<><Button variant="secondary" onClick={() => { setAsk(null); setReason(''); }}>Back</Button>
          <Button variant={ask?.kind === 'reject' || ask?.kind === 'cancel' ? 'danger' : 'primary'} loading={busy} disabled={!!ask?.needReason && !reason.trim()} onClick={() => ask && act(ask)}>Confirm</Button></>}>
        <p className="mb-2 text-sm">{v.name} · {v.pass_no}</p>
        {(ask?.needReason || ask?.kind === 'approve' || ask?.kind === 'no_show') && <Field label={ask?.needReason ? 'Reason' : 'Note (optional)'} required={ask?.needReason}>
          <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus placeholder={ask?.kind === 'checkout' ? 'e.g. Pass not returned; visitor confirmed leaving' : ''} /></Field>}
      </Modal>
      {edit && <CorrectModal v={v} meta={meta} onClose={() => setEdit(false)} onSaved={(x) => { setV(x); onChanged(x); setEdit(false); }} />}
    </Modal>
  );
}

function CorrectModal({ v, meta, onClose, onSaved }: { v: Visit; meta: FdMeta; onClose: () => void; onSaved: (v: Visit) => void }) {
  const { toast, fail } = useToast();
  const [f, setF] = useState({ name: v.name ?? '', company: v.company ?? '', category: v.category ?? '', purpose: v.purpose ?? '', vehicle_no: v.vehicle_no ?? '', accompanying: String(v.accompanying ?? 0), remarks: v.remarks ?? '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const fields: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(f)) if (String(v[k] ?? (k === 'accompanying' ? 0 : '')) !== val) fields[k] = k === 'accompanying' ? Number(val) : val;
    if (!Object.keys(fields).length) { toast('Nothing has changed.', 'err'); return; }
    setBusy(true);
    try { onSaved(await api.post<Visit>(`/front-desk/visits/${v.id}/correct`, { fields, reason })); toast('Record corrected; the change is in the history and audit log.'); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Modal open onClose={onClose} title="Correct visitor record" subtitle="Administrator correction — the reason and before / after values are recorded"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!reason.trim()} onClick={save}>Save correction</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Visitor name"><input className="input" value={f.name} onChange={set('name')} /></Field>
        <Field label="Company"><input className="input" value={f.company} onChange={set('company')} /></Field>
        <Field label="Category"><select className="input" value={f.category} onChange={set('category')}>{[...new Set([f.category, ...meta.settings.visitors.categories])].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Accompanying"><input className="input" type="number" min={0} max={50} value={f.accompanying} onChange={set('accompanying')} /></Field>
        <Field label="Purpose" className="sm:col-span-2"><input className="input" value={f.purpose} onChange={set('purpose')} /></Field>
        <Field label="Vehicle number"><input className="input" value={f.vehicle_no} onChange={set('vehicle_no')} /></Field>
        <Field label="Remarks"><input className="input" value={f.remarks} onChange={set('remarks')} /></Field>
        <Field label="Reason for correction" required className="sm:col-span-2"><textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// ───────── check in / out by QR or pass number ─────────
function ByPass({ meta }: { meta: FdMeta }) {
  const { toast, fail } = useToast();
  const [hit, setHit] = useState<Visit | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'in' | 'out' | null>(null);
  const verify = async (text: string) => {
    setBusy(true); setHit(null);
    try {
      const r = await api.get<Visit>('/front-desk/verify', { code: text });
      if (r.kind !== 'visitor') { toast('This is not a visitor pass.', 'err'); return; }
      setHit(r); setCode(text);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const run = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      const out = await api.post<Visit>(`/front-desk/visits/${confirm === 'in' ? 'check-in' : 'check-out'}-by-code`, { code });
      toast(`${out.name} ${confirm === 'in' ? 'checked in' : 'checked out'} · ${out.pass_no}`);
      setHit(null); setCode(''); setConfirm(null);
    } catch (e) { fail(e); setConfirm(null); } finally { setBusy(false); }
  };
  return (
    <Card className="p-5">
      <p className="mb-3 text-sm">Scan the visitor pass QR code (camera or USB scanner) or type the pass number, then confirm check-in or check-out.</p>
      <ScanInput onSubmit={verify} busy={busy} autoFocus label="Visitor pass" placeholder="Scan QR or type VIS-… pass number" />
      {hit && (
        <div className="mt-4 rounded-2xl border border-slate-200 p-4 dark:border-slate-700" data-testid="fd-visitor-verify">
          <div className="flex flex-wrap items-center gap-2"><p className="text-lg font-bold">{hit.name}</p><StatusBadge status={hit.status} labels={VISIT_STATUS} />
            <Badge tone={hit.valid ? 'emerald' : 'rose'} label={hit.valid ? 'Valid pass' : 'Not valid now'} />{hit.overstay && <Badge tone="rose" label="Overstay" />}</div>
          <p className="muted text-sm">{hit.pass_no} · {hit.company ?? '—'} · to meet {hit.host ?? '—'} ({hit.department ?? '—'}) · {hit.branch}</p>
          {hit.valid_until && <p className="text-sm">Valid until {fmtDateTime(hit.valid_until)} · accompanying {hit.accompanying}</p>}
          <div className="mt-3 flex gap-2">
            {(hit.status === 'approved' || hit.status === 'registered') && <Button icon={LogIn} onClick={() => setConfirm('in')}>Check in</Button>}
            {hit.status === 'checked_in' && <Button icon={LogOut} onClick={() => setConfirm('out')}>Check out</Button>}
            {!['approved', 'registered', 'checked_in'].includes(hit.status) && <p className="text-sm text-amber-700 dark:text-amber-300">No action is possible for a visit that is “{hit.status_label}”.</p>}
          </div>
        </div>
      )}
      <Modal open={!!confirm} onClose={() => setConfirm(null)} size="sm" title={confirm === 'in' ? 'Confirm check-in' : 'Confirm check-out'}
        footer={<><Button variant="secondary" onClick={() => setConfirm(null)}>Back</Button><Button loading={busy} onClick={run}>Confirm</Button></>}>
        <p className="text-sm">{hit?.name} · {hit?.pass_no}</p>
      </Modal>
      {meta.scope.mode === 'security' && <p className="muted mt-4 text-xs">Security view: mobile numbers are masked and remarks are hidden.</p>}
    </Card>
  );
}

// ───────── employee self-service ─────────
const preBlank = { name: '', mobile: '', company: '', category: '', purpose: '', expected_arrival: '', expected_departure: '', accompanying: '0', vehicle_no: '' };
export function MyVisitors() {
  const meta = useFdMeta();
  const { toast, fail } = useToast();
  const { data, loading, error, reload } = useApi<Visit[]>(meta?.settings.modules.visitors && meta.is_employee ? '/front-desk/my/visitors' : null);
  const [form, setForm] = useState(false);
  const [f, setF] = useState({ ...preBlank });
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdemKey());
  const [ask, setAsk] = useState<{ v: Visit; kind: 'approve' | 'reject' | 'cancel' } | null>(null);
  const [reason, setReason] = useState('');
  const [show, setShow] = useState<Visit | null>(null);
  const minArrival = useMemo(() => istLocal(new Date()), []);
  const set = (k: keyof typeof preBlank) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = useCallback(async (e: FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const v = await api.post<Visit>('/front-desk/my/visitors', { ...f, accompanying: Number(f.accompanying || 0), expected_arrival: istInput(f.expected_arrival), expected_departure: istInput(f.expected_departure), idempotency_key: idem });
      toast(`Visitor pre-registered · pass ${v.pass_no}`); setF({ ...preBlank }); setForm(false); setIdem(newIdemKey()); reload();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }, [f, idem, toast, fail, reload]);
  const decide = async () => {
    if (!ask) return; setBusy(true);
    try {
      await api.post(`/front-desk/my/visitors/${ask.v.id}/${ask.kind === 'cancel' ? 'cancel' : 'decision'}`, ask.kind === 'cancel' ? { reason } : { decision: ask.kind, reason: reason || undefined });
      toast(ask.kind === 'approve' ? 'Visit approved — the front desk has been told' : ask.kind === 'reject' ? 'Visit rejected' : 'Visit cancelled'); setAsk(null); setReason(''); reload();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  if (!meta) return <Spinner />;
  if (!meta.settings.modules.visitors) return null;
  if (!meta.is_employee) return null;
  const rows = data ?? [];
  const waiting = rows.filter((v) => v.status === 'awaiting_approval').length;
  return (
    <Card data-testid="fd-my-visitors">
      <CardHeader title="My visitors" icon={Users} subtitle={waiting ? `${waiting} visit(s) waiting for your approval` : 'Visitors coming to meet you'}
        actions={<Button size="sm" icon={UserPlus} onClick={() => setForm(true)}>Pre-register a visitor</Button>} />
      {error ? <div className="p-5"><ErrorBox message={error} /></div> : loading && !data ? <Spinner /> : !rows.length ? <Empty title="No visitors yet" hint="Pre-register an expected visitor so the front desk is ready when they arrive." /> : (
        <Table head={['Visitor', 'Purpose', 'When', 'Status', '']}>
          {rows.map((v) => (
            <tr key={v.id}>
              <td className="td"><div className="font-semibold">{v.name}</div><div className="muted text-xs">{[v.company, v.category, v.pass_no].filter(Boolean).join(' · ')}</div></td>
              <td className="td max-w-64 truncate text-sm">{v.purpose}</td>
              <td className="td text-xs">{fmtDateTime(v.checked_in_at ?? v.expected_arrival ?? v.created_at)}{v.checked_out_at && <div className="muted">out {fmtDateTime(v.checked_out_at)}</div>}</td>
              <td className="td"><StatusBadge status={v.status} labels={VISIT_STATUS} />{v.overstay && <span className="ml-1"><Badge tone="rose" label="Overstay" /></span>}</td>
              <td className="td text-right"><div className="flex justify-end gap-1">
                {v.status === 'awaiting_approval' && <><Button size="sm" variant="soft" icon={Check} onClick={() => setAsk({ v, kind: 'approve' })}>Approve</Button><Button size="sm" variant="softDanger" icon={X} onClick={() => setAsk({ v, kind: 'reject' })}>Reject</Button></>}
                {['approved', 'registered'].includes(v.status) && v.qr_token && <Button size="sm" variant="secondary" onClick={() => setShow(v)}>Pass</Button>}
                {['approved', 'registered', 'awaiting_approval'].includes(v.status) && <Button size="sm" variant="ghost" onClick={() => setAsk({ v, kind: 'cancel' })}>Cancel</Button>}
              </div></td>
            </tr>
          ))}
        </Table>
      )}
      <Modal open={form} onClose={() => setForm(false)} title="Pre-register a visitor" subtitle="Pre-registered visitors are approved automatically; the front desk is notified."
        footer={<><Button variant="secondary" onClick={() => setForm(false)}>Cancel</Button><Button type="submit" form="fd-prereg" loading={busy} icon={UserPlus}>Pre-register</Button></>}>
        <form id="fd-prereg" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <Field label="Visitor name" required><input className="input" value={f.name} onChange={set('name')} required /></Field>
          <Field label="Mobile" required><input className="input" inputMode="numeric" value={f.mobile} onChange={set('mobile')} required /></Field>
          <Field label="Company"><input className="input" value={f.company} onChange={set('company')} /></Field>
          <Field label="Category" required><select className="input" value={f.category} onChange={set('category')} required><option value="">Select…</option>{meta.settings.visitors.categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Purpose" required className="sm:col-span-2"><input className="input" value={f.purpose} onChange={set('purpose')} required /></Field>
          <Field label="Expected arrival" required><input className="input" type="datetime-local" min={minArrival} value={f.expected_arrival} onChange={set('expected_arrival')} required /></Field>
          <Field label="Expected departure"><input className="input" type="datetime-local" value={f.expected_departure} onChange={set('expected_departure')} /></Field>
          <Field label="Accompanying persons"><input className="input" type="number" min={0} max={50} value={f.accompanying} onChange={set('accompanying')} /></Field>
          <Field label="Vehicle number"><input className="input" value={f.vehicle_no} onChange={set('vehicle_no')} /></Field>
          <p className="muted text-xs sm:col-span-2">{meta.settings.visitors.privacy_notice}</p>
        </form>
      </Modal>
      <Modal open={!!ask} onClose={() => { setAsk(null); setReason(''); }} size="sm" title={ask?.kind === 'approve' ? 'Approve visit?' : ask?.kind === 'reject' ? 'Reject visit?' : 'Cancel visit?'}
        footer={<><Button variant="secondary" onClick={() => { setAsk(null); setReason(''); }}>Back</Button>
          <Button variant={ask?.kind === 'approve' ? 'primary' : 'danger'} loading={busy} disabled={ask?.kind === 'reject' && !reason.trim()} onClick={decide}>Confirm</Button></>}>
        <p className="mb-2 text-sm">{ask?.v.name} · {ask?.v.purpose}</p>
        <Field label={ask?.kind === 'reject' ? 'Reason' : 'Note (optional)'} required={ask?.kind === 'reject'}><textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      </Modal>
      <Modal open={!!show} onClose={() => setShow(null)} size="sm" title={`Pass ${show?.pass_no ?? ''}`} subtitle="Share the pass number with your visitor; the desk scans or types it on arrival.">
        {show?.qr_token && <div className="flex flex-col items-center gap-2"><QrCode value={fdQr('V', show.qr_token)} size={160} label="Visitor pass QR" /><p className="font-mono font-bold">{show.pass_no}</p><p className="muted text-xs">Expected {fmtDateTime(show.expected_arrival)}</p></div>}
      </Modal>
    </Card>
  );
}
