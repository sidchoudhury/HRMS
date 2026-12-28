import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, Check, Contact, EyeOff, KeyRound, Network, Pencil, Search, UserPlus, Users, X, Copy } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr, titleCase } from '../lib/format.ts';
import { ROLES, ROLE_LABEL } from '../../shared/collections.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, Table } from '../components/ui.tsx';
import { ProfilePhotoModal } from '../components/Photo.tsx';

const BLANK = { name: '', email: '', phone: '', gender: '', dob: '', doj: '', department: '', designation: '', branch_id: '', manager_id: '', employment_type: 'Full-time', monthly_gross: '', role: 'employee',
  personal_email: '', official_phone: '', bank_name: '', bank_account: '', ifsc: '', pan: '', aadhaar: '', uan: '', esi_no: '', address: '', emergency_contact: '', notice_days: 30 };

export function Employees() {
  const { user, can, isGlobal } = useAuth();
  const { branches, banks, employees, reloadMeta, today } = useApp();
  const { toast, fail } = useToast();
  const nav = useNavigate();
  const { data, loading, error, reload } = useApi<any[]>('/employees');
  const canEdit = can('employees', 'edit');
  const pending = useApi<any[]>(canEdit ? '/users/pending' : null);
  const depts = useApi<any[]>(can('masters') ? '/departments' : null);
  const desigs = useApi<any[]>(can('masters') ? '/designations' : null);
  const master = (rows: any[] | null | undefined, current: string) => [...new Set([...(rows ?? []).map((r) => String(r.data.name)), ...(current ? [current] : [])])].sort((a, b) => a.localeCompare(b));
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [form, setForm] = useState<any>(null);
  const [photoFor, setPhotoFor] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{ name: string; code: string; email: string; pw: string } | null>(null);
  const rows = useMemo(() => (data ?? []).filter((e) => (!status || e.status === status) && (!q || [e.name, e.code, e.email, e.designation, e.department, e.branch_name].join(' ').toLowerCase().includes(q.toLowerCase()))), [data, q, status]);
  const grantable = ROLES.filter((r) => user!.role === 'super_admin' || r === 'employee' || r === 'manager');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (form.id) { const { monthly_gross: mg, ...rest } = form as any; await api.patch(`/employees/${form.id}`, (form as any).salary_restricted ? rest : { ...rest, monthly_gross: mg }); toast('Employee updated.'); }
      else {
        const r = await api.post('/employees', form);
        setSecret({ name: r.name, code: r.code, email: r.email, pw: r.temp_password });
        toast(`${r.name} added as ${r.code}. Onboarding has been opened.`);
      }
      setForm(null); reload(); reloadMeta();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const resetPw = async (e: any) => {
    if (!window.confirm(`Issue a new temporary password for ${e.name}? Their current sessions will be signed out.`)) return;
    try { const r = await api.post(`/employees/${e.id}/reset-password`); setSecret({ name: e.name, code: e.code, email: e.email, pw: r.temp_password }); } catch (err) { fail(err); }
  };
  const decide = async (id: string, approve: boolean) => { try { await api.post(`/users/${id}/decision`, { approve }); toast(approve ? 'Account activated.' : 'Request rejected.'); pending.reload(); } catch (err) { fail(err); } };
  const bind = (k: string) => ({ value: form?.[k] ?? '', onChange: (e: { target: { value: string } }) => setForm((p: any) => ({ ...p, [k]: e.target.value })) });
  const self = form?.id && form.id === user?.employee_id;

  return (
    <>
      <PageHeader title="Employees Directory" icon={Users} subtitle={isGlobal ? 'All branches — use the header branch switcher to filter.' : 'Employees assigned to your branch. Salary, bank and KYC details are redacted for your role.'}
        actions={can('employees', 'create') && <Button icon={UserPlus} onClick={() => setForm({ ...BLANK, doj: today })}>Add Employee</Button>} />
      {!!pending.data?.length && (
        <Card className="mb-4 overflow-hidden border-amber-300 dark:border-amber-700">
          <CardHeader title="Pending sign-up requests" subtitle="Approve to activate the employee's portal login" />
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">{pending.data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm"><span><b>{p.name}</b> <span className="muted">({p.code}) · {p.email} · {p.branch_name} · requested {fmtDateTime(p.created_at)}</span></span>
              <span className="flex gap-2"><Button size="sm" variant="soft" icon={Check} onClick={() => decide(p.id, true)}>Approve</Button><Button size="sm" variant="softDanger" icon={X} onClick={() => decide(p.id, false)}>Reject</Button></span></li>
          ))}</ul>
        </Card>
      )}
      <Card className="overflow-hidden">
        <CardHeader title="Employee master" subtitle={`${rows.length} of ${data?.length ?? 0} employees`} actions={<>
          <select aria-label="Status" className="input !w-auto !py-1.5 text-xs" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['active', 'probation', 'notice', 'exited'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
          <div className="relative"><Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-slate-400" /><input aria-label="Search employees" className="input !w-56 !py-1.5 !pl-8 text-xs" placeholder="Search name, ID, designation…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </>} />
        {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : !rows.length ? <Empty title="No employees match" /> : (
          <Table head={['Employee', 'Designation', 'Branch', 'Reporting to', 'Joined', 'Monthly gross', 'Role', 'Status', '']}>
            {rows.map((e) => (
              <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <td className="td"><div className="flex items-center gap-3"><Avatar name={e.name} photo={e.photo_id} /><div><p className="font-bold text-slate-900 dark:text-white">{e.name}</p><p className="muted text-xs">{e.code} · {e.email}</p></div></div></td>
                <td className="td">{e.designation}<p className="muted text-xs">{e.department}</p></td>
                <td className="td">{e.branch_name}<p className="muted text-xs">{e.branch_code}</p></td>
                <td className="td">{e.manager_name ?? '—'}</td>
                <td className="td whitespace-nowrap">{fmtDate(e.doj)}</td>
                <td className="td tabular-nums">{e.redacted || e.salary_restricted ? <span className="muted inline-flex items-center gap-1 text-xs"><EyeOff className="size-3.5" />{e.salary_restricted ? 'Confidential' : 'Restricted'}</span> : inr(e.monthly_gross)}</td>
                <td className="td text-xs">{e.role ? ROLE_LABEL[e.role as keyof typeof ROLE_LABEL] : '—'}{e.account_status === 'pending' && <Badge status="pending" />}</td>
                <td className="td"><Badge status={e.status} /></td>
                <td className="td"><div className="flex justify-end gap-1">
                  {can('dossier') && <Button size="sm" variant="ghost" icon={Contact} title="Open 360° dossier" aria-label="Dossier" onClick={() => nav(`/dossier?employee=${e.id}`)} />}
                  {canEdit && <Button size="sm" variant="ghost" icon={Pencil} title="Edit" aria-label="Edit" onClick={() => setForm({ ...BLANK, ...Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v ?? ''])) })} />}
                  {canEdit && e.id !== user?.employee_id && <Button size="sm" variant="ghost" icon={KeyRound} title="Issue temporary password" aria-label="Reset password" onClick={() => resetPw(e)} />}
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Modal open={!!form} onClose={() => setForm(null)} size="xl" title={form?.id ? `Edit ${form.name}` : 'Add Employee'} subtitle={form?.id ? form.code : 'Creates the employee record, a portal login with a temporary password, leave balances and the onboarding checklist.'}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>Cancel</Button><Button loading={busy} onClick={() => (document.getElementById('emp-form') as HTMLFormElement).requestSubmit()}>{form?.id ? 'Save changes' : 'Create employee'}</Button></>}>
        {form && (
          <form id="emp-form" onSubmit={save} className="space-y-5">
            {form.id && (
              <div className="flex items-center gap-4 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <Avatar name={form.name} photo={form.photo_id} size="lg" />
                <div className="min-w-0 flex-1"><p className="text-sm font-semibold">Profile photo</p><p className="muted text-xs">Shown in the directory, org chart, attendance and approvals. KYC photos stay in documents.</p></div>
                <Button size="sm" variant="secondary" icon={Camera} onClick={() => setPhotoFor(form)}>{form.photo_id ? 'Change' : 'Add photo'}</Button>
              </div>
            )}
            {self && <p className="rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">You are editing your own record: salary, role, bank / KYC identity and reporting line are locked and must be changed by another administrator.</p>}
            <fieldset><legend className="mb-2 text-xs font-extrabold tracking-wider text-emerald-700 uppercase dark:text-emerald-400">Personal</legend>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Full name" required><input className="input" required {...bind('name')} /></Field>
                <Field label="Official email" required><input className="input" type="email" required {...bind('email')} /></Field>
                <Field label="Official mobile number"><input className="input" inputMode="numeric" maxLength={10} placeholder="10-digit" {...bind('official_phone')} /></Field>
                <Field label="Personal email"><input className="input" type="email" placeholder="name@example.com" {...bind('personal_email')} /></Field>
                <Field label="Personal mobile number"><input className="input" inputMode="numeric" maxLength={10} placeholder="10-digit" {...bind('phone')} /></Field>
                <Field label="Gender"><select className="input" {...bind('gender')}><option value="">Select…</option><option>Male</option><option>Female</option><option>Other</option></select></Field>
                <Field label="Date of birth"><input className="input" type="date" {...bind('dob')} /></Field>
                <Field label="Emergency contact"><input className="input" {...bind('emergency_contact')} /></Field>
                <Field label="Address" className="sm:col-span-3"><input className="input" {...bind('address')} /></Field>
              </div></fieldset>
            <fieldset><legend className="mb-2 text-xs font-extrabold tracking-wider text-emerald-700 uppercase dark:text-emerald-400">Employment</legend>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Date of joining" required><input className="input" type="date" required disabled={self} {...bind('doj')} /></Field>
                <Field label="Branch" required><select className="input" required disabled={self} {...bind('branch_id')}><option value="">Select branch…</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}</select></Field>
                <Field label="Reporting manager"><select className="input" disabled={self} {...bind('manager_id')}><option value="">None</option>{employees.filter((m) => m.id !== form.id).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.code})</option>)}</select></Field>
                <Field label="Department" hint={depts.data && !depts.data.length ? "The Department Master is empty: add departments in Masters first." : "From the Department Master"}><select className="input" {...bind('department')}><option value="">Select department…</option>{master(depts.data, form.department).map((d) => <option key={d}>{d}</option>)}</select></Field>
                <Field label="Designation" hint={desigs.data && !desigs.data.length ? "The Designation Master is empty: add designations in Masters first." : "From the Designation Master"}><select className="input" {...bind('designation')}><option value="">Select designation…</option>{master(desigs.data, form.designation).map((d) => <option key={d}>{d}</option>)}</select></Field>
                <Field label="Employment type"><select className="input" {...bind('employment_type')}>{['Full-time', 'Part-time', 'Contract', 'Intern'].map((o) => <option key={o}>{o}</option>)}</select></Field>
                <Field label="Portal role" hint={user!.role !== 'super_admin' ? 'HR / Finance / Admin roles are granted by the Super Administrator.' : undefined}>
                  <select className="input" disabled={self || (form.id && !grantable.includes(form.role))} {...bind('role')}>{(grantable.includes(form.role) ? grantable : [form.role]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r as keyof typeof ROLE_LABEL]}</option>)}</select></Field>
                {form.salary_restricted ? <Field label="Monthly gross salary (₹)" hint="Confidential salary: kept unchanged when you save. Only the owner or a Confidential Payroll Officer can change it."><input className="input" disabled placeholder="Confidential" /></Field>
                  : <Field label="Monthly gross salary (₹)" required><input className="input" type="number" min={0} required disabled={self} {...bind('monthly_gross')} /></Field>}
                <Field label="Notice period (days)"><input className="input" type="number" min={0} max={180} disabled={self} {...bind('notice_days')} /></Field>
              </div></fieldset>
            <fieldset><legend className="mb-2 text-xs font-extrabold tracking-wider text-emerald-700 uppercase dark:text-emerald-400">Statutory & bank <span className="muted font-medium normal-case">— normally filled automatically when HR verifies KYC in Onboarding</span></legend>
              <div className="grid gap-4 sm:grid-cols-4">
                <Field label="PAN"><input className="input uppercase" maxLength={10} disabled={self} {...bind('pan')} /></Field>
                <Field label="Aadhaar"><input className="input" maxLength={12} inputMode="numeric" disabled={self} {...bind('aadhaar')} /></Field>
                <Field label="UAN (PF)"><input className="input" maxLength={12} {...bind('uan')} /></Field>
                <Field label="ESI number"><input className="input" maxLength={17} {...bind('esi_no')} /></Field>
                <Field label="Bank name" hint={banks.length ? 'From the Bank master (ERP)' : undefined}>{banks.length
                  ? <select className="input" disabled={self} {...bind('bank_name')}><option value="">Select bank</option>{form?.bank_name && !banks.some((b) => b.name === form?.bank_name) && <option value={form?.bank_name}>{form?.bank_name}</option>}{banks.map((b) => <option key={b.code} value={b.name}>{b.name}</option>)}</select>
                  : <input className="input" disabled={self} {...bind('bank_name')} />}</Field>
                <Field label="Account number"><input className="input" inputMode="numeric" disabled={self} {...bind('bank_account')} /></Field>
                <Field label="IFSC"><input className="input uppercase" maxLength={11} disabled={self} {...bind('ifsc')} /></Field>
              </div></fieldset>
          </form>
        )}
      </Modal>

      <Modal open={!!secret} onClose={() => setSecret(null)} size="sm" title="Temporary login credentials" footer={<Button onClick={() => setSecret(null)}>I have shared it securely</Button>}>
        {secret && (
          <div className="space-y-3 text-sm">
            <p>Share these with <b>{secret.name}</b> ({secret.code}). This password is shown <b>only once</b> and must be changed at first login.</p>
            <div className="rounded-xl bg-slate-100 p-3 font-mono text-sm dark:bg-slate-800"><p>Login: {secret.email}</p><p>Password: <b>{secret.pw}</b></p></div>
            <Button variant="secondary" icon={Copy} onClick={() => navigator.clipboard?.writeText(`${secret.email} / ${secret.pw}`).then(() => toast('Copied to clipboard.'))}>Copy</Button>
          </div>
        )}
      </Modal>
      {photoFor && <ProfilePhotoModal open onClose={() => setPhotoFor(null)} employeeId={photoFor.id} name={photoFor.name} currentPhoto={photoFor.photo_id} onSaved={(id) => { setForm((f: any) => (f && f.id === photoFor.id ? { ...f, photo_id: id } : f)); reload(); }} />}
    </>
  );
}

export function EmployeeMapping() {
  const { user, can } = useAuth();
  const { branches, employees, reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const { data, loading, error, reload } = useApi<any[]>('/employees');
  const shifts = useApi<any[]>('/shifts');
  const edit = can('employee_mapping', 'edit');
  const [saving, setSaving] = useState('');
  const patch = async (e: any, body: Record<string, string>) => {
    setSaving(e.id);
    try { await api.patch(`/employees/${e.id}/mapping`, body); toast(`${e.name}: mapping updated.`); reload(); reloadMeta(); } catch (err) { fail(err); } finally { setSaving(''); }
  };
  const sel = (e: any, key: string, options: { value: string; label: string }[], empty?: string) => (
    <select aria-label={key} className="input !w-auto min-w-40 !py-1.5 text-xs" disabled={!edit || e.id === user?.employee_id || saving === e.id || e.status === 'exited'} value={e[key] ?? ''} onChange={(ev) => patch(e, { [key]: ev.target.value })}>
      {empty && <option value="">{empty}</option>}{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
  return (
    <>
      <PageHeader title="Employee Mapping" icon={Network} subtitle="Assign each employee to a branch, reporting manager and shift. Branch mapping drives what managers can see and approve." />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {branches.map((b) => <Card key={b.id} className="p-4"><p className="text-sm font-bold">{b.name}</p><p className="muted text-xs">{b.code} · {b.city}, {b.state}</p><p className="mt-2 text-2xl font-extrabold">{(data ?? []).filter((e) => e.branch_id === b.id && e.status !== 'exited').length}<span className="muted ml-1.5 text-xs font-semibold">employees</span></p></Card>)}
      </div>
      <Card className="overflow-hidden">
        <CardHeader title="Branch, manager & shift mapping" subtitle={edit ? 'Changes save immediately and are audited. You cannot change your own mapping.' : 'Read-only for your role'} />
        {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : (
          <Table head={['Employee', 'Department', 'Branch', 'Reporting manager', 'Shift']}>
            {(data ?? []).filter((e) => e.status !== 'exited').map((e) => (
              <tr key={e.id}>
                <td className="td"><div className="flex items-center gap-3"><Avatar name={e.name} photo={e.photo_id} empId={e.id} size="sm" /><div><p className="font-bold text-slate-900 dark:text-white">{e.name}</p><p className="muted text-xs">{e.code} · {e.designation}</p></div></div></td>
                <td className="td">{e.department ?? '—'}</td>
                <td className="td">{sel(e, 'branch_id', branches.map((b) => ({ value: b.id, label: `${b.name} (${b.code})` })))}</td>
                <td className="td">{sel(e, 'manager_id', employees.filter((m) => m.id !== e.id).map((m) => ({ value: m.id, label: `${m.name} (${m.code})` })), 'No manager')}</td>
                <td className="td">{sel(e, 'shift_id', (shifts.data ?? []).map((s) => ({ value: s.id, label: `${s.data.name} ${s.data.start_time}–${s.data.end_time}` })), 'Default shift')}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
