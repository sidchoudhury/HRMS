// Electrical Tools Lab & Calibration Store: tool master and inventory, custody and handover, tool gate passes (through the
// existing Staff Movement & Gate Pass workflow), calibration and maintenance with alerts, physical lab audits and valuation.
import { useMemo, useState } from 'react';
import { Zap, Wrench, PackageCheck, PackageX, Gauge, AlertTriangle, Plus, Search, Pencil, Eye, ArrowRightLeft, Undo2, CheckCircle2, Upload, FileText, Download, ClipboardCheck, Tags, DoorOpen, Hammer, Landmark } from 'lucide-react';
import { api, downloadFile, fileToDataUrl, openFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr, titleCase, todayIST } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table, Tabs } from '../components/ui.tsx';

type Tab = 'inventory' | 'custody' | 'passes' | 'calibration' | 'audit';
type Paged<T = any> = { rows: T[]; total: number; page: number; size: number };
const CONDITIONS = ['New', 'Good', 'Fair', 'Needs calibration', 'Damaged'];
const STATUSES = ['available', 'issued', 'under_calibration', 'under_maintenance', 'damaged', 'missing', 'retired'];
const CAL_LABEL: Record<string, string> = { overdue: 'Calibration overdue', due_soon: 'Due within 30 days', ok: 'Calibrated', not_required: 'Not required', not_scheduled: 'Not scheduled' };
const CAL_TONE: Record<string, string> = { overdue: 'overdue', due_soon: 'due_soon', ok: 'verified', not_required: 'not_required', not_scheduled: 'pending' };
const clean = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined));

function Pager({ p, onPage }: { p: Paged; onPage: (n: number) => void }) {
  const pages = Math.max(1, Math.ceil(p.total / p.size));
  if (pages <= 1) return <p className="muted px-4 py-2 text-xs">{p.total} record(s)</p>;
  return (
    <div className="flex items-center justify-between px-4 py-2 text-xs">
      <span className="muted">{p.total} record(s) · page {p.page} of {pages}</span>
      <div className="flex gap-2"><Button size="sm" variant="secondary" disabled={p.page <= 1} onClick={() => onPage(p.page - 1)}>Previous</Button><Button size="sm" variant="secondary" disabled={p.page >= pages} onClick={() => onPage(p.page + 1)}>Next</Button></div>
    </div>
  );
}

export default function ToolsLab() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>(user!.role === 'employee' ? 'custody' : 'inventory');
  const [tick, setTick] = useState(0);
  const summary = useApi<any>('/tools-lab/summary', undefined, [tick]);
  const refresh = () => setTick((x) => x + 1);
  const s = summary.data;
  const alertCount = s ? s.alerts.calibration_overdue.length + s.alerts.calibration_due_soon.length + s.alerts.maintenance_due.length + s.alerts.repair_pending.length : 0;
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'inventory', label: 'Tool Master & Inventory' }, { key: 'custody', label: 'Active Custody & Handover', count: s?.active_custody || undefined },
    { key: 'passes', label: 'Tool Gate Passes' }, { key: 'calibration', label: 'Calibration & Maintenance', count: alertCount || undefined },
    ...(user!.role === 'employee' ? [] : [{ key: 'audit' as Tab, label: 'Lab Audit & Valuation' }]),
  ];
  return (
    <>
      <PageHeader title="Electrical Tools Lab" badge="NABL" icon={Zap} subtitle="Tool master, custody and handover, tool movement gate passes, calibration certificates, maintenance, physical audits and valuation." />
      {summary.error ? <ErrorBox message={summary.error} /> : !s ? <Spinner /> : (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-6">
          <Stat label="Tools" value={s.total} icon={Wrench} tone="slate" />
          <Stat label="Available" value={s.by_status.available} icon={PackageCheck} />
          <Stat label="Issued" value={s.by_status.issued} icon={ArrowRightLeft} tone="sky" hint={s.alerts.unacknowledged ? `${s.alerts.unacknowledged} not acknowledged` : undefined} />
          <Stat label="In service bay" value={s.by_status.under_calibration + s.by_status.under_maintenance} icon={Gauge} tone="violet" />
          <Stat label="Cal. overdue" value={s.alerts.calibration_overdue.length} icon={AlertTriangle} tone="rose" hint={`${s.alerts.calibration_due_soon.length} due in 30 days`} onClick={() => setTab('calibration')} />
          <Stat label="Missing/damaged" value={s.by_status.missing + s.by_status.damaged} icon={PackageX} tone="amber" />
        </div>
      )}
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'inventory' && <Inventory refresh={refresh} tick={tick} summary={s} />}
      {tab === 'custody' && <Custody refresh={refresh} tick={tick} />}
      {tab === 'passes' && <Passes refresh={refresh} tick={tick} />}
      {tab === 'calibration' && <Calibration refresh={refresh} tick={tick} summary={s} />}
      {tab === 'audit' && <AuditValuation refresh={refresh} tick={tick} summary={s} />}
    </>
  );
}

// ───────── Tool master & inventory ─────────
function Inventory({ refresh, tick, summary }: { refresh: () => void; tick: number; summary: any }) {
  const { user } = useAuth();
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [cat, setCat] = useState(''); const [pg, setPg] = useState(1);
  const list = useApi<Paged>('/tools-lab/tools', { q, status, category: cat, page: pg, size: 25 }, [tick]);
  const [form, setForm] = useState<any | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [cats, setCats] = useState<string[] | null>(null);
  const canManage = !!summary?.can_manage;
  return (
    <Card>
      <CardHeader icon={Wrench} title="Tool master" subtitle="Every instrument with its serial number, condition, calibration state, location and custodian."
        actions={<div className="flex flex-wrap gap-2">
          {user!.role !== 'employee' && <Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile('/tools-lab/export/inventory', `tools-inventory-${todayIST()}.csv`)}>Export CSV</Button>}
          {canManage && <Button size="sm" variant="secondary" icon={Tags} onClick={() => setCats(summary.categories)}>Categories</Button>}
          {canManage && <Button size="sm" icon={Plus} onClick={() => setForm({ calibration_required: true, condition: 'New' })} data-testid="add-tool">Add tool</Button>}
        </div>} />
      <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 pb-3 dark:border-slate-800">
        <div className="relative min-w-56 flex-1"><Search className="absolute top-2.5 left-3 size-4 text-slate-400" /><input className="input !pl-9" placeholder="Search Tool ID, name, serial, custodian…" value={q} onChange={(e) => { setQ(e.target.value); setPg(1); }} /></div>
        <select className="input !w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPg(1); }} aria-label="Status filter"><option value="">All statuses</option>{STATUSES.map((x) => <option key={x} value={x}>{titleCase(x)}</option>)}</select>
        <select className="input !w-auto" value={cat} onChange={(e) => { setCat(e.target.value); setPg(1); }} aria-label="Category filter"><option value="">All categories</option>{(summary?.categories ?? []).map((c: string) => <option key={c}>{c}</option>)}</select>
      </div>
      {list.error ? <div className="p-4"><ErrorBox message={list.error} /></div> : !list.data ? <Spinner /> : list.data.rows.length === 0 ? <Empty title="No tools found" hint={canManage ? 'Register the first instrument with “Add tool”.' : undefined} icon={Wrench} /> : (
        <>
          <Table head={['Tool ID', 'Tool', 'Category', 'Serial no.', 'Status', 'Condition', 'Calibration', 'Custodian', 'Location', '']}>
            {list.data.rows.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30" data-tool={t.tool_id}>
                <td className="td font-mono text-xs font-bold">{t.tool_id}</td>
                <td className="td"><p className="font-semibold">{t.name}</p><p className="muted text-xs">{[t.brand, t.model].filter(Boolean).join(' ') || t.make || ''}</p></td>
                <td className="td text-sm">{t.category ?? '—'}</td>
                <td className="td font-mono text-xs">{t.serial_no ?? '—'}{t.asset_id && <span className="muted block text-[10px]">Linked to Asset Inventory</span>}</td>
                <td className="td"><Badge status={t.status} label={titleCase(t.status)} /></td>
                <td className="td text-sm">{t.condition ?? '—'}</td>
                <td className="td"><Badge status={CAL_TONE[t.calibration_state]} label={CAL_LABEL[t.calibration_state]} />{t.calibration_due && <span className="muted block text-[11px]">Due {fmtDate(t.calibration_due)}</span>}</td>
                <td className="td text-sm">{t.custodian ? `${t.custodian.name} (${t.custodian.code})` : '—'}{t.active_custody?.site && <span className="muted block text-[11px]">{t.active_custody.site}</span>}</td>
                <td className="td text-sm">{t.location ?? '—'}</td>
                <td className="td text-right"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setView(t.id)}>View</Button></td>
              </tr>
            ))}
          </Table>
          <Pager p={list.data} onPage={setPg} />
        </>
      )}
      {form && <ToolForm initial={form} categories={summary?.categories ?? []} onClose={() => setForm(null)} onSaved={() => { setForm(null); list.reload(); refresh(); }} />}
      {view && <ToolDetail id={view} onClose={() => setView(null)} onEdit={(t) => { setView(null); setForm(t); }} onChanged={() => { list.reload(); refresh(); }} />}
      {cats && <Categories initial={cats} onClose={() => setCats(null)} onSaved={() => { setCats(null); refresh(); }} />}
    </Card>
  );
}

function ToolForm({ initial, categories, onClose, onSaved }: { initial: any; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const { user } = useAuth();
  const { branches } = useApp();
  const { toast, fail } = useToast();
  const [f, setF] = useState<any>(initial);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const edit = !!initial.id;
  const calChanged = edit && (f.calibration_due ?? '') !== (initial.calibration_due ?? '');
  const save = async () => {
    setBusy(true);
    try {
      const keys = ['name', 'tool_id', 'category', 'brand', 'model', 'serial_no', 'range', 'description', 'location', 'supplier', 'purchase_date', 'purchase_value', 'current_value', 'condition', 'calibration_required', 'calibration_due', 'next_maintenance', 'reason', 'branch_id'];
      const body = Object.fromEntries(keys.filter((k) => k in f).map((k) => [k, f[k] === '' ? null : f[k]]));
      const r = edit ? await api.put(`/tools-lab/tools/${initial.id}`, body) : await api.post('/tools-lab/tools', body);
      toast(edit ? 'Tool updated' : r.linked_asset ? `Tool registered and linked to asset ${r.linked_asset}` : 'Tool registered');
      onSaved();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const txt = (k: string, label: string, o: { req?: boolean; type?: string; cls?: string } = {}) => (
    <Field label={label} required={o.req} className={o.cls}><input className="input" type={o.type ?? 'text'} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></Field>
  );
  return (
    <Modal open onClose={onClose} size="lg" title={edit ? `Edit ${initial.tool_id}` : 'Register a tool'} subtitle="Tool ID and serial number must be unique. A tool whose serial number is already in Asset Inventory is linked to that asset, not duplicated."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save} disabled={!f.name || !f.tool_id || (calChanged && !f.reason)}>{edit ? 'Save changes' : 'Register tool'}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {txt('tool_id', 'Tool ID', { req: true })}{txt('name', 'Tool name', { req: true })}
        <Field label="Category"><select className="input" value={f.category ?? ''} onChange={(e) => set('category', e.target.value)}><option value="">—</option>{categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
        {txt('serial_no', 'Serial number')}{txt('brand', 'Brand')}{txt('model', 'Model')}{txt('range', 'Range / accuracy')}{txt('location', 'Current location')}
        {txt('supplier', 'Supplier')}{txt('purchase_date', 'Purchase date', { type: 'date' })}{txt('purchase_value', 'Purchase value (₹)', { type: 'number' })}{txt('current_value', 'Current value (₹)', { type: 'number' })}
        <Field label="Current condition"><select className="input" value={f.condition ?? ''} onChange={(e) => set('condition', e.target.value)}><option value="">—</option>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select></Field>
        {txt('next_maintenance', 'Next maintenance due', { type: 'date' })}
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!!f.calibration_required} onChange={(e) => set('calibration_required', e.target.checked)} /> Calibration required (the tool cannot be issued once its calibration is overdue)</label>
        {f.calibration_required && txt('calibration_due', 'Calibration due date', { type: 'date' })}
        {calChanged && <Field label="Reason for changing the calibration date" required className="sm:col-span-2"><input className="input" value={f.reason ?? ''} onChange={(e) => set('reason', e.target.value)} placeholder="Normally the date comes from a calibration certificate" /></Field>}
        {user!.role === 'super_admin' && <Field label="Branch"><select className="input" value={f.branch_id ?? ''} onChange={(e) => set('branch_id', e.target.value)}><option value="">Company-wide</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
        <Field label="Description" className="sm:col-span-2"><textarea className="input" rows={2} value={f.description ?? ''} onChange={(e) => set('description', e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function Categories({ initial, onClose, onSaved }: { initial: string[]; onClose: () => void; onSaved: () => void }) {
  const { toast, fail } = useToast();
  const [list, setList] = useState(initial); const [add, setAdd] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await api.put('/tools-lab/categories', { categories: list }); toast('Categories saved'); onSaved(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} title="Tool categories" subtitle="A category used by a registered tool cannot be removed."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save categories</Button></>}>
      <div className="mb-3 flex gap-2"><input className="input" placeholder="New category" value={add} onChange={(e) => setAdd(e.target.value)} /><Button icon={Plus} disabled={!add.trim() || list.includes(add.trim())} onClick={() => { setList([...list, add.trim()]); setAdd(''); }}>Add</Button></div>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">{list.map((c) => <li key={c} className="flex items-center justify-between py-2 text-sm">{c}<Button size="sm" variant="ghost" onClick={() => setList(list.filter((x) => x !== c))}>Remove</Button></li>)}</ul>
    </Modal>
  );
}

function ToolDetail({ id, onClose, onEdit, onChanged }: { id: string; onClose: () => void; onEdit: (t: any) => void; onChanged: () => void }) {
  const d = useApi<any>(`/tools-lab/tools/${id}`);
  const [issue, setIssue] = useState(false);
  const t = d.data?.tool;
  return (
    <Modal open onClose={onClose} size="xl" title={t ? `${t.tool_id} · ${t.name}` : 'Tool'} subtitle={t ? `${[t.brand, t.model].filter(Boolean).join(' ') || t.make || ''}${t.serial_no ? ' · S/N ' + t.serial_no : ''}` : undefined}
      footer={t?.can_manage && <>{t.status === 'available' && <Button icon={ArrowRightLeft} onClick={() => setIssue(true)}>Issue tool</Button>}<Button variant="secondary" icon={Pencil} onClick={() => onEdit(t)}>Edit</Button></>}>
      {d.error ? <ErrorBox message={d.error} /> : !t ? <Spinner /> : (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-4">
            <Info label="Status" value={<Badge status={t.status} label={titleCase(t.status)} />} /><Info label="Condition" value={t.condition} /><Info label="Category" value={t.category} /><Info label="Location" value={t.location} />
            <Info label="Calibration" value={<><Badge status={CAL_TONE[t.calibration_state]} label={CAL_LABEL[t.calibration_state]} />{t.calibration_due && <span className="muted block text-xs">Due {fmtDate(t.calibration_due)}</span>}</>} />
            <Info label="Maintenance due" value={t.maintenance_due ? fmtDate(t.maintenance_due) : '—'} /><Info label="Custodian" value={t.custodian ? `${t.custodian.name} (${t.custodian.code})` : '—'} />
            <Info label="Linked asset" value={d.data.linked_asset ? `${d.data.linked_asset.tag} (${d.data.linked_asset.asset_type})` : '—'} />
            {t.purchase_value !== undefined && <><Info label="Purchase" value={`${inr(t.purchase_value)}${t.purchase_date ? ' · ' + fmtDate(t.purchase_date) : ''}`} /><Info label="Current value" value={inr(t.current_value)} /></>}
            <Info label="Supplier" value={t.supplier} /><Info label="Range / accuracy" value={t.range} />
          </div>
          {t.description && <p className="text-sm">{t.description}</p>}
          <Section title="Custody history" empty="Never issued">{d.data.custody.map((c: any) => <li key={c.id} className="py-1.5 text-sm"><Badge status={c.status} label={titleCase(c.status)} /> <b>{c.employee}</b> ({c.employee_code}) · issued {fmtDate(c.issued_at)} by {c.issued_by}{c.site ? ` · ${c.site}` : ''}{c.acknowledged_at ? ` · acknowledged ${fmtDateTime(c.acknowledged_at)}` : ' · not acknowledged'}{c.returned_at && ` · ${c.status === 'transferred' ? 'transferred to ' + (c.transferred_to_name ?? '') : 'returned'} ${fmtDate(c.returned_at)}`}{c.return_condition ? ` (${c.return_condition})` : ''}</li>)}</Section>
          <Section title="Calibration certificates" empty="No calibration recorded">{d.data.calibrations.map((c: any) => <li key={c.id} className="py-1.5 text-sm"><b>{c.certificate_no}</b> · {c.agency ?? '—'} · {fmtDate(c.calibrated_on)} → next {fmtDate(c.due_on)} · <Badge status={c.result === 'Fail' ? 'failed' : 'passed'} label={c.result} />{c.certificate_file && <Button size="sm" variant="ghost" icon={FileText} onClick={() => openFile(`/tools-lab/calibrations/${c.id}/certificate`)}>Certificate</Button>}</li>)}</Section>
          <Section title="Maintenance & repairs" empty="No maintenance logged">{d.data.maintenance.map((m: any) => <li key={m.id} className="py-1.5 text-sm">{fmtDate(m.date)} · <b>{m.type}</b> · {m.description}{m.cost != null && ` · ${inr(m.cost)}`}{m.repair_status && <> · <Badge status={m.repair_status === 'Open' ? 'pending' : 'closed'} label={`Repair ${m.repair_status.toLowerCase()}`} /></>}</li>)}</Section>
          <Section title="Tool gate passes" empty="Never moved on a gate pass">{d.data.gate_passes.map((g: any) => <li key={g.id} className="py-1.5 text-sm"><b>{g.pass_no}</b> · {g.employee} · {fmtDate(g.date)} · {g.destination} · <Badge status={g.status} label={titleCase(g.status)} /></li>)}</Section>
          <Section title="Physical audits" empty="Not audited yet">{d.data.audits.map((a: any) => <li key={a.id} className="py-1.5 text-sm">{fmtDate(a.audit_date)} · {a.audited_by_name} · <Badge status={a.item.result === 'found' ? 'verified' : a.item.result} label={titleCase(a.item.result)} />{a.item.remarks ? ` · ${a.item.remarks}` : ''}</li>)}</Section>
          <Section title="Record history" empty="—">{[...d.data.history].reverse().map((h: any, i: number) => <li key={i} className="py-1 text-xs"><span className="muted">{fmtDateTime(h.at)}</span> · {h.by} · {h.action}{h.to ? ` → ${titleCase(h.to)}` : ''}{h.custodian ? ` · ${h.custodian}` : ''}{h.remarks ? ` · ${h.remarks}` : ''}{h.reason ? ` · reason: ${h.reason}` : ''}</li>)}</Section>
        </div>
      )}
      {issue && t && <IssueModal tool={t} onClose={() => setIssue(false)} onDone={() => { setIssue(false); d.reload(); onChanged(); }} />}
    </Modal>
  );
}
const Section = ({ title, empty, children }: { title: string; empty: string; children: any[] }) => (
  <div><p className="label">{title}</p>{children.length ? <ul className="divide-y divide-slate-100 dark:divide-slate-800">{children}</ul> : <p className="muted text-sm">{empty}</p>}</div>
);

function EmployeePicker({ value, onChange, branchOnly }: { value: string; onChange: (v: string) => void; branchOnly?: string | null }) {
  const { employees } = useApp();
  const list = employees.filter((e) => e.status !== 'exited' && (!branchOnly || e.branch_id === branchOnly));
  return <select className="input" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Select employee…</option>{list.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select>;
}

function IssueModal({ tool, onClose, onDone }: { tool: any; onClose: () => void; onDone: () => void }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const [f, setF] = useState({ employee_id: '', site: '', issue_date: todayIST(), expected_return: '', remarks: '' });
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await api.post(`/tools-lab/tools/${tool.id}/issue`, clean(f)); toast(`${tool.tool_id} issued`); onDone(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} title={`Issue ${tool.tool_id}`} subtitle="Only available tools with valid calibration can be issued. The custodian then acknowledges the handover."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.employee_id} onClick={go}>Issue tool</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Custodian" required className="sm:col-span-2"><EmployeePicker value={f.employee_id} onChange={(v) => setF({ ...f, employee_id: v })} branchOnly={user!.role === 'manager' ? user!.branch_id : null} /></Field>
        <Field label="Site"><input className="input" value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} /></Field>
        <Field label="Issue date"><input className="input" type="date" max={todayIST()} value={f.issue_date} onChange={(e) => setF({ ...f, issue_date: e.target.value })} /></Field>
        <Field label="Expected return"><input className="input" type="date" value={f.expected_return} onChange={(e) => setF({ ...f, expected_return: e.target.value })} /></Field>
        <Field label="Remarks"><input className="input" value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

// ───────── Active custody & handover ─────────
function Custody({ refresh, tick }: { refresh: () => void; tick: number }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const [status, setStatus] = useState('active'); const [q, setQ] = useState(''); const [pg, setPg] = useState(1);
  const list = useApi<Paged>('/tools-lab/custody', { status, q, page: pg, size: 25 }, [tick]);
  const avail = useApi<Paged>(user!.role === 'employee' ? null : '/tools-lab/tools', { status: 'available', size: 200 }, [tick]);
  const [ack, setAck] = useState<any | null>(null); const [ackName, setAckName] = useState('');
  const [transfer, setTransfer] = useState<any | null>(null); const [ret, setRet] = useState<any | null>(null); const [issue, setIssue] = useState<any | null>(null);
  const [pick, setPick] = useState(''); const [busy, setBusy] = useState(false);
  const done = () => { list.reload(); avail.reload(); refresh(); };
  const doAck = async () => { setBusy(true); try { await api.post(`/tools-lab/custody/${ack.id}/acknowledge`, { name: ackName }); toast('Handover acknowledged'); setAck(null); done(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const issuable = (avail.data?.rows ?? []).filter((t) => t.can_manage);
  return (
    <Card>
      <CardHeader icon={ArrowRightLeft} title="Custody & handover" subtitle="Who holds each tool, at which site, until when — with acknowledgement, transfer and return history."
        actions={<div className="flex flex-wrap gap-2">
          {user!.role !== 'employee' && <Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile('/tools-lab/export/custody', `tools-custody-${todayIST()}.csv`)}>Export CSV</Button>}
          {issuable.length > 0 && <Button size="sm" icon={Plus} onClick={() => { setPick(''); setIssue(true); }}>Issue tool</Button>}
        </div>} />
      <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 pb-3 dark:border-slate-800">
        <div className="relative min-w-56 flex-1"><Search className="absolute top-2.5 left-3 size-4 text-slate-400" /><input className="input !pl-9" placeholder="Search tool, employee or site…" value={q} onChange={(e) => { setQ(e.target.value); setPg(1); }} /></div>
        <select className="input !w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPg(1); }} aria-label="Custody filter"><option value="active">Active custody</option><option value="all">Full history</option><option value="returned">Returned</option><option value="transferred">Transferred</option></select>
      </div>
      {list.error ? <div className="p-4"><ErrorBox message={list.error} /></div> : !list.data ? <Spinner /> : list.data.rows.length === 0 ? <Empty title={status === 'active' ? 'No tools are in custody' : 'No custody records'} icon={ArrowRightLeft} /> : (
        <>
          <Table head={['Tool', 'Custodian', 'Site', 'Issued', 'Expected return', 'Handover', 'Status', '']}>
            {list.data.rows.map((c) => (
              <tr key={c.id} data-custody={c.tool_code}>
                <td className="td"><p className="font-mono text-xs font-bold">{c.tool_code}</p><p className="muted text-xs">{c.tool_name}</p></td>
                <td className="td text-sm">{c.employee} <span className="muted">({c.employee_code})</span></td>
                <td className="td text-sm">{c.site ?? '—'}</td>
                <td className="td text-sm">{fmtDate(c.issued_at)}<span className="muted block text-[11px]">by {c.issued_by}</span></td>
                <td className="td text-sm">{c.expected_return ? fmtDate(c.expected_return) : '—'}{c.overdue && <Badge status="overdue" label="Overdue" />}</td>
                <td className="td text-sm">{c.acknowledged_at ? <span className="text-emerald-600 dark:text-emerald-400">Acknowledged {fmtDate(c.acknowledged_at)}</span> : <span className="text-amber-600">Not acknowledged</span>}</td>
                <td className="td"><Badge status={c.status} label={titleCase(c.status)} />{c.returned_at && <span className="muted block text-[11px]">{fmtDate(c.returned_at)}{c.return_condition ? ` · ${c.return_condition}` : ''}{c.transferred_to_name ? ` → ${c.transferred_to_name}` : ''}</span>}</td>
                <td className="td text-right whitespace-nowrap">
                  {c.status === 'active' && c.is_mine && !c.acknowledged_at && <Button size="sm" icon={CheckCircle2} onClick={() => { setAck(c); setAckName(''); }}>Acknowledge</Button>}
                  {c.status === 'active' && c.can_manage && <><Button size="sm" variant="ghost" icon={ArrowRightLeft} onClick={() => setTransfer({ c, employee_id: '', site: c.site ?? '', expected_return: '', remarks: '' })}>Transfer</Button>
                    <Button size="sm" variant="ghost" icon={Undo2} onClick={() => setRet({ c, condition: 'Good', return_date: todayIST(), remarks: '' })}>Return</Button></>}
                </td>
              </tr>
            ))}
          </Table>
          <Pager p={list.data} onPage={setPg} />
        </>
      )}
      <Modal open={!!ack} onClose={() => setAck(null)} title={`Acknowledge ${ack?.tool_code ?? ''}`} subtitle="Confirm that you have received this tool in working order. Type your full name to sign."
        footer={<><Button variant="secondary" onClick={() => setAck(null)}>Cancel</Button><Button loading={busy} disabled={!ackName.trim()} onClick={doAck}>I have received this tool</Button></>}>
        <p className="mb-3 text-sm">{ack?.tool_name} · issued {ack && fmtDate(ack.issued_at)} by {ack?.issued_by}{ack?.site ? ` for ${ack.site}` : ''}</p>
        <Field label={`Type your full name (${user!.name})`}><input className="input" value={ackName} onChange={(e) => setAckName(e.target.value)} /></Field>
      </Modal>
      {transfer && (
        <Modal open onClose={() => setTransfer(null)} title={`Transfer ${transfer.c.tool_code}`} subtitle={`From ${transfer.c.employee}. The current custody closes as “transferred” and a new one opens; the history is kept.`}
          footer={<><Button variant="secondary" onClick={() => setTransfer(null)}>Cancel</Button><Button loading={busy} disabled={!transfer.employee_id} onClick={async () => { setBusy(true); try { const { c, ...b } = transfer; await api.post(`/tools-lab/custody/${c.id}/transfer`, clean(b)); toast('Custody transferred'); setTransfer(null); done(); } catch (e) { fail(e); } finally { setBusy(false); } }}>Transfer custody</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="New custodian" required className="sm:col-span-2"><EmployeePicker value={transfer.employee_id} onChange={(v) => setTransfer({ ...transfer, employee_id: v })} branchOnly={user!.role === 'manager' ? user!.branch_id : null} /></Field>
            <Field label="Site"><input className="input" value={transfer.site} onChange={(e) => setTransfer({ ...transfer, site: e.target.value })} /></Field>
            <Field label="Expected return"><input className="input" type="date" value={transfer.expected_return} onChange={(e) => setTransfer({ ...transfer, expected_return: e.target.value })} /></Field>
            <Field label="Remarks" className="sm:col-span-2"><input className="input" value={transfer.remarks} onChange={(e) => setTransfer({ ...transfer, remarks: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {ret && (
        <Modal open onClose={() => setRet(null)} title={`Receive ${ret.c.tool_code} into the store`} subtitle="Good → available · Needs calibration → under calibration · Damaged → damaged (out of service)."
          footer={<><Button variant="secondary" onClick={() => setRet(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { const { c, ...b } = ret; const r = await api.post(`/tools-lab/custody/${c.id}/return`, clean(b)); toast(`Returned · ${titleCase(r.status)}`); setRet(null); done(); } catch (e) { fail(e); } finally { setBusy(false); } }}>Record return</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Condition on return" required><select className="input" value={ret.condition} onChange={(e) => setRet({ ...ret, condition: e.target.value })}>{['Good', 'Needs calibration', 'Damaged'].map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Actual return date"><input className="input" type="date" max={todayIST()} value={ret.return_date} onChange={(e) => setRet({ ...ret, return_date: e.target.value })} /></Field>
            <Field label="Remarks" className="sm:col-span-2"><input className="input" value={ret.remarks} onChange={(e) => setRet({ ...ret, remarks: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {issue && (
        pick ? <IssueModal tool={issuable.find((t) => t.id === pick)} onClose={() => setIssue(null)} onDone={() => { setIssue(null); done(); }} /> : (
          <Modal open onClose={() => setIssue(null)} title="Issue a tool" subtitle="Choose an available tool."><div className="space-y-2">
            <select className="input" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Tool to issue"><option value="">Select tool…</option>{issuable.map((t) => <option key={t.id} value={t.id}>{t.tool_id} · {t.name}{t.calibration_state === 'overdue' ? ' (calibration overdue)' : ''}</option>)}</select>
          </div></Modal>
        )
      )}
    </Card>
  );
}

// ───────── Tool gate passes ─────────
function Passes({ refresh, tick }: { refresh: () => void; tick: number }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const [pg, setPg] = useState(1);
  const list = useApi<Paged>('/tools-lab/gate-passes', { page: pg, size: 25 }, [tick]);
  const [form, setForm] = useState<any | null>(null);
  const [act, setAct] = useState<{ p: any; action: string; label: string; remarks: string; needs?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const approver = user!.role === 'manager' || user!.role === 'super_admin';
  const run = async () => {
    setBusy(true);
    try { await api.post(`/gate-passes/${act!.p.id}/transition`, { action: act!.action, data: act!.remarks ? { decision_remarks: act!.remarks } : {} }); toast(`${act!.p.pass_no}: ${act!.label}`); setAct(null); list.reload(); refresh(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const actions = (p: any) => {
    const out: { action: string; label: string; needs?: boolean }[] = [];
    if (p.status === 'pending' && approver && !p.is_mine) out.push({ action: 'approve', label: 'Approve' }, { action: 'reject', label: 'Reject', needs: true });
    if (p.status === 'approved' && p.is_mine) out.push({ action: 'depart', label: 'Mark departure' });
    if (p.status === 'out' && p.is_mine) out.push({ action: 'return', label: 'Mark returned' });
    if (p.status === 'returned' && approver && !p.is_mine) out.push({ action: 'verify', label: 'Security verification' });
    if (['pending', 'approved'].includes(p.status) && p.is_mine) out.push({ action: 'cancel', label: 'Cancel' });
    return out;
  };
  return (
    <Card>
      <CardHeader icon={DoorOpen} title="Tool gate passes" subtitle="Tool movements use the Staff Movement & Gate Pass workflow: approval → departure → return → security verification. Only tools in the employee’s custody can be listed."
        actions={<Button size="sm" icon={Plus} onClick={() => setForm({ employee_id: user!.employee_id ?? '', tools: {}, destination: '', address: '', date: todayIST(), expected_out: '', expected_return: '', purpose: '' })}>New tool gate pass</Button>} />
      {list.error ? <div className="p-4"><ErrorBox message={list.error} /></div> : !list.data ? <Spinner /> : list.data.rows.length === 0 ? <Empty title="No tool gate passes" icon={DoorOpen} /> : (
        <>
          <Table head={['Pass no.', 'Employee', 'Tools', 'Destination', 'Movement', 'Status', 'Security', '']}>
            {list.data.rows.map((p) => (
              <tr key={p.id} data-pass={p.pass_no}>
                <td className="td font-mono text-xs font-bold">{p.pass_no}</td>
                <td className="td text-sm">{p.employee} <span className="muted">({p.employee_code})</span></td>
                <td className="td text-xs">{p.tool_items.map((i: any) => <p key={i.tool_id}><b>{i.tool_code}</b> {i.name}{i.quantity > 1 ? ` ×${i.quantity}` : ''}</p>)}{p.custody_mismatch.length > 0 && <p className="text-rose-600">Not in custody now: {p.custody_mismatch.join(', ')}</p>}</td>
                <td className="td text-sm">{p.destination}<span className="muted block text-[11px]">{p.purpose}</span></td>
                <td className="td text-sm">{fmtDate(p.date)} · {p.expected_out}–{p.expected_return}{p.out_at && <span className="muted block text-[11px]">Out {fmtDateTime(p.out_at)}</span>}{p.returned_at && <span className="muted block text-[11px]">Back {fmtDateTime(p.returned_at)}</span>}</td>
                <td className="td"><Badge status={p.status} label={titleCase(p.status)} />{p.approved_by && <span className="muted block text-[11px]">Approved by {p.approved_by}</span>}</td>
                <td className="td text-xs">{p.verified_by ? <>Verified by {p.verified_by}<span className="muted block">{fmtDateTime(p.verified_at)}</span></> : '—'}</td>
                <td className="td text-right whitespace-nowrap">{actions(p).map((a) => <Button key={a.action} size="sm" variant={a.action === 'reject' || a.action === 'cancel' ? 'ghost' : 'soft'} onClick={() => setAct({ p, ...a, remarks: '' })}>{a.label}</Button>)}</td>
              </tr>
            ))}
          </Table>
          <Pager p={list.data} onPage={setPg} />
        </>
      )}
      {act && (
        <Modal open onClose={() => setAct(null)} title={`${act.label} · ${act.p.pass_no}`} footer={<><Button variant="secondary" onClick={() => setAct(null)}>Close</Button><Button loading={busy} disabled={!!act.needs && !act.remarks.trim()} onClick={run}>{act.label}</Button></>}>
          {['approve', 'reject', 'verify'].includes(act.action) ? <Field label={act.needs ? 'Reason' : 'Remarks'} required={act.needs}><textarea className="input" rows={2} value={act.remarks} onChange={(e) => setAct({ ...act, remarks: e.target.value })} /></Field> : <p className="text-sm">Confirm: {act.label.toLowerCase()} for {act.p.tool_items.map((i: any) => i.tool_code).join(', ')}.</p>}
        </Modal>
      )}
      {form && <PassForm initial={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); list.reload(); refresh(); }} />}
    </Card>
  );
}

function PassForm({ initial, onClose, onSaved }: { initial: any; onClose: () => void; onSaved: () => void }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const [f, setF] = useState<any>(initial);
  const [busy, setBusy] = useState(false);
  const custody = useApi<Paged>(f.employee_id ? '/tools-lab/custody' : null, { status: 'active', size: 200 }, [f.employee_id]);
  const held = useMemo(() => (custody.data?.rows ?? []).filter((c) => c.employee_id === f.employee_id), [custody.data, f.employee_id]);
  const manager = user!.role === 'manager' || user!.role === 'super_admin';
  const picked = Object.entries(f.tools as Record<string, number>).filter(([, q]) => q > 0);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post('/tools-lab/gate-passes', { ...clean({ employee_id: f.employee_id, destination: f.destination, address: f.address, date: f.date, expected_out: f.expected_out, expected_return: f.expected_return, purpose: f.purpose }), tools: picked.map(([tool_id, quantity]) => ({ tool_id, quantity })) });
      toast(`Gate pass ${r.pass_no} raised — awaiting approval`); onSaved();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} size="lg" title="New tool gate pass" subtitle="Raised as a Staff Movement gate pass (visit type “Tool Movement”), approved by the branch manager."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!picked.length || !f.destination || !f.expected_out || !f.expected_return || !f.purpose} onClick={save}>Raise gate pass</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {manager && <Field label="Employee carrying the tools" className="sm:col-span-2"><EmployeePicker value={f.employee_id} onChange={(v) => setF({ ...f, employee_id: v, tools: {} })} branchOnly={user!.role === 'manager' ? user!.branch_id : null} /></Field>}
        <div className="sm:col-span-2"><p className="label">Tools in custody</p>
          {!f.employee_id ? <p className="muted text-sm">Select the employee first.</p> : !custody.data ? <Spinner /> : held.length === 0 ? <p className="muted text-sm">This employee holds no tools. Issue tools before raising a tool gate pass.</p> :
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">{held.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-1.5 text-sm">
                <input type="checkbox" checked={(f.tools[c.tool_id] ?? 0) > 0} onChange={(e) => setF({ ...f, tools: { ...f.tools, [c.tool_id]: e.target.checked ? 1 : 0 } })} aria-label={`Carry ${c.tool_code}`} />
                <span className="flex-1"><b>{c.tool_code}</b> {c.tool_name}</span>
                <input className="input !w-20" type="number" min={1} max={99} value={f.tools[c.tool_id] ?? ''} placeholder="Qty" onChange={(e) => setF({ ...f, tools: { ...f.tools, [c.tool_id]: Number(e.target.value) } })} aria-label={`Quantity of ${c.tool_code}`} />
              </li>))}</ul>}
        </div>
        <Field label="Destination" required><input className="input" value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} /></Field>
        <Field label="Address"><input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Movement date" required><input className="input" type="date" min={todayIST()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2"><Field label="Expected out" required><input className="input" type="time" value={f.expected_out} onChange={(e) => setF({ ...f, expected_out: e.target.value })} /></Field><Field label="Expected return" required><input className="input" type="time" value={f.expected_return} onChange={(e) => setF({ ...f, expected_return: e.target.value })} /></Field></div>
        <Field label="Purpose" required className="sm:col-span-2"><textarea className="input" rows={2} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

// ───────── Calibration & maintenance ─────────
function Calibration({ refresh, tick, summary }: { refresh: () => void; tick: number; summary: any }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const cals = useApi<Paged>('/tools-lab/calibrations', { size: 200 }, [tick]);
  const maint = useApi<Paged>('/tools-lab/maintenance', { size: 200 }, [tick]);
  const tools = useApi<Paged>('/tools-lab/tools', { size: 200 }, [tick]);
  const [calForm, setCalForm] = useState<any | null>(null);
  const [mForm, setMForm] = useState<any | null>(null);
  const [close, setClose] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const canManage = !!summary?.can_manage;
  const managed = (tools.data?.rows ?? []).filter((t) => t.can_manage);
  const toolBranch = (id: string) => tools.data?.rows.find((t) => t.id === id)?.branch_id ?? undefined;
  const upload = async (id: string, file?: File) => {
    if (!file) return;
    try { await api.post(`/tools-lab/calibrations/${id}/certificate`, { data_url: await fileToDataUrl(file), name: file.name }); toast('Certificate attached'); cals.reload(); } catch (e) { fail(e); }
  };
  const saveCal = async () => {
    setBusy(true);
    try { const { tool_id, ...rest } = calForm; await api.post('/lab-calibrations', { branch_id: toolBranch(tool_id), data: clean({ tool_id, ...rest }) }); toast('Calibration recorded'); setCalForm(null); cals.reload(); tools.reload(); refresh(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const saveM = async () => {
    setBusy(true);
    try { const { tool_id, ...rest } = mForm; await api.post('/lab-maintenance', { branch_id: toolBranch(tool_id), data: clean({ tool_id, ...rest, cost: rest.cost === '' ? undefined : Number(rest.cost) }) }); toast('Maintenance logged'); setMForm(null); maint.reload(); refresh(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const a = summary?.alerts;
  const AlertList = ({ title, rows, tone, render }: { title: string; rows: any[]; tone: string; render: (r: any) => string }) => (
    <div className="card p-4"><p className="mb-1 flex items-center justify-between text-sm font-bold">{title}<Badge status={rows.length ? tone : 'not_required'} label={String(rows.length)} /></p>
      {rows.length ? <ul className="space-y-0.5 text-xs">{rows.slice(0, 6).map((r: any, i: number) => <li key={i}>{render(r)}</li>)}{rows.length > 6 && <li className="muted">+{rows.length - 6} more</li>}</ul> : <p className="muted text-xs">None</p>}
    </div>
  );
  return (
    <div className="space-y-4">
      {a && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <AlertList title="Calibration overdue" rows={[...a.calibration_overdue, ...a.calibration_not_scheduled]} tone="overdue" render={(r) => `${r.tool_id} · ${r.name} · ${r.calibration_due ? 'due ' + fmtDate(r.calibration_due) : 'no due date'}`} />
        <AlertList title="Calibration due soon (30 days)" rows={a.calibration_due_soon} tone="due_soon" render={(r) => `${r.tool_id} · due ${fmtDate(r.calibration_due)}`} />
        <AlertList title="Maintenance due (7 days)" rows={a.maintenance_due} tone="due_soon" render={(r) => `${r.tool_id} · ${fmtDate(r.maintenance_due)}`} />
        <AlertList title="Repairs pending" rows={a.repair_pending} tone="pending" render={(r) => `${r.tool ?? ''} · ${r.type} · ${r.description}`} />
      </div>}
      <Card>
        <CardHeader icon={Gauge} title="Calibration certificates" subtitle="Each record carries the real certificate number, agency and result; the certificate file can be attached. The tool’s due date follows the latest certificate."
          actions={<div className="flex gap-2">{user!.role !== 'employee' && <Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile('/tools-lab/export/calibration', `tools-calibration-${todayIST()}.csv`)}>Export CSV</Button>}
            {canManage && managed.length > 0 && <Button size="sm" icon={Plus} onClick={() => setCalForm({ tool_id: '', certificate_no: '', agency: '', nabl_cert_no: '', calibrated_on: todayIST(), due_on: '', certificate_expiry: '', result: 'Pass', remarks: '' })}>Record calibration</Button>}</div>} />
        {cals.error ? <div className="p-4"><ErrorBox message={cals.error} /></div> : !cals.data ? <Spinner /> : cals.data.rows.length === 0 ? <Empty title="No calibration records" icon={Gauge} /> : (
          <Table head={['Tool', 'Certificate no.', 'Agency / NABL', 'Calibrated', 'Next due', 'Certificate expiry', 'Result', 'File']}>
            {cals.data.rows.map((c) => (
              <tr key={c.id}>
                <td className="td"><b className="font-mono text-xs">{c.tool_code}</b><span className="muted block text-xs">{c.tool_name}</span></td>
                <td className="td font-mono text-xs">{c.certificate_no}</td>
                <td className="td text-sm">{c.agency ?? '—'}{c.nabl_cert_no && <span className="muted block text-[11px]">NABL {c.nabl_cert_no}</span>}</td>
                <td className="td text-sm">{fmtDate(c.calibrated_on)}</td><td className="td text-sm">{fmtDate(c.due_on)}</td>
                <td className="td text-sm">{c.certificate_expiry ? fmtDate(c.certificate_expiry) : '—'}{c.expired && <Badge status="overdue" label="Expired" />}</td>
                <td className="td"><Badge status={c.result === 'Fail' ? 'failed' : 'passed'} label={c.result} /></td>
                <td className="td whitespace-nowrap">{c.certificate_file ? <Button size="sm" variant="ghost" icon={FileText} onClick={() => openFile(`/tools-lab/calibrations/${c.id}/certificate`)}>View</Button> : <span className="muted text-xs">Not attached</span>}
                  {c.can_manage && <label className="ml-1 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400"><Upload className="size-3.5" />{c.certificate_file ? 'Replace' : 'Attach'}<input type="file" accept="application/pdf,image/png,image/jpeg" className="hidden" onChange={(e) => upload(c.id, e.target.files?.[0])} /></label>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card>
        <CardHeader icon={Hammer} title="Maintenance & repairs" subtitle="Preventive maintenance, breakdowns, inspections and repairs with cost and condition."
          actions={canManage && managed.length > 0 && <Button size="sm" icon={Plus} onClick={() => setMForm({ tool_id: '', date: todayIST(), type: 'Preventive', performed_by: '', cost: '', description: '', repair_status: '', condition_after: '', next_due: '' })}>Log maintenance</Button>} />
        {maint.error ? <div className="p-4"><ErrorBox message={maint.error} /></div> : !maint.data ? <Spinner /> : maint.data.rows.length === 0 ? <Empty title="No maintenance logged" icon={Hammer} /> : (
          <Table head={['Tool', 'Date', 'Type', 'Work done', 'Performed by', 'Cost', 'Repair', 'Next due', '']}>
            {maint.data.rows.map((m) => (
              <tr key={m.id}>
                <td className="td"><b className="font-mono text-xs">{m.tool_code}</b><span className="muted block text-xs">{m.tool_name}</span></td>
                <td className="td text-sm">{fmtDate(m.date)}</td><td className="td text-sm">{m.type}</td><td className="td max-w-72 text-sm">{m.description}{m.closing_remarks && <span className="muted block text-[11px]">{m.closing_remarks}</span>}</td>
                <td className="td text-sm">{m.performed_by ?? '—'}</td><td className="td text-sm">{m.cost != null ? inr(m.cost) : '—'}</td>
                <td className="td">{m.repair_status ? <Badge status={m.repair_status === 'Open' ? 'pending' : 'closed'} label={m.repair_status} /> : '—'}{m.condition_after && <span className="muted block text-[11px]">{m.condition_after}</span>}</td>
                <td className="td text-sm">{m.next_due ? fmtDate(m.next_due) : '—'}</td>
                <td className="td text-right">{m.repair_status === 'Open' && m.can_manage && <Button size="sm" variant="soft" onClick={() => setClose({ id: m.id, condition_after: 'Good', cost: m.cost ?? '', remarks: '' })}>Close repair</Button>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {calForm && (
        <Modal open onClose={() => setCalForm(null)} size="lg" title="Record calibration" subtitle="Enter the details exactly as printed on the calibration certificate."
          footer={<><Button variant="secondary" onClick={() => setCalForm(null)}>Cancel</Button><Button loading={busy} disabled={!calForm.tool_id || !calForm.certificate_no || !calForm.calibrated_on || !calForm.due_on} onClick={saveCal}>Save calibration</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tool" required className="sm:col-span-2"><select className="input" value={calForm.tool_id} onChange={(e) => setCalForm({ ...calForm, tool_id: e.target.value })}><option value="">Select tool…</option>{managed.map((t) => <option key={t.id} value={t.id}>{t.tool_id} · {t.name}</option>)}</select></Field>
            {[['certificate_no', 'Certificate no.', 'text', true], ['agency', 'Calibration agency', 'text'], ['nabl_cert_no', 'NABL accreditation no.', 'text'], ['calibrated_on', 'Calibrated on', 'date', true], ['due_on', 'Next calibration due', 'date', true], ['certificate_expiry', 'Certificate expiry', 'date']].map(([k, l, ty, req]) => (
              <Field key={k as string} label={l as string} required={!!req}><input className="input" type={ty as string} value={calForm[k as string]} onChange={(e) => setCalForm({ ...calForm, [k as string]: e.target.value })} /></Field>))}
            <Field label="Result" required><select className="input" value={calForm.result} onChange={(e) => setCalForm({ ...calForm, result: e.target.value })}>{['Pass', 'Pass with adjustment', 'Fail'].map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Remarks" className="sm:col-span-2"><textarea className="input" rows={2} value={calForm.remarks} onChange={(e) => setCalForm({ ...calForm, remarks: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {mForm && (
        <Modal open onClose={() => setMForm(null)} size="lg" title="Log maintenance"
          footer={<><Button variant="secondary" onClick={() => setMForm(null)}>Cancel</Button><Button loading={busy} disabled={!mForm.tool_id || !mForm.description || !mForm.date} onClick={saveM}>Save</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tool" required className="sm:col-span-2"><select className="input" value={mForm.tool_id} onChange={(e) => setMForm({ ...mForm, tool_id: e.target.value })}><option value="">Select tool…</option>{managed.map((t) => <option key={t.id} value={t.id}>{t.tool_id} · {t.name}</option>)}</select></Field>
            <Field label="Date" required><input className="input" type="date" value={mForm.date} onChange={(e) => setMForm({ ...mForm, date: e.target.value })} /></Field>
            <Field label="Type" required><select className="input" value={mForm.type} onChange={(e) => setMForm({ ...mForm, type: e.target.value, repair_status: ['Repair', 'Breakdown'].includes(e.target.value) ? 'Open' : mForm.repair_status })}>{['Preventive', 'Breakdown', 'Inspection', 'Repair'].map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Performed by"><input className="input" value={mForm.performed_by} onChange={(e) => setMForm({ ...mForm, performed_by: e.target.value })} /></Field>
            <Field label="Cost (₹)"><input className="input" type="number" min={0} value={mForm.cost} onChange={(e) => setMForm({ ...mForm, cost: e.target.value })} /></Field>
            <Field label="Repair status"><select className="input" value={mForm.repair_status} onChange={(e) => setMForm({ ...mForm, repair_status: e.target.value })}><option value="">Not a repair</option><option>Open</option><option>Closed</option></select></Field>
            <Field label="Condition after"><select className="input" value={mForm.condition_after} onChange={(e) => setMForm({ ...mForm, condition_after: e.target.value })}><option value="">—</option>{['Good', 'Fair', 'Needs calibration', 'Damaged'].map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Next maintenance due"><input className="input" type="date" value={mForm.next_due} onChange={(e) => setMForm({ ...mForm, next_due: e.target.value })} /></Field>
            <Field label="Work done / repair details" required className="sm:col-span-2"><textarea className="input" rows={2} value={mForm.description} onChange={(e) => setMForm({ ...mForm, description: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {close && (
        <Modal open onClose={() => setClose(null)} title="Close repair" footer={<><Button variant="secondary" onClick={() => setClose(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { const r = await api.post(`/tools-lab/maintenance/${close.id}/close`, close); toast(`Repair closed · tool ${titleCase(r.tool_status)}`); setClose(null); maint.reload(); refresh(); } catch (e) { fail(e); } finally { setBusy(false); } }}>Close repair</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Condition after repair" required><select className="input" value={close.condition_after} onChange={(e) => setClose({ ...close, condition_after: e.target.value })}>{['Good', 'Fair', 'Needs calibration', 'Damaged'].map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Final repair cost (₹)"><input className="input" type="number" min={0} value={close.cost} onChange={(e) => setClose({ ...close, cost: e.target.value })} /></Field>
            <Field label="Remarks" className="sm:col-span-2"><input className="input" value={close.remarks} onChange={(e) => setClose({ ...close, remarks: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ───────── Lab audit & valuation ─────────
function AuditValuation({ refresh, tick, summary }: { refresh: () => void; tick: number; summary: any }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const val = useApi<any>(summary?.sees_valuation ? '/tools-lab/valuation' : null, undefined, [tick]);
  const audits = useApi<Paged>('/tools-lab/audits', { size: 50 }, [tick]);
  const tools = useApi<Paged>(summary?.can_manage ? '/tools-lab/tools' : null, { size: 200 }, [tick]);
  const [audit, setAudit] = useState<any | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [dep, setDep] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const startAudit = () => {
    const rows = (tools.data?.rows ?? []).filter((t) => t.can_manage && t.status !== 'retired');
    setAudit({ audit_date: todayIST(), remarks: '', items: Object.fromEntries(rows.map((t) => [t.id, { result: '', condition: '', remarks: '' }])) });
  };
  const saveAudit = async () => {
    setBusy(true);
    try {
      const items = Object.entries(audit.items as Record<string, any>).filter(([, v]) => v.result).map(([tool_id, v]) => ({ tool_id, ...clean(v) }));
      const r = await api.post('/tools-lab/audits', { audit_date: audit.audit_date, remarks: audit.remarks, items });
      toast(`Audit saved · ${r.summary.found} found, ${r.summary.missing} missing, ${r.summary.damaged} damaged`); setAudit(null); audits.reload(); refresh();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const saveDep = async (none = false) => { setBusy(true); try { await api.put('/tools-lab/settings/depreciation', none ? { method: 'none' } : { rate_pct: Number(dep) }); toast(none ? 'Depreciation switched off' : 'Depreciation saved'); setDep(''); val.reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const auditTools = (tools.data?.rows ?? []).filter((t) => audit && t.id in audit.items);
  const v = val.data;
  return (
    <div className="space-y-4">
      {summary?.sees_valuation && (
        <Card>
          <CardHeader icon={Landmark} title="Asset valuation" subtitle={v?.depreciation ? `Book value uses straight-line depreciation at ${v.depreciation.rate_pct}% a year from the purchase date.` : 'Depreciation is not configured, so only recorded purchase and current values are shown.'}
            actions={<div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile('/tools-lab/export/valuation', `tools-valuation-${todayIST()}.csv`)}>Export CSV</Button>
              {v?.can_configure && <><input className="input !w-28" type="number" min={0} max={100} placeholder="% / year" value={dep} onChange={(e) => setDep(e.target.value)} aria-label="Depreciation rate" /><Button size="sm" variant="soft" disabled={!dep} loading={busy} onClick={() => saveDep()}>Set SLM rate</Button>{v.depreciation && <Button size="sm" variant="ghost" onClick={() => saveDep(true)}>Switch off</Button>}</>}</div>} />
          {val.error ? <div className="p-4"><ErrorBox message={val.error} /></div> : !v ? <Spinner /> : (
            <div className="grid gap-4 p-5 sm:grid-cols-3 lg:grid-cols-6">
              <Info label="Tools in service" value={v.totals.tools} /><Info label="Purchase value" value={inr(v.totals.purchase_value)} /><Info label="Current value" value={inr(v.totals.current_value)} />
              <Info label="Book value" value={v.depreciation ? inr(v.totals.book_value) : 'Not configured'} /><Info label="Missing tools value" value={inr(v.totals.missing_value)} /><Info label="Tools without purchase value" value={v.totals.without_purchase_value} />
            </div>
          )}
        </Card>
      )}
      <Card>
        <CardHeader icon={ClipboardCheck} title="Physical verification audits" subtitle="Count every tool on the shelf and with custodians; missing and damaged tools are marked from the audit."
          actions={<div className="flex gap-2"><Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile('/tools-lab/export/audits', `tools-audits-${todayIST()}.csv`)}>Export CSV</Button>{summary?.can_manage && <Button size="sm" icon={Plus} disabled={!tools.data} onClick={startAudit}>Start audit</Button>}</div>} />
        {audits.error ? <div className="p-4"><ErrorBox message={audits.error} /></div> : !audits.data ? <Spinner /> : audits.data.rows.length === 0 ? <Empty title="No audits recorded" icon={ClipboardCheck} /> : (
          <Table head={['Audit date', 'Audited by', 'Tools', 'Found', 'Missing', 'Damaged', 'Remarks', '']}>
            {audits.data.rows.map((a) => [
              <tr key={a.id}><td className="td text-sm">{fmtDate(a.audit_date)}</td><td className="td text-sm">{a.audited_by_name}</td><td className="td">{a.summary.audited}</td><td className="td text-emerald-600">{a.summary.found}</td><td className="td text-rose-600">{a.summary.missing}</td><td className="td text-amber-600">{a.summary.damaged}</td><td className="td text-sm">{a.remarks ?? '—'}</td>
                <td className="td text-right"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Hide' : 'Items'}</Button></td></tr>,
              open === a.id && <tr key={a.id + 'x'}><td className="td" colSpan={8}><ul className="text-xs">{a.items.map((i: any) => <li key={i.tool_id}><b>{i.tool_code}</b> {i.name} · {titleCase(i.result)} · {titleCase(i.status_before)} → {titleCase(i.status_after)}{i.custodian ? ` · held by ${i.custodian}` : ''}{i.remarks ? ` · ${i.remarks}` : ''}</li>)}</ul></td></tr>,
            ])}
          </Table>
        )}
      </Card>
      {audit && (
        <Modal open onClose={() => setAudit(null)} size="xl" title="Physical verification" subtitle={`${user!.name} · record each tool as found, missing or damaged. Unmarked tools are left out of this audit.`}
          footer={<><Button variant="secondary" onClick={() => setAudit(null)}>Cancel</Button><Button loading={busy} disabled={!Object.values(audit.items as Record<string, any>).some((x) => x.result)} onClick={saveAudit}>Save audit</Button></>}>
          <div className="mb-3 grid gap-3 sm:grid-cols-3"><Field label="Audit date"><input className="input" type="date" max={todayIST()} value={audit.audit_date} onChange={(e) => setAudit({ ...audit, audit_date: e.target.value })} /></Field>
            <Field label="Remarks" className="sm:col-span-2"><input className="input" value={audit.remarks} onChange={(e) => setAudit({ ...audit, remarks: e.target.value })} /></Field></div>
          <div className="mb-2 flex gap-2"><Button size="sm" variant="soft" onClick={() => setAudit({ ...audit, items: Object.fromEntries(Object.entries(audit.items as Record<string, any>).map(([k, x]) => [k, { ...x, result: x.result || 'found' }])) })}>Mark the rest as found</Button></div>
          <Table head={['Tool', 'Status', 'Custodian', 'Result', 'Condition', 'Remarks']}>
            {auditTools.map((t) => { const it = audit.items[t.id]; const set = (k: string, val: string) => setAudit({ ...audit, items: { ...audit.items, [t.id]: { ...it, [k]: val } } }); return (
              <tr key={t.id}><td className="td"><b className="font-mono text-xs">{t.tool_id}</b><span className="muted block text-xs">{t.name}</span></td><td className="td"><Badge status={t.status} label={titleCase(t.status)} /></td><td className="td text-sm">{t.custodian?.name ?? '—'}</td>
                <td className="td"><select className="input !w-32" value={it.result} onChange={(e) => set('result', e.target.value)} aria-label={`Result for ${t.tool_id}`}><option value="">—</option><option value="found">Found</option><option value="missing">Missing</option><option value="damaged">Damaged</option></select></td>
                <td className="td"><select className="input !w-36" value={it.condition} onChange={(e) => set('condition', e.target.value)} disabled={it.result === 'damaged' || it.result === 'missing'}><option value="">—</option>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select></td>
                <td className="td"><input className="input" value={it.remarks} placeholder={it.result === 'damaged' ? 'Describe the damage (required)' : ''} onChange={(e) => set('remarks', e.target.value)} /></td></tr>); })}
          </Table>
        </Modal>
      )}
    </div>
  );
}
