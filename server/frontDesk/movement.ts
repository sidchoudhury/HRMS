// Front Desk — Gate Pass & Employee Movement. Integrates the existing 'gate-passes' records (request → manager approval
// stays in the Staff Movement module); the desk only verifies a pass and records the actual exit and return.
// Temporary movement never touches attendance or payroll.
import express from 'express';
import { all, get, run, now, tx } from '../db.ts';
import type { Row } from '../db.ts';
import { HttpError, notFound, audit, str, ist, isDate, istToIso } from '../util.ts';
import type { SessionUser } from '../util.ts';
import { canSeeEmployee } from '../privacy.ts';
import { h, needFd, requireSub, fdBranchSql, fdBranchAllowed, fdSettings, fdNotifyEmployee, fdNotifyDesk, registerSummary, registerReport, registerVerifier, numberLookups, registerSweep } from './core.ts';
import type { FdScope, ReportQuery } from './core.ts';
import { fdQr } from '../../shared/frontDesk.ts';

export const fdMovementRouter = express.Router();

const SELECT = `SELECT r.*, e.code AS emp_code, e.name AS emp_name, e.designation AS emp_designation, e.department AS emp_department, e.manager_id AS emp_manager_id,
  e.photo_id AS emp_photo_id, b.name AS branch_name, b.code AS branch_code FROM records r JOIN employees e ON e.id = r.employee_id LEFT JOIN branches b ON b.id = r.branch_id`;
const BREAK = /lunch|break/i;

export const categoryOf = (d: Row): string => d.movement_category || (d.visit_type === 'Customer Visit' || d.visit_type === 'Branch Visit' ? 'Official duty' : d.visit_type) || 'Other';
/** expected return instant (UTC ISO) of a pass, from its IST date and time */
const dueAt = (d: Row): string | null => (isDate(d.date) && /^\d\d:\d\d$/.test(d.expected_return ?? '') ? istToIso(d.date, d.expected_return) : null);
export function overdueMinutes(r: Row, at = now()): number {
  const d = r.data;
  const due = dueAt(d);
  if (!due) return 0;
  const grace = fdSettings().movement.overdue_grace_minutes * 60e3;
  const end = r.status === 'out' ? at : d.returned_at;
  if (!end) return 0;
  const over = Date.parse(end) - (Date.parse(due) + grace);
  return over > 0 ? Math.floor(over / 60e3) : 0;
}

function view(r: Row): Row {
  const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  const row = { ...r, data: d };
  return {
    id: r.id, kind: 'gate_pass', pass_no: d.pass_no ?? null, status: r.status, branch_id: r.branch_id, branch_name: r.branch_name ?? null,
    employee: { id: r.employee_id, code: r.emp_code, name: r.emp_name, designation: r.emp_designation, department: r.emp_department, photo_id: r.emp_photo_id },
    category: categoryOf(d), visit_type: d.visit_type ?? null, destination: d.destination ?? null, purpose: d.purpose ?? null, date: d.date, expected_out: d.expected_out, expected_return: d.expected_return,
    approved_by: d.approved_by ?? null, out_at: d.out_at ?? null, returned_at: d.returned_at ?? null, exit_recorded_by: d.exit_recorded_by ?? null, return_recorded_by: d.return_recorded_by ?? null,
    valid_today: r.status === 'approved' && d.date === ist().date, overdue_minutes: overdueMinutes(row), qr: fdQr('G', r.id),
  };
}
const visible = (u: SessionUser, s: FdScope, r: Row | undefined): boolean => !!r && fdBranchAllowed(s, r.branch_id) && canSeeEmployee(u, r.employee_id);
function load(u: SessionUser, s: FdScope, id: string): Row {
  const r = get(`${SELECT} WHERE r.collection = 'gate-passes' AND r.id = ?`, id);
  if (!visible(u, s, r)) notFound('Gate pass not found in your branches.');
  return { ...r!, data: JSON.parse(r!.data) };
}

/** tab = verify (today: approved / out / returned) | outside | overdue | history (date range) */
fdMovementRouter.get('/front-desk/movement', h((req, res) => {
  const u = req.user; const s = needFd(u); requireSub('movement');
  const tab = String(req.query.tab ?? req.query.view ?? 'verify');
  const b = fdBranchSql(s, 'r.branch_id', req.query.branch);
  const q = str(req.query.q, 60).toLowerCase();
  const date = isDate(req.query.date) ? req.query.date : ist().date;
  let where = '';
  const p: (string | number)[] = [...b.params];
  if (tab === 'outside' || tab === 'overdue') where = "AND r.status = 'out'";
  else if (tab === 'history') { where = "AND json_extract(r.data, '$.date') BETWEEN ? AND ?"; p.push(isDate(req.query.from) ? req.query.from : date, isDate(req.query.to) ? req.query.to : date); }
  else { where = "AND (r.status = 'out' OR (json_extract(r.data, '$.date') = ? AND r.status IN ('approved','out','returned','verified')))"; p.push(date); }
  let rows = all(`${SELECT} WHERE r.collection = 'gate-passes' AND ${b.sql} ${where} ORDER BY r.updated_at DESC LIMIT 1000`, ...p).filter((r) => canSeeEmployee(u, r.employee_id)).map(view);
  if (tab === 'overdue') rows = rows.filter((r) => r.overdue_minutes > 0);
  if (q) rows = rows.filter((r) => [r.pass_no, r.employee.code, r.employee.name].some((x) => String(x ?? '').toLowerCase().includes(q)));
  res.json(rows);
}));

fdMovementRouter.get('/front-desk/movement/:id', h((req, res) => {
  const u = req.user; const s = needFd(u); requireSub('movement');
  const r = load(u, s, String(req.params.id));
  res.json({ ...view(r), history: (r.data.history ?? []).map((x: Row) => ({ at: x.at, by: x.by, action: x.action, from: x.from ?? null, to: x.to ?? null })) });
}));

/** record the actual exit (approved → out) or return (out → returned), exactly as the pass's own transitions do */
function record(u: SessionUser, s: FdScope, id: string, kind: 'exit' | 'return', ip: string): Row {
  return tx(() => {
    const r = load(u, s, id);
    const d = r.data;
    const from = r.status;
    if (kind === 'exit') {
      if (from !== 'approved') throw new HttpError(409, from === 'pending' ? 'This gate pass is not approved yet. The employee cannot leave on it.' : `This gate pass is “${from}”; an exit can be recorded only on an approved pass.`);
      if (d.date !== ist().date) throw new HttpError(409, `This gate pass is valid only on ${d.date}.`);
      d.out_at = now(); d.exit_recorded_by = u.name;
    } else {
      if (from !== 'out') throw new HttpError(409, `This gate pass is “${from}”; a return can be recorded only while the employee is out.`);
      d.returned_at = now(); d.return_recorded_by = u.name;
    }
    const to = kind === 'exit' ? 'out' : 'returned';
    (d.history ??= []).push({ at: now(), by: u.name, role: u.role, action: kind === 'exit' ? 'Exit recorded at front desk' : 'Return recorded at front desk', from, to, remarks: null });
    run('UPDATE records SET status = ?, data = ?, updated_at = ? WHERE id = ?', to, JSON.stringify(d), now(), r.id);
    audit(u, kind === 'exit' ? 'FD_GATE_EXIT' : 'FD_GATE_RETURN', 'gate-passes', r.id, { pass_no: d.pass_no, employee: r.emp_code, from, to }, { branch: r.branch_id, ip });
    if (kind === 'return') fdNotifyEmployee(r.employee_id, 'Return recorded', `Your return on gate pass ${d.pass_no ?? ''} was recorded at the front desk.`, '/gate-pass');
    return view(get(`${SELECT} WHERE r.id = ?`, r.id)!);
  });
}
fdMovementRouter.post('/front-desk/movement/:id/exit', h((req, res) => { const s = needFd(req.user, 'edit'); requireSub('movement'); res.json(record(req.user, s, String(req.params.id), 'exit', req.ip ?? '')); }));
fdMovementRouter.post('/front-desk/movement/:id/return', h((req, res) => { const s = needFd(req.user, 'edit'); requireSub('movement'); res.json(record(req.user, s, String(req.params.id), 'return', req.ip ?? '')); }));

// QR: FD:G:<record id> (opaque; no personal data); typed GP-… numbers also resolve
registerVerifier('G', (u, s, token) => { const r = get(`${SELECT} WHERE r.collection = 'gate-passes' AND r.id = ?`, token); return visible(u, s, r) && fdSettings().modules.movement ? view(r!) : null; });
numberLookups.push((u, s, text) => {
  if (!/^GP-/i.test(text) || !fdSettings().modules.movement) return null;
  const r = get(`${SELECT} WHERE r.collection = 'gate-passes' AND upper(json_extract(r.data, '$.pass_no')) = ?`, text.toUpperCase());
  return visible(u, s, r) ? view(r!) : null;
});

// employee self-service: own passes (the request form stays in Staff Movement & Pass); adds the QR to show at the desk
fdMovementRouter.get('/front-desk/my/movement', h((req, res) => {
  const u = req.user;
  if (!u.employee_id) { res.json([]); return; }
  res.json(all(`${SELECT} WHERE r.collection = 'gate-passes' AND r.employee_id = ? ORDER BY r.created_at DESC LIMIT 100`, u.employee_id).map(view));
}));

// ───────── reminders: overdue return → reporting manager, once per pass ─────────
registerSweep('movement-overdue', () => {
  const st = fdSettings();
  if (!st.modules.movement) return 0;
  let n = 0;
  for (const r of all(`${SELECT} WHERE r.collection = 'gate-passes' AND r.status = 'out'`)) {
    const row = { ...r, data: JSON.parse(r.data) };
    if (!overdueMinutes(row)) continue;
    const who = `${r.emp_name} (${r.emp_code})`;
    if (st.movement.notify_manager && r.emp_manager_id && fdNotifyEmployee(r.emp_manager_id, 'Overdue return from gate pass', `${who} has not returned on gate pass ${row.data.pass_no ?? ''} (expected back ${row.data.expected_return} IST).`, '/gate-pass', `gp:overdue:mgr:${r.id}`)) n++;
    fdNotifyDesk(r.branch_id, 'Overdue return', `${who} is overdue on gate pass ${row.data.pass_no ?? ''}.`, '/front-desk/movement?tab=overdue', `gp:overdue:desk:${r.id}`);
  }
  return n;
});

// ───────── dashboard ─────────
registerSummary('movement', ({ u, s, branch, date }) => {
  const b = fdBranchSql(s, 'r.branch_id', branch);
  const out = all(`${SELECT} WHERE r.collection = 'gate-passes' AND r.status = 'out' AND ${b.sql}`, ...b.params).filter((r) => canSeeEmployee(u, r.employee_id)).map(view);
  const today = all(`${SELECT} WHERE r.collection = 'gate-passes' AND ${b.sql} AND json_extract(r.data, '$.date') = ? AND r.status IN ('approved','returned','verified')`, ...b.params, date)
    .filter((r) => canSeeEmployee(u, r.employee_id)).map(view);
  const overdue = out.filter((r) => r.overdue_minutes > 0);
  const onBreak = out.filter((r) => BREAK.test(r.category));
  return {
    cards: { employees_on_gate_pass: out.length - onBreak.length, employees_on_break: onBreak.length, overdue_returns: overdue.length },
    alerts: overdue.map((r) => ({ at: r.out_at, type: 'gate_pass_overdue', text: `${r.employee.name} is overdue by ${r.overdue_minutes} min on gate pass ${r.pass_no ?? ''} (expected back ${r.expected_return})`, link: '/front-desk/movement?tab=overdue' })),
    pending: today.filter((r) => r.status === 'approved').map((r) => ({ at: r.out_at ?? now(), type: 'gate_pass_exit', text: `Approved gate pass ${r.pass_no ?? ''}: ${r.employee.name}, out at ${r.expected_out}`, link: '/front-desk/movement?tab=verify' })),
    activity: [...out, ...today].flatMap((r) => [
      r.out_at && ist(new Date(r.out_at)).date === date ? { at: r.out_at, type: 'gate_pass_exit', text: `${r.employee.name} left on gate pass ${r.pass_no ?? ''}`, link: '/front-desk/movement?tab=history' } : null,
      r.returned_at && ist(new Date(r.returned_at)).date === date ? { at: r.returned_at, type: 'gate_pass_return', text: `${r.employee.name} returned (gate pass ${r.pass_no ?? ''})`, link: '/front-desk/movement?tab=history' } : null,
    ]).filter(Boolean) as Row[],
  };
});

// ───────── reports ─────────
const t = (iso: string | null | undefined) => (iso ? ist(new Date(iso)).time : '');
function passes(u: SessionUser, s: FdScope, q: ReportQuery): Row[] {
  const b = fdBranchSql(s, 'r.branch_id', q.branch);
  return all(`${SELECT} WHERE r.collection = 'gate-passes' AND ${b.sql} AND json_extract(r.data, '$.date') BETWEEN ? AND ? ORDER BY json_extract(r.data, '$.date'), e.code`, ...b.params, q.from, q.to)
    .filter((r) => canSeeEmployee(u, r.employee_id) && (!q.department || r.emp_department === q.department) && (!q.employee || r.employee_id === q.employee || r.emp_code === q.employee) && (!q.status || r.status === q.status))
    .map((r) => ({ ...r, data: JSON.parse(r.data) }));
}
const minutes = (a?: string | null, b2?: string | null) => (a && b2 ? Math.round((Date.parse(b2) - Date.parse(a)) / 60e3) : null);
registerReport({ key: 'employee-movement', title: 'Employee Movement Report', group: 'Gate Pass & Movement', sub: 'movement', build: (u, s, q) => ({
  title: 'Employee Movement Report',
  columns: ['Date', 'Pass No.', 'Emp ID', 'Employee', 'Department', 'Branch', 'Category', 'Destination', 'Expected Out', 'Expected Return', 'Actual Out', 'Actual Return', 'Duration (min)', 'Status', 'Exit Recorded By', 'Return Recorded By'],
  rows: passes(u, s, q).map((r) => [r.data.date, r.data.pass_no, r.emp_code, r.emp_name, r.emp_department, r.branch_name, categoryOf(r.data), r.data.destination, r.data.expected_out, r.data.expected_return, t(r.data.out_at), t(r.data.returned_at), minutes(r.data.out_at, r.data.returned_at), r.status, r.data.exit_recorded_by ?? '', r.data.return_recorded_by ?? '']),
  note: 'Temporary movement is recorded separately from attendance; it does not change attendance or payroll.',
}) });
registerReport({ key: 'overdue-gate-pass', title: 'Overdue Gate Pass Report', group: 'Gate Pass & Movement', sub: 'movement', build: (u, s, q) => ({
  title: 'Overdue Gate Pass Report',
  columns: ['Date', 'Pass No.', 'Emp ID', 'Employee', 'Department', 'Branch', 'Category', 'Expected Return', 'Actual Out', 'Actual Return', 'Overdue (min)', 'Status'],
  rows: passes(u, s, q).map((r) => ({ r, over: overdueMinutes(r) })).filter((x) => x.over > 0)
    .map(({ r, over }) => [r.data.date, r.data.pass_no, r.emp_code, r.emp_name, r.emp_department, r.branch_name, categoryOf(r.data), r.data.expected_return, t(r.data.out_at), t(r.data.returned_at) || 'Still out', over, r.status]),
  note: `Overdue = returned (or still out) later than the expected return time plus ${fdSettings().movement.overdue_grace_minutes} minutes' grace.`,
}) });
