import { Fragment, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Lock, Plus, RotateCcw, Save, ShieldCheck, UserCog } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { ACTIONS, MODULES, ROLES, ROLE_LABEL, defaultMatrix } from '../../shared/collections.ts';
import type { Action, PermissionMatrix, Role } from '../../shared/collections.ts';
import { Button, Card, CardHeader, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';
import { CUSTOM_ROLE_MODULES, ROLE_DESCRIPTION_MAX, ROLE_NAME_MAX, normRoleName, roleNameProblem } from '../../shared/customRoles.ts';
import type { CustomRole } from '../../shared/customRoles.ts';
import { announceRolesChanged, useRolesSync } from '../lib/roleSync.ts';
import { fmtDate } from '../lib/format.ts';

const LOCKED = (role: Role, module: string) => role === 'super_admin' && ['permissions', 'settings', 'dashboard'].includes(module);

export default function Permissions() {
  const { can } = useAuth();
  const { reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const { data, loading, error, reload } = useApi<{ matrix: PermissionMatrix }>('/permissions');
  const [m, setM] = useState<PermissionMatrix | null>(null);
  const [role, setRole] = useState<Role>('hr');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setM(structuredClone(data.matrix)); }, [data]);
  const edit = can('permissions', 'edit');
  const dirty = !!m && !!data && JSON.stringify(m) !== JSON.stringify(data.matrix);
  const toggle = (module: string, a: Action) => setM((p) => {
    if (!p) return p;
    const cur = new Set(p[role][module]);
    if (cur.has(a)) { cur.delete(a); if (a === 'view') cur.clear(); } else { cur.add(a); cur.add('view'); }
    return { ...p, [role]: { ...p[role], [module]: ACTIONS.filter((x) => cur.has(x)) } };
  });
  const save = async () => { setBusy(true); try { await api.put('/permissions', { matrix: m }); toast('Role permissions saved. They apply immediately on the server.'); await reload(); await reloadMeta(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const sections = [...new Set(MODULES.map((x) => x.section))];
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title="Role Permissions" icon={ShieldCheck} subtitle="RBAC matrix persisted in SQLite and enforced on every API call. Anti-self-approval and branch scoping always apply on top of this matrix."
        actions={edit && <><Button variant="secondary" icon={Plus} onClick={() => setCreating(true)}>Create New Role</Button><Button variant="secondary" icon={RotateCcw} onClick={() => setM((p) => p && { ...p, [role]: defaultMatrix()[role] })}>Reset {ROLE_LABEL[role]} to defaults</Button><Button icon={Save} loading={busy} disabled={!dirty} onClick={save}>Save changes</Button></>} />
      <Tabs value={role} onChange={setRole} tabs={ROLES.map((r) => ({ key: r, label: ROLE_LABEL[r] }))} />
      <Card className="overflow-hidden">
        <CardHeader title={`${ROLE_LABEL[role]} — module access`} subtitle={dirty ? 'You have unsaved changes' : 'Tick an action to grant it. Removing “View” removes all access to the module.'} />
        {loading && !m ? <Spinner /> : error ? <ErrorBox message={error} /> : m && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse">
              <thead><tr className="border-b border-slate-100 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40"><th className="th">Module</th>{ACTIONS.map((a) => <th key={a} className="th !text-center">{a}</th>)}</tr></thead>
              <tbody>
                {sections.map((s) => (
                  <Fragment key={s}>
                    <tr><td colSpan={7} className="bg-slate-50 px-4 py-1.5 text-[10px] font-extrabold tracking-[0.14em] text-slate-400 uppercase dark:bg-slate-950/60">{s}</td></tr>
                    {MODULES.filter((x) => x.section === s).map((mod) => (
                      <tr key={mod.key} className="border-b border-slate-100 dark:border-slate-800">
                        <td className="td font-semibold">{mod.label}{LOCKED(role, mod.key) && <Lock className="ml-1.5 inline size-3.5 text-slate-400" aria-label="Locked to prevent lock-out" />}</td>
                        {ACTIONS.map((a) => (
                          <td key={a} className="td text-center"><input type="checkbox" aria-label={`${mod.label}: ${a}`} className="size-4 accent-emerald-600" disabled={!edit || LOCKED(role, mod.key)} checked={m[role][mod.key]?.includes(a) ?? false} onChange={() => toggle(mod.key, a)} /></td>
                        ))}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <CustomRoles edit={edit} creating={creating} setCreating={setCreating} />
    </>
  );
}

const summary = (p: Record<string, string[]>): string => {
  const parts = CUSTOM_ROLE_MODULES.filter((m) => p[m.key]?.length).map((m) => `${m.label}: ${p[m.key].join(', ')}`);
  return parts.length ? parts.join(' · ') : 'No permissions';
};

/** Custom roles: list (kept in sync across sessions) and the Create New Role form. The server enforces every rule. */
function CustomRoles({ edit, creating, setCreating }: { edit: boolean; creating: boolean; setCreating: (v: boolean) => void }) {
  const list = useApi<CustomRole[]>('/roles/custom');
  useRolesSync(list.reload);
  const roles = list.data ?? [];
  return (
    <>
      <Card className="mt-4">
        <CardHeader icon={UserCog} title="Custom roles" subtitle="Roles created here can only narrow access: a user holding one keeps just the actions that both their access profile and the role allow. Assign them in Owner Console → Business Roles." />
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : roles.length ? (
          <Table head={['Role', 'Description', 'Allowed permissions', 'Created']}>
            {roles.map((r) => (
              <tr key={r.key}>
                <td className="td font-semibold">{r.name}</td>
                <td className="td text-sm">{r.description || '—'}</td>
                <td className="td text-xs">{summary(r.permissions)}</td>
                <td className="td text-xs whitespace-nowrap">{fmtDate(r.created_at.slice(0, 10))}{r.created_by_name ? <p className="muted">{r.created_by_name}</p> : null}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty title="No custom roles yet" hint={edit ? 'Use “Create New Role” to add one.' : undefined} />}
      </Card>
      {edit && creating && <CreateRole existing={roles} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); list.reload(); announceRolesChanged(); }} />}
    </>
  );
}

function CreateRole({ existing, onClose, onCreated }: { existing: CustomRole[]; onClose: () => void; onCreated: () => void }) {
  const { permissions: mine } = useAuth();
  const { toast, fail } = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [perms, setPerms] = useState<Record<string, Action[]>>({});   // allowed permissions default to none
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const problem = roleNameProblem(name) ?? (existing.some((r) => normRoleName(r.name) === normRoleName(name)) ? 'A role with this name already exists.' : null);
  const held = (mod: string, a: Action) => mine[mod]?.includes(a) ?? false;
  const toggle = (mod: string, a: Action) => setPerms((p) => {
    const cur = new Set(p[mod] ?? []);
    if (cur.has(a)) { cur.delete(a); if (a === 'view') cur.clear(); } else { cur.add(a); cur.add('view'); }
    return { ...p, [mod]: ACTIONS.filter((x) => cur.has(x)) };
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setTouched(true);
    if (problem) return;
    setBusy(true);
    try {
      const r = await api.post<CustomRole>('/roles/custom', { name, description, permissions: Object.fromEntries(Object.entries(perms).filter(([, v]) => v.length)) });
      toast(`Role “${r.name}” created. It is not assigned to anyone yet.`);
      onCreated();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const sections = [...new Set(CUSTOM_ROLE_MODULES.map((x) => x.section))];
  return (
    <Modal open onClose={onClose} size="lg" title="Create New Role" subtitle="New roles start with no permissions. You can only allow actions you hold yourself, and a role never gives anyone more than their access profile allows."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="create-role" icon={Plus} loading={busy}>Create role</Button></>}>
      <form id="create-role" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Role name" required hint={touched && problem ? undefined : `3 to ${ROLE_NAME_MAX} characters. Must be unique; built-in role names are reserved.`}>
          <input className="input" aria-label="Role name" value={name} maxLength={ROLE_NAME_MAX + 10} onChange={(e) => setName(e.target.value)} onBlur={() => setTouched(true)} aria-invalid={touched && !!problem} autoFocus />
          {touched && problem && <p role="alert" className="mt-1 text-xs font-semibold text-rose-600">{problem}</p>}
        </Field>
        <Field label="Description" hint={`Optional, up to ${ROLE_DESCRIPTION_MAX} characters.`}>
          <textarea className="input" aria-label="Description" rows={2} maxLength={ROLE_DESCRIPTION_MAX} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="max-h-[45vh] overflow-auto rounded-xl border border-slate-100 dark:border-slate-800">
          <table className="w-full min-w-[640px] border-collapse">
            <thead><tr className="sticky top-0 border-b border-slate-100 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"><th className="th">Allowed permissions</th>{ACTIONS.map((a) => <th key={a} className="th !text-center">{a}</th>)}</tr></thead>
            <tbody>
              {sections.map((s) => (
                <Fragment key={s}>
                  <tr><td colSpan={7} className="bg-slate-50 px-4 py-1.5 text-[10px] font-extrabold tracking-[0.14em] text-slate-400 uppercase dark:bg-slate-950/60">{s}</td></tr>
                  {CUSTOM_ROLE_MODULES.filter((x) => x.section === s).map((mod) => (
                    <tr key={mod.key} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="td text-sm font-semibold">{mod.label}</td>
                      {ACTIONS.map((a) => (
                        <td key={a} className="td text-center"><input type="checkbox" aria-label={`Allow ${mod.label}: ${a}`} className="size-4 accent-emerald-600"
                          disabled={!held(mod.key, a)} title={held(mod.key, a) ? undefined : 'You do not hold this permission'}
                          checked={perms[mod.key]?.includes(a) ?? false} onChange={() => toggle(mod.key, a)} /></td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </form>
    </Modal>
  );
}
