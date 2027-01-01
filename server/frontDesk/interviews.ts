// Front Desk — Interview Candidate Check-in. Reads the day's interviews from the existing recruitment 'candidates' records
// (no separate candidate database) and tracks only the reception side: arrival, waiting, interview start / end and departure.
// Reception never sees salary expectations, offers, feedback, results, scores, résumés or the candidate's contact details,
// and never changes the candidate's stage or interview result.
import express from 'express';
import { all, get, run, now, uid, tx } from '../db.ts';
import type { Row } from '../db.ts';
import { HttpError, bad, forbid, notFound, audit, str, ist, isDate, notifyUser } from '../util.ts';
import type { SessionUser } from '../util.ts';
import { canSeeEmployee } from '../privacy.ts';
import { h, needFd, requireSub, fdBranchAllowed, fdSettings, nextNumber, qrToken, pushHistory, registerSummary, registerReport } from './core.ts';
import type { FdScope, ReportQuery } from './core.ts';
import { INTERVIEW_STATUS, fdQr } from '../../shared/frontDesk.ts';

export const fdInterviewsRouter = express.Router();

const ROUND: Record<string, string> = { screening: 'Screening', technical: 'Technical', hr: 'HR' };
/** actions: allowed source statuses → target status */
const FLOW: Record<string, { from: string[]; to: string; label: string }> = {
  arrive: { from: ['expected'], to: 'arrived', label: 'Arrived at reception' },
  wait: { from: ['arrived'], to: 'waiting', label: 'Waiting for interview' },
  start: { from: ['arrived', 'waiting'], to: 'in_interview', label: 'Interview started' },
  complete: { from: ['in_interview'], to: 'completed', label: 'Interview completed' },
  depart: { from: ['arrived', 'waiting', 'completed'], to: 'departed', label: 'Departed' },
  no_show: { from: ['expected'], to: 'no_show', label: 'Marked no-show' },
};

/** candidates visible to this operator: branch in scope; candidates without a branch only for company-wide scope */
const candVisible = (s: FdScope, c: Row | undefined): boolean => !!c && (c.branch_id ? fdBranchAllowed(s, c.branch_id) : s.all);
const parseC = (r: Row): Row => ({ ...r, data: JSON.parse(r.data) });
function jobOf(id: unknown): { title: string | null; department: string | null } {
  const j = typeof id === 'string' ? get("SELECT data FROM records WHERE collection = 'job-openings' AND id = ?", id) : undefined;
  if (!j) return { title: null, department: null };
  const d = JSON.parse(j.data);
  return { title: d.title ?? null, department: d.department ?? null };
}
const branchName = (id: string | null) => (id ? get('SELECT name FROM branches WHERE id = ?', id)?.name ?? null : null);

/** exact (case-insensitive) match of the free-text interviewer name to one active employee in the operator's scope */
function matchInterviewer(u: SessionUser, s: FdScope, name: unknown): Row | null {
  const n = str(name, 120).trim().toLowerCase();
  if (!n) return null;
  const hits = all("SELECT id, name, branch_id FROM employees WHERE status != 'exited' AND lower(trim(name)) = ?", n)
    .filter((e) => (s.all || s.branches.includes(e.branch_id)) && canSeeEmployee(u, e.id));
  return hits.length === 1 ? hits[0] : null;
}

function passOf(visitId: string | null | undefined): Row {
  const v = visitId ? get('SELECT pass_no, qr_token, status, valid_until FROM fd_visits WHERE id = ?', visitId) : undefined;
  return { pass_no: v?.pass_no ?? null, pass_qr: v ? fdQr('V', v.qr_token) : null, pass_status: v?.status ?? null, pass_valid_until: v?.valid_until ?? null };
}
/** the reception-safe view of one interview: no feedback, result, salary, offer, résumé, phone or e-mail */
function view(u: SessionUser, s: FdScope, c: Row, iv: Row, ci: Row | undefined): Row {
  const job = jobOf(c.data.job_id);
  const interviewer = matchInterviewer(u, s, iv.interviewer);
  return {
    id: `${c.id}:${iv.id}`, candidate_id: c.id, interview_id: iv.id, name: c.data.name ?? 'Candidate', position: job.title, department: job.department,
    branch_id: c.branch_id ?? null, branch_name: branchName(c.branch_id ?? null), date: iv.date, time: iv.time ?? null, round: ROUND[iv.round] ?? iv.round ?? null,
    mode: iv.mode ?? null, location: iv.location ?? null, interviewer: iv.interviewer ?? null, interviewer_employee: interviewer ? { id: interviewer.id, name: interviewer.name } : null,
    status: ci?.status ?? 'expected', status_label: INTERVIEW_STATUS[ci?.status ?? 'expected'], arrived_at: ci?.arrived_at ?? null, started_at: ci?.started_at ?? null,
    completed_at: ci?.completed_at ?? null, departed_at: ci?.departed_at ?? null, visit_id: ci?.visit_id ?? null,
    ...passOf(ci?.visit_id),
  };
}

function listFor(u: SessionUser, s: FdScope, date: string, branch?: unknown): Row[] {
  const f = typeof branch === 'string' && branch && branch !== 'all' ? branch : null;
  const rows = all(`SELECT * FROM records r WHERE r.collection = 'candidates' AND EXISTS (SELECT 1 FROM json_each(r.data, '$.interviews') j WHERE json_extract(j.value, '$.date') = ?)`, date)
    .map(parseC).filter((c) => candVisible(s, c) && (!f || c.branch_id === f));
  const out: Row[] = [];
  for (const c of rows) for (const iv of (c.data.interviews ?? []) as Row[]) {
    if (iv.date !== date) continue;
    const ci = get('SELECT * FROM fd_interview_checkins WHERE candidate_id = ? AND interview_id = ?', c.id, iv.id);
    out.push(view(u, s, c, iv, ci));
  }
  return out.sort((a, b) => String(a.time ?? '99').localeCompare(String(b.time ?? '99')) || a.name.localeCompare(b.name));
}

fdInterviewsRouter.get('/front-desk/interviews', h((req, res) => {
  const u = req.user; const s = needFd(u); requireSub('interviews');
  const date = isDate(req.query.date) ? req.query.date : ist().date;
  let rows = listFor(u, s, date, req.query.branch);
  const st = str(req.query.status, 20);
  if (st === 'waiting') rows = rows.filter((r) => r.status === 'arrived' || r.status === 'waiting');
  else if (st && INTERVIEW_STATUS[st]) rows = rows.filter((r) => r.status === st);
  const q = str(req.query.q, 60).toLowerCase();
  if (q) rows = rows.filter((r) => [r.name, r.position, r.interviewer].some((x) => String(x ?? '').toLowerCase().includes(q)));
  res.json({ date, can_no_show: ['admin', 'hr', 'manager'].includes(s.mode), rows });
}));

function loadPair(s: FdScope, cid: string, iid: string): { c: Row; iv: Row } {
  const raw = get("SELECT * FROM records WHERE collection = 'candidates' AND id = ?", cid);
  const c = raw ? parseC(raw) : undefined;
  if (!candVisible(s, c)) notFound('Interview not found in your branches.');
  const iv = ((c!.data.interviews ?? []) as Row[]).find((i) => i.id === iid);
  if (!iv) notFound('Interview not found.');
  return { c: c!, iv: iv! };
}

/** HR users (and administrators) covering the candidate's branch */
function notifyHr(branchId: string | null, title: string, body: string, link: string): number {
  let n = 0;
  for (const r of all("SELECT u.id, a.branch_ids FROM users u LEFT JOIN user_access a ON a.user_id = u.id WHERE u.status = 'active' AND u.role IN ('hr','super_admin')")) {
    const scoped = r.branch_ids ? JSON.parse(r.branch_ids) as string[] : null;
    if (branchId && scoped && !scoped.includes(branchId)) continue;
    notifyUser(r.id, title, body, link); n++;
  }
  return n;
}

/** A temporary visitor pass for the candidate (category 'Interview candidate'). The candidate's real phone number is never
 *  copied into the visitor register: the register's mandatory unique mobile column gets a non-dialable placeholder
 *  'CAND-<candidate id>', so the same candidate maps to one visitor row without exposing contact details to reception. */
function issuePass(u: SessionUser, c: Row, iv: Row, hostId: string | null): string {
  const branch = c.branch_id ?? u.branch_id;
  if (!branch) bad('This candidate has no branch, so a visitor pass cannot be numbered. Set the branch in Recruitment.');
  const ph = `CAND-${c.id}`;
  const t = now();
  run(`INSERT INTO fd_visitors (id, mobile, name, company, visits, last_visit_at, created_at, updated_at) VALUES (?,?,?,?,1,?,?,?)
    ON CONFLICT(mobile) DO UPDATE SET name = excluded.name, visits = visits + 1, last_visit_at = excluded.last_visit_at, updated_at = excluded.updated_at`,
    uid('fdv'), ph, c.data.name ?? 'Candidate', null, t, t, t);
  const visitorId = get('SELECT id FROM fd_visitors WHERE mobile = ?', ph)!.id;
  const open = get("SELECT id FROM fd_visits WHERE visitor_id = ? AND status = 'checked_in'", visitorId);
  if (open) return open.id;
  const host = hostId ? get('SELECT id, department FROM employees WHERE id = ?', hostId) : undefined;
  const id = uid('fdvis');
  const validUntil = new Date(Date.parse(t) + fdSettings().visitors.pass_validity_hours * 3600e3).toISOString();
  const job = jobOf(c.data.job_id);
  run(`INSERT INTO fd_visits (id, pass_no, qr_token, visitor_id, branch_id, name, mobile, company, category, purpose, host_employee_id, department, valid_until,
      checked_in_at, status, source, candidate_id, interview_id, receptionist_id, receptionist_name, history, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, nextNumber('visitor', branch!), qrToken(), visitorId, branch, c.data.name ?? 'Candidate', ph, null, 'Interview candidate',
    `Interview — ${ROUND[iv.round] ?? iv.round ?? ''}${job.title ? ` (${job.title})` : ''}`.slice(0, 200), host?.id ?? null, host?.department ?? job.department, validUntil,
    t, 'checked_in', 'interview', c.id, iv.id, u.employee_id ?? null, u.name, JSON.stringify(pushHistory({ history: [] }, u, 'Checked in (interview candidate)')), u.id, t, t);
  return id;
}

fdInterviewsRouter.post('/front-desk/interviews/:cid/:iid/:action', h((req, res) => {
  const u = req.user;
  const action = String(req.params.action);
  const step = FLOW[action] ?? (action === 'pass' ? null : notFound('Unknown action'));
  // no-show is a recruitment decision: HR, administrators and branch managers (who may only view the desk) record it
  const s = needFd(u, action === 'no_show' ? 'view' : action === 'arrive' || action === 'pass' ? 'create' : 'edit');
  requireSub('interviews');
  if (action === 'no_show' && !['admin', 'hr', 'manager'].includes(s.mode)) forbid('Only HR, administrators or managers can mark a candidate as a no-show.');
  const out = tx(() => {
    const { c, iv } = loadPair(s, String(req.params.cid), String(req.params.iid));
    if (action !== 'pass' && iv.date !== ist().date && action !== 'no_show') throw new HttpError(409, `This interview is scheduled for ${iv.date}; check-in is recorded only on the day.`);
    let ci = get('SELECT * FROM fd_interview_checkins WHERE candidate_id = ? AND interview_id = ?', c.id, iv.id);
    const from = ci?.status ?? 'expected';
    const t = now();
    const interviewer = matchInterviewer(u, s, iv.interviewer);
    let notified: Row = {};
    if (action === 'pass') {
      if (!ci || !['arrived', 'waiting', 'in_interview', 'completed'].includes(ci.status)) throw new HttpError(409, 'Mark the candidate as arrived first.');
      if (ci.visit_id && get("SELECT id FROM fd_visits WHERE id = ? AND status = 'checked_in'", ci.visit_id)) throw new HttpError(409, 'A visitor pass is already active for this candidate.');
      if (!fdSettings().modules.visitors) throw new HttpError(409, 'Visitor Management is switched off, so passes cannot be issued.');
      const visit = issuePass(u, c, iv, interviewer?.id ?? u.employee_id ?? null);
      run('UPDATE fd_interview_checkins SET visit_id = ?, history = ?, updated_by = ?, updated_at = ? WHERE id = ?', visit, JSON.stringify(pushHistory(ci, u, 'Visitor pass issued')), u.id, t, ci.id);
      audit(u, 'FD_INTERVIEW_PASS', 'candidates', c.id, { interview: iv.id, visit }, { branch: c.branch_id, ip: req.ip });
    } else {
      if (!step!.from.includes(from)) throw new HttpError(409, `The candidate is “${INTERVIEW_STATUS[from]}”; “${step!.label}” is not possible now.`);
      const stamp: Row = { arrive: { arrived_at: t }, start: { started_at: t }, complete: { completed_at: t }, depart: { departed_at: t } }[action] ?? {};
      if (!ci) {
        run(`INSERT INTO fd_interview_checkins (id, candidate_id, interview_id, date, branch_id, status, history, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          uid('fdic'), c.id, iv.id, iv.date, c.branch_id ?? null, 'expected', '[]', u.id, t, u.id, t);
        ci = get('SELECT * FROM fd_interview_checkins WHERE candidate_id = ? AND interview_id = ?', c.id, iv.id)!;
      }
      let visit = ci.visit_id ?? null;
      if (action === 'arrive' && req.body?.issue_pass !== false && fdSettings().modules.visitors) visit = issuePass(u, c, iv, interviewer?.id ?? u.employee_id ?? null);
      if (action === 'depart' && visit) {
        const v = get("SELECT id, history FROM fd_visits WHERE id = ? AND status = 'checked_in'", visit);
        if (v) run("UPDATE fd_visits SET status = 'checked_out', checked_out_at = ?, checkout_by = ?, history = ?, updated_by = ?, updated_at = ? WHERE id = ?",
          t, u.name, JSON.stringify(pushHistory(v, u, 'Checked out (interview candidate departed)')), u.id, t, v.id);
      }
      const sets = Object.keys(stamp).map((k) => `${k} = ?`).join(', ');
      run(`UPDATE fd_interview_checkins SET status = ?, visit_id = ?, history = ?, updated_by = ?, updated_at = ?${sets ? ', ' + sets : ''} WHERE id = ?`,
        step!.to, visit, JSON.stringify(pushHistory(ci, u, step!.label, { from, to: step!.to })), u.id, t, ...Object.values(stamp), ci.id);
      // sync into the recruitment record: reception status on the interview + a candidate history entry (stage and result untouched)
      const fresh = get('SELECT * FROM fd_interview_checkins WHERE id = ?', ci.id)!;
      const rec = parseC(get('SELECT * FROM records WHERE id = ?', c.id)!);
      const target = (rec.data.interviews as Row[]).find((i) => i.id === iv.id)!;
      target.reception = { status: fresh.status, arrived_at: fresh.arrived_at, started_at: fresh.started_at, completed_at: fresh.completed_at, departed_at: fresh.departed_at };
      (rec.data.history ??= []).push({ at: t, by: u.name, action: `Reception: ${step!.label}`, details: `${ROUND[iv.round] ?? iv.round ?? ''} interview on ${iv.date}` });
      run('UPDATE records SET data = ?, updated_at = ? WHERE id = ?', JSON.stringify(rec.data), t, rec.id);
      audit(u, 'FD_INTERVIEW_' + action.toUpperCase(), 'candidates', c.id, { interview: iv.id, from, to: step!.to }, { branch: c.branch_id, ip: req.ip });
      if (action === 'arrive') {
        const msg = `${c.data.name} has arrived for the ${ROUND[iv.round] ?? ''} interview${iv.time ? ` at ${iv.time}` : ''}.`;
        const hr = notifyHr(c.branch_id ?? null, 'Candidate arrived', msg, `/recruitment?candidate=${c.id}`);
        let inter = false;
        if (interviewer) for (const x of all("SELECT id FROM users WHERE employee_id = ? AND status = 'active'", interviewer.id)) { notifyUser(x.id, 'Your interview candidate has arrived', msg, '/front-desk/interviews'); inter = true; }
        notified = { hr_users: hr, interviewer: inter, note: inter ? 'HR and the interviewer were notified.' : iv.interviewer ? 'The interviewer name does not match one employee login, so only HR was notified.' : 'No interviewer is set, so only HR was notified.' };
      }
    }
    const again = loadPair(s, c.id, iv.id);
    return { ...view(u, s, again.c, again.iv, get('SELECT * FROM fd_interview_checkins WHERE candidate_id = ? AND interview_id = ?', c.id, iv.id)), notified };
  });
  res.json(out);
}));

// ───────── dashboard ─────────
registerSummary('interviews', ({ u, s, branch, date }) => {
  const rows = listFor(u, s, date, branch);
  const waiting = rows.filter((r) => r.status === 'arrived' || r.status === 'waiting');
  return {
    cards: { interviews_today: rows.length, candidates_waiting: waiting.length },
    pending: waiting.map((r) => ({ at: r.arrived_at, type: 'interview_waiting', text: `${r.name} waiting for ${r.round ?? ''} interview${r.interviewer ? ` with ${r.interviewer}` : ''}`, link: '/front-desk/interviews?status=waiting' })),
    alerts: rows.filter((r) => r.status === 'expected' && r.time && r.time < ist().time && date === ist().date)
      .map((r) => ({ at: now(), type: 'interview_late', text: `${r.name} has not arrived for the ${r.time} interview`, link: '/front-desk/interviews?status=expected' })),
    activity: rows.flatMap((r) => [
      r.arrived_at ? { at: r.arrived_at, type: 'interview_arrived', text: `${r.name} arrived for interview`, link: '/front-desk/interviews' } : null,
      r.departed_at ? { at: r.departed_at, type: 'interview_departed', text: `${r.name} left after interview`, link: '/front-desk/interviews' } : null,
    ]).filter(Boolean) as Row[],
  };
});

// ───────── report ─────────
const tm = (iso: string | null | undefined) => (iso ? ist(new Date(iso)).time : '');
registerReport({ key: 'interview-arrival', title: 'Interview Arrival Report', group: 'Interviews', sub: 'interviews', build: (u: SessionUser, s: FdScope, q: ReportQuery) => {
  // reception rows in range, plus scheduled interviews in range with no reception row (no arrival)
  const out: (string | number | null)[][] = [];
  const cands = all(`SELECT * FROM records r WHERE r.collection = 'candidates' AND EXISTS (SELECT 1 FROM json_each(r.data, '$.interviews') j WHERE json_extract(j.value, '$.date') BETWEEN ? AND ?)`, q.from, q.to)
    .map(parseC).filter((c) => candVisible(s, c) && (!q.branch || q.branch === 'all' || c.branch_id === q.branch));
  for (const c of cands) for (const iv of (c.data.interviews ?? []) as Row[]) {
    if (iv.date < q.from || iv.date > q.to) continue;
    const ci = get('SELECT * FROM fd_interview_checkins WHERE candidate_id = ? AND interview_id = ?', c.id, iv.id);
    const st = ci?.status ?? 'expected';
    if (q.status && st !== q.status) continue;
    const job = jobOf(c.data.job_id);
    if (q.department && job.department !== q.department) continue;
    const wait = ci?.arrived_at && ci?.started_at ? Math.round((Date.parse(ci.started_at) - Date.parse(ci.arrived_at)) / 60e3) : null;
    out.push([iv.date, iv.time ?? '', c.data.name, job.title, job.department, branchName(c.branch_id ?? null), ROUND[iv.round] ?? iv.round, iv.interviewer ?? '', INTERVIEW_STATUS[st], tm(ci?.arrived_at), tm(ci?.started_at), tm(ci?.completed_at), tm(ci?.departed_at), wait]);
  }
  out.sort((a, b2) => String(a[0]).localeCompare(String(b2[0])) || String(a[1]).localeCompare(String(b2[1])));
  return { title: 'Interview Arrival Report', columns: ['Date', 'Scheduled', 'Candidate', 'Position', 'Department', 'Branch', 'Round', 'Interviewer', 'Status', 'Arrived', 'Started', 'Completed', 'Departed', 'Wait (min)'], rows: out,
    note: 'Reception timings only. Interview results, feedback and offer details stay in Recruitment.' };
} });

