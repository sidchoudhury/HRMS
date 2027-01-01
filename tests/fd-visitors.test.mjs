// Front Desk — Visitor Management: registration, numbering, approval, check-in / out, duplicates, CRM boundary, branch scope,
// security mode masking, self-service isolation, QR verification, overstay alerts, concurrency, reports / exports and retention.
// Synthetic people only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

let srv, admin, hr, A, B, hostA, hostB, other, recep, guard, hostAEmp, hostBEmp;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let seq = 0;
const mob = () => String(9000000000 + Date.now() % 100000000 + (++seq) * 7).slice(0, 10).replace(/^./, '9');
const visitBody = (over = {}) => ({ name: 'Synthetic Visitor ' + (++seq), mobile: mob(), company: 'Synthetic Pvt Ltd', category: 'Vendor', purpose: 'Maintenance discussion', host_employee_id: hostAEmp.id, accompanying: 1, ...over });
const notes = async (c, title) => (await c.get('/notifications')).data.items.filter((n) => n.title === title);

before(async () => {
  srv = await startServer();
  await srv.at('2027-03-10T09:30');
  admin = await srv.login('admin'); hr = await srv.login('hr');
  const meta = (await admin.get('/meta')).data;
  [A, B] = [meta.branches[0].id, meta.branches[1].id];
  hostAEmp = await makeEmployee(admin, { name: 'FDV Host A', role: 'employee', branch_id: A, department: 'Operations' });
  hostBEmp = await makeEmployee(admin, { name: 'FDV Host B', role: 'employee', branch_id: B });
  const o = await makeEmployee(admin, { name: 'FDV Other Employee', role: 'employee', branch_id: A });
  const r = await makeEmployee(admin, { name: 'FDV Receptionist', role: 'employee', branch_id: A });
  const g = await makeEmployee(admin, { name: 'FDV Security Guard', role: 'employee', branch_id: A });
  hostA = await loginNew(srv, hostAEmp); hostB = await loginNew(srv, hostBEmp); other = await loginNew(srv, o);
  recep = await loginNew(srv, r); guard = await loginNew(srv, g);
  assert.equal((await admin.put(`/admin/users/${recep.user.id}/access`, { front_desk: true, front_desk_branches: [A] })).status, 200);
  assert.equal((await admin.put(`/admin/users/${guard.user.id}/access`, { front_desk: true, front_desk_branches: [A], front_desk_mode: 'security' })).status, 200);
  recep = await srv.login(r.email, 'Synthetic1234'); guard = await srv.login(g.email, 'Synthetic1234');
});
after(() => srv?.clean());

let v1;
test('reception registers a visitor: pass number format, host department and branch from the host, approval requested', async () => {
  const res = await recep.post('/front-desk/visits', visitBody({ photo: PNG }));
  assert.equal(res.status, 201, JSON.stringify(res.data));
  v1 = res.data;
  assert.match(v1.pass_no, /^VIS-[A-Z0-9]+-2027-\d{5}$/);
  assert.equal(v1.status, 'awaiting_approval');
  assert.equal(v1.department, 'Operations');
  assert.equal(v1.branch_id, A);
  assert.equal(v1.receptionist_name, 'FDV Receptionist');
  assert.equal(v1.has_photo, true);
  assert.equal((await notes(hostA, 'Visitor awaiting your approval')).length, 1);
  // returning-visitor lookup returns only name, company and visit count
  const look = await recep.get(`/front-desk/visitors/lookup?mobile=${v1.mobile}`);
  assert.equal(look.status, 200);
  assert.deepEqual(Object.keys(look.data).sort(), ['active_pass', 'company', 'found', 'name', 'visits']);
  assert.equal(look.data.active_pass, v1.pass_no);
  // cannot check in before approval
  assert.equal((await recep.post(`/front-desk/visits/${v1.id}/check-in`)).status, 409);
});

test('host approves own visitor; another employee cannot; rejection needs a reason; decided visits are final', async () => {
  assert.equal((await other.post(`/front-desk/my/visitors/${v1.id}/decision`, { decision: 'approve' })).status, 404);
  assert.equal((await other.post(`/front-desk/visits/${v1.id}/decision`, { decision: 'approve' })).status, 403);
  const ok = await hostA.post(`/front-desk/my/visitors/${v1.id}/decision`, { decision: 'approve', reason: 'Expected' });
  assert.equal(ok.status, 200); assert.equal(ok.data.status, 'approved'); assert.equal(ok.data.decision_by, 'FDV Host A');
  assert.equal((await hostA.post(`/front-desk/my/visitors/${v1.id}/decision`, { decision: 'reject', reason: 'x' })).status, 409);
  assert.ok((await notes(recep, 'Visitor approved')).length >= 1, 'desk notified of approval');
  const v2 = (await recep.post('/front-desk/visits', visitBody())).data;
  assert.equal((await hostA.post(`/front-desk/my/visitors/${v2.id}/decision`, { decision: 'reject' })).status, 400);
  const rj = await hostA.post(`/front-desk/my/visitors/${v2.id}/decision`, { decision: 'reject', reason: 'Not available today' });
  assert.equal(rj.data.status, 'rejected'); assert.equal(rj.data.decision_reason, 'Not available today');
  assert.equal((await recep.post(`/front-desk/visits/${v2.id}/check-in`)).status, 409);
  // HR (approve permission) can decide from the desk
  const v3 = (await recep.post('/front-desk/visits', visitBody())).data;
  assert.equal((await hr.post(`/front-desk/visits/${v3.id}/decision`, { decision: 'approve' })).data.status, 'approved');
});

test('check-in sets validity and notifies the host; manual check-out needs a reason; check-out by QR works; records become final', async () => {
  const ci = await recep.post(`/front-desk/visits/${v1.id}/check-in`);
  assert.equal(ci.status, 200); assert.equal(ci.data.status, 'checked_in');
  assert.equal(Date.parse(ci.data.valid_until) - Date.parse(ci.data.checked_in_at), 8 * 3600e3);
  assert.equal((await notes(hostA, 'Your visitor has arrived')).length, 1);
  assert.equal((await recep.post(`/front-desk/visits/${v1.id}/check-in`)).status, 409);
  assert.equal((await recep.post(`/front-desk/visits/${v1.id}/check-out`, {})).status, 400);
  const co = await recep.post('/front-desk/visits/check-out-by-code', { code: 'FD:V:' + ci.data.qr_token });
  assert.equal(co.status, 200); assert.equal(co.data.status, 'checked_out'); assert.ok(co.data.checked_out_at);
  assert.equal((await recep.post('/front-desk/visits/check-out-by-code', { code: v1.pass_no })).status, 409);
  assert.equal((await recep.post(`/front-desk/visits/${v1.id}/cancel`, { reason: 'x' })).status, 409);
  // only an administrator may correct a completed record, with a reason; before/after is kept
  assert.equal((await recep.post(`/front-desk/visits/${v1.id}/correct`, { fields: { company: 'X' }, reason: 'typo' })).status, 403);
  assert.equal((await admin.post(`/front-desk/visits/${v1.id}/correct`, { fields: { company: 'Synthetic Corrected Ltd' } })).status, 400);
  const fix = await admin.post(`/front-desk/visits/${v1.id}/correct`, { fields: { company: 'Synthetic Corrected Ltd' }, reason: 'Spelling' });
  assert.equal(fix.status, 200); assert.equal(fix.data.company, 'Synthetic Corrected Ltd');
  const h = fix.data.history.at(-1);
  assert.equal(h.action, 'Corrected'); assert.equal(h.before.company, 'Synthetic Pvt Ltd'); assert.equal(h.after.company, 'Synthetic Corrected Ltd');
  // returning visitor now shows one completed visit
  assert.equal((await recep.get(`/front-desk/visitors/lookup?mobile=${v1.mobile}`)).data.visits, 1);
});

test('a second active visit for the same mobile is refused with 409 naming the pass', async () => {
  const mobile = mob();
  const a = await recep.post('/front-desk/visits', visitBody({ mobile }));
  assert.equal(a.status, 201);
  const b = await recep.post('/front-desk/visits', visitBody({ mobile }));
  assert.equal(b.status, 409); assert.match(b.data.error, new RegExp(a.data.pass_no));
});

test('customer and sales visits are refused (they belong to the CRM)', async () => {
  for (const category of ['Customer', 'Sales enquiry']) {
    const r = await recep.post('/front-desk/visits', visitBody({ category }));
    assert.equal(r.status, 400); assert.match(r.data.error, /CRM/);
  }
  assert.equal((await admin.put('/front-desk/settings', { visitors: { categories: ['Vendor', 'Client meeting'] } })).status, 400);
});

test('a branch-A receptionist cannot register, see or act on branch-B visits', async () => {
  assert.equal((await recep.post('/front-desk/visits', visitBody({ host_employee_id: hostBEmp.id }))).status, 403);
  assert.equal((await recep.post('/front-desk/visits', visitBody({ branch_id: B }))).status, 403);
  const vb = await admin.post('/front-desk/visits', visitBody({ host_employee_id: hostBEmp.id }));
  assert.equal(vb.status, 201, JSON.stringify(vb.data));
  assert.equal((await recep.get(`/front-desk/visits/${vb.data.id}`)).status, 404);
  assert.equal((await recep.post(`/front-desk/visits/${vb.data.id}/check-in`)).status, 404);
  assert.equal((await recep.get(`/front-desk/verify?code=${encodeURIComponent(vb.data.pass_no)}`)).status, 404);
  assert.equal((await recep.get('/front-desk/visits?branch=' + B)).status, 403);
  const list = (await recep.get('/front-desk/visits?tab=register')).data.rows;
  assert.ok(list.length > 0 && list.every((v) => v.branch_id === A));
});

test('security mode: cannot register or approve, sees masked mobiles and no remarks, can verify and check visitors in / out', async () => {
  assert.equal((await guard.post('/front-desk/visits', visitBody())).status, 403);
  assert.equal((await guard.get(`/front-desk/visitors/lookup?mobile=${mob()}`)).status, 403);
  const v = (await recep.post('/front-desk/visits', visitBody({ remarks: 'Synthetic private remark' }))).data;
  assert.equal((await guard.post(`/front-desk/visits/${v.id}/decision`, { decision: 'approve' })).status, 403);
  await hostA.post(`/front-desk/my/visitors/${v.id}/decision`, { decision: 'approve' });
  const seen = (await guard.get(`/front-desk/visits/${v.id}`)).data;
  assert.match(seen.mobile, /^•+\d{4}$/); assert.equal(seen.remarks, null); assert.equal(seen.qr_token, undefined);
  const rows = (await guard.get('/front-desk/visits?tab=register')).data.rows;
  assert.ok(rows.every((x) => x.mobile === null || /^•+\d{4}$/.test(x.mobile)));
  const ver = await guard.get(`/front-desk/verify?code=${encodeURIComponent(v.pass_no)}`);
  assert.equal(ver.status, 200); assert.equal(ver.data.kind, 'visitor'); assert.equal(ver.data.mobile, undefined);
  assert.equal((await guard.post('/front-desk/visits/check-in-by-code', { code: v.pass_no })).data.status, 'checked_in');
  assert.equal((await guard.get('/front-desk/visits/evacuation')).status, 200);
  assert.equal((await guard.post('/front-desk/visits/check-out-by-code', { code: v.pass_no })).data.status, 'checked_out');
});

test('employees see only their own visitors; the desk list, files and other hosts are closed to them', async () => {
  assert.equal((await other.get('/front-desk/visits')).status, 403);
  assert.equal((await other.get(`/front-desk/visits/${v1.id}`)).status, 403);
  assert.equal((await other.get(`/front-desk/files/visit/${v1.id}/photo_key`)).status, 404);
  assert.deepEqual((await other.get('/front-desk/my/visitors')).data, []);
  assert.equal((await other.post(`/front-desk/my/visitors/${v1.id}/cancel`)).status, 404);
  const mine = (await hostA.get('/front-desk/my/visitors')).data;
  assert.ok(mine.length >= 3 && mine.every((v) => v.host_employee_id === hostAEmp.id));
  const photo = await fetch(srv.base + `/api/v1/front-desk/files/visit/${v1.id}/photo_key`, { headers: { authorization: 'Bearer ' + hostA.token } });
  assert.equal(photo.status, 200); assert.equal(photo.headers.get('content-type'), 'image/png');
});

test('employee pre-registration is auto-approved, notifies the desk and can be checked in by QR', async () => {
  assert.equal((await hostB.post('/front-desk/my/visitors', { name: 'Synthetic Past', mobile: mob(), category: 'Auditor', purpose: 'Audit', expected_arrival: '2027-03-01T10:00:00+05:30' })).status, 400);
  const pre = await hostA.post('/front-desk/my/visitors', { name: 'Synthetic Expected', mobile: mob(), category: 'Auditor', purpose: 'Quarterly audit', expected_arrival: '2027-03-10T11:00:00+05:30', expected_departure: '2027-03-10T12:00:00+05:30' });
  assert.equal(pre.status, 201, JSON.stringify(pre.data));
  assert.equal(pre.data.status, 'approved'); assert.equal(pre.data.source, 'pre_registered');
  assert.ok((await notes(recep, 'Expected visitor')).length >= 1);
  const exp = (await recep.get('/front-desk/visits?tab=expected')).data.rows;
  assert.ok(exp.some((v) => v.id === pre.data.id));
  const ver = await recep.get(`/front-desk/verify?code=${encodeURIComponent('FD:V:' + pre.data.qr_token)}`);
  assert.equal(ver.status, 200);
  assert.deepEqual(Object.keys(ver.data).filter((k) => ['kind', 'id', 'pass_no', 'name', 'host', 'status', 'valid', 'valid_until', 'branch'].includes(k)).sort(), ['branch', 'host', 'id', 'kind', 'name', 'pass_no', 'status', 'valid', 'valid_until']);
  assert.equal(ver.data.valid, true); assert.equal(ver.data.host, 'FDV Host A');
  assert.equal((await recep.post('/front-desk/visits/check-in-by-code', { code: 'FD:V:' + pre.data.qr_token })).data.status, 'checked_in');
  assert.equal((await recep.get('/front-desk/verify?code=FD:V:doesnotexist1234')).status, 404);
});

test('overstay: one notification to the host however often the sweep runs', async () => {
  await srv.at('2027-03-10T13:00');   // expected departure 12:00 + 30 min grace has passed
  const before = (await notes(hostA, 'Visitor overstay')).length;
  assert.equal(before, 0);
  assert.equal((await hr.post('/front-desk/sweep')).status, 200);
  assert.equal((await hr.post('/front-desk/sweep')).status, 200);
  assert.equal((await admin.post('/front-desk/sweep')).status, 200);
  assert.equal((await notes(hostA, 'Visitor overstay')).length, 1);
  assert.equal((await recep.post('/front-desk/sweep')).status, 403);
  const inside = (await recep.get('/front-desk/visits?tab=inside')).data.rows;
  assert.ok(inside.some((v) => v.overstay));
  const dash = (await recep.get('/front-desk/dashboard')).data;
  for (const k of ['visitors_today', 'visitors_inside', 'visitors_inside_headcount', 'expected_visitors', 'pending_visitor_approvals', 'overdue_visitors']) assert.equal(typeof dash.cards[k], 'number', k);
  assert.ok(dash.cards.overdue_visitors >= 1);
  assert.ok(dash.cards.visitors_inside_headcount >= dash.cards.visitors_inside);
  assert.ok(dash.alerts.some((a) => a.type === 'visitor' && a.link.startsWith('/front-desk/visitors')));
  assert.ok(dash.activity.some((a) => a.type === 'visitor' && a.at));
});

test('10 parallel registrations get 10 unique, consecutive pass numbers', async () => {
  const res = await Promise.all(Array.from({ length: 10 }, () => recep.post('/front-desk/visits', visitBody())));
  assert.ok(res.every((r) => r.status === 201), JSON.stringify(res.map((r) => r.status)));
  const nos = res.map((r) => r.data.pass_no);
  assert.equal(new Set(nos).size, 10);
  const seqs = nos.map((n) => Number(n.slice(-5))).sort((a, b) => a - b);
  assert.equal(seqs.at(-1) - seqs[0], 9);
  // an idempotency key replays the first response instead of creating a second visit
  const body = visitBody({ idempotency_key: 'synthetic-key-12345' });
  const [x, y] = [await recep.post('/front-desk/visits', body), await recep.post('/front-desk/visits', body)];
  assert.equal(x.data.id, y.data.id);
});

test('visitor reports: JSON for every report, xlsx / pdf exports for exporters, 403 for reception', async () => {
  const keys = ['visitor-register', 'visitor-category', 'visitor-employee', 'visitor-duration', 'visitors-inside', 'visitor-overstay', 'emergency-occupancy', 'receptionist-activity-visitors'];
  const list = (await admin.get('/front-desk/reports')).data.map((r) => r.key);
  for (const k of keys) {
    assert.ok(list.includes(k), k);
    const r = await admin.get(`/front-desk/reports/${k}?from=2027-03-01&to=2027-03-31`);
    assert.equal(r.status, 200, k);
    assert.ok(Array.isArray(r.data.columns) && Array.isArray(r.data.rows), k);
  }
  const reg = (await admin.get('/front-desk/reports/visitor-register?from=2027-03-01&to=2027-03-31')).data;
  assert.ok(reg.rows.length >= 15);
  const byHost = (await admin.get(`/front-desk/reports/visitor-register?from=2027-03-01&to=2027-03-31&employee=${hostBEmp.id}`)).data;
  assert.ok(byHost.rows.every((row) => row.includes('FDV Host B')));
  assert.ok((await admin.get('/front-desk/reports/visitor-overstay?from=2027-03-01&to=2027-03-31')).data.rows.length >= 1);
  // reception sees only branch A and cannot export; security sees masked mobiles
  const rr = (await recep.get('/front-desk/reports/visitor-register?from=2027-03-01&to=2027-03-31')).data;
  assert.ok(rr.rows.length < reg.rows.length);
  const sec = (await guard.get('/front-desk/reports/visitor-register?from=2027-03-01&to=2027-03-31')).data;
  const mi = sec.columns.indexOf('Mobile');
  assert.ok(sec.rows.every((row) => /^•+\d{4}$/.test(row[mi])));
  for (const [fmt, type] of [['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['pdf', 'application/pdf']]) {
    const r = await fetch(srv.base + `/api/v1/front-desk/reports/visitor-register?from=2027-03-01&to=2027-03-31&format=${fmt}`, { headers: { authorization: 'Bearer ' + admin.token } });
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), type);
    assert.ok((await r.arrayBuffer()).byteLength > 200);
    assert.equal((await recep.get(`/front-desk/reports/visitor-register?format=${fmt}`)).status, 403);
  }
});

test('stale appointments expire; retention purges photo and mobile but keeps the row', async () => {
  const stale = (await hostA.post('/front-desk/my/visitors', { name: 'Synthetic Stale', mobile: mob(), category: 'Consultant', purpose: 'Review', expected_arrival: '2027-03-11T10:00:00+05:30' })).data;
  await srv.at('2027-03-12T09:00');
  await hr.post('/front-desk/sweep');
  assert.equal((await recep.get(`/front-desk/visits/${stale.id}`)).data.status, 'expired');
  assert.equal((await admin.put('/front-desk/settings', { visitors: { retention_days: 30 } })).status, 200);
  await srv.at('2027-04-20T09:00');
  await hr.post('/front-desk/sweep');
  const v = (await admin.get(`/front-desk/visits/${v1.id}`)).data;
  assert.equal(v.retention_purged, true); assert.equal(v.has_photo, false);
  assert.match(v.mobile, /^•+\d{4}$/);
  assert.match(v.name, /^Synthetic Visitor \d+$/);   // the row and its non-personal facts are kept
  assert.equal(v.pass_no, v1.pass_no);
  assert.equal((await admin.get(`/front-desk/files/visit/${v1.id}/photo_key`)).status, 404);
  assert.ok(v.history.some((h) => /purged/i.test(h.action)));
  // the visitor can register again with the same mobile; the purged history does not match it
  assert.equal((await recep.get(`/front-desk/visitors/lookup?mobile=${v1.mobile}`)).data.found, false);
  const audit = (await admin.get('/audit-logs?q=FD_VISITOR_RETENTION_PURGED')).data.rows;
  assert.ok(audit.some((a) => a.entity_id === v1.id));
  const corr = (await admin.get('/audit-logs?q=FD_VISITOR_CORRECTED')).data.rows;
  assert.ok(corr.some((a) => a.entity_id === v1.id && /Spelling/.test(a.details)));
});

test('module switch: visitors off → endpoints refuse', async () => {
  assert.equal((await admin.put('/front-desk/settings', { modules: { visitors: false } })).status, 200);
  assert.equal((await recep.get('/front-desk/visits')).status, 403);
  assert.equal((await admin.put('/front-desk/settings', { modules: { visitors: true } })).status, 200);
});
