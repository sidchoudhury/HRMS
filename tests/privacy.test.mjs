// Owner identity and employee privacy levels, with synthetic accounts:
// Business Owner, Technical Administrator, HR Manager, Branch Manager, Accountant, Confidential Payroll Officer,
// Regular Employee, Confidential Salary Employee (L2), Restricted Employee (L3) and Owner Private Employee (L4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew, reviewRules } from './helpers.mjs';

const OWNER_EMAIL = 'owner.synthetic@example.test';
let srv, owner, admin, hr, mgr, fin, emp, conf, acct, meta;
let l2, l3, l4, l4c, regular;
const ids = (r) => (Array.isArray(r.data) ? r.data : r.data.rows ?? []).map((x) => x.id ?? x.employee_id);

async function stepUp(c, password = 'Synthetic1234') {
  const r = await c.post('/owner/step-up', { password });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

test.before(async () => {
  srv = await startServer({ HRMS_OWNER_EMAILS: OWNER_EMAIL });
  await srv.at('2026-03-10T10:00');
  admin = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); fin = await srv.login('finance'); emp = await srv.login('employee');
  meta = (await hr.get('/meta')).data;
  // the owner account exists before the server reads HRMS_OWNER_EMAILS (as it would on a real installation)
  const o = await makeEmployee(admin, { email: OWNER_EMAIL, name: 'Synthetic Owner', role: 'super_admin', department: 'Management', designation: 'Director' }).catch(() => makeEmployee(admin, { email: OWNER_EMAIL, name: 'Synthetic Owner', role: 'super_admin' }));
  await srv.restart();
  await srv.at('2026-03-10T10:00');
  admin = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); fin = await srv.login('finance'); emp = await srv.login('employee');
  owner = await loginNew(srv, o);
  // two more finance users: one Confidential Payroll Officer, one Accountant
  const c = await makeEmployee(admin, { role: 'finance', name: 'Synthetic Conf Payroll' });
  const a = await makeEmployee(admin, { role: 'finance', name: 'Synthetic Accountant' });
  conf = await loginNew(srv, c); acct = await loginNew(srv, a);
  regular = emp.user.employee_id;
});
test.after(() => srv?.clean());

test('owner identity comes from the Business Owner role, not from the technical super administrator', async () => {
  assert.equal(owner.user.owner, true);
  assert.ok(owner.user.roles.includes('business_owner'));
  assert.equal(admin.user.owner, false, 'technical administrator is not the owner');
  assert.equal((await admin.post('/owner/step-up', { password: 'Admin@123' })).status, 403);
  assert.equal((await admin.get('/owner/employees')).status, 403);
  assert.equal((await owner.get('/owner/employees')).status, 428, 'vault needs a fresh owner re-authentication');
  assert.equal((await owner.post('/owner/step-up', { password: 'wrong-password' })).status, 400);
  await stepUp(owner);
  assert.equal((await owner.get('/owner/employees')).status, 200);
  // the technical administrator cannot make anyone (including themself) owner or confidential payroll officer
  assert.equal((await admin.post('/owner/roles', { user_id: admin.user.id, role: 'business_owner' })).status, 403);
  assert.equal((await admin.post('/owner/roles', { user_id: conf.user.id, role: 'confidential_payroll_officer' })).status, 403);
  // the owner can, after step-up; ordinary roles can be assigned by the technical administrator
  assert.equal((await owner.post('/owner/roles', { user_id: conf.user.id, role: 'confidential_payroll_officer' })).status, 201);
  assert.equal((await admin.post('/owner/roles', { user_id: acct.user.id, role: 'accountant' })).status, 201);
  assert.equal((await admin.post('/owner/roles', { user_id: acct.user.id, role: 'payment_executor' })).status, 201, 'multiple roles per user');
  assert.equal((await admin.post('/owner/roles', { user_id: acct.user.id, role: 'group_hr_head' })).status, 400, 'role must match the access profile');
  conf = await srv.login(conf.user.email, 'Synthetic1234');
  assert.ok(conf.user.roles.includes('confidential_payroll_officer'));
  assert.equal(conf.user.owner, false);
});

test('private employee creation, classification change with impact preview, no duplicates', async () => {
  await stepUp(owner);
  const before = (await owner.get('/employees')).data.length;
  // Level 4: created directly in the vault, in the manager's own branch (so branch scope cannot explain the hiding)
  const r4 = await owner.post('/owner/employees', { privacy_level: 4, app_access: { ess: true, attendance_mode: 'mobile_app', salary_mode: 'confidential' },
    employee: { name: 'Synthetic Vault Person', email: 'vault.person@example.test', doj: '2024-01-01', branch_id: mgr.user.branch_id, department: 'Sales', designation: 'Sales Executive', monthly_gross: 91000 } });
  assert.equal(r4.status, 201, JSON.stringify(r4.data));
  l4 = r4.data.id;
  assert.match(r4.data.code, /^PRV\d{3}$/, 'separate code series: no gap in the regular EMP sequence');
  l4c = await loginNew(srv, { email: 'vault.person@example.test', temp_password: r4.data.temp_password });
  // Level 2 and Level 3: regular employees reclassified (preview → confirm)
  l2 = (await makeEmployee(hr, { name: 'Synthetic Confidential Pay', branch_id: mgr.user.branch_id, monthly_gross: 77000 })).id;
  l3 = (await makeEmployee(hr, { name: 'Synthetic Restricted One', branch_id: mgr.user.branch_id, monthly_gross: 55000 })).id;
  const pv = await owner.post('/owner/privacy/preview', { employee_id: l2, to_level: 2 });
  assert.equal(pv.status, 200);
  assert.ok(Object.keys(pv.data.lose_salary).length > 0, 'preview lists who loses salary visibility');
  assert.match(pv.data.records_kept, /No employee record is copied/);
  assert.equal((await owner.post('/owner/privacy/change', { employee_id: l2, to_level: 2, reason: 'Senior hire' })).status, 400, 'confirmation required');
  assert.equal((await hr.post('/owner/privacy/change', { employee_id: l2, to_level: 2, reason: 'x', confirm: true })).status, 403);
  assert.equal((await owner.post('/owner/privacy/change', { employee_id: l2, to_level: 2, reason: 'Senior hire', confirm: true })).status, 200);
  assert.equal((await owner.post('/owner/privacy/change', { employee_id: l3, to_level: 3, reason: 'Sensitive project', confirm: true })).status, 200);
  const all = (await owner.get('/employees')).data;
  assert.equal(all.length, before + 3, 'exactly three new employees; reclassification never duplicates');
  assert.equal(new Set(all.map((e) => e.email)).size, all.length);
  const hist = (await owner.get('/owner/privacy/history')).data;
  assert.deepEqual(hist.map((h) => h.to_level).sort(), [2, 3]);
  // privacy cannot be changed through the ordinary employee form
  await hr.patch(`/employees/${l2}`, { privacy_level: 1 });
  assert.equal((await owner.get(`/employees/${l2}`)).data.privacy_level, 2);
});

test('Level 4 is absent from every HR surface; Level 3 only for granted users; Level 2 salary masked', async () => {
  // individual grant: HR may see the Level 3 profile (not salary); Level 4 cannot be granted
  await stepUp(owner);
  assert.equal((await owner.post('/owner/grants', { employee_id: l3, user_id: hr.user.id, scope: 'profile', reason: 'Project HR partner' })).status, 201);
  assert.equal((await owner.post('/owner/grants', { employee_id: l4, user_id: hr.user.id, scope: 'profile', reason: 'Should fail' })).status, 400);
  for (const [who, c] of [['technical admin', admin], ['HR', hr], ['manager', mgr], ['finance', fin], ['accountant', acct], ['employee', emp]]) {
    const list = await c.get('/employees');
    if (list.status === 200) {
      assert.ok(!ids(list).includes(l4), `${who}: L4 not in directory`);
      assert.equal(ids(list).includes(l3), who === 'HR', `${who}: L3 only with grant`);
    }
    assert.ok(!ids(await c.get('/employees/options')).includes(l4), `${who}: L4 not in drop-downs`);
    assert.equal((await c.get(`/employees/${l4}`)).status, who === 'employee' ? 403 : 404, `${who}: L4 record looks missing (employees cannot open any other record)`);
    assert.deepEqual((await c.get('/search?q=Vault')).data, [], `${who}: search`);
    assert.ok(!JSON.stringify((await c.get('/celebrations')).data).includes('Vault Person'), `${who}: celebrations`);
  }
  const l2HR = (await hr.get(`/employees/${l2}`)).data;
  assert.equal(l2HR.name, 'Synthetic Confidential Pay', 'L2 identity visible to HR');
  assert.equal(l2HR.monthly_gross, null, 'L2 salary hidden from HR');
  assert.equal(l2HR.salary_restricted, true);
  assert.equal((await hr.get(`/employees/${l3}`)).data.monthly_gross, null, 'profile grant does not include salary');
  assert.equal((await conf.get(`/employees/${l2}`)).data.monthly_gross, 77000, 'Confidential Payroll Officer sees L2 salary');
  assert.equal((await conf.get(`/employees/${l4}`)).status, 404, 'but never L4');
  assert.equal((await owner.get(`/employees/${l4}`)).data.monthly_gross, 91000, 'owner sees everything');
  // HR saving the L2 form (salary field blank) must not wipe the real salary
  assert.equal((await hr.patch(`/employees/${l2}`, { ...l2HR, monthly_gross: 0 })).status, 200);
  assert.equal((await owner.get(`/employees/${l2}`)).data.monthly_gross, 77000);
  // reports and exports
  const rep = await hr.get('/reports/employees');
  assert.ok(rep.data.scope && /Reporting scope/.test(rep.data.scope), 'report states its scope');
  assert.ok(!JSON.stringify(rep.data).includes('Vault Person'));
  const csv = await fetch(srv.base + '/api/v1/reports/employees?format=csv', { headers: { authorization: 'Bearer ' + hr.token } }).then((r) => r.text());
  assert.ok(!csv.includes('Vault Person') && csv.includes('Reporting scope'), 'CSV export excludes L4 and states scope');
  assert.ok(!JSON.stringify((await admin.get('/reports/employees')).data).includes('Restricted One'));
  // revoking the grant removes access immediately
  const g = (await owner.get(`/owner/grants?employee_id=${l3}`)).data.find((x) => x.active);
  assert.equal((await owner.post(`/owner/grants/${g.id}/revoke`)).status, 200);
  assert.equal((await hr.get(`/employees/${l3}`)).status, 404);
});

test('Level 4 employee keeps self-service: own record, mobile punch, leave; nothing leaks to HR lists or notifications', async () => {
  assert.equal((await l4c.get(`/employees/${l4}`)).status, 200, 'own record');
  assert.equal((await l4c.get('/attendance/today')).status, 200);
  const p = await l4c.post('/attendance/punch-in', { lat: null, lng: null, source: 'mobile', photo_exception: 'Camera unavailable' });
  assert.ok([200, 201].includes(p.status), 'mobile attendance still works: ' + JSON.stringify(p.data));
  for (const c of [hr, mgr, admin]) {
    const board = await c.get('/attendance/board?branch=all');
    assert.ok(!JSON.stringify(board.data).includes('Vault Person'), 'attendance board');
    assert.ok(!JSON.stringify((await c.get('/attendance?from=2026-03-01&to=2026-03-31')).data).includes('Vault Person'), 'attendance list');
  }
  const lr = await l4c.post('/leave-requests', { data: { leave_type: 'CL', from_date: '2026-03-20', to_date: '2026-03-20', reason: 'synthetic' } });
  assert.equal(lr.status, 201, JSON.stringify(lr.data));
  for (const c of [hr, mgr, admin]) {
    assert.ok(!ids(await c.get('/leave-requests')).includes(lr.data.id), 'leave list');
    assert.ok(!JSON.stringify((await c.get('/notifications')).data).includes('Vault Person'), 'no general notification names the L4 employee');
    assert.ok(!JSON.stringify((await c.get('/dashboard')).data).includes('Vault Person'), 'dashboard');
  }
  assert.ok(ids(await owner.get('/leave-requests')).includes(lr.data.id), 'owner sees it');
  // audit trail: owner actions and the L4 employee are withheld from the technical administrator
  const audit = JSON.stringify((await admin.get('/audit-logs')).data.rows);
  assert.ok(!audit.includes('OWNER_') && !audit.includes(l4), 'audit trail');
  assert.ok(JSON.stringify((await owner.get('/audit-logs')).data.rows).includes('OWNER_PRIVACY_CHANGED'));
});

test('payroll keeps every official record but registers, totals and payslips follow privacy', async () => {
  await srv.at('2026-04-02T10:00');
  const run = await fin.post('/payroll-runs', { month: '2026-03' });
  assert.equal(run.status, 201, JSON.stringify(run.data));
  const runId = run.data.id;
  const full = (await owner.get(`/payroll-runs/${runId}`)).data;
  const own4 = full.payslips.find((s) => s.employee_id === l4);
  assert.ok(own4 && own4.gross > 0, 'L4 payslip exists in the official run (owner view)');
  const finView = (await fin.get(`/payroll-runs/${runId}`)).data;
  assert.ok(!finView.payslips.some((s) => s.employee_id === l4 || s.employee_id === l3), 'register excludes L3/L4 for finance');
  const s2 = finView.payslips.find((s) => s.employee_id === l2);
  assert.ok(s2 && s2.confidential && s2.net === null, 'L2 row present with amounts withheld');
  const visibleNet = finView.payslips.filter((s) => !s.confidential).reduce((t, s) => t + s.net, 0);
  assert.ok(Math.abs(finView.run.totals.net - visibleNet) < 0.01, 'run totals recomputed over visible payslips');
  assert.ok(full.run.totals.net > finView.run.totals.net, 'owner totals include confidential pay');
  assert.ok(/Reporting scope/.test(finView.run.totals.scope));
  const confView = (await conf.get(`/payroll-runs/${runId}`)).data;
  assert.ok(confView.payslips.find((s) => s.employee_id === l2).net > 0, 'Confidential Payroll Officer sees L2 amounts');
  assert.ok(!confView.payslips.some((s) => s.employee_id === l4));
  assert.equal((await fin.get(`/payslips/${own4.id}`)).status, 404, 'finance cannot open the L4 payslip');
  assert.equal((await fin.get(`/payslips/${s2.id}`)).status, 404, 'nor the L2 payslip amounts');
  const rep = JSON.stringify((await fin.get('/reports/payroll?month=2026-03')).data);
  assert.ok(!rep.includes('Vault Person') && rep.includes('Confidential'), 'payroll report');
  const dashFin = (await fin.get('/dashboard')).data.finance, dashOwner = (await owner.get('/dashboard')).data.finance;
  assert.equal(dashOwner.monthly_gross_commitment - dashFin.monthly_gross_commitment, 91000 + 77000 + 55000, 'aggregate excludes L2/L3/L4 salaries');
  // the owner's access history records who opened private records
  await stepUp(owner);
  const log = (await owner.get('/owner/access-log')).data;
  assert.ok(log.some((l) => l.employee_id === l4 && l.outcome === 'denied'), 'denied attempts are logged');
});

test('privacy-level change back to regular restores normal visibility without touching history', async () => {
  await stepUp(owner);
  assert.equal((await owner.post('/owner/privacy/change', { employee_id: l3, to_level: 1, reason: 'Project finished', confirm: true })).status, 200);
  assert.equal((await hr.get(`/employees/${l3}`)).status, 200);
  assert.equal((await owner.get('/owner/privacy/history')).data.filter((h) => h.employee_id === l3).length, 2);
  assert.equal((await owner.post('/owner/privacy/change', { employee_id: owner.user.employee_id, to_level: 4, reason: 'self change', confirm: true })).status, 400);
});

test('session restore: a parallel refresh never signs the user out; a logged-out token is refused', async () => {
  const login = await fetch(srv.base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'employee@zkcindia.com', password: 'Employee@123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const refresh = (ck) => fetch(srv.base + '/api/v1/auth/refresh', { method: 'POST', headers: { cookie: ck, 'X-ZKC-CSRF': '1' } });
  const first = await refresh(cookie);
  assert.equal(first.status, 200);
  const next = first.headers.get('set-cookie').split(';')[0];
  const raced = await refresh(cookie);          // second tab still holding the old cookie
  assert.equal(raced.status, 409, 'told to retry, not signed out');
  assert.equal(raced.headers.get('set-cookie'), null, 'the new cookie is left in place');
  const retried = await refresh(next);
  assert.equal(retried.status, 200, 'retry with the current cookie succeeds');
  const tok = (await retried.json()).accessToken, cur = retried.headers.get('set-cookie').split(';')[0];
  await fetch(srv.base + '/api/v1/auth/logout', { method: 'POST', headers: { cookie: cur, 'X-ZKC-CSRF': '1', authorization: 'Bearer ' + tok } });
  assert.equal((await refresh(cur)).status, 401, 'after logout the token is dead');
});
