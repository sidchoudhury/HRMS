// User & Access Management, with synthetic fixtures only: Technical Super Administrator, a second super administrator,
// Business Owner, HR / Manager / Finance / Employee demo accounts, an Auditor (protected business role), ordinary staff,
// an employee without a login and an owner-private employee.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const OWNER_EMAIL = 'owner.ua@example.test';
let srv, admin, admin2, owner, hr, mgr, fin, emp, meta, A, B;
let staffHr, staffEmp, staffEmp2, auditor, noLogin, vault, pendingUserId;
const PW = 'Synthetic1234';
const rows = async (c, q = {}) => (await c.get('/admin/users?' + new URLSearchParams(q))).data.rows;
const audits = async (action) => (await admin.get('/audit-logs?q=' + action)).data.rows.filter((r) => r.action === action);
const relog = async () => {
  admin = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); fin = await srv.login('finance'); emp = await srv.login('employee');
};

test.before(async () => {
  srv = await startServer({ HRMS_OWNER_EMAILS: OWNER_EMAIL });
  await srv.at('2026-03-10T09:30');
  await relog();
  meta = (await admin.get('/meta')).data;
  A = meta.branches[0].id; B = meta.branches[1].id;
  const o = await makeEmployee(admin, { email: OWNER_EMAIL, name: 'UA Synthetic Owner', role: 'super_admin' });
  const a2 = await makeEmployee(admin, { name: 'UA Second Admin', role: 'super_admin' });
  const sh = await makeEmployee(admin, { name: 'UA Staff HR', role: 'hr', branch_id: A });
  const se = await makeEmployee(admin, { name: 'UA Front Desk Person', role: 'employee', branch_id: A });
  const se2 = await makeEmployee(admin, { name: 'UA Branch B Worker', role: 'employee', branch_id: B });
  const au = await makeEmployee(admin, { name: 'UA Synthetic Auditor', role: 'finance' });
  const nl = await makeEmployee(admin, { name: 'UA No Login Yet', role: 'employee', branch_id: B });
  const pe = await makeEmployee(admin, { name: 'UA Pending Signup', role: 'employee', branch_id: B });
  // turn one employee into "employee without a login", as legacy imports left them
  await srv.stop();
  const db = new DatabaseSync(path.join(srv.dir, 'zkc_hrms.sqlite'));
  db.prepare('DELETE FROM users WHERE employee_id = ?').run(nl.id);
  db.prepare("UPDATE users SET status = 'pending' WHERE employee_id = ?").run(pe.id);   // a self sign-up awaiting approval
  pendingUserId = db.prepare('SELECT id FROM users WHERE employee_id = ?').get(pe.id).id;
  db.close();
  await srv.restart();
  await srv.at('2026-03-10T09:30');
  await relog();
  owner = await loginNew(srv, o); admin2 = await loginNew(srv, a2);
  staffHr = await loginNew(srv, sh); staffEmp = await loginNew(srv, se); staffEmp2 = await loginNew(srv, se2); auditor = await loginNew(srv, au);
  noLogin = nl;
  assert.equal((await admin.post('/owner/roles', { user_id: auditor.user.id, role: 'auditor' })).status, 201);
  assert.equal((await owner.post('/owner/step-up', { password: PW })).status, 200);
  const v = await owner.post('/owner/employees', { privacy_level: 4, app_access: { ess: true, attendance_mode: 'mobile_app', salary_mode: 'confidential' },
    employee: { name: 'UA Vault Person', email: 'ua.vault@example.test', doj: '2024-01-01', branch_id: A, department: 'Sales', designation: 'Sales Executive', monthly_gross: 50000 } });
  assert.equal(v.status, 201, JSON.stringify(v.data));
  vault = v.data;
});
test.after(() => srv?.clean());

test('only Technical Super Administrators can use User & Access Management; anonymous requests are refused', async () => {
  for (const c of [hr, mgr, fin, emp, staffHr, auditor]) {
    assert.equal((await c.get('/admin/users')).status, 403, `${c.user.email} list`);
    assert.equal((await c.post(`/admin/users/${staffEmp.user.id}/reset-password`)).status, 403);
    assert.equal((await c.post(`/admin/users/${staffEmp.user.id}/status`, { active: false })).status, 403);
    assert.equal((await c.put(`/admin/users/${staffEmp.user.id}/access`, { front_desk: true })).status, 403);
    assert.equal((await c.post('/admin/sessions/revoke-stale', { days: 1 })).status, 403);
  }
  assert.equal((await fetch(srv.base + '/api/v1/admin/users')).status, 401);
  assert.equal((await admin.get('/admin/users')).status, 200);
});

test('lists ordinary staff only and searches by name, employee ID and login ID', async () => {
  const all = await rows(admin);
  const ids = new Set(all.map((r) => r.user_id));
  for (const [who, c] of [['self', admin], ['other super admin', admin2], ['owner', owner], ['auditor', auditor]]) assert.ok(!ids.has(c.user.id), `${who} must not be listed`);
  assert.ok(!all.some((r) => r.employee_id === vault.id), 'owner-private employee not listed');
  assert.ok(ids.has(staffEmp.user.id) && ids.has(staffHr.user.id) && ids.has(hr.user.id));
  const byName = await rows(admin, { q: 'front desk person' });
  assert.deepEqual(byName.map((r) => r.user_id), [staffEmp.user.id]);
  const byCode = await rows(admin, { q: staffEmp.user.code });
  assert.ok(byCode.some((r) => r.user_id === staffEmp.user.id));
  const byLogin = await rows(admin, { q: staffEmp.user.email.slice(0, 10) });
  assert.ok(byLogin.some((r) => r.user_id === staffEmp.user.id));
  assert.ok((await rows(admin, { branch: B })).every((r) => r.branch_id === B));
  const nl = await rows(admin, { status: 'no_login' });
  assert.ok(nl.some((r) => r.employee_id === noLogin.id && r.user_id === null));
  const row = all.find((r) => r.user_id === staffEmp.user.id);
  assert.ok(row.last_login, 'last login shown');
  assert.equal(typeof row.active_sessions, 'number');
});

test('protected accounts cannot be changed: self, other super administrators, owner, privileged role holders, hidden employees', async () => {
  for (const c of [admin, admin2, owner, auditor]) {
    for (const [m, p, b] of [['post', 'reset-password'], ['post', 'status', { active: false }], ['post', 'revoke-sessions'], ['put', 'access', { custom_roles: [] }], ['get', 'activity']]) {
      const r = m === 'get' ? await admin.get(`/admin/users/${c.user.id}/${p}`) : await admin[m](`/admin/users/${c.user.id}/${p}`, b);
      assert.equal(r.status, 403, `${c.user.email} ${p}: ${r.status}`);
    }
  }
  assert.equal((await admin.post(`/admin/employees/${vault.id}/login`, {})).status, 404, 'hidden employee looks missing');
  assert.equal((await admin.get('/auth/me')).status, 200, 'administrator still signed in');
});

test('create a missing login: one-time temporary password, never stored readable, duplicate refused', async () => {
  const r = await admin.post(`/admin/employees/${noLogin.id}/login`, { profile: 'employee' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.temp_password, /\S{8,}/);
  assert.equal(r.data.must_change, true);
  assert.equal((await admin.post(`/admin/employees/${noLogin.id}/login`, {})).status, 409);
  assert.equal((await admin.post(`/admin/employees/${noLogin.id}/login`, { profile: 'super_admin' })).status, 409);
  assert.equal((await admin.post('/admin/employees/emp_nope/login', {})).status, 404);
  const listed = (await rows(admin, { status: 'temporary' })).find((x) => x.employee_id === noLogin.id);
  assert.ok(listed && listed.must_change && listed.account_status === 'active');
  // the temporary password appears nowhere afterwards
  const act = await admin.get(`/admin/users/${r.data.user_id}/activity`);
  assert.ok(!JSON.stringify(act.data).includes(r.data.temp_password));
  assert.ok(!JSON.stringify(await audits('LOGIN_CREATED')).includes(r.data.temp_password));
  noLogin.login = r.data;
});

test('a temporary password unlocks nothing but changing it; change and sign-out both work', async () => {
  const t = noLogin.login;
  const c = await srv.login(t.login_id, t.temp_password);
  assert.equal(c.user.must_change, true);
  const meta = await c.get('/meta');
  assert.equal(meta.status, 403);
  assert.equal(meta.data.code, 'PASSWORD_CHANGE_REQUIRED');
  for (const p of ['/employees/options', '/attendance/board', '/notifications', '/leave-balances']) assert.equal((await c.get(p)).status, 403, p);
  assert.equal((await c.post('/attendance/punch', {})).status, 403);
  assert.equal((await c.get('/auth/me')).status, 200, 'profile still readable');
  assert.equal((await c.post('/auth/change-password', { current: 'wrong-one', password: 'Brand1New99' })).status, 400);
  assert.equal((await c.post('/auth/change-password', { current: t.temp_password, password: 'short' })).status, 400);
  // sign-out works while the change is pending
  const out = await fetch(srv.base + '/api/v1/auth/logout', { method: 'POST', headers: { cookie: c.cookie, 'X-ZKC-CSRF': '1' } });
  assert.equal(out.status, 200);
  assert.equal((await fetch(srv.base + '/api/v1/auth/refresh', { method: 'POST', headers: { cookie: c.cookie, 'X-ZKC-CSRF': '1' } })).status, 401);
  // sign in again and change it
  const c2 = await srv.login(t.login_id, t.temp_password);
  const ch = await c2.post('/auth/change-password', { current: t.temp_password, password: 'Brand1New99' });
  assert.equal(ch.status, 200);
  assert.equal(ch.data.user.must_change, false);
  const c3 = await srv.login(t.login_id, 'Brand1New99');
  assert.equal((await c3.get('/meta')).status, 200);
  await assert.rejects(srv.login(t.login_id, t.temp_password), /401/);
});

test('existing temporary-password users (created before this feature) are held to the same rule', async () => {
  const legacy = await makeEmployee(admin, { name: 'UA Legacy Temp' });   // created by the Employees page with must_change = 1
  const c = await srv.login(legacy.email, legacy.temp_password);
  assert.equal((await c.get('/meta')).status, 403);
  // the older HR reset path also issues temporary passwords that must be changed
  const fixed = await loginNew(srv, legacy);
  assert.equal((await fixed.get('/meta')).status, 200);
  const reset = await hr.post(`/employees/${legacy.id}/reset-password`);
  assert.equal(reset.status, 200);
  const again = await srv.login(legacy.email, reset.data.temp_password);
  assert.equal((await again.get('/meta')).data.code, 'PASSWORD_CHANGE_REQUIRED');
});

test('deactivate signs the user out everywhere and blocks sign-in; activate restores; pending accounts are refused', async () => {
  const u = staffEmp2;
  const d = await admin.post(`/admin/users/${u.user.id}/status`, { active: false });
  assert.equal(d.status, 200);
  assert.equal((await u.get('/auth/me')).status, 401, 'existing session revoked');
  await assert.rejects(srv.login(u.user.email, PW), /403/);
  assert.equal((await admin.post(`/admin/users/${u.user.id}/status`, { active: 'yes' })).status, 400);
  assert.equal((await admin.post(`/admin/users/${u.user.id}/status`, { active: true })).status, 200);
  staffEmp2 = await srv.login(u.user.email, PW);
  const pend = await admin.post(`/admin/users/${pendingUserId}/status`, { active: true });
  assert.equal(pend.status, 400);
  assert.match(pend.data.error, /awaiting approval/);
  assert.ok((await audits('USER_DEACTIVATED')).length >= 1);
  assert.ok((await audits('USER_ACTIVATED')).length >= 1);
});

test('reset password: shown once, old password and sessions stop working, first sign-in must change it', async () => {
  const u = staffEmp2;
  const r = await admin.post(`/admin/users/${u.user.id}/reset-password`);
  assert.equal(r.status, 200);
  assert.ok(r.data.temp_password);
  assert.equal((await u.get('/auth/me')).status, 401, 'sessions revoked');
  await assert.rejects(srv.login(u.user.email, PW), /401/);
  const t = await srv.login(u.user.email, r.data.temp_password);
  assert.equal((await t.get('/meta')).data.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await t.post('/auth/change-password', { current: r.data.temp_password, password: PW })).status, 200);
  staffEmp2 = await srv.login(u.user.email, PW);
  assert.ok(!JSON.stringify(await audits('PASSWORD_RESET_BY_ADMIN')).includes(r.data.temp_password));
  // demo accounts keep their fixed passwords
  assert.equal((await admin.post(`/admin/users/${hr.user.id}/reset-password`)).status, 400);
});

test('revoke all sessions of one user', async () => {
  const u = await srv.login(staffEmp2.user.email, PW);
  const r = await admin.post(`/admin/users/${u.user.id}/revoke-sessions`);
  assert.equal(r.status, 200);
  assert.ok(r.data.revoked >= 1);
  assert.equal((await u.get('/auth/me')).status, 401);
  staffEmp2 = await srv.login(u.user.email, PW);
  const act = (await admin.get(`/admin/users/${u.user.id}/activity`)).data;
  assert.ok(act.events.some((e) => e.action === 'SESSIONS_REVOKED'));
  assert.ok(act.events.some((e) => e.action === 'LOGIN'), 'activity history includes sign-ins');
});

test('custom roles: edit, duplicate, deactivate safely, with escalation, reserved-name and authorisation checks', async () => {
  const r = await admin.post('/roles/custom', { name: 'UA Desk Role', permissions: { employees: ['view'], attendance: ['view'] } });
  assert.equal(r.status, 201);
  const key = r.data.key;
  const e = await admin.patch(`/roles/custom/${key}`, { name: 'UA Desk Role Edited', description: 'edited', permissions: { employees: ['view'] } });
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.deepEqual(e.data.permissions, { employees: ['view'] });
  assert.equal((await admin.patch(`/roles/custom/${key}`, { name: 'HR Manager' })).status, 400, 'reserved');
  assert.equal((await admin.patch(`/roles/custom/${key}`, { name: 'UA Desk Role Edited', permissions: { fnf: ['create'] } })).status, 403, 'escalation');
  assert.equal((await admin.patch(`/roles/custom/custom:none`, { name: 'Whatever Role' })).status, 404);
  assert.equal((await hr.patch(`/roles/custom/${key}`, { name: 'HR Sneaky' })).status, 403);
  const d = await admin.post('/roles/custom', { name: 'Copy of UA Desk Role Edited', description: 'edited', permissions: e.data.permissions, duplicate_of: key });
  assert.equal(d.status, 201);
  assert.notEqual(d.data.key, key);
  assert.equal((await admin.post('/roles/custom', { name: 'ua desk role edited' })).status, 409, 'duplicate names refused');
  assert.ok((await audits('ROLE_DUPLICATED')).length >= 1);
  // assign, then deactivation is refused while held
  const pv = await admin.put(`/admin/users/${staffHr.user.id}/access`, { custom_roles: [key] });
  assert.equal(pv.status, 200, JSON.stringify(pv.data));
  const no = await admin.post(`/roles/custom/${key}/deactivate`);
  assert.equal(no.status, 409);
  assert.match(no.data.error, /assigned to 1 user/);
  assert.equal((await admin.put(`/admin/users/${staffHr.user.id}/access`, { custom_roles: [] })).status, 200);
  assert.equal((await admin.post(`/roles/custom/${key}/deactivate`)).status, 200);
  const blocked = await admin.put(`/admin/users/${staffHr.user.id}/access`, { custom_roles: [key] });
  assert.equal(blocked.status, 400, 'deactivated roles cannot be assigned');
  assert.equal((await admin.post('/owner/roles', { user_id: staffHr.user.id, role: key })).status, 400);
  assert.equal((await admin.post(`/roles/custom/${key}/activate`)).status, 200);
  assert.equal((await hr.post(`/roles/custom/${key}/deactivate`)).status, 403);
});

test('access preview shows actual effective permissions, empty-role and blocked-permission warnings, and changes nothing', async () => {
  const empty = (await admin.post('/roles/custom', { name: 'UA Empty Role' })).data;
  const wide = (await admin.post('/roles/custom', { name: 'UA Wide Role', permissions: { payroll: ['view', 'create', 'edit', 'export'], employees: ['view', 'edit'] } })).data;
  const before = (await staffHr.get('/auth/me')).data.permissions;
  const pv = await admin.post(`/admin/users/${staffHr.user.id}/access/preview`, { custom_roles: [empty.key, wide.key] });
  assert.equal(pv.status, 200, JSON.stringify(pv.data));
  assert.ok(pv.data.warnings.some((w) => /UA Empty Role.*allows no permissions/.test(w)));
  assert.ok(pv.data.warnings.some((w) => /Blocked by the HR Manager profile/.test(w) && /Payroll & Payments: create/.test(w)));
  assert.deepEqual(pv.data.effective.employees, ['view', 'edit']);
  assert.ok(!pv.data.effective.payroll.includes('create'), 'never more than the profile');
  assert.deepEqual(pv.data.effective.leave, []);
  assert.ok(pv.data.changes.some((c) => c.module === 'leave' && c.removed.length));
  assert.deepEqual((await staffHr.get('/auth/me')).data.permissions, before, 'preview saves nothing');
  const only = await admin.post(`/admin/users/${staffHr.user.id}/access/preview`, { custom_roles: [empty.key] });
  assert.ok(only.data.warnings.some((w) => /only the dashboard/.test(w)));
  // saving applies exactly the previewed permissions
  const saved = await admin.put(`/admin/users/${staffHr.user.id}/access`, { custom_roles: [empty.key, wide.key] });
  assert.equal(saved.status, 200);
  assert.deepEqual((await staffHr.get('/auth/me')).data.permissions, pv.data.effective);
  assert.equal((await admin.put(`/admin/users/${staffHr.user.id}/access`, { custom_roles: [] })).status, 200);
  assert.deepEqual((await staffHr.get('/auth/me')).data.permissions, before);
  for (const bad of [{ custom_roles: 'x' }, { custom_roles: ['custom:nope'] }, { branch_ids: [] }, { branch_ids: ['br_nope'] }, { front_desk: 'on' }])
    assert.equal((await admin.post(`/admin/users/${staffHr.user.id}/access/preview`, bad)).status, 400, JSON.stringify(bad));
  assert.ok((await audits('USER_ACCESS_UPDATED')).length >= 2);
});

test('branch-wise access: a company-wide HR profile can be narrowed to selected branches, enforced by the server', async () => {
  const listBefore = (await staffHr.get('/employees')).data;
  assert.ok(listBefore.some((e) => e.branch_id === A) && listBefore.some((e) => e.branch_id === B));
  assert.equal((await admin.put(`/admin/users/${staffHr.user.id}/access`, { branch_ids: [B] })).status, 200);
  const list = (await staffHr.get('/employees')).data;
  assert.ok(list.length && list.every((e) => e.branch_id === B), 'only branch B employees');
  const inA = listBefore.find((e) => e.branch_id === A && e.id !== staffHr.user.employee_id);
  assert.ok([403, 404].includes((await staffHr.get(`/employees/${inA.id}`)).status), 'branch A record refused');
  assert.equal((await staffHr.patch(`/employees/${inA.id}`, { designation: 'Changed' })).status === 200, false);
  assert.deepEqual((await staffHr.get('/meta')).data.branches.map((b) => b.id), [B]);
  // managers and employees cannot be restricted or widened
  assert.equal((await admin.put(`/admin/users/${staffEmp.user.id}/access`, { branch_ids: [A, B] })).status, 400);
  assert.equal((await admin.put(`/admin/users/${staffHr.user.id}/access`, { branch_ids: null })).status, 200);
  assert.equal((await staffHr.get('/employees')).data.length, listBefore.length, 'restored');
});

test('Front Desk opt-in: legacy restriction by default, explicit scoped Reception grant (kiosk + front desk only), nothing else granted, revocable', async () => {
  const otherA = (await rows(admin, { branch: A })).find((r) => r.user_id && r.user_id !== staffEmp.user.id && r.profile === 'employee');
  const inB = (await admin.get(`/employees/${staffEmp2.user.employee_id}`)).data.code;
  const kiosk = (c, q) => c.get('/attendance/kiosk/lookup?code=' + encodeURIComponent(q));
  // legacy default: employees have no kiosk access
  assert.equal((await kiosk(staffEmp, otherA.code)).status, 403);
  assert.ok(!(await staffEmp.get('/auth/me')).data.permissions.kiosk?.length);
  const before = (await staffEmp.get('/auth/me')).data.permissions;
  const pv = await admin.post(`/admin/users/${staffEmp.user.id}/access/preview`, { front_desk: true, front_desk_branches: [A] });
  assert.deepEqual(pv.data.effective.kiosk, ['view', 'create']);
  assert.deepEqual(pv.data.effective.front_desk, ['view', 'create', 'edit']);
  assert.ok(pv.data.warnings.some((w) => /Front Desk \(Reception\) adds the attendance kiosk and front desk operations/.test(w)));
  assert.equal((await admin.put(`/admin/users/${staffEmp.user.id}/access`, { front_desk: true, front_desk_branches: [A] })).status, 200);
  const me = (await staffEmp.get('/auth/me')).data.permissions;
  assert.deepEqual(me.kiosk, ['view', 'create']);
  assert.deepEqual(me.front_desk, ['view', 'create', 'edit']);
  for (const [m, acts] of Object.entries(me)) if (m !== 'kiosk' && m !== 'front_desk') assert.deepEqual(acts, before[m], `${m} unchanged`);
  for (const m of ['payroll', 'employees', 'recruitment', 'dossier', 'letters']) assert.deepEqual(me[m] ?? [], before[m] ?? [], `${m} not gained`);
  const look = await kiosk(staffEmp, otherA.code);
  assert.equal(look.status, 200, JSON.stringify(look.data));
  const punch = await staffEmp.post('/attendance/kiosk', { code: otherA.code, action: 'in', photo_exception: 'Synthetic test: camera not used' });
  assert.equal(punch.status, 200, JSON.stringify(punch.data));
  assert.equal((await kiosk(staffEmp, inB)).status, 403, 'other branch refused');
  assert.equal((await kiosk(staffEmp, vault.code)).status, 404, 'owner-private employee stays hidden');
  assert.equal((await staffEmp.get('/employees')).status, 403, 'no directory access gained');
  assert.equal((await staffEmp.get('/attendance/board')).status === 200 && !before.attendance?.includes('view'), false);
  assert.ok((await audits('KIOSK_PUNCH_IN')).some((a) => a.actor_name === staffEmp.user.name), 'kiosk punch audited under the operator');
  // revoke
  assert.equal((await admin.put(`/admin/users/${staffEmp.user.id}/access`, { front_desk: false })).status, 200);
  assert.equal((await kiosk(staffEmp, otherA.code)).status, 403);
  assert.deepEqual((await staffEmp.get('/auth/me')).data.permissions, before);
});

test('stale sessions of ordinary staff are revoked; privileged and own sessions are untouched', async () => {
  // 30-day ("remember me") sessions, then two days without use
  const rememberLogin = async (email) => (await fetch(srv.base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: email, password: PW, remember: true }) })).headers.get('set-cookie');
  const staffCookie = await rememberLogin(staffEmp2.user.email), ownerCookie = await rememberLogin(OWNER_EMAIL);
  await srv.at('2026-03-12T10:00');
  admin = await srv.login('admin');
  const fresh = await rememberLogin(staffEmp.user.email);   // used today: not stale
  assert.equal((await admin.post('/admin/sessions/revoke-stale', { days: 0 })).status, 400);
  assert.equal((await admin.post('/admin/sessions/revoke-stale', { days: 400 })).status, 400);
  assert.equal((await admin.post('/admin/sessions/revoke-stale', { days: 1.5 })).status, 400);
  const r = await admin.post('/admin/sessions/revoke-stale', { days: 1 });
  assert.equal(r.status, 200);
  assert.ok(r.data.revoked >= 1, JSON.stringify(r.data));
  const refresh = (ck) => fetch(srv.base + '/api/v1/auth/refresh', { method: 'POST', headers: { cookie: ck, 'X-ZKC-CSRF': '1' } });
  assert.equal((await refresh(staffCookie)).status, 401, 'stale staff session revoked');
  assert.equal((await refresh(fresh)).status, 200, 'recent staff session kept');
  assert.equal((await refresh(ownerCookie)).status, 200, 'owner session untouched');
  assert.equal((await admin.get('/auth/me')).status, 200);
  assert.ok((await audits('STALE_SESSIONS_REVOKED')).length >= 1);
});
