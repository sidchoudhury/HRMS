// Access control with synthetic employee, manager, HR, finance and administrator accounts: demo isolation, branch and
// employee scope, salary masking, session revocation, password recovery, approval separation, audit chain and backups.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, makeEmployee, loginNew, reviewRules } from './helpers.mjs';
import { smtpSink } from './smtp-sink.mjs';

/** decode quoted-printable mail text */
const qp = (m) => m.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

test('demo logins and the administrator autofill never switch on for a production server', async (t) => {
  const srv = await startServer({ HRMS_ISOLATED_DEMO: '', PREVIEW_ADMIN_LOGIN: 'true', ADMIN_PASSWORD: 'Sup3rSecretBoot!' });
  t.after(() => srv.clean());
  const r = await fetch(srv.base + '/api/v1/auth/demo-accounts').then((x) => x.json());
  assert.equal(r.enabled, false); assert.deepEqual(r.accounts, []);
  assert.ok(!JSON.stringify(r).includes('Sup3rSecretBoot'), 'bootstrap password never published');
  await assert.rejects(srv.login('admin'), /401|Invalid/);
  assert.match(srv.log(), /ENABLE_DEMO_ACCOUNTS=true ignored/);
  const owner = await srv.login('owner@zkcindia.com', 'Sup3rSecretBoot!');
  assert.equal(owner.user.must_change, true, 'bootstrap admin must change the password');
});

let srv, admin, hr, mgr, fin, emp, other, otherEmp, sameBranch;
test.before(async () => {
  srv = await startServer();
  await srv.at('2026-03-10T10:00');
  admin = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); fin = await srv.login('finance'); emp = await srv.login('employee');
  const meta = (await hr.get('/meta')).data;
  const bb = meta.branches.find((b) => b.id === 'br_bbsr01'), other_ = meta.branches.find((b) => b.id !== 'br_bbsr01');
  otherEmp = await makeEmployee(hr, { branch_id: other_.id, monthly_gross: 41000, bank_account: '998877665544', ifsc: 'HDFC0000123', bank_name: 'HDFC Bank', pan: 'ABCDE1234F' });
  other = await loginNew(srv, otherEmp);
  sameBranch = await makeEmployee(hr, { branch_id: bb.id, monthly_gross: 27000, bank_account: '112233445566', ifsc: 'HDFC0000123', bank_name: 'HDFC Bank', pan: 'ABCDE5678G', manager_id: mgr.user.employee_id });
});
test.after(() => srv?.clean());

test('branch and employee scope are enforced by the server', async () => {
  const list = (await mgr.get('/employees')).data;
  assert.ok(list.length > 0 && list.every((e) => e.branch_id === 'br_bbsr01'), 'manager sees own branch only');
  assert.ok([403, 404].includes((await mgr.get(`/employees/${otherEmp.id}`)).status), 'other-branch employee hidden');
  assert.ok([403, 404].includes((await mgr.patch(`/employees/${otherEmp.id}`, { phone: '9999999999' })).status));
  assert.equal((await emp.get('/employees')).status, 403, 'employee cannot list the directory');
  assert.ok([403, 404].includes((await emp.get(`/employees/${sameBranch.id}`)).status), 'employee cannot open a colleague');
  const att = (await mgr.get(`/attendance?employee_id=${otherEmp.id}&from=2026-03-01&to=2026-03-31`)).data;
  assert.deepEqual(att, [], 'no other-branch attendance');
  // other branch's leave cannot be approved by this manager
  const lr = await other.post('/leave-requests', { data: { leave_type: 'CL', from_date: '2026-03-16', to_date: '2026-03-16', reason: 'synthetic' } });
  assert.equal(lr.status, 201, JSON.stringify(lr.data));
  assert.ok([403, 404].includes((await mgr.post(`/leave-requests/${lr.data.id}/transition`, { action: 'approve', payload: { remarks: 'x' } })).status));
});

test('salary, bank, PAN and Aadhaar are masked for roles without access', async () => {
  const seen = (await mgr.get(`/employees/${sameBranch.id}`)).data;
  assert.equal(seen.monthly_gross, null); assert.match(seen.bank_account, /•/); assert.match(seen.pan, /•/); assert.equal(seen.redacted, true);
  const full = (await hr.get(`/employees/${sameBranch.id}`)).data;
  assert.equal(full.monthly_gross, 27000); assert.equal(full.bank_account, '112233445566');
  const runs = await mgr.get('/payroll-runs');
  assert.deepEqual(runs.data, [], 'manager sees no payroll registers');
  for (const c of [mgr, emp]) assert.equal((await c.post('/payroll-runs', { month: '2026-02' })).status, 403);
});

test('approval separation: nobody approves their own leave, expense, payroll or salary payment', async () => {
  const own = await mgr.post('/leave-requests', { data: { leave_type: 'CL', from_date: '2026-03-17', to_date: '2026-03-17', reason: 'own' } });
  assert.equal(own.status, 201);
  assert.equal((await mgr.post(`/leave-requests/${own.data.id}/transition`, { action: 'approve', payload: { remarks: 'self' } })).status, 403);
  const adminLeave = await admin.post('/leave-requests', { data: { leave_type: 'CL', from_date: '2026-03-18', to_date: '2026-03-18', reason: 'own' } });
  assert.equal((await admin.post(`/leave-requests/${adminLeave.data.id}/transition`, { action: 'approve', payload: { remarks: 'self' } })).status, 403, 'not even the super admin');
  const ex = await fin.post('/expenses', { data: { category: 'Travel', amount: 500, expense_date: '2026-03-09', description: 'cab' } });
  assert.equal(ex.status, 201);
  assert.equal((await fin.post(`/expenses/${ex.data.id}/transition`, { action: 'approve', payload: { remarks: 'self' } })).status, 403);
  // payroll: super admin processes → cannot approve own run; finance cannot approve at all
  const runA = await admin.post('/payroll-runs', { month: '2026-02' });
  assert.equal(runA.status, 201);
  await reviewRules(fin);
  assert.equal((await admin.post(`/payroll-runs/${runA.data.id}/decision`, { action: 'approve' })).status, 403);
  assert.equal((await fin.post(`/payroll-runs/${runA.data.id}/decision`, { action: 'approve' })).status, 403);
  const runF = await fin.post('/payroll-runs', { month: '2026-02' });         // reprocessed by finance
  assert.equal((await admin.post(`/payroll-runs/${runF.data.id}/decision`, { action: 'approve' })).status, 200);
  const slips = (await fin.get(`/payroll-runs/${runF.data.id}`)).data.payslips;
  const finOwn = slips.find((s) => s.employee_id === fin.user.employee_id);
  const r = await fin.post(`/payslips/${finOwn.id}/pay`, { payment_mode: 'NEFT', payment_ref: 'SBIN52026030500', payment_date: '2026-03-05' });
  assert.equal(r.status, 403, 'finance cannot record their own salary payment');
  const audit = (await admin.get('/audit-logs?q=SELF_APPROVAL_BLOCKED')).data.rows;
  assert.ok(audit.length >= 2, 'blocked self-approvals are audited');
});

test('sessions: password change and logout revoke access; refresh needs the CSRF header', async () => {
  const s = await makeEmployee(hr, {});
  const c1 = await loginNew(srv, s, 'Synthetic1234');
  assert.equal((await c1.get('/attendance/today')).status, 200);
  assert.equal((await c1.post('/auth/change-password', { current: 'Synthetic1234', password: 'Synthetic5678' })).status, 200);
  assert.equal((await c1.get('/attendance/today')).status, 401, 'old access token revoked after password change');
  assert.ok((await srv.login(s.email, 'Synthetic5678')).token, 'new password works');
  // refresh cookie cannot be used without the CSRF header, and not after logout
  const login = await fetch(srv.base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'employee@zkcindia.com', password: 'Employee@123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(srv.base + '/api/v1/auth/refresh', { method: 'POST', headers: { cookie } })).status, 403);
  const tok = (await login.json()).accessToken;
  await fetch(srv.base + '/api/v1/auth/logout', { method: 'POST', headers: { cookie, 'X-ZKC-CSRF': '1', authorization: 'Bearer ' + tok } });
  assert.equal((await fetch(srv.base + '/api/v1/auth/refresh', { method: 'POST', headers: { cookie, 'X-ZKC-CSRF': '1' } })).status, 401);
});

test('password recovery: no account enumeration; reset link is single-use and expires after 60 minutes', async (t) => {
  const sink = await smtpSink(); t.after(() => sink.close());
  assert.equal((await admin.put('/settings/smtp', { host: '127.0.0.1', port: sink.port, user: '', from: 'hrms@example.test' })).status, 200);
  const s = await makeEmployee(hr, {});
  await loginNew(srv, s, 'Synthetic1234');
  const ask = (identifier) => fetch(srv.base + '/api/v1/auth/forgot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier }) }).then(async (r) => [r.status, await r.json()]);
  const [s1, known] = await ask(s.email), [s2, unknown] = await ask('nobody@example.test');
  assert.equal(s1, s2); assert.deepEqual(known, unknown, 'identical answer for known and unknown accounts');
  assert.equal(sink.messages.length, 1, 'one email, only for the real account');
  const token = qp(sink.messages[0]).match(/reset=([A-Za-z0-9_.-]+)/)[1];
  const reset = (password) => fetch(srv.base + '/api/v1/auth/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password }) });
  assert.equal((await reset('Recovered1234')).status, 200);
  assert.equal((await reset('Recovered5678')).status, 400, 'link cannot be used twice');
  await srv.login(s.email, 'Recovered1234');
  await ask(s.email);
  const token2 = qp(sink.messages[1]).match(/reset=([A-Za-z0-9_.-]+)/)[1];
  await srv.at('2026-03-10T11:05');                 // +65 min
  const late = await fetch(srv.base + '/api/v1/auth/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: token2, password: 'TooLate1234' }) });
  assert.equal(late.status, 400, 'expired link refused');
});

test('backups and the audit trail are restricted; a tampered audit entry is detected', async () => {
  for (const c of [hr, mgr, fin, emp]) {
    assert.equal((await c.post('/backups')).status, 403, c.user.role + ' cannot create backups');
    assert.equal((await c.post('/backups/zkc_hrms_x_manual.sqlite/restore', { confirm: 'RESTORE' })).status, 403);
  }
  for (const c of [mgr, fin, emp]) assert.equal((await c.get('/audit-logs')).status, 403);
  assert.equal((await admin.get('/audit-logs')).data.chain.ok, true);
  await srv.stop();
  const db = new DatabaseSync(path.join(srv.dir, 'zkc_hrms.sqlite'));
  db.exec('DROP TRIGGER audit_no_update');           // an attacker with direct file access removes the guard first
  db.prepare("UPDATE audit_logs SET details = '{\"tampered\":true}' WHERE id = (SELECT min(id) + 3 FROM audit_logs)").run();
  db.close();
  await srv.restart();
  const a2 = await srv.login('admin');
  const chain = (await a2.get('/audit-logs')).data.chain;
  assert.equal(chain.ok, false, 'tampering detected'); assert.ok(chain.brokenAt);
});
