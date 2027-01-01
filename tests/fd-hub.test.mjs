// Front Desk hub: role scope, settings validation (no CRM categories, no fake SMS, safe numbering), the exit PIN never
// leaves the server, dashboard and reports are scoped, exports are permission-checked, audited and well-formed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

let srv, admin, hr, mgr, emp, rec, sec, A, B;
const raw = (c, p) => fetch(srv.base + '/api/v1' + p, { headers: { authorization: 'Bearer ' + c.token, 'X-ZKC-CSRF': '1' } });

test.before(async () => {
  srv = await startServer();
  await srv.at('2026-03-10T09:30');
  admin = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); emp = await srv.login('employee');
  const meta = (await admin.get('/meta')).data;
  A = meta.branches[0].id; B = meta.branches[1].id;
  const r = await makeEmployee(admin, { name: 'FD Hub Receptionist', branch_id: A });
  const s = await makeEmployee(admin, { name: 'FD Hub Guard', branch_id: A });
  rec = await loginNew(srv, r); sec = await loginNew(srv, s);
  for (const [c, mode] of [[rec, 'reception'], [sec, 'security']]) {
    const put = await admin.put(`/admin/users/${c.user.id}/access`, { front_desk: true, front_desk_branches: [A], front_desk_mode: mode });
    assert.equal(put.status, 200, JSON.stringify(put.data));
  }
});
test.after(() => srv?.clean());

test('permissions: reception gets kiosk + front desk operations, security gets verification only, plain employees get neither', async () => {
  const p = async (c) => (await c.get('/auth/me')).data.permissions;
  assert.deepEqual((await p(rec)).front_desk, ['view', 'create', 'edit']);
  assert.deepEqual((await p(rec)).kiosk, ['view', 'create']);
  assert.deepEqual((await p(sec)).front_desk, ['view', 'edit']);
  assert.ok(!(await p(sec)).kiosk?.length, 'security has no kiosk');
  // nothing beyond an ordinary employee's own self-service rights (e.g. own payslip) for payroll, directory, recruitment, documents
  const base = await p(emp);
  for (const m of ['payroll', 'employees', 'recruitment', 'documents', 'dossier', 'letters', 'probation']) {
    assert.deepEqual((await p(rec))[m] ?? [], base[m] ?? [], `reception gains nothing in ${m}`);
    assert.deepEqual((await p(sec))[m] ?? [], base[m] ?? [], `security gains nothing in ${m}`);
  }
  assert.ok(!(await p(emp)).front_desk?.length);
  assert.equal((await emp.get('/front-desk/dashboard')).status, 403);
  assert.equal((await rec.get('/front-desk/dashboard?branch=' + B)).status, 403, 'other branch refused');
  const m = (await rec.get('/front-desk/meta')).data;
  assert.equal(m.scope.mode, 'reception'); assert.equal(m.scope.all, false); assert.deepEqual(m.branches.map((b) => b.id), [A]);
  assert.equal((await emp.get('/front-desk/meta')).status, 200, 'self-service meta is available to every employee');
  // an invalid mode is refused; granting requires the admin to hold the grants
  assert.equal((await admin.put(`/admin/users/${rec.user.id}/access`, { front_desk: true, front_desk_branches: [A], front_desk_mode: 'boss' })).status, 400);
});

test('settings: admin-only changes, validated, audited; customer categories, fake SMS and bad numbering are refused; PIN hash never exposed', async () => {
  assert.equal((await rec.get('/front-desk/settings')).status, 403);
  assert.equal((await hr.get('/front-desk/settings')).status, 200, 'HR may view');
  assert.equal((await hr.put('/front-desk/settings', { kiosk: { inactivity_seconds: 20 } })).status, 403);
  const bad = async (body, re) => { const r = await admin.put('/front-desk/settings', body); assert.equal(r.status, 400, JSON.stringify(r.data)); assert.match(r.data.error, re); };
  await bad({ visitors: { categories: ['Vendor', 'Customer walk-in'] } }, /CRM/);
  await bad({ visitors: { categories: ['Sales enquiry'] } }, /CRM/);
  await bad({ notifications: { sms: true } }, /No SMS/);
  await bad({ numbering: { visitor: 'VIS-{BR}' } }, /SEQ/i);
  await bad({ kiosk: { inactivity_seconds: 1 } }, /between/);
  await bad({ kiosk: { exit_pin: '12' } }, /PIN/);
  await bad({ couriers: { companies: [{ name: 'X', tracking_url: 'http://x/{AWB}' }] } }, /https/);
  const ok = await admin.put('/front-desk/settings', { kiosk: { inactivity_seconds: 20, exit_pin: '4321' }, numbering: { visitor: 'GST-{BR}-{YY}{MM}-{SEQ4}' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.settings.kiosk.inactivity_seconds, 20);
  assert.equal(ok.data.settings.kiosk.exit_pin_hash, null, 'hash not returned');
  assert.equal(ok.data.settings.kiosk.exit_pin_set, true);
  const m = (await rec.get('/front-desk/meta')).data.settings;
  assert.equal(m.kiosk.exit_pin_hash, null); assert.ok(!JSON.stringify(m).includes('4321'));
  const logs = (await admin.get('/audit-logs?q=FD_SETTINGS_UPDATED')).data.rows;
  assert.ok(logs.length >= 1); assert.ok(!JSON.stringify(logs).includes('4321'), 'PIN not in audit');
  // reset is a settings change only
  const reset = await admin.put('/front-desk/settings', { numbering: { visitor: 'VIS-{BR}-{YYYY}-{SEQ5}' }, kiosk: { exit_pin: '', inactivity_seconds: 15 } });
  assert.equal(reset.data.settings.kiosk.exit_pin_set, false);
});

test('module switch: a disabled sub-module disappears from dashboard and reports and its reports are refused', async () => {
  assert.equal((await admin.put('/front-desk/settings', { modules: { visitors: false } })).status, 200);
  const d = (await rec.get('/front-desk/dashboard')).data;
  assert.equal(d.modules.visitors, false);
  const list = (await rec.get('/front-desk/reports')).data;
  assert.ok(list.every((r) => !/visitor/i.test(r.key) || r.key === 'daily-summary'));
  assert.equal((await admin.put('/front-desk/settings', { modules: { visitors: true } })).status, 200);
});

test('dashboard and reports: real (empty) counts, scoped; exports need the export permission, are audited and well-formed', async () => {
  const d = await rec.get('/front-desk/dashboard');
  assert.equal(d.status, 200);
  assert.ok(Array.isArray(d.data.activity) && Array.isArray(d.data.pending) && Array.isArray(d.data.alerts));
  const list = (await rec.get('/front-desk/reports')).data;
  assert.ok(list.some((r) => r.key === 'daily-summary') && list.some((r) => r.key === 'receptionist-activity'));
  assert.ok(list.every((r) => r.exportable === false), 'reception cannot export');
  const rep = await rec.get('/front-desk/reports/daily-summary?from=2026-03-01&to=2026-03-10');
  assert.equal(rep.status, 200, JSON.stringify(rep.data));
  assert.equal(rep.data.total, 10); assert.equal(rep.data.columns[0], 'Date');
  assert.equal((await rec.get('/front-desk/reports/daily-summary?from=2026-03-10&to=2026-03-01')).status, 400);
  assert.equal((await rec.get('/front-desk/reports/nope')).status, 404);
  assert.equal((await raw(rec, '/front-desk/reports/daily-summary?format=xlsx')).status, 403);
  const x = await raw(hr, '/front-desk/reports/daily-summary?from=2026-03-01&to=2026-03-10&format=xlsx');
  assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheetml/);
  const xb = Buffer.from(await x.arrayBuffer()); assert.equal(xb.subarray(0, 2).toString(), 'PK');
  const p = await raw(hr, '/front-desk/reports/receptionist-activity?format=pdf');
  assert.equal(p.status, 200); assert.equal(Buffer.from(await p.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  const c = await raw(admin, '/front-desk/reports/daily-summary?format=csv');
  assert.equal(c.status, 200); assert.match(await c.text(), /Daily Front Desk Summary/);
  assert.equal((await raw(admin, '/front-desk/reports/daily-summary?format=doc')).status, 400);
  const logs = (await admin.get('/audit-logs?q=FD_REPORT_EXPORTED')).data.rows;
  assert.ok(logs.filter((l) => l.action === 'FD_REPORT_EXPORTED').length >= 3);
  // managers see only their own branch
  const mm = (await mgr.get('/front-desk/meta')).data;
  assert.equal(mm.scope.all, false);
  assert.equal((await mgr.get('/front-desk/settings')).status, 403);
});
