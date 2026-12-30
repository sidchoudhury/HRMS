// Core HR domain logic: shifts & attendance rules, leave balances, statutory payroll, F&F.
import { all, get, run, now, uid, tx, getSetting } from './db.ts';
import type { Row } from './db.ts';
import { bad, ist, isDate, isMonth, addDays, dow, DOW, daysBetween, monthDays, toMin, round2, rupeesInWords, audit, HttpError } from './util.ts';
import type { SessionUser } from './util.ts';
import { LEAVE_TYPES } from '../shared/collections.ts';
import { flagStalePunches } from './attendance.ts';
import { rulesFor, professionalTax, monthlyTds, gratuity as gratuityCalc, type RuleSet } from './statutory.ts';

export const recs = (collection: string, where = '', ...p: (string | number | null)[]): Row[] =>
  all(`SELECT * FROM records WHERE collection = ? ${where}`, collection, ...p).map((r) => ({ ...r, data: JSON.parse(r.data) }));

// ───────── Attendance rules ─────────
export interface AttendanceRules { grace_minutes: number; half_day_cutoff: string; min_hours_full_day: number; allow_remote_punch: boolean; overtime_min_minutes: number; overtime_pay_multiplier: number }
/** overtime_pay_multiplier 0 = overtime is recorded but not paid (set a policy rate, e.g. 2 under the Factories Act, before enabling) */
export const DEFAULT_RULES: AttendanceRules = { grace_minutes: 15, half_day_cutoff: '13:30', min_hours_full_day: 6, allow_remote_punch: true, overtime_min_minutes: 30, overtime_pay_multiplier: 0 };
export const getRules = (): AttendanceRules => ({ ...DEFAULT_RULES, ...getSetting<Partial<AttendanceRules>>('attendance_rules', {}) });

export function shiftFor(emp: Row): { name: string; start_time: string; end_time: string; grace_minutes: number | null; weekly_off: string } {
  const shifts = recs('shifts');
  const s = shifts.find((x) => x.id === emp.shift_id) ?? shifts.find((x) => x.data.is_default) ?? shifts[0];
  return s ? { weekly_off: 'Sunday', ...s.data } : { name: 'General Day Shift', start_time: '09:30', end_time: '18:30', grace_minutes: null, weekly_off: 'Sunday' };
}

// Punching, evaluation and corrections live in attendance.ts (scheduled shift windows, overnight shifts).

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
/** Statutory rules for an employee's payroll month, from the effective-dated rule table (blocked when none covers the month or state). */
const branchState = (emp: Row): string => (get('SELECT state FROM branches WHERE id = ?', emp.branch_id)?.state as string) || 'state not set';
export function employeeRules(emp: Row, month: string): RuleSet {
  const days = monthDays(month);
  const st = get('SELECT state FROM branches WHERE id = ?', emp.branch_id)?.state as string | undefined;
  return rulesFor(days[days.length - 1], st);
}

export function computePayslip(emp: Row, month: string) {
  const days = monthDays(month);
  const today = ist().date;
  const shift = shiftFor(emp);
  const off = DOW.indexOf(shift.weekly_off);
  const hol = holidaySet(emp.branch_id);
  // attendance belongs to its shift date, so a 31 Jan 22:00–06:00 night shift is January's even though it ends on 1 Feb
  const attRows = all('SELECT date, status, overtime_minutes, shift_start, shift_end FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ?', emp.id, days[0], days[days.length - 1]);
  const att = new Map(attRows.map((a) => [a.date as string, a.status as string]));
  const otMinutes = attRows.reduce((t, a) => t + (a.status === 'missing_punch' ? 0 : Number(a.overtime_minutes) || 0), 0);
  const missingPunch = attRows.filter((a) => a.status === 'missing_punch').length;
  const leaves = recs('leave-requests', "AND employee_id = ? AND status = 'approved'", emp.id);
  const leaveOn = (d: string) => leaves.find((l) => l.data.from_date <= d && l.data.to_date >= d);
  const st = { month_days: days.length, present: 0, half_days: 0, paid_leave: 0, unpaid_leave: 0, holidays: 0, weekly_offs: 0, absent: 0, not_employed: 0, lop: 0, payable: 0,
    missing_punch: missingPunch, overtime_minutes: otMinutes, overtime_hours: round2(otMinutes / 60) };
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
  // overtime is paid only when a policy multiplier is configured (0 = recorded, not paid); rate = gross ÷ month days ÷ scheduled shift hours
  const otMult = getRules().overtime_pay_multiplier;
  if (otMult > 0 && otMinutes > 0) {
    const sh = attRows.find((a) => a.shift_start && a.shift_end);
    const shiftHours = sh ? (Date.parse(sh.shift_end) - Date.parse(sh.shift_start)) / 3600e3 : 8;
    const amt = Math.round((gross / days.length / shiftHours) * otMult * (otMinutes / 60));
    earnings.push({ label: `Overtime (${round2(otMinutes / 60)} h × ${otMult})`, full: amt, earned: amt });
  }
  const earnedStd = earnings.slice(0, 5).reduce((t, e) => t + e.earned, 0);
  const grossEarned = earnings.reduce((t, e) => t + e.earned, 0);
  const earnedBasic = earnings[0].earned;
  const R = employeeRules(emp, month);
  const pf = Math.round(Math.min(earnedBasic, R.pf.wage_ceiling) * R.pf.employee_rate);
  const esiApplicable = gross > 0 && gross <= R.esi.gross_limit;
  const esi = esiApplicable ? Math.ceil(earnedStd * R.esi.employee_rate) : 0;
  const pt = grossEarned > 0 ? professionalTax(R.pt, gross * 12, month) : 0;
  const tds = grossEarned > 0 ? Math.round(monthlyTds(R.tax, gross * 12) * ratio) : 0;
  const pct = (r: number) => `${round2(r * 100)}%`;
  const deductions = [{ label: `Provident Fund (${pct(R.pf.employee_rate)} of Basic, wage ceiling ₹${R.pf.wage_ceiling.toLocaleString('en-IN')})`, amount: pf }, { label: `ESI (${pct(R.esi.employee_rate)} of Gross)`, amount: esi }, { label: `Professional Tax (${branchState(emp)})`, amount: pt }, { label: 'TDS (Income Tax)', amount: tds }]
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
    employer: { pf: Math.round(Math.min(earnedBasic, R.pf.wage_ceiling) * R.pf.employer_rate), esi: esiApplicable ? Math.ceil(earnedStd * R.esi.employer_rate) : 0 },
    rule_ids: R.ids, unreviewed_rules: R.unreviewed,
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
    // an employee whose Full & Final settlement already pays this month's salary is left out, so the salary is never paid twice
    const settled = new Set(recs('fnf-settlements', "AND status IN ('pending','approved','paid')").filter((f) => String(f.data.last_working_day ?? '').slice(0, 7) === month
      && Number((f.data.earnings ?? [])[0]?.amount) > 0).map((f) => f.employee_id as string));
    const awaiting = new Set(all("SELECT r.employee_id FROM onboarding_registrations r JOIN lifecycle l ON l.employee_id = r.employee_id WHERE r.status = 'created' AND l.onboarding_status != 'completed'").map((r) => r.employee_id as string));
    // every employee must be covered by statutory rules before anything is written: unsupported months and states stay blocked
    const blocked: string[] = [];
    for (const e of emps) { try { employeeRules(e, month); } catch (err) { blocked.push(`${e.code}: ${(err as Error).message}`); } }
    if (blocked.length) throw new HttpError(422, blocked.length === 1 ? blocked[0] : `${blocked.length} employees are blocked. ${blocked[0]}`);
    const id = runRow?.id ?? uid('run');
    if (runRow) run('DELETE FROM payslips WHERE run_id = ?', id);
    else run("INSERT INTO payroll_runs (id, month, status) VALUES (?,?, 'processed')", id, month);
    flagStalePunches();   // open punches that were never closed become visible “missing punch” days before pay is calculated
    const totals = { employees: 0, gross: 0, deductions: 0, net: 0, employer_pf: 0, employer_esi: 0, lop_days: 0, missing_punches: 0, overtime_hours: 0,
      settled_via_fnf: 0, awaiting_onboarding: 0, awaiting_onboarding_codes: [] as string[], rule_ids: [] as string[], unreviewed_rules: [] as string[] };
    for (const e of emps) {
      if (settled.has(e.id)) { totals.settled_via_fnf++; continue; }
      // a joiner registered through Onboarding is paid only once HR has approved the onboarding (employee activation); listed in the run totals
      if (awaiting.has(e.id)) { totals.awaiting_onboarding++; totals.awaiting_onboarding_codes.push(e.code); continue; }
      const p = computePayslip(e, month);
      run('INSERT INTO payslips (id, run_id, employee_id, branch_id, month, data, gross, deductions, net) VALUES (?,?,?,?,?,?,?,?,?)', uid('ps'), id, e.id, e.branch_id, month, JSON.stringify(p), p.gross_earned, p.total_deductions, p.net);
      totals.employees++; totals.gross += p.gross_earned; totals.deductions += p.total_deductions; totals.net += p.net;
      totals.employer_pf += p.employer.pf; totals.employer_esi += p.employer.esi; totals.lop_days += p.attendance.lop;
      totals.missing_punches += p.attendance.missing_punch;
      for (const r of p.rule_ids) if (!totals.rule_ids.includes(r)) totals.rule_ids.push(r);
      for (const r of p.unreviewed_rules) if (!totals.unreviewed_rules.includes(r)) totals.unreviewed_rules.push(r); totals.overtime_hours = round2(totals.overtime_hours + p.attendance.overtime_hours);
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
  const G = employeeRules(emp, month).gratuity;
  const { years: gratuityYears, amount: gratuity } = gratuityCalc(G, s.basic, serviceYears);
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
    { label: gratuityYears ? `Gratuity (${G.days_factor}/${G.month_days} × Basic × ${gratuityYears} yrs${gratuity >= G.ceiling ? ', statutory ceiling' : ''})` : 'Gratuity (not eligible — under 5 years of service)', amount: gratuity },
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
