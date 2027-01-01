// User & Access Management: a Technical Super Administrator manages logins and access of ORDINARY staff only.
// Never manageable here: the administrator's own account, other super administrators, holders of owner / privileged business
// roles (Business Owner, Authorized Director, Confidential Payroll Officer, Auditor) and employees hidden from the administrator
// by privacy level (restricted / owner-private employees stay invisible, as everywhere else). Every change is audited.
// Temporary passwords are returned once in the response and never stored or logged in readable form.
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, tx } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, audit, str, effectivePermissions, permissionsFor, profileIsGlobal, accessOf, FRONT_DESK_ACTIONS, FRONT_DESK_GRANTS } from './util.ts';
import type { FrontDeskMode } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { hashPassword, tempPassword } from './auth.ts';
import { privacyCtx } from './privacy.ts';
import { BUSINESS_ROLE } from '../shared/roles.ts';
import { MODULES, ROLE_LABEL } from '../shared/collections.ts';
import type { Role, Action } from '../shared/collections.ts';
import { CUSTOM_ROLE_PREFIX, FIXED_MODULES } from '../shared/customRoles.ts';
import { customRole } from './customRoles.ts';

export const userAdminRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
export const STAFF_PROFILES = ['hr', 'manager', 'finance', 'employee'];

function requireTechAdmin(u: SessionUser): void {
  if (u.role !== 'super_admin') forbid('Only a Technical Super Administrator can manage users and access.');
}
const activeRoles = (userId: string): string[] => all('SELECT role FROM user_roles WHERE user_id = ? AND revoked_at IS NULL', userId).map((r) => r.role);
/** Why an account is not ordinary staff that this administrator may manage; null when it is */
function protectedReason(admin: SessionUser, usr: Row, held: string[]): string | null {
  if (usr.id === admin.id) return 'You cannot change your own account here.';
  if (!STAFF_PROFILES.includes(usr.role)) return 'Super administrator accounts cannot be managed here.';
  for (const r of held) { const d = BUSINESS_ROLE.get(r); if (d && (d.privileged || d.caps.length)) return `Accounts holding ${d.label} cannot be managed here.`; }
  return null;
}
/** Loads a user the administrator may manage, or refuses (hidden employees are reported as missing) */
function manageable(admin: SessionUser, userId: string): Row {
  const usr = get('SELECT u.*, e.name, e.code, e.branch_id, e.email AS emp_email FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', userId);
  if (!usr || (usr.employee_id && privacyCtx(admin).hidden.has(usr.employee_id))) notFound('User not found');
  const reason = protectedReason(admin, usr!, activeRoles(usr!.id));
  if (reason) forbid(reason);
  return usr!;
}
const revokeAll = (userId: string): number => {
  const n = Number(get('SELECT count(*) c FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?', userId, now())!.c);
  run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', userId);
  run('UPDATE refresh_tokens SET revoked_at = ?, expires_at = min(expires_at, ?) WHERE user_id = ? AND revoked_at IS NULL', now(), now(), userId);
  return n;
};
const activeBranchIds = (): Set<string> => new Set(all('SELECT id FROM branches WHERE active = 1').map((b) => b.id));

// ───────── Staff list: search by name, employee ID or login ID ─────────
userAdminRouter.get('/admin/users', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const q = str(req.query.q, 80).toLowerCase();
  const branch = str(req.query.branch, 60);
  const status = str(req.query.status, 20);
  const hidden = privacyCtx(u).hidden;
  const where: string[] = ['1=1'], p: string[] = [];
  if (q) { where.push('(lower(e.name) LIKE ? OR lower(e.code) LIKE ? OR lower(coalesce(u.email, \'\')) LIKE ?)'); p.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (branch && branch !== 'all') { where.push('e.branch_id = ?'); p.push(branch); }
  const rows = all(`SELECT e.id AS employee_id, e.code, e.name, e.designation, e.status AS employee_status, e.email AS employee_email, e.branch_id, b.name AS branch_name,
      u.id AS user_id, u.email AS login_id, u.role AS profile, u.status AS account_status, u.must_change, u.last_login, u.is_demo,
      (SELECT count(*) FROM refresh_tokens t WHERE t.user_id = u.id AND t.revoked_at IS NULL AND t.expires_at > ?) AS active_sessions
    FROM employees e LEFT JOIN branches b ON b.id = e.branch_id LEFT JOIN users u ON u.employee_id = e.id
    WHERE ${where.join(' AND ')} ORDER BY e.name COLLATE NOCASE LIMIT 1000`, now(), ...p);
  const roleRows = all('SELECT user_id, role FROM user_roles WHERE revoked_at IS NULL');
  const customNames = new Map(all('SELECT key, name, active FROM custom_roles').map((r) => [r.key, r]));
  const access = new Map(all('SELECT * FROM user_access').map((r) => [r.user_id, r]));
  const out: Row[] = rows.filter((r) => !hidden.has(r.employee_id)).flatMap((r): Row[] => {
    const held = r.user_id ? roleRows.filter((x) => x.user_id === r.user_id).map((x) => x.role) : [];
    if (r.user_id && protectedReason(u, { id: r.user_id, role: r.profile }, held)) return [];   // ordinary staff only
    const a = r.user_id ? access.get(r.user_id) : undefined;
    return [{
      ...(r as Row), must_change: !!r.must_change, is_demo: !!r.is_demo, active_sessions: Number(r.active_sessions ?? 0),
      profile_label: r.profile ? ROLE_LABEL[r.profile as Role] : null,
      custom_roles: held.filter((k) => k.startsWith(CUSTOM_ROLE_PREFIX)).map((k) => ({ key: k, name: customNames.get(k)?.name ?? k, active: !!customNames.get(k)?.active })),
      access: { branch_ids: a?.branch_ids ? JSON.parse(a.branch_ids) : null, front_desk: !!a?.front_desk, front_desk_branches: a?.front_desk_branches ? JSON.parse(a.front_desk_branches) : [], front_desk_mode: a?.front_desk_mode === 'security' ? 'security' : 'reception' },
    }];
  });
  const filtered = out.filter((r) => !status || status === 'all'
    || (status === 'no_login' ? !r.user_id : status === 'temporary' ? r.must_change : r.account_status === status));
  res.json({ rows: filtered.slice(0, 500), total: filtered.length });
}));

// ───────── Last login, sessions and activity history ─────────
userAdminRouter.get('/admin/users/:id/activity', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const usr = manageable(u, String(req.params.id));
  const ids = [String(usr.email).toLowerCase(), String(usr.code ?? '').toLowerCase()].filter(Boolean);
  const sessions = all('SELECT id, created_at, expires_at, remember, user_agent FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC', usr.id, now())
    .map((s) => ({ ...s, id: String(s.id).slice(-6), remember: !!s.remember }));
  const events = all(`SELECT id, at, action, actor_name, actor_role, entity, ip, details FROM audit_logs
    WHERE actor_id = ? OR (entity IN ('user', 'auth') AND entity_id = ?) OR (action = 'LOGIN_FAILED' AND lower(json_extract(details, '$.identifier')) IN (SELECT value FROM json_each(?)))
    ORDER BY id DESC LIMIT 100`, usr.id, usr.id, JSON.stringify(ids));
  res.json({ user: { id: usr.id, login_id: usr.email, name: usr.name, code: usr.code, last_login: usr.last_login, status: usr.status, must_change: !!usr.must_change, created_at: usr.created_at }, sessions, events });
}));

// ───────── Create a missing login ─────────
userAdminRouter.post('/admin/employees/:id/login', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const emp = get('SELECT * FROM employees WHERE id = ?', String(req.params.id));
  if (!emp || privacyCtx(u).hidden.has(emp.id)) notFound('Employee not found');
  if (emp!.status === 'exited') bad('This employee has exited. Logins are not created for exited employees.');
  if (get('SELECT id FROM users WHERE employee_id = ?', emp!.id)) throw new HttpError(409, 'This employee already has a login.');
  const profile = str(req.body?.profile, 20) || 'employee';
  if (!STAFF_PROFILES.includes(profile)) bad('Choose HR Manager, Manager, Finance Manager or Employee. Super administrator logins are not created here.');
  const email = String(emp!.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('Add a valid official email to the employee record first; it becomes the login ID.');
  if (get('SELECT id FROM users WHERE lower(email) = ?', email)) throw new HttpError(409, 'Another login already uses this email.');
  const pw = tempPassword(), id = uid('usr');
  run("INSERT INTO users (id, email, employee_id, role, password_hash, status, must_change, created_at) VALUES (?,?,?,?,?,'active',1,?)", id, email, emp!.id, profile, hashPassword(pw), now());
  audit(u, 'LOGIN_CREATED', 'user', id, { employee: emp!.code, profile }, { branch: emp!.branch_id, ip: req.ip });
  res.status(201).json({ user_id: id, login_id: email, temp_password: pw, must_change: true });
}));

// ───────── Activate / deactivate ─────────
userAdminRouter.post('/admin/users/:id/status', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const usr = manageable(u, String(req.params.id));
  if (typeof req.body?.active !== 'boolean') bad('Say whether the account should be active.');
  if (usr.status === 'pending') bad('This is a sign-up request awaiting approval. Approve or reject it from the Employees page.');
  const active = req.body.active as boolean;
  if ((usr.status === 'active') === active) { res.json({ ok: true, status: usr.status }); return; }
  tx(() => {
    run('UPDATE users SET status = ? WHERE id = ?', active ? 'active' : 'disabled', usr.id);
    if (!active) revokeAll(usr.id);
    audit(u, active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', 'user', usr.id, { login_id: usr.email }, { branch: usr.branch_id, ip: req.ip });
  });
  res.json({ ok: true, status: active ? 'active' : 'disabled' });
}));

// ───────── Reset password: temporary password shown once; must be changed at next sign-in ─────────
userAdminRouter.post('/admin/users/:id/reset-password', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const usr = manageable(u, String(req.params.id));
  if (usr.is_demo) bad('Demo account passwords are fixed and cannot be reset.');
  const pw = tempPassword();
  tx(() => {
    run('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?', hashPassword(pw), usr.id);
    revokeAll(usr.id);
    audit(u, 'PASSWORD_RESET_BY_ADMIN', 'user', usr.id, { login_id: usr.email, sessions_revoked: true }, { branch: usr.branch_id, ip: req.ip });
  });
  res.json({ login_id: usr.email, temp_password: pw, must_change: true });
}));

// ───────── Sessions ─────────
userAdminRouter.post('/admin/users/:id/revoke-sessions', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const usr = manageable(u, String(req.params.id));
  const n = tx(() => { const c = revokeAll(usr.id); audit(u, 'SESSIONS_REVOKED', 'user', usr.id, { login_id: usr.email, sessions: c }, { branch: usr.branch_id, ip: req.ip }); return c; });
  res.json({ ok: true, revoked: n });
}));
/** Sign out sessions of ordinary staff that have not been refreshed for N days (refresh tokens rotate on every refresh) */
userAdminRouter.post('/admin/sessions/revoke-stale', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const days = Number(req.body?.days ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > 365) bad('Days must be a whole number from 1 to 365.');
  const cutoff = new Date(Date.parse(now()) - days * 86400e3).toISOString();
  const hidden = privacyCtx(u).hidden;
  const roleRows = all('SELECT user_id, role FROM user_roles WHERE revoked_at IS NULL');
  const cands = all(`SELECT t.id, t.user_id, u.role, u.employee_id FROM refresh_tokens t JOIN users u ON u.id = t.user_id
    WHERE t.revoked_at IS NULL AND t.expires_at > ? AND t.created_at < ?`, now(), cutoff)
    .filter((t) => !(t.employee_id && hidden.has(t.employee_id)) && !protectedReason(u, { id: t.user_id, role: t.role }, roleRows.filter((r) => r.user_id === t.user_id).map((r) => r.role)));
  tx(() => {
    for (const t of cands) run('UPDATE refresh_tokens SET revoked_at = ?, expires_at = min(expires_at, ?) WHERE id = ?', now(), now(), t.id);
    audit(u, 'STALE_SESSIONS_REVOKED', 'auth', null, { days, sessions: cands.length, users: new Set(cands.map((t) => t.user_id)).size }, { ip: req.ip });
  });
  res.json({ ok: true, revoked: cands.length, days });
}));

// ───────── Access: custom roles, branch restriction, Front Desk opt-in — preview before save ─────────
interface Proposal { custom_roles: string[]; branch_ids: string[] | null; front_desk: boolean; front_desk_branches: string[]; front_desk_mode: FrontDeskMode }
const label = (m: string) => MODULES.find((x) => x.key === m)?.label ?? m;
function currentOf(usr: Row): Proposal {
  const a = accessOf({ id: usr.id });
  return { custom_roles: activeRoles(usr.id).filter((r) => r.startsWith(CUSTOM_ROLE_PREFIX)), branch_ids: a.branch_ids, front_desk: a.front_desk, front_desk_branches: a.front_desk_branches, front_desk_mode: a.front_desk_mode };
}
function validateProposal(admin: SessionUser, usr: Row, body: any): Proposal {
  const cur = currentOf(usr);
  const branches = activeBranchIds();
  const keys = body?.custom_roles ?? cur.custom_roles;
  if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string') || keys.length > 10) bad('Custom roles must be a list of up to 10 roles.');
  const uniq = [...new Set(keys as string[])];
  for (const k of uniq) {
    const r = customRole(k);
    if (!r) bad('Unknown custom role.');
    if (!r!.active && !cur.custom_roles.includes(k)) bad(`“${r!.name}” is deactivated and cannot be assigned.`);
  }
  let branchIds: string[] | null = body && 'branch_ids' in body ? body.branch_ids : cur.branch_ids;
  if (branchIds !== null) {
    if (!Array.isArray(branchIds) || !branchIds.length || branchIds.some((b) => typeof b !== 'string' || !branches.has(b))) bad('Choose one or more active branches, or allow all branches.');
    if (!profileIsGlobal(usr.role)) bad('Branch restriction applies to company-wide profiles (HR Manager, Finance Manager). Managers and employees are always limited to their own branch.');
    branchIds = [...new Set(branchIds)];
  }
  const frontDesk = body && 'front_desk' in body ? body.front_desk : cur.front_desk;
  if (typeof frontDesk !== 'boolean') bad('Front Desk must be on or off.');
  let fdBranches: string[] = [];
  const fdMode: FrontDeskMode = body && 'front_desk_mode' in body ? body.front_desk_mode : cur.front_desk_mode;
  if (fdMode !== 'reception' && fdMode !== 'security') bad('Front Desk mode must be Reception or Security.');
  if (frontDesk) {
    fdBranches = body && 'front_desk_branches' in body ? body.front_desk_branches : (cur.front_desk_branches.length ? cur.front_desk_branches : usr.branch_id ? [usr.branch_id] : []);
    if (!Array.isArray(fdBranches) || !fdBranches.length || fdBranches.some((b) => typeof b !== 'string' || !branches.has(b))) bad('Choose the branch(es) where this person runs the front desk.');
    fdBranches = [...new Set(fdBranches)];
    const mine = permissionsFor(admin);
    if (!FRONT_DESK_ACTIONS.every((a) => mine.kiosk?.includes(a))) forbid('You cannot grant Front Desk Kiosk access you do not hold yourself.');
    if (!Object.entries(FRONT_DESK_GRANTS[fdMode]).every(([m, acts]) => acts.every((a) => mine[m]?.includes(a)))) forbid('You cannot grant Front Desk access you do not hold yourself.');
    if (!usr.employee_id) bad('Front Desk needs a login linked to an employee record.');
  }
  return { custom_roles: uniq, branch_ids: branchIds, front_desk: frontDesk, front_desk_branches: fdBranches, front_desk_mode: fdMode };
}
function previewOf(usr: Row, cur: Proposal, next: Proposal) {
  const before = effectivePermissions(usr.role, cur.custom_roles, cur.front_desk && cur.front_desk_mode);
  const after = effectivePermissions(usr.role, next.custom_roles, next.front_desk && next.front_desk_mode);
  const profile = effectivePermissions(usr.role, [], false);
  const changes: { module: string; label: string; added: Action[]; removed: Action[] }[] = [];
  for (const m of MODULES) {
    const b = before[m.key] ?? [], a = after[m.key] ?? [];
    const added = a.filter((x) => !b.includes(x)), removed = b.filter((x) => !a.includes(x));
    if (added.length || removed.length) changes.push({ module: m.key, label: m.label, added, removed });
  }
  const warnings: string[] = [];
  for (const k of next.custom_roles) {
    const r = customRole(k)!;
    if (!Object.keys(r.permissions).length) warnings.push(`“${r.name}” allows no permissions: on its own it leaves only the dashboard and other fixed pages.`);
    const blocked = Object.entries(r.permissions).flatMap(([m, acts]) => acts.filter((x) => !(profile[m] ?? []).includes(x as Action)).map((x) => `${label(m)}: ${x}`));
    if (blocked.length) warnings.push(`Blocked by the ${ROLE_LABEL[usr.role as Role]} profile (not granted): ${blocked.join(', ')}.`);
    if (!r.active) warnings.push(`“${r.name}” is deactivated. It still applies while held, but cannot be assigned again once removed.`);
  }
  const usable = MODULES.filter((m) => !FIXED_MODULES.includes(m.key) && (after[m.key] ?? []).length).length;
  if (next.custom_roles.length && !usable) warnings.push('With these roles the user can open only the dashboard and other fixed pages.');
  if (next.front_desk) warnings.push(next.front_desk_mode === 'security'
    ? 'Front Desk (Security) adds pass verification and entry / exit recording for the selected branches only. It does not add the kiosk, payroll, salary, bank, documents or recruitment records.'
    : 'Front Desk (Reception) adds the attendance kiosk and front desk operations (visitors, couriers, interview check-in, gate pass verification, material register) for the selected branches only. It does not add attendance approval, payroll, salary, bank, documents or confidential recruitment records.');
  return { profile: usr.role, profile_label: ROLE_LABEL[usr.role as Role], current: cur, proposed: next, effective: after, changes, warnings };
}
userAdminRouter.post('/admin/users/:id/access/preview', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const usr = manageable(u, String(req.params.id));
  res.json(previewOf(usr, currentOf(usr), validateProposal(u, usr, req.body)));
}));
userAdminRouter.put('/admin/users/:id/access', h((req, res) => {
  const u = req.user; requireTechAdmin(u);
  const usr = manageable(u, String(req.params.id));
  const cur = currentOf(usr), next = validateProposal(u, usr, req.body);
  const pv = previewOf(usr, cur, next);
  tx(() => {
    // only custom-role assignments are touched here; built-in business roles are left exactly as they are
    for (const k of cur.custom_roles.filter((k) => !next.custom_roles.includes(k))) run('UPDATE user_roles SET revoked_at = ?, revoked_by = ? WHERE user_id = ? AND role = ? AND revoked_at IS NULL', now(), u.id, usr.id, k);
    for (const k of next.custom_roles.filter((k) => !cur.custom_roles.includes(k))) run('INSERT INTO user_roles (id, user_id, role, granted_by, granted_at) VALUES (?,?,?,?,?)', uid('ur'), usr.id, k, u.id, now());
    if (next.branch_ids === null && !next.front_desk) run('DELETE FROM user_access WHERE user_id = ?', usr.id);
    else run(`INSERT INTO user_access (user_id, branch_ids, front_desk, front_desk_branches, front_desk_mode, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET branch_ids = excluded.branch_ids, front_desk = excluded.front_desk, front_desk_branches = excluded.front_desk_branches, front_desk_mode = excluded.front_desk_mode, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      usr.id, next.branch_ids ? JSON.stringify(next.branch_ids) : null, next.front_desk ? 1 : 0, next.front_desk ? JSON.stringify(next.front_desk_branches) : null, next.front_desk ? next.front_desk_mode : null, u.id, now());
    audit(u, 'USER_ACCESS_UPDATED', 'user', usr.id, { login_id: usr.email, from: cur, to: next, changes: pv.changes }, { branch: usr.branch_id, ip: req.ip });
  });
  res.json(previewOf(usr, next, next));
}));
