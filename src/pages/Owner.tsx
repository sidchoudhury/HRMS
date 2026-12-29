// Owner Console: Owner Private Employee Vault, private employee creation, privacy classification (with impact preview),
// individual grants, business roles and the sensitive-access history. Every rule is enforced by the server (server/owner.ts,
// server/privacy.ts); this page only renders what the server returns. Sensitive actions ask for the owner password again (step-up).
import { useCallback, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Crown, Eye, History, KeyRound, Lock, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, Field, Modal, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';
import { PRIVACY_LEVELS, PRIVACY_LABEL, GRANT_SCOPES } from '../../shared/roles.ts';
import { useRolesSync } from '../lib/roleSync.ts';

type Tab = 'vault' | 'create' | 'classify' | 'grants' | 'roles' | 'access';
const TONE: Record<number, string> = { 1: 'neutral', 2: 'warn', 3: 'info', 4: 'bad' };
const LevelBadge = ({ level }: { level: number }) => <Badge label={`L${level} · ${PRIVACY_LABEL[level]}`} tone={TONE[level]} />;

/** Runs an owner action; when the server answers 428 it asks for the password, confirms it, and retries once. */
function useStepUp() {
  const { fail } = useToast();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<(() => Promise<unknown>) | null>(null);
  const [until, setUntil] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    try { return await fn(); } catch (e) {
      if (e instanceof ApiError && e.status === 428) { pending.current = fn; setOpen(true); return undefined; }
      fail(e); return undefined;
    }
  }, [fail]);
  const confirm = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    try {
      const r = await api.post('/owner/step-up', { password: pw });
      setUntil(r.step_up_until); setPw(''); setOpen(false);
      const fn = pending.current; pending.current = null;
      if (fn) await fn().catch(fail);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const modal = (
    <Modal open={open} onClose={() => { setOpen(false); setPw(''); pending.current = null; }} title="Confirm it is you" subtitle="Owner actions need your password again. The confirmation lasts 10 minutes on this account." size="sm">
      <form onSubmit={confirm} className="space-y-4">
        <Field label="Your password" required><input className="input" type="password" autoComplete="current-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} required /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" icon={KeyRound} loading={busy}>Confirm</Button></div>
      </form>
    </Modal>
  );
  return { run, modal, until, setUntil };
}

export default function OwnerConsole() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>('vault');
  const step = useStepUp();
  const status = useApi<any>('/owner/status');
  if (!user?.owner) return <Card><Empty icon={Lock} title="Owner access only" hint="The Owner Console is available to the Business Owner and Authorized Directors. The technical Super Administrator profile does not include it." /></Card>;
  const until = step.until ?? status.data?.step_up_until;
  return (
    <div>
      <PageHeader title="Owner Console" icon={Crown} subtitle="Private employee vault, privacy classification, individual access grants and business roles. Every record stays in the official books."
        actions={until ? <Badge tone="good" label={`Confirmed until ${fmtDateTime(until)}`} /> : <Badge tone="neutral" label="Password confirmation needed for vault actions" />} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: 'vault', label: 'Private Vault' }, { key: 'create', label: 'Add Private Employee' }, { key: 'classify', label: 'Change Classification' },
        { key: 'grants', label: 'Access Grants' }, { key: 'roles', label: 'Business Roles' }, { key: 'access', label: 'Access History' },
      ]} />
      {tab === 'vault' && <Vault run={step.run} />}
      {tab === 'create' && <CreatePrivate run={step.run} onDone={() => setTab('vault')} />}
      {tab === 'classify' && <Classify run={step.run} />}
      {tab === 'grants' && <Grants run={step.run} />}
      {tab === 'roles' && <Roles run={step.run} />}
      {tab === 'access' && <AccessLog run={step.run} />}
      {step.modal}
    </div>
  );
}
type Run = (fn: () => Promise<unknown>) => Promise<unknown>;

/** Loads an owner endpoint through the step-up wrapper (vault reads also need a fresh confirmation) */
function useOwnerData<T>(run: Run, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => { setLoading(true); return run(async () => setData(await api.get<T>(path))).finally(() => setLoading(false)); }, [run, path]);
  return { data, loading, load };
}

function Vault({ run }: { run: Run }) {
  const v = useOwnerData<any[]>(run, '/owner/employees');
  return (
    <Card>
      <CardHeader icon={Lock} title="Privacy-classified employees" subtitle="Level 2–4 employees. Level 4 employees are excluded from every HR list, report, export, notification and the org chart." actions={<Button size="sm" icon={Eye} onClick={() => v.load()} loading={v.loading}>{v.data ? 'Refresh' : 'Open vault'}</Button>} />
      {!v.data ? <Empty icon={Lock} title="The vault is locked" hint="Open it to confirm your password and see privacy-classified employees." /> : !v.data.length ? <Empty title="No privacy-classified employees" hint="Everyone is Level 1 (Regular)." /> : (
        <Table head={['Employee', 'Level', 'Branch', 'Monthly gross', 'App access', 'Active grants', 'Joined']}>
          {v.data.map((e) => (
            <tr key={e.id}>
              <td className="td"><p className="font-semibold">{e.name}</p><p className="muted text-xs">{e.code} · {e.designation ?? '—'}</p></td>
              <td className="td"><LevelBadge level={e.privacy_level} /></td>
              <td className="td">{e.branch_name}</td>
              <td className="td">{inr(e.monthly_gross)}</td>
              <td className="td text-xs">{e.app_access ? `${e.app_access.ess ? 'Self-service on' : 'No login'} · ${String(e.app_access.attendance_mode).replace(/_/g, ' ')}` : 'Default'}</td>
              <td className="td">{e.active_grants}</td>
              <td className="td">{fmtDate(e.doj)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function CreatePrivate({ run, onDone }: { run: Run; onDone: () => void }) {
  const { branches } = useApp();
  const { toast } = useToast();
  const [f, setF] = useState<Record<string, any>>({ privacy_level: 4, ess: true, mobile: true, attendance_mode: 'mobile_app', salary_mode: 'confidential', branch_id: branches[0]?.id ?? '', employment_type: 'Full-time' });
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<any>(null);
  const set = (k: string) => (e: any) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const submit = (ev: FormEvent) => {
    ev.preventDefault(); setBusy(true);
    run(async () => {
      const r = await api.post('/owner/employees', { privacy_level: Number(f.privacy_level), app_access: { ess: f.ess, mobile: f.mobile, attendance_mode: f.attendance_mode, salary_mode: f.salary_mode },
        employee: { name: f.name, email: f.email, phone: f.phone, doj: f.doj, dob: f.dob, branch_id: f.branch_id, department: f.department, designation: f.designation, employment_type: f.employment_type, monthly_gross: Number(f.monthly_gross || 0), pan: f.pan, bank_account: f.bank_account, ifsc: f.ifsc, bank_name: f.bank_name } });
      setMade(r); toast(`${r.code} created at Level ${r.privacy_level}`);
    }).finally(() => setBusy(false));
  };
  if (made) return (
    <Card><div className="space-y-3 p-5">
      <p className="font-semibold">Employee {made.code} created in the vault (Level {made.privacy_level}).</p>
      {made.temp_password ? <p className="text-sm">Temporary password (shown once; the employee must change it at first sign-in): <code className="rounded bg-slate-100 px-2 py-1 dark:bg-slate-800">{made.temp_password}</code></p> : <p className="text-sm">Self-service login is off for this employee.</p>}
      <div className="flex gap-2"><Button onClick={onDone}>Go to vault</Button><Button variant="ghost" onClick={() => setMade(null)}>Add another</Button></div>
    </div></Card>
  );
  return (
    <Card>
      <CardHeader icon={UserPlus} title="Add a private employee" subtitle="The employee is created directly at the chosen level, in one step, so it is never visible to HR in between. Statutory, payroll and accounting records are kept as for every employee." />
      <form onSubmit={submit} className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Privacy level" required><select className="input" value={f.privacy_level} onChange={set('privacy_level')}>{PRIVACY_LEVELS.filter((p) => p.level > 1).map((p) => <option key={p.level} value={p.level}>L{p.level} · {p.label}</option>)}</select></Field>
        <Field label="Full name" required><input className="input" required value={f.name ?? ''} onChange={set('name')} /></Field>
        <Field label="Official email" required><input className="input" type="email" required value={f.email ?? ''} onChange={set('email')} /></Field>
        <Field label="Mobile"><input className="input" inputMode="numeric" value={f.phone ?? ''} onChange={set('phone')} /></Field>
        <Field label="Date of joining" required><input className="input" type="date" required value={f.doj ?? ''} onChange={set('doj')} /></Field>
        <Field label="Date of birth"><input className="input" type="date" value={f.dob ?? ''} onChange={set('dob')} /></Field>
        <Field label="Branch" required><select className="input" required value={f.branch_id} onChange={set('branch_id')}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Department"><input className="input" value={f.department ?? ''} onChange={set('department')} /></Field>
        <Field label="Designation"><input className="input" value={f.designation ?? ''} onChange={set('designation')} /></Field>
        <Field label="Monthly gross (₹)" hint="Recorded in the official payroll; visibility follows the privacy level."><input className="input" type="number" min={0} step="0.01" value={f.monthly_gross ?? ''} onChange={set('monthly_gross')} /></Field>
        <Field label="PAN"><input className="input uppercase" value={f.pan ?? ''} onChange={set('pan')} /></Field>
        <Field label="Bank account"><input className="input" inputMode="numeric" value={f.bank_account ?? ''} onChange={set('bank_account')} /></Field>
        <Field label="IFSC"><input className="input uppercase" value={f.ifsc ?? ''} onChange={set('ifsc')} /></Field>
        <Field label="Attendance mode"><select className="input" value={f.attendance_mode} onChange={set('attendance_mode')}>
          <option value="mobile_app">Own mobile app</option><option value="kiosk">Kiosk (owner-operated)</option><option value="manual_by_owner">Recorded by owner</option><option value="exempt">Exempt from attendance</option></select></Field>
        <Field label="Salary mode"><select className="input" value={f.salary_mode} onChange={set('salary_mode')}>
          <option value="confidential">B · Fully confidential</option><option value="regular_plus_private">C · Regular plus private components</option><option value="regular">A · Regular</option></select></Field>
        <div className="flex flex-col justify-end gap-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.ess} onChange={set('ess')} /> Employee self-service login</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.mobile} onChange={set('mobile')} /> Mobile app access</label>
        </div>
        <div className="sm:col-span-2 lg:col-span-3 flex justify-end"><Button type="submit" icon={UserPlus} loading={busy}>Create private employee</Button></div>
      </form>
    </Card>
  );
}

function ImpactList({ title, data }: { title: string; data: Record<string, number> }) {
  const e = Object.entries(data ?? {});
  return <div><p className="label">{title}</p>{e.length ? <ul className="text-sm">{e.map(([k, n]) => <li key={k}>{k}: {n}</li>)}</ul> : <p className="muted text-sm">No change</p>}</div>;
}
function Classify({ run }: { run: Run }) {
  const { employees, reloadMeta } = useApp() as any;
  const { toast, fail } = useToast();
  const [empId, setEmpId] = useState('');
  const [to, setTo] = useState(2);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const history = useOwnerData<any[]>(run, '/owner/privacy/history');
  const doPreview = async () => { try { setPreview(await api.post('/owner/privacy/preview', { employee_id: empId, to_level: to })); } catch (e) { fail(e); } };
  const apply = () => { setBusy(true); run(async () => { await api.post('/owner/privacy/change', { employee_id: empId, to_level: to, reason, confirm: true }); toast('Classification changed'); setPreview(null); setReason(''); reloadMeta?.(); history.load(); }).finally(() => setBusy(false)); };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader icon={ShieldCheck} title="Change an employee's privacy level" subtitle="The same employee record is reclassified; nothing is copied or deleted. Review the impact, give a reason, then confirm." />
        <div className="grid gap-4 p-5 sm:grid-cols-3">
          <Field label="Employee" required><select className="input" value={empId} onChange={(e) => { setEmpId(e.target.value); setPreview(null); }}>
            <option value="">Select…</option>{employees.map((e: any) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
          <Field label="New level" required><select className="input" value={to} onChange={(e) => { setTo(Number(e.target.value)); setPreview(null); }}>{PRIVACY_LEVELS.map((p) => <option key={p.level} value={p.level}>L{p.level} · {p.label}</option>)}</select></Field>
          <div className="flex items-end"><Button variant="secondary" icon={Eye} disabled={!empId} onClick={doPreview}>Preview impact</Button></div>
        </div>
        {preview && (
          <div className="space-y-4 border-t border-slate-100 p-5 dark:border-slate-800">
            <p className="font-semibold">{preview.employee.name}: <LevelBadge level={preview.from_level} /> → <LevelBadge level={preview.to_level} /></p>
            <div className="grid gap-4 sm:grid-cols-4">
              <ImpactList title="Lose profile access" data={preview.lose_profile} /><ImpactList title="Gain profile access" data={preview.gain_profile} />
              <ImpactList title="Lose salary visibility" data={preview.lose_salary} /><ImpactList title="Gain salary visibility" data={preview.gain_salary} />
            </div>
            {preview.warnings.map((w: string) => <p key={w} className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{w}</p>)}
            <p className="muted text-sm">{preview.records_kept}</p>
            <Field label="Reason (kept in the classification history)" required><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <div className="flex justify-end"><Button icon={ShieldCheck} disabled={reason.trim().length < 5} loading={busy} onClick={apply}>Confirm classification change</Button></div>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader icon={History} title="Classification history" actions={<Button size="sm" variant="ghost" onClick={() => history.load()} loading={history.loading}>{history.data ? 'Refresh' : 'Show'}</Button>} />
        {history.data && (history.data.length ? (
          <Table head={['When', 'Employee', 'From', 'To', 'Reason', 'By']}>
            {history.data.map((h) => <tr key={h.id}><td className="td">{fmtDateTime(h.changed_at)}</td><td className="td">{h.name} ({h.code})</td><td className="td"><LevelBadge level={h.from_level} /></td><td className="td"><LevelBadge level={h.to_level} /></td><td className="td">{h.reason}</td><td className="td">{h.changed_by_name}</td></tr>)}
          </Table>) : <Empty title="No classification changes yet" />)}
      </Card>
    </div>
  );
}

function Grants({ run }: { run: Run }) {
  const { employees } = useApp();
  const { toast } = useToast();
  const grants = useOwnerData<any[]>(run, '/owner/grants');
  const roles = useApi<any>('/owner/roles');
  const [f, setF] = useState({ employee_id: '', user_id: '', scope: 'profile', expires_on: '', reason: '' });
  const set = (k: string) => (e: any) => setF((x) => ({ ...x, [k]: e.target.value }));
  const add = (ev: FormEvent) => { ev.preventDefault(); run(async () => { await api.post('/owner/grants', { ...f, expires_on: f.expires_on || null }); toast('Grant added'); setF((x) => ({ ...x, reason: '' })); await grants.load(); }); };
  const revoke = (id: string) => run(async () => { await api.post(`/owner/grants/${id}/revoke`); toast('Grant revoked'); await grants.load(); });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader icon={KeyRound} title="Grant individual access" subtitle="For Level 2 (salary) and Level 3 (profile, salary, attendance, documents) employees. Level 4 employees cannot be shared by grant." />
        <form onSubmit={add} className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Employee" required><select className="input" required value={f.employee_id} onChange={set('employee_id')}><option value="">Select…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
          <Field label="Grant to user" required><select className="input" required value={f.user_id} onChange={set('user_id')}><option value="">Select…</option>{(roles.data?.users ?? []).filter((u: any) => u.status === 'active').map((u: any) => <option key={u.id} value={u.id}>{u.name ?? u.email}</option>)}</select></Field>
          <Field label="Covers" required><select className="input" value={f.scope} onChange={set('scope')}>{GRANT_SCOPES.map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
          <Field label="Expires on" hint="Optional"><input className="input" type="date" value={f.expires_on} onChange={set('expires_on')} /></Field>
          <Field label="Reason" required><input className="input" required value={f.reason} onChange={set('reason')} /></Field>
          <div className="sm:col-span-2 lg:col-span-5 flex justify-end"><Button type="submit" icon={KeyRound}>Add grant</Button></div>
        </form>
      </Card>
      <Card>
        <CardHeader icon={History} title="Grants" actions={<Button size="sm" variant="ghost" onClick={() => grants.load()} loading={grants.loading}>{grants.data ? 'Refresh' : 'Show'}</Button>} />
        {grants.data && (grants.data.length ? (
          <Table head={['Employee', 'User', 'Covers', 'Reason', 'Granted', 'Expires', 'Status', '']}>
            {grants.data.map((g) => <tr key={g.id}><td className="td">{g.employee_name} ({g.code})</td><td className="td">{g.user_name}</td><td className="td">{g.scope}</td><td className="td">{g.reason}</td>
              <td className="td">{fmtDate(g.granted_at)}</td><td className="td">{g.expires_at ? fmtDate(g.expires_at) : 'No expiry'}</td><td className="td"><Badge tone={g.active ? 'good' : 'neutral'} label={g.active ? 'Active' : g.revoked_at ? 'Revoked' : 'Expired'} /></td>
              <td className="td">{g.active && <Button size="sm" variant="ghost" onClick={() => revoke(g.id)}>Revoke</Button>}</td></tr>)}
          </Table>) : <Empty title="No grants yet" />)}
      </Card>
    </div>
  );
}

function Roles({ run }: { run: Run }) {
  const { toast } = useToast();
  const r = useApi<any>('/owner/roles');
  const [pick, setPick] = useState<Record<string, string>>({});
  useRolesSync(r.reload);   // roles created in another session appear here without a reload
  if (r.loading && !r.data) return <Spinner />;
  const cat: any[] = r.data?.catalogue ?? [];
  const assign = (userId: string) => run(async () => { await api.post('/owner/roles', { user_id: userId, role: pick[userId] }); toast('Role assigned'); r.reload(); });
  const revoke = (id: string) => run(async () => { await api.post(`/owner/roles/${id}/revoke`); toast('Role removed'); r.reload(); });
  return (
    <Card>
      <CardHeader icon={Users} title="Business roles" subtitle="A user can hold several roles. Each built-in role must match the user's access profile. Custom roles fit any profile but only narrow it: the user keeps just the actions their profile and the role both allow. Business Owner, Authorized Director and Confidential Payroll Officer need your password confirmation." />
      <Table head={['User', 'Access profile', 'Business roles', 'Add role']}>
        {(r.data?.users ?? []).map((u: any) => (
          <tr key={u.id}>
            <td className="td"><p className="font-semibold">{u.name ?? u.email}</p><p className="muted text-xs">{u.code ?? ''} {u.status !== 'active' ? `· ${u.status}` : ''}</p></td>
            <td className="td text-sm">{u.role.replace('_', ' ')}</td>
            <td className="td"><div className="flex flex-wrap gap-1">{u.business_roles.map((b: any) => <span key={b.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800">{cat.find((c) => c.key === b.role)?.label ?? b.role}<button type="button" aria-label={`Remove ${b.role}`} className="text-rose-600" onClick={() => revoke(b.id)}>×</button></span>)}</div></td>
            <td className="td"><div className="flex gap-2"><select className="input !py-1 text-xs" value={pick[u.id] ?? ''} onChange={(e) => setPick((p) => ({ ...p, [u.id]: e.target.value }))}><option value="">Choose…</option>{cat.filter((c) => c.base === u.role).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}{cat.some((c) => c.custom && c.active !== false) && <optgroup label="Custom roles (narrow access only)">{cat.filter((c) => c.custom && c.active !== false).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>}</select>
              <Button size="sm" disabled={!pick[u.id]} onClick={() => assign(u.id)}>Add</Button></div></td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function AccessLog({ run }: { run: Run }) {
  const log = useOwnerData<any[]>(run, '/owner/access-log');
  return (
    <Card>
      <CardHeader icon={History} title="Sensitive access history" subtitle="Who opened privacy-classified employee records, payslips and dossiers, including refused attempts and owner password confirmations." actions={<Button size="sm" variant="ghost" onClick={() => log.load()} loading={log.loading}>{log.data ? 'Refresh' : 'Show'}</Button>} />
      {log.data && (log.data.length ? (
        <Table head={['When', 'User', 'Action', 'Employee', 'Outcome']}>
          {log.data.map((l) => <tr key={l.id}><td className="td">{fmtDateTime(l.at)}</td><td className="td">{l.user_name}</td><td className="td">{l.action}</td><td className="td">{l.employee_name ? `${l.employee_name} (${l.code})` : '—'}</td><td className="td"><Badge tone={l.outcome === 'allowed' ? 'good' : 'bad'} label={l.outcome} /></td></tr>)}
        </Table>) : <Empty title="No sensitive access recorded yet" />)}
    </Card>
  );
}
