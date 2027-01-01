// Front Desk operations: interview check-in (synced to recruitment, no confidential data), gate pass verification and
// movement (attendance untouched, overdue alert to the manager once), material register (approval, partial returns,
// security limits, branch scope, unique numbers), reports and exports. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

async function setup(srv) {
  await srv.at('2026-03-10T09:00');
  const admin = await srv.login('admin'), hr = await srv.login('hr'), mgr = await srv.login('manager'), emp = await srv.login('employee');
  const empId = emp.user.employee_id, mgrId = mgr.user.employee_id;
  const B = (await hr.get(`/employees/${empId}`)).data.branch_id;
  const meta = (await hr.get('/meta')).data;
  const O = meta.branches.find((b) => b.id !== B).id;
  const operator = async (mode) => {
    const e = await makeEmployee(hr, { branch_id: B, department: 'Sales', designation: 'Sales Executive' });
    const c = await loginNew(srv, e);
    const r = await admin.put(`/admin/users/${c.user.id}/access`, { front_desk: true, front_desk_branches: [B], front_desk_mode: mode });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return srv.login(e.email, 'Synthetic1234');
  };
  const rec = await operator('reception');
  const sec = await operator('security');
  return { admin, hr, mgr, emp, empId, mgrId, B, O, rec, sec };
}
const notes = async (c) => (await c.get('/notifications')).data.items;

test('interview check-in: reception status synced to the candidate, visitor pass, no confidential data, no-show limits', async () => {
  const srv = await startServer();
  try {
    const { hr, mgr, mgrId, B, rec } = await setup(srv);
    const mgrName = (await hr.get(`/employees/${mgrId}`)).data.name;
    const job = (await hr.post('/job-openings', { branch_id: B, data: { title: 'Synthetic Electrician', department: 'Projects', openings: 1 } })).data;
    const cand = async (name, phone) => (await hr.post('/candidates', { branch_id: B, data: { name, job_id: job.id, phone, email: `${name.split(' ')[0].toLowerCase()}@example.test`, expected_ctc: 45678 } })).data;
    const a = await cand('Arjun Synthetic', '9876500011'), b = await cand('Bina Synthetic', '9876500022'), c = await cand('Chetan Synthetic', '9876500033');
    const sched = async (x, interviewer, time) => (await hr.post(`/recruitment/candidates/${x.id}/interviews`, { round: 'technical', date: '2026-03-10', time, interviewer })).data.data.interviews[0];
    const ia = await sched(a, mgrName.toUpperCase(), '10:00'), ib = await sched(b, 'External Panel', '11:00'), ic = await sched(c, 'External Panel', '12:00');
    assert.equal((await hr.put(`/recruitment/candidates/${b.id}/interviews/${ib.id}`, { result: 'hold', feedback: 'SECRET-FEEDBACK-XYZ' })).status, 200);

    const list = await rec.get('/front-desk/interviews');
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.equal(list.data.rows.length, 3);
    assert.equal(list.data.can_no_show, false);
    const row = list.data.rows.find((r) => r.candidate_id === a.id);
    assert.equal(row.position, 'Synthetic Electrician'); assert.equal(row.department, 'Projects'); assert.equal(row.status, 'expected');
    assert.equal(row.interviewer_employee?.id, mgrId, 'interviewer matched case-insensitively');
    const blob = JSON.stringify(list.data);
    for (const secret of ['SECRET-FEEDBACK-XYZ', '9876500011', '9876500022', 'example.test', '45678', 'hold', 'expected_ctc', 'feedback', 'result'])
      assert.ok(!blob.includes(secret), `front desk response leaks ${secret}`);

    const act = (c2, x, iv, action, body = {}) => c2.post(`/front-desk/interviews/${x.id}/${iv.id}/${action}`, body);
    assert.equal((await act(rec, b, ib, 'no_show')).status, 403, 'reception cannot mark no-show');
    let r = await act(rec, a, ia, 'arrive');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, 'arrived'); assert.ok(r.data.arrived_at);
    assert.match(r.data.pass_no, /^VIS-/); assert.match(r.data.pass_qr, /^FD:V:/); assert.equal(r.data.pass_status, 'checked_in');
    assert.equal(r.data.notified.interviewer, true);
    assert.ok(!JSON.stringify(r.data).includes('9876500011'));
    assert.ok((await notes(mgr)).some((n) => n.title === 'Your interview candidate has arrived'), 'interviewer notified');
    assert.ok((await notes(hr)).some((n) => n.title === 'Candidate arrived'), 'HR notified');
    assert.equal((await act(rec, a, ia, 'arrive')).status, 409, 'double arrival refused');
    assert.equal((await act(rec, a, ia, 'complete')).status, 409, 'cannot complete before start');

    r = await act(rec, b, ib, 'arrive');
    assert.equal(r.data.notified.interviewer, false); assert.match(r.data.notified.note, /only HR/);
    for (const step of ['wait', 'start', 'complete']) assert.equal((await act(rec, a, ia, step)).status, 200, step);
    r = await act(rec, a, ia, 'depart');
    assert.equal(r.status, 200); assert.equal(r.data.status, 'departed'); assert.equal(r.data.pass_status, 'checked_out', 'visitor pass checked out on departure');
    assert.equal((await act(rec, a, ia, 'start')).status, 409);

    // recruitment record: reception sub-object + history; stage and result unchanged
    const full = (await hr.get(`/candidates/${a.id}`)).data;
    const iv = full.data.interviews.find((x) => x.id === ia.id);
    assert.equal(iv.reception.status, 'departed'); assert.ok(iv.reception.arrived_at && iv.reception.started_at && iv.reception.completed_at && iv.reception.departed_at);
    assert.equal(iv.result, 'pending'); assert.equal(full.status, a.status);
    assert.ok(full.data.history.some((h) => h.action === 'Reception: Arrived at reception'));

    // no-show by the branch manager (allowed), dashboard and report
    r = await act(mgr, c, ic, 'no_show');
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'no_show');
    const dash = (await rec.get('/front-desk/dashboard')).data;
    assert.equal(dash.cards.interviews_today, 3); assert.equal(dash.cards.candidates_waiting, 1);
    const rep = (await hr.get('/front-desk/reports/interview-arrival?from=2026-03-10&to=2026-03-10')).data;
    assert.equal(rep.total, 3);
    assert.ok(!JSON.stringify(rep).includes('SECRET-FEEDBACK-XYZ'));
    assert.equal((await rec.get('/front-desk/interviews?status=waiting')).data.rows.length, 1);
  } finally { await srv.clean(); }
});

test('gate pass movement: verify, exit/return, invalid date and pending refused, overdue alert once, attendance untouched', async () => {
  const srv = await startServer();
  try {
    const { hr, mgr, emp, empId, rec, sec } = await setup(srv);
    const gp = async (date, over = {}) => (await emp.post('/gate-passes', { data: { visit_type: 'Customer Visit', destination: 'Synthetic Bank', date, expected_out: '10:00', expected_return: '11:00', purpose: 'Synthetic errand', movement_category: 'Bank work', ...over } })).data;
    const today = await gp('2026-03-10'), tomorrow = await gp('2026-03-11'), pending = await gp('2026-03-10', { movement_category: 'Lunch or break' });
    assert.equal(today.data.movement_category, 'Bank work');
    for (const p of [today, tomorrow]) assert.equal((await mgr.post(`/gate-passes/${p.id}/transition`, { action: 'approve', data: {} })).status, 200);
    const attBefore = (await hr.get(`/attendance?employee_id=${empId}&from=2026-03-01&to=2026-03-31`)).data;

    // pending pass: visible but no exit
    const pend = (await rec.get(`/front-desk/verify?code=${encodeURIComponent((await hr.get(`/gate-passes/${pending.id}`)).data.data.pass_no)}`)).data;
    assert.equal(pend.status, 'pending'); assert.equal(pend.valid_today, false);
    let r = await rec.post(`/front-desk/movement/${pending.id}/exit`);
    assert.equal(r.status, 409); assert.match(r.data.error, /not approved/);
    assert.equal((await rec.post(`/front-desk/movement/${tomorrow.id}/exit`)).status, 409, 'valid only on its date');

    const v = await sec.get(`/front-desk/verify?code=FD:G:${today.id}`);
    assert.equal(v.status, 200, JSON.stringify(v.data));
    assert.equal(v.data.kind, 'gate_pass'); assert.equal(v.data.valid_today, true); assert.equal(v.data.category, 'Bank work');
    assert.equal(v.data.employee.code, 'EMP005');
    assert.ok(!('monthly_gross' in v.data.employee) && !('email' in v.data.employee));
    r = await sec.post(`/front-desk/movement/${today.id}/exit`);
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'out'); assert.ok(r.data.out_at);
    assert.equal((await sec.post(`/front-desk/movement/${today.id}/exit`)).status, 409);
    const rawPass = (await hr.get(`/gate-passes/${today.id}`)).data;
    assert.equal(rawPass.status, 'out'); assert.ok(rawPass.data.exit_recorded_by); assert.ok(rawPass.data.history.some((h) => h.action === 'Exit recorded at front desk'));
    assert.equal((await rec.get('/front-desk/movement?tab=outside')).data.length, 1);

    // overdue: 11:00 + 15 min grace → alert at 11:20, exactly once
    await srv.at('2026-03-10T11:10');
    await hr.post('/front-desk/sweep');
    assert.equal((await notes(mgr)).filter((n) => n.title === 'Overdue return from gate pass').length, 0, 'not overdue within grace');
    await srv.at('2026-03-10T11:20');
    await hr.post('/front-desk/sweep'); await hr.post('/front-desk/sweep');
    assert.equal((await notes(mgr)).filter((n) => n.title === 'Overdue return from gate pass').length, 1, 'manager notified exactly once');
    assert.equal((await rec.get('/front-desk/movement?tab=overdue')).data.length, 1);
    const dash = (await rec.get('/front-desk/dashboard')).data;
    assert.equal(dash.cards.overdue_returns, 1); assert.equal(dash.cards.employees_on_gate_pass, 1); assert.equal(dash.cards.employees_on_break, 0);
    assert.ok(dash.alerts.some((a) => a.type === 'gate_pass_overdue' && a.link === '/front-desk/movement?tab=overdue'));

    r = await rec.post(`/front-desk/movement/${today.id}/return`);
    assert.equal(r.status, 200); assert.equal(r.data.status, 'returned');
    assert.equal((await rec.post(`/front-desk/movement/${today.id}/return`)).status, 409);
    const attAfter = (await hr.get(`/attendance?employee_id=${empId}&from=2026-03-01&to=2026-03-31`)).data;
    assert.deepEqual(attAfter, attBefore, 'movement never changes attendance');

    const rep = (await hr.get('/front-desk/reports/employee-movement?from=2026-03-10&to=2026-03-10')).data;
    assert.equal(rep.total, 2);
    const od = (await hr.get('/front-desk/reports/overdue-gate-pass?from=2026-03-10&to=2026-03-10')).data;
    assert.equal(od.total, 1); assert.ok(od.rows[0][10] >= 5);
    const x = await fetch(`${srv.base}/api/v1/front-desk/reports/employee-movement?from=2026-03-10&to=2026-03-10&format=xlsx`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheetml/);
    assert.equal(Buffer.from(await x.arrayBuffer()).subarray(0, 2).toString(), 'PK');
    assert.equal((await rec.get('/front-desk/reports/employee-movement?from=2026-03-10&to=2026-03-10&format=xlsx')).status, 403, 'reception cannot export');
    assert.equal((await emp.get('/front-desk/movement')).status, 403, 'employees have no desk access');
    assert.equal((await emp.get('/front-desk/my/movement')).data.length, 3);
  } finally { await srv.clean(); }
});

test('material register: outward approval (not by creator), partial returns, security limits, branch scope, unique numbers, reports', async () => {
  const srv = await startServer();
  try {
    const { admin, hr, emp, empId, B, O, rec, sec } = await setup(srv);
    const base = { branch_id: B, description: 'Synthetic multimeter set', category: 'Tools & equipment', quantity: 5, unit: 'Nos', responsible_employee_id: empId };
    // validation
    assert.equal((await rec.post('/front-desk/materials', { ...base, direction: 'out', quantity: 0 })).status, 400);
    assert.equal((await rec.post('/front-desk/materials', { ...base, direction: 'out', unit: 'Bags' })).status, 400);
    assert.equal((await rec.post('/front-desk/materials', { ...base, direction: 'out', returnable: true })).status, 400, 'expected return needed');
    assert.equal((await rec.post('/front-desk/materials', { ...base, direction: 'out', asset_id: 'rec_nope' })).status, 400);
    assert.equal((await rec.post('/front-desk/materials', { ...base, direction: 'out', branch_id: O })).status, 403, 'other branch refused');
    assert.equal((await sec.post('/front-desk/materials', { ...base, direction: 'in' })).status, 403, 'security cannot create');

    const asset = (await hr.post('/assets', { branch_id: B, data: { asset_type: 'Laptop', tag: 'AST-SYN-01', model: 'Synthetic Book' } })).data;
    // returnable outward needs approval (default rule) — created by HR, so HR cannot approve it
    let r = await hr.post('/front-desk/materials', { ...base, direction: 'out', returnable: true, expected_return: '2026-03-12', asset_id: asset.id, purpose: 'Site testing' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const m = r.data;
    assert.match(m.pass_no, /^MAT-OUT-/); assert.equal(m.status, 'pending_approval'); assert.equal(m.department, 'Sales'); assert.equal(m.asset.tag, 'AST-SYN-01');
    r = await hr.post(`/front-desk/materials/${m.id}/decision`, { decision: 'approve' });
    assert.equal(r.status, 403); assert.match(r.data.error, /another approver/);
    assert.equal((await rec.post(`/front-desk/materials/${m.id}/decision`, { decision: 'approve' })).status, 403, 'reception has no approval right');
    assert.equal((await sec.post(`/front-desk/materials/${m.id}/verify-exit`)).status, 409, 'cannot leave before approval');
    r = await admin.post(`/front-desk/materials/${m.id}/decision`, { decision: 'approve', note: 'OK for site' });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'out'); assert.equal(r.data.approval_status, 'approved');
    assert.equal((await admin.post(`/front-desk/materials/${m.id}/decision`, { decision: 'approve' })).status, 409);

    // security: verify by QR, verify exit, record returns (partial → over-return refused → full)
    const v = await sec.get(`/front-desk/verify?code=${encodeURIComponent(m.qr)}`);
    assert.equal(v.status, 200); assert.equal(v.data.kind, 'material'); assert.equal(v.data.outstanding, 5);
    assert.equal((await sec.get(`/front-desk/verify?code=${m.pass_no}`)).data.id, m.id, 'typed number resolves');
    assert.equal((await sec.post(`/front-desk/materials/${m.id}/verify-exit`)).status, 200);
    assert.equal((await sec.post(`/front-desk/materials/${m.id}/verify-exit`)).status, 409);
    assert.equal((await sec.post(`/front-desk/materials/${m.id}/cancel`, { reason: 'x' })).status, 403);
    r = await sec.post(`/front-desk/materials/${m.id}/returns`, { quantity: 2, item_condition: 'Good' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'partially_returned'); assert.equal(r.data.outstanding, 3);
    r = await sec.post(`/front-desk/materials/${m.id}/returns`, { quantity: 4 });
    assert.equal(r.status, 400); assert.match(r.data.error, /Only 3/);
    r = await rec.post(`/front-desk/materials/${m.id}/returns`, { quantity: 3 });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'returned'); assert.equal(r.data.outstanding, 0); assert.ok(r.data.actual_return_at);
    assert.equal(r.data.returns.length, 2);
    assert.equal((await rec.post(`/front-desk/materials/${m.id}/returns`, { quantity: 1 })).status, 409);

    // non-returnable outward with the default rule needs no approval and closes at once; inward opens then closes
    r = await rec.post('/front-desk/materials', { ...base, direction: 'out', quantity: 1 });
    assert.equal(r.data.status, 'closed'); assert.equal(r.data.approval_status, 'not_required');
    r = await rec.post('/front-desk/materials', { branch_id: B, direction: 'in', description: 'Synthetic cable drum', category: 'Electrical material', quantity: 2, unit: 'Roll', vendor: 'Synthetic Traders', vehicle_no: 'od02ab1234' });
    assert.equal(r.status, 201); assert.equal(r.data.status, 'open'); assert.equal(r.data.vehicle_no, 'OD02AB1234'); assert.match(r.data.pass_no, /^MAT-IN-/);
    assert.equal((await sec.post(`/front-desk/materials/${r.data.id}/close`)).status, 403);
    assert.equal((await rec.post(`/front-desk/materials/${r.data.id}/close`)).data.status, 'closed');

    // cross-branch: a pass in another branch is invisible; a report for another branch is refused
    const far = (await hr.post('/front-desk/materials', { ...base, branch_id: O, direction: 'in', responsible_employee_id: null })).data;
    assert.equal((await rec.get(`/front-desk/materials/${far.id}`)).status, 404);
    assert.equal((await rec.post(`/front-desk/materials/${far.id}/close`)).status, 404);
    assert.equal((await rec.get(`/front-desk/reports/material-inward-register?from=2026-03-10&to=2026-03-10&branch=${O}`)).status, 403);
    assert.ok(!(await rec.get('/front-desk/materials?tab=inward')).data.some((x) => x.id === far.id));

    // reminders: due tomorrow → employee once; overdue → employee + desk
    const due = (await rec.post('/front-desk/materials', { ...base, direction: 'in', returnable: true, expected_return: '2026-03-11', quantity: 1 })).data;
    assert.equal(due.status, 'open');
    await hr.post('/front-desk/sweep'); await hr.post('/front-desk/sweep');
    assert.equal((await notes(emp)).filter((n) => n.title === 'Material return due').length, 1);
    await srv.at('2026-03-12T10:00');
    await hr.post('/front-desk/sweep');
    assert.equal((await notes(emp)).filter((n) => n.title === 'Material return overdue').length, 1);
    const dash = (await rec.get('/front-desk/dashboard')).data;
    assert.equal(dash.cards.materials_pending_return, 1); assert.equal(dash.cards.materials_overdue, 1); assert.equal(dash.cards.material_approvals_pending, 0);
    assert.equal((await rec.get('/front-desk/materials?tab=pending&status=overdue')).data.length, 1);

    // concurrent creation → unique numbers
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => rec.post('/front-desk/materials', { branch_id: B, direction: 'in', description: `Synthetic parcel ${i}`, category: 'Spare parts', quantity: 1, unit: 'Box' })));
    assert.ok(many.every((x) => x.status === 201));
    assert.equal(new Set(many.map((x) => x.data.pass_no)).size, 12);

    // reports + export
    const out = (await hr.get('/front-desk/reports/material-outward-register?from=2026-03-10&to=2026-03-12')).data;
    assert.equal(out.total, 2); assert.ok(out.rows.some((row) => row.includes(m.pass_no)));
    assert.equal((await hr.get('/front-desk/reports/material-pending-returns?from=2026-03-12&to=2026-03-12')).data.total, 1);
    assert.ok((await hr.get('/front-desk/reports/material-inward-register?from=2026-03-10&to=2026-03-12')).data.total >= 15);
    const x = await fetch(`${srv.base}/api/v1/front-desk/reports/material-outward-register?from=2026-03-10&to=2026-03-12&format=xlsx`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(x.status, 200); assert.equal(Buffer.from(await x.arrayBuffer()).subarray(0, 2).toString(), 'PK');

    // employee self-service
    const mine = (await emp.get('/front-desk/my/materials')).data;
    assert.ok(mine.some((x2) => x2.id === m.id)); assert.ok(mine.every((x2) => x2.responsible?.id === empId));
    assert.equal((await emp.get('/front-desk/materials')).status, 403);
  } finally { await srv.clean(); }
});
