// Employee privacy enforcement (server side; the client only renders what these filters allow).
// Every query that lists or aggregates employees goes through empScopeSql / inEmpScope (util.ts), which call into here.
import { all, get, run, now } from './db.ts';
import { clockNow } from './clock.ts';
import type { Row } from './db.ts';
import { capsOf } from '../shared/roles.ts';
import type { GrantScope } from '../shared/roles.ts';

/** The subset of SessionUser this module needs (kept structural to avoid an import cycle with util.ts) */
export interface PrivUser { id: string; employee_id: string | null; role: string; roles?: string[]; name?: string }

export const rolesOf = (userId: string): string[] =>
  all('SELECT role FROM user_roles WHERE user_id = ? AND revoked_at IS NULL ORDER BY role', userId).map((r) => String(r.role));

export const isOwner = (u: PrivUser): boolean => capsOf(u.roles ?? rolesOf(u.id)).has('owner');
export const hasConfSalary = (u: PrivUser): boolean => { const c = capsOf(u.roles ?? rolesOf(u.id)); return c.has('owner') || c.has('conf_salary'); };

interface Ctx { owner: boolean; hidden: Set<string>; salaryHidden: Set<string>; grants: Map<string, Set<string>> }
const memo = new WeakMap<object, Ctx>();

/** Active individual grants held by a user: employee_id → scopes */
function grantsOf(userId: string): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  for (const g of all('SELECT employee_id, scope FROM employee_access_grants WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)', userId, clockNow().toISOString())) {
    if (!m.has(g.employee_id)) m.set(g.employee_id, new Set());
    m.get(g.employee_id)!.add(String(g.scope));
  }
  return m;
}

/**
 * Per-request privacy context. Most installations have no or few non-regular employees, so this is two small indexed reads.
 * hidden: employees whose existence must not be disclosed to this user. salaryHidden: employees whose pay amounts must be withheld.
 */
export function privacyCtx(u: PrivUser): Ctx {
  const c = memo.get(u);
  if (c) return c;
  const owner = isOwner(u), conf = hasConfSalary(u);
  const grants = owner ? new Map() : grantsOf(u.id);
  const hidden = new Set<string>(), salaryHidden = new Set<string>();
  if (!owner) {
    for (const e of all('SELECT id, privacy_level FROM employees WHERE privacy_level > 1')) {
      if (e.id === u.employee_id) continue;
      const lvl = Number(e.privacy_level), g = grants.get(e.id);
      const seen = lvl <= 2 || (lvl === 3 && !!g?.has('profile'));
      if (!seen) { hidden.add(e.id); salaryHidden.add(e.id); continue; }
      const pay = lvl === 2 ? conf || !!g?.has('salary') : !!g?.has('salary');
      if (!pay) salaryHidden.add(e.id);
    }
  }
  const ctx = { owner, hidden, salaryHidden, grants };
  memo.set(u, ctx);
  return ctx;
}

export const canSeeEmployee = (u: PrivUser, empId: string | null | undefined): boolean => !!empId && !privacyCtx(u).hidden.has(empId);
export const canSeeSalary = (u: PrivUser, empId: string | null | undefined): boolean => !!empId && !privacyCtx(u).salaryHidden.has(empId);
export const hasGrant = (u: PrivUser, empId: string, scope: GrantScope): boolean => privacyCtx(u).owner || !!privacyCtx(u).grants.get(empId)?.has(scope);

/** SQL fragment excluding employees hidden from this user (alias = employees table alias) */
export function privacySql(u: PrivUser, alias: string): { sql: string; params: string[] } {
  const h = privacyCtx(u).hidden;
  if (!h.size) return { sql: '1=1', params: [] };
  return { sql: `${alias}.id NOT IN (SELECT value FROM json_each(?))`, params: [JSON.stringify([...h])] };
}
/** SQL fragment keeping only employees whose salary this user may see (for aggregates) */
export function salaryVisibleSql(u: PrivUser, alias: string): { sql: string; params: string[] } {
  const h = privacyCtx(u).salaryHidden;
  if (!h.size) return { sql: '1=1', params: [] };
  return { sql: `${alias}.id NOT IN (SELECT value FROM json_each(?))`, params: [JSON.stringify([...h])] };
}

/** Can the user with this id see the employee? Used when choosing notification recipients. */
export function userCanSeeEmployee(userId: string, empId: string | null | undefined): boolean {
  if (!empId) return true;
  const e = get('SELECT privacy_level FROM employees WHERE id = ?', empId);
  if (!e || Number(e.privacy_level) <= 2) return true;
  const usr = get('SELECT id, employee_id, role FROM users WHERE id = ?', userId);
  return !!usr && canSeeEmployee({ id: usr.id, employee_id: usr.employee_id, role: usr.role }, empId);
}

/** Masks pay amounts on a payslip-like row the user may not see; returns null when the row must be dropped entirely */
export function guardSlip<T extends Row>(u: PrivUser, p: T): T | null {
  if (!canSeeEmployee(u, p.employee_id)) return null;
  if (canSeeSalary(u, p.employee_id)) return p;
  return { ...p, gross: null, deductions: null, net: null, data: null, confidential: true };
}

/** Records who opened a privacy-classified employee's record (Level 2+), for the owner's access history */
export function logSensitiveAccess(u: PrivUser, empId: string, action: string, outcome: 'allowed' | 'denied', ip?: string): void {
  if (empId === u.employee_id) return;
  const e = get('SELECT privacy_level FROM employees WHERE id = ?', empId);
  if (!e || Number(e.privacy_level) < 2) return;
  run('INSERT INTO sensitive_access_log (at, user_id, user_name, employee_id, action, outcome, ip) VALUES (?,?,?,?,?,?,?)', now(), u.id, u.name ?? null, empId, action, outcome, ip ?? null);
}
