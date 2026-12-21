import test from 'node:test';
import assert from 'node:assert/strict';
import { isCalendarDate, impossibleDates } from '../shared/dates.ts';
import { startServer, makeEmployee, reviewRules } from './helpers.mjs';

test('calendar validation rejects impossible days and keeps leap days', () => {
  for (const d of ['2025-02-30', '2025-02-29', '2023-02-29', '2025-04-31', '2025-06-31', '2025-13-01', '2025-00-10', '2025-01-00', '2025-1-5', '1899-12-31', '2025-02-28T00:00'])
    assert.equal(isCalendarDate(d), false, d);
  for (const d of ['2024-02-29', '2000-02-29', '2025-02-28', '2025-12-31', '2025-01-31'])
    assert.equal(isCalendarDate(d), true, d);
  assert.equal(isCalendarDate('1900-02-29'), false, '1900 is not a leap year');
  assert.deepEqual(impossibleDates({ a: '2025-02-30', b: ['2024-02-29', { c: '2025-04-31' }], note: 'paid 2025-02-30' }), ['a', 'b[1].c']);
});

test('API: impossible dates are refused everywhere; leap days accepted; a refused payment changes nothing', async (t) => {
  const srv = await startServer();
  t.after(() => srv.clean());
  await srv.at('2026-03-15T11:00');
  const hr = await srv.login('hr'), admin = await srv.login('admin'), fin = await srv.login('finance');

  // employee master
  let r = await hr.post('/employees', { name: 'Bad Date', email: 'bad.date@example.test', doj: '2025-02-30', branch_id: (await hr.get('/meta')).data.branches[0].id, department: 'Sales', designation: 'Sales Executive', monthly_gross: 20000 });
  assert.equal(r.status, 400); assert.match(r.data.error, /does not exist/);
  const emp = await makeEmployee(hr, { doj: '2024-02-29', monthly_gross: 25000, bank_account: '123456789012', ifsc: 'HDFC0000123', bank_name: 'HDFC Bank' });
  assert.equal(emp.doj, '2024-02-29', 'leap-day joining date kept');

  // generic collection (holiday) and query strings
  r = await hr.post('/holidays', { data: { name: 'Impossible', date: '2025-04-31' } });
  assert.equal(r.status, 400);
  r = await hr.get('/attendance?from=2025-02-30&to=2025-03-05');
  assert.equal(r.status, 400);

  // payroll → approve → NEFT payment with an impossible date
  r = await fin.post('/payroll-runs', { month: '2026-02' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const runId = r.data.id;
  await reviewRules(fin);
  r = await admin.post(`/payroll-runs/${runId}/decision`, { action: 'approve' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const slip = (await fin.get(`/payroll-runs/${runId}`)).data.payslips.find((s) => s.employee_id === emp.id);
  assert.ok(slip, 'payslip for the synthetic employee');
  const before = { slip: (await fin.get(`/payroll-runs/${runId}`)).data, run: (await fin.get('/payroll-runs')).data, audit: (await admin.get('/audit-logs')).data.rows.length };
  for (const payment_date of ['2025-02-30', '2026-02-30', '2026-02-31', '2026-01-31', '2099-01-01']) {
    r = await fin.post(`/payslips/${slip.id}/pay`, { payment_mode: 'NEFT', payment_ref: 'HDFCN52026021512', payment_date });
    assert.equal(r.status, 400, `payment_date ${payment_date} must be refused: ${JSON.stringify(r.data)}`);
  }
  assert.deepEqual((await fin.get(`/payroll-runs/${runId}`)).data, before.slip, 'no payslip change after refused payments');
  assert.deepEqual((await fin.get('/payroll-runs')).data, before.run, 'no payroll status change');
  const auditAfter = (await admin.get('/audit-logs')).data.rows.filter((a) => a.action === 'SALARY_PAYMENT_RECORDED');
  assert.equal(auditAfter.length, 0, 'no payment ledger/audit entry');

  // a real date works once
  r = await fin.post(`/payslips/${slip.id}/pay`, { payment_mode: 'NEFT', payment_ref: 'HDFCN52026021512', payment_date: '2026-03-02' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
