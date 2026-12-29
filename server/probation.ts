// Provisioning & probation lifecycle: six stages that unlock in order.
//   1 Probation started → 2 Provisioning / assets → 3 LMS training → 4 Attendance evaluation → 5 Probation feedback → 6 Final review
// State lives in the existing lifecycle row (provisioning JSON + extras.probation), so no table changes are needed and no existing
// record is rewritten until somebody acts on it. Every action is audited; a stage can be reopened only by HR / Super Administrator
// with a written reason. The final decision (confirm, extend, do not confirm) is always taken by an authorised person.
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, tx } from './db.ts';
import type { Row } from './db.ts';
import { bad, forbid, can, need, scopedEmployee, empScopeSql, empRow, audit, notifyEmployee, ist, isDate, addDays, str, SELF_APPROVAL, seesSensitive } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { workingDays, recs, shiftFor } from './domain.ts';
import { getRec } from './engine.ts';
import { createLifecycle } from './routes.ts';

export const probationRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

export const STAGES = [
  { key: 'started', label: 'Probation Started' },
  { key: 'provisioning', label: 'Provisioning / Asset Allocation' },
  { key: 'training', label: 'LMS Training' },
  { key: 'attendance', label: 'Attendance Evaluation' },
  { key: 'feedback', label: 'Probation Feedback' },
  { key: 'final', label: 'Final Review' },
] as const;
type StageKey = typeof STAGES[number]['key'];
export const RATING_KEYS = ['performance', 'work_quality', 'discipline', 'attendance', 'communication', 'teamwork'] as const;
const FINAL = ['confirmed', 'not_confirmed'];

const lifeRow = (e: Row): Row => { createLifecycle(e.id, e.doj); return get('SELECT * FROM lifecycle WHERE employee_id = ?', e.id)!; };
const extrasOf = (l: Row): Row => JSON.parse(l.extras || '{}');
function probOf(l: Row): Row {
  const p: Row = extrasOf(l).probation ?? {};
  return {
    provisioning: p.provisioning ?? {}, training: { items: [], ...(p.training ?? {}) }, attendance: p.attendance ?? {},
    feedback: { entries: [], ...(p.feedback ?? {}) }, final: p.final ?? null, extensions: p.extensions ?? [], reopens: p.reopens ?? [],
    asset_history: p.asset_history ?? [], ack_history: p.ack_history ?? [],
  };
}
function saveProb(employeeId: string, p: Row): void {
  const l = get('SELECT extras FROM lifecycle WHERE employee_id = ?', employeeId)!;
  const x = JSON.parse(l.extras || '{}');
  x.probation = p;
  run('UPDATE lifecycle SET extras = ? WHERE employee_id = ?', JSON.stringify(x), employeeId);
}
const items = (l: Row): Row[] => JSON.parse(l.provisioning || '[]');
const requiredPending = (l: Row): Row[] => items(l).filter((i) => i.status === 'pending');

/** live attendance figures from the joining date to today (or the probation end date, whichever is earlier) */
export function attendanceEvaluation(e: Row, end: string): Row {
  const today = ist().date;
  const to = end < today ? end : today;
  const from = e.doj;
  if (to < from) return { from, to, working_days: 0, present: 0, absent: 0, late: 0, early: 0, half_days: 0, leave_days: 0, missing_punch: 0, percent: 0 };
  const wd = new Set(workingDays(e, from, to));
  const rows = all('SELECT date, status, late_minutes, early_leave_minutes FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ?', e.id, from, to);
  const leaves = recs('leave-requests', "AND employee_id = ? AND status = 'approved'", e.id);
  let present = 0, half = 0, late = 0, early = 0, missing = 0, leaveDays = 0;
  const att = new Map(rows.map((r) => [r.date as string, r]));
  for (const r of rows) {
    if (r.status === 'present' || r.status === 'late') present++;
    else if (r.status === 'half_day') { present += 0.5; half++; }
    else if (r.status === 'missing_punch') missing++;
    if (Number(r.late_minutes) > 0 || r.status === 'late') late++;
    if (Number(r.early_leave_minutes) > 0) early++;
  }
  for (const d of wd) {
    if (att.has(d) && att.get(d)!.status !== 'half_day') continue;
    const lv = leaves.find((x) => x.data.from_date <= d && x.data.to_date >= d);
    if (lv) leaveDays += lv.data.half_day || att.get(d)?.status === 'half_day' ? 0.5 : 1;
  }
  const working = wd.size;
  const absent = Math.max(0, working - present - leaveDays - missing);
  return { from, to, working_days: working, present, absent, late, early, half_days: half, leave_days: leaveDays, missing_punch: missing,
    percent: working ? Math.round((present / working) * 1000) / 10 : 0 };
}

/** stage statuses: completed / in_progress / pending / locked */
function stageState(l: Row, p: Row): Record<StageKey, { status: string; completed_at: string | null; completed_by: string | null; untracked?: boolean }> {
  const fbKinds = new Set((p.feedback.entries as Row[]).map((f) => f.kind));
  const done: Record<StageKey, Row | null> = {
    started: { at: l.probation_end ? 'joined' : null },
    provisioning: p.provisioning.completed_at && !requiredPending(l).length ? { at: p.provisioning.completed_at, by: p.provisioning.completed_by } : null,
    training: p.training.completed_at ? { at: p.training.completed_at, by: p.training.completed_by } : null,
    attendance: p.attendance.completed_at ? { at: p.attendance.completed_at, by: p.attendance.completed_by } : null,
    feedback: p.feedback.completed_at ? { at: p.feedback.completed_at, by: p.feedback.completed_by } : null,
    final: FINAL.includes(l.probation_status) ? { at: p.final?.at ?? null, by: p.final?.by ?? l.probation_by } : null,
  };
  const activity: Record<StageKey, boolean> = {
    started: true, provisioning: items(l).some((i) => i.status !== 'pending'), training: (p.training.items as Row[]).length > 0,
    attendance: false, feedback: fbKinds.size > 0, final: (p.extensions as Row[]).length > 0,
  };
  const out = {} as Record<StageKey, { status: string; completed_at: string | null; completed_by: string | null; untracked?: boolean }>;
  // a probation decided before stage tracking existed: its earlier stages were completed outside this record
  const decided = !!done.final;
  let unlocked = true;
  for (const s of STAGES) {
    const d = done[s.key];
    const untracked = !d && decided;
    const status = d || untracked ? 'completed' : !unlocked ? 'locked' : activity[s.key] ? 'in_progress' : 'pending';
    out[s.key] = { status, completed_at: d && s.key !== 'started' ? d.at ?? null : null, completed_by: d?.by ?? null, ...(untracked ? { untracked: true } : {}) };
    if (!d && !untracked) unlocked = false;
  }
  return out;
}

const monthsBetween = (a: string, b: string) => Math.round(((Date.parse(b) - Date.parse(a)) / 864e5 / 30.44) * 10) / 10;

export function probationView(u: SessionUser, e: Row): Row {
  const l = lifeRow(e);
  const p = probOf(l);
  const st = stageState(l, p);
  const self = e.id === u.employee_id;
  const mgr = e.manager_id ? empRow(e.manager_id) : undefined;
  const b = get('SELECT name, city FROM branches WHERE id = ?', e.branch_id);
  const completed = STAGES.filter((s) => st[s.key].status === 'completed').length;
  // feedback from the manager and HR is not shown to the employee; the employee always sees their own self-feedback
  const entries = (p.feedback.entries as Row[]).filter((f) => !self || f.kind === 'self' || seesSensitive(u));
  const shift = shiftFor(e);
  return {
    employee: { id: e.id, code: e.code, name: e.name, designation: e.designation, department: e.department, branch_id: e.branch_id, branch_name: b?.name ?? null,
      branch_city: b?.city ?? null, manager_id: e.manager_id ?? null, manager_name: mgr?.name ?? null, doj: e.doj, status: e.status, employment_type: e.employment_type, shift: shift.name },
    probation_start: e.doj, probation_end: l.probation_end, duration_days: Math.max(0, Math.round((Date.parse(l.probation_end) - Date.parse(e.doj)) / 864e5)),
    duration_months: monthsBetween(e.doj, l.probation_end), probation_status: l.probation_status, probation_remarks: l.probation_remarks, probation_by: l.probation_by,
    stages: STAGES.map((s) => ({ ...s, ...st[s.key] })), progress: Math.round((completed / STAGES.length) * 100), completed_stages: completed,
    provisioning: items(l), provisioning_pending: requiredPending(l).map((i) => i.label), provisioning_completed_at: st.provisioning.completed_at,
    acknowledged_at: l.acknowledged_at, ack_name: l.ack_name, ack_history: p.ack_history, asset_history: p.asset_history,
    training: p.training, attendance: { ...p.attendance, live: attendanceEvaluation(e, l.probation_end) },
    feedback: { ...p.feedback, entries, hidden: (p.feedback.entries as Row[]).length - entries.length },
    final: p.final, extensions: p.extensions, reopens: p.reopens, onboarding_status: l.onboarding_status, is_self: self,
    can: permsFor(u, e, l),
  };
}

function permsFor(u: SessionUser, e: Row, l: Row): Row {
  const self = e.id === u.employee_id;
  const finalised = FINAL.includes(l.probation_status);
  const hrLike = u.role === 'super_admin' || u.role === 'hr';
  return {
    edit: !self && can(u, 'provisioning', 'edit') && !finalised,
    assets: !self && can(u, 'provisioning', 'edit'),
    decide: !self && can(u, 'provisioning', 'approve') && !finalised,
    confirm: !self && can(u, 'provisioning', 'approve') && !finalised && u.role !== 'manager',
    reopen: !self && hrLike && can(u, 'provisioning', 'approve') && !finalised,
    feedback_kinds: finalised ? [] : [
      ...(self ? ['self'] : []),
      ...(!self && (e.manager_id && e.manager_id === u.employee_id || (u.role === 'manager' && can(u, 'provisioning', 'approve')) || u.role === 'super_admin') ? ['manager'] : []),
      ...(!self && hrLike ? ['hr'] : []),
    ],
    acknowledge: self && !l.acknowledged_at,
  };
}

function load(u: SessionUser, id: string): { e: Row; l: Row; p: Row } {
  if (!can(u, 'provisioning', 'view') && !can(u, 'onboarding', 'view')) forbid();
  const e = scopedEmployee(u, id);
  const l = lifeRow(e);
  return { e, l, p: probOf(l) };
}
function requireStage(l: Row, p: Row, key: StageKey): void {
  const st = stageState(l, p)[key];
  if (FINAL.includes(l.probation_status)) bad('The probation decision has been recorded; this lifecycle is closed.');
  if (st.status === 'locked') bad(`${STAGES.find((s) => s.key === key)!.label} is locked until the previous stage is completed.`);
}
function editor(u: SessionUser, e: Row): void {
  need(u, 'provisioning', 'edit');
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
}
const hist = (p: Row, key: string, entry: Row) => { p[key] = [...(p[key] ?? []), { at: now(), ...entry }].slice(-300); };
const out = (u: SessionUser, e: Row) => probationView(u, empRow(e.id)!);

// ───────── list / detail ─────────
probationRouter.get('/probation', h((req, res) => {
  const u = req.user;
  if (!can(u, 'provisioning', 'view')) forbid();
  const sc = empScopeSql(u, 'e', req.query.branch);
  const rows = all(`SELECT e.* FROM employees e WHERE ${sc.sql} AND e.status != 'exited' ORDER BY e.doj DESC`, ...sc.params).map((e) => {
    const v = probationView(u, e);
    return { employee: v.employee, probation_start: v.probation_start, probation_end: v.probation_end, probation_status: v.probation_status, progress: v.progress,
      stage: v.stages.find((s: Row) => s.status !== 'completed')?.label ?? 'Completed', stages: v.stages.map((s: Row) => ({ key: s.key, status: s.status })),
      provisioning_done: v.stages[1].status === 'completed', acknowledged_at: v.acknowledged_at, is_self: v.is_self };
  });
  const today = ist().date, soon = addDays(today, 15);
  const open = rows.filter((r) => !FINAL.includes(r.probation_status));
  res.json({
    rows,
    counts: {
      pending_provisioning: open.filter((r) => !r.provisioning_done).length,
      active: open.length,
      review_due: open.filter((r) => r.probation_end <= soon || r.stages.slice(0, 5).every((s: Row) => s.status === 'completed')).length,
      confirmed: rows.filter((r) => r.probation_status === 'confirmed').length,
    },
  });
}));
probationRouter.get('/probation/:id', h((req, res) => { const { e } = load(req.user, String(req.params.id)); res.json(probationView(req.user, e)); }));

// ───────── stage 2: provisioning / assets ─────────
const ASSET_STATUS = ['pending', 'issued', 'not_required'];
function applyAsset(u: SessionUser, e: Row, key: string | null, body: Row, ip?: string): void {
  const l = lifeRow(e), p = probOf(l);
  const list = items(l);
  let item = key ? list.find((x) => x.key === key) : undefined;
  if (key && !item) bad('Unknown provisioning item.');
  const status = body.status === undefined ? item?.status ?? 'pending' : ASSET_STATUS.includes(body.status) ? body.status : bad('Invalid status.');
  const label = body.label === undefined ? item?.label : str(body.label, 80);
  if (!label) bad('Asset name is required.');
  const issue = body.issue_date === undefined ? item?.issue_date ?? null : str(body.issue_date, 10) || null;
  if (issue && (!isDate(issue) || issue > ist().date)) bad('Issue date must be a valid date, not in the future.');
  const tag = body.tag === undefined ? item?.tag ?? null : str(body.tag, 60) || null;
  const ref = body.ref === undefined ? item?.ref ?? null : str(body.ref, 120) || null;
  if (tag && list.some((x) => x.key !== key && x.tag && String(x.tag).toLowerCase() === tag.toLowerCase())) bad('Another item already uses this asset tag.');
  const before = item ? { ...item } : null;
  if (!item) { item = { key: 'a' + uid('').slice(-8), label, status, ref, tag, issue_date: null, custom: true }; list.push(item); }
  Object.assign(item, { label, status, ref, tag, issue_date: status === 'issued' ? issue ?? ist().date : status === 'not_required' ? null : issue, at: now(), by: u.name });
  tx(() => {
    // any change after acknowledgement asks the employee to acknowledge again; an item back to pending reopens provisioning
    if (status === 'pending' && p.provisioning.completed_at) p.provisioning = { ...p.provisioning, completed_at: null, completed_by: null, reopened_reason: `${label} set back to pending` };
    hist(p, 'asset_history', { by: u.name, action: before ? 'Updated' : 'Added', item: label, from: before ? { status: before.status, tag: before.tag ?? null, ref: before.ref } : null, to: { status, tag, ref, issue_date: item!.issue_date } });
    run('UPDATE lifecycle SET provisioning = ?, acknowledged_at = NULL, ack_name = NULL WHERE employee_id = ?', JSON.stringify(list), e.id);
    saveProb(e.id, p);
    audit(u, before ? 'PROVISIONING_UPDATED' : 'PROVISIONING_ITEM_ADDED', 'lifecycle', e.id, { item: label, status, ref, tag }, { branch: e.branch_id, ip });
  });
  if (l.acknowledged_at) notifyEmployee(e.id, 'Please acknowledge your assets again', `${label} was changed after your acknowledgement.`, '/provisioning');
}
probationRouter.post('/probation/:id/assets', h((req, res) => {
  const { e } = load(req.user, String(req.params.id)); editor(req.user, e);
  applyAsset(req.user, e, null, req.body ?? {}, req.ip); res.status(201).json(out(req.user, e));
}));
probationRouter.put('/probation/:id/assets/:key', h((req, res) => {
  const { e } = load(req.user, String(req.params.id)); editor(req.user, e);
  applyAsset(req.user, e, String(req.params.key), req.body ?? {}, req.ip); res.json(out(req.user, e));
}));
// legacy route kept for existing screens and integrations
probationRouter.patch('/lifecycle/:id/provisioning', h((req, res) => {
  const { e } = load(req.user, String(req.params.id)); editor(req.user, e);
  applyAsset(req.user, e, String(req.body?.key ?? ''), { status: req.body?.status, ref: req.body?.ref }, req.ip);
  res.json(out(req.user, e));
}));
probationRouter.post('/probation/:id/stages/provisioning/complete', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id)); editor(u, e);
  requireStage(l, p, 'provisioning');
  const pend = requiredPending(l);
  if (pend.length) bad(`Required items are still pending: ${pend.map((i) => i.label).join(', ')}. Issue them or mark them not required.`);
  p.provisioning = { completed_at: now(), completed_by: u.name };
  saveProb(e.id, p);
  audit(u, 'PROVISIONING_COMPLETED', 'lifecycle', e.id, { employee: e.code }, { branch: e.branch_id, ip: req.ip });
  res.json(out(u, e));
}));
probationRouter.post('/lifecycle/:id/acknowledge', h((req, res) => {
  const u = req.user;
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id !== u.employee_id) forbid('Only the employee can acknowledge receipt of their own provisioned items.');
  const l = lifeRow(e), p = probOf(l);
  if (requiredPending(l).length) bad('Some items are still pending issue. You can acknowledge once every item is issued or marked not required.');
  const name = str(req.body?.name, 120);
  if (!req.body?.agree || name.toLowerCase() !== String(e.name).toLowerCase()) bad('Type your full name exactly as on record and tick the declaration to acknowledge.');
  const issued = items(l).filter((i) => i.status === 'issued').map((i) => `${i.label}${i.tag ? ` (${i.tag})` : ''}`);
  tx(() => {
    run('UPDATE lifecycle SET acknowledged_at = ?, ack_name = ? WHERE employee_id = ?', now(), name, e.id);
    hist(p, 'ack_history', { name, by: u.name, items: issued });
    saveProb(e.id, p);
    audit(u, 'PROVISIONING_ACKNOWLEDGED', 'lifecycle', e.id, { items: issued }, { branch: e.branch_id, ip: req.ip });
  });
  res.json(out(u, e));
}));

// ───────── stage 3: LMS training ─────────
const T_STATUS = ['assigned', 'in_progress', 'completed'], A_STATUS = ['not_required', 'pending', 'passed', 'failed'];
probationRouter.post('/probation/:id/training', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id)); editor(u, e);
  requireStage(l, p, 'training');
  const course = req.body?.course_id ? getRec('courses', String(req.body.course_id)) : undefined;
  if (req.body?.course_id && !course) bad('Course not found in the LMS.');
  const title = course?.data.title ?? str(req.body?.title, 120);
  if (!title) bad('Choose an LMS course or enter a training name.');
  if ((p.training.items as Row[]).some((t) => t.title.toLowerCase() === String(title).toLowerCase())) bad('This training is already assigned.');
  p.training.items.push({ key: 't' + uid('').slice(-8), course_id: course?.id ?? null, title, description: str(req.body?.description, 500) || course?.data.description || null,
    status: 'assigned', assessment: req.body?.assessment_required === false ? 'not_required' : 'pending', score: null, assigned_at: now(), assigned_by: u.name, history: [{ at: now(), by: u.name, action: 'Assigned' }] });
  p.training.completed_at = null;
  saveProb(e.id, p);
  audit(u, 'PROBATION_TRAINING_ASSIGNED', 'lifecycle', e.id, { training: title }, { branch: e.branch_id });
  notifyEmployee(e.id, 'Training assigned', `${title} has been assigned to you as part of your probation.`, '/provisioning');
  res.status(201).json(out(u, e));
}));
probationRouter.put('/probation/:id/training/:key', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id)); editor(u, e);
  requireStage(l, p, 'training');
  const t = (p.training.items as Row[]).find((x) => x.key === req.params.key);
  if (!t) bad('Training not found.');
  const status = req.body?.status === undefined ? t!.status : T_STATUS.includes(req.body.status) ? req.body.status : bad('Invalid training status.');
  const assessment = req.body?.assessment === undefined ? t!.assessment : A_STATUS.includes(req.body.assessment) ? req.body.assessment : bad('Invalid assessment status.');
  let score = req.body?.score === undefined ? t!.score : req.body.score === null || req.body.score === '' ? null : Number(req.body.score);
  if (score !== null && (!Number.isFinite(score) || score < 0 || score > 100)) bad('Assessment score must be between 0 and 100.');
  if ((assessment === 'passed' || assessment === 'failed') && score === null) bad('Enter the assessment score.');
  if (assessment === 'not_required' || assessment === 'pending') score = null;
  Object.assign(t!, { status, assessment, score, updated_at: now(), updated_by: u.name, completed_at: status === 'completed' ? t!.completed_at ?? now() : null });
  t!.history = [...(t!.history ?? []), { at: now(), by: u.name, action: 'Updated', status, assessment, score }].slice(-50);
  p.training.completed_at = null;
  saveProb(e.id, p);
  audit(u, 'PROBATION_TRAINING_UPDATED', 'lifecycle', e.id, { training: t!.title, status, assessment, score }, { branch: e.branch_id });
  res.json(out(u, e));
}));
probationRouter.post('/probation/:id/stages/training/complete', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id)); editor(u, e);
  requireStage(l, p, 'training');
  const list = p.training.items as Row[];
  const remarks = str(req.body?.remarks, 400);
  if (!list.length && !remarks) bad('Assign at least one training, or record why no training is needed.');
  const open = list.filter((t) => t.status !== 'completed' || t.assessment === 'pending');
  if (open.length) bad(`Finish these trainings and their assessments first: ${open.map((t) => t.title).join(', ')}.`);
  Object.assign(p.training, { completed_at: now(), completed_by: u.name, remarks: remarks || null });
  saveProb(e.id, p);
  audit(u, 'PROBATION_TRAINING_COMPLETED', 'lifecycle', e.id, { trainings: list.length, remarks }, { branch: e.branch_id });
  res.json(out(u, e));
}));

// ───────── stage 4: attendance evaluation ─────────
probationRouter.post('/probation/:id/stages/attendance/complete', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id)); editor(u, e);
  requireStage(l, p, 'attendance');
  const remarks = str(req.body?.remarks, 600);
  if (remarks.length < 5) bad('Write the manager / HR remarks on attendance.');
  const snap = attendanceEvaluation(e, l.probation_end);
  p.attendance = { completed_at: now(), completed_by: u.name, remarks, snapshot: snap, history: [...(p.attendance.history ?? []), { at: now(), by: u.name, remarks, snapshot: snap }].slice(-20) };
  saveProb(e.id, p);
  audit(u, 'PROBATION_ATTENDANCE_EVALUATED', 'lifecycle', e.id, { ...snap, remarks }, { branch: e.branch_id });
  res.json(out(u, e));
}));

// ───────── stage 5: feedback ─────────
probationRouter.post('/probation/:id/feedback', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id));
  requireStage(l, p, 'feedback');
  const kind = String(req.body?.kind ?? '');
  if (!permsFor(u, e, l).feedback_kinds.includes(kind)) forbid(kind === 'self' ? 'Only the employee can give self-feedback.' : kind === 'hr' ? 'HR feedback is given by HR or the Super Administrator.' : 'Manager feedback is given by the reporting manager.');
  const ratings: Row = {};
  for (const k of RATING_KEYS) {
    const v = Number(req.body?.ratings?.[k]);
    if (!Number.isInteger(v) || v < 1 || v > 5) bad(`Rate ${k.replace('_', ' ')} from 1 to 5.`);
    ratings[k] = v;
  }
  const rec = String(req.body?.recommendation ?? '');
  if (kind !== 'self' && !['confirm', 'extend', 'not_confirm'].includes(rec)) bad('Choose a recommendation: confirm, extend or do not confirm.');
  const entry: Row = { id: uid('fb'), kind, ratings, average: Math.round((Object.values(ratings).reduce((a: number, b) => a + Number(b), 0) / RATING_KEYS.length) * 10) / 10,
    strengths: str(req.body?.strengths, 800), improvements: str(req.body?.improvements, 800), remarks: str(req.body?.remarks, 800),
    recommendation: kind === 'self' ? null : rec, by: u.name, by_id: u.id, at: now() };
  if (kind !== 'self' && !entry.strengths && !entry.improvements) bad('Write the strengths or the areas to improve.');
  p.feedback.entries.push(entry);
  const since = p.feedback.since ?? '';
  const kinds = new Set((p.feedback.entries as Row[]).filter((f) => f.at > since).map((f) => f.kind));
  if (kinds.has('manager') && kinds.has('hr') && !p.feedback.completed_at) Object.assign(p.feedback, { completed_at: now(), completed_by: 'System (manager and HR feedback received)' });
  saveProb(e.id, p);
  audit(u, 'PROBATION_FEEDBACK_SUBMITTED', 'lifecycle', e.id, { kind, average: entry.average, recommendation: entry.recommendation }, { branch: e.branch_id });
  res.status(201).json(out(u, e));
}));

// ───────── stage 6: final review ─────────
export function finalDecision(u: SessionUser, e: Row, body: Row, ip?: string): void {
  need(u, 'provisioning', 'approve');
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const l = lifeRow(e), p = probOf(l);
  if (l.probation_status === 'confirmed') bad('This employee is already confirmed.');
  if (l.probation_status === 'not_confirmed') bad('A “do not confirm” decision has already been recorded.');
  const action = String(body.action ?? '');
  const remarks = str(body.remarks, 600);
  const st = stageState(l, p);
  const earlier = STAGES.slice(1, 5).filter((s) => st[s.key].status !== 'completed').map((s) => s.label);
  if (action === 'confirm' || action === 'not_confirm') {
    if (u.role === 'manager') forbid('Managers can recommend; the confirmation decision is recorded by HR.');
    if (earlier.length) bad(`Complete these stages before the final decision: ${earlier.join(', ')}.`);
  }
  if (action === 'confirm') {
    if (l.onboarding_status !== 'completed') bad('Complete onboarding and KYC before confirming probation.');
    const date = str(body.confirmation_date, 10) || ist().date;
    if (!isDate(date) || date < e.doj) bad('Confirmation date must be a valid date on or after the joining date.');
    tx(() => {
      p.final = { decision: 'confirmed', confirmation_date: date, at: now(), by: u.name, by_role: u.role, remarks: remarks || null };
      saveProb(e.id, p);
      run("UPDATE lifecycle SET probation_status = 'confirmed', probation_remarks = ?, probation_by = ? WHERE employee_id = ?", remarks || null, u.name, e.id);
      run("UPDATE employees SET status = 'active', updated_at = ? WHERE id = ? AND status = 'probation'", now(), e.id);
      audit(u, 'PROBATION_CONFIRMED', 'lifecycle', e.id, { confirmation_date: date, remarks }, { branch: e.branch_id, ip });
    });
    notifyEmployee(e.id, 'Probation confirmed', `Congratulations — your employment has been confirmed with effect from ${date}.`, '/provisioning');
  } else if (action === 'not_confirm') {
    if (remarks.length < 10) bad('Record the reason for not confirming employment (at least 10 characters).');
    tx(() => {
      p.final = { decision: 'not_confirmed', at: now(), by: u.name, by_role: u.role, remarks };
      saveProb(e.id, p);
      run("UPDATE lifecycle SET probation_status = 'not_confirmed', probation_remarks = ?, probation_by = ? WHERE employee_id = ?", remarks, u.name, e.id);
      audit(u, 'PROBATION_NOT_CONFIRMED', 'lifecycle', e.id, { remarks }, { branch: e.branch_id, ip });
    });
    notifyEmployee(e.id, 'Probation review outcome', 'HR has recorded the outcome of your probation review. HR will discuss the next steps with you.', '/provisioning');
  } else if (action === 'extend') {
    let to = str(body.extend_to, 10);
    const months = Number(body.extend_months || 0), days = Number(body.extend_days || 0);
    if (!to && (months > 0 || days > 0)) {
      if (months > 12 || days > 365) bad('An extension cannot be longer than 12 months.');
      const d = new Date(l.probation_end + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + Math.floor(months)); to = addDays(d.toISOString().slice(0, 10), Math.floor(days));
    }
    if (!isDate(to) || to <= l.probation_end) bad('The revised probation end date must be after the current end date.');
    if (!remarks) bad('Give a reason for extending probation.');
    tx(() => {
      hist(p, 'extensions', { from: l.probation_end, to, duration_days: Math.round((Date.parse(to) - Date.parse(l.probation_end)) / 864e5), reason: remarks, by: u.name });
      saveProb(e.id, p);
      run("UPDATE lifecycle SET probation_status = 'extended', probation_end = ?, probation_remarks = ?, probation_by = ? WHERE employee_id = ?", to, remarks, u.name, e.id);
      audit(u, 'PROBATION_EXTENDED', 'lifecycle', e.id, { from: l.probation_end, to, remarks }, { branch: e.branch_id, ip });
    });
    notifyEmployee(e.id, 'Probation extended', `Your probation now ends on ${to}.`, '/provisioning');
  } else bad('Choose confirm, extend or do not confirm.');
}
probationRouter.post('/probation/:id/final', h((req, res) => {
  const { e } = load(req.user, String(req.params.id));
  finalDecision(req.user, e, req.body ?? {}, req.ip); res.json(out(req.user, e));
}));
// legacy route: same rules as the final review
probationRouter.post('/lifecycle/:id/probation', h((req, res) => {
  const { e } = load(req.user, String(req.params.id));
  finalDecision(req.user, e, req.body ?? {}, req.ip);
  res.json({ ...out(req.user, e), probation_status: get('SELECT probation_status s FROM lifecycle WHERE employee_id = ?', e.id)!.s });
}));

// ───────── reopen a completed stage (HR / Super Administrator, reason required) ─────────
probationRouter.post('/probation/:id/reopen', h((req, res) => {
  const u = req.user; const { e, l, p } = load(u, String(req.params.id));
  if (!permsFor(u, e, l).reopen) forbid(FINAL.includes(l.probation_status) ? 'The probation decision has been recorded; stages can no longer be reopened.' : 'Only HR or the Super Administrator can reopen a stage.');
  const stage = String(req.body?.stage ?? '') as StageKey;
  const idx = STAGES.findIndex((s) => s.key === stage);
  if (idx < 1 || idx > 4) bad('Choose a stage to reopen: provisioning, training, attendance or feedback.');
  const reason = str(req.body?.reason, 400);
  if (reason.length < 5) bad('A reason is required to reopen a stage.');
  if (stageState(l, p)[stage].status !== 'completed') bad('This stage is not completed.');
  // reopening a stage also reopens every later stage, so the order is kept
  for (const s of STAGES.slice(idx, 5)) {
    const node = p[s.key] ?? {};
    if (node.completed_at) p[s.key] = { ...node, completed_at: null, completed_by: null };
  }
  // reopened feedback needs fresh manager and HR feedback; earlier entries stay as history
  if (idx <= 4) p.feedback = { ...p.feedback, since: now() };
  hist(p, 'reopens', { stage: STAGES[idx].label, reason, by: u.name });
  saveProb(e.id, p);
  audit(u, 'PROBATION_STAGE_REOPENED', 'lifecycle', e.id, { stage: STAGES[idx].label, reason }, { branch: e.branch_id, ip: req.ip });
  res.json(out(u, e));
}));
