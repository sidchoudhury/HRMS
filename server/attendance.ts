// Attendance engine: punches are judged against the scheduled shift window in the branch's time zone.
// A shift belongs to the date on which it is scheduled to start ("shift date"). A 22:00–06:00 shift that starts on
// 31 January is 31 January's attendance (and January's payroll), even though the punch-out happens on 1 February.
//
// Rules this module enforces:
//  • scheduled start/end timestamps are authoritative (late, early leave, overtime and status are measured against them);
//  • a punch-in is matched to the shift window it falls in (yesterday's overnight shift, today's or tomorrow's early shift);
//  • a punch-out closes the open punch-in, even when that punch-in was on the previous calendar day;
//  • only one punch-in per shift date, and no new punch-in while a recent punch-in is still open;
//  • a punch-in that was never closed is never closed automatically: it is flagged “missing punch” for a correction;
//  • corrections may cross midnight; the payroll month of a shift is the month of its shift date.
import { all, get, run, now, uid } from './db.ts';
import type { Row } from './db.ts';
import { bad, toMin, round2, addDays, audit, notifyEmployee, notifyApprovers } from './util.ts';
import { clockNow } from './clock.ts';
import { getRules, shiftFor, holidaySet } from './domain.ts';

const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const DEFAULT_TZ = 'Asia/Kolkata';
const MIN = 60_000;
/** how early before the scheduled start a punch-in is accepted for that shift */
const EARLY_IN_MIN = 240;
/** a punch-in left open longer than this after the scheduled end is “missing punch-out” and can no longer be closed by punching */
const STALE_AFTER_END_MIN = 8 * 60;
/** absolute cap on a single attendance session */
const MAX_SESSION_MIN = 20 * 60;

// ───────── time-zone helpers (Intl, no dependencies) ─────────
function partsIn(tz: string, t: Date): { date: string; time: string } {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** local wall-clock date + HH:MM in a time zone → the instant */
export function zonedTime(date: string, time: string, tz: string): Date {
  const guess = Date.parse(`${date}T${time}:00.000Z`);
  // offset = local − UTC at the guessed instant; two passes settle DST edges
  let t = guess;
  for (let i = 0; i < 2; i++) {
    const p = partsIn(tz, new Date(t));
    const asUtc = Date.parse(`${p.date}T${p.time}:00.000Z`);
    t = guess - (asUtc - t);
  }
  return new Date(t);
}
export const localDate = (t: Date, tz: string): string => partsIn(tz, t).date;
export const localTime = (t: Date, tz: string): string => partsIn(tz, t).time;

export function branchTz(emp: Row): string {
  const tz = get('SELECT timezone FROM branches WHERE id = ?', emp.branch_id)?.timezone || DEFAULT_TZ;
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } catch { return DEFAULT_TZ; }
}

// ───────── shift windows ─────────
export interface ShiftWindow { date: string; start: Date; end: Date; overnight: boolean; length_min: number; grace: number; name: string; start_time: string; end_time: string; tz: string }
export function shiftWindow(emp: Row, shiftDate: string): ShiftWindow {
  const s = shiftFor(emp), rules = getRules(), tz = branchTz(emp);
  const overnight = toMin(s.end_time) <= toMin(s.start_time);
  const start = zonedTime(shiftDate, s.start_time, tz);
  const end = zonedTime(overnight ? addDays(shiftDate, 1) : shiftDate, s.end_time, tz);
  return { date: shiftDate, start, end, overnight, length_min: Math.round((end.getTime() - start.getTime()) / MIN), grace: s.grace_minutes ?? rules.grace_minutes, name: s.name, start_time: s.start_time, end_time: s.end_time, tz };
}
/** the shift a punch-in at `t` belongs to: the window [start − 4 h, end) that contains it, nearest start first */
export function shiftDateForPunch(emp: Row, t: Date): string {
  const tz = branchTz(emp);
  const d = localDate(t, tz);
  const candidates = [addDays(d, -1), d, addDays(d, 1)].map((x) => shiftWindow(emp, x))
    .filter((w) => t.getTime() >= w.start.getTime() - EARLY_IN_MIN * MIN && t.getTime() < w.end.getTime())
    .sort((a, b) => Math.abs(t.getTime() - a.start.getTime()) - Math.abs(t.getTime() - b.start.getTime()));
  return candidates[0]?.date ?? d;   // outside every window: the local calendar date (see punchIn for when that is allowed)
}
/** true when `t` falls inside a scheduled shift window (from 4 h before the start until the end) */
function inAnyWindow(emp: Row, t: Date): boolean {
  const d = localDate(t, branchTz(emp));
  return [addDays(d, -1), d, addDays(d, 1)].map((x) => shiftWindow(emp, x)).some((w) => t.getTime() >= w.start.getTime() - EARLY_IN_MIN * MIN && t.getTime() < w.end.getTime());
}
function nextWindowOpens(emp: Row, t: Date): Date {
  const d = localDate(t, branchTz(emp));
  return [d, addDays(d, 1), addDays(d, 2)].map((x) => new Date(shiftWindow(emp, x).start.getTime() - EARLY_IN_MIN * MIN)).find((o) => o.getTime() > t.getTime())!;
}

/** minutes after the scheduled start beyond which arrival counts as a half day */
function halfDayLateMin(w: ShiftWindow): number {
  const cutoff = toMin(getRules().half_day_cutoff) - toMin(w.start_time);
  return !w.overnight && cutoff > 0 ? cutoff : 240;   // day shifts keep the configured clock cutoff (13:30 for a 09:30 start)
}

export function evaluate(emp: Row, shiftDate: string, inIso: string, outIso: string | null) {
  const w = shiftWindow(emp, shiftDate), rules = getRules();
  const tin = Date.parse(inIso), tout = outIso ? Date.parse(outIso) : null;
  const sinceStart = Math.round((tin - w.start.getTime()) / MIN);
  const late = Math.max(0, sinceStart - w.grace);
  const work = tout != null ? Math.max(0, Math.round((tout - tin) / MIN)) : 0;
  const early = tout != null ? Math.max(0, Math.round((w.end.getTime() - tout) / MIN)) : 0;
  const otRaw = tout != null ? Math.max(0, work - w.length_min) : 0;
  const overtime = otRaw >= (rules.overtime_min_minutes ?? 30) ? otRaw : 0;
  let status = late > 0 ? 'late' : 'present';
  if (sinceStart > halfDayLateMin(w)) status = 'half_day';
  if (tout != null && work < rules.min_hours_full_day * 60) status = 'half_day';
  return { status, late_minutes: late, work_minutes: work, early_leave_minutes: early, overtime_minutes: overtime, shift_start: w.start.toISOString(), shift_end: w.end.toISOString() };
}

const openPunch = (employeeId: string): Row | undefined =>
  get('SELECT * FROM attendance WHERE employee_id = ? AND punch_in IS NOT NULL AND punch_out IS NULL ORDER BY punch_in DESC LIMIT 1', employeeId);

function isStale(emp: Row, row: Row, t: Date): boolean {
  const end = row.shift_end ? Date.parse(row.shift_end) : shiftWindow(emp, row.date).end.getTime();
  return t.getTime() > end + STALE_AFTER_END_MIN * MIN || t.getTime() - Date.parse(row.punch_in) > MAX_SESSION_MIN * MIN;
}
/** visible, explicit flag — the punch-in stays open (no invented punch-out) until a correction is approved */
function flagMissing(emp: Row, row: Row): void {
  if (row.status === 'missing_punch') return;
  run("UPDATE attendance SET status = 'missing_punch', note = TRIM(COALESCE(note, '') || ' Missing punch-out: request an attendance correction.') WHERE id = ?", row.id);
  audit(null, 'MISSING_PUNCH_FLAGGED', 'attendance', row.id, { employee: emp.code, shift_date: row.date, punch_in: row.punch_in }, { branch: emp.branch_id });
  notifyEmployee(emp.id, 'Missing punch-out', `Your punch-in for ${row.date} has no punch-out. Please request an attendance correction.`, '/attendance');
  notifyApprovers('attendance', emp.branch_id, '-', 'Missing punch-out', `${emp.name} (${emp.code}) has no punch-out for ${row.date}.`, '/attendance', undefined, emp.id);
}

/** flag every stale open punch (start-up housekeeping and before payroll); never closes them */
export function flagStalePunches(): number {
  let n = 0;
  for (const row of all("SELECT a.*, e.code, e.name, e.branch_id, e.shift_id, e.id AS emp_id FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.punch_in IS NOT NULL AND a.punch_out IS NULL AND a.status != 'missing_punch'")) {
    const emp = get('SELECT * FROM employees WHERE id = ?', row.emp_id)!;
    if (isStale(emp, row, clockNow())) { flagMissing(emp, row); n++; }
  }
  return n;
}

export function punchIn(emp: Row, opts: { lat?: unknown; lng?: unknown; source: string }): Row {
  if (emp.status === 'exited') bad('Exited employees cannot punch attendance.');
  const t = clockNow();
  const open = openPunch(emp.id);
  if (open) {
    if (!isStale(emp, open, t)) bad(`You are still punched in since ${localTime(new Date(open.punch_in), branchTz(emp))} (shift of ${open.date}). Punch out first.`);
    flagMissing(emp, open);
  }
  const date = shiftDateForPunch(emp, t);
  if (shiftWindow(emp, date).overnight && !inAnyWindow(emp, t)) {
    // overnight shifts only (a day shift's date is never ambiguous, so day-shift punching is unchanged):
    // outside the shift a punch is allowed only as extra-day work on a weekly off or holiday, so a stray punch cannot take over the next shift's date
    const off = DOW_NAMES[new Date(date + 'T00:00:00Z').getUTCDay()] === shiftFor(emp).weekly_off || holidaySet(emp.branch_id).has(date);
    if (!off) {
      const o = nextWindowOpens(emp, t), tz = branchTz(emp);
      bad(`Punch-in for your ${shiftFor(emp).start_time}–${shiftFor(emp).end_time} shift opens at ${localTime(o, tz)} on ${localDate(o, tz)}. If you are working outside your shift, ask HR to change your shift or record a correction.`);
    }
  }
  const existing = get('SELECT * FROM attendance WHERE employee_id = ? AND date = ?', emp.id, date);
  if (existing?.punch_in) bad(`Punch-in is already recorded for your shift of ${date}.`);
  const at = t.toISOString();
  const ev = evaluate(emp, date, at, null);
  const lat = typeof opts.lat === 'number' ? opts.lat : null, lng = typeof opts.lng === 'number' ? opts.lng : null;
  const id = existing?.id ?? uid('att');
  if (existing) run('UPDATE attendance SET punch_in = ?, status = ?, late_minutes = ?, source = ?, in_lat = ?, in_lng = ?, shift_start = ?, shift_end = ? WHERE id = ?', at, ev.status, ev.late_minutes, opts.source, lat, lng, ev.shift_start, ev.shift_end, id);
  else run('INSERT INTO attendance (id, employee_id, date, punch_in, status, late_minutes, source, in_lat, in_lng, shift_start, shift_end) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, emp.id, date, at, ev.status, ev.late_minutes, opts.source, lat, lng, ev.shift_start, ev.shift_end);
  return get('SELECT * FROM attendance WHERE id = ?', id)!;
}

export function punchOut(emp: Row, opts: { lat?: unknown; lng?: unknown }): Row {
  const t = clockNow();
  const open = openPunch(emp.id);
  if (!open) bad('No open punch-in found. Punch in first, or request an attendance correction for a missed punch-in.');
  if (open!.status === 'missing_punch' || isStale(emp, open!, t)) {
    flagMissing(emp, open!);
    bad(`Your punch-in for ${open!.date} has no punch-out and is too old to close now. Please request an attendance correction.`);
  }
  const at = t.toISOString();
  const ev = evaluate(emp, open!.date, open!.punch_in, at);
  run('UPDATE attendance SET punch_out = ?, status = ?, work_minutes = ?, late_minutes = ?, early_leave_minutes = ?, overtime_minutes = ?, shift_start = ?, shift_end = ?, out_lat = ?, out_lng = ? WHERE id = ?',
    at, ev.status, ev.work_minutes, ev.late_minutes, ev.early_leave_minutes, ev.overtime_minutes, ev.shift_start, ev.shift_end,
    typeof opts.lat === 'number' ? opts.lat : null, typeof opts.lng === 'number' ? opts.lng : null, open!.id);
  return get('SELECT * FROM attendance WHERE id = ?', open!.id)!;
}

/** wall-clock times of a correction → instants. For an overnight shift, times well before the start belong to the next morning. */
export function correctionInstants(emp: Row, shiftDate: string, inTime: string, outTime: string | null): { inIso: string; outIso: string | null } {
  const w = shiftWindow(emp, shiftDate);
  const nextDay = (time: string) => w.overnight && toMin(time) < toMin(w.start_time) - 6 * 60;
  const tin = zonedTime(nextDay(inTime) ? addDays(shiftDate, 1) : shiftDate, inTime, w.tz);
  let tout: Date | null = null;
  if (outTime) {
    tout = zonedTime(shiftDate, outTime, w.tz);
    while (tout.getTime() <= tin.getTime()) tout = new Date(tout.getTime() + 864e5);
  }
  if (tout && tout.getTime() - tin.getTime() > MAX_SESSION_MIN * MIN) bad('A corrected attendance session cannot be longer than 20 hours.');
  return { inIso: tin.toISOString(), outIso: tout ? tout.toISOString() : null };
}

export function applyCorrection(emp: Row, date: string, inTime: string, outTime: string | null, note: string): void {
  const { inIso, outIso } = correctionInstants(emp, date, inTime, outTime);
  // a correction that overlaps another recorded session would double-count hours
  const overlap = get('SELECT date FROM attendance WHERE employee_id = ? AND date != ? AND punch_in < ? AND COALESCE(punch_out, punch_in) > ?', emp.id, date, outIso ?? inIso, inIso);
  if (overlap) bad(`The corrected times overlap the attendance recorded for ${overlap.date}.`);
  const ev = evaluate(emp, date, inIso, outIso);
  const status = outIso ? ev.status : 'missing_punch';
  run(`INSERT INTO attendance (id, employee_id, date, punch_in, punch_out, status, work_minutes, late_minutes, early_leave_minutes, overtime_minutes, shift_start, shift_end, source, note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'correction',?)
    ON CONFLICT(employee_id, date) DO UPDATE SET punch_in = excluded.punch_in, punch_out = excluded.punch_out, status = excluded.status, work_minutes = excluded.work_minutes,
    late_minutes = excluded.late_minutes, early_leave_minutes = excluded.early_leave_minutes, overtime_minutes = excluded.overtime_minutes,
    shift_start = excluded.shift_start, shift_end = excluded.shift_end, source = 'correction', note = excluded.note`,
    uid('att'), emp.id, date, inIso, outIso, status, ev.work_minutes, ev.late_minutes, ev.early_leave_minutes, ev.overtime_minutes, ev.shift_start, ev.shift_end, note);
}

/** the attendance session to show “now”: the open punch, else the current shift date's record */
export function currentAttendance(emp: Row): { shift_date: string; attendance: Row | null } {
  const open = openPunch(emp.id);
  if (open && open.status !== 'missing_punch') return { shift_date: open.date, attendance: open };
  const d = shiftDateForPunch(emp, clockNow());
  return { shift_date: d, attendance: get('SELECT * FROM attendance WHERE employee_id = ? AND date = ?', emp.id, d) ?? null };
}

export const minutesToHours = (m: number): number => round2(m / 60);
export { now };
