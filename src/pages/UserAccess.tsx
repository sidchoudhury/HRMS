// User & Access Management (Technical Super Administrators). Ordinary staff only: own, super administrator, owner and other
// privileged accounts, and privacy-restricted employees, are never listed or changeable here. Every rule is enforced by the
// server (server/userAdmin.ts); this page only presents it.
import { useEffect, useState } from 'react';
import { Copy, Eye, KeyRound, LogOut, Plus, Power, RefreshCw, Search, ShieldCheck, UserCog, UserPlus } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';
import { MODULES } from '../../shared/collections.ts';
import { CUSTOM_ROLE_MODULES } from '../../shared/customRoles.ts';
import type { CustomRole } from '../../shared/customRoles.ts';
import { announceRolesChanged, useRolesSync } from '../lib/roleSync.ts';
import { RoleEditor } from './Permissions.tsx';

type Tab = 'staff' | 'roles' | 'sessions';
interface Access { branch_ids: string[] | null; front_desk: boolean; front_desk_branches: string[]; front_desk_mode?: 'reception' | 'security' }
interface StaffRow {
  employee_id: string; code: string; name: string; designation: string | null; employee_status: string; employee_email: string | null; branch_id: string; branch_name: string;
  user_id: string | null; login_id: string | null; profile: string | null; profile_label: string | null; account_status: string | null; must_change: boolean; is_demo: boolean;
  last_login: string | null; active_sessions: number; custom_roles: { key: string; name: string; active: boolean }[]; access: Access;
}
const GLOBAL_PROFILES = ['hr', 'finance'];

export default function UserAccess() {
  const [tab, setTab] = useState<Tab>('staff');
  return (
    <>
      <PageHeader title="User & Access Management" icon={UserCog} subtitle="Logins, passwords, sessions and access of ordinary staff. Super administrator, owner and other privileged accounts, and your own account, are managed elsewhere and never appear here." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'staff', label: 'Staff logins & access' }, { key: 'roles', label: 'Custom roles' }, { key: 'sessions', label: 'Sessions' }]} />
      {tab === 'staff' && <Staff />}
      {tab === 'roles' && <Roles />}
      {tab === 'sessions' && <Sessions />}
    </>
  );
}

/** Shows a temporary password exactly once. It is held only in this component's state and cleared on close. */
function OneTimePassword({ secret, onClose }: { secret: { login_id: string; temp_password: string } | null; onClose: () => void }) {
  const { toast } = useToast();
  return (
    <Modal open={!!secret} onClose={onClose} size="sm" title="Temporary password" subtitle="Shown once only. It is not stored and cannot be displayed again."
      footer={<Button onClick={onClose}>I have given it to the employee</Button>}>
      {secret && (
        <div className="space-y-3">
          <Field label="Login ID"><p className="font-mono text-sm">{secret.login_id}</p></Field>
          <Field label="Temporary password">
            <div className="flex items-center gap-2"><code data-testid="temp-password" className="rounded-lg bg-slate-100 px-3 py-2 font-mono text-base font-bold dark:bg-slate-800">{secret.temp_password}</code>
              <Button size="sm" variant="secondary" icon={Copy} onClick={() => { navigator.clipboard?.writeText(secret.temp_password).then(() => toast('Copied')).catch(() => {}); }}>Copy</Button></div>
          </Field>
          <p className="text-xs text-slate-600 dark:text-slate-300">The employee must change it at first sign-in before using anything else. All their other sessions have been signed out.</p>
        </div>
      )}
    </Modal>
  );
}

function statusBadge(r: StaffRow) {
  if (!r.user_id) return <Badge tone="neutral" label="No login" />;
  return (
    <span className="flex flex-wrap gap-1">
      <Badge tone={r.account_status === 'active' ? 'good' : r.account_status === 'pending' ? 'warn' : 'bad'} label={r.account_status === 'disabled' ? 'deactivated' : r.account_status ?? ''} />
      {r.must_change && <Badge tone="warn" label="temporary password" />}
    </span>
  );
}

function Staff() {
  const { branches } = useApp();
  const initialQ = new URLSearchParams(window.location.search).get('q') ?? '';   // deep link from the 360° Dossier's Change Role
  const [q, setQ] = useState(initialQ), [dq, setDq] = useState(initialQ);
  const [branch, setBranch] = useState('all'), [status, setStatus] = useState('all');
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const list = useApi<{ rows: StaffRow[]; total: number }>('/admin/users', { q: dq, branch, status });
  const [open, setOpen] = useState<StaffRow | null>(null);
  const [creating, setCreating] = useState<StaffRow | null>(null);
  const [secret, setSecret] = useState<{ login_id: string; temp_password: string } | null>(null);
  const rows = list.data?.rows ?? [];
  return (
    <Card>
      <CardHeader icon={Search} title="Staff" subtitle={list.data ? `${list.data.total} staff member${list.data.total === 1 ? '' : 's'}${list.data.total > rows.length ? ` · showing first ${rows.length}` : ''}` : undefined} />
      <div className="grid gap-3 border-b border-slate-100 px-4 pb-4 sm:grid-cols-[2fr_1fr_1fr] dark:border-slate-800">
        <input className="input" aria-label="Search staff" placeholder="Search by name, employee ID or login ID" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}><option value="all">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">Any status</option><option value="active">Active</option><option value="disabled">Deactivated</option><option value="pending">Awaiting approval</option><option value="temporary">Temporary password</option><option value="no_login">No login yet</option>
        </select>
      </div>
      {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : rows.length ? (
        <Table head={['Staff', 'Branch', 'Login ID', 'Profile & roles', 'Status', 'Last login', '']}>
          {rows.map((r) => (
            <tr key={r.employee_id}>
              <td className="td"><p className="font-semibold">{r.name}</p><p className="muted text-xs">{r.code}{r.designation ? ` · ${r.designation}` : ''}{r.employee_status === 'exited' ? ' · exited' : ''}</p></td>
              <td className="td text-sm">{r.branch_name}</td>
              <td className="td font-mono text-xs">{r.login_id ?? '—'}</td>
              <td className="td text-xs"><p>{r.profile_label ?? '—'}</p>{r.custom_roles.map((c) => <span key={c.key} className="mr-1 inline-block rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800">{c.name}</span>)}{r.access.front_desk && <span className="inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Front Desk</span>}{r.access.branch_ids && <span className="ml-1 inline-block rounded-full bg-sky-50 px-2 py-0.5 text-sky-800 dark:bg-sky-950 dark:text-sky-200">{r.access.branch_ids.length} branch{r.access.branch_ids.length === 1 ? '' : 'es'}</span>}</td>
              <td className="td">{statusBadge(r)}</td>
              <td className="td text-xs whitespace-nowrap">{r.last_login ? fmtDateTime(r.last_login) : r.user_id ? 'Never' : '—'}</td>
              <td className="td text-right">{r.user_id
                ? <Button size="sm" variant="secondary" onClick={() => setOpen(r)}>Manage</Button>
                : r.employee_status !== 'exited' && <Button size="sm" icon={UserPlus} onClick={() => setCreating(r)}>Create login</Button>}</td>
            </tr>
          ))}
        </Table>
      ) : <Empty title="No staff match" hint="Try another name, employee ID, login ID, branch or status." />}
      {open && <Manage row={open} onClose={() => setOpen(null)} onChanged={list.reload} onSecret={setSecret} />}
      {creating && <CreateLogin row={creating} onClose={() => setCreating(null)} onDone={(s) => { setCreating(null); setSecret(s); list.reload(); }} />}
      <OneTimePassword secret={secret} onClose={() => setSecret(null)} />
    </Card>
  );
}

function CreateLogin({ row, onClose, onDone }: { row: StaffRow; onClose: () => void; onDone: (s: { login_id: string; temp_password: string }) => void }) {
  const { fail } = useToast();
  const [profile, setProfile] = useState('employee');
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { onDone(await api.post(`/admin/employees/${row.employee_id}/login`, { profile })); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Modal open onClose={onClose} size="sm" title={`Create login: ${row.name}`} subtitle="A temporary password is generated and shown once. The employee must change it at first sign-in."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={UserPlus} loading={busy} onClick={go}>Create login</Button></>}>
      <div className="space-y-3">
        <Field label="Login ID (official email)"><p className="font-mono text-sm">{row.employee_email || '— add an official email to the employee record first —'}</p></Field>
        <Field label="Access profile"><select className="input" aria-label="Access profile" value={profile} onChange={(e) => setProfile(e.target.value)}>
          <option value="employee">Employee</option><option value="manager">Manager</option><option value="hr">HR Manager</option><option value="finance">Finance Manager</option></select></Field>
      </div>
    </Modal>
  );
}

function Manage({ row, onClose, onChanged, onSecret }: { row: StaffRow; onClose: () => void; onChanged: () => void; onSecret: (s: { login_id: string; temp_password: string }) => void }) {
  const { toast, fail } = useToast();
  const { branches } = useApp();
  const act = useApi<any>(`/admin/users/${row.user_id}/activity`);
  const roles = useApi<CustomRole[]>('/roles/custom');
  useRolesSync(roles.reload);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState(row.account_status);
  const [p, setP] = useState<Access & { custom_roles: string[] }>({ custom_roles: row.custom_roles.map((c) => c.key), ...row.access });
  const [preview, setPreview] = useState<any>(null);
  const [previewKey, setPreviewKey] = useState('');
  const key = JSON.stringify(p);
  const stale = !preview || previewKey !== key;
  const run = async (name: string, fn: () => Promise<void>) => { setBusy(name); try { await fn(); } catch (e) { fail(e); } finally { setBusy(null); } };
  const body = () => ({ custom_roles: p.custom_roles, branch_ids: p.branch_ids, front_desk: p.front_desk, front_desk_branches: p.front_desk ? p.front_desk_branches : [], front_desk_mode: p.front_desk_mode ?? 'reception' });
  const doPreview = () => run('preview', async () => { setPreview(await api.post(`/admin/users/${row.user_id}/access/preview`, body())); setPreviewKey(key); });
  const save = () => run('save', async () => { await api.put(`/admin/users/${row.user_id}/access`, body()); toast('Access saved. It applies from the user\'s next action.'); onChanged(); announceRolesChanged(); onClose(); });
  const setStatusTo = (active: boolean) => run('status', async () => {
    if (!active && !confirm(`Deactivate ${row.name}? They are signed out everywhere and cannot sign in until reactivated.`)) return;
    const r = await api.post<{ status: string }>(`/admin/users/${row.user_id}/status`, { active }); setStatus(r.status); toast(active ? 'Account activated' : 'Account deactivated and signed out'); onChanged(); act.reload();
  });
  const reset = () => run('reset', async () => {
    if (!confirm(`Reset the password of ${row.name}? Their current password stops working and all sessions are signed out.`)) return;
    const r = await api.post<{ login_id: string; temp_password: string }>(`/admin/users/${row.user_id}/reset-password`); onSecret(r); onChanged(); onClose();
  });
  const revoke = () => run('revoke', async () => { const r = await api.post<{ revoked: number }>(`/admin/users/${row.user_id}/revoke-sessions`); toast(`Signed out ${r.revoked} session${r.revoked === 1 ? '' : 's'}`); act.reload(); onChanged(); });
  const assignable = (roles.data ?? []).filter((r) => r.active || p.custom_roles.includes(r.key));
  const toggleIn = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const global = GLOBAL_PROFILES.includes(row.profile ?? '');
  return (
    <Modal open onClose={onClose} size="xl" title={`${row.name} · ${row.code}`} subtitle={`${row.login_id} · ${row.profile_label} · ${row.branch_name}`}>
      <div className="space-y-5">
        <section className="flex flex-wrap items-center gap-2">
          {status === 'active'
            ? <Button variant="secondary" icon={Power} loading={busy === 'status'} onClick={() => setStatusTo(false)}>Deactivate</Button>
            : status === 'disabled' && <Button icon={Power} loading={busy === 'status'} onClick={() => setStatusTo(true)}>Activate</Button>}
          <Button variant="secondary" icon={KeyRound} loading={busy === 'reset'} disabled={row.is_demo} onClick={reset}>Reset password</Button>
          <Button variant="secondary" icon={LogOut} loading={busy === 'revoke'} onClick={revoke}>Sign out all sessions</Button>
          {status === 'pending' && <span className="text-xs text-amber-700">Awaiting sign-up approval on the Employees page.</span>}
        </section>

        <section className="rounded-xl border border-slate-100 p-4 dark:border-slate-800">
          <h3 className="mb-1 font-bold">Access</h3>
          <p className="muted mb-3 text-xs">The {row.profile_label} profile stays as it is. Custom roles can only narrow it. Front Desk is an explicit opt-in for the chosen branches only: Reception adds the attendance kiosk and front desk operations; Security adds pass verification and entry / exit recording. Neither adds payroll, salary, bank, documents or confidential recruitment access.</p>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Custom roles">
              <div className="space-y-1">{assignable.length ? assignable.map((r) => (
                <label key={r.key} className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-emerald-600" checked={p.custom_roles.includes(r.key)} onChange={() => setP({ ...p, custom_roles: toggleIn(p.custom_roles, r.key) })} />{r.name}{!r.active && <span className="text-xs text-amber-700">(deactivated)</span>}</label>
              )) : <p className="muted text-xs">No custom roles yet.</p>}</div>
            </Field>
            <Field label="Branch access">
              {global ? (
                <div className="space-y-1 text-sm">
                  <label className="flex items-center gap-2"><input type="radio" name="ba" checked={!p.branch_ids} onChange={() => setP({ ...p, branch_ids: null })} />All branches (profile default)</label>
                  <label className="flex items-center gap-2"><input type="radio" name="ba" checked={!!p.branch_ids} onChange={() => setP({ ...p, branch_ids: row.branch_id ? [row.branch_id] : [] })} />Only selected branches</label>
                  {p.branch_ids && <div className="ml-6 space-y-1">{branches.map((b) => <label key={b.id} className="flex items-center gap-2 text-xs"><input type="checkbox" aria-label={`Branch access ${b.name}`} checked={p.branch_ids!.includes(b.id)} onChange={() => setP({ ...p, branch_ids: toggleIn(p.branch_ids!, b.id) })} />{b.name}</label>)}</div>}
                </div>
              ) : <p className="muted text-xs">Managers and employees are always limited to their own branch ({row.branch_name}).</p>}
            </Field>
            <Field label="Front Desk">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" aria-label="Front Desk operator" className="size-4 accent-emerald-600" checked={p.front_desk} onChange={() => setP({ ...p, front_desk: !p.front_desk, front_desk_branches: p.front_desk_branches.length ? p.front_desk_branches : [row.branch_id] })} />Front Desk operator</label>
              {p.front_desk && <div className="mt-1 ml-6 flex gap-3 text-xs">{(['reception', 'security'] as const).map((m) => <label key={m} className="flex items-center gap-1.5"><input type="radio" name="fdmode" aria-label={`Front Desk mode ${m}`} checked={(p.front_desk_mode ?? 'reception') === m} onChange={() => setP({ ...p, front_desk_mode: m })} />{m === 'reception' ? 'Reception' : 'Security'}</label>)}</div>}
              {p.front_desk && <div className="mt-1 ml-6 space-y-1">{branches.map((b) => <label key={b.id} className="flex items-center gap-2 text-xs"><input type="checkbox" aria-label={`Front Desk branch ${b.name}`} checked={p.front_desk_branches.includes(b.id)} onChange={() => setP({ ...p, front_desk_branches: toggleIn(p.front_desk_branches, b.id) })} />{b.name}</label>)}</div>}
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="secondary" icon={Eye} loading={busy === 'preview'} onClick={doPreview}>Preview effective permissions</Button>
            <Button icon={ShieldCheck} loading={busy === 'save'} disabled={stale} onClick={save}>Save access</Button>
            {stale && <span className="muted text-xs">Preview the current selection before saving.</span>}
          </div>
          {preview && !stale && <PreviewPanel pv={preview} />}
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <div>
            <h3 className="mb-2 font-bold">Sessions</h3>
            {act.loading && !act.data ? <Spinner /> : act.data && (
              <>
                <p className="mb-2 text-sm">Last login: <b>{act.data.user.last_login ? fmtDateTime(act.data.user.last_login) : 'Never'}</b></p>
                {act.data.sessions.length ? <Table head={['Started / refreshed', 'Expires', 'Device']}>{act.data.sessions.map((s: any) => <tr key={s.id}><td className="td text-xs">{fmtDateTime(s.created_at)}</td><td className="td text-xs">{fmtDateTime(s.expires_at)}</td><td className="td max-w-48 truncate text-xs" title={s.user_agent ?? ''}>{s.user_agent ?? '—'}</td></tr>)}</Table> : <p className="muted text-sm">No active sessions.</p>}
              </>
            )}
          </div>
          <div>
            <h3 className="mb-2 font-bold">Activity history</h3>
            {act.data && (act.data.events.length ? (
              <div className="max-h-72 overflow-auto"><Table head={['When', 'Event', 'By']}>{act.data.events.map((e: any) => <tr key={e.id}><td className="td text-xs whitespace-nowrap">{fmtDateTime(e.at)}</td><td className="td text-xs">{e.action.replaceAll('_', ' ').toLowerCase()}</td><td className="td text-xs">{e.actor_name ?? '—'}</td></tr>)}</Table></div>
            ) : <p className="muted text-sm">No recorded activity.</p>)}
          </div>
        </section>
      </div>
    </Modal>
  );
}

function PreviewPanel({ pv }: { pv: any }) {
  const eff: Record<string, string[]> = pv.effective;
  return (
    <div className="mt-4 space-y-3" data-testid="access-preview">
      {pv.warnings.map((w: string) => <p key={w} className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">{w}</p>)}
      <div>
        <h4 className="text-sm font-bold">Changes</h4>
        {pv.changes.length ? <ul className="text-xs">{pv.changes.map((c: any) => <li key={c.module}><b>{c.label}</b>{c.added.length ? <span className="text-emerald-700"> + {c.added.join(', ')}</span> : null}{c.removed.length ? <span className="text-rose-700"> − {c.removed.join(', ')}</span> : null}</li>)}</ul> : <p className="muted text-xs">No permission changes.</p>}
      </div>
      <details>
        <summary className="cursor-pointer text-sm font-bold">Effective permissions after saving</summary>
        <ul className="mt-1 grid gap-x-4 text-xs sm:grid-cols-2">{MODULES.filter((m) => eff[m.key]?.length).map((m) => <li key={m.key}>{m.label}: {eff[m.key].join(', ')}</li>)}</ul>
      </details>
    </div>
  );
}

const summary = (p: Record<string, string[]>): string => {
  const parts = CUSTOM_ROLE_MODULES.filter((m) => p[m.key]?.length).map((m) => `${m.label}: ${p[m.key].join(', ')}`);
  return parts.length ? parts.join(' · ') : 'No permissions';
};
function Roles() {
  const { toast, fail } = useToast();
  const list = useApi<CustomRole[]>('/roles/custom');
  useRolesSync(list.reload);
  const [editor, setEditor] = useState<{ mode: 'create' | 'edit' | 'duplicate'; initial?: CustomRole } | null>(null);
  const roles = list.data ?? [];
  const setActive = async (r: CustomRole, active: boolean) => {
    try { await api.post(`/roles/custom/${encodeURIComponent(r.key)}/${active ? 'activate' : 'deactivate'}`); toast(active ? `“${r.name}” reactivated` : `“${r.name}” deactivated`); list.reload(); announceRolesChanged(); } catch (e) { fail(e); }
  };
  return (
    <Card>
      <CardHeader icon={ShieldCheck} title="Custom roles" subtitle="Roles narrow a user's access profile and never add to it. A role still assigned to anyone cannot be deactivated." actions={<Button icon={Plus} onClick={() => setEditor({ mode: 'create' })}>Create New Role</Button>} />
      {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : roles.length ? (
        <Table head={['Role', 'Allowed permissions', 'Holders', 'Status', '']}>
          {roles.map((r) => (
            <tr key={r.key}>
              <td className="td"><p className="font-semibold">{r.name}</p><p className="muted text-xs">{r.description}</p></td>
              <td className="td text-xs">{summary(r.permissions)}{!Object.keys(r.permissions).length && <p className="font-semibold text-amber-700">Empty role: holders keep only the dashboard.</p>}</td>
              <td className="td text-sm">{r.holders}</td>
              <td className="td"><Badge tone={r.active ? 'good' : 'neutral'} label={r.active ? 'active' : 'deactivated'} /></td>
              <td className="td whitespace-nowrap text-right">
                <Button size="sm" variant="ghost" onClick={() => setEditor({ mode: 'edit', initial: r })}>Edit</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditor({ mode: 'duplicate', initial: r })}>Duplicate</Button>
                {r.active
                  ? <Button size="sm" variant="ghost" disabled={r.holders > 0} title={r.holders ? 'Remove it from its holders first' : undefined} onClick={() => setActive(r, false)}>Deactivate</Button>
                  : <Button size="sm" variant="ghost" onClick={() => setActive(r, true)}>Activate</Button>}
              </td>
            </tr>
          ))}
        </Table>
      ) : <Empty title="No custom roles yet" />}
      {editor && <RoleEditor existing={roles} mode={editor.mode} initial={editor.initial} onClose={() => setEditor(null)} onCreated={() => { setEditor(null); list.reload(); announceRolesChanged(); }} />}
    </Card>
  );
}

function Sessions() {
  const { toast, fail } = useToast();
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!confirm(`Sign out every ordinary staff session not used for ${days} days?`)) return;
    setBusy(true);
    try { const r = await api.post<{ revoked: number }>('/admin/sessions/revoke-stale', { days }); toast(`Signed out ${r.revoked} stale session${r.revoked === 1 ? '' : 's'}.`); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader icon={RefreshCw} title="Revoke stale sessions" subtitle="Signs out ordinary staff sessions that have not been used (refreshed) for the chosen number of days. Privileged accounts and your own sessions are not touched." />
      <div className="flex flex-wrap items-end gap-3 px-4 pb-4">
        <Field label="Not used for (days)"><input type="number" min={1} max={365} className="input w-32" aria-label="Days" value={days} onChange={(e) => setDays(Number(e.target.value))} /></Field>
        <Button icon={LogOut} loading={busy} onClick={go}>Revoke stale sessions</Button>
      </div>
    </Card>
  );
}
