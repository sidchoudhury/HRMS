// Overnight shift attendance: 22:00–06:00 in the branch time zone (Asia/Kolkata), full/short/late/overlapping shifts,
// missing punches, corrections across midnight, overtime, month boundary and payroll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew, makeShift, reviewRules } from './helpers.mjs';

let srv, hr, admin, fin, night, day, emp, me;
test.before(async () => {
  srv = await startServer();
  await srv.at('2026-01-05T10:00');
  hr = await srv.login('hr'); admin = await srv.login('admin'); fin = await srv.login('finance');
  night = await makeShift(hr, { name: 'Night 22-06', start_time: '22:00', end_time: '06:00', grace_minutes: 15, weekly_off: 'Sunday' });
  day = await makeShift(hr, { name: 'Day 09:30-18:30', start_time: '09:30', end_time: '18:30', grace_minutes: 15, weekly_off: 'Sunday' });
  emp = await makeEmployee(hr, { shift_id: night, doj: '2025-06-01', monthly_gross: 31000 });
  me = await loginNew(srv, emp);
});
test.after(() => srv?.clean());

const rows = async () => (await hr.get(`/attendance?employee_id=${emp.id}&from=2025-12-01&to=2026-03-31`)).data;
const row = async (date) => (await rows()).find((r) => r.date === date);

test('full 22:00–06:00 night shift is a full present day on its shift date', async () => {
  await srv.at('2026-01-05T21:55');
  let r = await me.post('/attendance/punch-in');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attendance.status, 'present');
  assert.equal(r.data.shift_date, '2026-01-05');
  await srv.at('2026-01-06T00:40');                    // after midnight the open shift is still "today"
  r = await me.get('/attendance/today');
  assert.equal(r.data.shift_date, '2026-01-05'); assert.ok(r.data.attendance?.punch_in && !r.data.attendance.punch_out);
  await srv.at('2026-01-06T06:02');
  r = await me.post('/attendance/punch-out');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const a = await row('2026-01-05');
  assert.equal(a.status, 'present'); assert.equal(a.work_minutes, 487); assert.equal(a.late_minutes, 0);
  assert.equal(a.shift_start, '2026-01-05T16:30:00.000Z'); assert.equal(a.shift_end, '2026-01-06T00:30:00.000Z');
  assert.equal(await row('2026-01-06'), undefined, 'no record on the punch-out calendar day');
});

test('duplicate punch-in for the same shift is refused; a punch-out with nothing open is refused', async () => {
  await srv.at('2026-01-06T06:10');
  let r = await me.post('/attendance/punch-out');
  assert.equal(r.status, 400); assert.match(r.data.error, /No open punch-in/);
  await srv.at('2026-01-06T22:00');
  assert.equal((await me.post('/attendance/punch-in')).status, 200);
  await srv.at('2026-01-06T22:20');
  r = await me.post('/attendance/punch-in');
  assert.equal(r.status, 400, 'second punch-in while open'); assert.match(r.data.error, /still punched in/);
  await srv.at('2026-01-07T06:00'); assert.equal((await me.post('/attendance/punch-out')).status, 200);
  await srv.at('2026-01-07T06:30');                    // just after the shift ended, outside every window
  r = await me.post('/attendance/punch-in');
  assert.equal(r.status, 400); assert.match(r.data.error, /opens at 18:00 on 2026-01-07/);
  await srv.at('2026-01-07T21:30');
  r = await me.post('/attendance/punch-in');
  assert.equal(r.status, 200, 'the evening shift is not blocked by the stray punch: ' + JSON.stringify(r.data));
  assert.equal(r.data.shift_date, '2026-01-07');
  await srv.at('2026-01-08T06:00'); assert.equal((await me.post('/attendance/punch-out')).status, 200);
});

test('late arrival after midnight belongs to the previous evening’s shift and is late, not a new day', async () => {
  await srv.at('2026-01-09T00:35');                    // shift of 2026-01-08 started 22:00
  const r = await me.post('/attendance/punch-in');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.shift_date, '2026-01-08');
  assert.equal(r.data.attendance.late_minutes, 140);  // 155 min after start − 15 min grace
  await srv.at('2026-01-09T06:00'); await me.post('/attendance/punch-out');
  const a = await row('2026-01-08');
  assert.equal(a.work_minutes, 325); assert.equal(a.status, 'half_day', '5 h 25 min is under the 6 h full-day minimum');
});

test('short shift is a half day; long shift records overtime (unpaid until a multiplier is set)', async () => {
  await srv.at('2026-01-09T22:00'); await me.post('/attendance/punch-in');
  await srv.at('2026-01-10T02:00'); await me.post('/attendance/punch-out');
  let a = await row('2026-01-09');
  assert.equal(a.status, 'half_day'); assert.equal(a.early_leave_minutes, 240);
  await srv.at('2026-01-10T21:50'); await me.post('/attendance/punch-in');
  await srv.at('2026-01-11T08:00'); await me.post('/attendance/punch-out');
  a = await row('2026-01-10');
  assert.equal(a.status, 'present'); assert.equal(a.overtime_minutes, 130);
});

test('a punch-in left open is flagged as a missing punch, never closed automatically; correction across midnight fixes it', async () => {
  await srv.at('2026-01-12T22:01'); assert.equal((await me.post('/attendance/punch-in')).status, 200);
  // forgot to punch out; next evening punches in again
  await srv.at('2026-01-13T21:58');
  let r = await me.post('/attendance/punch-in');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const stale = await row('2026-01-12');
  assert.equal(stale.status, 'missing_punch'); assert.equal(stale.punch_out, null, 'no invented punch-out');
  await srv.at('2026-01-14T06:00'); assert.equal((await me.post('/attendance/punch-out')).status, 200);
  assert.equal((await row('2026-01-13')).status, 'present');
  // an overnight correction (22:01 → 06:00 next morning) is accepted
  r = await me.post('/attendance-corrections', { data: { date: '2026-01-12', punch_in: '22:01', punch_out: '06:00', reason: 'Forgot to punch out' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const appr = await admin.post(`/attendance-corrections/${r.data.id}/transition`, { action: 'approve', payload: { remarks: 'ok' } });
  assert.equal(appr.status, 200, JSON.stringify(appr.data));
  const fixed = await row('2026-01-12');
  assert.equal(fixed.status, 'present'); assert.equal(fixed.work_minutes, 479); assert.equal(fixed.source, 'correction');
});

test('day shift keeps its existing rules; a correction that overlaps another session is refused and changes nothing', async () => {
  const dayEmp = await makeEmployee(hr, { shift_id: day, doj: '2025-06-01' });
  const dme = await loginNew(srv, dayEmp);
  await srv.at('2026-02-03T09:25'); assert.equal((await dme.post('/attendance/punch-in')).data.attendance.status, 'present');
  await srv.at('2026-02-03T18:40'); assert.equal((await dme.post('/attendance/punch-out')).status, 200);
  await srv.at('2026-02-04T13:45'); assert.equal((await dme.post('/attendance/punch-in')).data.attendance.status, 'half_day', 'arrival after the 13:30 cut-off');
  await srv.at('2026-02-04T18:30'); await dme.post('/attendance/punch-out');
  await srv.at('2026-02-05T10:00');
  const all = async () => (await hr.get(`/attendance?employee_id=${dayEmp.id}&from=2026-02-01&to=2026-02-28`)).data;
  const before = await all();
  const r = await dme.post('/attendance-corrections', { data: { date: '2026-02-02', punch_in: '20:00', punch_out: '10:00', reason: 'overnight stock count' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const appr = await admin.post(`/attendance-corrections/${r.data.id}/transition`, { action: 'approve', payload: { remarks: 'ok' } });
  assert.equal(appr.status, 400); assert.match(appr.data.error, /overlap/);
  assert.deepEqual(await all(), before, 'attendance unchanged');
  assert.equal((await hr.get(`/attendance-corrections/${r.data.id}`)).data.status, 'pending', 'request still pending');
});

test('month boundary, missing-punch review gate and overtime pay in payroll', async () => {
  await srv.at('2026-01-20T22:00'); assert.equal((await me.post('/attendance/punch-in')).status, 200);   // never punched out
  await srv.at('2026-01-31T21:58'); assert.equal((await me.post('/attendance/punch-in')).status, 200);   // flags the 20th
  await srv.at('2026-02-01T06:01'); assert.equal((await me.post('/attendance/punch-out')).status, 200);
  assert.equal((await row('2026-01-31')).status, 'present', '31 Jan night shift');
  assert.equal(await row('2026-02-01'), undefined, 'nothing on 1 Feb');
  assert.equal((await row('2026-01-20')).status, 'missing_punch');

  await srv.at('2026-02-02T11:00');
  let r = await fin.post('/payroll-runs', { month: '2026-01' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const runId = r.data.id;
  assert.equal(r.data.totals.missing_punches, 1);
  let slip = (await fin.get(`/payroll-runs/${runId}`)).data.payslips.find((p) => p.employee_id === emp.id);
  let full = (await fin.get(`/payslips/${slip.id}`)).data;
  assert.equal(full.data.attendance.missing_punch, 1);
  assert.ok(!full.data.earnings.some((e) => e.label.startsWith('Overtime')), 'overtime not paid while the multiplier is 0');
  assert.ok(full.data.attendance.overtime_hours >= 2.16, 'overtime recorded: ' + full.data.attendance.overtime_hours);

  // policy multiplier 2 → reprocess → overtime earning (₹31,000 ÷ 31 days ÷ 8 h × 2 × OT hours)
  const rules = (await admin.get('/settings/attendance-rules')).data;
  assert.equal((await admin.put('/settings/attendance-rules', { ...rules, overtime_pay_multiplier: 2 })).status, 200);
  r = await fin.post('/payroll-runs', { month: '2026-01' }); assert.equal(r.status, 201);
  slip = (await fin.get(`/payroll-runs/${runId}`)).data.payslips.find((p) => p.employee_id === emp.id);
  full = (await fin.get(`/payslips/${slip.id}`)).data;
  const ot = full.data.earnings.find((e) => e.label.startsWith('Overtime'));
  assert.ok(ot, 'overtime earning line');
  assert.equal(ot.earned, Math.round(31000 / 31 / 8 * 2 * (full.data.attendance.overtime_minutes / 60)));

  await reviewRules(fin);
  r = await admin.post(`/payroll-runs/${runId}/decision`, { action: 'approve' });
  assert.equal(r.status, 409, 'approval blocked until missing punches are acknowledged'); assert.match(r.data.error, /missing punch-out/);
  r = await admin.post(`/payroll-runs/${runId}/decision`, { action: 'approve', acknowledge_missing_punches: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // the approved month is locked against corrections
  r = await me.post('/attendance-corrections', { data: { date: '2026-01-20', punch_in: '22:00', punch_out: '06:00', reason: 'late fix' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /locked/);
});
