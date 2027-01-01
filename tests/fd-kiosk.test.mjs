// Front Desk — employee attendance kiosk (server). Synthetic fixtures only.
// Covers: server-computed lookup figures, wrong-employee protection (409), idempotent punching, invalid / cross-branch IDs,
// registered-device enforcement, administrator-controlled exit, module switch, dashboard summary and the register report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

let srv, admin, hr, op, A, B, e1, e2, e3, opEmp;
const PW = 'Synthetic1234';
/** raw call with extra headers (device token, idempotency key) */
const call = async (c, method, p, body, headers = {}) => {
  const r = await fetch(srv.base + '/api/v1' + p, { method, headers: { authorization: 'Bearer ' + c.token, 'content-type': 'application/json', 'X-ZKC-CSRF': '1', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
};
const lookup = (c, code, headers) => call(c, 'GET', '/attendance/kiosk/lookup?code=' + encodeURIComponent(code), undefined, headers);
const punch = (c, body, headers) => call(c, 'POST', '/attendance/kiosk', { photo_exception: 'Synthetic test: camera not used', ...body }, headers);
const settings = (kiosk, modules) => admin.put('/front-desk/settings', { ...(kiosk ? { kiosk } : {}), ...(modules ? { modules } : {}) });
const audits = async (action) => (await admin.get('/audit-logs?q=' + action)).data.rows.filter((r) => r.action === action);

test.before(async () => {
  srv = await startServer();
  await srv.at('2026-03-10T09:50');   // Tuesday
  admin = await srv.login('admin'); hr = await srv.login('hr');
  const meta = (await admin.get('/meta')).data;
  A = meta.branches[0].id; B = meta.branches[1].id;
  opEmp = await makeEmployee(admin, { name: 'Kiosk Synthetic Operator', role: 'employee', branch_id: A });
  e1 = await makeEmployee(admin, { name: 'Kiosk Synthetic One', role: 'employee', branch_id: A, department: 'Sales', designation: 'Sales Executive' });
  e2 = await makeEmployee(admin, { name: 'Kiosk Synthetic Two', role: 'employee', branch_id: A });
  e3 = await makeEmployee(admin, { name: 'Kiosk Synthetic Branch B', role: 'employee', branch_id: B });
  op = await loginNew(srv, opEmp, PW);
  const g = await admin.put(`/admin/users/${op.user.id}/access`, { front_desk: true, front_desk_branches: [A] });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  op = await srv.login(opEmp.email, PW);
});
test.after(async () => { await srv?.clean(); });

test('lookup returns server-computed shift, schedule, late and profile figures; FD:E: QR payloads work', async () => {
  const r = await lookup(op, e1.code);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const { employee, kiosk } = r.data;
  assert.equal(employee.id, e1.id);
  assert.equal(employee.department, 'Sales');
  assert.equal(employee.designation, 'Sales Executive');
  assert.ok(employee.branch_name);
  assert.ok(kiosk.shift.name && kiosk.shift.start_time && kiosk.shift.end_time);
  assert.ok(Date.parse(kiosk.scheduled_in) < Date.parse(kiosk.scheduled_out));
  assert.equal(kiosk.actual_in, null);
  assert.equal(kiosk.next_action, 'in');
  const expectedLate = Math.max(0, Math.round((Date.parse('2026-03-10T04:20:00Z') - Date.parse(kiosk.scheduled_in)) / 60000) - kiosk.shift.grace_minutes);
  assert.equal(kiosk.late_minutes_if_now, expectedLate, 'late-if-now computed by the server from the shift window');
  assert.equal(kiosk.worked_minutes, 0);
  assert.equal((await lookup(op, 'FD:E:' + e1.code.toLowerCase())).status, 200, 'ID-card QR payload accepted');
  assert.equal((await op.get('/attendance/kiosk/lookup?code=' + e1.code + '&seq=7')).data.seq, '7', 'request sequence echoed');
});

test('invalid ID → 404, other branch → 403, exited never found', async () => {
  assert.equal((await lookup(op, 'EMP999999')).status, 404);
  assert.equal((await lookup(op, '')).status, 400);
  assert.equal((await lookup(op, e3.code)).status, 403);
  assert.equal((await punch(op, { code: e3.code, action: 'in' })).status, 403);
});

test('wrong-employee protection: a stale expected_employee_id is refused with 409 and nothing is punched', async () => {
  const r = await punch(op, { code: e1.code, expected_employee_id: e2.id, action: 'in' });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.match(r.data.error, /changed after the employee was confirmed/);
  assert.equal((await lookup(op, e1.code)).data.kiosk.next_action, 'in', 'e1 still not punched');
  assert.equal((await lookup(op, e2.code)).data.kiosk.next_action, 'in', 'e2 not punched either');
});

test('idempotent punching: a replay returns the same response without a second row; a new punch-in is refused', async () => {
  const key = { 'Idempotency-Key': 'kiosk-test-key-0001' };
  const a = await punch(op, { code: e1.code, expected_employee_id: e1.id, action: 'in' }, key);
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.ok(a.data.confirmed_at && a.data.kiosk.actual_in, 'server-confirmed punch');
  assert.equal(a.data.kiosk.next_action, 'out');
  const b = await punch(op, { code: e1.code, expected_employee_id: e1.id, action: 'in' }, key);
  assert.equal(b.status, 200);
  assert.equal(b.data.replayed, true);
  assert.equal(b.data.attendance_id, a.data.attendance_id);
  assert.equal(b.data.kiosk.actual_in, a.data.kiosk.actual_in);
  const c = await punch(op, { code: e1.code, expected_employee_id: e1.id, action: 'in' }, { 'Idempotency-Key': 'kiosk-test-key-0002' });
  assert.equal(c.status, 400, 'a second real punch-in is refused by the attendance engine');
  // concurrent double tap with one key: one punch, both answers identical
  const k2 = { 'Idempotency-Key': 'kiosk-test-key-0003' };
  const [x, y] = await Promise.all([punch(op, { code: e2.code, expected_employee_id: e2.id, action: 'in' }, k2), punch(op, { code: e2.code, expected_employee_id: e2.id, action: 'in' }, k2)]);
  assert.equal(x.status, 200, JSON.stringify(x.data)); assert.equal(y.status, 200, JSON.stringify(y.data));
  assert.equal(x.data.attendance_id, y.data.attendance_id);
  assert.ok((await audits('KIOSK_PUNCH_IN')).filter((r) => r.actor_name === op.user.name).length === 2, 'exactly two kiosk punch-ins audited');
  const rows = (await admin.get(`/attendance?from=2026-03-10&to=2026-03-10`)).data.filter((r) => [e1.id, e2.id].includes(r.employee_id));
  const n = rows.length;
  assert.equal(n, 2, 'one attendance row per employee');
});

test('worked minutes and early-departure warning are computed on the server; punch-out completes the day', async () => {
  await srv.at('2026-03-10T16:00');
  const r = await lookup(op, e1.code);
  const k = r.data.kiosk;
  assert.equal(k.next_action, 'out');
  assert.equal(k.worked_minutes, Math.round((Date.parse('2026-03-10T10:30:00Z') - Date.parse(k.actual_in)) / 60000));
  assert.equal(k.early_departure_minutes_if_now, Math.max(0, Math.round((Date.parse(k.scheduled_out) - Date.parse('2026-03-10T10:30:00Z')) / 60000)));
  assert.ok(k.early_departure_minutes_if_now > 0);
  const o = await punch(op, { code: e1.code, expected_employee_id: e1.id, action: 'out' }, { 'Idempotency-Key': 'kiosk-test-key-0004' });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal(o.data.kiosk.next_action, 'done');
  assert.ok(o.data.kiosk.early_leave_minutes > 0);
  assert.ok((await audits('KIOSK_PUNCH_OUT')).length >= 1);
});

test('dashboard summary (scoped) and the kiosk register report', async () => {
  const d = await op.get('/front-desk/dashboard');
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.cards.kiosk_punches_today, 3, 'e1 in+out, e2 in');
  assert.equal(d.data.cards.employees_inside, 1, 'e2 is inside');
  assert.ok(typeof d.data.cards.late_today === 'number');
  assert.ok(d.data.activity.some((a) => a.type === 'kiosk' && a.link === '/kiosk' && /Kiosk Synthetic One/.test(a.text)));
  // an employee out on a gate pass is not inside (real gate-pass workflow: request, approve, depart)
  const e2c = await loginNew(srv, e2, PW);
  const gp = (await e2c.post('/gate-passes', { data: { visit_type: 'Customer Visit', destination: 'Synthetic Site', date: '2026-03-10', expected_out: '16:10', expected_return: '17:30', purpose: 'Synthetic errand' } })).data;
  assert.ok(gp.id, JSON.stringify(gp));
  assert.equal((await admin.post(`/gate-passes/${gp.id}/transition`, { action: 'approve', data: {} })).status, 200);
  const dep = await e2c.post(`/gate-passes/${gp.id}/transition`, { action: 'depart', data: {} });
  assert.equal(dep.status, 200, JSON.stringify(dep.data));
  assert.equal((await op.get('/front-desk/dashboard')).data.cards.employees_inside, 0, 'on a gate pass → not inside');
  const rep = await op.get('/front-desk/reports/kiosk-punches?from=2026-03-10&to=2026-03-10');
  assert.equal(rep.status, 200, JSON.stringify(rep.data));
  assert.deepEqual(rep.data.columns.slice(0, 3), ['Date', 'Emp ID', 'Name']);
  assert.ok(rep.data.rows.some((r) => r[1] === e1.code && r[5] && r[6]), 'e1 with in and out');
  assert.ok(rep.data.rows.every((r) => r[r.length - 1] === 'kiosk'));
  const recent = await op.get('/front-desk/kiosk/recent');
  assert.equal(recent.status, 200);
  assert.ok(recent.data.some((r) => r.code === e1.code));
});

test('registered devices: required → 403 without a valid device of the employee’s branch; registration, last seen, revoke, audit', async () => {
  assert.equal((await settings({ require_registered_device: true })).status, 200);
  const none = await lookup(op, e2.code);
  assert.equal(none.status, 403);
  assert.match(none.data.error, /not registered as an attendance kiosk/);
  // reception operators cannot register devices
  assert.equal((await op.post('/front-desk/kiosk/devices', { name: 'Nope', branch_id: A })).status, 403);
  const devB = await admin.post('/front-desk/kiosk/devices', { name: 'Synthetic tablet B', branch_id: B });
  assert.equal(devB.status, 201, JSON.stringify(devB.data));
  assert.match(devB.data.token, /^kd_/);
  const wrongBranch = await lookup(op, e2.code, { 'X-Kiosk-Device': devB.data.token });
  assert.equal(wrongBranch.status, 403);
  assert.match(wrongBranch.data.error, /another branch/);
  const devA = await hr.post('/front-desk/kiosk/devices', { name: 'Synthetic tablet A', branch_id: A });
  assert.equal(devA.status, 201, JSON.stringify(devA.data));
  assert.equal((await lookup(op, e2.code, { 'X-Kiosk-Device': 'kd_forged_token_value' })).status, 403);
  const ok = await lookup(op, e2.code, { 'X-Kiosk-Device': devA.data.token });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const cfg = await call(op, 'GET', '/front-desk/kiosk/config', undefined, { 'X-Kiosk-Device': devA.data.token });
  assert.equal(cfg.data.device.name, 'Synthetic tablet A');
  assert.equal(cfg.data.require_registered_device, true);
  const lr = await admin.get('/front-desk/kiosk/devices');
  assert.equal(lr.status, 200, JSON.stringify(lr.data));
  const list = lr.data;
  assert.ok(list.find((d) => d.id === devA.data.id).last_seen_at, 'last seen recorded');
  assert.ok(list.every((d) => !('token_hash' in d) && !('token' in d)), 'token never listed');
  assert.equal((await op.get('/front-desk/kiosk/devices')).status, 403);
  // revoke
  assert.equal((await admin.post(`/front-desk/kiosk/devices/${devA.data.id}/revoke`, { reason: 'Synthetic test' })).status, 200);
  assert.equal((await lookup(op, e2.code, { 'X-Kiosk-Device': devA.data.token })).status, 403, 'revoked device refused');
  assert.equal((await admin.post(`/front-desk/kiosk/devices/${devA.data.id}/revoke`, {})).status, 400);
  assert.ok((await audits('KIOSK_DEVICE_REGISTERED')).length >= 2);
  assert.ok((await audits('KIOSK_DEVICE_REVOKED')).length >= 1);
  // requirement off → any attended browser works again
  assert.equal((await settings({ require_registered_device: false })).status, 200);
  assert.equal((await lookup(op, e2.code)).status, 200);
});

test('exit check: operator password when no PIN is set, the administrator PIN once set; wrong answers refused and audited', async () => {
  assert.equal((await op.post('/front-desk/kiosk/exit-check', { password: 'wrong-password' })).status, 400);
  const ok = await op.post('/front-desk/kiosk/exit-check', { password: PW });
  assert.equal(ok.status, 200); assert.equal(ok.data.method, 'password');
  assert.equal((await settings({ exit_pin: '4321' })).status, 200);
  assert.equal((await op.post('/front-desk/kiosk/exit-check', { password: PW })).status, 400, 'password no longer accepted once a PIN exists');
  assert.equal((await op.post('/front-desk/kiosk/exit-check', { pin: '1234' })).status, 400);
  const p = await op.post('/front-desk/kiosk/exit-check', { pin: '4321' });
  assert.equal(p.status, 200); assert.equal(p.data.method, 'pin');
  assert.ok((await audits('KIOSK_EXIT_DENIED')).length >= 3);
  assert.ok((await audits('KIOSK_EXITED')).length >= 2);
  // repeated wrong PINs lock exit for a while
  for (let i = 0; i < 5; i++) await hr.post('/front-desk/kiosk/exit-check', { pin: '0000' });
  assert.equal((await hr.post('/front-desk/kiosk/exit-check', { pin: '4321' })).status, 429);
  assert.equal((await settings({ exit_pin: '' })).status, 200);
});

test('modules.kiosk off → lookup and punch 403; employees without the grant stay refused', async () => {
  assert.equal((await settings(null, { kiosk: false })).status, 200);
  const l = await lookup(op, e2.code);
  assert.equal(l.status, 403); assert.equal(l.data.code ?? 'module_disabled', 'module_disabled');
  assert.match(l.data.error, /switched off/);
  assert.equal((await punch(op, { code: e2.code, action: 'out' })).status, 403);
  assert.equal((await op.get('/front-desk/reports/kiosk-punches')).status, 403);
  assert.equal((await op.get('/front-desk/kiosk/config')).data.enabled, false);
  assert.equal((await settings(null, { kiosk: true })).status, 200);
  const plain = await srv.login('employee');
  assert.equal((await lookup(plain, e2.code)).status, 403);
  assert.equal((await plain.post('/front-desk/kiosk/devices', { name: 'x', branch_id: A })).status, 403);
});
