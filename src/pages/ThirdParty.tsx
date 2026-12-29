// Third-Party Workforce: dashboard, parent companies, workers, worker profile, daily attendance with correction
// and approval, and payments (draft → approval → paid against a real payment reference). Workers are kept apart from
// employees and payroll. The earlier contractor roster and vendor payments stay available as legacy tabs.
import { useEffect, useMemo, useState } from 'react';
import { HardHat, Building2, Users, UserCheck, UserX, ClipboardList, Wallet, BadgeIndianRupee, Plus, Upload, FileText, Download, Search, Pencil, Power, CheckCircle2, XCircle, History, Send, RotateCcw, Ban, CircleDollarSign, AlertTriangle, CalendarDays } from 'lucide-react';
import { api, downloadFile, fileToDataUrl, openFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtMonth, inr, titleCase } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table, Tabs } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';

type Tab = 'dashboard' | 'companies' | 'workers' | 'profile' | 'attendance' | 'payments' | 'legacy_roster' | 'legacy_payments';
const MODES = ['Manual UTR', 'NEFT', 'RTGS', 'Cash Receipt'];

function useRoles() {
  const { user } = useAuth();
  const has = (r: string) => user!.role === r || ((user as any).roles ?? []).includes(r);
  return { workforce: has('super_admin') || has('hr'), money: has('super_admin') || has('finance') };
}

export default function ThirdParty() {
  const { money } = useRoles();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [worker, setWorker] = useState<string | null>(null);
  const openWorker = (id: string) => { setWorker(id); setTab('profile'); };
  const tabs: { key: Tab; label: string }[] = [
    { key: 'dashboard', label: 'Dashboard' }, { key: 'companies', label: 'Parent Companies' }, { key: 'workers', label: 'Workers' }, { key: 'profile', label: 'Worker Profile' },
    { key: 'attendance', label: 'Attendance' }, { key: 'payments', label: 'Payments' }, { key: 'legacy_roster', label: 'Legacy Contractor Roster' }, { key: 'legacy_payments', label: 'Vendor Payments' },
  ];
  return (
    <>
      <PageHeader title="Third-Party Workforce" icon={HardHat} subtitle="Workers supplied by contractors and agencies — kept separate from employees and employee payroll." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'dashboard' && <Dashboard onWorker={openWorker} onTab={setTab} />}
      {tab === 'companies' && <Companies onWorkers={() => setTab('workers')} />}
      {tab === 'workers' && <Workers onOpen={openWorker} />}
      {tab === 'profile' && <Profile id={worker} onPick={setWorker} money={money} />}
      {tab === 'attendance' && <Attendance onWorker={openWorker} />}
      {tab === 'payments' && <Payments />}
      {tab === 'legacy_roster' && <ResourceView collection="contractors" />}
      {tab === 'legacy_payments' && <ResourceView collection="vendor-payments" />}
    </>
  );
}

// ───────── shared bits ─────────
function useOptions() {
  const companies = useApi<any>('/third-party/companies', { limit: 200 });
  return (companies.data?.rows ?? []) as any[];
}
function Filters({ f, set, companies, date = false, month = false, search = true }: { f: any; set: (f: any) => void; companies: any[]; date?: boolean; month?: boolean; search?: boolean }) {
  const { branches } = useApp();
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      {date && <Field label="Date"><input type="date" className="input" value={f.date ?? ''} onChange={(e) => set({ ...f, date: e.target.value })} /></Field>}
      {month && <Field label="Month"><input type="month" className="input" value={f.month ?? ''} onChange={(e) => set({ ...f, month: e.target.value })} /></Field>}
      <Field label="Branch"><select className="input" value={f.branch_id ?? ''} onChange={(e) => set({ ...f, branch_id: e.target.value })}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <Field label="Parent company"><select className="input" value={f.company_id ?? ''} onChange={(e) => set({ ...f, company_id: e.target.value })}><option value="">All companies</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      {search && <Field label="Worker search"><div className="relative"><Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-slate-400" /><input className="input !pl-8" placeholder="Name or worker ID" value={f.q ?? ''} onChange={(e) => set({ ...f, q: e.target.value })} /></div></Field>}
    </div>
  );
}
const clean = (o: any) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null));
function Pager({ total, offset, limit, onPage }: { total: number; offset: number; limit: number; onPage: (o: number) => void }) {
  if (total <= limit) return null;
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-xs dark:border-slate-800">
      <span className="muted">{offset + 1}–{Math.min(total, offset + limit)} of {total}</span>
      <div className="flex gap-2"><Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => onPage(Math.max(0, offset - limit))}>Previous</Button><Button size="sm" variant="secondary" disabled={offset + limit >= total} onClick={() => onPage(offset + limit)}>Next</Button></div>
    </div>
  );
}
function ReasonModal({ open, title, label = 'Reason', onClose, onSubmit, extra }: { open: boolean; title: string; label?: string; onClose: () => void; onSubmit: (reason: string) => Promise<void>; extra?: React.ReactNode }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setReason(''); }, [open]);
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!reason.trim()} onClick={async () => { setBusy(true); try { await onSubmit(reason.trim()); } finally { setBusy(false); } }}>Confirm</Button></>}>
      {extra}
      <Field label={label} required><textarea className="input min-h-20" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

// ───────── dashboard ─────────
function Dashboard({ onWorker, onTab }: { onWorker: (id: string) => void; onTab: (t: Tab) => void }) {
  const { today } = useApp();
  const companies = useOptions();
  const [f, setF] = useState<any>({ date: today });
  const { data, error, loading } = useApi<any>('/third-party/dashboard', clean(f), [JSON.stringify(f)]);
  const workers = useApi<any>(f.q ? '/third-party/workers' : null, clean({ q: f.q, company_id: f.company_id, branch_id: f.branch_id, limit: 8 }), [JSON.stringify(f)]);
  if (error) return <ErrorBox message={error} />;
  const c = data?.cards;
  return (
    <>
      <Filters f={f} set={setF} companies={companies} date />
      {!data || loading && !c ? <Spinner /> : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="tp-cards">
            <Stat label="Total Parent Companies" value={c.total_companies} icon={Building2} tone="sky" hint={`${c.active_companies} active`} onClick={() => onTab('companies')} />
            <Stat label="Total Workers" value={c.total_workers} icon={Users} tone="violet" onClick={() => onTab('workers')} />
            <Stat label="Active Workers" value={c.active_workers} icon={UserCheck} hint={`on ${fmtDate(data.date)}`} />
            <Stat label="Workers Present Today" value={c.present_today} icon={CheckCircle2} hint={c.half_day_today ? `+ ${c.half_day_today} half day` : undefined} onClick={() => onTab('attendance')} />
            <Stat label="Workers Absent Today" value={c.absent_today} icon={UserX} tone="rose" />
            <Stat label="Attendance Pending" value={c.attendance_pending_approval} icon={ClipboardList} tone="amber" hint={`awaiting approval · ${c.attendance_not_marked} active not yet marked`} onClick={() => onTab('attendance')} />
            <Stat label="Payments Pending" value={c.payments_pending} icon={Wallet} tone="amber" hint="draft or awaiting approval" onClick={() => onTab('payments')} />
            <Stat label="Total Payments Processed" value={data.amounts_hidden ? c.payments_processed : inr(c.payments_processed_amount, '₹0')} icon={BadgeIndianRupee} tone="emerald" hint={data.amounts_hidden ? 'paid (amounts visible to Finance only)' : `${c.payments_processed} paid`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><CardHeader icon={CalendarDays} title="Attendance summary" subtitle={fmtDate(data.date)} />
              <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
                <Info label="Recorded" value={data.attendance_summary.recorded} /><Info label="Approved" value={data.attendance_summary.approved} />
                <Info label="Pending approval" value={data.attendance_summary.pending} /><Info label="Rejected" value={data.attendance_summary.rejected} />
              </div>
              {data.by_company.length > 0 && <Table head={['Parent company', 'Workers', 'Present / half day', 'Status']}>{data.by_company.map((x: any) => <tr key={x.id}><td className="td">{x.name} <span className="muted text-xs">{x.code}</span></td><td className="td">{x.workers}</td><td className="td">{x.present}</td><td className="td"><Badge status={x.status} /></td></tr>)}</Table>}
            </Card>
            <Card><CardHeader icon={Wallet} title="Payment summary" subtitle={data.amounts_hidden ? 'Counts only — payment amounts are restricted to Finance' : 'Net amounts by status'} />
              <Table head={['Status', 'Payments', ...(data.amounts_hidden ? [] : ['Net amount'])]}>{Object.entries(data.payment_summary).map(([s, v]: any) => <tr key={s}><td className="td"><Badge status={s} label={titleCase(s)} /></td><td className="td">{v.count}</td>{!data.amounts_hidden && <td className="td">{inr(v.amount, '₹0')}</td>}</tr>)}</Table>
            </Card>
          </div>
          {f.q && <Card className="mt-4"><CardHeader icon={Search} title="Matching workers" />{!workers.data ? <Spinner /> : workers.data.rows.length === 0 ? <Empty title="No worker matches" /> :
            <Table head={['Worker ID', 'Name', 'Company', 'Branch', 'Status']}>{workers.data.rows.map((w: any) => <tr key={w.id} className="cursor-pointer" onClick={() => onWorker(w.id)}><td className="td font-mono text-xs">{w.worker_code}</td><td className="td font-semibold">{w.name}</td><td className="td">{w.company_name}</td><td className="td">{w.branch_name}</td><td className="td"><Badge status={w.status} /></td></tr>)}</Table>}</Card>}
        </>
      )}
    </>
  );
}

// ───────── companies ─────────
const EMPTY_CO = { name: '', code: '', contact_person: '', contact_phone: '', email: '', address: '', gstin: '', contract_start: '', contract_end: '', branch_ids: [] as string[], service_type: '' };
function Companies({ onWorkers }: { onWorkers: () => void }) {
  const { workforce } = useRoles();
  const { toast, fail } = useToast();
  const [q, setQ] = useState(''); const [offset, setOffset] = useState(0);
  const { data, error, reload } = useApi<any>('/third-party/companies', clean({ q, offset, limit: 25 }), [q, offset]);
  const [edit, setEdit] = useState<any>(null);
  const [view, setView] = useState<string | null>(null);
  const [status, setStatus] = useState<any>(null);
  if (error) return <ErrorBox message={error} />;
  return (
    <Card>
      <CardHeader icon={Building2} title="Parent companies" subtitle="Contractors, agencies and service providers that supply workers"
        actions={<div className="flex gap-2"><input className="input !w-56" placeholder="Search name, code, GSTIN" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />{workforce && <Button icon={Plus} onClick={() => setEdit({ ...EMPTY_CO })}>Add Company</Button>}</div>} />
      {!data ? <Spinner /> : data.rows.length === 0 ? <Empty title="No parent companies yet" hint={workforce ? 'Add the first contractor or agency.' : undefined} /> : (
        <Table head={['Company', 'Contact', 'Contract', 'Service', 'Workers', 'Status', '']}>
          {data.rows.map((c: any) => (
            <tr key={c.id}>
              <td className="td"><button className="text-left font-semibold hover:underline" onClick={() => setView(c.id)}>{c.name}</button><p className="muted font-mono text-xs">{c.code}{c.gstin ? ` · ${c.gstin}` : ''}</p></td>
              <td className="td text-xs">{c.contact_person ?? '—'}<p className="muted">{c.contact_phone ?? ''}</p></td>
              <td className="td text-xs">{fmtDate(c.contract_start)} – {fmtDate(c.contract_end)}{c.contract_expired && <p className="text-rose-600">Contract ended</p>}</td>
              <td className="td text-xs">{c.service_type ?? '—'}</td>
              <td className="td">{c.active_workers} / {c.worker_count}</td>
              <td className="td"><Badge status={c.status} /></td>
              <td className="td whitespace-nowrap text-right">
                <Button size="sm" variant="ghost" onClick={() => setView(c.id)}>View</Button>
                {workforce && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEdit({ ...EMPTY_CO, ...c, branch_ids: c.branch_ids })}>Edit</Button>}
                {workforce && <Button size="sm" variant="ghost" icon={Power} onClick={() => setStatus(c)}>{c.status === 'active' ? 'Deactivate' : 'Activate'}</Button>}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {data && <Pager total={data.total} offset={offset} limit={25} onPage={setOffset} />}
      {edit && <CompanyForm value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {view && <CompanyView id={view} onClose={() => setView(null)} onWorkers={onWorkers} onChanged={reload} />}
      <ReasonModal open={!!status} title={status?.status === 'active' ? `Deactivate ${status?.name}` : `Activate ${status?.name}`} onClose={() => setStatus(null)}
        onSubmit={async (reason) => { try { await api.post(`/third-party/companies/${status.id}/status`, { status: status.status === 'active' ? 'inactive' : 'active', reason }); toast('Status updated.'); setStatus(null); reload(); } catch (e) { fail(e); } }} />
    </Card>
  );
}
function CompanyForm({ value, onClose, onSaved }: { value: any; onClose: () => void; onSaved: () => void }) {
  const { branches } = useApp();
  const { toast, fail } = useToast();
  const [f, setF] = useState<any>(value);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try { if (f.id) await api.put(`/third-party/companies/${f.id}`, f); else await api.post('/third-party/companies', f); toast(f.id ? 'Company updated.' : 'Company added.'); onSaved(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={f.id ? `Edit ${value.name}` : 'Add parent company'} size="lg" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Company name" required><input className="input" value={f.name} onChange={set('name')} /></Field>
        <Field label="Company code" required hint="Unique, e.g. SMPS"><input className="input uppercase" value={f.code} onChange={set('code')} /></Field>
        <Field label="Contact person"><input className="input" value={f.contact_person ?? ''} onChange={set('contact_person')} /></Field>
        <Field label="Contact number"><input className="input" value={f.contact_phone ?? ''} onChange={set('contact_phone')} /></Field>
        <Field label="Email"><input className="input" value={f.email ?? ''} onChange={set('email')} /></Field>
        <Field label="GSTIN" hint="If applicable"><input className="input uppercase" value={f.gstin ?? ''} onChange={set('gstin')} /></Field>
        <Field label="Address" className="sm:col-span-2"><textarea className="input" value={f.address ?? ''} onChange={set('address')} /></Field>
        <Field label="Contract start"><input type="date" className="input" value={f.contract_start ?? ''} onChange={set('contract_start')} /></Field>
        <Field label="Contract end"><input type="date" className="input" value={f.contract_end ?? ''} onChange={set('contract_end')} /></Field>
        <Field label="Service type"><input className="input" placeholder="e.g. Electrical labour, Security, Housekeeping" value={f.service_type ?? ''} onChange={set('service_type')} /></Field>
        <Field label="Assigned branches" className="sm:col-span-2">
          <div className="flex flex-wrap gap-2">{branches.map((b) => { const on = f.branch_ids.includes(b.id); return (
            <label key={b.id} className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs ${on ? 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'border-slate-200 dark:border-slate-700'}`}>
              <input type="checkbox" className="mr-1.5" checked={on} onChange={() => setF({ ...f, branch_ids: on ? f.branch_ids.filter((x: string) => x !== b.id) : [...f.branch_ids, b.id] })} />{b.name}</label>); })}</div>
        </Field>
      </div>
    </Modal>
  );
}
function UploadButton({ path, onDone, title, label = 'Upload' }: { path: string; onDone: () => void; title: string; label?: string }) {
  const { toast, fail } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <label className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 ${busy ? 'opacity-60' : ''}`}>
      <Upload className="size-4" />{label}
      <input type="file" className="hidden" accept="application/pdf,image/png,image/jpeg,image/webp" disabled={busy} onChange={async (e) => {
        const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
        const t = window.prompt('Document title', title); if (t === null) return;
        setBusy(true);
        try { await api.post(path, { data_url: await fileToDataUrl(file), title: t || title, name: file.name }); toast('Document uploaded.'); onDone(); } catch (err) { fail(err); } finally { setBusy(false); }
      }} />
    </label>
  );
}
function DocList({ docs, base }: { docs: any[]; base: string }) {
  if (!docs.length) return <p className="muted px-5 py-3 text-sm">No documents uploaded.</p>;
  return <ul className="divide-y divide-slate-100 dark:divide-slate-800">{docs.map((d) => (
    <li key={d.id} className="flex items-center gap-3 px-5 py-2.5 text-sm"><FileText className="size-4 text-slate-400" /><div className="min-w-0 flex-1"><p className="truncate font-medium">{d.title}</p><p className="muted text-xs">{d.name} · {Math.round(d.size / 1024)} KB · {fmtDateTime(d.at)} · {d.by}</p></div>
      <Button size="sm" variant="ghost" onClick={() => openFile(`${base}/${d.id}`)}>Preview</Button><Button size="sm" variant="ghost" icon={Download} onClick={() => downloadFile(`${base}/${d.id}`, d.name)}>Download</Button></li>))}</ul>;
}
function CompanyView({ id, onClose, onWorkers, onChanged }: { id: string; onClose: () => void; onWorkers: () => void; onChanged: () => void }) {
  const { workforce, money } = useRoles();
  const { branches } = useApp();
  const { data, reload } = useApi<any>(`/third-party/companies/${id}`);
  const att = useApi<any>(`/third-party/attendance`, { company_id: id, limit: 10 });
  const pays = useApi<any>(money ? '/third-party/payments' : null, { company_id: id, limit: 10 });
  return (
    <Modal open onClose={onClose} size="xl" title={data?.name ?? 'Parent company'} subtitle={data ? `${data.code} · ${data.service_type ?? 'Service type not set'}` : undefined}
      footer={<Button variant="secondary" icon={Users} onClick={() => { onClose(); onWorkers(); }}>Manage Workers</Button>}>
      {!data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Info label="Status" value={<Badge status={data.status} />} /><Info label="Contact person" value={data.contact_person ?? '—'} /><Info label="Contact number" value={data.contact_phone ?? '—'} />
            <Info label="Email" value={data.email ?? '—'} /><Info label="GSTIN" value={data.gstin ?? '—'} /><Info label="Contract" value={`${fmtDate(data.contract_start)} – ${fmtDate(data.contract_end)}`} />
            <Info label="Assigned branches" value={data.branch_ids.map((b: string) => branches.find((x) => x.id === b)?.name ?? b).join(', ') || '—'} /><Info label="Workers" value={`${data.active_workers} active of ${data.worker_count}`} /><Info label="Address" value={data.address ?? '—'} />
          </div>
          <Card><CardHeader icon={FileText} title="Agreement documents" actions={workforce && <UploadButton path={`/third-party/companies/${id}/documents`} title="Service agreement" label="Upload Agreement" onDone={() => { reload(); onChanged(); }} />} />
            <DocList docs={data.documents} base={`/third-party/companies/${id}/documents`} /></Card>
          <Card><CardHeader icon={ClipboardList} title="Recent attendance" />{!att.data ? <Spinner /> : att.data.rows.length === 0 ? <Empty title="No attendance recorded" /> :
            <Table head={['Date', 'Worker', 'Status', 'Approval']}>{att.data.rows.map((a: any) => <tr key={a.id}><td className="td">{fmtDate(a.date)}</td><td className="td">{a.worker_name} <span className="muted text-xs">{a.worker_code}</span></td><td className="td"><Badge status={a.status} label={titleCase(a.status)} /></td><td className="td"><Badge status={a.approval} /></td></tr>)}</Table>}</Card>
          {money && <Card><CardHeader icon={Wallet} title="Payments" />{!pays.data ? <Spinner /> : pays.data.rows.length === 0 ? <Empty title="No payments" /> :
            <Table head={['Payment no.', 'Period', 'Worker', 'Net', 'Status']}>{pays.data.rows.map((p: any) => <tr key={p.id}><td className="td font-mono text-xs">{p.payment_no}</td><td className="td">{fmtMonth(p.period)}</td><td className="td">{p.worker_name ?? 'Company-level'}</td><td className="td">{inr(p.net_amount)}</td><td className="td"><Badge status={p.status} label={titleCase(p.status)} /></td></tr>)}</Table>}</Card>}
          <Card><CardHeader icon={History} title="Status history" /><Table head={['When', 'Change', 'Reason', 'By']}>{data.history.map((h: any) => <tr key={h.id}><td className="td text-xs">{fmtDateTime(h.at)}</td><td className="td">{h.from_status ? `${titleCase(h.from_status)} → ` : ''}{titleCase(h.to_status)}</td><td className="td text-xs">{h.reason}</td><td className="td text-xs">{h.by_name}</td></tr>)}</Table></Card>
        </div>
      )}
    </Modal>
  );
}

// ───────── workers ─────────
const EMPTY_W = { name: '', phone: '', email: '', address: '', company_id: '', designation: '', branch_id: '', site: '', joining_date: '', contract_end: '' };
function Workers({ onOpen }: { onOpen: (id: string) => void }) {
  const { workforce } = useRoles();
  const { toast, fail } = useToast();
  const companies = useOptions();
  const [f, setF] = useState<any>({ status: '' }); const [offset, setOffset] = useState(0);
  const { data, error, reload } = useApi<any>('/third-party/workers', clean({ ...f, offset, limit: 25 }), [JSON.stringify(f), offset]);
  const [edit, setEdit] = useState<any>(null);
  const [status, setStatus] = useState<any>(null);
  useEffect(() => setOffset(0), [JSON.stringify(f)]);
  if (error) return <ErrorBox message={error} />;
  return (
    <>
      <Filters f={f} set={setF} companies={companies} />
      <Card>
        <CardHeader icon={Users} title="Third-party worker master" subtitle={data ? `${data.total} worker(s) — not part of the Employee Directory` : undefined}
          actions={<div className="flex gap-2"><select className="input !w-36" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Any status</option><option value="active">Active</option><option value="inactive">Inactive</option></select>
            {workforce && <Button icon={Plus} onClick={() => setEdit({ ...EMPTY_W })}>Add Worker</Button>}</div>} />
        {!data ? <Spinner /> : data.rows.length === 0 ? <Empty title="No workers found" /> : (
          <Table head={['Worker ID', 'Name', 'Parent company', 'Designation', 'Branch / site', 'Joined', 'Status', '']}>
            {data.rows.map((w: any) => (
              <tr key={w.id}>
                <td className="td font-mono text-xs">{w.worker_code}</td>
                <td className="td"><button className="font-semibold hover:underline" onClick={() => onOpen(w.id)}>{w.name}</button><p className="muted text-xs">{w.phone ?? ''}</p></td>
                <td className="td">{w.company_name}</td><td className="td">{w.designation ?? '—'}</td><td className="td text-xs">{w.branch_name}<p className="muted">{w.site ?? ''}</p></td><td className="td text-xs">{fmtDate(w.joining_date)}</td>
                <td className="td"><Badge status={w.status} /></td>
                <td className="td whitespace-nowrap text-right"><Button size="sm" variant="ghost" onClick={() => onOpen(w.id)}>View</Button>
                  {workforce && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEdit({ ...EMPTY_W, ...w })}>Edit</Button>}
                  {workforce && <Button size="sm" variant="ghost" icon={Power} onClick={() => setStatus(w)}>{w.status === 'active' ? 'Deactivate' : 'Activate'}</Button>}</td>
              </tr>
            ))}
          </Table>
        )}
        {data && <Pager total={data.total} offset={offset} limit={25} onPage={setOffset} />}
      </Card>
      {edit && <WorkerForm value={edit} companies={companies} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      <ReasonModal open={!!status} title={status?.status === 'active' ? `Deactivate ${status?.worker_code}` : `Activate ${status?.worker_code}`} onClose={() => setStatus(null)}
        onSubmit={async (reason) => { try { await api.post(`/third-party/workers/${status.id}/status`, { status: status.status === 'active' ? 'inactive' : 'active', reason }); toast('Status updated.'); setStatus(null); reload(); } catch (e) { fail(e); } }} />
    </>
  );
}
function WorkerForm({ value, companies, onClose, onSaved }: { value: any; companies: any[]; onClose: () => void; onSaved: (w: any) => void }) {
  const { branches } = useApp();
  const { toast, fail } = useToast();
  const [f, setF] = useState<any>(value);
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, ...(photo ? { photo } : {}) };
      const w = f.id ? await api.put(`/third-party/workers/${f.id}`, body) : await api.post('/third-party/workers', body);
      toast(f.id ? 'Worker updated.' : `Worker ${w.worker_code} registered.`); onSaved(w);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} size="lg" title={f.id ? `Edit ${value.worker_code}` : 'Register third-party worker'} subtitle={f.id ? undefined : 'The worker ID is generated when you save.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Worker name" required><input className="input" value={f.name} onChange={set('name')} /></Field>
        <Field label="Parent company" required><select className="input" value={f.company_id} onChange={set('company_id')}><option value="">Select…</option>{companies.filter((c) => c.status === 'active' || c.id === value.company_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Phone number"><input className="input" value={f.phone ?? ''} onChange={set('phone')} /></Field>
        <Field label="Email" hint="If available"><input className="input" value={f.email ?? ''} onChange={set('email')} /></Field>
        <Field label="Designation"><input className="input" value={f.designation ?? ''} onChange={set('designation')} /></Field>
        <Field label="Assigned branch" required><select className="input" value={f.branch_id} onChange={set('branch_id')}><option value="">Select…</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Assigned site"><input className="input" value={f.site ?? ''} onChange={set('site')} /></Field>
        <Field label="Joining date" required><input type="date" className="input" value={f.joining_date ?? ''} onChange={set('joining_date')} /></Field>
        <Field label="Contract end date"><input type="date" className="input" value={f.contract_end ?? ''} onChange={set('contract_end')} /></Field>
        <Field label="Photograph" hint="PNG, JPEG or WebP under 2 MB"><input type="file" accept="image/png,image/jpeg,image/webp" className="input" onChange={async (e) => { const file = e.target.files?.[0]; if (file) setPhoto(await fileToDataUrl(file)); }} /></Field>
        <Field label="Address" className="sm:col-span-2"><textarea className="input" value={f.address ?? ''} onChange={set('address')} /></Field>
      </div>
    </Modal>
  );
}
function WorkerPhoto({ id, has }: { id: string; has: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!has) return; let u: string | null = null; api.blob(`/third-party/workers/${id}/photo`).then((b) => { u = URL.createObjectURL(b); setUrl(u); }).catch(() => setUrl(null)); return () => { if (u) URL.revokeObjectURL(u); }; }, [id, has]);
  return url ? <img src={url} alt="" className="size-20 rounded-xl object-cover" /> : <div className="flex size-20 items-center justify-center rounded-xl bg-slate-100 text-slate-400 dark:bg-slate-800"><HardHat className="size-8" /></div>;
}

// ───────── worker profile ─────────
function Profile({ id, onPick, money }: { id: string | null; onPick: (id: string) => void; money: boolean }) {
  const [q, setQ] = useState('');
  const list = useApi<any>(!id || q ? '/third-party/workers' : null, clean({ q, limit: 20 }), [q]);
  if (!id) return (
    <Card><CardHeader icon={Search} title="Open a worker profile" actions={<input className="input !w-64" placeholder="Search name or worker ID" value={q} onChange={(e) => setQ(e.target.value)} />} />
      {!list.data ? <Spinner /> : list.data.rows.length === 0 ? <Empty title="No workers" /> : <Table head={['Worker ID', 'Name', 'Company', 'Status']}>{list.data.rows.map((w: any) => <tr key={w.id} className="cursor-pointer" onClick={() => onPick(w.id)}><td className="td font-mono text-xs">{w.worker_code}</td><td className="td font-semibold">{w.name}</td><td className="td">{w.company_name}</td><td className="td"><Badge status={w.status} /></td></tr>)}</Table>}</Card>
  );
  return <WorkerProfile id={id} money={money} onBack={() => onPick('')} />;
}
function WorkerProfile({ id, money, onBack }: { id: string; money: boolean; onBack: () => void }) {
  const { workforce } = useRoles();
  const companies = useOptions();
  const { data, error, reload } = useApi<any>(`/third-party/workers/${id}`, undefined, [id]);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  return (
    <div className="space-y-4" data-testid="tp-profile">
      <Card className="p-5"><div className="flex flex-wrap items-start gap-4">
        <WorkerPhoto id={id} has={data.has_photo} />
        <div className="min-w-0 flex-1"><p className="text-lg font-bold">{data.name} <Badge status={data.status} /></p><p className="muted font-mono text-xs">{data.worker_code}</p>
          <p className="mt-1 text-sm">{data.designation ?? 'Designation not set'} · {data.company_name}</p></div>
        <div className="flex gap-2"><Button variant="secondary" onClick={onBack}>All workers</Button>{workforce && <Button icon={Pencil} onClick={() => setEdit(true)}>Edit / Assign</Button>}</div>
      </div></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader title="Personal information" /><div className="grid grid-cols-2 gap-4 p-5"><Info label="Phone" value={data.phone ?? '—'} /><Info label="Email" value={data.email ?? '—'} /><Info label="Address" value={data.address ?? '—'} /></div></Card>
        <Card><CardHeader title="Work assignment & contract" /><div className="grid grid-cols-2 gap-4 p-5"><Info label="Parent company" value={`${data.company_name} (${data.company_code})`} /><Info label="Branch" value={data.branch_name ?? '—'} /><Info label="Site" value={data.site ?? '—'} />
          <Info label="Joining date" value={fmtDate(data.joining_date)} /><Info label="Contract end" value={fmtDate(data.contract_end)} /><Info label="Company status" value={<Badge status={data.company_status} />} /></div></Card>
      </div>
      <Card><CardHeader icon={FileText} title="Documents" actions={workforce && <UploadButton path={`/third-party/workers/${id}/documents`} title="ID proof" onDone={reload} />} /><DocList docs={data.documents} base={`/third-party/workers/${id}/documents`} /></Card>
      <Card><CardHeader icon={ClipboardList} title="Attendance history" subtitle={`Last ${data.attendance.length} entries · present ${data.attendance_summary.present ?? 0}, half day ${data.attendance_summary.half_day ?? 0}, absent ${data.attendance_summary.absent ?? 0}`} />
        {data.attendance.length === 0 ? <Empty title="No attendance recorded" /> : <Table head={['Date', 'Status', 'Check-in', 'Check-out', 'Site', 'Approval']}>{data.attendance.map((a: any) => <tr key={a.id}><td className="td">{fmtDate(a.date)}</td><td className="td"><Badge status={a.status} label={titleCase(a.status)} /></td><td className="td">{a.check_in ?? '—'}</td><td className="td">{a.check_out ?? '—'}</td><td className="td text-xs">{a.site ?? '—'}</td><td className="td"><Badge status={a.approval} /></td></tr>)}</Table>}</Card>
      <Card><CardHeader icon={Wallet} title="Payment history" />{data.payments_hidden ? <p className="muted px-5 py-3 text-sm">Payment details are restricted to Finance and the Super Administrator.</p> : data.payments.length === 0 ? <Empty title="No payments" /> :
        <Table head={['Payment no.', 'Period', 'Amount', 'Deductions', 'Net', 'Paid on', 'Reference', 'Status']}>{data.payments.map((p: any) => <tr key={p.id}><td className="td font-mono text-xs">{p.payment_no}</td><td className="td">{fmtMonth(p.period)}</td><td className="td">{inr(p.amount)}</td><td className="td">{inr(p.deductions)}</td><td className="td font-semibold">{inr(p.net_amount)}</td><td className="td">{fmtDate(p.payment_date)}</td><td className="td font-mono text-xs">{p.payment_ref ?? '—'}</td><td className="td"><Badge status={p.status} label={titleCase(p.status)} /></td></tr>)}</Table>}</Card>
      <Card><CardHeader icon={History} title="Status history" /><Table head={['When', 'Change', 'Reason', 'By']}>{data.status_history.map((h: any) => <tr key={h.id}><td className="td text-xs">{fmtDateTime(h.at)}</td><td className="td">{h.from_status && h.from_status !== h.to_status ? `${titleCase(h.from_status)} → ` : ''}{titleCase(h.to_status)}</td><td className="td text-xs">{h.reason}</td><td className="td text-xs">{h.by_name}</td></tr>)}</Table></Card>
      {edit && <WorkerForm value={{ ...EMPTY_W, ...data }} companies={companies} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
    </div>
  );
}

// ───────── attendance ─────────
function Attendance({ onWorker }: { onWorker: (id: string) => void }) {
  const { workforce } = useRoles();
  const { today } = useApp();
  const companies = useOptions();
  const [view, setView] = useState<'daily' | 'records' | 'monthly'>('daily');
  const [f, setF] = useState<any>({ date: today, month: today.slice(0, 7) });
  return (
    <>
      <div className="mb-3 flex gap-2">{(['daily', 'records', 'monthly'] as const).map((v) => <Button key={v} size="sm" variant={view === v ? 'primary' : 'secondary'} onClick={() => setView(v)}>{v === 'daily' ? 'Daily Attendance' : v === 'records' ? 'Records & Approval' : 'Monthly Report'}</Button>)}</div>
      <Filters f={f} set={setF} companies={companies} date={view !== 'monthly'} month={view === 'monthly'} />
      {view === 'daily' && <DailySheet f={f} editable={workforce} onWorker={onWorker} />}
      {view === 'records' && <Records f={f} editable={workforce} />}
      {view === 'monthly' && <Monthly f={f} />}
    </>
  );
}
function DailySheet({ f, editable, onWorker }: { f: any; editable: boolean; onWorker: (id: string) => void }) {
  const { toast, fail } = useToast();
  const { data, error, reload } = useApi<any>('/third-party/attendance/sheet', clean({ date: f.date, company_id: f.company_id, branch_id: f.branch_id }), [f.date, f.company_id, f.branch_id]);
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft({}), [data]);
  const rows = useMemo(() => (data?.rows ?? []).filter((r: any) => !f.q || `${r.worker.name} ${r.worker.worker_code}`.toLowerCase().includes(String(f.q).toLowerCase())), [data, f.q]);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const unmarked = rows.filter((r: any) => !r.attendance);
  const entries = Object.entries(draft).filter(([, v]) => v.status).map(([worker_id, v]) => ({ worker_id, ...v }));
  const submit = async () => {
    setBusy(true);
    try { const r = await api.post('/third-party/attendance/bulk', { date: data.date, entries }); toast(`${r.created} entr${r.created === 1 ? 'y' : 'ies'} saved${r.skipped.length ? `, ${r.skipped.length} already recorded` : ''}. They now await approval.`); reload(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader icon={CalendarDays} title={`Daily attendance — ${fmtDate(data.date)}`} subtitle={`${rows.length} active worker(s) · ${unmarked.length} not yet marked`}
        actions={editable && unmarked.length > 0 && <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setDraft(Object.fromEntries(unmarked.map((r: any) => [r.worker.id, { status: 'present', check_in: '', check_out: '' }])))}>Mark all unmarked present</Button>
          <Button size="sm" icon={Send} loading={busy} disabled={!entries.length} onClick={submit}>Save {entries.length || ''} entr{entries.length === 1 ? 'y' : 'ies'}</Button></div>} />
      {rows.length === 0 ? <Empty title="No active workers for this date and filter" /> : (
        <Table head={['Worker', 'Company / site', 'Status', 'Check-in', 'Check-out', 'Approval']}>
          {rows.map((r: any) => {
            const a = r.attendance, d = draft[r.worker.id] ?? {};
            const setD = (k: string, v: string) => setDraft({ ...draft, [r.worker.id]: { ...d, [k]: v } });
            return (
              <tr key={r.worker.id}>
                <td className="td"><button className="font-semibold hover:underline" onClick={() => onWorker(r.worker.id)}>{r.worker.name}</button><p className="muted font-mono text-xs">{r.worker.worker_code}</p></td>
                <td className="td text-xs">{r.worker.company_name}<p className="muted">{r.worker.site ?? ''}</p></td>
                {a ? <><td className="td"><Badge status={a.status} label={titleCase(a.status)} /></td><td className="td">{a.check_in ?? '—'}</td><td className="td">{a.check_out ?? '—'}</td><td className="td"><Badge status={a.approval} /></td></>
                  : editable ? <>
                    <td className="td"><select className="input !w-32" value={d.status ?? ''} onChange={(e) => setD('status', e.target.value)}><option value="">Not marked</option><option value="present">Present</option><option value="half_day">Half day</option><option value="absent">Absent</option></select></td>
                    <td className="td"><input type="time" className="input !w-28" disabled={!d.status || d.status === 'absent'} value={d.check_in ?? ''} onChange={(e) => setD('check_in', e.target.value)} /></td>
                    <td className="td"><input type="time" className="input !w-28" disabled={!d.status || d.status === 'absent'} value={d.check_out ?? ''} onChange={(e) => setD('check_out', e.target.value)} /></td>
                    <td className="td muted text-xs">—</td></>
                  : <td colSpan={4} className="td muted text-xs">Not marked</td>}
              </tr>
            );
          })}
        </Table>
      )}
    </Card>
  );
}
function Records({ f, editable }: { f: any; editable: boolean }) {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const [approval, setApproval] = useState(''); const [offset, setOffset] = useState(0);
  const { data, error, reload } = useApi<any>('/third-party/attendance', clean({ date: f.date, company_id: f.company_id, branch_id: f.branch_id, q: f.q, approval, offset, limit: 50 }), [JSON.stringify(f), approval, offset]);
  const [corr, setCorr] = useState<any>(null);
  const [rej, setRej] = useState<any>(null);
  const [hist, setHist] = useState<string | null>(null);
  if (error) return <ErrorBox message={error} />;
  const decide = async (a: any, decision: string, reason?: string) => { try { await api.post(`/third-party/attendance/${a.id}/decision`, { decision, reason }); toast(decision === 'approve' ? 'Approved.' : 'Rejected.'); setRej(null); reload(); } catch (e) { fail(e); } };
  return (
    <Card>
      <CardHeader icon={ClipboardList} title="Attendance records" subtitle="Corrections need a reason and go back for approval by a different user"
        actions={<select className="input !w-44" value={approval} onChange={(e) => { setApproval(e.target.value); setOffset(0); }}><option value="">Any approval state</option><option value="pending">Pending approval</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select>} />
      {!data ? <Spinner /> : data.rows.length === 0 ? <Empty title="No attendance records" hint="Clear the date filter to see other days." /> : (
        <Table head={['Date', 'Worker', 'Status', 'In / out', 'Site', 'Entered by', 'Approval', '']}>
          {data.rows.map((a: any) => (
            <tr key={a.id}>
              <td className="td">{fmtDate(a.date)}</td><td className="td">{a.worker_name}<p className="muted font-mono text-xs">{a.worker_code} · {a.company_name}</p></td>
              <td className="td"><Badge status={a.status} label={titleCase(a.status)} /></td><td className="td text-xs">{a.check_in ?? '—'} – {a.check_out ?? '—'}</td><td className="td text-xs">{a.site ?? '—'}</td>
              <td className="td text-xs">{a.entered_by_name ?? '—'}</td><td className="td"><Badge status={a.approval} />{a.approved_by_name && <p className="muted text-[11px]">{a.approved_by_name}</p>}</td>
              <td className="td whitespace-nowrap text-right">
                <Button size="sm" variant="ghost" icon={History} onClick={() => setHist(a.id)}>History</Button>
                {editable && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setCorr({ ...a })}>Correct</Button>}
                {editable && a.approval === 'pending' && a.entered_by !== user!.id && <><Button size="sm" variant="ghost" icon={CheckCircle2} onClick={() => decide(a, 'approve')}>Approve</Button><Button size="sm" variant="ghost" icon={XCircle} onClick={() => setRej(a)}>Reject</Button></>}
                {editable && a.approval === 'pending' && a.entered_by === user!.id && <span className="muted text-[11px]">Needs another approver</span>}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {data && <Pager total={data.total} offset={offset} limit={50} onPage={setOffset} />}
      {corr && <CorrectModal a={corr} onClose={() => setCorr(null)} onDone={() => { setCorr(null); reload(); }} />}
      <ReasonModal open={!!rej} title="Reject attendance entry" onClose={() => setRej(null)} onSubmit={(r) => decide(rej, 'reject', r)} />
      {hist && <AttHistory id={hist} onClose={() => setHist(null)} />}
    </Card>
  );
}
function CorrectModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const { toast, fail } = useToast();
  const [f, setF] = useState<any>({ status: a.status, check_in: a.check_in ?? '', check_out: a.check_out ?? '', site: a.site ?? '', reason: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await api.post(`/third-party/attendance/${a.id}/correct`, f); toast('Correction saved and sent for approval.'); onDone(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} title={`Correct attendance — ${a.worker_name}, ${fmtDate(a.date)}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.reason.trim()} onClick={save}>Save correction</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Status"><select className="input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, ...(e.target.value === 'absent' ? { check_in: '', check_out: '' } : {}) })}><option value="present">Present</option><option value="half_day">Half day</option><option value="absent">Absent</option></select></Field>
        <Field label="Site"><input className="input" value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} /></Field>
        <Field label="Check-in"><input type="time" className="input" disabled={f.status === 'absent'} value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} /></Field>
        <Field label="Check-out"><input type="time" className="input" disabled={f.status === 'absent'} value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} /></Field>
        <Field label="Reason for correction" required className="sm:col-span-2"><textarea className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
function AttHistory({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useApi<any>(`/third-party/attendance/${id}`);
  const fmt = (v: any) => (v ? [v.status && titleCase(v.status), v.check_in && `in ${v.check_in}`, v.check_out && `out ${v.check_out}`, v.approval && titleCase(v.approval)].filter(Boolean).join(' · ') : '—');
  return (
    <Modal open onClose={onClose} title="Attendance history" size="lg">
      {!data ? <Spinner /> : <Table head={['When', 'Action', 'Before', 'After', 'Reason', 'By']}>{data.history.map((h: any) => <tr key={h.id}><td className="td text-xs">{fmtDateTime(h.at)}</td><td className="td">{titleCase(h.action)}</td><td className="td text-xs">{fmt(h.previous)}</td><td className="td text-xs">{fmt(h.next)}</td><td className="td text-xs">{h.reason ?? '—'}</td><td className="td text-xs">{h.by_name}</td></tr>)}</Table>}
    </Modal>
  );
}
function Monthly({ f }: { f: any }) {
  const params = clean({ month: f.month, company_id: f.company_id, branch_id: f.branch_id });
  const { data, error } = useApi<any>('/third-party/reports/attendance', params, [JSON.stringify(params)]);
  if (error) return <ErrorBox message={error} />;
  return (
    <Card>
      <CardHeader icon={CalendarDays} title={`Monthly attendance report — ${fmtMonth(data?.month ?? f.month)}`} subtitle="Approved payable days = approved present + ½ × approved half days"
        actions={<Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile('/third-party/reports/attendance.csv', `third-party-attendance-${f.month}.csv`, params)}>Export CSV</Button>} />
      {!data ? <Spinner /> : data.rows.length === 0 ? <Empty title="No workers or attendance for this month" /> : (
        <Table head={['Worker ID', 'Name', 'Company', 'Branch', 'Present', 'Half day', 'Absent', 'Pending', 'Rejected', 'Approved payable days']}>
          {data.rows.map((r: any) => <tr key={r.worker_id}><td className="td font-mono text-xs">{r.worker_code}</td><td className="td">{r.name}</td><td className="td">{r.company_name}</td><td className="td text-xs">{r.branch_name}</td><td className="td">{r.present}</td><td className="td">{r.half_day}</td><td className="td">{r.absent}</td><td className="td">{r.pending}</td><td className="td">{r.rejected}</td><td className="td font-semibold">{r.approved_days}</td></tr>)}
        </Table>
      )}
    </Card>
  );
}

// ───────── payments ─────────
function Payments() {
  const { money } = useRoles();
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const companies = useOptions();
  const [f, setF] = useState<any>({ status: '', company_id: '', q: '' }); const [offset, setOffset] = useState(0);
  const { data, error, reload } = useApi<any>('/third-party/payments', clean({ ...f, offset, limit: 25 }), [JSON.stringify(f), offset]);
  const [edit, setEdit] = useState<any>(null);
  const [act, setAct] = useState<{ p: any; action: string } | null>(null);
  const [pay, setPay] = useState<any>(null);
  const [hist, setHist] = useState<any>(null);
  const [report, setReport] = useState<'company' | 'worker' | null>(null);
  if (error) return <ErrorBox message={error} />;
  if (data?.amounts_hidden) return (
    <Card><CardHeader icon={Wallet} title="Third-party payments" subtitle="Payment amounts, references and reports are restricted to Finance and the Super Administrator." />
      <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-6">{Object.entries(data.counts).map(([s, n]: any) => <Info key={s} label={titleCase(s)} value={n} />)}</div></Card>
  );
  const doAction = async (p: any, action: string, body: any = {}) => { try { await api.post(`/third-party/payments/${p.id}/${action}`, body); toast(`Payment ${p.payment_no}: ${action === 'pay' ? 'recorded as paid' : action + ' done'}.`); setAct(null); setPay(null); reload(); } catch (e) { fail(e); } };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="Parent company"><select className="input" value={f.company_id} onChange={(e) => { setF({ ...f, company_id: e.target.value }); setOffset(0); }}><option value="">All companies</option>{companies.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Status"><select className="input" value={f.status} onChange={(e) => { setF({ ...f, status: e.target.value }); setOffset(0); }}><option value="">Any status</option>{['draft', 'pending_approval', 'approved', 'paid', 'failed', 'cancelled'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select></Field>
        <Field label="Search"><input className="input" placeholder="Payment no., worker, reference" value={f.q} onChange={(e) => { setF({ ...f, q: e.target.value }); setOffset(0); }} /></Field>
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" onClick={() => setReport('company')}>Parent Company Report</Button><Button variant="secondary" onClick={() => setReport('worker')}>Worker-wise Report</Button>
          {money && <Button icon={Plus} onClick={() => setEdit({ company_id: '', worker_id: '', period: '', amount: '', deductions: '0', remarks: '' })}>Create Payment</Button>}
        </div>
      </div>
      <Card>
        <CardHeader icon={Wallet} title="Payments" subtitle="Draft → Pending Approval → Approved → Paid. Paid is recorded only with the payment date, method and bank / receipt reference." />
        {!data ? <Spinner /> : data.rows.length === 0 ? <Empty title="No payments" /> : (
          <Table head={['Payment no.', 'Company / worker', 'Period', 'Amount', 'Deductions', 'Net', 'Status', '']}>
            {data.rows.map((p: any) => (
              <tr key={p.id}>
                <td className="td font-mono text-xs">{p.payment_no}</td><td className="td">{p.company_name}<p className="muted text-xs">{p.worker_name ? `${p.worker_code} ${p.worker_name}` : 'Company-level payment'}</p></td>
                <td className="td">{fmtMonth(p.period)}<p className="muted text-[11px]">{p.attendance_ref ? `${p.attendance_ref.payable_days} approved payable day(s)` : ''}</p></td>
                <td className="td">{inr(p.amount)}</td><td className="td">{inr(p.deductions)}</td><td className="td font-semibold">{inr(p.net_amount)}</td>
                <td className="td"><Badge status={p.status} label={titleCase(p.status)} />{p.status === 'paid' && <p className="muted text-[11px]">{p.payment_method} · {p.payment_ref}</p>}{p.status === 'failed' && <p className="text-[11px] text-rose-600">{p.failure_reason}</p>}</td>
                <td className="td whitespace-nowrap text-right">
                  <Button size="sm" variant="ghost" icon={History} onClick={() => setHist(p)}>History</Button>
                  {p.status === 'draft' && <><Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEdit({ ...p, worker_id: p.worker_id ?? '', remarks: p.attendance_ref?.remarks ?? '' })}>Edit</Button><Button size="sm" variant="ghost" icon={Send} onClick={() => doAction(p, 'submit')}>Submit</Button></>}
                  {p.status === 'pending_approval' && (p.created_by !== user!.id ? <Button size="sm" variant="ghost" icon={CheckCircle2} onClick={() => doAction(p, 'approve')}>Approve</Button> : <span className="muted mr-2 text-[11px]">Needs another approver</span>)}
                  {p.status === 'pending_approval' && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setAct({ p, action: 'return' })}>Return</Button>}
                  {p.status === 'approved' && <><Button size="sm" variant="ghost" icon={CircleDollarSign} onClick={() => setPay(p)}>Record Payment</Button><Button size="sm" variant="ghost" icon={AlertTriangle} onClick={() => setAct({ p, action: 'fail' })}>Failed</Button></>}
                  {['draft', 'pending_approval', 'approved'].includes(p.status) && <Button size="sm" variant="ghost" icon={Ban} onClick={() => setAct({ p, action: 'cancel' })}>Cancel</Button>}
                </td>
              </tr>
            ))}
          </Table>
        )}
        {data && <Pager total={data.total} offset={offset} limit={25} onPage={setOffset} />}
      </Card>
      {edit && <PaymentForm value={edit} companies={companies} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      <ReasonModal open={!!act} title={act ? `${act.action === 'fail' ? 'Mark failed' : act.action === 'cancel' ? 'Cancel' : 'Return to draft'} — ${act.p.payment_no}` : ''} onClose={() => setAct(null)} onSubmit={(reason) => doAction(act!.p, act!.action, { reason })} />
      {pay && <PayModal p={pay} onClose={() => setPay(null)} onSubmit={(b) => doAction(pay, 'pay', b)} />}
      {hist && <Modal open onClose={() => setHist(null)} title={`Payment history — ${hist.payment_no}`} size="lg"><Table head={['When', 'Action', 'Status', 'Details', 'By']}>{hist.history.map((h: any, i: number) => <tr key={i}><td className="td text-xs">{fmtDateTime(h.at)}</td><td className="td">{titleCase(h.action)}</td><td className="td text-xs">{h.from ? `${titleCase(h.from)} → ` : ''}{titleCase(h.to)}</td><td className="td text-xs">{h.reason ?? (h.payment_ref ? `${h.payment_method} ${h.payment_ref} on ${fmtDate(h.payment_date)}` : h.amount != null ? `amount ${inr(h.amount)}, deductions ${inr(h.deductions)}` : '—')}</td><td className="td text-xs">{h.by}</td></tr>)}</Table></Modal>}
      {report && <PaymentReport by={report} onClose={() => setReport(null)} />}
    </>
  );
}
function PaymentForm({ value, companies, onClose, onSaved }: { value: any; companies: any[]; onClose: () => void; onSaved: () => void }) {
  const { toast, fail } = useToast();
  const [f, setF] = useState<any>(value);
  const [busy, setBusy] = useState(false);
  const workers = useApi<any>(f.company_id ? '/third-party/workers' : null, { company_id: f.company_id, limit: 200 }, [f.company_id]);
  const ref = useApi<any>(f.company_id && /^\d{4}-\d{2}$/.test(f.period) ? '/third-party/payments/attendance-ref' : null, clean({ company_id: f.company_id, worker_id: f.worker_id, period: f.period }), [f.company_id, f.worker_id, f.period]);
  const net = Number(f.amount || 0) - Number(f.deductions || 0);
  const save = async () => { setBusy(true); try { if (f.id) await api.put(`/third-party/payments/${f.id}`, f); else await api.post('/third-party/payments', f); toast(f.id ? 'Draft updated.' : 'Draft payment created.'); onSaved(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} size="lg" title={f.id ? `Edit draft ${value.payment_no}` : 'Create payment'} subtitle="Enter the amount from the contractor's approved invoice or agreed rate — nothing is calculated automatically."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save draft</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Parent company" required><select className="input" value={f.company_id} onChange={(e) => setF({ ...f, company_id: e.target.value, worker_id: '' })}><option value="">Select…</option>{companies.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Worker" hint="Leave empty for a company-level payment"><select className="input" value={f.worker_id} onChange={(e) => setF({ ...f, worker_id: e.target.value })}><option value="">Company-level</option>{(workers.data?.rows ?? []).map((w: any) => <option key={w.id} value={w.id}>{w.worker_code} {w.name}</option>)}</select></Field>
        <Field label="Payment period" required><input type="month" className="input" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} /></Field>
        <div className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700"><p className="label !mb-1">Attendance reference (approved entries)</p>
          {!ref.data ? <span className="muted">Select company and period</span> : <>{ref.data.present} present · {ref.data.half_day} half day · {ref.data.absent} absent → <b>{ref.data.payable_days}</b> payable day(s){ref.data.unapproved_entries > 0 && <p className="text-amber-600">{ref.data.unapproved_entries} entr{ref.data.unapproved_entries === 1 ? 'y is' : 'ies are'} not yet approved and not counted.</p>}</>}</div>
        <Field label="Payment amount (₹)" required><input type="number" min="0" step="0.01" className="input" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Deductions (₹)" hint="If applicable"><input type="number" min="0" step="0.01" className="input" value={f.deductions} onChange={(e) => setF({ ...f, deductions: e.target.value })} /></Field>
        <Info label="Net amount" value={Number.isFinite(net) ? inr(net) : '—'} />
        <Field label="Remarks"><input className="input" value={f.remarks ?? ''} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
function PayModal({ p, onClose, onSubmit }: { p: any; onClose: () => void; onSubmit: (b: any) => Promise<void> }) {
  const { today } = useApp();
  const [f, setF] = useState({ payment_method: 'NEFT', payment_ref: '', payment_date: today });
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={`Record payment — ${p.payment_no}`} subtitle={`Net ${inr(p.net_amount)}. Record only after the bank or cashier confirms the payment.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.payment_ref} onClick={async () => { setBusy(true); try { await onSubmit(f); } finally { setBusy(false); } }}>Record as Paid</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Payment method"><select className="input" value={f.payment_method} onChange={(e) => setF({ ...f, payment_method: e.target.value })}>{MODES.map((m) => <option key={m}>{m}</option>)}</select></Field>
        <Field label="Payment date"><input type="date" className="input" max={today} value={f.payment_date} onChange={(e) => setF({ ...f, payment_date: e.target.value })} /></Field>
        <Field label={f.payment_method === 'Cash Receipt' ? 'Receipt / voucher no.' : 'Bank UTR / reference'}><input className="input uppercase" value={f.payment_ref} onChange={(e) => setF({ ...f, payment_ref: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
function PaymentReport({ by, onClose }: { by: 'company' | 'worker'; onClose: () => void }) {
  const [range, setRange] = useState({ from: '', to: '' });
  const params = clean({ by, ...range });
  const { data, error } = useApi<any>('/third-party/reports/payments', params, [JSON.stringify(params)]);
  return (
    <Modal open onClose={onClose} size="xl" title={by === 'company' ? 'Parent company payment report' : 'Worker-wise payment report'}
      footer={<Button icon={Download} onClick={() => downloadFile('/third-party/reports/payments.csv', `third-party-payments-by-${by}.csv`, params)}>Export CSV</Button>}>
      <div className="mb-3 flex gap-3"><Field label="From period"><input type="month" className="input" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field><Field label="To period"><input type="month" className="input" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field></div>
      {error ? <ErrorBox message={error} /> : !data ? <Spinner /> : data.rows.length === 0 ? <Empty title="No payments in this range" /> : (
        <Table head={[...(by === 'worker' ? ['Worker'] : []), 'Parent company', 'Payments', 'Paid', 'Paid net', 'Approved, unpaid', 'Draft / pending', 'Failed', 'Cancelled']}>
          {data.rows.map((g: any) => <tr key={g.key}>{by === 'worker' && <td className="td">{g.worker_code ? `${g.worker_code} ` : ''}{g.worker_name}</td>}<td className="td">{g.company_name}</td><td className="td">{g.payments}</td><td className="td">{g.paid_count}</td><td className="td font-semibold">{inr(g.paid_net, '₹0')}</td><td className="td">{inr(g.approved_net, '₹0')}</td><td className="td">{inr(g.pending_net, '₹0')}</td><td className="td">{g.failed}</td><td className="td">{g.cancelled}</td></tr>)}
        </Table>
      )}
    </Modal>
  );
}
