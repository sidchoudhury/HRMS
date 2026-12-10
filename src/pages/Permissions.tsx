import { Fragment, useEffect, useState } from 'react';
import { Lock, RotateCcw, Save, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { ACTIONS, MODULES, ROLES, ROLE_LABEL, defaultMatrix } from '../../shared/collections.ts';
import type { Action, PermissionMatrix, Role } from '../../shared/collections.ts';
import { Button, Card, CardHeader, ErrorBox, PageHeader, Spinner, Tabs } from '../components/ui.tsx';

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
  return (
    <>
      <PageHeader title="Role Permissions" icon={ShieldCheck} subtitle="RBAC matrix persisted in SQLite and enforced on every API call. Anti-self-approval and branch scoping always apply on top of this matrix."
        actions={edit && <><Button variant="secondary" icon={RotateCcw} onClick={() => setM((p) => p && { ...p, [role]: defaultMatrix()[role] })}>Reset {ROLE_LABEL[role]} to defaults</Button><Button icon={Save} loading={busy} disabled={!dirty} onClick={save}>Save changes</Button></>} />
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
    </>
  );
}
