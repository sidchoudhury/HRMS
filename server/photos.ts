// Profile photographs and attendance selfies.
//
// Attendance selfies
//   • A selfie can only come from the in-app camera screen: opening the camera asks the server for a one-time capture
//     token (bound to the user, the employee and the action), and the punch must carry that token. A token works once
//     and for ten minutes, so a double tap or a replayed request cannot attach the same capture twice. Photos chosen
//     from the gallery are refused for attendance. This is a deterrent, not proof of identity: a selfie alone does not
//     prove who is in front of the camera, and no facial recognition is done.
//   • The server stamps the time (the browser's clock is never used) and stores the photo, the permitted GPS fix and its
//     accuracy separately for punch-in and punch-out.
//   • The policy is configurable (disabled / optional / mandatory, per action, per branch, per employment category).
//     When a selfie is mandatory and the camera cannot be used, the employee may punch with a stated reason; the
//     attendance is flagged as an exception for a manager to review (if the policy allows exceptions).
//   • Managers with the attendance approve permission review photos in their own scope; nobody reviews their own.
// Profile photographs are directory photos: any signed-in user may see them. KYC photographs stay in the private
// employee documents, separate from these.
import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, tx, getSetting, setSetting } from './db.ts';
import type { Row } from './db.ts';
import { bad, forbid, notFound, can, need, empRow, inEmpScope, frontDeskCovers, empScopeSql, audit, str, notifyApprovers, notifyEmployee, SELF_APPROVAL, isDate } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { checkImage, LIMITS } from './images.ts';
import type { CheckedImage } from './images.ts';
import { files } from './files.ts';
import { punchIn, punchOut } from './attendance.ts';
import { shiftFor } from './domain.ts';
import { clockNow } from './clock.ts';
import { canSeeEmployee } from './privacy.ts';

const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

// ───────── policy ─────────
export type PhotoMode = 'disabled' | 'optional' | 'mandatory';
export type PunchAction = 'punch_in' | 'punch_out';
export interface PhotoPolicy {
  mode: PhotoMode; punch_in: boolean; punch_out: boolean; allow_exception: boolean; retention_days: number;
  branches: Record<string, PhotoMode>; categories: Record<string, PhotoMode>;
}
export const DEFAULT_PHOTO_POLICY: PhotoPolicy = { mode: 'optional', punch_in: true, punch_out: true, allow_exception: true, retention_days: 180, branches: {}, categories: {} };
const MODES: PhotoMode[] = ['disabled', 'optional', 'mandatory'];
const TOKEN_TTL_MS = 10 * 60_000;

export const photoPolicy = (): PhotoPolicy => ({ ...DEFAULT_PHOTO_POLICY, ...getSetting<Partial<PhotoPolicy>>('attendance_photo', {}) });

function cleanPolicy(v: any): PhotoPolicy {
  const modeMap = (o: any) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, m]) => k && MODES.includes(m as PhotoMode)).map(([k, m]) => [str(k, 80), m])) as Record<string, PhotoMode>;
  if (!MODES.includes(v?.mode)) bad('Choose disabled, optional or mandatory.');
  const days = Number(v?.retention_days ?? 180);
  if (!Number.isInteger(days) || days < 30 || days > 3650) bad('Keep attendance photos for 30 to 3650 days.');
  for (const b of Object.keys(modeMap(v.branches))) if (!get('SELECT id FROM branches WHERE id = ?', b)) bad('Unknown branch in the branch rules.');
  return { mode: v.mode, punch_in: v.punch_in !== false, punch_out: v.punch_out !== false, allow_exception: v.allow_exception !== false, retention_days: days, branches: modeMap(v.branches), categories: modeMap(v.categories) };
}

/** what applies to this employee for this action: category rule, then branch rule, then the company rule */
export function photoMode(emp: Row, action: PunchAction, p = photoPolicy()): PhotoMode {
  const base = p.categories[emp.employment_type] ?? p.branches[emp.branch_id] ?? p.mode;
  if (base === 'disabled') return 'disabled';
  if (!p[action]) return 'optional';
  return base;
}
export const policyFor = (emp: Row) => { const p = photoPolicy(); return { punch_in: photoMode(emp, 'punch_in', p), punch_out: photoMode(emp, 'punch_out', p), allow_exception: p.allow_exception }; };

// ───────── capture tokens ─────────
function issueToken(u: SessionUser, employeeId: string | null, purpose: string): { token: string; expires_at: string } {
  const token = crypto.randomBytes(24).toString('base64url');
  run('INSERT INTO capture_tokens (token, user_id, employee_id, purpose, issued_at) VALUES (?,?,?,?,?)', token, u.id, employeeId, purpose, now());
  return { token, expires_at: new Date(clockNow().getTime() + TOKEN_TTL_MS).toISOString() };
}
function checkToken(u: SessionUser, token: unknown, employeeId: string, purpose: string): string {
  const t = typeof token === 'string' ? get('SELECT * FROM capture_tokens WHERE token = ?', token) : undefined;
  if (!t || t.user_id !== u.id || t.purpose !== purpose || (t.employee_id && t.employee_id !== employeeId)) bad('This photo was not taken on this camera screen. Please take the photo again.');
  if (t!.used_at) bad('This photo has already been used. Please take a new photo.');
  if (clockNow().getTime() - Date.parse(t!.issued_at) > TOKEN_TTL_MS) bad('The camera session expired. Please take the photo again.');
  return t!.token;
}
/** consume inside the transaction: exactly one request can win a token */
function consumeToken(token: string): void {
  if (Number(run('UPDATE capture_tokens SET used_at = ? WHERE token = ? AND used_at IS NULL', now(), token).changes) !== 1) bad('This photo has already been used. Please take a new photo.');
}

// ───────── storing ─────────
interface Prepared { id: string; full: CheckedImage; thumb: CheckedImage | null; fileKey: string; thumbKey: string | null; source: 'camera' | 'upload'; token: string | null }
const ext = (m: string) => (m === 'image/png' ? 'png' : m === 'image/webp' ? 'webp' : 'jpg');
async function storeFiles(kind: string, employeeId: string, full: CheckedImage, thumb: CheckedImage | null, source: 'camera' | 'upload', token: string | null): Promise<Prepared> {
  const id = uid('pho');
  const fileKey = `${kind}/${id}.${ext(full.mime)}`, thumbKey = thumb ? `${kind}/${id}_t.${ext(thumb.mime)}` : null;
  await files().put(fileKey, full.buf, full.mime);
  if (thumb && thumbKey) {
    try { await files().put(thumbKey, thumb.buf, thumb.mime); } catch (e) { await files().del(fileKey).catch(() => {}); throw e; }
  }
  void employeeId;
  return { id, full, thumb, fileKey, thumbKey, source, token };
}
async function dropFiles(p: { fileKey?: string | null; thumbKey?: string | null; file_key?: string | null; thumb_key?: string | null } | null): Promise<void> {
  if (!p) return;
  for (const k of [p.fileKey ?? p.file_key, p.thumbKey ?? p.thumb_key]) if (k) await files().del(k).catch((e) => console.warn('[photos] could not delete', k, (e as Error).message));
}
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// ───────── punching with a selfie ─────────
export async function punchWithPhoto(u: SessionUser, emp: Row, dir: 'in' | 'out', body: any, source: 'web' | 'kiosk'): Promise<Row> {
  const action: PunchAction = dir === 'in' ? 'punch_in' : 'punch_out';
  const policy = photoPolicy();
  const mode = photoMode(emp, action, policy);
  const p = body?.photo;
  const exception = str(body?.photo_exception, 300);
  let prep: Prepared | null = null;
  if (mode !== 'disabled' && p) {
    if (p.source !== 'camera') bad('Attendance photos must be taken live with the camera. Photos from the gallery or saved files are not accepted.');
    const full = checkImage(p.data, LIMITS.selfie);
    const thumb = p.thumb ? checkImage(p.thumb, LIMITS.thumb) : null;
    const token = checkToken(u, p.token, emp.id, action);
    prep = await storeFiles('attendance', emp.id, full, thumb, 'camera', token);
  } else if (mode === 'mandatory') {
    if (!exception) bad(`A live selfie is required to ${dir === 'in' ? 'punch in' : 'punch out'}. Take the selfie, or if the camera cannot be used, give the reason so your manager can review it.`);
    if (!policy.allow_exception) bad(`A live selfie is required to ${dir === 'in' ? 'punch in' : 'punch out'}. Exceptions are not allowed by the company policy; please contact HR.`);
  }
  const lat = num(body?.lat), lng = num(body?.lng), accuracy = num(body?.accuracy);
  try {
    return tx(() => {
      if (prep?.token) consumeToken(prep.token);
      const row = dir === 'in' ? punchIn(emp, { lat, lng, source }) : punchOut(emp, { lat, lng });
      if (accuracy !== null) run(`UPDATE attendance SET ${dir}_accuracy = ? WHERE id = ?`, accuracy, row.id);
      const cur = get('SELECT photo_status, photo_exception FROM attendance WHERE id = ?', row.id)!;
      let status: string | null = cur.photo_status;
      if (prep) {
        run(`INSERT INTO photos (id, kind, employee_id, attendance_id, action, mime, width, height, size, sha256, file_key, thumb_key, capture_source, capture_token, lat, lng, accuracy, branch_id, shift_name, server_at, verification, created_by, created_at)
          VALUES (?, 'attendance', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'camera', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          prep.id, emp.id, row.id, action, prep.full.mime, prep.full.width, prep.full.height, prep.full.size, prep.full.sha256, prep.fileKey, prep.thumbKey, prep.token,
          lat, lng, accuracy, emp.branch_id, shiftFor(emp)?.name ?? null, row[dir === 'in' ? 'punch_in' : 'punch_out'] ?? now(), u.id, now());
        run(`UPDATE attendance SET ${dir}_photo_id = ? WHERE id = ?`, prep.id, row.id);
        if (status !== 'exception') status = 'pending';
      } else if (mode === 'mandatory' && exception) {
        status = 'exception';
        const note = `${dir === 'in' ? 'Punch-in' : 'Punch-out'} without selfie: ${exception}`;
        run('UPDATE attendance SET photo_exception = ? WHERE id = ?', cur.photo_exception ? `${cur.photo_exception}; ${note}` : note, row.id);
        notifyApprovers('attendance', emp.branch_id, u.id, 'Attendance selfie exception', `${emp.name} (${emp.code}) · ${note}`, '/attendance?tab=selfies', undefined, emp.id);
      }
      run('UPDATE attendance SET photo_status = ? WHERE id = ?', status, row.id);
      return get('SELECT * FROM attendance WHERE id = ?', row.id)!;
    });
  } catch (e) { await dropFiles(prep); throw e; }
}

// ───────── access ─────────
function mayViewPhoto(u: SessionUser, ph: Row): boolean {
  if (ph.kind === 'profile') return canSeeEmployee(u, ph.employee_id) || ph.employee_id === u.employee_id;   // directory photo (hidden employees stay hidden)
  if (u.employee_id && ph.employee_id === u.employee_id) return true;
  if (u.role === 'employee' || !can(u, 'attendance', 'view')) return false;
  return inEmpScope(u, empRow(ph.employee_id));
}

/** retention: attendance photos past the policy's retention period are deleted (files and metadata kept as deleted) */
export async function photoHousekeeping(): Promise<number> {
  const days = photoPolicy().retention_days;
  const cutoff = new Date(clockNow().getTime() - days * 864e5).toISOString();
  const old = all("SELECT id, file_key, thumb_key FROM photos WHERE kind = 'attendance' AND deleted_at IS NULL AND created_at < ?", cutoff);
  for (const p of old) { await dropFiles(p); run('UPDATE photos SET deleted_at = ? WHERE id = ?', now(), p.id); }
  run('DELETE FROM capture_tokens WHERE issued_at < ?', new Date(clockNow().getTime() - 864e5).toISOString());
  return old.length;
}

export const photoRouter = express.Router();

photoRouter.post('/photos/capture-token', h((req, res) => {
  const u = req.user, purpose = String(req.body?.purpose ?? '');
  if (purpose === 'profile') {
    const id = str(req.body?.employee_id, 60) || u.employee_id;
    if (!id) bad('Choose the employee.');
    if (id !== u.employee_id) { need(u, 'employees', 'edit'); if (!inEmpScope(u, empRow(id))) forbid(); }
    res.json(issueToken(u, id, 'profile'));
    return;
  }
  if (purpose !== 'punch_in' && purpose !== 'punch_out') bad('Unknown camera purpose.');
  if (req.body?.employee_id && req.body.employee_id !== u.employee_id) {   // front-desk kiosk captures for the employee at the desk
    need(u, 'kiosk', 'create');
    const e = empRow(String(req.body.employee_id));
    if (!e || (!inEmpScope(u, e) && !frontDeskCovers(u, e.branch_id))) forbid('This employee belongs to another branch.');
    res.json(issueToken(u, e!.id, purpose));
    return;
  }
  need(u, 'attendance', 'create');
  if (!u.employee_id) bad('Your login is not linked to an employee record.');
  res.json(issueToken(u, u.employee_id, purpose));
}));

photoRouter.get('/photos/:id', h(async (req, res) => {
  const ph = get('SELECT * FROM photos WHERE id = ? AND deleted_at IS NULL', String(req.params.id));
  if (!ph) notFound('Photo not found.');
  if (!mayViewPhoto(req.user, ph!)) forbid('You are not allowed to see this photo.');
  const key = req.query.size === 'thumb' && ph!.thumb_key ? ph!.thumb_key : ph!.file_key;
  const f = await files().get(key);
  if (!f) notFound('The photo file is missing.');
  res.setHeader('Content-Type', f!.mime);
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.end(f!.buf);
}));

// profile photo: the employee themself, or HR / anyone with employee edit rights in scope
async function setProfile(req: Req, res: Response) {
  const u = req.user, emp = empRow(String(req.params.id));
  if (!emp) notFound('Employee not found.');
  if (emp!.id !== u.employee_id) { need(u, 'employees', 'edit'); if (!inEmpScope(u, emp)) forbid(); }
  const full = checkImage(req.body?.data, LIMITS.profile);
  const thumb = req.body?.thumb ? checkImage(req.body.thumb, LIMITS.thumb) : null;
  const source: 'camera' | 'upload' = req.body?.source === 'camera' ? 'camera' : 'upload';
  const token = source === 'camera' ? checkToken(u, req.body?.token, emp!.id, 'profile') : null;
  const prep = await storeFiles('profile', emp!.id, full, thumb, source, token);
  let old: Row | undefined;
  try {
    tx(() => {
      if (token) consumeToken(token);
      old = emp!.photo_id ? get('SELECT * FROM photos WHERE id = ?', emp!.photo_id) : undefined;
      run(`INSERT INTO photos (id, kind, employee_id, mime, width, height, size, sha256, file_key, thumb_key, capture_source, capture_token, branch_id, server_at, verification, created_by, created_at)
        VALUES (?, 'profile', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'not_required', ?, ?)`, prep.id, emp!.id, full.mime, full.width, full.height, full.size, full.sha256, prep.fileKey, prep.thumbKey, source, token, emp!.branch_id, now(), u.id, now());
      if (old) run('UPDATE photos SET deleted_at = ? WHERE id = ?', now(), old.id);
      run('UPDATE employees SET photo_id = ?, updated_at = ? WHERE id = ?', prep.id, now(), emp!.id);
      audit(u, old ? 'PROFILE_PHOTO_REPLACED' : 'PROFILE_PHOTO_ADDED', 'employee', emp!.id, { photo: prep.id, source, width: full.width, height: full.height, bytes: full.size }, { branch: emp!.branch_id, ip: req.ip });
    });
  } catch (e) { await dropFiles(prep); throw e; }
  await dropFiles(old ?? null);
  if (emp!.id !== u.employee_id) notifyEmployee(emp!.id, 'Profile photo updated', `${u.name} updated your profile photo.`, '/');
  res.json({ photo_id: prep.id });
}
photoRouter.put('/employees/:id/photo', h(setProfile));
photoRouter.delete('/employees/:id/photo', h(async (req, res) => {
  const u = req.user, emp = empRow(String(req.params.id));
  if (!emp) notFound('Employee not found.');
  if (emp!.id !== u.employee_id) { need(u, 'employees', 'edit'); if (!inEmpScope(u, emp)) forbid(); }
  const old = emp!.photo_id ? get('SELECT * FROM photos WHERE id = ?', emp!.photo_id) : undefined;
  if (!old) { res.json({ photo_id: null }); return; }
  tx(() => {
    run('UPDATE photos SET deleted_at = ? WHERE id = ?', now(), old.id);
    run('UPDATE employees SET photo_id = NULL, updated_at = ? WHERE id = ?', now(), emp!.id);
    audit(u, 'PROFILE_PHOTO_REMOVED', 'employee', emp!.id, { photo: old.id }, { branch: emp!.branch_id, ip: req.ip });
  });
  await dropFiles(old);
  res.json({ photo_id: null });
}));

// ───────── policy settings ─────────
photoRouter.get('/settings/attendance-photo', h((req, res) => {
  need(req.user, 'attendance', 'view');
  const e = req.user.employee_id ? empRow(req.user.employee_id) : undefined;
  res.json({ policy: photoPolicy(), mine: e ? policyFor(e) : null, categories: all("SELECT DISTINCT employment_type AS v FROM employees WHERE employment_type IS NOT NULL AND employment_type != '' ORDER BY 1").map((r) => r.v) });
}));
photoRouter.put('/settings/attendance-photo', h((req, res) => {
  const u = req.user;
  if (!(u.role === 'super_admin' || u.role === 'hr') || !can(u, 'attendance', 'edit')) forbid('Only HR administrators can change the attendance photo policy.');
  const before = photoPolicy(), after = cleanPolicy(req.body?.policy);
  setSetting('attendance_photo', after);
  audit(u, 'ATTENDANCE_PHOTO_POLICY', 'settings', 'attendance_photo', { before, after }, { ip: req.ip });
  res.json({ policy: after });
}));

// ───────── manager review ─────────
photoRouter.get('/attendance/photo-review', h((req, res) => {
  const u = req.user;
  need(u, 'attendance', 'approve');
  const status = ['pending', 'exception', 'verified', 'rejected'].includes(String(req.query.status)) ? String(req.query.status) : null;
  const from = isDate(req.query.from) ? req.query.from : '0000-01-01', to = isDate(req.query.to) ? req.query.to : '9999-12-31';
  const sc = empScopeSql(u, 'e', req.query.branch);
  const rows = all(`SELECT a.id, a.date, a.punch_in, a.punch_out, a.status, a.photo_status, a.photo_exception, a.in_photo_id, a.out_photo_id, a.in_lat, a.in_lng, a.out_lat, a.out_lng, a.in_accuracy, a.out_accuracy, a.source,
      e.id AS employee_id, e.name AS employee_name, e.code AS employee_code, e.photo_id AS employee_photo_id, b.name AS branch_name
    FROM attendance a JOIN employees e ON e.id = a.employee_id JOIN branches b ON b.id = e.branch_id
    WHERE ${sc.sql} AND a.photo_status IS NOT NULL ${status ? 'AND a.photo_status = ?' : ''} AND a.date BETWEEN ? AND ? ORDER BY a.date DESC, e.code LIMIT 500`,
    ...sc.params, ...(status ? [status] : []), from, to);
  res.json(rows.map((r) => ({ ...r, mine: r.employee_id === u.employee_id })));
}));
photoRouter.post('/attendance/:id/photo-review', h((req, res) => {
  const u = req.user;
  need(u, 'attendance', 'approve');
  const a = get('SELECT * FROM attendance WHERE id = ?', String(req.params.id));
  if (!a) notFound('Attendance record not found.');
  const emp = empRow(a!.employee_id);
  if (!inEmpScope(u, emp)) forbid('This employee is outside your authorised branch.');
  if (a!.employee_id === u.employee_id) forbid(SELF_APPROVAL);
  const decision = String(req.body?.decision);
  if (decision !== 'verified' && decision !== 'rejected') bad('Choose verified or rejected.');
  const note = str(req.body?.note, 500);
  if (decision === 'rejected' && !note) bad('Give a reason for rejecting.');
  if (!a!.photo_status) bad('This attendance has nothing to review.');
  tx(() => {
    run("UPDATE photos SET verification = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE attendance_id = ? AND deleted_at IS NULL", decision, u.id, now(), note || null, a!.id);
    run('UPDATE attendance SET photo_status = ? WHERE id = ?', decision, a!.id);
    audit(u, decision === 'verified' ? 'ATTENDANCE_PHOTO_VERIFIED' : 'ATTENDANCE_PHOTO_REJECTED', 'attendance', a!.id, { employee: emp!.code, date: a!.date, previous: a!.photo_status, note }, { branch: emp!.branch_id, ip: req.ip });
    notifyEmployee(emp!.id, decision === 'verified' ? 'Attendance photo verified' : 'Attendance photo rejected', `${a!.date}: ${decision === 'verified' ? 'verified' : `rejected: ${note}`}`, '/attendance');
  });
  res.json(get('SELECT * FROM attendance WHERE id = ?', a!.id));
}));
