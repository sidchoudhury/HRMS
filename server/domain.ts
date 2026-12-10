// Core HR domain logic: shifts & attendance rules, leave balances, statutory payroll, F&F.
import { all, get, run, now, uid, tx, getSetting } from './db.ts';
import type { Row } from './db.ts';
import { bad, ist, istToIso, isDate, isMonth, addDays, dow, DOW, daysBetween, monthDays, toMin, round2, rupeesInWords, audit, HttpError } from './util.ts';
import type { SessionUser } from './util.ts';
import { LEAVE_TYPES } from '../shared/collections.ts';

export const recs = (collection: string, where = '', ...p: (string | number | null)[]): Row[] =>
  all(`SELECT * FROM records WHERE collection = ? ${where}`, collection, ...p).map((r) => ({ ...r, data: JSON.parse(r.data) }));

// ───────── Attendance rules ─────────
export interface AttendanceRules { grace_minutes: number; half_day_cutoff: string; min_hours_full_day: number; allow_remote_punch: boolean }
export const DEFAULT_RULES: AttendanceRules = { grace_minutes: 15, half_day_cutoff: '13:30', min_hours_full_day: 6, allow_remote_punch: true };
export const getRules = (): AttendanceRules => ({ ...DEFAULT_RULES, ...getSetting<Partial<AttendanceRules>>('attendance_rules', {}) });

export function shiftFor(emp: Row): { name: string; start_time: string; end_time: string; grace_minutes: number | null; weekly_off: string } {
  const shifts = recs('shifts');
  const s = shifts.find((x) => x.id === emp.shift_id) ?? shifts.find((x) => x.data.is_default) ?? shifts[0];
  return s ? { weekly_off: 'Sunday', ...s.data } : { name: 'General Day Shift', start_time: '09:30', end_time: '18:30', grace_minutes: null, weekly_off: 'Sunday' };
}

export function evaluateAttendance(emp: Row, date: string, inIso: string, outIso: string | null) {
  const rules = getRules();
  const shift = shiftFor(emp);
  const inMin = toMin(ist(new Date(inIso)).time);
  const grace = shift.grace_minutes ?? rules.grace_minutes;
  const late = Math.max(0, inMin - (toMin(shift.start_time) + grace));
  const work = outIso ? Math.max(0, Math.round((Date.parse(outIso) - Date.parse(inIso)) / 60000)) : 0;
  let status = late > 0 ? 'late' : 'present';
  if (inMin > toMin(rules.half_day_cutoff)) status = 'half_day';
  if (outIso && work < rules.min_hours_full_day * 60) status = 'half_day';
  return { status, late_minutes: late, work_minutes: work };
}

export function punchIn(emp: Row, opts: { lat?: unknown; lng?: unknown; source: string }): Row {
  if (emp.status === 'exited') bad('Exited employees cannot punch attendance.');
  const { date } = ist();
  if (get('SELECT id FROM attendance WHERE employee_id = ? AND date = ?', emp.id, date)) bad('Punch-in is already recorded for today.');
  const at = now();
  const ev = evaluateAttendance(emp, date, at, null);
  const id = uid('att');
  const lat = typeof opts.lat === 'number' ? opts.lat : null;
  const lng = typeof opts.lng === 'number' ? opts.lng : null;
  run('INSERT INTO attendance (id, employee_id, date, punch_in, status, late_minutes, source, in_lat, in_lng) VALUES (?,?,?,?,?,?,?,?,?)', id, emp.id, date, at, ev.status, ev.late_minutes, opts.source, lat, lng);
  return get('SELECT * FROM attendance WHERE id = ?', id)!;
}
export function punchOut(emp: Row, opts: { lat?: unknown; lng?: unknown }): Row {
  const { date } = ist();
  const row = get('SELECT * FROM attendance WHERE employee_id = ? AND date = ?', emp.id, date);
  if (!row) bad('No punch-in found for today. Punch in first.');
  if (row!.punch_out) bad('Punch-out is already recorded for today.');
  const at = now();
  const ev = evaluateAttendance(emp, date, row!.punch_in, at);
  run('UPDATE attendance SET punch_out = ?, status = ?, work_minutes = ?, out_lat = ?, out_lng = ? WHERE id = ?', at, ev.status, ev.work_minutes,
    typeof opts.lat === 'number' ? opts.lat : null, typeof opts.lng === 'number' ? opts.lng : null, row!.id);
  return get('SELECT * FROM attendance WHERE id = ?', row!.id)!;
}
export function applyCorrection(emp: Row, date: string, inTime: string, outTime: string | null, note: string): void {
  const inIso = istToIso(date, inTime);
  const outIso = outTime ? istToIso(date, outTime) : null;
  const ev = evaluateAttendance(emp, date, inIso, outIso);
  run(`INSERT INTO attendance (id, employee_id, date, punch_in, punch_out, status, work_minutes, late_minutes, source, note) VALUES (?,?,?,?,?,?,?,?,'correction',?)
    ON CONFLICT(employee_id, date) DO UPDATE SET punch_in = excluded.punch_in, punch_out = excluded.punch_out, status = excluded.status,
    work_minutes = excluded.work_minutes, late_minutes = excluded.late_minutes, source = 'correction', note = excluded.note`,
    uid('att'), emp.id, date, inIso, outIso, ev.status, ev.work_minutes, ev.late_minutes, note);
}

// ───────── Holidays / working days ─────────
export function holidaySet(branchId: string | null): Map<string, string> {
  const m = new Map<string, string>();
  for (const h of recs('holidays')) if (!h.branch_id || h.branch_id === branchId) m.set(h.data.date, h.data.name);
  return m;
}
export function workingDays(emp: Row, from: string, to: string): string[] {
  const off = DOW.indexOf(shiftFor(emp).weekly_off);
  const hol = holidaySet(emp.branch_id);
  return daysBetween(from, to).filter((d) => dow(d) !== off && !hol.has(d));
}

// ───────── Leave balances ─────────
export function ensureBalances(employeeId: string, year: number): void {
  for (const [type, cfg] of Object.entries(LEAVE_TYPES)) run('INSERT OR IGNORE INTO leave_balances (employee_id, year, type, allotted, used) VALUES (?,?,?,?,0)', employeeId, year, type, cfg.annual);
}
export function balances(employeeId: string, year: number) {
  ensureBalances(employeeId, year);
  const pending = recs('leave-requests', "AND employee_id = ? AND status = 'pending'", employeeId).filter((r) => r.data.from_date.startsWith(String(year)));
  return all('SELECT type, allotted, used FROM leave_balances WHERE employee_id = ? AND year = ? ORDER BY type', employeeId, year).map((b) => {
    const pend = pending.filter((p) => p.data.leave_type === b.type).reduce((s, p) => s + Number(p.data.days), 0);
    return { type: b.type, label: LEAVE_TYPES[b.type]?.label ?? b.type, allotted: b.allotted, used: b.used, pending: pend, available: round2(b.allotted - b.used - pend) };
  });
}
export function prepareLeave(emp: Row, data: Row, excludeId?: string): void {
  const { from_date: from, to_date: to } = data;
  if (to < from) bad('“To” date cannot be before the “From” date.');
  if (from.slice(0, 4) !== to.slice(0, 4)) bad('A leave request cannot span two calendar years. Please raise separate requests.');
  if (data.half_day && from !== to) bad('Half-day leave must be for a single date.');
  if (from < emp.doj) bad('Leave cannot start before the date of joining.');
  const wd = workingDays(emp, from, to);
  if (wd.length === 0) bad('The selected dates contain no working days (weekly off / holidays only).');
  data.days = data.half_day ? 0.5 : wd.length;
  const clash = recs('leave-requests', "AND employee_id = ? AND status IN ('pending','approved')", emp.id)
    .find((r) => r.id !== excludeId && r.data.from_date <= to && r.data.to_date >= from);
  if (clash) bad(`These dates overlap an existing ${clash.status} leave request (${clash.data.from_date} → ${clash.data.to_date}).`);
  if (data.leave_type !== 'LOP') {
    const bal = balances(emp.id, Number(from.slice(0, 4))).find((b) => b.type === data.leave_type);
    if (!bal || bal.available < data.days) bad(`Insufficient ${data.leave_type} balance: ${bal?.available ?? 0} day(s) available, ${data.days} requested.`);
  }
}
export function deductLeave(rec: Row): void {
  const d = rec.data;
  if (d.leave_type === 'LOP') return;
  const year = Number(d.from_date.slice(0, 4));
  ensureBalances(rec.employee_id, year);
  const b = get('SELECT allotted, used FROM leave_balances WHERE employee_id = ? AND year = ? AND type = ?', rec.employee_id, year, d.leave_type)!;
  if (b.allotted - b.used < d.days) bad(`Insufficient ${d.leave_type} balance to approve (${round2(b.allotted - b.used)} day(s) left).`);
  run('UPDATE leave_balances SET used = used + ? WHERE employee_id = ? AND year = ? AND type = ?', d.days, rec.employee_id, year, d.leave_type);
  d.balance_deducted = true;
}
export function restoreLeave(rec: Row): void {
  const d = rec.data;
  if (!d.balance_deducted) return;
  run('UPDATE leave_balances SET used = MAX(0, used - ?) WHERE employee_id = ? AND year = ? AND type = ?', d.days, rec.employee_id, Number(d.from_date.slice(0, 4)), d.leave_type);
  d.balance_deducted = false;
}

// ───────── Payment evidence (manual only — the system never initiates bank transfers) ─────────
export const PAYMENT_MODES = ['Manual UTR', 'NEFT', 'RTGS', 'Cash Receipt'];
export function validatePayment(p: Row): { payment_mode: string; payment_ref: string; payment_date: string } {
  const mode = String(p.payment_mode ?? '');
  const ref = String(p.payment_ref ?? '').trim().toUpperCase();
  if (!PAYMENT_MODES.includes(mode)) bad('Select a payment mode: Manual UTR, NEFT, RTGS or Cash Receipt.');
  if (mode === 'Cash Receipt') { if (!/^[A-Z0-9\-\/]{3,30}$/.test(ref)) bad('Enter the cash receipt / voucher number (3–30 letters, digits, - or /).'); }
  else if (!/^[A-Z0-9]{10,22}$/.test(ref)) bad('Enter the bank UTR / transaction reference exactly as on the bank advice (10–22 letters and digits).');
  if (!isDate(p.payment_date) || p.payment_date > ist().date) bad('Enter a valid payment date that is not in the future.');
  return { payment_mode: mode, payment_ref: ref, payment_date: p.payment_date };
}

// ───────── Indian statutory payroll engine ─────────
export function salaryStructure(gross: number) {
  const basic = round2(gross * 0.5);
  const hra = round2(basic * 0.4);
  let rest = Math.max(0, gross - basic - hra);
  const conveyance = Math.min(1600, rest); rest -= conveyance;
  const medical = Math.min(1250, rest); rest -= medical;
  return { basic, hra, conveyance, medical, special: round2(rest) };
}
/** Odisha professional tax: nil ≤ ₹1.6L p.a.; ₹125/month up to ₹3L; above ₹3L ₹200/month (₹300 in March) */
export function professionalTax(annualGross: number, month: string): number {
  if (annualGross <= 160000) return 0;
  if (annualGross <= 300000) return 125;
  return month.endsWith('-03') ? 300 : 200;
}
/** Monthly TDS estimate under the new tax regime (FY 2025-26 slabs, ₹75,000 standard deduction, 87A rebate up to ₹12L, 4% cess) */
export function monthlyTds(annualGross: number): number {
  const taxable = Math.max(0, annualGross - 75000);
  if (taxable <= 1200000) return 0;
  const slabs: [number, number][] = [[400000, 0], [400000, 0.05], [400000, 0.1], [400000, 0.15], [400000, 0.2], [400000, 0.25], [Infinity, 0.3]];
  let left = taxable, tax = 0;
  for (const [width, rate] of slabs) { const part = Math.min(left, width); tax += part * rate; left -= part; if (left <= 0) break; }
  tax = Math.min(tax, taxable - 1200000); // marginal relief just above the rebate threshold
  return Math.round((tax * 1.04) / 12);
}

export function computePayslip(emp: Row, month: string) {
  const days = monthDays(month);
  const today = ist().date;
  const shift = shiftFor(emp);
  const off = DOW.indexOf(shift.weekly_off);
  const hol = holidaySet(emp.branch_id);
  const att = new Map(all('SELECT date, status FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ?', emp.id, days[0], days[days.length - 1]).map((a) => [a.date as string, a.status as string]));
  const leaves = recs('leave-requests', "AND employee_id = ? AND status = 'approved'", emp.id);
  const leaveOn = (d: string) => leaves.find((l) => l.data.from_date <= d && l.data.to_date >= d);
  const st = { month_days: days.length, present: 0, half_days: 0, paid_leave: 0, unpaid_leave: 0, holidays: 0, weekly_offs: 0, absent: 0, not_employed: 0, lop: 0, payable: 0 };
  for (const d of days) {
    if (d < emp.doj || (emp.exit_date && d > emp.exit_date)) { st.not_employed++; st.lop++; continue; }
    const a = att.get(d);
    const lv = leaveOn(d);
    if (a === 'present' || a === 'late') { st.present++; continue; }
    if (a === 'half_day') {
      st.half_days++;
      if (lv && lv.data.leave_type !== 'LOP') st.paid_leave += 0.5; else { st.lop += 0.5; st.unpaid_leave += lv ? 0.5 : 0; }
      continue;
    }
    if (dow(d) === off) { st.weekly_offs++; continue; }
    if (hol.has(d)) { st.holidays++; continue; }
    if (lv) {
      const part = lv.data.half_day ? 0.5 : 1;
      if (lv.data.leave_type === 'LOP') { st.unpaid_leave += part; st.lop += part; } else st.paid_leave += part;
      if (part === 0.5 && d < today) { st.absent += 0.5; st.lop += 0.5; }
      continue;
    }
    if (d < today) { st.absent++; st.lop++; }
  }
  st.payable = round2(st.month_days - st.lop);
  const ratio = st.payable / st.month_days;
  const gross = Number(emp.monthly_gross) || 0;
  const s = salaryStructure(gross);
  const line = (label: string, full: number) => ({ label, full: round2(full), earned: Math.round(full * ratio) });
  const earnings = [line('Basic', s.basic), line('House Rent Allowance (HRA)', s.hra), line('Conveyance Allowance', s.conveyance), line('Medical Allowance', s.medical), line('Special Allowance', s.special)];
  const allowances = recs('allowances', "AND employee_id = ? AND status = 'approved'", emp.id).filter((a) => a.data.month === month);
  for (const a of allowances) earnings.push({ label: a.data.allowance_type, full: Number(a.data.amount), earned: Math.round(Number(a.data.amount)) });
  const earnedStd = earnings.slice(0, 5).reduce((t, e) => t + e.earned, 0);
  const grossEarned = earnings.reduce((t, e) => t + e.earned, 0);
  const earnedBasic = earnings[0].earned;
  const pf = Math.round(Math.min(earnedBasic, 15000) * 0.12);
  const esiApplicable = gross > 0 && gross <= 21000;
  const esi = esiApplicable ? Math.ceil(earnedStd * 0.0075) : 0;
  const pt = grossEarned > 0 ? professionalTax(gross * 12, month) : 0;
  const tds = grossEarned > 0 ? Math.round(monthlyTds(gross * 12) * ratio) : 0;
  const deductions = [{ label: 'Provident Fund (12% of Basic, wage ceiling ₹15,000)', amount: pf }, { label: 'ESI (0.75% of Gross)', amount: esi }, { label: 'Professional Tax (Odisha)', amount: pt }, { label: 'TDS (Income Tax)', amount: tds }]
    .filter((d) => d.amount > 0 || d.label.startsWith('Provident'));
  let room = grossEarned - pf - esi - pt - tds;
  const loanEmis: { loan_id: string; amount: number }[] = [];
  for (const l of recs('loans', "AND employee_id = ? AND status = 'disbursed'", emp.id)) {
    const emi = Math.max(0, Math.min(Number(l.data.emi), Number(l.data.outstanding), room));
    if (emi > 0) { deductions.push({ label: `${l.data.loan_type} EMI`, amount: emi }); loanEmis.push({ loan_id: l.id, amount: emi }); room -= emi; }
  }
  const totalDed = deductions.reduce((t, d) => t + d.amount, 0);
  const net = Math.max(0, grossEarned - totalDed);
  const branch = get('SELECT name, code FROM branches WHERE id = ?', emp.branch_id);
  return {
    employee: { id: emp.id, code: emp.code, name: emp.name, designation: emp.designation, department: emp.department, doj: emp.doj, branch: branch?.name, branch_code: branch?.code,
      pan: emp.pan, uan: emp.uan, esi_no: emp.esi_no, bank_name: emp.bank_name, bank_account: emp.bank_account, ifsc: emp.ifsc },
    month, attendance: st, monthly_gross: gross, earnings, deductions, loan_emis: loanEmis,
    lop_amount: Math.max(0, Math.round(gross - earnedStd)), gross_earned: grossEarned, total_deductions: totalDed, net, net_words: rupeesInWords(net),
    employer: { pf: pf, esi: esiApplicable ? Math.ceil(earnedStd * 0.0325) : 0 },
  };
}

export function processPayroll(month: string, user: SessionUser): Row {
  if (!isMonth(month)) bad('Select a valid payroll month.');
  if (month > ist().month) bad('Payroll cannot be processed for a future month.');
  return tx(() => {
    let runRow = get('SELECT * FROM payroll_runs WHERE month = ?', month);
    if (runRow && ['approved', 'paid'].includes(runRow.status)) bad(`Payroll for ${month} is already ${runRow.status} and is locked.`);
    const days = monthDays(month);
    const emps = all("SELECT * FROM employees WHERE doj <= ? AND (exit_date IS NULL OR exit_date >= ?) AND monthly_gross > 0 ORDER BY code", days[days.length - 1], days[0]);
    if (emps.length === 0) bad('No employees are eligible for payroll in this month.');
    const id = runRow?.id ?? uid('run');
    if (runRow) run('DELETE FROM payslips WHERE run_id = ?', id);
    else run("INSERT INTO payroll_runs (id, month, status) VALUES (?,?, 'processed')", id, month);
    const totals = { employees: 0, gross: 0, deductions: 0, net: 0, employer_pf: 0, employer_esi: 0, lop_days: 0 };
    for (const e of emps) {
      const p = computePayslip(e, month);
      run('INSERT INTO payslips (id, run_id, employee_id, branch_id, month, data, gross, deductions, net) VALUES (?,?,?,?,?,?,?,?,?)', uid('ps'), id, e.id, e.branch_id, month, JSON.stringify(p), p.gross_earned, p.total_deductions, p.net);
      totals.employees++; totals.gross += p.gross_earned; totals.deductions += p.total_deductions; totals.net += p.net;
      totals.employer_pf += p.employer.pf; totals.employer_esi += p.employer.esi; totals.lop_days += p.attendance.lop;
    }
    run("UPDATE payroll_runs SET status = 'processed', processed_by = ?, processed_at = ?, approved_by = NULL, approved_at = NULL, remarks = NULL, totals = ? WHERE id = ?", user.id, now(), JSON.stringify(totals), id);
    audit(user, runRow ? 'PAYROLL_REPROCESSED' : 'PAYROLL_PROCESSED', 'payroll_run', id, { month, ...totals });
    runRow = get('SELECT * FROM payroll_runs WHERE id = ?', id)!;
    return runRow;
  });
}

// ───────── Full & Final settlement ─────────
export function computeFnf(emp: Row, input: Row) {
  const lwd = input.last_working_day;
  if (!isDate(lwd)) bad('Enter the last working day.');
  if (lwd < emp.doj) bad('Last working day cannot be before the date of joining.');
  const gross = Number(emp.monthly_gross) || 0;
  const s = salaryStructure(gross);
  const month = lwd.slice(0, 7);
  const mdays = monthDays(month).length;
  const paidAlready = !!get("SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND p.month = ? AND r.status IN ('approved','paid')", emp.id, month);
  const daysWorked = Number(lwd.slice(8, 10));
  const salaryDue = paidAlready ? 0 : Math.round((gross / mdays) * daysWorked);
  const year = Number(lwd.slice(0, 4));
  const el = balances(emp.id, year).find((b) => b.type === 'EL');
  const elDays = Math.max(0, el ? el.allotted - el.used : 0);
  const encash = Math.round((s.basic / 26) * elDays);
  const serviceYears = (Date.parse(lwd) - Date.parse(emp.doj)) / (365.25 * 864e5);
  const gratuityYears = serviceYears >= 4.8 ? Math.round(serviceYears) : 0;
  const gratuity = Math.round((15 / 26) * s.basic * gratuityYears);
  const resign = recs('resignations', "AND employee_id = ? AND status IN ('accepted','completed')", emp.id)[0];
  const served = resign ? Math.max(0, Math.round((Date.parse(lwd) - Date.parse(resign.data.resignation_date)) / 864e5)) : null;
  const shortfall = Math.max(0, Math.min(365, Number(input.notice_shortfall_days ?? (served == null ? 0 : Math.max(0, (emp.notice_days ?? 30) - served)))));
  const noticeRecovery = Math.round((gross / 30) * shortfall);
  const loans = recs('loans', "AND employee_id = ? AND status = 'disbursed'", emp.id).reduce((t, l) => t + Number(l.data.outstanding || 0), 0);
  const claims = [...recs('expenses', "AND employee_id = ? AND status = 'approved'", emp.id).map((e) => Number(e.data.amount)),
    ...recs('travel-claims', "AND employee_id = ? AND status = 'approved'", emp.id).map((e) => Number(e.data.total))].reduce((a, b) => a + b, 0);
  const unreturned = all("SELECT count(*) c FROM records WHERE collection = 'assets' AND employee_id = ? AND status = 'assigned'", emp.id)[0].c as number;
  const bonus = Math.max(0, Number(input.other_earnings) || 0);
  const otherDed = Math.max(0, Number(input.other_deductions) || 0);
  const earnings = [
    { label: paidAlready ? `Salary for ${month} (already paid via payroll)` : `Salary for ${daysWorked} day(s) of ${month}`, amount: salaryDue },
    { label: `Leave encashment (${elDays} EL × Basic/26)`, amount: encash },
    { label: gratuityYears ? `Gratuity (15/26 × Basic × ${gratuityYears} yrs)` : 'Gratuity (not eligible — under 5 years of service)', amount: gratuity },
    { label: 'Approved unpaid expense / travel claims', amount: Math.round(claims) },
    { label: 'Bonus / other earnings', amount: bonus },
  ];
  const deductions = [
    { label: `Notice period shortfall recovery (${shortfall} day(s))`, amount: noticeRecovery },
    { label: 'Outstanding loans / advances', amount: Math.round(loans) },
    { label: 'Other recoveries', amount: otherDed },
  ];
  const totalE = earnings.reduce((t, e) => t + e.amount, 0);
  const totalD = deductions.reduce((t, e) => t + e.amount, 0);
  return { employee_id: emp.id, last_working_day: lwd, service_years: round2(serviceYears), notice_shortfall_days: shortfall, unreturned_assets: unreturned,
    earnings, deductions, total_earnings: totalE, total_deductions: totalD, net_payable: totalE - totalD, net_words: rupeesInWords(totalE - totalD) };
}

export { HttpError, addDays };
