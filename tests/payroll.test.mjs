// Payroll reference cases. Expected figures are worked out by hand from the rule values (shown beside each case),
// not produced by the engine. They check the arithmetic against the seeded rule set only. They are not a statement that those rules are legally current:
// the rules stay "unreviewed" until a named payroll reviewer confirms them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, makeEmployee, reviewRules } from './helpers.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hrms-payroll-'));
process.env.HRMS_DATA_DIR = dir;
process.env.HRMS_TEST_CLOCK = '1';
process.env.ENABLE_DEMO_ACCOUNTS = 'false';
let db, domain, stat, clock;
before(async () => {
  db = await import('../server/db.ts');
  db.openDb();
  (await import('../server/seed.ts')).bootstrap();
  domain = await import('../server/domain.ts');
  stat = await import('../server/statutory.ts');
  clock = await import('../server/clock.ts');
  clock.setTestClock('2026-05-05T06:00:00Z');
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
function employee(gross, over = {}) {
  const id = `emp_ref${++n}`, t = db.now();
  db.run(`INSERT INTO employees (id, code, name, email, doj, branch_id, monthly_gross, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    id, `REF${n}`, `Reference ${n}`, `ref${n}@example.test`, over.doj ?? '2020-01-01', over.branch ?? 'br_bbsr01', gross, t, t);
  return db.get('SELECT * FROM employees WHERE id = ?', id);
}
function presentAllMonth(emp, month, skip = []) {
  for (const d of monthDays(month)) if (!skip.includes(d))
    db.run("INSERT INTO attendance (id, employee_id, date, status, work_minutes) VALUES (?,?,?, 'present', 540)", db.uid('att'), emp.id, d);
}
function monthDays(m) { const [y, mo] = m.split('-').map(Number); const last = new Date(Date.UTC(y, mo, 0)).getUTCDate(); return Array.from({ length: last }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`); }
const ded = (slip, start) => slip.deductions.find((d) => d.label.startsWith(start))?.amount ?? 0;

test('A: ₹30,000 fixed salary, full month, Odisha (Jul 2025)', () => {
  const e = employee(30000); presentAllMonth(e, '2025-07');
  const s = domain.computePayslip(e, '2025-07');
  // Basic 50% = 15,000; HRA 40% of basic = 6,000; conveyance 1,600; medical 1,250; special = 30,000 − 23,850 = 6,150
  assert.deepEqual(s.earnings.map((x) => x.earned), [15000, 6000, 1600, 1250, 6150]);
  assert.equal(ded(s, 'Provident'), 1800);        // 12% × min(15,000, 15,000)
  assert.equal(ded(s, 'ESI'), 0);                 // gross 30,000 > 21,000 ceiling
  assert.equal(ded(s, 'Professional'), 200);      // annual 3,60,000 > 3,00,000 → ₹200
  assert.equal(ded(s, 'TDS'), 0);                 // taxable 2,85,000 ≤ 12,00,000 → rebate
  assert.equal(s.net, 28000);
  assert.deepEqual(s.employer, { pf: 1800, esi: 0 });
});

test('B: ₹18,000 salary inside ESI coverage', () => {
  const e = employee(18000); presentAllMonth(e, '2025-07');
  const s = domain.computePayslip(e, '2025-07');
  assert.equal(ded(s, 'Provident'), 1080);        // 12% × 9,000
  assert.equal(ded(s, 'ESI'), 135);               // ceil(0.75% × 18,000)
  assert.equal(ded(s, 'Professional'), 125);      // annual 2,16,000 → ₹125
  assert.equal(s.net, 16660);
  assert.equal(s.employer.esi, 585);              // ceil(3.25% × 18,000)
});

test('C: ₹1,50,000 salary — FY 2025-26 new-regime TDS, March professional tax', () => {
  const e = employee(150000); presentAllMonth(e, '2025-07'); presentAllMonth(e, '2026-03');
  const s = domain.computePayslip(e, '2025-07');
  // taxable 18,00,000 − 75,000 = 17,25,000: 0 + 20,000 + 40,000 + 60,000 + 25,000 = 1,45,000; +4% cess = 1,50,800; ÷ 12 = 12,566.67 → 12,567
  assert.equal(ded(s, 'TDS'), 12567);
  assert.equal(ded(s, 'Provident'), 1800);        // capped at the ₹15,000 wage ceiling
  assert.equal(s.net, 150000 - 1800 - 200 - 12567);
  const mar = domain.computePayslip(e, '2026-03');
  assert.equal(ded(mar, 'Professional'), 300);    // last month of the year
});

test('D: marginal relief just above the ₹12 lakh rebate limit', () => {
  const e = employee(107500); presentAllMonth(e, '2025-07');
  // annual 12,90,000 → taxable 12,15,000; slab tax 62,250 limited to the excess 15,000; +4% = 15,600; ÷ 12 = 1,300
  assert.equal(ded(domain.computePayslip(e, '2025-07'), 'TDS'), 1300);
});

test('E: proration for one absent day and one approved unpaid-leave day', () => {
  const e = employee(31000);
  presentAllMonth(e, '2025-07', ['2025-07-10', '2025-07-11']);
  db.run("INSERT INTO records (id, collection, employee_id, branch_id, status, data, created_at, updated_at) VALUES (?, 'leave-requests', ?, ?, 'approved', ?, ?, ?)",
    db.uid('lv'), e.id, e.branch_id, JSON.stringify({ leave_type: 'LOP', from_date: '2025-07-11', to_date: '2025-07-11', days: 1 }), db.now(), db.now());
  const s = domain.computePayslip(e, '2025-07');
  assert.equal(s.attendance.absent, 1); assert.equal(s.attendance.unpaid_leave, 1); assert.equal(s.attendance.lop, 2);
  // ratio 29/31: 15,500→14,500; 6,200→5,800; 1,600→1,497; 1,250→1,169; 6,450→6,034 (each rounded to the rupee)
  assert.deepEqual(s.earnings.map((x) => x.earned), [14500, 5800, 1497, 1169, 6034]);
  assert.equal(s.gross_earned, 29000);
  assert.equal(ded(s, 'Provident'), 1740);        // 12% × 14,500
  assert.equal(s.net, 29000 - 1740 - 200);
  assert.equal(s.lop_amount, 2000);
});

test('F: mid-month joiner is paid only from the joining date', () => {
  const e = employee(31000, { doj: '2025-07-17' }); presentAllMonth(e, '2025-07', monthDays('2025-07').slice(0, 16));
  const s = domain.computePayslip(e, '2025-07');
  assert.equal(s.attendance.not_employed, 16);
  assert.equal(s.gross_earned, 7500 + 3000 + 774 + 605 + 3121); // 15/31 of each component, rounded
});

test('G: loan EMI is limited to the outstanding balance', () => {
  const e = employee(30000); presentAllMonth(e, '2025-07');
  db.run("INSERT INTO records (id, collection, employee_id, branch_id, status, data, created_at, updated_at) VALUES (?, 'loans', ?, ?, 'disbursed', ?, ?, ?)",
    db.uid('ln'), e.id, e.branch_id, JSON.stringify({ loan_type: 'Salary advance', amount: 10000, emi: 5000, outstanding: 3000 }), db.now(), db.now());
  const s = domain.computePayslip(e, '2025-07');
  assert.equal(ded(s, 'Salary advance'), 3000);
  assert.equal(s.net, 25000);
});

test('H: gratuity — eligibility threshold and ₹20 lakh ceiling', () => {
  const g = stat.ruleOn('gratuity', 'IN', '2025-06-30').params;
  assert.deepEqual(stat.gratuity(g, 200000, 20.49), { years: 20, amount: 2000000 }); // 15/26 × 2,00,000 × 20 = 23,07,692 → ceiling
  assert.deepEqual(stat.gratuity(g, 15000, 7.6), { years: 8, amount: 69231 });        // 15/26 × 15,000 × 8 = 69,230.77
  assert.deepEqual(stat.gratuity(g, 15000, 4.7), { years: 0, amount: 0 });
});

test('I: unsupported state and uncovered months are blocked, not guessed', () => {
  db.run("INSERT INTO branches (id, code, name, city, state, active) VALUES ('br_ka01', 'KA01', 'Bengaluru (synthetic)', 'Bengaluru', 'Karnataka', 1)");
  const e = employee(30000, { branch: 'br_ka01' }); presentAllMonth(e, '2025-07');
  assert.throws(() => domain.computePayslip(e, '2025-07'), (err) => err.status === 422 && /pt for Karnataka/.test(err.message));
  const o = employee(30000); presentAllMonth(o, '2025-03');
  assert.throws(() => domain.computePayslip(o, '2025-03'), (err) => err.status === 422 && /income tax for IN/.test(err.message));
  db.run("DELETE FROM attendance WHERE employee_id = ?", e.id); db.run("DELETE FROM employees WHERE id = ?", e.id);
});

test('J: a new rule version applies from its effective date only', () => {
  const user = { id: 'usr_fixture', role: 'finance' };
  const v = stat.addRuleVersion({ kind: 'pt', jurisdiction: 'Odisha', effective_from: '2026-04-01', source: 'Synthetic fixture: revised schedule for testing',
    params: { slabs: [[200000, 0], [null, 210]], special_month: '03', special_amount: 290 } }, user, (d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  assert.equal(v.status, 'unreviewed');
  assert.equal(stat.ruleOn('pt', 'Odisha', '2026-03-31').effective_to, '2026-03-31');
  assert.equal(stat.ruleOn('pt', 'Odisha', '2026-04-30').id, v.id);
  const e = employee(30000); presentAllMonth(e, '2026-03'); presentAllMonth(e, '2026-04');
  assert.equal(ded(domain.computePayslip(e, '2026-03'), 'Professional'), 300);
  assert.equal(ded(domain.computePayslip(e, '2026-04'), 'Professional'), 210);
  assert.throws(() => stat.addRuleVersion({ kind: 'pt', jurisdiction: 'Odisha', effective_from: '2026-01-01', source: 'Out of order version', params: v.params }, user, () => true), /later version/);
  assert.throws(() => stat.reviewRule(v.id, { id: 'usr_fixture', role: 'finance' }, 'checked'), /someone other than/);
  assert.throws(() => stat.addRuleVersion({ kind: 'pf', effective_from: '2026-04-01', source: 'Synthetic fixture source', params: { employee_rate: 2, employer_rate: 0.12, wage_ceiling: 15000 } }, user, () => true), /between/);
});

// ───────── API: review gate, locking, F&F overlap ─────────
test('payroll review gate, locked runs and Full & Final overlap (API)', async () => {
  const srv = await startServer();
  try {
    await srv.at('2026-02-10T10:00');
    const hr = await srv.login('hr'), fin = await srv.login('finance'), admin = await srv.login('admin'), emp = await srv.login('employee');
    const a = await makeEmployee(hr, { monthly_gross: 30000, doj: '2024-01-01' });
    const b = await makeEmployee(hr, { monthly_gross: 30000, doj: '2024-01-01' });

    assert.equal((await emp.get('/statutory-rules')).status, 403);
    assert.equal((await hr.post('/statutory-rules', { kind: 'pf', effective_from: '2026-04-01', source: 'x'.repeat(12), params: {} })).status, 403);

    // F&F for employee b with a January last working day pays January salary → b is left out of January payroll
    let r = await hr.post('/fnf', { employee_id: b.id, last_working_day: '2026-01-20' });
    assert.equal(r.status, 201, JSON.stringify(r.data));

    r = await fin.post('/payroll-runs', { month: '2026-01' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const run = r.data;
    const reg = (await fin.get(`/payroll-runs/${run.id}`)).data;
    assert.ok(reg.payslips.some((p) => p.employee_id === a.id));
    assert.ok(!reg.payslips.some((p) => p.employee_id === b.id), 'F&F employee not paid twice');
    assert.equal(reg.run.totals.settled_via_fnf, 1);

    // approval refused until every rule used has been reviewed
    r = await admin.post(`/payroll-runs/${run.id}/decision`, { action: 'approve', acknowledge_missing_punches: true });
    assert.equal(r.status, 409); assert.match(r.data.error, /Payroll review required/);
    const rule = (await fin.get('/statutory-rules')).data.find((x) => x.kind === 'pf');
    assert.equal((await fin.post(`/statutory-rules/${rule.id}/review`, { notes: '' })).status, 400, 'notes required');
    await reviewRules(fin);
    const audit = (await admin.get('/audit-logs?action=STATUTORY_RULE_REVIEWED')).data;
    assert.ok(JSON.stringify(audit).includes('STATUTORY_RULE_REVIEWED'));
    r = await admin.post(`/payroll-runs/${run.id}/decision`, { action: 'approve', acknowledge_missing_punches: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // locked: reprocess refused, payslips unchanged even after a new rule version
    const before = JSON.stringify((await fin.get(`/payroll-runs/${run.id}`)).data.payslips.map((p) => [p.employee_id, p.net]));
    assert.equal((await fin.post('/payroll-runs', { month: '2026-01' })).status, 400);
    assert.equal((await fin.post('/statutory-rules', { kind: 'pf', effective_from: '2026-01-01', source: 'Synthetic retro change attempt', params: { employee_rate: 0.1, employer_rate: 0.1, wage_ceiling: 15000 } })).status, 201);
    const afterRun = JSON.stringify((await fin.get(`/payroll-runs/${run.id}`)).data.payslips.map((p) => [p.employee_id, p.net]));
    assert.equal(afterRun, before, 'approved payslips never recalculated silently');
  } finally { await srv.clean(); }
});
