import { clockNow } from './clock.ts';
import { canSeeEmployee, canSeeSalary, privacySql, userCanSeeEmployee, isOwner as isOwnerUser, rolesOf } from './privacy.ts';
import { CUSTOM_ROLE_PREFIX, FIXED_MODULES } from '../shared/customRoles.ts';
import { isCalendarDate } from '../shared/dates.ts';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { Role, Action, PermissionMatrix } from '../shared/collections.ts';
import { defaultMatrix, MODULES, ROLES, ACTIONS } from '../shared/collections.ts';
import { all, get, run, now, tx } from './db.ts';
import type { Row } from './db.ts';

export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}
export const bad = (msg: string): never => { throw new HttpError(400, msg); };
export const forbid = (msg = 'You do not have permission to perform this action.'): never => { throw new HttpError(403, msg); };
export const notFound = (msg = 'Record not found'): never => { throw new HttpError(404, msg); };
export const SELF_APPROVAL = 'Self-approval is not permitted. Another authorised approver must action this request.';

export interface SessionUser {
  id: string; email: string; role: Role; employee_id: string | null; name: string; code: string | null;
  branch_id: string | null; designation: string | null; must_change: boolean;
  /** business roles held (user_roles); privacy capabilities derive from these, never from the base role alone */
  roles?: string[];
}
export type Req = Request & { user: SessionUser };
export type Handler = (req: Req, res: Response) => unknown;

// ───────── IST helpers (the company operates in Asia/Kolkata) ─────────
const IST_MS = 5.5 * 3600e3;
export function ist(dt: Date = clockNow()) {
  const s = new Date(dt.getTime() + IST_MS).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16), month: s.slice(0, 7), year: Number(s.slice(0, 4)) };
}
/** IST wall-clock date + HH:MM → UTC ISO string */
export const istToIso = (date: string, time: string): string => new Date(new Date(`${date}T${time}:00.000Z`).getTime() - IST_MS).toISOString();
export const isDate = isCalendarDate;
export const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const addDays = (date: string, n: number): string => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
export const dow = (date: string): number => new Date(date + 'T00:00:00Z').getUTCDay();
export const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export const monthDays = (month: string): string[] => {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
};
export const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

// ───────── RBAC (persisted in SQLite) ─────────
let matrixCache: PermissionMatrix | null = null;
export function loadMatrix(): PermissionMatrix {
  if (matrixCache) return matrixCache;
  const m = defaultMatrix();
  for (const r of all('SELECT role, module, actions FROM role_permissions')) {
    if (m[r.role as Role] && r.module in m[r.role as Role]) m[r.role as Role][r.module] = JSON.parse(r.actions);
  }
  // Super Administrator can never be locked out of RBAC / settings administration
  m.super_admin.permissions = ['view', 'edit'];
  m.super_admin.settings = ['view', 'edit'];
  m.super_admin.dashboard = ['view'];
  // Birthday Templates are restricted to Super Administrator, HR Manager and Manager — not configurable
  for (const r of ROLES) m[r].birthday_templates = ['super_admin', 'hr', 'manager'].includes(r) ? ['view', 'create', 'edit', 'delete'] : [];
  matrixCache = m;
  return m;
}
export function saveMatrix(input: any): void {
  tx(() => {
    for (const role of ROLES) for (const mod of MODULES) {
      const acts = input?.[role]?.[mod.key];
      if (!Array.isArray(acts)) continue;
      const clean = ACTIONS.filter((a) => acts.includes(a));
      run('INSERT INTO role_permissions (role, module, actions) VALUES (?,?,?) ON CONFLICT(role, module) DO UPDATE SET actions = excluded.actions', role, mod.key, JSON.stringify(clean));
    }
  });
  matrixCache = null;
}
export const invalidateMatrix = () => { matrixCache = null; };
/** Per-user access settings kept by User & Access Management (table user_access). No row = legacy behaviour.
 *  branch_ids: narrows a company-wide profile (HR / Finance) to these branches; never widens any profile.
 *  front_desk: explicit admin opt-in adding Front Desk Kiosk view/create, limited to front_desk_branches. */
export type FrontDeskMode = 'reception' | 'security';
export interface UserAccess { branch_ids: string[] | null; front_desk: boolean; front_desk_branches: string[]; front_desk_mode: FrontDeskMode }
const accessMemo = new WeakMap<object, UserAccess>();
export function accessOf(u: { id?: string }): UserAccess {
  const hit = accessMemo.get(u);
  if (hit) return hit;
  const r = u.id ? get('SELECT * FROM user_access WHERE user_id = ?', u.id) : undefined;
  const out: UserAccess = { branch_ids: r?.branch_ids ? JSON.parse(r.branch_ids) : null, front_desk: !!r?.front_desk, front_desk_branches: r?.front_desk_branches ? JSON.parse(r.front_desk_branches) : [],
    front_desk_mode: r?.front_desk_mode === 'security' ? 'security' : 'reception' };
  accessMemo.set(u, out);
  return out;
}
export const FRONT_DESK_ACTIONS: Action[] = ['view', 'create'];
/** What the Front Desk opt-in adds, by mode. Reception: kiosk plus front desk operations (register, receive, dispatch, check in / out).
 *  Security: pass verification and entry / exit recording only (view + edit), no kiosk and no registration. Never payroll, salary or documents. */
export const FRONT_DESK_GRANTS: Record<FrontDeskMode, Record<string, Action[]>> = {
  reception: { kiosk: ['view', 'create'], front_desk: ['view', 'create', 'edit'] },
  security: { front_desk: ['view', 'edit'] },
};

/** Effective permissions from parts: the profile's matrix row, narrowed by custom roles (profile AND role; never adds),
 *  then the explicit Front Desk opt-in (kiosk view/create only). Used for live checks and for previews before saving. */
export function effectivePermissions(role: string, customKeys: string[], frontDesk: boolean | FrontDeskMode): Record<string, Action[]> {
  const base = loadMatrix()[role as Role] ?? {};
  let out: Record<string, Action[]> = base;
  if (customKeys.length) {
    const rows = all('SELECT permissions FROM custom_roles WHERE key IN (SELECT value FROM json_each(?))', JSON.stringify(customKeys));
    if (rows.length) {
      const allowed = new Map<string, Set<string>>();
      for (const r of rows) for (const [mod, acts] of Object.entries(JSON.parse(r.permissions) as Record<string, string[]>)) {
        if (!allowed.has(mod)) allowed.set(mod, new Set());
        for (const a of acts) allowed.get(mod)!.add(a);
      }
      out = {};
      for (const [mod, acts] of Object.entries(base)) out[mod] = FIXED_MODULES.includes(mod) ? acts : acts.filter((a) => allowed.get(mod)?.has(a));
    }
  }
  if (frontDesk) {
    const grants = FRONT_DESK_GRANTS[frontDesk === 'security' ? 'security' : 'reception'];
    out = { ...out };
    for (const [mod, acts] of Object.entries(grants)) out[mod] = ACTIONS.filter((a) => (out[mod] ?? []).includes(a) || acts.includes(a));
  }
  return out;
}
/** Effective module permissions of a user. Users without custom roles or a Front Desk opt-in get exactly the profile row,
 *  as before. Read fresh from the database once per request object, so changes made through another server instance apply
 *  on the next request. */
const permsMemo = new WeakMap<object, Record<string, Action[]>>();
export function permissionsFor(u: { id: string; role: string; roles?: string[] }): Record<string, Action[]> {
  const hit = permsMemo.get(u);
  if (hit) return hit;
  const custom = (u.roles ?? rolesOf(u.id)).filter((r) => r.startsWith(CUSTOM_ROLE_PREFIX));
  const acc = accessOf(u);
  let out = effectivePermissions(u.role, custom, acc.front_desk ? acc.front_desk_mode : false);
  // a joiner registered through Onboarding signs in for self-service onboarding only, until HR approves the final review (activation)
  if (pendingActivation((u as { employee_id?: string | null }).employee_id)) out = PRE_ACTIVATION;
  permsMemo.set(u, out);
  return out;
}
/** Modules open to a registered joiner before activation: their own onboarding (joining form, documents, policies) and provisioning acknowledgement. */
export const PRE_ACTIVATION: Record<string, Action[]> = { onboarding: ['view', 'create'], provisioning: ['view'] };
export function pendingActivation(employeeId: string | null | undefined): boolean {
  if (!employeeId) return false;
  return !!get("SELECT 1 AS x FROM onboarding_registrations r JOIN lifecycle l ON l.employee_id = r.employee_id WHERE r.employee_id = ? AND r.status = 'created' AND l.onboarding_status != 'completed'", employeeId);
}
export const can = (u: SessionUser, module: string, action: Action): boolean => permissionsFor(u)[module]?.includes(action) ?? false;
export function need(u: SessionUser, module: string, action: Action): void {
  if (!can(u, module, action)) forbid(`Your role does not have “${action}” access to this module.`);
}
/** Roles with company-wide (multi-branch) data visibility */
export const profileIsGlobal = (role: string): boolean => role === 'super_admin' || role === 'hr' || role === 'finance';
/** company-wide visibility: a company-wide profile without a branch restriction (a restricted user is limited to its branches) */
export const isGlobal = (u: SessionUser): boolean => profileIsGlobal(u.role) && !accessOf(u).branch_ids;
/** Branches a branch-restricted company-wide user may see; null when no restriction applies */
export const restrictedBranches = (u: SessionUser): string[] | null => (profileIsGlobal(u.role) ? accessOf(u).branch_ids : null);
/** May the user see data of this branch? (company-wide, restricted list, or own branch) */
export const branchAllowed = (u: SessionUser, branchId: string | null | undefined): boolean => {
  if (isGlobal(u)) return true;
  const rb = restrictedBranches(u);
  return rb ? !!branchId && rb.includes(branchId) : !!branchId && branchId === u.branch_id;
};
/** Front Desk kiosk scope: the employee's branch is one of the user's Front Desk branches */
export const frontDeskCovers = (u: SessionUser, branchId: string | null | undefined): boolean => {
  const a = accessOf(u);
  return a.front_desk && !!branchId && a.front_desk_branches.includes(branchId);
};
/** Roles allowed to read sensitive identity / bank / salary fields of other employees */
export const seesSensitive = (u: SessionUser): boolean => u.role === 'super_admin' || u.role === 'hr' || u.role === 'finance';

export function empRow(id: string | null | undefined): Row | undefined {
  return id ? get('SELECT * FROM employees WHERE id = ?', id) : undefined;
}
/** May the user see / act on data that belongs to this employee? */
export function inEmpScope(u: SessionUser, emp: Row | undefined): boolean {
  if (!emp) return false;
  if (emp.id === u.employee_id) return true;
  if (!canSeeEmployee(u, emp.id)) return false;
  if (isGlobal(u)) return true;
  const rb = restrictedBranches(u);
  if (rb) return rb.includes(emp.branch_id);
  if (u.role === 'manager') return emp.branch_id === u.branch_id;
  return false;
}
export function scopedEmployee(u: SessionUser, id: string): Row {
  const e = empRow(id);
  if (!e) notFound('Employee not found');
  // a hidden (restricted / owner-private) employee is indistinguishable from a missing one
  if (!canSeeEmployee(u, e!.id) && e!.id !== u.employee_id) notFound('Employee not found');
  if (!inEmpScope(u, e)) forbid('This employee is outside your authorised branch.');
  return e!;
}
/** SQL fragment restricting an employees alias to the user's scope, honouring the header branch filter */
export function empScopeSql(u: SessionUser, alias: string, branchFilter?: unknown): { sql: string; params: string[] } {
  const base = branchScopeSql(u, alias, branchFilter);
  const p = privacySql(u, alias);
  return p.sql === '1=1' ? base : { sql: `(${base.sql}) AND ${p.sql}`, params: [...base.params, ...p.params] };
}
function branchScopeSql(u: SessionUser, alias: string, branchFilter?: unknown): { sql: string; params: string[] } {
  if (isGlobal(u)) {
    if (typeof branchFilter === 'string' && branchFilter && branchFilter !== 'all') return { sql: `${alias}.branch_id = ?`, params: [branchFilter] };
    return { sql: '1=1', params: [] };
  }
  const rb = restrictedBranches(u);
  if (rb) {
    if (typeof branchFilter === 'string' && branchFilter && branchFilter !== 'all') return rb.includes(branchFilter) ? { sql: `${alias}.branch_id = ?`, params: [branchFilter] } : { sql: '1=0', params: [] };
    return { sql: `${alias}.branch_id IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(rb)] };
  }
  if (u.role === 'manager' && u.branch_id) return { sql: `${alias}.branch_id = ?`, params: [u.branch_id] };
  return { sql: `${alias}.id = ?`, params: [u.employee_id ?? '-'] };
}

const mask = (v: unknown, keep = 4): string | null => {
  if (!v) return null;
  const s = String(v);
  return s.length <= keep ? '•'.repeat(s.length) : '•'.repeat(s.length - keep) + s.slice(-keep);
};
/** Server-side redaction of bank / PAN / Aadhaar / salary for unauthorised roles */
export function redactEmployee(u: SessionUser, e: Row): Row {
  const out: Row = { ...e };
  const self = e.id === u.employee_id;
  const full = seesSensitive(u) || self;
  if (!self && !canSeeSalary(u, e.id)) { out.monthly_gross = null; out.salary_restricted = true; }
  if (!self && !isOwnerUser(u)) delete out.app_access;
  if (out.manager_id && !canSeeEmployee(u, out.manager_id) && out.manager_id !== u.employee_id) { out.manager_id = null; out.manager_name = null; }
  if (!full) {
    out.bank_account = mask(e.bank_account);
    out.pan = mask(e.pan, 2);
    out.aadhaar = mask(e.aadhaar);
    out.uan = mask(e.uan);
    out.esi_no = mask(e.esi_no);
    out.monthly_gross = null;
    out.dob = e.dob ? '••••' + String(e.dob).slice(4) : null;
    out.address = null;
    out.personal_email = null;
    out.emergency_contact = null;
    out.redacted = true;
  }
  return out;
}

// ───────── Immutable audit trail (hash chained, UPDATE/DELETE blocked by triggers) ─────────
export function audit(actor: SessionUser | null, action: string, entity: string, entityId: string | null, details: unknown = {}, opts: { branch?: string | null; ip?: string } = {}): void {
  const prev = get('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1')?.hash ?? '';
  const at = now();
  const det = JSON.stringify(details ?? {});
  const hash = crypto.createHash('sha256').update([prev, at, actor?.id ?? '', action, entity, entityId ?? '', det].join('|')).digest('hex');
  run('INSERT INTO audit_logs (at, actor_id, actor_name, actor_role, action, entity, entity_id, branch_id, details, ip, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    at, actor?.id ?? null, actor?.name ?? 'System', actor?.role ?? 'system', action, entity, entityId, opts.branch ?? actor?.branch_id ?? null, det, opts.ip ?? null, prev, hash);
}
export function verifyAuditChain(): { ok: boolean; count: number; brokenAt?: number } {
  let prev = '';
  let count = 0;
  for (const r of all('SELECT * FROM audit_logs ORDER BY id')) {
    const h = crypto.createHash('sha256').update([prev, r.at, r.actor_id ?? '', r.action, r.entity, r.entity_id ?? '', r.details].join('|')).digest('hex');
    if (h !== r.hash || (r.prev_hash ?? '') !== prev) return { ok: false, count, brokenAt: r.id };
    prev = r.hash;
    count++;
  }
  return { ok: true, count };
}

// ───────── Notifications ─────────
export function notifyUser(userId: string, title: string, body: string, link: string): void {
  run('INSERT INTO notifications (user_id, title, body, link, created_at) VALUES (?,?,?,?,?)', userId, title, body, link, now());
}
export function notifyEmployee(employeeId: string | null, title: string, body: string, link: string): void {
  if (!employeeId) return;
  for (const u of all("SELECT id FROM users WHERE employee_id = ? AND status = 'active'", employeeId)) notifyUser(u.id, title, body, link);
}
/** Notify everyone who can approve in `module` for the given branch (excluding one user) */
export function notifyApprovers(module: string, branchId: string | null, exceptUserId: string, title: string, body: string, link: string, roles?: Role[], aboutEmployee?: string | null): void {
  const rows = all("SELECT u.id, u.role, e.branch_id FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.status = 'active'");
  for (const r of rows) {
    if (r.id === exceptUserId) continue;
    if (roles && !roles.includes(r.role)) continue;
    if (!permissionsFor({ id: r.id, role: r.role })[module]?.includes('approve')) continue;
    if (r.role === 'manager' && r.branch_id !== branchId) continue;
    if (r.role === 'employee') continue;
    // restricted / owner-private employees are never named to users who cannot see them
    if (aboutEmployee && !userCanSeeEmployee(r.id, aboutEmployee)) continue;
    notifyUser(r.id, title, body, link);
  }
}

export const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : v == null ? '' : String(v).slice(0, max));
export const clientIp = (req: Request): string => req.ip ?? '';

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n: number): string => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''));
const three = (n: number): string => (n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + two(n % 100) : '') : two(n));
/** Indian numbering system (lakh / crore) */
export function rupeesInWords(amount: number): string {
  let n = Math.round(Math.abs(amount));
  if (n === 0) return 'Rupees Zero Only';
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(three(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (n) parts.push(three(n));
  return 'Rupees ' + parts.join(' ') + ' Only';
}
