import { useState } from 'react';
import { BadgeCheck, CheckCircle2, Circle, FileCheck2, FileUp, FolderLock, PackageCheck, ShieldCheck, UserPlus, XCircle, Eye, Hourglass, PenLine, Plus, Trash2, Send, ClipboardList, Printer, BellRing, ListChecks, CalendarCheck, ScrollText, SearchCheck } from 'lucide-react';
import { api, fileToDataUrl, openFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime } from '../lib/format.ts';
import { Avatar, Badge, Bar, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, PrintButton, Printable, Spinner, Table, Tabs } from '../components/ui.tsx';
import { BankNameInput, onIfscChange } from '../components/BankField.tsx';

function useLifecycle(kind: 'onboarding' | 'provisioning') {
  const { user, can } = useAuth();
  const list = useApi<any[]>('/lifecycle');
  // employees (and anyone opening their own record) go straight to their own lifecycle
  const selfOnly = user!.role === 'employee' || !can(kind, kind === 'onboarding' ? 'edit' : 'approve') && !can(kind, 'approve') && user!.role !== 'manager';
  const [sel, setSel] = useState<string | null>(null);
  const id = sel ?? (selfOnly ? user!.employee_id : null);
  const detail = useApi<any>(id ? `/lifecycle/${id}` : null);
  return { list, sel, setSel, id, detail, selfOnly };
}

const TickList = ({ items, onToggle, disabled }: { items: any[]; onToggle: (key: string, done: boolean) => void; disabled: boolean }) => (
  <ul className="space-y-1.5 p-4">
    {items.map((m) => (
      <li key={m.key}>
        <button disabled={disabled} onClick={() => onToggle(m.key, !m.done)} className="flex w-full items-center gap-2.5 rounded-xl border border-slate-200 px-3 py-2.5 text-left text-sm transition enabled:hover:bg-slate-50 disabled:cursor-default dark:border-slate-800 dark:enabled:hover:bg-slate-800">
          {m.done ? <CheckCircle2 className="size-5 shrink-0 text-emerald-600" /> : <Circle className="size-5 shrink-0 text-slate-300 dark:text-slate-600" />}
          <span className={`flex-1 font-medium ${m.done ? 'text-slate-500 line-through' : ''}`}>{m.label}</span>
          {m.done && m.by && <span className="muted hidden text-[11px] sm:block">{m.by} · {fmtDate(m.at)}</span>}
        </button>
      </li>
    ))}
  </ul>
);

type OTab = 'overview' | 'form' | 'docs' | 'policies' | 'bgv' | 'checklists';
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const BGV_LABEL: Record<string, string> = { pending: 'Pending', in_progress: 'In progress', clear: 'Clear', discrepancy: 'Discrepancy', not_required: 'Not required' };
const BGV_TONE: Record<string, string> = { pending: 'neutral', in_progress: 'warn', clear: 'good', discrepancy: 'bad', not_required: 'neutral' };

/** Editable rows for nominees / education / previous employment */
function Rows({ title, hint, rows, cols, onChange, disabled, max }: { title: string; hint?: string; rows: any[]; cols: { key: string; label: string; type?: string; width?: string; options?: string[] }[]; onChange: (r: any[]) => void; disabled: boolean; max: number }) {
  const set = (i: number, k: string, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <fieldset>
      <legend className="mb-2 flex w-full items-center justify-between text-xs font-extrabold tracking-wider text-emerald-700 uppercase dark:text-emerald-400"><span>{title} {hint && <span className="muted font-medium normal-case">— {hint}</span>}</span>
        {!disabled && rows.length < max && <button type="button" className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold normal-case text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300" onClick={() => onChange([...rows, {}])}><Plus className="size-3" />Add</button>}</legend>
      {!rows.length ? <p className="muted rounded-xl border border-dashed border-slate-300 p-3 text-xs dark:border-slate-700">None added.</p> : (
        <div className="space-y-2">{rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 p-2.5 dark:border-slate-800">
            {cols.map((c) => (
              <label key={c.key} className={c.width ?? 'min-w-32 flex-1'}><span className="label">{c.label}</span>
                {c.options ? <select className="input" disabled={disabled} value={r[c.key] ?? ''} onChange={(e) => set(i, c.key, e.target.value)}><option value="">Select…</option>{c.options.map((o) => <option key={o}>{o}</option>)}</select>
                  : <input className="input" type={c.type ?? 'text'} disabled={disabled} value={r[c.key] ?? ''} onChange={(e) => set(i, c.key, e.target.value)} />}</label>
            ))}
            {!disabled && <Button type="button" size="sm" variant="ghost" icon={Trash2} aria-label="Remove row" onClick={() => onChange(rows.filter((_, j) => j !== i))} />}
          </div>
        ))}</div>
      )}
    </fieldset>
  );
}

function JoiningForm({ d, id, editable, onSaved }: { d: any; id: string; editable: boolean; onSaved: (v: any, msg: string) => void }) {
  const { fail } = useToast();
  const [f, setF] = useState<any>({ nationality: 'Indian', ...(d.form ?? {}) });
  const [nominees, setNominees] = useState<any[]>(d.nominees ?? []);
  const [education, setEducation] = useState<any[]>(d.education ?? []);
  const [employment, setEmployment] = useState<any[]>(d.employment ?? []);
  const [dec, setDec] = useState<any>({ tax_regime: 'new', ...(d.declarations ?? {}) });
  const [busy, setBusy] = useState('');
  const b = (k: string) => ({ disabled: !editable, value: f[k] ?? '', onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const share = nominees.reduce((s, n) => s + (Number(n.share) || 0), 0);
  const save = async (submit: boolean) => {
    setBusy(submit ? 'submit' : 'draft');
    try { onSaved(await api.put(`/lifecycle/${id}/joining-form`, { form: f, nominees, education, employment, declarations: dec, submit }), submit ? 'Joining form submitted.' : 'Draft saved.'); } catch (e) { fail(e); } finally { setBusy(''); }
  };
  if (d.restricted) return <Card><Empty icon={FolderLock} title="Restricted" hint="Family, nominee and employment-history details are visible only to HR and the employee." /></Card>;
  const legend = 'mb-2 text-xs font-extrabold tracking-wider text-emerald-700 uppercase dark:text-emerald-400';
  return (
    <Card><CardHeader icon={ClipboardList} title="Employee joining form" subtitle={d.form_submitted_at ? `Submitted ${fmtDateTime(d.form_submitted_at)}${editable ? ' — you can still correct it until HR completes onboarding' : ''}` : 'Personal, family, nominee, education and statutory details'}
      actions={<>{d.form_submitted_at ? <Badge status="verified" label="Submitted" /> : <Badge status="pending" label="Not submitted" />}
        {editable && <><Button size="sm" variant="secondary" loading={busy === 'draft'} onClick={() => save(false)}>Save draft</Button><Button size="sm" icon={Send} loading={busy === 'submit'} onClick={() => save(true)}>{d.form_submitted_at ? 'Re-submit' : 'Submit form'}</Button></>}</>} />
      <div className="space-y-6 p-5">
        <fieldset><legend className={legend}>Personal & family</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Father's name" required><input className="input" {...b('father_name')} /></Field><Field label="Mother's name"><input className="input" {...b('mother_name')} /></Field>
            <Field label="Marital status"><select className="input" {...b('marital_status')}><option value="">Select…</option>{['Single', 'Married', 'Divorced', 'Widowed'].map((o) => <option key={o}>{o}</option>)}</select></Field>
            {f.marital_status === 'Married' && <Field label="Spouse name"><input className="input" {...b('spouse_name')} /></Field>}
            <Field label="Blood group"><select className="input" {...b('blood_group')}><option value="">Select…</option>{BLOOD.map((o) => <option key={o}>{o}</option>)}</select></Field>
            <Field label="Nationality"><input className="input" {...b('nationality')} /></Field>
            <Field label="Current address" required className="sm:col-span-3"><input className="input" {...b('current_address')} /></Field>
            <Field label="Permanent address" required className="sm:col-span-3" hint={editable ? undefined : ''}><input className="input" {...b('permanent_address')} /></Field>
            {editable && <label className="flex items-center gap-2 text-xs font-semibold sm:col-span-3"><input type="checkbox" className="size-4 accent-emerald-600" checked={!!f.current_address && f.current_address === f.permanent_address} onChange={(e) => setF({ ...f, permanent_address: e.target.checked ? f.current_address ?? '' : '' })} />Permanent address is the same as current address</label>}
          </div></fieldset>
        <fieldset><legend className={legend}>Emergency contact</legend>
          <div className="grid gap-4 sm:grid-cols-3"><Field label="Contact name" required><input className="input" {...b('emergency_name')} /></Field><Field label="Relationship"><input className="input" {...b('emergency_relation')} /></Field>
            <Field label="Mobile number" required><input className="input" inputMode="numeric" maxLength={10} placeholder="10-digit" {...b('emergency_phone')} /></Field></div></fieldset>
        <Rows title="Nominees (PF / gratuity / insurance)" hint={`shares total ${share}% — must be exactly 100%`} rows={nominees} onChange={setNominees} disabled={!editable} max={5}
          cols={[{ key: 'name', label: 'Nominee name' }, { key: 'relation', label: 'Relationship', options: ['Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'], width: 'w-36' }, { key: 'dob', label: 'Date of birth', type: 'date', width: 'w-40' }, { key: 'share', label: 'Share %', type: 'number', width: 'w-24' }]} />
        <Rows title="Education" hint="highest qualification first" rows={education} onChange={setEducation} disabled={!editable} max={8}
          cols={[{ key: 'qualification', label: 'Qualification' }, { key: 'institute', label: 'Institute / university' }, { key: 'year', label: 'Year', width: 'w-24' }, { key: 'score', label: '% / CGPA', width: 'w-24' }]} />
        <Rows title="Previous employment" hint="leave empty if this is your first job" rows={employment} onChange={setEmployment} disabled={!editable} max={8}
          cols={[{ key: 'company', label: 'Company' }, { key: 'designation', label: 'Designation' }, { key: 'from', label: 'From', type: 'date', width: 'w-40' }, { key: 'to', label: 'To', type: 'date', width: 'w-40' }, { key: 'reason', label: 'Reason for leaving' }]} />
        <fieldset><legend className={legend}>Statutory declarations</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="flex items-center gap-2 text-sm font-medium sm:col-span-3"><input type="checkbox" className="size-4 accent-emerald-600" disabled={!editable} checked={!!dec.pf_previous_member} onChange={(e) => setDec({ ...dec, pf_previous_member: e.target.checked })} />I was previously a member of the Employees' Provident Fund (PF Form 11)</label>
            {dec.pf_previous_member && <Field label="Previous UAN" required hint="12 digits"><input className="input" inputMode="numeric" maxLength={12} disabled={!editable} value={dec.previous_uan ?? ''} onChange={(e) => setDec({ ...dec, previous_uan: e.target.value })} /></Field>}
            <Field label="Previous ESI number (if any)"><input className="input" maxLength={17} disabled={!editable} value={dec.previous_esi_no ?? ''} onChange={(e) => setDec({ ...dec, previous_esi_no: e.target.value })} /></Field>
            <Field label="Income-tax regime for TDS" hint="Payroll currently computes TDS under the new regime"><select className="input" disabled={!editable} value={dec.tax_regime} onChange={(e) => setDec({ ...dec, tax_regime: e.target.value })}><option value="new">New regime (default)</option><option value="old">Old regime</option></select></Field>
            <label className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-sm font-medium sm:col-span-3 dark:bg-slate-800/60"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-600" disabled={!editable} checked={!!dec.declaration_true} onChange={(e) => setDec({ ...dec, declaration_true: e.target.checked })} />I declare that the information given above is true and complete, and I will inform HR of any change.</label>
          </div></fieldset>
      </div>
    </Card>
  );
}

export function Onboarding() {
  const { can } = useAuth();
  const { employees, company } = useApp();
  const { toast, fail } = useToast();
  const { list, setSel, id, detail, selfOnly } = useLifecycle('onboarding');
  const d = detail.data;
  const [tab, setTab] = useState<OTab>('overview');
  const [up, setUp] = useState<{ type: string; doc_number: string; ifsc: string; bank_name: string; file: File | null } | null>(null);
  const [rej, setRej] = useState<{ id: string; remarks: string } | null>(null);
  const [ack, setAck] = useState<{ key: string; label: string; name: string; agree: boolean } | null>(null);
  const [bgv, setBgv] = useState<{ key: string; label: string; status: string; remarks: string } | null>(null);
  const [plan, setPlan] = useState<any>(null);
  const [report, setReport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [only, setOnly] = useState<'all' | 'open' | 'overdue'>('open');
  const done = d?.onboarding_status === 'completed';
  const canEdit = can('onboarding', 'edit') && d && !d.is_self;
  const canVerify = can('onboarding', 'approve') && d && !d.is_self;
  const canUpload = can('onboarding', 'create') && d && (d.is_self || can('onboarding', 'edit'));
  const formEditable = !!d && !done && !d.restricted && (d.is_self || !!canEdit);
  const call = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { detail.setData(await fn()); toast(ok); list.reload(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };

  const upload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!up?.file) { fail(new Error('Choose a PDF, PNG or JPEG file.')); return; }
    if (up.file.size > 3 * 1024 * 1024) { fail(new Error('File must be smaller than 3 MB.')); return; }
    const data_url = await fileToDataUrl(up.file);
    if (await call(() => api.post(`/lifecycle/${id}/documents`, { ...up, file: undefined, file_name: up.file!.name, data_url }), 'Document uploaded to the vault.')) setUp(null);
  };

  if (!id) {
    const rows = [...(list.data ?? [])].filter((r) => only === 'all' || (only === 'open' ? r.onboarding_status !== 'completed' : r.overdue)).sort((a, b) => Number(a.onboarding_status === 'completed') - Number(b.onboarding_status === 'completed') || a.progress - b.progress);
    const open = (list.data ?? []).filter((r) => r.onboarding_status !== 'completed');
    return (
      <>
        <PageHeader title="Onboarding" icon={UserPlus} subtitle="Joining form, document vault with mandatory KYC, policy acknowledgements, background verification, induction and the final HR sign-off." />
        <div className="mb-4 grid gap-3 sm:grid-cols-4">
          {[['In progress', open.length, 'text-sky-600'], ['Overdue', open.filter((r) => r.overdue).length, 'text-rose-600'], ['Joining form pending', open.filter((r) => !r.form_submitted).length, 'text-amber-600'], ['Completed', (list.data ?? []).length - open.length, 'text-emerald-600']].map(([l, v, c]) => (
            <Card key={String(l)} className="p-4"><p className="muted text-xs font-semibold">{l}</p><p className={`text-2xl font-extrabold ${c}`}>{v}</p></Card>))}
        </div>
        <Card className="overflow-hidden">
          <CardHeader title="Onboarding tracker" subtitle="Select an employee to open their onboarding file" actions={<select aria-label="Filter" className="input !w-auto !py-1.5 text-xs" value={only} onChange={(e) => setOnly(e.target.value as typeof only)}><option value="open">In progress</option><option value="overdue">Overdue</option><option value="all">All employees</option></select>} />
          {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : !rows.length ? <Empty title={only === 'all' ? 'No employees in scope' : 'Nothing in this view'} hint={only === 'all' ? undefined : 'Switch the filter to see all employees.'} /> : (
            <Table head={['Employee', 'Joined', 'Progress', 'Joining form', 'Mandatory KYC', 'Policies', 'BGV', 'Target date', 'Status', '']}>
              {rows.map((r) => (
                <tr key={r.employee.id} onClick={() => { setSel(r.employee.id); setTab('overview'); }} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="td"><div className="flex items-center gap-3"><Avatar name={r.employee.name} empId={r.employee.id} size="sm" /><div><p className="font-bold text-slate-900 dark:text-white">{r.employee.name}</p><p className="muted text-xs">{r.employee.code} · {r.employee.branch_name}</p></div></div></td>
                  <td className="td whitespace-nowrap">{fmtDate(r.employee.doj)}</td>
                  <td className="td w-32"><div className="mb-1 text-xs font-semibold">{r.progress}%</div><Bar value={r.progress} max={100} /></td>
                  <td className="td"><Badge status={r.form_submitted ? 'verified' : 'pending'} label={r.form_submitted ? 'Submitted' : 'Pending'} /></td>
                  <td className="td"><div className="flex gap-1">{r.kyc.map((k: any) => <Badge key={k.type} status={k.status} label={k.type === 'bank' ? 'Bank' : k.type === 'pan' ? 'PAN' : 'Aadhaar'} />)}</div></td>
                  <td className="td text-xs font-semibold">{r.policies_done}/{r.policies_total}</td><td className="td text-xs font-semibold">{r.bgv_clear}/{r.bgv_total}</td>
                  <td className="td whitespace-nowrap">{fmtDate(r.target_date)}{r.overdue && <Badge tone="bad" label="Overdue" />}</td>
                  <td className="td"><Badge status={r.onboarding_status} /></td><td className="td"><Button size="sm" variant="ghost" icon={Eye}>Open</Button></td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </>
    );
  }

  const docCard = (type: string, t: { label: string; mandatory: boolean }) => {
    const doc = d.documents.find((x: any) => x.type === type);
    return (
      <div key={type} className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
        <div className="flex items-start justify-between gap-2"><p className="text-sm font-bold">{t.label}</p>{t.mandatory && <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">MANDATORY</span>}</div>
        {doc ? (
          <>
            <p className="muted mt-1 truncate font-mono text-xs">{String(doc.doc_number ?? '').split('|').join(' · ') || '—'}</p>
            <p className="muted truncate text-xs">{doc.file_name} · {fmtDateTime(doc.uploaded_at)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5"><Badge status={doc.status} />{doc.verified_by && <span className="muted text-[11px]">by {doc.verified_by}</span>}</div>
            {doc.remarks && <p className="mt-1 text-xs text-rose-600 italic">“{doc.remarks}”</p>}
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <Button size="sm" variant="secondary" icon={Eye} onClick={() => openFile(`/documents/${doc.id}/file`).catch(fail)}>View</Button>
              {canVerify && doc.status !== 'verified' && <Button size="sm" variant="soft" icon={ShieldCheck} loading={busy} onClick={() => call(() => api.post(`/documents/${doc.id}/verify`, { status: 'verified' }), `${t.label} verified.`)}>Verify</Button>}
              {canVerify && doc.status !== 'rejected' && <Button size="sm" variant="softDanger" icon={XCircle} onClick={() => setRej({ id: doc.id, remarks: '' })}>Reject</Button>}
            </div>
          </>
        ) : <div className="mt-2 flex items-center justify-between gap-2"><p className="muted text-xs">Not uploaded yet.</p>{canUpload && <Button size="sm" variant="ghost" icon={FileUp} onClick={() => setUp({ type, doc_number: '', ifsc: '', bank_name: '', file: null })}>Upload</Button>}</div>}
      </div>
    );
  };

  return (
    <>
      <PageHeader title="Onboarding" icon={UserPlus} subtitle={d ? `${d.employee.name} · ${d.employee.code} · joined ${fmtDate(d.employee.doj)}` : 'Loading…'}
        actions={<>{!selfOnly && <Button variant="secondary" onClick={() => setSel(null)}>← All employees</Button>}
          {d && <Button variant="secondary" icon={Printer} onClick={() => setReport(true)}>Joining report</Button>}
          {canEdit && !done && d.pending.length > 0 && <Button variant="secondary" icon={BellRing} loading={busy} onClick={() => call(() => api.post(`/lifecycle/${id}/remind`), 'Reminder sent to the employee.')}>Send reminder</Button>}
          {canVerify && !done && <Button icon={BadgeCheck} loading={busy} onClick={() => call(() => api.post(`/lifecycle/${id}/complete-onboarding`), 'Onboarding completed and signed off.')}>Complete onboarding</Button>}</>} />
      {detail.loading && !d ? <Spinner /> : detail.error ? <ErrorBox message={detail.error} /> : d && (
        <div className="space-y-4">
          <Card className="p-5">
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
              <div className="flex items-center gap-3"><Avatar name={d.employee.name} empId={d.employee.id} size="lg" /><div><p className="text-lg font-extrabold">{d.employee.name}</p><p className="muted text-sm">{d.employee.designation} · {d.employee.branch_name}</p></div></div>
              <Info label="Onboarding" value={<Badge status={d.onboarding_status} />} />
              <Info label="Target completion" value={<>{fmtDate(d.target_date)} {d.overdue && <Badge tone="bad" label="Overdue" />}</>} />
              <Info label="Buddy" value={d.buddy?.name ?? '—'} />
              {d.onboarding_completed_at && <Info label="Signed off" value={`${d.onboarding_completed_by ?? 'HR'} · ${fmtDate(d.onboarding_completed_at)}`} />}
              <div className="min-w-48 flex-1"><div className="mb-1 flex justify-between text-xs font-bold"><span>Overall progress</span><span>{d.progress}%</span></div><Bar value={d.progress} max={100} /></div>
            </div>
          </Card>
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'overview', label: 'Overview', count: d.pending.length || undefined }, { key: 'form', label: 'Joining Form' }, { key: 'docs', label: 'Documents', count: d.documents.length || undefined },
            { key: 'policies', label: 'Policies', count: d.policies.length - d.policies_done || undefined }, { key: 'bgv', label: 'Background Verification' }, { key: 'checklists', label: 'Induction & HR Checklist' }]} />

          {tab === 'overview' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card><CardHeader icon={ListChecks} title={done ? 'Onboarding complete' : 'Pending items'} subtitle={done ? 'Everything is signed off' : d.is_self ? 'Complete these to finish your onboarding' : 'What is blocking the final sign-off'} />
                {!d.pending.length ? <div className="flex items-center gap-2 p-5 text-sm font-semibold text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="size-5" />{done ? 'Signed off by HR.' : 'Nothing pending — ready for HR sign-off.'}</div> : (
                  <ul className="space-y-1.5 p-4">{d.pending.map((p: string) => <li key={p} className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200"><Hourglass className="mt-0.5 size-4 shrink-0" />{p}</li>)}</ul>)}
                {d.reminders.length > 0 && <p className="muted border-t border-slate-100 px-5 py-2.5 text-xs dark:border-slate-800">{d.reminders.length} reminder(s) sent · last by {d.reminders.at(-1).by} on {fmtDateTime(d.reminders.at(-1).at)}</p>}
              </Card>
              <Card><CardHeader icon={CalendarCheck} title="First day & buddy" subtitle="Where to report, whom to meet and who will help the new joiner settle in"
                actions={canEdit && !done && <Button size="sm" variant="secondary" icon={PenLine} onClick={() => setPlan({ buddy_id: d.buddy?.id ?? '', target_date: d.target_date, report_time: d.first_day.report_time ?? '', venue: d.first_day.venue ?? '', report_to: d.first_day.report_to ?? '', notes: d.first_day.notes ?? '' })}>Edit plan</Button>} />
                <div className="grid gap-4 p-5 sm:grid-cols-2">
                  <Info label="Joining date" value={fmtDate(d.employee.doj)} /><Info label="Reporting time" value={d.first_day.report_time || '—'} />
                  <Info label="Report at" value={d.first_day.venue || d.employee.branch_name} /><Info label="Report to" value={d.first_day.report_to || '—'} />
                  <Info label="Onboarding buddy" value={d.buddy ? `${d.buddy.name}${d.buddy.designation ? ` · ${d.buddy.designation}` : ''}${d.buddy.phone ? ` · ${d.buddy.phone}` : ''}` : 'Not assigned'} /><Info label="Target completion" value={fmtDate(d.target_date)} />
                  {d.first_day.notes && <div className="sm:col-span-2"><Info label="Instructions" value={d.first_day.notes} /></div>}
                </div>
              </Card>
            </div>
          )}

          {tab === 'form' && <JoiningForm key={d.employee.id + (d.form_submitted_at ?? '')} d={d} id={id} editable={formEditable} onSaved={(v, msg) => { detail.setData(v); toast(msg); list.reload(); }} />}

          {tab === 'docs' && (
            <Card className="overflow-hidden">
              <CardHeader icon={FolderLock} title="Document vault" subtitle="Aadhaar, PAN and Bank proof are mandatory and must be verified by HR before onboarding can complete"
                actions={canUpload && <Button size="sm" icon={FileUp} onClick={() => setUp({ type: 'aadhaar', doc_number: '', ifsc: '', bank_name: '', file: null })}>Upload document</Button>} />
              <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">{Object.entries(d.doc_types as Record<string, { label: string; mandatory: boolean }>).map(([type, t]) => docCard(type, t))}</div>
            </Card>
          )}

          {tab === 'policies' && (
            <Card className="overflow-hidden"><CardHeader icon={ScrollText} title="Policy acknowledgements" subtitle={`${d.policies_done} of ${d.policies.length} acknowledged — each must be acknowledged by the employee personally`} />
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">{d.policies.map((p: any) => (
                <li key={p.key} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  {p.ack ? <CheckCircle2 className="size-5 shrink-0 text-emerald-600" /> : <Circle className="size-5 shrink-0 text-slate-300 dark:text-slate-600" />}
                  <div className="min-w-0 flex-1"><p className="text-sm font-bold">{p.label}</p><p className="muted text-xs">{p.summary}</p></div>
                  {p.ack ? <span className="muted text-xs">Acknowledged by {p.ack.name} · {fmtDateTime(p.ack.at)}</span> : d.is_self ? <Button size="sm" icon={PenLine} onClick={() => setAck({ key: p.key, label: p.label, name: '', agree: false })}>Read & acknowledge</Button> : <Badge status="pending" />}
                </li>))}</ul>
              <p className="muted border-t border-slate-100 px-5 py-2.5 text-xs dark:border-slate-800">Full policy text is published under Time & Attendance → Rules & Regulations.</p>
            </Card>
          )}

          {tab === 'bgv' && (
            <Card className="overflow-hidden"><CardHeader icon={SearchCheck} title="Background verification" subtitle={`${d.bgv_clear} of ${d.bgv.length} checks cleared — a discrepancy blocks the onboarding sign-off`} />
              <Table head={['Check', 'Status', 'Remarks', 'Updated', '']}>{d.bgv.map((c: any) => (
                <tr key={c.key}><td className="td font-semibold">{c.label}</td><td className="td"><Badge tone={BGV_TONE[c.status]} label={BGV_LABEL[c.status]} /></td><td className="td muted text-xs">{c.remarks ?? '—'}</td>
                  <td className="td muted text-xs whitespace-nowrap">{c.by ? `${c.by} · ${fmtDate(c.at)}` : '—'}</td>
                  <td className="td text-right">{canVerify && <Button size="sm" variant="secondary" onClick={() => setBgv({ key: c.key, label: c.label, status: c.status, remarks: c.remarks ?? '' })}>Update</Button>}</td></tr>))}</Table>
            </Card>
          )}

          {tab === 'checklists' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card><CardHeader icon={FileCheck2} title="Induction milestones" subtitle={`${d.milestones.filter((m: any) => m.done).length} of ${d.milestones.length} completed`} />
                <TickList items={d.milestones} disabled={!canEdit || done || busy} onToggle={(key, v) => call(() => api.patch(`/lifecycle/${id}/milestones`, { key, done: v }), 'Milestone updated.')} /></Card>
              <Card><CardHeader icon={BadgeCheck} title="Final HR checklist" subtitle={`${d.checklist.filter((m: any) => m.done).length} of ${d.checklist.length} completed`} />
                <TickList items={d.checklist} disabled={!canEdit || done || busy} onToggle={(key, v) => call(() => api.patch(`/lifecycle/${id}/checklist`, { key, done: v }), 'Checklist updated.')} /></Card>
            </div>
          )}
        </div>
      )}

      <Modal open={!!up} onClose={() => setUp(null)} size="sm" title="Upload to document vault" footer={<><Button variant="secondary" onClick={() => setUp(null)}>Cancel</Button><Button loading={busy} icon={FileUp} onClick={() => (document.getElementById('doc-form') as HTMLFormElement).requestSubmit()}>Upload</Button></>}>
        {up && d && (
          <form id="doc-form" onSubmit={upload} className="space-y-3">
            <Field label="Document type" required><select className="input" value={up.type} onChange={(e) => setUp({ ...up, type: e.target.value, doc_number: '' })}>{Object.entries(d.doc_types as Record<string, { label: string }>).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
            {up.type === 'aadhaar' && <Field label="Aadhaar number" required hint="12 digits"><input className="input" required inputMode="numeric" maxLength={12} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value })} /></Field>}
            {up.type === 'pan' && <Field label="PAN" required hint="Format ABCDE1234F"><input className="input uppercase" required maxLength={10} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value.toUpperCase() })} /></Field>}
            {up.type === 'bank' && <>
              <Field label="IFSC" required hint="11 characters, printed on the cheque or passbook. The bank is filled in from it."><input aria-label="IFSC" className="input uppercase" required maxLength={11} pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" title="IFSC format: ABCD0123456" value={up.ifsc} onChange={(e) => onIfscChange(e.target.value, up.bank_name, (ifsc, bank_name) => setUp({ ...up, ifsc, bank_name }))} /></Field>
              <Field label="Bank name" required><BankNameInput required value={up.bank_name} ifsc={up.ifsc} onChange={(v) => setUp({ ...up, bank_name: v })} /></Field>
              <Field label="Account number" required hint="9 to 18 digits"><input aria-label="Account number" className="input" required inputMode="numeric" pattern="[0-9]{9,18}" title="9 to 18 digits" maxLength={18} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value.replace(/\D/g, '') })} /></Field>
            </>}
            <Field label="File (PDF / PNG / JPEG, max 3 MB)" required><input type="file" required accept="application/pdf,image/png,image/jpeg" className="input" onChange={(e) => setUp({ ...up, file: e.target.files?.[0] ?? null })} /></Field>
          </form>
        )}
      </Modal>
      <Modal open={!!rej} onClose={() => setRej(null)} size="sm" title="Reject document" footer={<><Button variant="secondary" onClick={() => setRej(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={async () => { if (await call(() => api.post(`/documents/${rej!.id}/verify`, { status: 'rejected', remarks: rej!.remarks }), 'Document rejected.')) setRej(null); }}>Reject</Button></>}>
        <Field label="Reason (shown to the employee)" required><textarea className="input" rows={3} value={rej?.remarks ?? ''} onChange={(e) => setRej({ ...rej!, remarks: e.target.value })} /></Field>
      </Modal>
      <Modal open={!!ack} onClose={() => setAck(null)} size="sm" title="Acknowledge policy" subtitle={ack?.label} footer={<><Button variant="secondary" onClick={() => setAck(null)}>Cancel</Button><Button loading={busy} disabled={!ack?.agree || !ack?.name} onClick={async () => { if (await call(() => api.post(`/lifecycle/${id}/policies/${ack!.key}`, { name: ack!.name, agree: ack!.agree }), 'Policy acknowledged.')) setAck(null); }}>Acknowledge</Button></>}>
        {ack && <div className="space-y-3 text-sm">
          <p className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60">{d?.policies.find((p: any) => p.key === ack.key)?.summary}</p>
          <label className="flex items-start gap-2 font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-600" checked={ack.agree} onChange={(e) => setAck({ ...ack, agree: e.target.checked })} />I have read and understood this policy and agree to follow it.</label>
          <Field label="Type your full name as your signature" required hint={`Exactly as on record: ${d?.employee.name}`}><input className="input" value={ack.name} onChange={(e) => setAck({ ...ack, name: e.target.value })} /></Field>
        </div>}
      </Modal>
      <Modal open={!!bgv} onClose={() => setBgv(null)} size="sm" title="Update verification check" subtitle={bgv?.label} footer={<><Button variant="secondary" onClick={() => setBgv(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.patch(`/lifecycle/${id}/bgv`, bgv), 'Verification updated.')) setBgv(null); }}>Save</Button></>}>
        {bgv && <div className="space-y-3">
          <Field label="Status"><select className="input" value={bgv.status} onChange={(e) => setBgv({ ...bgv, status: e.target.value })}>{Object.entries(BGV_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Remarks" required={bgv.status === 'discrepancy'} hint="Agency / reference, date and finding"><textarea className="input" rows={3} value={bgv.remarks} onChange={(e) => setBgv({ ...bgv, remarks: e.target.value })} /></Field>
        </div>}
      </Modal>
      <Modal open={!!plan} onClose={() => setPlan(null)} title="First day & buddy plan" footer={<><Button variant="secondary" onClick={() => setPlan(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.patch(`/lifecycle/${id}/plan`, { buddy_id: plan.buddy_id, target_date: plan.target_date, first_day: plan }), 'Onboarding plan saved.')) setPlan(null); }}>Save plan</Button></>}>
        {plan && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Onboarding buddy" hint="The buddy is notified"><select className="input" value={plan.buddy_id} onChange={(e) => setPlan({ ...plan, buddy_id: e.target.value })}><option value="">Not assigned</option>{employees.filter((m) => m.id !== id).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.code})</option>)}</select></Field>
          <Field label="Target completion date"><input type="date" className="input" value={plan.target_date} onChange={(e) => setPlan({ ...plan, target_date: e.target.value })} /></Field>
          <Field label="Reporting time"><input type="time" className="input" value={plan.report_time} onChange={(e) => setPlan({ ...plan, report_time: e.target.value })} /></Field>
          <Field label="Report to (person)"><input className="input" value={plan.report_to} onChange={(e) => setPlan({ ...plan, report_to: e.target.value })} /></Field>
          <Field label="Venue" className="sm:col-span-2"><input className="input" placeholder="Branch front desk" value={plan.venue} onChange={(e) => setPlan({ ...plan, venue: e.target.value })} /></Field>
          <Field label="Instructions for the new joiner" className="sm:col-span-2"><textarea className="input" rows={3} placeholder="Documents to carry, dress code, schedule…" value={plan.notes} onChange={(e) => setPlan({ ...plan, notes: e.target.value })} /></Field>
        </div>}
      </Modal>
      <Modal open={report} onClose={() => setReport(false)} size="xl" title="Joining report" footer={<><Button variant="secondary" onClick={() => setReport(false)}>Close</Button><PrintButton /></>}>
        {report && d && (
          <Printable active>
            <div className="bg-white p-6 text-[12px] text-black">
              <div className="mb-3 flex items-end justify-between border-b-2 border-emerald-700 pb-2"><div><p className="text-lg font-extrabold text-emerald-800">{company.name || 'ZKC INDIA'}</p><p className="text-[10px] text-slate-600">{company.address}</p></div><div className="text-right"><p className="text-sm font-extrabold">JOINING REPORT</p><p className="text-[10px] text-slate-600">Generated {fmtDate(new Date().toISOString())}</p></div></div>
              <table className="mb-3 w-full"><tbody>
                {[['Employee', `${d.employee.name} (${d.employee.code})`, 'Date of joining', fmtDate(d.employee.doj)], ['Designation', d.employee.designation ?? '—', 'Department', d.employee.department ?? '—'], ['Branch', d.employee.branch_name, 'Onboarding status', `${d.onboarding_status === 'completed' ? 'Completed' : 'In progress'} (${d.progress}%)`],
                  ...(d.restricted ? [] : [["Father's name", d.form?.father_name || '—', 'Blood group', d.form?.blood_group || '—'], ['Current address', d.form?.current_address || '—', 'Emergency contact', [d.form?.emergency_name, d.form?.emergency_relation && `(${d.form.emergency_relation})`, d.form?.emergency_phone].filter(Boolean).join(' ') || '—']])].map((r, i) => (
                  <tr key={i}><td className="w-1/6 py-0.5 text-slate-600">{r[0]}</td><td className="w-2/6 py-0.5 font-semibold">{r[1]}</td><td className="w-1/6 py-0.5 text-slate-600">{r[2]}</td><td className="w-2/6 py-0.5 font-semibold">{r[3]}</td></tr>))}
              </tbody></table>
              {!d.restricted && d.nominees.length > 0 && <><p className="mt-2 mb-1 font-bold">Nominees</p><table className="w-full border-collapse"><thead><tr className="bg-emerald-50">{['Name', 'Relationship', 'Date of birth', 'Share'].map((h) => <th key={h} className="border border-slate-300 px-2 py-1 text-left">{h}</th>)}</tr></thead>
                <tbody>{d.nominees.map((n: any, i: number) => <tr key={i}><td className="border border-slate-300 px-2 py-1">{n.name}</td><td className="border border-slate-300 px-2 py-1">{n.relation}</td><td className="border border-slate-300 px-2 py-1">{n.dob ? fmtDate(n.dob) : '—'}</td><td className="border border-slate-300 px-2 py-1">{n.share}%</td></tr>)}</tbody></table></>}
              <p className="mt-3 mb-1 font-bold">Documents</p>
              <table className="w-full border-collapse"><thead><tr className="bg-emerald-50">{['Document', 'Status', 'Verified by'].map((h) => <th key={h} className="border border-slate-300 px-2 py-1 text-left">{h}</th>)}</tr></thead>
                <tbody>{Object.entries(d.doc_types as Record<string, { label: string; mandatory: boolean }>).filter(([type, t]) => t.mandatory || d.documents.some((x: any) => x.type === type)).map(([type, t]) => { const doc = d.documents.find((x: any) => x.type === type); return <tr key={type}><td className="border border-slate-300 px-2 py-1">{t.label}</td><td className="border border-slate-300 px-2 py-1 capitalize">{doc?.status ?? 'Not uploaded'}</td><td className="border border-slate-300 px-2 py-1">{doc?.verified_by ?? '—'}</td></tr>; })}</tbody></table>
              <div className="mt-3 grid grid-cols-2 gap-4">
                <div><p className="mb-1 font-bold">Policy acknowledgements</p>{d.policies.map((p: any) => <p key={p.key}>{p.ack ? '☑' : '☐'} {p.label}{p.ack ? ` — ${fmtDate(p.ack.at)}` : ''}</p>)}</div>
                <div><p className="mb-1 font-bold">Background verification</p>{d.bgv.map((c: any) => <p key={c.key}>{c.label}: <b>{BGV_LABEL[c.status]}</b></p>)}</div>
              </div>
              <div className="mt-12 grid grid-cols-3 gap-8 text-center text-[11px]">{['Employee signature', 'Reporting manager', company.signatory_title || 'HR Manager'].map((s) => <div key={s} className="border-t border-slate-500 pt-1">{s}</div>)}</div>
            </div>
          </Printable>
        )}
      </Modal>
    </>
  );
}

export function Provisioning() {
  const { can, user } = useAuth();
  const { toast, fail } = useToast();
  const { list, setSel, id, detail, selfOnly } = useLifecycle('provisioning');
  const d = detail.data;
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState<{ name: string; agree: boolean } | null>(null);
  const [prob, setProb] = useState<{ action: 'confirm' | 'extend'; extend_to: string; remarks: string } | null>(null);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const canEdit = can('provisioning', 'edit') && d && !d.is_self;
  const canProb = can('provisioning', 'approve') && d && !d.is_self && d.probation_status !== 'confirmed';
  const call = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { detail.setData(await fn()); toast(ok); list.reload(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };

  if (!id) return (
    <>
      <PageHeader title="Provisioning / Probation Tracking" icon={PackageCheck} subtitle="IT & asset provisioning checklist, employee acknowledgement, and probation confirmation or extension." />
      <Card className="overflow-hidden">
        <CardHeader title="Provisioning & probation tracker" />
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : !list.data?.length ? <Empty title="No employees in scope" /> : (
          <Table head={['Employee', 'Branch', 'Provisioned', 'Acknowledged', 'Probation ends', 'Probation', '']}>
            {[...list.data].sort((a, b) => Number(a.probation_status === 'confirmed') - Number(b.probation_status === 'confirmed')).map((r) => (
              <tr key={r.employee.id} onClick={() => setSel(r.employee.id)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <td className="td"><div className="flex items-center gap-3"><Avatar name={r.employee.name} empId={r.employee.id} size="sm" /><div><p className="font-bold text-slate-900 dark:text-white">{r.employee.name}</p><p className="muted text-xs">{r.employee.code} · {r.employee.designation}</p></div></div></td>
                <td className="td">{r.employee.branch_name}</td>
                <td className="td w-36"><div className="mb-1 text-xs font-semibold">{r.provisioned}/{r.provisioning_total} issued</div><Bar value={r.provisioned} max={r.provisioning_total} /></td>
                <td className="td">{r.acknowledged_at ? <Badge status="acknowledged" /> : <Badge status="pending" />}</td>
                <td className="td whitespace-nowrap">{r.probation_status === 'confirmed' ? '—' : fmtDate(r.probation_end)}</td>
                <td className="td"><Badge status={r.probation_status} /></td><td className="td"><Button size="sm" variant="ghost" icon={Eye}>Open</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );

  return (
    <>
      <PageHeader title="Provisioning / Probation Tracking" icon={PackageCheck} subtitle={d ? `${d.employee.name} · ${d.employee.code}` : 'Loading…'} actions={!selfOnly && <Button variant="secondary" onClick={() => setSel(null)}>← All employees</Button>} />
      {detail.loading && !d ? <Spinner /> : detail.error ? <ErrorBox message={detail.error} /> : d && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <Card className="overflow-hidden">
            <CardHeader icon={PackageCheck} title="IT & asset provisioning checklist" subtitle="Any change after acknowledgement asks the employee to acknowledge again" />
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.provisioning.map((p: any) => (
                <li key={p.key} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{p.label}</p><p className="muted text-xs">{p.ref ? `Ref: ${p.ref}` : 'No reference'}{p.by ? ` · ${p.by}, ${fmtDate(p.at)}` : ''}</p></div>
                  <Badge status={p.status} />
                  {canEdit && (
                    <div className="flex items-center gap-1.5">
                      <input aria-label="Reference" className="input !w-32 !py-1.5 text-xs" placeholder="Asset tag / ID" value={refs[p.key] ?? p.ref ?? ''} onChange={(e) => setRefs({ ...refs, [p.key]: e.target.value })} />
                      <select aria-label="Status" className="input !w-auto !py-1.5 text-xs" disabled={busy} value={p.status} onChange={(e) => call(() => api.patch(`/lifecycle/${id}/provisioning`, { key: p.key, status: e.target.value, ref: refs[p.key] ?? p.ref }), 'Provisioning updated.')}>
                        <option value="pending">Pending</option><option value="issued">Issued</option><option value="not_required">Not required</option>
                      </select>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          <div className="space-y-4">
            <Card><CardHeader icon={PenLine} title="Employee acknowledgement" />
              <div className="space-y-3 p-5 text-sm">
                {d.acknowledged_at ? <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-500/10"><p className="font-bold text-emerald-800 dark:text-emerald-300">Acknowledged</p><p className="muted text-xs">Signed as “{d.ack_name}” on {fmtDateTime(d.acknowledged_at)}</p></div>
                  : <p className="muted">Not yet acknowledged by the employee.</p>}
                {d.is_self && !d.acknowledged_at && <Button icon={PenLine} onClick={() => setAck({ name: '', agree: false })}>Acknowledge receipt</Button>}
                {!d.is_self && !d.acknowledged_at && <p className="muted text-xs">Only {d.employee.name} can acknowledge, from their own login.</p>}
              </div>
            </Card>
            <Card><CardHeader icon={Hourglass} title="Probation" />
              <div className="space-y-3 p-5">
                <div className="grid grid-cols-2 gap-3"><Info label="Status" value={<Badge status={d.probation_status} />} /><Info label={d.probation_status === 'confirmed' ? 'Confirmed by' : 'Probation ends'} value={d.probation_status === 'confirmed' ? d.probation_by ?? 'HR' : fmtDate(d.probation_end)} /></div>
                {d.probation_remarks && <p className="muted text-xs italic">“{d.probation_remarks}”</p>}
                {canProb && <div className="flex flex-wrap gap-2">
                  {user!.role !== 'manager' && <Button icon={BadgeCheck} onClick={() => setProb({ action: 'confirm', extend_to: '', remarks: '' })}>Confirm employment</Button>}
                  <Button variant="secondary" onClick={() => setProb({ action: 'extend', extend_to: '', remarks: '' })}>Extend probation</Button></div>}
                {d.is_self && d.probation_status !== 'confirmed' && <p className="muted text-xs">Your probation is reviewed by HR.</p>}
              </div>
            </Card>
          </div>
        </div>
      )}
      <Modal open={!!ack} onClose={() => setAck(null)} size="sm" title="Acknowledge provisioned items" footer={<><Button variant="secondary" onClick={() => setAck(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/lifecycle/${id}/acknowledge`, ack), 'Acknowledgement recorded.')) setAck(null); }}>Sign & acknowledge</Button></>}>
        {ack && d && (
          <div className="space-y-3 text-sm">
            <p>I confirm that I have received the following from ZKC INDIA in working condition and will return them on request or on separation:</p>
            <ul className="list-disc space-y-0.5 pl-5">{d.provisioning.filter((p: any) => p.status === 'issued').map((p: any) => <li key={p.key}>{p.label}{p.ref ? ` (${p.ref})` : ''}</li>)}</ul>
            <label className="flex items-start gap-2 font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-600" checked={ack.agree} onChange={(e) => setAck({ ...ack, agree: e.target.checked })} />I agree to the company asset usage and return policy.</label>
            <Field label={`Type your full name to sign (${d.employee.name})`} required><input className="input" value={ack.name} onChange={(e) => setAck({ ...ack, name: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
      <Modal open={!!prob} onClose={() => setProb(null)} size="sm" title={prob?.action === 'confirm' ? 'Confirm employment' : 'Extend probation'} footer={<><Button variant="secondary" onClick={() => setProb(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/lifecycle/${id}/probation`, prob), prob!.action === 'confirm' ? 'Probation confirmed.' : 'Probation extended.')) setProb(null); }}>Submit</Button></>}>
        {prob && <div className="space-y-3">
          {prob.action === 'extend' && <Field label="New probation end date" required><input type="date" className="input" min={d?.probation_end} value={prob.extend_to} onChange={(e) => setProb({ ...prob, extend_to: e.target.value })} /></Field>}
          <Field label="Remarks" required={prob.action === 'extend'}><textarea className="input" rows={3} value={prob.remarks} onChange={(e) => setProb({ ...prob, remarks: e.target.value })} /></Field>
        </div>}
      </Modal>
    </>
  );
}
