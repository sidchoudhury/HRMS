// Owner identity, Owner Private Employee Vault, privacy classification, individual grants and business roles.
// Owner authority comes from a business role (business_owner / authorized_director), never from the technical super_admin profile.
// Sensitive actions additionally need a fresh owner re-authentication ("step-up", 10 minutes), enforced here on the server.
import express from 'express';
import type { Response } from 'express';
import { all, get, run, now, uid, tx } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, audit, str, isDate } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { verifyPassword } from './auth.ts';
import { createEmployee } from './routes.ts';
import { clockNow } from './clock.ts';
import { isOwner, rolesOf, privacyCtx } from './privacy.ts';
import { BUSINESS_ROLE, BUSINESS_ROLES, GRANT_SCOPES, PRIVACY_LABEL, PRIVACY_LEVELS } from '../shared/roles.ts';
import { ROLE_LABEL } from '../shared/collections.ts';
import { listCustomRoles, customRole } from './customRoles.ts';
import type { Role } from '../shared/collections.ts';

const h = (fn: Handler) => (req: express.Request, res: Response) => fn(req as Req, res);
export const ownerRouter = express.Router();

const STEP_UP_MS = 10 * 60e3;
const STEP_UP_MAX_FAILS = 5;

function requireOwner(u: SessionUser): void {
  if (!isOwner(u)) forbid('Only the Business Owner or an Authorized Director can do this.');
}
export function stepUpUntil(u: SessionUser): string | null {
  const r = get('SELECT expires_at FROM owner_stepups WHERE user_id = ?', u.id);
  return r && r.expires_at > clockNow().toISOString() ? String(r.expires_at) : null;
}
/** 428 tells the client to ask for the owner password again, then retry */
function requireStepUp(u: SessionUser): void {
  requireOwner(u);
  if (!stepUpUntil(u)) throw new HttpError(428, 'Confirm your password to continue with this owner action.');
}

/** Owner bootstrap: HRMS_OWNER_EMAILS (comma separated) names the accounts that hold the Business Owner role.
 *  Set in the hosting environment by whoever controls it; never stored in code. Only adds the role, never removes one. */
export function bootstrapOwners(): void {
  const emails = String(process.env.HRMS_OWNER_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const email of emails) {
    const u = get("SELECT id FROM users WHERE lower(email) = ? AND status = 'active'", email);
    if (!u || get("SELECT id FROM user_roles WHERE user_id = ? AND role = 'business_owner' AND revoked_at IS NULL", u.id)) continue;
    run('INSERT INTO user_roles (id, user_id, role, granted_by, granted_at, note) VALUES (?,?,?,?,?,?)', uid('ur'), u.id, 'business_owner', 'system:HRMS_OWNER_EMAILS', now(), 'Bootstrapped from hosting configuration');
    audit(null, 'OWNER_ROLE_BOOTSTRAPPED', 'user', u.id, { role: 'business_owner', source: 'HRMS_OWNER_EMAILS' });
  }
}

// ───────── Status & step-up ─────────
ownerRouter.get('/owner/status', h((req, res) => {
  const u = req.user;
  res.json({ owner: isOwner(u), roles: rolesOf(u.id), step_up_until: isOwner(u) ? stepUpUntil(u) : null, privacy_levels: PRIVACY_LEVELS, business_roles: BUSINESS_ROLES });
}));
ownerRouter.post('/owner/step-up', h((req, res) => {
  const u = req.user;
  requireOwner(u);
  const since = new Date(clockNow().getTime() - 15 * 60e3).toISOString();
  const fails = Number(get("SELECT count(*) c FROM sensitive_access_log WHERE user_id = ? AND action = 'owner.step_up' AND outcome = 'denied' AND at > ?", u.id, since)!.c);
  if (fails >= STEP_UP_MAX_FAILS) throw new HttpError(429, 'Too many failed confirmations. Wait 15 minutes and try again.');
  const row = get('SELECT password_hash FROM users WHERE id = ?', u.id);
  const ok = !!row && verifyPassword(String(req.body?.password ?? ''), row.password_hash);
  run('INSERT INTO sensitive_access_log (at, user_id, user_name, employee_id, action, outcome, ip) VALUES (?,?,?,?,?,?,?)', now(), u.id, u.name, null, 'owner.step_up', ok ? 'allowed' : 'denied', req.ip ?? null);
  if (!ok) bad('Password is incorrect.');
  const until = new Date(clockNow().getTime() + STEP_UP_MS).toISOString();
  run('INSERT INTO owner_stepups (user_id, verified_at, expires_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET verified_at = excluded.verified_at, expires_at = excluded.expires_at', u.id, now(), until);
  res.json({ step_up_until: until });
}));
ownerRouter.post('/owner/step-down', h((req, res) => {
  run('DELETE FROM owner_stepups WHERE user_id = ?', req.user.id);
  res.json({ ok: true });
}));

// ───────── Vault: privacy-classified employees ─────────
ownerRouter.get('/owner/employees', h((req, res) => {
  requireStepUp(req.user);
  const lvl = Number(req.query.level);
  const rows = all(`SELECT e.id, e.code, e.name, e.designation, e.department, e.branch_id, b.name AS branch_name, e.status, e.privacy_level, e.app_access, e.monthly_gross, e.doj, e.photo_id,
      (SELECT count(*) FROM employee_access_grants g WHERE g.employee_id = e.id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)) AS active_grants
    FROM employees e JOIN branches b ON b.id = e.branch_id WHERE e.privacy_level ${[2, 3, 4].includes(lvl) ? '= ' + lvl : '> 1'} ORDER BY e.privacy_level DESC, e.name`, clockNow().toISOString());
  res.json(rows.map((r) => ({ ...r, app_access: r.app_access ? JSON.parse(r.app_access) : null, privacy_label: PRIVACY_LABEL[r.privacy_level] })));
}));

const APP_ATTENDANCE = ['mobile_app', 'kiosk', 'manual_by_owner', 'exempt'];
function cleanAppAccess(b: Row | undefined): Row {
  const a = b ?? {};
  const mode = APP_ATTENDANCE.includes(String(a.attendance_mode)) ? String(a.attendance_mode) : 'mobile_app';
  return { ess: a.ess !== false, mobile: a.mobile !== false, attendance_mode: mode, salary_mode: ['regular', 'confidential', 'regular_plus_private'].includes(String(a.salary_mode)) ? String(a.salary_mode) : 'confidential' };
}

/** Private employee creation: the employee is created at its privacy level in one transaction (never briefly Level 1) */
ownerRouter.post('/owner/employees', h((req, res) => {
  const u = req.user;
  requireStepUp(u);
  const level = Number(req.body?.privacy_level);
  if (![2, 3, 4].includes(level)) bad('Choose privacy Level 2, 3 or 4. Regular employees are added from the Employees directory.');
  if ((req.body?.role ?? 'employee') !== 'employee') bad('Private employees are created with the Employee access profile. Assign other roles afterwards.');
  const access = cleanAppAccess(req.body?.app_access);
  const out = createEmployee(u, { ...(req.body?.employee ?? {}), role: 'employee' }, req.ip, { level, app_access: access });
  if (!access.ess) run("UPDATE users SET status = 'disabled', token_version = token_version + 1 WHERE employee_id = ?", out.id);
  res.status(201).json({ id: out.id, code: out.code, temp_password: access.ess ? out.temp_password : null, privacy_level: level });
}));

// ───────── Classification change: preview → confirm ─────────
function impactOf(empId: string, to: number): Row {
  const e = get('SELECT id, code, name, branch_id, manager_id, privacy_level FROM employees WHERE id = ?', empId);
  if (!e) notFound('Employee not found');
  const from = Number(e!.privacy_level);
  const users = all("SELECT u.id, u.role, e.branch_id FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.status = 'active' AND (u.employee_id IS NULL OR u.employee_id != ?)", empId);
  const grants = all('SELECT user_id, scope FROM employee_access_grants WHERE employee_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)', empId, clockNow().toISOString());
  const owners = new Set(all("SELECT DISTINCT user_id FROM user_roles WHERE revoked_at IS NULL AND role IN ('business_owner','authorized_director')").map((r) => r.user_id));
  const conf = new Set(all("SELECT DISTINCT user_id FROM user_roles WHERE revoked_at IS NULL AND role = 'confidential_payroll_officer'").map((r) => r.user_id));
  const has = (uid2: string, scope: string) => grants.some((g) => g.user_id === uid2 && g.scope === scope);
  const sees = (usr: Row, lvl: number) => owners.has(usr.id) || lvl <= 2 || (lvl === 3 && has(usr.id, 'profile'));
  const pay = (usr: Row, lvl: number) => owners.has(usr.id) || (lvl === 1) || (lvl === 2 && (conf.has(usr.id) || has(usr.id, 'salary'))) || (lvl === 3 && has(usr.id, 'salary'));
  const byRole = (pred: (usr: Row) => boolean) => {
    const out: Record<string, number> = {};
    for (const usr of users.filter(pred)) out[ROLE_LABEL[usr.role as Role] ?? usr.role] = (out[ROLE_LABEL[usr.role as Role] ?? usr.role] ?? 0) + 1;
    return out;
  };
  const pending = Number(get("SELECT count(*) c FROM records WHERE employee_id = ? AND status IN ('pending','submitted','manager_approved','hr_review')", empId)!.c);
  const reports = Number(get('SELECT count(*) c FROM employees WHERE manager_id = ? AND status != ?', empId, 'exited')!.c);
  const warnings: string[] = [];
  if (to >= 3 && pending) warnings.push(`${pending} pending request(s) will be visible only to users who can still see this employee; approvals route to the owner.`);
  if (to >= 3 && reports) warnings.push(`${reports} employee(s) report to this person. Their records stay visible, but the manager's name is hidden from users who cannot see this employee.`);
  if (to === 4) warnings.push('The employee disappears from HR directories, drop-downs, dashboards, attendance lists, payroll registers, reports, exports, general notifications and the org chart. Statutory and accounting records are kept in full.');
  if (from >= 3 && to <= 2) warnings.push('The employee becomes visible to HR again within normal branch scope.');
  return {
    employee: { id: e!.id, code: e!.code, name: e!.name }, from_level: from, to_level: to, from_label: PRIVACY_LABEL[from], to_label: PRIVACY_LABEL[to],
    lose_profile: byRole((usr) => sees(usr, from) && !sees(usr, to)), gain_profile: byRole((usr) => !sees(usr, from) && sees(usr, to)),
    lose_salary: byRole((usr) => pay(usr, from) && !pay(usr, to)), gain_salary: byRole((usr) => !pay(usr, from) && pay(usr, to)),
    active_grants: grants.length, pending_requests: pending, direct_reports: reports, warnings,
    records_kept: 'All attendance, leave, payroll, statutory and accounting records are kept unchanged. No employee record is copied or duplicated.',
  };
}
ownerRouter.post('/owner/privacy/preview', h((req, res) => {
  requireOwner(req.user);
  const to = Number(req.body?.to_level);
  if (![1, 2, 3, 4].includes(to)) bad('Choose a privacy level from 1 to 4.');
  res.json(impactOf(str(req.body?.employee_id, 60), to));
}));
ownerRouter.post('/owner/privacy/change', h((req, res) => {
  const u = req.user;
  requireStepUp(u);
  const empId = str(req.body?.employee_id, 60), to = Number(req.body?.to_level), reason = str(req.body?.reason, 500);
  if (![1, 2, 3, 4].includes(to)) bad('Choose a privacy level from 1 to 4.');
  if (reason.length < 5) bad('Give a reason for the classification change (at least 5 characters).');
  if (req.body?.confirm !== true) bad('Review the impact preview and confirm the change.');
  const impact = impactOf(empId, to);
  if (impact.from_level === to) bad('The employee is already at this privacy level.');
  if (empId === u.employee_id) bad('You cannot change your own privacy classification.');
  tx(() => {
    run('UPDATE employees SET privacy_level = ?, updated_at = ? WHERE id = ?', to, now(), empId);
    run('INSERT INTO privacy_changes (id, employee_id, from_level, to_level, reason, impact, changed_by, changed_at) VALUES (?,?,?,?,?,?,?,?)',
      uid('pc'), empId, impact.from_level, to, reason, JSON.stringify({ lose_profile: impact.lose_profile, gain_profile: impact.gain_profile, lose_salary: impact.lose_salary, gain_salary: impact.gain_salary }), u.id, now());
    audit(u, 'OWNER_PRIVACY_CHANGED', 'employee', empId, { from: impact.from_level, to, reason }, { ip: req.ip });
  });
  res.json({ ok: true, ...impact });
}));
ownerRouter.get('/owner/privacy/history', h((req, res) => {
  requireStepUp(req.user);
  const empId = typeof req.query.employee_id === 'string' ? req.query.employee_id : null;
  res.json(all(`SELECT c.*, e.code, e.name, (SELECT coalesce(x.name, uu.email) FROM users uu LEFT JOIN employees x ON x.id = uu.employee_id WHERE uu.id = c.changed_by) AS changed_by_name
    FROM privacy_changes c JOIN employees e ON e.id = c.employee_id ${empId ? 'WHERE c.employee_id = ?' : ''} ORDER BY c.changed_at DESC LIMIT 300`, ...(empId ? [empId] : [])));
}));

// ───────── Individual grants (Level 2/3 only; Level 4 is owner-only) ─────────
const USER_NAME = `(SELECT coalesce(x.name, uu.email) FROM users uu LEFT JOIN employees x ON x.id = uu.employee_id WHERE uu.id = g.user_id)`;
ownerRouter.get('/owner/grants', h((req, res) => {
  requireStepUp(req.user);
  const empId = typeof req.query.employee_id === 'string' ? req.query.employee_id : null;
  res.json(all(`SELECT g.*, e.code, e.name AS employee_name, ${USER_NAME} AS user_name, (SELECT role FROM users WHERE id = g.user_id) AS user_role
    FROM employee_access_grants g JOIN employees e ON e.id = g.employee_id ${empId ? 'WHERE g.employee_id = ?' : ''} ORDER BY g.revoked_at IS NOT NULL, g.granted_at DESC LIMIT 500`, ...(empId ? [empId] : []))
    .map((g) => ({ ...g, active: !g.revoked_at && (!g.expires_at || g.expires_at > clockNow().toISOString()) })));
}));
ownerRouter.post('/owner/grants', h((req, res) => {
  const u = req.user;
  requireStepUp(u);
  const empId = str(req.body?.employee_id, 60), userId = str(req.body?.user_id, 60), scope = str(req.body?.scope, 20), reason = str(req.body?.reason, 300);
  const expires = req.body?.expires_on ? str(req.body.expires_on, 10) : null;
  const e = get('SELECT id, code, privacy_level FROM employees WHERE id = ?', empId);
  if (!e) notFound('Employee not found');
  if (Number(e!.privacy_level) === 4) bad('Owner Private (Level 4) employees cannot be shared by grant. Change the classification first if wider access is intended.');
  if (Number(e!.privacy_level) === 1) bad('Regular (Level 1) employees need no individual grant.');
  if (!(GRANT_SCOPES as readonly string[]).includes(scope)) bad('Choose what the grant covers: profile, salary, attendance or documents.');
  const target = get("SELECT id, employee_id FROM users WHERE id = ? AND status = 'active'", userId);
  if (!target) bad('Choose an active user account.');
  if (target!.employee_id === empId) bad('Employees always see their own record; no grant is needed.');
  if (reason.length < 5) bad('Give a reason for the grant (at least 5 characters).');
  if (expires && (!isDate(expires) || expires <= clockNow().toISOString().slice(0, 10))) bad('Expiry must be a future date (DD/MM/YYYY).');
  if (get('SELECT id FROM employee_access_grants WHERE employee_id = ? AND user_id = ? AND scope = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)', empId, userId, scope, clockNow().toISOString())) bad('This user already holds an active grant for this scope.');
  const id = uid('grant');
  run('INSERT INTO employee_access_grants (id, employee_id, user_id, scope, reason, granted_by, granted_at, expires_at) VALUES (?,?,?,?,?,?,?,?)', id, empId, userId, scope, reason, u.id, now(), expires ? `${expires}T18:29:59.999Z` : null);
  audit(u, 'OWNER_GRANT_ADDED', 'employee', empId, { grant: id, user: userId, scope, expires_on: expires, reason }, { ip: req.ip });
  res.status(201).json({ id });
}));
ownerRouter.post('/owner/grants/:id/revoke', h((req, res) => {
  const u = req.user;
  requireStepUp(u);
  const g = get('SELECT * FROM employee_access_grants WHERE id = ? AND revoked_at IS NULL', String(req.params.id));
  if (!g) notFound('Active grant not found');
  run('UPDATE employee_access_grants SET revoked_at = ?, revoked_by = ? WHERE id = ?', now(), u.id, g!.id);
  audit(u, 'OWNER_GRANT_REVOKED', 'employee', g!.employee_id, { grant: g!.id, user: g!.user_id, scope: g!.scope }, { ip: req.ip });
  res.json({ ok: true });
}));

// ───────── Access history ─────────
ownerRouter.get('/owner/access-log', h((req, res) => {
  requireStepUp(req.user);
  const empId = typeof req.query.employee_id === 'string' ? req.query.employee_id : null;
  res.json(all(`SELECT l.*, e.code, e.name AS employee_name FROM sensitive_access_log l LEFT JOIN employees e ON e.id = l.employee_id ${empId ? 'WHERE l.employee_id = ?' : ''} ORDER BY l.id DESC LIMIT 500`, ...(empId ? [empId] : [])));
}));

// ───────── Business roles (multiple per user) ─────────
ownerRouter.get('/owner/roles', h((req, res) => {
  const u = req.user;
  if (!isOwner(u) && u.role !== 'super_admin') forbid('Only the owner or the Technical Administrator can view role assignments.');
  const ctx = privacyCtx(u);
  const users = all("SELECT u.id, u.email, u.role, u.status, u.employee_id, e.name, e.code FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.status != 'pending' ORDER BY coalesce(e.name, u.email)")
    .filter((x) => !x.employee_id || !ctx.hidden.has(x.employee_id));
  const roles = all('SELECT id, user_id, role, granted_at, note FROM user_roles WHERE revoked_at IS NULL');
  // custom roles join the catalogue; they fit any access profile because they can only narrow it
  const custom = listCustomRoles().map((c) => ({ key: c.key, label: c.name, base: null, caps: [], custom: true, description: c.description, active: c.active }));
  res.json({ catalogue: [...BUSINESS_ROLES, ...custom], users: users.map((x) => ({ ...x, business_roles: roles.filter((r) => r.user_id === x.id) })) });
}));
ownerRouter.post('/owner/roles', h((req, res) => {
  const u = req.user;
  const userId = str(req.body?.user_id, 60), role = str(req.body?.role, 60);
  const cr = BUSINESS_ROLE.has(role) ? null : customRole(role);
  const def = BUSINESS_ROLE.get(role) ?? (cr ? { key: cr.key, label: cr.name, base: null, caps: [], privileged: false } : undefined);
  if (!def) bad('Unknown business role.');
  if (cr && !cr.active) bad(`“${cr.name}” is deactivated and cannot be assigned.`);
  if (def!.privileged) requireStepUp(u);
  else if (!isOwner(u) && u.role !== 'super_admin') forbid('Only the owner or the Technical Administrator can assign business roles.');
  const target = get("SELECT id, role FROM users WHERE id = ? AND status = 'active'", userId);
  if (!target) bad('Choose an active user account.');
  if (target!.id === u.id && def!.privileged) bad('You cannot grant yourself a privileged role.');
  if (def!.base && target!.role !== def!.base) bad(`${def!.label} requires the ${ROLE_LABEL[def!.base]} access profile. Change the user's access profile first.`);
  if (get('SELECT id FROM user_roles WHERE user_id = ? AND role = ? AND revoked_at IS NULL', userId, role)) bad('The user already holds this role.');
  run('INSERT INTO user_roles (id, user_id, role, granted_by, granted_at) VALUES (?,?,?,?,?)', uid('ur'), userId, role, u.id, now());
  // privileged role changes take effect immediately: existing sessions are refreshed on their next request
  audit(u, def!.privileged ? 'OWNER_ROLE_GRANTED' : 'ROLE_GRANTED', 'user', userId, { role }, { ip: req.ip });
  res.status(201).json({ ok: true });
}));
ownerRouter.post('/owner/roles/:id/revoke', h((req, res) => {
  const u = req.user;
  const r = get('SELECT * FROM user_roles WHERE id = ? AND revoked_at IS NULL', String(req.params.id));
  if (!r) notFound('Role assignment not found');
  const def = BUSINESS_ROLE.get(r!.role);
  if (def?.privileged) requireStepUp(u);
  else if (!isOwner(u) && u.role !== 'super_admin') forbid();
  if (def?.caps.includes('owner')) {
    const left = Number(get("SELECT count(*) c FROM user_roles WHERE revoked_at IS NULL AND role IN ('business_owner','authorized_director') AND id != ?", r!.id)!.c);
    if (!left) bad('At least one Business Owner or Authorized Director must remain.');
  }
  run('UPDATE user_roles SET revoked_at = ?, revoked_by = ? WHERE id = ?', now(), u.id, r!.id);
  audit(u, def?.privileged ? 'OWNER_ROLE_REVOKED' : 'ROLE_REVOKED', 'user', r!.user_id, { role: r!.role }, { ip: req.ip });
  res.json({ ok: true });
}));
