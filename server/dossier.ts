// 360° Dossier additions: monthly attendance calendar with summaries, and the Tasks & Projects, Performance, Training & LMS
// and probation sections. Same access rule as the dossier itself; each section also needs that module's view permission
// (or the employee's own login). Read-only.
import express from 'express';
import type { Request, Response } from 'express';
import { all, get } from './db.ts';
import type { Row } from './db.ts';
import { forbid, notFound, can, need, audit, ist, isMonth, inEmpScope, monthDays, addDays } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { canSeeEmployee } from './privacy.ts';
import { recs, shiftFor, holidaySet, balances } from './domain.ts';
import { probationView } from './probation.ts';

export const dossierRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function subject(u: SessionUser, id: string): { e: Row; self: boolean } {
  need(u, 'dossier', 'view');
  const e = get('SELECT * FROM employees WHERE id = ?', id);
  if (!e) notFound('Employee not found');
  const self = e!.id === u.employee_id;
  if (!self && !canSeeEmployee(u, e!.id)) notFound('Employee not found');
  if (!self && (u.role === 'employee' || !inEmpScope(u, e))) forbid('This dossier is outside your access.');
  return { e: e!, self };
}
const sees = (u: SessionUser, self: boolean, module: string) => self || can(u, module, 'view');
const strip = (r: Row) => ({ id: r.id, status: r.status, created_at: r.created_at, updated_at: r.updated_at, data: (({ history: _h, receipt: _r, image: _i, ...d }) => d)(r.data) });

// ───────── attendance calendar ─────────
dossierRouter.get('/dossier/:id/calendar', h((req, res) => {
  const u = req.user;
  const { e, self } = subject(u, String(req.params.id));
  if (!sees(u, self, 'attendance')) forbid('Attendance is not visible to your role.');
  const today = ist().date;
  const month = isMonth(req.query.month) ? String(req.query.month) : today.slice(0, 7);
  const days = monthDays(month);
  const from = days[0], to = days[days.length - 1];
  const shift = shiftFor(e);
  const hol = holidaySet(e.branch_id);
  const att = new Map(all('SELECT date, punch_in, punch_out, status, work_minutes, late_minutes, early_leave_minutes AS early_minutes, source FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ?', e.id, from, to).map((a) => [a.date, a]));
  const leaves = recs('leave-requests', "AND employee_id = ? AND status IN ('approved','pending')", e.id).filter((l) => l.data.from_date <= to && l.data.to_date >= from);
  const leaveOn = (d: string) => leaves.find((l) => l.data.from_date <= d && l.data.to_date >= d);
  const out = days.map((d) => {
    const a = att.get(d), lv = leaveOn(d), wd = DOW[new Date(d + 'T00:00:00Z').getUTCDay()];
    let status: string;
    if (a && ['present', 'late', 'half_day'].includes(a.status)) status = a.status === 'late' ? 'late' : a.status === 'half_day' ? 'half_day' : 'present';
    else if (lv && lv.status === 'approved') status = 'leave';
    else if (hol.has(d)) status = 'holiday';
    else if (wd === shift.weekly_off) status = 'weekly_off';
    else if (a) status = a.status;            // absent / on_leave / other recorded statuses
    else if (d > today || d < e.doj || (e.exit_date && d > e.exit_date)) status = 'none';
    else if (d === today) status = 'today';
    else status = 'absent';
    return { date: d, weekday: wd, status, holiday: hol.get(d) ?? null, leave: lv ? { type: lv.data.leave_type, status: lv.status, half_day: !!lv.data.half_day } : null,
      punch_in: a?.punch_in ?? null, punch_out: a?.punch_out ?? null, work_minutes: a?.work_minutes ?? null, late_minutes: a?.late_minutes ?? 0, early_minutes: a?.early_minutes ?? 0, missing_punch: !!(a?.punch_in && !a?.punch_out && d < today), source: a?.source ?? null };
  });
  const count = (s: string) => out.filter((x) => x.status === s).length;
  const worked = out.reduce((t, x) => t + (x.work_minutes ?? 0), 0);
  const presentDays = out.filter((x) => ['present', 'late', 'half_day'].includes(x.status));
  const corrections = recs('attendance-corrections', 'AND employee_id = ?', e.id).filter((c) => c.data.date >= from && c.data.date <= to).map(strip);
  const passes = sees(u, self, 'gate_pass') ? recs('gate-passes', 'AND employee_id = ?', e.id).filter((g) => g.data.date >= from && g.data.date <= to).map(strip) : null;
  if (!self) audit(u, 'DOSSIER_CALENDAR_VIEWED', 'employee', e.id, { code: e.code, month }, { branch: e.branch_id });
  res.json({
    month, prev: addDays(from, -1).slice(0, 7), next: addDays(to, 1).slice(0, 7), employee: { id: e.id, name: e.name, code: e.code },
    shift: { name: shift.name, start_time: shift.start_time, end_time: shift.end_time, grace_minutes: shift.grace_minutes, weekly_off: shift.weekly_off },
    days: out,
    summary: { present: count('present'), late: count('late'), half_day: count('half_day'), absent: count('absent'), leave: count('leave'), holiday: count('holiday'), weekly_off: count('weekly_off'),
      worked_minutes: worked, avg_minutes: presentDays.length ? Math.round(worked / presentDays.length) : 0, late_minutes: out.reduce((t, x) => t + (x.late_minutes || 0), 0),
      early_departures: out.filter((x) => (x.early_minutes || 0) > 0).length, missing_punches: out.filter((x) => x.missing_punch).length },
    leave_balances: sees(u, self, 'leave') ? balances(e.id, Number(month.slice(0, 4))) : null,
    corrections, gate_passes: passes,
  });
}));

// ───────── tasks, performance, training, probation ─────────
dossierRouter.get('/dossier/:id/extra', h((req, res) => {
  const u = req.user;
  const { e, self } = subject(u, String(req.params.id));
  const by = (c: string) => recs(c, 'AND employee_id = ? ORDER BY created_at DESC LIMIT 100', e.id);
  let tasks: Row | null = null;
  if (sees(u, self, 'tasks')) {
    const list = by('tasks');
    const projIds = new Set(list.map((t) => t.data.project_id).filter(Boolean));
    const projects = recs('projects').filter((p) => projIds.has(p.id) || (Array.isArray(p.data.members) && p.data.members.includes(e.id))).map((p) => ({ id: p.id, status: p.status, name: p.data.name, client: p.data.client ?? null, end_date: p.data.end_date ?? null, tasks: list.filter((t) => t.data.project_id === p.id).length }));
    const today = ist().date;
    tasks = { rows: list.map((t) => ({ ...strip(t), project: projects.find((p) => p.id === t.data.project_id)?.name ?? null })), projects,
      summary: { total: list.length, open: list.filter((t) => !['done', 'cancelled'].includes(t.status)).length, done: list.filter((t) => t.status === 'done').length, overdue: list.filter((t) => !['done', 'cancelled'].includes(t.status) && t.data.due_date && t.data.due_date < today).length } };
  }
  let performance: Row | null = null;
  if (sees(u, self, 'performance')) {
    const fb = by('feedback-360');
    const ratings = fb.map((f) => Number(f.data.rating)).filter((n) => n >= 1 && n <= 5);
    performance = {
      goals: by('goals').map(strip), reviews: by('reviews').map(strip), appraisals: by('appraisals').map(strip), pips: by('pips').map(strip), promotions: by('promotions').map(strip),
      // 360° feedback without the names of the people who gave it
      feedback_360: { count: fb.length, avg_rating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
        items: fb.slice(0, 20).map((f) => ({ id: f.id, at: f.created_at, relationship: f.data.relationship ?? null, rating: f.data.rating ?? null, strengths: f.data.strengths ?? null, improvements: f.data.improvements ?? null })) },
    };
  }
  let training: Row | null = null, probation: Row | null = null;
  const lc = get('SELECT employee_id FROM lifecycle WHERE employee_id = ?', e.id);
  const pv = lc && (self || can(u, 'provisioning', 'view') || can(u, 'onboarding', 'view')) ? probationView(u, e) : null;
  if (sees(u, self, 'training')) {
    const courses = new Map(recs('courses').map((c) => [c.id, c.data]));
    const sessions = recs('training-sessions').filter((s) => String(s.data.attendees ?? '').toLowerCase().includes(String(e.code).toLowerCase()) || String(s.data.attendees ?? '').toLowerCase().includes(String(e.name).toLowerCase()))
      .map((s) => ({ id: s.id, status: s.status, date: s.data.date, course: courses.get(s.data.course_id)?.title ?? null, venue: s.data.venue ?? null }));
    const mandatory = [...courses.entries()].filter(([, c]) => c.mandatory).map(([id, c]) => ({ id, title: c.title }));
    const items = (pv?.training?.items ?? []) as Row[];
    training = { probation_training: items, sessions, mandatory_courses: mandatory,
      summary: { assigned: items.length, completed: items.filter((t) => t.status === 'completed').length, passed: items.filter((t) => t.assessment === 'passed').length, sessions: sessions.length } };
  }
  if (pv) probation = { status: pv.probation_status, end: pv.probation_end, progress: pv.progress, current_stage: pv.current_stage, stages: pv.stages, extensions: pv.extensions, reopens: pv.reopens, final: pv.final, asset_history: pv.asset_history, ack_history: pv.ack_history, provisioning: pv.provisioning, acknowledged_at: pv.acknowledged_at };
  // the employee's own issued letters (HR sees all letters in the main dossier)
  const letters = self ? recs('hr-letters', 'AND employee_id = ? ORDER BY created_at DESC', e.id).filter((l) => !l.status || ['issued', 'cancelled'].includes(l.status)).map((l) => ({ id: l.id, status: l.status ?? 'issued', letter_type: l.data.letter_type, ref_no: l.data.ref_no, issue_date: l.data.issue_date })) : null;
  res.json({ tasks, performance, training, probation, letters, can_change_role: u.role === 'super_admin' });
}));
