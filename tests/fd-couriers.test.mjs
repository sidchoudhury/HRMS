// Front Desk — Courier Management. Synthetic employees and couriers only; a throwaway server with the test clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const PW = 'Synthetic1234';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let srv, admin, meta, A, B, rec, recB, sec, mgr, r1, r2, r3, r4, e1, e2, e4;

async function operator(branch, mode, name) {
  const e = await makeEmployee(admin, { name, branch_id: branch, role: 'employee', department: 'Operations' });
  const c = await loginNew(srv, e, PW);
  const r = await admin.put(`/admin/users/${c.user.id}/access`, { front_desk: true, front_desk_branches: [branch], front_desk_mode: mode });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return srv.login(e.email, PW);
}
const notes = async (c) => (await c.get('/notifications')).data.items ?? [];
const receive = (c, over = {}) => c.post('/front-desk/couriers/in', { courier_company: 'DTDC', sender_name: 'Synthetic Sender Pvt Ltd', recipient_employee_id: e1.id, package_type: 'Document', packages: 1, package_condition: 'Good', ...over });

test.before(async () => {
  srv = await startServer();
  await srv.at('2026-03-10T09:30');
  admin = await srv.login('admin');
  meta = (await admin.get('/meta')).data;
  A = meta.branches[0].id; B = meta.branches[1].id;
  const st = (await admin.get('/front-desk/settings')).data.settings;
  assert.ok(st.couriers.package_types.includes('Document'), JSON.stringify(st.couriers.package_types));
  rec = await operator(A, 'reception', 'CR Reception A');
  recB = await operator(B, 'reception', 'CR Reception B');
  sec = await operator(A, 'security', 'CR Security A');
  const m = await makeEmployee(admin, { name: 'CR Synthetic Manager', branch_id: A, role: 'manager', department: 'Sales' });
  mgr = await loginNew(srv, m, PW);
  e1 = await makeEmployee(admin, { name: 'CR Recipient One', branch_id: A, department: 'Sales', manager_id: m.id });
  e2 = await makeEmployee(admin, { name: 'CR Colleague Two', branch_id: A, department: 'Finance & Accounts' });
  const e3 = await makeEmployee(admin, { name: 'CR Branch B Person', branch_id: B, department: 'Operations' });
  e4 = await makeEmployee(admin, { name: 'CR Reminder Four', branch_id: A, department: 'Operations', manager_id: m.id });
  r1 = await loginNew(srv, e1, PW); r2 = await loginNew(srv, e2, PW); r3 = await loginNew(srv, e3, PW); r4 = await loginNew(srv, e4, PW);
});
test.after(() => srv?.clean());

let first;
test('reception records an inward courier: server number and time, department from the employee, recipient notified', async () => {
  const r = await receive(rec, { awb: 'dt 1234-5678', sender_phone: '+91 98765 43210', storage_location: 'Rack A1', photo: PNG });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  first = r.data;
  const br = meta.branches[0].code;
  assert.match(r.data.receipt_no, new RegExp(`^CIN-${br}-2026-00001$`));
  assert.equal(r.data.awb, 'DT12345678');
  assert.equal(r.data.department, 'Sales');
  assert.equal(r.data.branch_id, A);
  assert.equal(r.data.status, 'notified');
  assert.equal(r.data.received_by_name, 'CR Reception A');
  assert.ok(Math.abs(Date.parse(r.data.received_at) - Date.parse('2026-03-10T04:00:00Z')) < 120e3, r.data.received_at);
  assert.equal(r.data.otp_hash, undefined);
  const n = (await notes(r1)).find((x) => x.title === 'Courier received for you');
  assert.ok(n && n.body.includes(r.data.receipt_no), 'recipient notified');
  // photo is served to the desk and to the recipient, not to an unrelated employee
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cin/${first.id}/photo_key`, { headers: { authorization: 'Bearer ' + rec.token } })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cin/${first.id}/photo_key`, { headers: { authorization: 'Bearer ' + r1.token } })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cin/${first.id}/photo_key`, { headers: { authorization: 'Bearer ' + r2.token } })).status, 404);
  // validation: sender required, master company or "Other: …", known package type
  assert.equal((await receive(rec, { sender_name: '' })).status, 400);
  assert.equal((await receive(rec, { courier_company: 'Fake Express' })).status, 400);
  assert.equal((await receive(rec, { package_type: 'Spaceship' })).status, 400);
  const other = await receive(rec, { courier_company: 'Other: Local Runner' });
  assert.equal(other.status, 201); assert.equal(other.data.courier_company, 'Other: Local Runner');
});

test('duplicate AWB for the same provider is refused with the existing receipt; another provider may reuse it', async () => {
  const dup = await receive(rec, { awb: 'DT-12345678' });
  assert.equal(dup.status, 409);
  assert.ok(String(dup.data.error).includes(first.receipt_no), dup.data.error);
  const otherProv = await receive(rec, { awb: 'DT12345678', courier_company: 'Blue Dart' });
  assert.equal(otherProv.status, 201);
});

test('security staff only view the inward list; employees without front desk access cannot list couriers', async () => {
  const list = await sec.get('/front-desk/couriers/in');
  assert.equal(list.status, 200);
  assert.ok(list.data.some((x) => x.id === first.id));
  assert.equal(list.data.find((x) => x.id === first.id).sender_phone, null, 'no third-party phone for security');
  assert.equal((await receive(sec)).status, 403);
  assert.equal((await sec.post(`/front-desk/couriers/in/${first.id}/otp`)).status, 403);
  assert.equal((await sec.get('/front-desk/couriers/expenses')).status, 403);
  assert.equal((await r2.get('/front-desk/couriers/in')).status, 403);
  assert.equal((await r2.get(`/front-desk/couriers/in/${first.id}`)).status, 404);
  assert.equal((await mgr.post('/front-desk/couriers/in', {})).status, 403);
});

test('self acknowledgement: only the recipient; completed records are locked except an administrator correction with a reason', async () => {
  assert.equal((await r2.post(`/front-desk/my/couriers/in/${first.id}/acknowledge`)).status, 403);
  const mine = await r1.get('/front-desk/my/couriers');
  assert.equal(mine.status, 200);
  const row = mine.data.inward.find((x) => x.id === first.id);
  assert.ok(row); assert.equal(row.status, 'awaiting_collection', 'opening My couriers marks it seen');
  const ack = await r1.post(`/front-desk/my/couriers/in/${first.id}/acknowledge`);
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  assert.equal(ack.data.status, 'collected'); assert.equal(ack.data.ack_method, 'self'); assert.equal(ack.data.on_behalf_of, 0);
  assert.equal((await r1.post(`/front-desk/my/couriers/in/${first.id}/acknowledge`)).status, 409);
  assert.equal((await rec.patch(`/front-desk/couriers/in/${first.id}`, { remarks: 'changed' })).status, 409);
  assert.equal((await rec.post(`/front-desk/couriers/in/${first.id}/correct`, { reason: 'Typo in rack', changes: { storage_location: 'Rack A2' } })).status, 403);
  assert.equal((await admin.post(`/front-desk/couriers/in/${first.id}/correct`, { changes: { storage_location: 'Rack A2' } })).status, 400);
  const fix = await admin.post(`/front-desk/couriers/in/${first.id}/correct`, { reason: 'Rack number typed wrongly', changes: { storage_location: 'Rack A2' } });
  assert.equal(fix.status, 200);
  assert.equal(fix.data.storage_location, 'Rack A2');
  const h = fix.data.history.find((x) => x.kind === 'correction');
  assert.equal(h.before.storage_location, 'Rack A1'); assert.equal(h.reason, 'Rack number typed wrongly');
  const closed = await rec.post(`/front-desk/couriers/in/${first.id}/action`, { action: 'close' });
  assert.equal(closed.status, 200); assert.equal(closed.data.status, 'closed');
});

test('OTP hand-over: the code never appears in a desk response and is read from the recipient notification; 5 wrong attempts lock it', async () => {
  const p = (await receive(rec, { awb: 'OTPTEST001' })).data;
  const sent = await rec.post(`/front-desk/couriers/in/${p.id}/otp`);
  assert.equal(sent.status, 200);
  const n = (await notes(r1)).find((x) => x.title === 'Courier collection code' && x.body.includes(p.receipt_no));
  const otp = n.body.match(/is (\d{6})\./)[1];
  assert.ok(!JSON.stringify(sent.data).includes(otp));
  const detail = await rec.get(`/front-desk/couriers/in/${p.id}`);
  assert.ok(!JSON.stringify(detail.data).includes(otp)); assert.equal(detail.data.otp_hash, undefined); assert.equal(detail.data.otp_pending, true);
  const wrong = otp === '000000' ? '111111' : '000000';
  assert.equal((await rec.post(`/front-desk/couriers/in/${p.id}/collect`, { method: 'otp', otp: wrong })).status, 400);
  const ok = await rec.post(`/front-desk/couriers/in/${p.id}/collect`, { method: 'otp', otp });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.status, 'collected'); assert.equal(ok.data.ack_method, 'otp'); assert.equal(ok.data.collected_by_employee_id, e1.id);
  // attempts limit
  const q = (await receive(rec)).data;
  await rec.post(`/front-desk/couriers/in/${q.id}/otp`);
  const code = (await notes(r1)).find((x) => x.title === 'Courier collection code' && x.body.includes(q.receipt_no)).body.match(/is (\d{6})\./)[1];
  const bad = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await rec.post(`/front-desk/couriers/in/${q.id}/collect`, { method: 'otp', otp: bad })).status, 400);
  assert.equal((await rec.post(`/front-desk/couriers/in/${q.id}/collect`, { method: 'otp', otp: code })).status, 429, 'locked after 5 wrong codes');
  // expiry: a fresh code is valid for 15 minutes only
  await rec.post(`/front-desk/couriers/in/${q.id}/otp`);
  const code2 = (await notes(r1)).filter((x) => x.title === 'Courier collection code' && x.body.includes(q.receipt_no)).map((x) => x.body.match(/is (\d{6})\./)[1]);
  await srv.at('2026-03-10T09:50');
  assert.equal((await rec.post(`/front-desk/couriers/in/${q.id}/collect`, { method: 'otp', otp: code2[0] })).status, 400);
  await srv.at('2026-03-10T09:30');
});

test('signature hand-over and on-behalf collection (authorised in HRMS, or by the recipient\'s OTP)', async () => {
  const p = (await receive(rec)).data;
  // a colleague who is not authorised cannot collect with a signature
  assert.equal((await rec.post(`/front-desk/couriers/in/${p.id}/collect`, { method: 'signature', signature: PNG, collected_by_employee_id: e2.id })).status, 403);
  // recipient authorises the colleague, who then acknowledges in HRMS
  assert.equal((await r2.post(`/front-desk/my/couriers/in/${p.id}/authorise`, { employee_id: e2.id })).status, 404, 'only the recipient authorises');
  const au = await r1.post(`/front-desk/my/couriers/in/${p.id}/authorise`, { employee_id: e2.id });
  assert.equal(au.status, 200); assert.equal(au.data.authorised_employee_id, e2.id);
  assert.ok((await notes(r2)).some((x) => x.title === 'You may collect a courier'));
  assert.ok((await r2.get('/front-desk/my/couriers')).data.inward.some((x) => x.id === p.id));
  const ack = await r2.post(`/front-desk/my/couriers/in/${p.id}/acknowledge`);
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  assert.equal(ack.data.collected_by_employee_id, e2.id); assert.equal(ack.data.on_behalf_of, 1);
  assert.ok((await notes(r1)).some((x) => x.title === 'Courier collected on your behalf' && x.body.includes(p.receipt_no)));
  // signature by the recipient: stored privately
  const s = (await receive(rec)).data;
  const sg = await rec.post(`/front-desk/couriers/in/${s.id}/collect`, { method: 'signature', signature: PNG });
  assert.equal(sg.status, 200, JSON.stringify(sg.data)); assert.equal(sg.data.ack_method, 'signature'); assert.ok(sg.data.signature_key);
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cin/${s.id}/signature_key`, { headers: { authorization: 'Bearer ' + rec.token } })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cin/${s.id}/signature_key`, { headers: { authorization: 'Bearer ' + r2.token } })).status, 404);
  // on behalf via OTP: the recipient's code is their consent
  const o = (await receive(rec)).data;
  await rec.post(`/front-desk/couriers/in/${o.id}/otp`);
  const code = (await notes(r1)).find((x) => x.title === 'Courier collection code' && x.body.includes(o.receipt_no)).body.match(/is (\d{6})\./)[1];
  const ob = await rec.post(`/front-desk/couriers/in/${o.id}/collect`, { method: 'otp', otp: code, collected_by_employee_id: e2.id });
  assert.equal(ob.status, 200); assert.equal(ob.data.on_behalf_of, 1); assert.equal(ob.data.collected_by_name, 'CR Colleague Two');
  // settings restrict methods
  assert.equal((await admin.put('/front-desk/settings', { couriers: { ack_method: 'signature' } })).status, 200);
  const x = (await receive(rec)).data;
  assert.equal((await rec.post(`/front-desk/couriers/in/${x.id}/otp`)).status, 403);
  assert.equal((await r1.post(`/front-desk/my/couriers/in/${x.id}/acknowledge`)).status, 403);
  assert.equal((await admin.put('/front-desk/settings', { couriers: { ack_method: 'any', photo: 'mandatory' } })).status, 200);
  assert.equal((await receive(rec)).status, 400, 'photo mandatory');
  assert.equal((await admin.put('/front-desk/settings', { couriers: { photo: 'optional' } })).status, 200);
  await rec.post(`/front-desk/couriers/in/${x.id}/action`, { action: 'refuse', reason: 'Recipient refused at the desk' });
});

test('cross-branch access is refused and employees see only their own couriers', async () => {
  const mine = (await receive(rec, { recipient_employee_id: e2.id })).data;
  assert.equal((await recB.get(`/front-desk/couriers/in/${mine.id}`)).status, 403);
  assert.equal((await recB.post(`/front-desk/couriers/in/${mine.id}/otp`)).status, 403);
  assert.equal((await receive(recB, { branch_id: A })).status, 403);
  assert.equal((await receive(recB, { recipient_employee_id: e1.id })).status, 403, 'recipient outside branch B');
  assert.ok(!(await recB.get('/front-desk/couriers/in?status=all')).data.some((x) => x.branch_id === A));
  const r3mine = (await r3.get('/front-desk/my/couriers')).data;
  assert.equal(r3mine.inward.length, 0); assert.equal(r3mine.outward.length, 0);
  const r1mine = (await r1.get('/front-desk/my/couriers')).data;
  assert.ok(!r1mine.inward.some((x) => x.id === mine.id));
  assert.equal((await r1.get(`/front-desk/couriers/in/${mine.id}`)).status, 404);
});

let out1;
test('outward: employee request → desk dispatch → manual tracking → delivered, with notifications and a configured tracking link only', async () => {
  const body = { recipient_name: 'Synthetic Client Ltd', recipient_phone: '9876543210', address: '12 Synthetic Road, Industrial Area', city: 'Pune', state: 'Maharashtra', package_description: 'Signed agreement copy', package_type: 'Document', quantity: 1 };
  assert.equal((await r1.post('/front-desk/my/couriers/out', { ...body, pincode: '012345' })).status, 400);
  assert.equal((await r1.post('/front-desk/my/couriers/out', { ...body, pincode: '41100' })).status, 400);
  const rq = await r1.post('/front-desk/my/couriers/out', { ...body, pincode: '411001' });
  assert.equal(rq.status, 201, JSON.stringify(rq.data));
  out1 = rq.data;
  assert.match(out1.dispatch_no, new RegExp(`^COUT-${meta.branches[0].code}-2026-00001$`));
  assert.equal(out1.status, 'requested'); assert.equal(out1.department, 'Sales'); assert.equal(out1.requested_by_employee_id, e1.id);
  assert.ok((await notes(rec)).some((x) => x.title === 'Courier dispatch requested' && x.body.includes(out1.dispatch_no)));
  assert.equal((await r2.get(`/front-desk/couriers/out/${out1.id}`)).status, 404);
  assert.equal((await r1.get(`/front-desk/couriers/out/${out1.id}`)).status, 200);
  // dispatch
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/dispatch`, { courier_company: 'Blue Dart' })).status, 400, 'AWB required');
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/dispatch`, { courier_company: 'Blue Dart', awb: 'BD900001', charges: -5 })).status, 400);
  const d = await rec.post(`/front-desk/couriers/out/${out1.id}/dispatch`, { courier_company: 'Blue Dart', awb: 'BD900001', charges: 250, payment_mode: 'Cash (petty cash)', expected_delivery: '2026-03-12', weight_kg: 0.4, receipt: PNG });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.status, 'dispatched'); assert.equal(d.data.tracking_url, null, 'no template configured → no link'); assert.ok(d.data.receipt_key);
  assert.ok((await notes(r1)).some((x) => x.title === 'Your courier was dispatched' && x.body.includes('BD900001')));
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/dispatch`, { courier_company: 'Blue Dart', awb: 'BD900001' })).status, 409);
  // duplicate outward AWB
  const other = await rec.post('/front-desk/couriers/out', { ...body, pincode: '411001', requested_by_employee_id: e2.id });
  assert.equal(other.status, 201); assert.equal(other.data.status, 'ready');
  assert.equal((await rec.post(`/front-desk/couriers/out/${other.data.id}/dispatch`, { courier_company: 'Blue Dart', awb: 'BD900001' })).status, 409);
  // tracking link appears once the provider master has a template
  const st = (await admin.get('/front-desk/settings')).data.settings;
  const companies = st.couriers.companies.map((c) => (c.name === 'Blue Dart' ? { ...c, tracking_url: 'https://track.example.test/?awb={AWB}' } : c));
  assert.equal((await admin.put('/front-desk/settings', { couriers: { companies } })).status, 200);
  assert.equal((await rec.get(`/front-desk/couriers/out/${out1.id}`)).data.tracking_url, 'https://track.example.test/?awb=BD900001');
  // manual updates: a note is required for exceptions
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/update`, { status: 'delayed' })).status, 400);
  const it = await rec.post(`/front-desk/couriers/out/${out1.id}/update`, { status: 'in_transit', note: 'Courier says at Pune hub' });
  assert.equal(it.status, 200); assert.equal(it.data.status, 'in_transit');
  assert.equal((await sec.post(`/front-desk/couriers/out/${out1.id}/update`, { status: 'in_transit' })).status, 403);
  // delivery needs a real date, not future, not before dispatch
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/deliver`, {})).status, 400);
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/deliver`, { delivered_date: '2026-03-20' })).status, 400);
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/deliver`, { delivered_date: '2026-03-01' })).status, 400);
  await srv.at('2026-03-11T18:00');
  const dl = await rec.post(`/front-desk/couriers/out/${out1.id}/deliver`, { delivered_date: '2026-03-11', pod: PNG });
  assert.equal(dl.status, 200, JSON.stringify(dl.data)); assert.equal(dl.data.status, 'delivered'); assert.ok(dl.data.pod_key);
  assert.ok((await notes(r1)).some((x) => x.title === 'Your courier was delivered'));
  assert.equal((await rec.post(`/front-desk/couriers/out/${out1.id}/update`, { status: 'lost', note: 'x' })).status, 409, 'locked after delivery');
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cout/${out1.id}/pod_key`, { headers: { authorization: 'Bearer ' + r1.token } })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/v1/front-desk/files/cout/${out1.id}/pod_key`, { headers: { authorization: 'Bearer ' + r2.token } })).status, 404);
  // second dispatch (Accounts) for the expense report
  const d2 = await rec.post(`/front-desk/couriers/out/${other.data.id}/dispatch`, { courier_company: 'DTDC', awb: 'DT555', charges: 150.5, payment_mode: 'Company account (credit)', expected_delivery: '2026-03-12' });
  assert.equal(d2.status, 200, JSON.stringify(d2.data));
  // employee cancels a pending request
  const c = (await r1.post('/front-desk/my/couriers/out', { ...body, pincode: '411001' })).data;
  const cc = await r1.post(`/front-desk/my/couriers/out/${c.id}/cancel`, { reason: 'No longer needed' });
  assert.equal(cc.status, 200); assert.equal(cc.data.status, 'cancelled');
});

test('expense and provider reports total from recorded charges; exports for admin only', async () => {
  const q = 'from=2026-03-01&to=2026-03-31';
  const dep = await admin.get(`/front-desk/reports/courier-department-expense?${q}`);
  assert.equal(dep.status, 200, JSON.stringify(dep.data));
  const total = dep.data.rows.find((r) => r[0] === 'TOTAL');
  assert.equal(total[1], 2); assert.equal(total[2], 400.5);
  assert.deepEqual(dep.data.rows.find((r) => r[0] === 'Sales').slice(1, 3), [1, 250]);
  assert.deepEqual(dep.data.rows.find((r) => r[0] === 'Finance & Accounts').slice(1, 3), [1, 150.5]);
  const exp = await admin.get(`/front-desk/couriers/expenses?${q}`);
  assert.equal(exp.data.total, 400.5); assert.equal(exp.data.shipments, 2);
  const monthly = await admin.get(`/front-desk/reports/courier-monthly-cost?${q}`);
  assert.equal(monthly.data.rows[0][0], '2026-03'); assert.equal(monthly.data.rows[0][3], 400.5);
  const perf = await admin.get(`/front-desk/reports/courier-provider-performance?${q}`);
  const bd = perf.data.rows.find((r) => r[0] === 'Blue Dart');
  assert.deepEqual(bd.slice(1, 7), [1, 1, 1, 1, 100, 1], 'delivered next day, on time');
  for (const key of ['courier-inward-register', 'courier-outward-register', 'courier-uncollected', 'courier-expense']) assert.equal((await admin.get(`/front-desk/reports/${key}?${q}`)).status, 200, key);
  assert.equal((await sec.get(`/front-desk/reports/courier-expense?${q}`)).status, 403);
  for (const fmt of ['xlsx', 'pdf']) {
    const a = await fetch(`${srv.base}/api/v1/front-desk/reports/courier-inward-register?${q}&format=${fmt}`, { headers: { authorization: 'Bearer ' + admin.token } });
    assert.equal(a.status, 200, fmt); assert.ok((await a.arrayBuffer()).byteLength > 200);
    const r = await fetch(`${srv.base}/api/v1/front-desk/reports/courier-inward-register?${q}&format=${fmt}`, { headers: { authorization: 'Bearer ' + rec.token } });
    assert.equal(r.status, 403, fmt);
  }
});

test('dashboard summary comes from real rows; number lookup finds couriers', async () => {
  const dash = await admin.get(`/front-desk/dashboard?branch=${A}&date=2026-03-10`);
  assert.equal(dash.status, 200);
  const open = (await admin.get(`/front-desk/couriers/in?branch=${A}&status=open`)).data.length;
  assert.equal(dash.data.cards.awaiting_collection, open);
  const inToday = (await admin.get(`/front-desk/couriers/in?branch=${A}&status=all&from=2026-03-10&to=2026-03-10`)).data.length;
  assert.equal(dash.data.cards.inward_today, inToday);
  for (const k of ['outward_today', 'outward_pending_dispatch', 'couriers_delayed']) assert.equal(typeof dash.data.cards[k], 'number', k);
  assert.ok(dash.data.pending.every((p) => p.type !== 'courier' || p.link.startsWith('/front-desk/couriers?tab=')));
  const v = await rec.get(`/front-desk/verify?code=${encodeURIComponent(out1.dispatch_no)}`);
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.ok(JSON.stringify(v.data).includes(out1.dispatch_no));
});

test('concurrent receipts get unique numbers', async () => {
  const rs = await Promise.all(Array.from({ length: 12 }, () => receive(rec, { recipient_employee_id: e2.id })));
  assert.ok(rs.every((r) => r.status === 201), JSON.stringify(rs.map((r) => r.status)));
  const nos = rs.map((r) => r.data.receipt_no);
  assert.equal(new Set(nos).size, 12);
  // idempotency key: a double tap creates one receipt
  const k = 'idem-courier-0001';
  const [x, y] = await Promise.all([receive(rec, { idempotency_key: k }), receive(rec, { idempotency_key: k })]);
  assert.equal(x.data.id, y.data.id);
});

test('reminder sweep: each level once, escalation to the manager and desk at the last level; delayed outward alert once', async () => {
  await srv.at('2026-03-12T10:00');
  const p = (await receive(rec, { recipient_employee_id: e4.id })).data;
  const count = async () => (await notes(r4)).filter((x) => x.title === 'Courier awaiting collection' && x.body.includes(p.receipt_no)).length;
  await admin.post('/front-desk/sweep');
  assert.equal(await count(), 0);
  await srv.at('2026-03-13T10:30');   // 24.5 h
  await admin.post('/front-desk/sweep'); await admin.post('/front-desk/sweep');
  assert.equal(await count(), 1);
  await srv.at('2026-03-14T10:30');   // 48.5 h
  await admin.post('/front-desk/sweep'); await admin.post('/front-desk/sweep');
  assert.equal(await count(), 2);
  assert.ok(!(await notes(mgr)).some((x) => x.title === 'Uncollected courier in your team' && x.body.includes(p.receipt_no)));
  await srv.at('2026-03-15T10:30');   // 72.5 h
  await admin.post('/front-desk/sweep'); await admin.post('/front-desk/sweep');
  assert.equal(await count(), 3);
  assert.equal((await notes(mgr)).filter((x) => x.title === 'Uncollected courier in your team' && x.body.includes(p.receipt_no)).length, 1);
  assert.equal((await notes(rec)).filter((x) => x.title === 'Courier uncollected' && x.body.includes(p.receipt_no)).length, 1);
  await srv.at('2026-03-18T10:30');
  await admin.post('/front-desk/sweep');
  assert.equal(await count(), 3, 'no repeated spam after the last level');
  const hist = (await rec.get(`/front-desk/couriers/in/${p.id}`)).data.history.filter((x) => x.kind === 'reminder').map((x) => x.hours);
  assert.deepEqual(hist, [24, 48, 72]);
  // the DTDC dispatch (expected 2026-03-12, delay_alert_days 1) is overdue from 2026-03-14: one alert, status unchanged
  const delayed = (await notes(r2)).filter((x) => x.title === 'Courier delivery is late');
  assert.equal(delayed.length, 1);
  const od = (await rec.get('/front-desk/couriers/out?status=all')).data.find((x) => x.awb === 'DT555');
  assert.equal(od.status, 'dispatched', 'notify only: status is not changed automatically'); assert.equal(od.overdue, true);
  assert.ok((await notes(rec)).some((x) => x.title === 'Courier delivery overdue' && x.body.includes(od.dispatch_no)));
  const dash = await admin.get(`/front-desk/dashboard?branch=${A}`);
  assert.ok(dash.data.cards.couriers_delayed >= 1);
});
