// Front Desk — Employee Attendance Kiosk.
// An attended kiosk: a signed-in front desk operator (or a registered kiosk device run by one) records an employee's
// punch by Employee ID. Every figure shown on the kiosk (shift, scheduled times, late, worked, early departure) is
// computed here from the attendance engine; the browser only displays it. The existing selfie policy, shift rules and
// branch restrictions apply unchanged (punchWithPhoto → punchIn / punchOut).
import crypto from 'node:crypto';
import express from 'express';
import { all, get, run, now, uid } from '../db.ts';
import type { Row } from '../db.ts';
import { HttpError, bad, forbid, notFound, need, can, audit, str, ist, inEmpScope, frontDeskCovers } from '../util.ts';
import type { SessionUser, Req } from '../util.ts';
import { canSeeEmployee } from '../privacy.ts';
import { verifyPassword } from '../auth.ts';
import { clockNow } from '../clock.ts';
import { punchWithPhoto } from '../photos.ts';
import { currentAttendance, shiftWindow, evaluate } from '../attendance.ts';
import { todayState } from '../routes.ts';
import { h, fdScope, needFd, fdSettings, requireSub, fdBranchSql, fdBranchAllowed, registerSummary, registerReport, idemKey } from './core.ts';
import { checkPin } from './hub.ts';

export const fdKioskRouter = express.Router();

// ───────── registered kiosk devices ─────────
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
function deviceOf(req: Req): Row | null {
  const t = str(req.header('x-kiosk-device'), 100);
  if (!t) return null;
  return get('SELECT * FROM fd_devices WHERE token_hash = ? AND active = 1', sha(t)) ?? null;
}
/** When the company requires registered kiosk devices, the punch must come from an active device of the employee's branch. */
function checkDevice(req: Req, emp: Row): Row | null {
  const d = deviceOf(req);
  if (fdSettings().kiosk.require_registered_device) {
    if (!d) throw new HttpError(403, 'This device is not registered as an attendance kiosk. Ask an administrator to register it in Front Desk → Attendance Kiosk.', 'device_unregistered');
    if (d.branch_id !== emp.branch_id) throw new HttpError(403, 'This kiosk device is registered for another branch.', 'device_branch');
  }
  if (d) run('UPDATE fd_devices SET last_seen_at = ? WHERE id = ?', now(), d.id);
  return d;
}

// ───────── employee lookup ─────────
/** Plain employee code, or the FD:E:<code> payload of an ID-card QR. */
const codeOf = (v: unknown): string => str(v, 60).trim().replace(/^FD:E:/i, '').toUpperCase().slice(0, 20);
function kioskEmployee(req: Req, code: unknown): Row {
  const u = req.user;
  need(u, 'kiosk', 'create');
  requireSub('kiosk');
  const c = codeOf(code);
  if (!c) bad('Enter an Employee ID.');
  const e = get('SELECT * FROM employees WHERE upper(code) = ?', c);
  if (!e || e.status === 'exited' || !canSeeEmployee(u, e.id)) notFound('No active employee with this Employee ID.');
  if (!inEmpScope(u, e!) && !frontDeskCovers(u, e!.branch_id)) forbid('This employee belongs to another branch.');
  checkDevice(req, e!);
  return e!;
}

/** Display figures for the kiosk, all computed on the server from the attendance engine. */
function kioskView(e: Row) {
  const { shift_date, attendance: a } = currentAttendance(e);
  const w = shiftWindow(e, shift_date);
  const t = clockNow().getTime();
  const schedIn = a?.shift_start ?? w.start.toISOString(), schedOut = a?.shift_end ?? w.end.toISOString();
  const open = !!a?.punch_in && !a?.punch_out;
  const worked = a?.punch_out ? (a.work_minutes ?? 0) : open ? Math.max(0, Math.round((t - Date.parse(a!.punch_in)) / 60000)) : 0;
  return {
    shift: { name: w.name, start_time: w.start_time, end_time: w.end_time, overnight: w.overnight, timezone: w.tz, grace_minutes: w.grace },
    shift_date, scheduled_in: schedIn, scheduled_out: schedOut, actual_in: a?.punch_in ?? null, actual_out: a?.punch_out ?? null,
    late_minutes: a?.punch_in ? (a.late_minutes ?? 0) : 0,
    late_minutes_if_now: a?.punch_in ? null : evaluate(e, shift_date, new Date(t).toISOString(), null).late_minutes,
    worked_minutes: worked,
    early_departure_minutes_if_now: open ? Math.max(0, Math.round((Date.parse(schedOut) - t) / 60000)) : 0,
    early_leave_minutes: a?.punch_out ? (a.early_leave_minutes ?? 0) : 0, status: a?.status ?? null,
    next_action: !a?.punch_in ? 'in' : open ? 'out' : 'done',
  };
}
function card(e: Row) {
  const b = get('SELECT name FROM branches WHERE id = ?', e.branch_id);
  return { id: e.id, code: e.code, name: e.name, designation: e.designation, department: e.department ?? null, branch_name: b?.name ?? null, photo_id: e.photo_id ?? null };
}

fdKioskRouter.get('/attendance/kiosk/lookup', h((req, res) => {
  const e = kioskEmployee(req, req.query.code);
  res.json({ seq: str(req.query.seq, 20) || null, employee: card(e), ...todayState(e), kiosk: kioskView(e) });
}));

// concurrent double taps with the same key share one punch
const inflight = new Map<string, Promise<Row>>();
fdKioskRouter.post('/attendance/kiosk', h(async (req, res) => {
  const u = req.user;
  const e = kioskEmployee(req, req.body?.code);
  // the operator confirmed a specific person: if the typed ID now points to someone else, refuse rather than punch the wrong employee
  const expected = str(req.body?.expected_employee_id, 60);
  if (expected && expected !== e.id) throw new HttpError(409, 'The Employee ID changed after the employee was confirmed. Look the employee up again before punching.', 'employee_mismatch');
  const action = req.body?.action === 'out' ? 'out' : 'in';
  const k = idemKey(req);
  const key = typeof k === 'string' && /^[A-Za-z0-9_\-:.]{8,80}$/.test(k) ? `${u.id}:kiosk:${k}` : null;
  const replay = () => { const hit = key ? get('SELECT response FROM fd_idempotency WHERE key = ?', key) : null; return hit ? { ...JSON.parse(hit.response), replayed: true } : null; };
  const cached = replay();
  if (cached) { res.json(cached); return; }
  if (key && inflight.has(key)) { await inflight.get(key)!.catch(() => null); const r = replay(); if (r) { res.json(r); return; } }
  const work = (async () => {
    const row = await punchWithPhoto(u, e, action, { photo: req.body?.photo, photo_exception: req.body?.photo_exception }, 'kiosk');
    if (action === 'out') run("UPDATE attendance SET note = TRIM(COALESCE(note, '') || ' Kiosk punch-out') WHERE id = ?", row.id);
    const dev = deviceOf(req);
    audit(u, action === 'out' ? 'KIOSK_PUNCH_OUT' : 'KIOSK_PUNCH_IN', 'attendance', row.id, { employee: e.code, date: row.date, status: row.status, device: dev?.name ?? null }, { branch: e.branch_id, ip: req.ip });
    const out = { employee: card(e), ...todayState(e), kiosk: kioskView(e), confirmed_at: now(), action, attendance_id: row.id };
    if (key) run('INSERT INTO fd_idempotency (key, user_id, response, at) VALUES (?,?,?,?) ON CONFLICT(key) DO NOTHING', key, u.id, JSON.stringify(out), now());
    return out as Row;
  })();
  if (key) inflight.set(key, work);
  try { res.json(await work); } finally { if (key) inflight.delete(key); }
}));

// ───────── kiosk screen configuration, exit control ─────────
fdKioskRouter.get('/front-desk/kiosk/config', h((req, res) => {
  need(req.user, 'kiosk', 'view');
  const s = fdSettings();
  const d = deviceOf(req);
  res.json({ enabled: !!s.modules.kiosk, inactivity_seconds: s.kiosk.inactivity_seconds, success_reset_seconds: s.kiosk.success_reset_seconds, sound: s.kiosk.sound,
    language: s.kiosk.language, require_registered_device: s.kiosk.require_registered_device, exit_pin_set: !!s.kiosk.exit_pin_hash,
    device: d ? { name: d.name, branch_id: d.branch_id, branch_name: get('SELECT name FROM branches WHERE id = ?', d.branch_id)?.name ?? null } : null,
    device_token_rejected: !!req.header('x-kiosk-device') && !d });
}));
const exitFails = new Map<string, { n: number; at: number }>();
fdKioskRouter.post('/front-desk/kiosk/exit-check', h((req, res) => {
  const u = req.user;
  need(u, 'kiosk', 'view');
  const f = exitFails.get(u.id);
  const recent = f && Date.now() - f.at < 5 * 60e3;
  if (recent && f!.n >= 5) throw new HttpError(429, 'Too many wrong attempts. Wait 5 minutes before trying again.');
  const s = fdSettings();
  const method = s.kiosk.exit_pin_hash ? 'pin' : 'password';
  const ok = s.kiosk.exit_pin_hash
    ? checkPin(str(req.body?.pin, 12), s.kiosk.exit_pin_hash)
    : verifyPassword(String(req.body?.password ?? ''), get('SELECT password_hash FROM users WHERE id = ?', u.id)?.password_hash ?? '');
  if (!ok) {
    exitFails.set(u.id, { n: (recent ? f!.n : 0) + 1, at: Date.now() });
    audit(u, 'KIOSK_EXIT_DENIED', 'front_desk', null, { method }, { ip: req.ip });
    bad(method === 'pin' ? 'Wrong kiosk exit PIN.' : 'Wrong password.');
  }
  exitFails.delete(u.id);
  audit(u, 'KIOSK_EXITED', 'front_desk', null, { method }, { ip: req.ip });
  res.json({ ok: true, method });
}));

// ───────── device registration (Super Administrator / HR, within their branches) ─────────
function deviceAdmin(u: SessionUser) {
  const s = fdScope(u);
  if (!['admin', 'hr'].includes(s.mode) || !can(u, 'front_desk', 'edit')) forbid('Only HR and administrators can register kiosk devices.');
  return s;
}
fdKioskRouter.get('/front-desk/kiosk/devices', h((req, res) => {
  const s = deviceAdmin(req.user);
  const b = fdBranchSql(s, 'd.branch_id');
  res.json(all(`SELECT d.id, d.name, d.branch_id, br.name AS branch_name, d.active, d.registered_at, d.last_seen_at, d.revoked_at, COALESCE(re.name, ru.email) AS registered_by
    FROM fd_devices d JOIN branches br ON br.id = d.branch_id LEFT JOIN users ru ON ru.id = d.registered_by LEFT JOIN employees re ON re.id = ru.employee_id WHERE ${b.sql} ORDER BY d.active DESC, d.registered_at DESC`, ...b.params));
}));
fdKioskRouter.post('/front-desk/kiosk/devices', h((req, res) => {
  const u = req.user;
  const s = deviceAdmin(u);
  requireSub('kiosk');
  const name = str(req.body?.name, 80).trim();
  if (!name) bad('Give the device a name, e.g. “Reception tablet – Ground floor”.');
  const branch = str(req.body?.branch_id, 60);
  if (!branch || !get('SELECT id FROM branches WHERE id = ?', branch)) bad('Choose the branch this kiosk serves.');
  if (!fdBranchAllowed(s, branch)) forbid('This branch is outside your front desk assignment.');
  const token = `kd_${crypto.randomBytes(24).toString('base64url')}`;
  const id = uid('kdev');
  run('INSERT INTO fd_devices (id, name, branch_id, token_hash, active, registered_by, registered_at) VALUES (?,?,?,?,1,?,?)', id, name, branch, sha(token), u.id, now());
  audit(u, 'KIOSK_DEVICE_REGISTERED', 'fd_devices', id, { name, branch }, { branch, ip: req.ip });
  // the token is shown once; only its hash is stored
  res.status(201).json({ id, name, branch_id: branch, token });
}));
fdKioskRouter.post('/front-desk/kiosk/devices/:id/revoke', h((req, res) => {
  const u = req.user;
  const s = deviceAdmin(u);
  const d = get('SELECT * FROM fd_devices WHERE id = ?', String(req.params.id));
  if (!d || !fdBranchAllowed(s, d.branch_id)) notFound('Device not found.');
  if (!d!.active) bad('This device is already revoked.');
  run('UPDATE fd_devices SET active = 0, revoked_by = ?, revoked_at = ? WHERE id = ?', u.id, now(), d!.id);
  audit(u, 'KIOSK_DEVICE_REVOKED', 'fd_devices', d!.id, { name: d!.name, reason: str(req.body?.reason, 200) || null }, { branch: d!.branch_id, ip: req.ip });
  res.json({ ok: true });
}));

// ───────── recent kiosk punches (operator page) ─────────
const KIOSK_ROWS = `SELECT a.id, a.employee_id, a.date, a.punch_in, a.punch_out, a.status, a.late_minutes, a.work_minutes, a.source, a.photo_status,
  e.code, e.name, e.designation, e.department, b.name AS branch_name FROM attendance a JOIN employees e ON e.id = a.employee_id JOIN branches b ON b.id = e.branch_id`;
fdKioskRouter.get('/front-desk/kiosk/recent', h((req, res) => {
  need(req.user, 'kiosk', 'view');
  const s = fdScope(req.user);
  const b = fdBranchSql(s, 'e.branch_id', req.query.branch);
  const since = ist(new Date(clockNow().getTime() - 864e5)).date;
  const rows = all(`${KIOSK_ROWS} WHERE ${b.sql} AND a.source = 'kiosk' AND a.date >= ? ORDER BY COALESCE(a.punch_out, a.punch_in) DESC LIMIT 100`, ...b.params, since);
  res.json(rows.filter((r) => canSeeEmployee(req.user, r.employee_id)).slice(0, 50));
}));

// ───────── dashboard summary + report ─────────
registerSummary('kiosk', ({ u, s, branch, date }) => {
  const b = fdBranchSql(s, 'e.branch_id', branch);
  const visible = (id: string) => canSeeEmployee(u, id);
  const kiosk = all(`SELECT a.employee_id, a.punch_in, a.punch_out, e.name, e.code FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE ${b.sql} AND a.source = 'kiosk' AND a.date = ?`, ...b.params, date)
    .filter((r) => visible(r.employee_id));
  const outOnPass = new Set(all("SELECT employee_id FROM records WHERE collection = 'gate-passes' AND status = 'out' AND employee_id IS NOT NULL").map((r) => r.employee_id));
  const open = all(`SELECT a.employee_id FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE ${b.sql} AND a.punch_in IS NOT NULL AND a.punch_out IS NULL AND a.status != 'missing_punch' AND e.status != 'exited'`, ...b.params)
    .filter((r) => visible(r.employee_id));
  const late = all(`SELECT a.employee_id FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE ${b.sql} AND a.date = ? AND a.late_minutes > 0`, ...b.params, date).filter((r) => visible(r.employee_id));
  const activity = kiosk.flatMap((r) => [
    { at: r.punch_in, type: 'kiosk', text: `${r.name} (${r.code}) punched in at the kiosk`, link: '/kiosk' },
    ...(r.punch_out ? [{ at: r.punch_out, type: 'kiosk', text: `${r.name} (${r.code}) punched out at the kiosk`, link: '/kiosk' }] : []),
  ]);
  return {
    cards: {
      kiosk_punches_today: kiosk.reduce((n, r) => n + 1 + (r.punch_out ? 1 : 0), 0),
      employees_inside: open.filter((r) => !outOnPass.has(r.employee_id)).length,
      late_today: late.length,
    },
    activity,
  };
});
const hm = (iso: string | null) => (iso ? ist(new Date(iso)).time : '');
registerReport({
  key: 'kiosk-punches', title: 'Kiosk Attendance Register', group: 'Attendance', sub: 'kiosk',
  build: (u, s, q) => {
    const b = fdBranchSql(s, 'e.branch_id', q.branch);
    const extra: string[] = [], params: string[] = [];
    if (q.department) { extra.push('AND e.department = ?'); params.push(q.department); }
    if (q.employee) { extra.push('AND e.id = ?'); params.push(q.employee); }
    if (q.status) { extra.push('AND a.status = ?'); params.push(q.status); }
    const rows = all(`${KIOSK_ROWS} WHERE ${b.sql} AND a.source = 'kiosk' AND a.date BETWEEN ? AND ? ${extra.join(' ')} ORDER BY a.date DESC, e.code`, ...b.params, q.from, q.to, ...params)
      .filter((r) => canSeeEmployee(u, r.employee_id));
    return {
      title: `Kiosk Attendance Register (${q.from} to ${q.to})`,
      columns: ['Date', 'Emp ID', 'Name', 'Branch', 'Punch in', 'Punch out', 'Late (min)', 'Worked (h)', 'Status', 'Source'],
      rows: rows.map((r) => [r.date, r.code, r.name, r.branch_name, hm(r.punch_in), hm(r.punch_out), r.late_minutes ?? 0, Math.round(((r.work_minutes ?? 0) / 60) * 100) / 100, r.status, r.source]),
    };
  },
});
