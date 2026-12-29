// Create New Role: custom roles defined by authorised administrators (anyone whose permissions allow Role Permissions → edit).
// Rules (all enforced here, on the server):
//   • unique, validated names; built-in access profiles and business roles are reserved and cannot be created or overwritten
//   • optional description; allowed permissions are chosen from the RBAC matrix vocabulary and default to none
//   • no privilege escalation: a creator may only include actions they hold themselves, and a custom role can only narrow
//     what its holder's access profile allows (see permissionsFor in server/util.ts)
//   • creating a role assigns it to nobody and changes nobody's access
import { all, get, run, now, uid } from './db.ts';
import { HttpError, bad, forbid, notFound, need, audit, permissionsFor } from './util.ts';
import type { SessionUser } from './util.ts';
import { ACTIONS } from '../shared/collections.ts';
import type { Action } from '../shared/collections.ts';
import { CUSTOM_ROLE_MODULES, CUSTOM_ROLE_PREFIX, ROLE_DESCRIPTION_MAX, cleanRoleName, normRoleName, roleNameProblem } from '../shared/customRoles.ts';
import type { CustomRole } from '../shared/customRoles.ts';

const toRole = (r: Record<string, any>): CustomRole => ({
  key: r.key, name: r.name, description: r.description ?? '', permissions: JSON.parse(r.permissions || '{}'), created_at: r.created_at, created_by_name: r.created_by_name ?? null,
  active: r.active === undefined ? true : !!r.active, holders: Number(r.holders ?? 0), updated_at: r.updated_at ?? null,
});
const HOLDERS = "(SELECT count(*) FROM user_roles ur WHERE ur.role = c.key AND ur.revoked_at IS NULL) AS holders";

export function listCustomRoles(): CustomRole[] {
  return all(`SELECT c.*, coalesce(e.name, u.email) AS created_by_name, ${HOLDERS} FROM custom_roles c
    LEFT JOIN users u ON u.id = c.created_by LEFT JOIN employees e ON e.id = u.employee_id ORDER BY c.name COLLATE NOCASE`).map(toRole);
}
export function customRole(key: string): CustomRole | null {
  if (!key.startsWith(CUSTOM_ROLE_PREFIX)) return null;
  const r = get(`SELECT c.*, ${HOLDERS} FROM custom_roles c WHERE c.key = ?`, key);
  return r ? toRole(r) : null;
}

/** Validates name, description and permissions exactly as for creation (excluding the role being edited from the uniqueness check) */
function validated(u: SessionUser, body: any, exceptKey?: string): { name: string; norm: string; description: string; permissions: Record<string, Action[]> } {
  need(u, 'permissions', 'edit');
  const problem = roleNameProblem(body?.name);
  if (problem) bad(problem);
  const name = cleanRoleName(body.name);

  let description = '';
  if (body?.description != null) {
    if (typeof body.description !== 'string') bad('Description must be text.');
    description = body.description.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (description.length > ROLE_DESCRIPTION_MAX) bad(`Description must be ${ROLE_DESCRIPTION_MAX} characters or fewer.`);
  }

  const input = body?.permissions ?? {};
  if (typeof input !== 'object' || Array.isArray(input)) bad('Permissions must map each module to a list of actions.');
  const mine = permissionsFor(u);
  const permissions: Record<string, Action[]> = {};
  for (const [mod, acts] of Object.entries(input as Record<string, unknown>)) {
    const def = CUSTOM_ROLE_MODULES.find((m) => m.key === mod);
    if (!def) bad(`“${mod}” cannot be set on a custom role.`);
    if (!Array.isArray(acts) || acts.some((a) => !ACTIONS.includes(a as Action))) bad(`Invalid actions for ${def!.label}.`);
    const set = new Set(acts as Action[]);
    if (set.size) set.add('view');        // any action on a module implies seeing it, as in the permission matrix
    const clean = ACTIONS.filter((a) => set.has(a));
    const notHeld = clean.filter((a) => !mine[mod]?.includes(a));
    if (notHeld.length) forbid(`You cannot give a role permissions you do not hold yourself: ${def!.label} (${notHeld.join(', ')}).`);
    if (clean.length) permissions[mod] = clean;
  }
  const norm = normRoleName(name);
  const clash = get('SELECT key FROM custom_roles WHERE name_norm = ?', norm);
  if (clash && clash.key !== exceptKey) throw new HttpError(409, `A role named “${name}” already exists.`);
  return { name, norm, description, permissions };
}

export function createCustomRole(u: SessionUser, body: any, ip?: string): CustomRole {
  const { name, norm, description, permissions } = validated(u, body);
  const id = uid('crl'), key = CUSTOM_ROLE_PREFIX + id, t = now();
  try {
    run('INSERT INTO custom_roles (id, key, name, name_norm, description, permissions, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
      id, key, name, norm, description, JSON.stringify(permissions), u.id, t);
  } catch (e) {
    if (String((e as Error).message).includes('UNIQUE')) throw new HttpError(409, `A role named “${name}” already exists.`);
    throw e;
  }
  audit(u, body?.duplicate_of ? 'ROLE_DUPLICATED' : 'ROLE_CREATED', 'custom_role', key, { name, description, permissions, ...(body?.duplicate_of ? { duplicate_of: String(body.duplicate_of).slice(0, 80) } : {}) }, { ip });
  return customRole(key)!;
}

/** Edit name, description and allowed permissions. Changes apply to current holders on their next request. */
export function updateCustomRole(u: SessionUser, key: string, body: any, ip?: string): CustomRole {
  need(u, 'permissions', 'edit');
  const cur = customRole(key);
  if (!cur) notFound('Role not found');
  const { name, norm, description, permissions } = validated(u, body, key);
  try {
    run('UPDATE custom_roles SET name = ?, name_norm = ?, description = ?, permissions = ?, updated_at = ?, updated_by = ? WHERE key = ?', name, norm, description, JSON.stringify(permissions), now(), u.id, key);
  } catch (e) {
    if (String((e as Error).message).includes('UNIQUE')) throw new HttpError(409, `A role named “${name}” already exists.`);
    throw e;
  }
  audit(u, 'ROLE_UPDATED', 'custom_role', key, { from: { name: cur!.name, description: cur!.description, permissions: cur!.permissions }, to: { name, description, permissions }, holders: cur!.holders }, { ip });
  return customRole(key)!;
}

/** Deactivate (no new assignments) or reactivate. A role still held by anyone cannot be deactivated: removing it would
 *  silently widen those users' access, so the administrator must first reassign them deliberately. */
export function setCustomRoleActive(u: SessionUser, key: string, active: boolean, ip?: string): CustomRole {
  need(u, 'permissions', 'edit');
  const cur = customRole(key);
  if (!cur) notFound('Role not found');
  if (!active && cur!.holders > 0) throw new HttpError(409, `“${cur!.name}” is assigned to ${cur!.holders} user${cur!.holders === 1 ? '' : 's'}. Remove it from them first, then deactivate.`);
  if (cur!.active === active) return cur!;
  run('UPDATE custom_roles SET active = ?, updated_at = ?, updated_by = ? WHERE key = ?', active ? 1 : 0, now(), u.id, key);
  audit(u, active ? 'ROLE_REACTIVATED' : 'ROLE_DEACTIVATED', 'custom_role', key, { name: cur!.name }, { ip });
  return customRole(key)!;
}
