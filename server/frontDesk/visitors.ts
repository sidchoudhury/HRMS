// Front Desk — Visitor Management (non-customer visitors only; customers and sales enquiries live in the CRM).
// Registered → Awaiting approval → Approved / Rejected → Checked in → Checked out, plus Cancelled, No-show and Expired.
// Host approval, employee pre-registration, returning-visitor lookup by mobile, one active visit per visitor, opaque QR
// passes, overstay alerts, emergency evacuation list, retention (personal data purged, rows kept) and visitor reports.
import express from 'express';
import { all, get, run, now, uid, tx } from '../db.ts';
import type { Row } from '../db.ts';
import { HttpError, bad, forbid, notFound, audit, str, ist, istToIso } from '../util.ts';
import type { SessionUser } from '../util.ts';
import { files } from '../files.ts';
import {
  h, needFd, fdScope, fdBranchSql, fdBranchAllowed, pickBranch, nextNumber, qrToken, fdEmployee, empLite, mobile10, vehicle, isoOrNull,
  nonCustomerCategory, storeDataUrl, registerFiles, fdNotifyEmployee, fdNotifyDesk, idempotent, idemKey, registerSummary,
  registerReport, registerVerifier, numberLookups, registerSweep, requireSub, pushHistory, fdSettings,
} from './core.ts';
import type { FdScope, ReportQuery } from './core.ts';
import { VISIT_ACTIVE, VISIT_STATUS } from '../../shared/frontDesk.ts';

export const fdVisitorsRouter = express.Router();
const r = fdVisitorsRouter;

const SELECT = `SELECT v.*, b.name AS branch_name, b.code AS branch_code, e.name AS host_name, e.code AS host_code, e.designation AS host_designation
  FROM fd_visits v JOIN branches b ON b.id = v.branch_id LEFT JOIN employees e ON e.id = v.host_employee_id`;
const TERMINAL = ['checked_out', 'rejected', 'cancelled', 'no_show', 'expired'];
const PURGED = 'purged:';
const maskMobile = (m: string | null): string | null => (m ? '••••••' + String(m).slice(-4) : null);
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const clock = () => Date.parse(now());
const inList = (xs: readonly string[]) => xs.map(() => '?').join(',');

/** the moment after which a checked-in visitor counts as overstaying */
function overstayAt(v: Row): number | null {
  if (v.status !== 'checked_in') return null;
  const grace = fdSettings().visitors.overstay_minutes * 60e3;
  if (v.expected_departure) return ms(v.expected_departure) + grace;
  if (v.valid_until) return ms(v.valid_until);
  return ms(v.checked_in_at) + grace;
}
const isOverstay = (v: Row): boolean => { const t = overstayAt(v); return t != null && clock() > t; };

/** what a user may see of a visit: security staff get masked mobiles and no remarks; the pass token only goes to desk operators */
function view(u: SessionUser, v: Row, s?: FdScope): Row {
  const sc = s ?? fdScope(u);
  const operator = sc.mode !== 'none' && fdBranchAllowed(sc, v.branch_id);
  const security = sc.mode === 'security';
  const host = !!v.host_employee_id && v.host_employee_id === u.employee_id;
  const purged = String(v.mobile ?? '').startsWith(PURGED);
  const out: Row = {
    id: v.id, pass_no: v.pass_no, status: v.status, status_label: VISIT_STATUS[v.status] ?? v.status, name: v.name, company: v.company, category: v.category,
    purpose: v.purpose, mobile: purged ? maskMobile(v.mobile) : security || (!operator && !host) ? maskMobile(v.mobile) : v.mobile,
    host_employee_id: v.host_employee_id, host_name: v.host_name, host_code: v.host_code, host_designation: v.host_designation, department: v.department,
    branch_id: v.branch_id, branch_name: v.branch_name, branch_code: v.branch_code, accompanying: v.accompanying, vehicle_no: v.vehicle_no,
    expected_arrival: v.expected_arrival, expected_departure: v.expected_departure, valid_until: v.valid_until, checked_in_at: v.checked_in_at, checked_out_at: v.checked_out_at,
    has_photo: !!v.photo_key, id_verification: v.id_verification, source: v.source, decision_by: v.decision_by, decision_at: v.decision_at, decision_reason: v.decision_reason,
    checkout_by: v.checkout_by, checkout_reason: v.checkout_reason, receptionist_name: v.receptionist_name, created_at: v.created_at, updated_at: v.updated_at,
    overstay: isOverstay(v), retention_purged: !!v.retention_purged_at,
    remarks: security ? null : v.remarks,
    history: security ? [] : JSON.parse(v.history || '[]'),
  };
  if (((operator && !security) || host) && ['approved', 'registered', 'checked_in', 'awaiting_approval'].includes(v.status)) out.qr_token = v.qr_token;
  return out;
}
const loadVisit = (id: string): Row | undefined => get(`${SELECT} WHERE v.id = ?`, id);
function scopedVisit(s: FdScope, id: string): Row {
  const v = loadVisit(id);
  if (!v || !fdBranchAllowed(s, v.branch_id)) notFound('Visit not found');
  return v!;
}
const conflict = (msg: string): never => { throw new HttpError(409, msg); };
/** approval needed for this category under the current settings */
function needsApproval(category: string): boolean {
  const v = fdSettings().visitors;
  return v.approval_required === 'always' || (v.approval_required === 'categories' && v.approval_categories.includes(category));
}
function update(v: Row, u: SessionUser | null, patch: Row, action: string, extra: Row = {}): void {
  const hist = pushHistory(v, u, action, { from: v.status, to: patch.status ?? v.status, ...extra });
  const cols = Object.keys(patch);
  run(`UPDATE fd_visits SET ${cols.map((c) => `${c} = ?`).join(', ')}, history = ?, updated_by = ?, updated_at = ? WHERE id = ?`, ...cols.map((c) => patch[c]), JSON.stringify(hist), u?.id ?? null, now(), v.id);
}
/** an explicit branch filter outside the operator's assignment is refused, not silently emptied */
function branchFilter(s: FdScope, b: unknown): void {
  if (typeof b === 'string' && b && b !== 'all' && !fdBranchAllowed(s, b)) forbid('This branch is outside your front desk assignment.');
}
function activeFor(visitorId: string, exceptId = ''): Row | undefined {
  return get(`SELECT id, pass_no, status FROM fd_visits WHERE visitor_id = ? AND id != ? AND status IN (${inList(VISIT_ACTIVE)}) LIMIT 1`, visitorId, exceptId, ...VISIT_ACTIVE);
}

// ───────── input ─────────
interface VisitInput { name: string; mobile: string; company: string | null; category: string; purpose: string; host: Row; accompanying: number; vehicle_no: string | null;
  expected_arrival: string | null; expected_departure: string | null; remarks: string | null; id_verification: string | null; photo: unknown }
function parseInput(u: SessionUser, s: FdScope | null, b: Row, selfHost = false): VisitInput {
  const st = fdSettings().visitors;
  const name = str(b.name, 120); if (!name) bad('Visitor name is required.');
  const category = nonCustomerCategory(str(b.category, 60));
  if (!st.categories.includes(category)) bad('Choose a visitor category from the list.');
  const purpose = str(b.purpose, 300); if (!purpose) bad('Purpose of visit is required.');
  const accompanying = b.accompanying == null || b.accompanying === '' ? 0 : Math.round(Number(b.accompanying));
  if (!(accompanying >= 0 && accompanying <= 50)) bad('Accompanying persons must be between 0 and 50.');
  const ea = isoOrNull(b.expected_arrival, 'Expected arrival'), ed = isoOrNull(b.expected_departure, 'Expected departure');
  if (ea && ed && ed <= ea) bad('Expected departure must be after the expected arrival.');
  let host: Row;
  if (selfHost) { const me = empLite(u, u.employee_id); if (!me) bad('Your login is not linked to an employee record.'); host = me as unknown as Row; }
  else host = fdEmployee(u, s!, b.host_employee_id, 'Person to meet') as unknown as Row;
  let idv: string | null = null;
  if (b.id_verification && st.id_verification) {
    idv = str(b.id_verification, 60);
    if (/\d{4,}/.test(idv)) bad('Record only the verification status and document type (for example “Verified — Driving licence”), never a document number.');
  }
  return { name, mobile: mobile10(b.mobile)!, company: str(b.company, 120) || null, category, purpose, host, accompanying, vehicle_no: vehicle(b.vehicle_no),
    expected_arrival: ea, expected_departure: ed, remarks: str(b.remarks, 500) || null, id_verification: idv, photo: b.photo };
}

/** create the visit (inside a transaction); one active visit per visitor */
function insertVisit(u: SessionUser, i: VisitInput, branchId: string, status: string, source: string, photoKey: string | null): Row {
  return tx(() => {
    let visitor = get('SELECT * FROM fd_visitors WHERE mobile = ?', i.mobile);
    if (visitor) {
      const active = activeFor(visitor.id);
      if (active) conflict(`This visitor already has an active visit (pass ${active.pass_no}, ${VISIT_STATUS[active.status]}). Check it out or cancel it first.`);
      run('UPDATE fd_visitors SET name = ?, company = ?, updated_at = ? WHERE id = ?', i.name, i.company, now(), visitor.id);
    } else {
      visitor = { id: uid('vr') };
      run('INSERT INTO fd_visitors (id, mobile, name, company, visits, created_at, updated_at) VALUES (?,?,?,?,0,?,?)', visitor.id, i.mobile, i.name, i.company, now(), now());
    }
    const id = uid('vis');
    const at = now();
    const pre = source === 'pre_registered';
    const hist = [{ at, by: u.name, role: u.role, action: pre ? 'Pre-registered by host' : 'Registered', to: status }];
    run(`INSERT INTO fd_visits (id, pass_no, qr_token, visitor_id, branch_id, name, mobile, company, category, purpose, host_employee_id, department, accompanying, vehicle_no,
        expected_arrival, expected_departure, status, photo_key, id_verification, remarks, source, decision_by, decision_at, receptionist_id, receptionist_name,
        history, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, nextNumber('visitor', branchId), qrToken(), visitor.id, branchId, i.name, i.mobile, i.company, i.category, i.purpose, i.host.id, i.host.department ?? null, i.accompanying, i.vehicle_no,
      i.expected_arrival ?? (pre ? null : at), i.expected_departure, status, photoKey, i.id_verification, i.remarks, source,
      pre ? u.name : null, pre ? at : null, pre ? null : u.id, pre ? null : u.name, JSON.stringify(hist), u.id, at, u.id, at);
    audit(u, 'FD_VISITOR_REGISTERED', 'fd_visits', id, { category: i.category, host: i.host.code, status, source }, { branch: branchId });
    return loadVisit(id)!;
  });
}

function checkIn(u: SessionUser, v: Row): Row {
  return tx(() => {
    const cur = loadVisit(v.id)!;
    if (cur.status === 'awaiting_approval') conflict('This visit is still awaiting the host’s approval.');
    if (!['approved', 'registered'].includes(cur.status)) conflict(`This visit is “${VISIT_STATUS[cur.status]}” and cannot be checked in.`);
    if (cur.status === 'registered' && needsApproval(cur.category)) conflict('This visit needs the host’s approval before check-in.');
    if (get("SELECT 1 x FROM fd_visits WHERE visitor_id = ? AND status = 'checked_in' AND id != ?", cur.visitor_id, cur.id)) conflict('This visitor is already checked in on another pass.');
    const at = now();
    const valid = new Date(Date.parse(at) + fdSettings().visitors.pass_validity_hours * 3600e3).toISOString();
    update(cur, u, { status: 'checked_in', checked_in_at: at, valid_until: valid, receptionist_id: cur.receptionist_id ?? u.id, receptionist_name: cur.receptionist_name ?? u.name }, 'Checked in');
    run('UPDATE fd_visitors SET visits = visits + 1, last_visit_at = ?, updated_at = ? WHERE id = ?', at, at, cur.visitor_id);
    audit(u, 'FD_VISITOR_CHECKED_IN', 'fd_visits', cur.id, { pass_no: cur.pass_no }, { branch: cur.branch_id });
    fdNotifyEmployee(cur.host_employee_id, 'Your visitor has arrived', `${cur.name}${cur.company ? ` (${cur.company})` : ''} is at the reception · pass ${cur.pass_no}.`, '/my-front-desk', `visit:arrived:${cur.id}`);
    return loadVisit(cur.id)!;
  });
}
function checkOut(u: SessionUser, v: Row, reason: string | null, how: 'manual' | 'scan'): Row {
  return tx(() => {
    const cur = loadVisit(v.id)!;
    if (cur.status !== 'checked_in') conflict(`This visit is “${VISIT_STATUS[cur.status]}” — only a checked-in visitor can be checked out.`);
    update(cur, u, { status: 'checked_out', checked_out_at: now(), checkout_by: u.name, checkout_reason: reason }, how === 'manual' ? 'Checked out manually' : 'Checked out (pass scanned)', reason ? { reason } : {});
    audit(u, 'FD_VISITOR_CHECKED_OUT', 'fd_visits', cur.id, { pass_no: cur.pass_no, how, reason }, { branch: cur.branch_id });
    return loadVisit(cur.id)!;
  });
}
function decide(u: SessionUser, v: Row, approve: boolean, reason: string | null): Row {
  if (!approve && !reason) bad('Give a reason for rejecting the visit.');
  return tx(() => {
    const cur = loadVisit(v.id)!;
    if (cur.status !== 'awaiting_approval') conflict(`This visit is “${VISIT_STATUS[cur.status]}” — there is nothing to approve.`);
    update(cur, u, { status: approve ? 'approved' : 'rejected', decision_by: u.name, decision_at: now(), decision_reason: reason }, approve ? 'Approved' : 'Rejected', reason ? { reason } : {});
    audit(u, approve ? 'FD_VISITOR_APPROVED' : 'FD_VISITOR_REJECTED', 'fd_visits', cur.id, { pass_no: cur.pass_no, reason }, { branch: cur.branch_id });
    fdNotifyDesk(cur.branch_id, approve ? 'Visitor approved' : 'Visitor rejected', `${cur.name} · pass ${cur.pass_no} · ${approve ? 'approved' : 'rejected'} by ${u.name}${reason ? ` — ${reason}` : ''}`, '/front-desk/visitors?tab=expected', undefined, u.id);
    return loadVisit(cur.id)!;
  });
}
function cancel(u: SessionUser, v: Row, to: 'cancelled' | 'no_show', reason: string | null): Row {
  return tx(() => {
    const cur = loadVisit(v.id)!;
    if (!['registered', 'awaiting_approval', 'approved'].includes(cur.status)) conflict(`This visit is “${VISIT_STATUS[cur.status]}” and cannot be marked ${to === 'no_show' ? 'no-show' : 'cancelled'}.`);
    update(cur, u, { status: to }, to === 'no_show' ? 'Marked no-show' : 'Cancelled', reason ? { reason } : {});
    audit(u, to === 'no_show' ? 'FD_VISITOR_NO_SHOW' : 'FD_VISITOR_CANCELLED', 'fd_visits', cur.id, { pass_no: cur.pass_no, reason }, { branch: cur.branch_id });
    return loadVisit(cur.id)!;
  });
}
const notifyApprovalRequest = (v: Row) => fdNotifyEmployee(v.host_employee_id, 'Visitor awaiting your approval',
  `${v.name}${v.company ? ` (${v.company})` : ''} wants to meet you: ${v.purpose}. Approve or reject in My Front Desk.`, '/my-front-desk', `visit:approval:${v.id}`);

// ───────── front desk endpoints ─────────
/** returning visitor: only the last name, company and visit count (no history, no hosts) */
r.get('/front-desk/visitors/lookup', h((req, res) => {
  requireSub('visitors');
  const s = needFd(req.user, 'create');
  if (s.mode === 'security') forbid('Security staff cannot register visitors.');
  const m = mobile10(req.query.mobile)!;
  const v = get('SELECT * FROM fd_visitors WHERE mobile = ?', m);
  if (!v) return res.json({ found: false });
  res.json({ found: true, name: v.name, company: v.company, visits: v.visits, active_pass: activeFor(v.id)?.pass_no ?? null });
}));

r.get('/front-desk/visits', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u);
  const q = req.query as Row;
  branchFilter(s, q.branch);
  const b = fdBranchSql(s, 'v.branch_id', q.branch);
  const where: string[] = [b.sql]; const p: (string | number)[] = [...b.params];
  const tab = String(q.tab ?? 'register');
  if (tab === 'inside') where.push("v.status = 'checked_in'");
  else if (tab === 'expected') where.push("v.status IN ('registered','awaiting_approval','approved')");
  if (typeof q.status === 'string' && q.status && q.status !== 'all') {
    if (q.status === 'overstay') where.push("v.status = 'checked_in'");
    else { where.push('v.status = ?'); p.push(q.status); }
  }
  if (typeof q.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) { where.push('COALESCE(v.checked_in_at, v.expected_arrival, v.created_at) >= ?'); p.push(istToIso(q.from, '00:00')); }
  if (typeof q.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) { where.push('COALESCE(v.checked_in_at, v.expected_arrival, v.created_at) <= ?'); p.push(new Date(Date.parse(istToIso(q.to, '23:59')) + 59999).toISOString()); }
  const term = str(q.q, 60).toLowerCase();
  if (term) {
    const like = `%${term}%`;
    where.push(`(lower(v.name) LIKE ? OR lower(v.pass_no) LIKE ? OR lower(coalesce(v.company,'')) LIKE ? OR lower(coalesce(e.name,'')) LIKE ?${s.mode === 'security' ? '' : ' OR v.mobile LIKE ?'})`);
    p.push(like, like, like, like, ...(s.mode === 'security' ? [] : [like]));
  }
  const page = Math.max(1, Math.round(Number(q.page) || 1)), size = Math.min(200, Math.max(10, Math.round(Number(q.page_size) || 50)));
  const order = tab === 'expected' ? 'COALESCE(v.expected_arrival, v.created_at) ASC' : tab === 'inside' ? 'v.checked_in_at ASC' : 'v.created_at DESC';
  let rows = all(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order}`, ...p);
  if (q.status === 'overstay') rows = rows.filter(isOverstay);
  res.json({ rows: rows.slice((page - 1) * size, page * size).map((v) => view(u, v, s)), total: rows.length, page, page_size: size });
}));

r.get('/front-desk/visits/evacuation', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u);
  branchFilter(s, req.query.branch);
  const b = fdBranchSql(s, 'v.branch_id', req.query.branch);
  const rows = all(`${SELECT} WHERE ${b.sql} AND v.status = 'checked_in' ORDER BY b.name, v.checked_in_at`, ...b.params).map((v) => view(u, v, s));
  audit(u, 'FD_EVACUATION_LIST', 'fd_visits', null, { count: rows.length, branch: req.query.branch ?? 'all' }, { ip: req.ip });
  res.json({ generated_at: now(), rows, visitors: rows.length, headcount: rows.reduce((n, v) => n + 1 + (v.accompanying || 0), 0) });
}));

r.get('/front-desk/visits/:id', h((req, res) => {
  requireSub('visitors');
  const s = needFd(req.user);
  res.json(view(req.user, scopedVisit(s, String(req.params.id)), s));
}));

r.post('/front-desk/visits', h(async (req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'create');
  if (s.mode === 'security') forbid('Security staff cannot register visitors.');
  const b = req.body ?? {};
  const i = parseInput(u, s, b);
  const branchId = pickBranch(u, s, b.branch_id || i.host.branch_id);
  if (i.host.branch_id !== branchId) bad('The person to meet works at another branch. Register the visit at their branch.');
  const photoMode = fdSettings().visitors.photo;
  if (photoMode === 'mandatory' && !i.photo) bad('A visitor photograph is required by the front desk settings.');
  const key = idemKey(req);
  const k = typeof key === 'string' && /^[A-Za-z0-9_\-:.]{8,80}$/.test(key) ? `${u.id}:${key}` : null;
  const replay = k ? get('SELECT response FROM fd_idempotency WHERE key = ?', k) : undefined;
  if (replay) return res.status(201).json(JSON.parse(replay.response));
  const photoKey = photoMode === 'disabled' ? null : await storeDataUrl('visit', i.photo, 2_500_000, false);
  const approval = needsApproval(i.category);
  let out: Row;
  try {
    out = idempotent(u, key, () => {
      let v = insertVisit(u, i, branchId, approval ? 'awaiting_approval' : 'registered', 'reception', photoKey);
      if (approval) notifyApprovalRequest(v);
      else if (b.check_in) v = checkIn(u, v);
      return view(u, v, s);
    });
  } catch (e) { if (photoKey) await files().del(photoKey).catch(() => {}); throw e; }
  res.status(201).json(out);
}));

r.post('/front-desk/visits/:id/decision', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u);
  const v = scopedVisit(s, String(req.params.id));
  const isHost = !!v.host_employee_id && v.host_employee_id === u.employee_id;
  if (!isHost && !s.approve) forbid('Only the host employee or an authorised approver can approve or reject this visit.');
  const d = req.body?.decision;
  if (d !== 'approve' && d !== 'reject') bad('Decision must be approve or reject.');
  res.json(view(u, decide(u, v, d === 'approve', str(req.body?.reason, 300) || null), s));
}));

r.post('/front-desk/visits/:id/check-in', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'edit');
  res.json(view(u, checkIn(u, scopedVisit(s, String(req.params.id))), s));
}));

/** manual check-out from the register (visitor left without returning the pass, etc.): needs a reason */
r.post('/front-desk/visits/:id/check-out', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'edit');
  const reason = str(req.body?.reason, 300);
  if (!reason) bad('Give the reason for a manual check-out (for example “Pass not returned; visitor confirmed leaving by phone”).');
  res.json(view(u, checkOut(u, scopedVisit(s, String(req.params.id)), reason, 'manual'), s));
}));

/** find a visit by a scanned pass QR (FD:V:<token>) or a typed pass number, within the operator's branches */
function byCode(s: FdScope, code: unknown): Row {
  const text = str(code, 120).trim();
  if (!text) bad('Scan the visitor pass QR code or type the pass number.');
  const m = /^FD:V:([A-Za-z0-9_-]{4,80})$/.exec(text);
  const v = m ? get(`${SELECT} WHERE v.qr_token = ?`, m[1]) : get(`${SELECT} WHERE upper(v.pass_no) = ?`, text.toUpperCase());
  if (!v || !fdBranchAllowed(s, v.branch_id)) notFound('No visitor pass in your branches matches this code.');
  return v!;
}
r.post('/front-desk/visits/check-out-by-code', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'edit');
  res.json(view(u, checkOut(u, byCode(s, req.body?.code), null, 'scan'), s));
}));
r.post('/front-desk/visits/check-in-by-code', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'edit');
  res.json(view(u, checkIn(u, byCode(s, req.body?.code)), s));
}));

r.post('/front-desk/visits/:id/cancel', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'edit');
  if (s.mode === 'security') forbid('Security staff cannot cancel visits.');
  const to = req.body?.no_show ? 'no_show' : 'cancelled';
  const reason = str(req.body?.reason, 300);
  if (to === 'cancelled' && !reason) bad('Give a reason for cancelling the visit.');
  res.json(view(u, cancel(u, scopedVisit(s, String(req.params.id)), to, reason || null), s));
}));

/** audited correction of a visitor record (administrators only): before / after go into history and the audit trail */
const CORRECTABLE = ['name', 'company', 'category', 'purpose', 'remarks', 'vehicle_no', 'accompanying'] as const;
r.post('/front-desk/visits/:id/correct', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const s = needFd(u, 'edit');
  if (s.mode !== 'admin') forbid('Only an administrator can correct a visitor record.');
  const v = scopedVisit(s, String(req.params.id));
  const reason = str(req.body?.reason, 300);
  if (!reason) bad('A correction needs a reason.');
  const f = req.body?.fields ?? {};
  const patch: Row = {}, before: Row = {};
  for (const k of CORRECTABLE) if (k in f) {
    let val: unknown = f[k];
    if (k === 'category') { val = nonCustomerCategory(str(val, 60)); if (!fdSettings().visitors.categories.includes(val as string)) bad('Choose a visitor category from the list.'); }
    else if (k === 'accompanying') { val = Math.round(Number(val)); if (!((val as number) >= 0 && (val as number) <= 50)) bad('Accompanying persons must be between 0 and 50.'); }
    else if (k === 'vehicle_no') val = vehicle(val);
    else { val = str(val, k === 'purpose' || k === 'remarks' ? 500 : 120) || null; if (k === 'name' && !val) bad('Visitor name cannot be empty.'); }
    if (val !== v[k]) { patch[k] = val; before[k] = v[k]; }
  }
  if (!Object.keys(patch).length) bad('Nothing to correct.');
  tx(() => {
    update(v, u, patch, 'Corrected', { reason, before, after: patch });
    audit(u, 'FD_VISITOR_CORRECTED', 'fd_visits', v.id, { pass_no: v.pass_no, reason, before, after: patch }, { branch: v.branch_id, ip: req.ip });
  });
  res.json(view(u, loadVisit(v.id)!, s));
}));

// ───────── employee self-service (own visitors only) ─────────
function selfEmp(u: SessionUser): string { if (!u.employee_id) bad('Your login is not linked to an employee record.'); return u.employee_id!; }
r.get('/front-desk/my/visitors', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const me = selfEmp(u);
  const rows = all(`${SELECT} WHERE v.host_employee_id = ? ORDER BY CASE WHEN v.status IN ('awaiting_approval','checked_in','approved','registered') THEN 0 ELSE 1 END, COALESCE(v.expected_arrival, v.created_at) DESC LIMIT 200`, me);
  res.json(rows.map((v) => view(u, v)));
}));
r.post('/front-desk/my/visitors', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  selfEmp(u);
  const i = parseInput(u, null, req.body ?? {}, true);
  if (!i.expected_arrival) bad('Give the expected arrival date and time.');
  if (Date.parse(i.expected_arrival!) < Date.parse(istToIso(ist().date, '00:00'))) bad('Expected arrival cannot be in the past.');
  const out = idempotent(u, idemKey(req), () => {
    const v = insertVisit(u, i, i.host.branch_id, 'approved', 'pre_registered', null);
    const at = ist(new Date(v.expected_arrival));
    fdNotifyDesk(v.branch_id, 'Expected visitor', `${v.name} is expected to meet ${u.name} on ${at.date} at ${at.time} · pass ${v.pass_no}.`, '/front-desk/visitors?tab=expected', undefined, u.id);
    return view(u, v);
  });
  res.status(201).json(out);
}));
function myVisit(u: SessionUser, id: string): Row {
  const v = loadVisit(id);
  if (!v || !u.employee_id || v.host_employee_id !== u.employee_id) notFound('Visit not found');
  return v!;
}
r.post('/front-desk/my/visitors/:id/decision', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const v = myVisit(u, String(req.params.id));
  const d = req.body?.decision;
  if (d !== 'approve' && d !== 'reject') bad('Decision must be approve or reject.');
  res.json(view(u, decide(u, v, d === 'approve', str(req.body?.reason, 300) || null)));
}));
r.post('/front-desk/my/visitors/:id/cancel', h((req, res) => {
  requireSub('visitors');
  const u = req.user;
  const v = myVisit(u, String(req.params.id));
  res.json(view(u, cancel(u, v, 'cancelled', str(req.body?.reason, 300) || 'Cancelled by host')));
}));

// ───────── files, QR verification ─────────
registerFiles('visit', ['photo_key'], (u, id) => {
  const v = get('SELECT id, branch_id, host_employee_id, photo_key FROM fd_visits WHERE id = ?', id);
  if (!v) return null;
  const s = fdScope(u);
  return (s.mode !== 'none' && fdBranchAllowed(s, v.branch_id)) || (!!u.employee_id && v.host_employee_id === u.employee_id) ? v : null;
});
function verifyOut(v: Row): Row {
  const today = ist().date;
  const valid = v.status === 'checked_in' ? clock() <= ms(v.valid_until)
    : v.status === 'approved' || v.status === 'registered' ? !v.expected_arrival || ist(new Date(v.expected_arrival)).date === today : false;
  return { kind: 'visitor', id: v.id, pass_no: v.pass_no, name: v.name, company: v.company, host: v.host_name, department: v.department, status: v.status, status_label: VISIT_STATUS[v.status],
    valid, valid_until: v.valid_until, branch: v.branch_name, accompanying: v.accompanying, overstay: isOverstay(v), link: '/front-desk/visitors?tab=register' };
}
registerVerifier('V', (_u, s, token) => { const v = get(`${SELECT} WHERE v.qr_token = ?`, token); return v && fdBranchAllowed(s, v.branch_id) ? verifyOut(v) : null; });
numberLookups.push((_u, s, text) => {
  if (!/^[A-Z0-9][A-Z0-9\-/_]{3,60}$/i.test(text)) return null;
  const v = get(`${SELECT} WHERE upper(v.pass_no) = ?`, text.toUpperCase());
  return v && fdBranchAllowed(s, v.branch_id) ? verifyOut(v) : null;
});

// ───────── overstay alerts, expiry, retention ─────────
registerSweep('visitors', () => {
  let n = 0;
  const st = fdSettings();
  if (!st.modules.visitors) return 0;
  for (const v of all(`${SELECT} WHERE v.status = 'checked_in'`)) {
    if (!isOverstay(v)) continue;
    const msg = `${v.name} (pass ${v.pass_no}) checked in at ${ist(new Date(v.checked_in_at)).time} IST and has not checked out.`;
    if (fdNotifyEmployee(v.host_employee_id, 'Visitor overstay', msg, '/my-front-desk', `visit:overstay:host:${v.id}`)) n++;
    fdNotifyDesk(v.branch_id, 'Visitor overstay', msg, '/front-desk/visitors?tab=inside', `visit:overstay:desk:${v.id}`);
  }
  const dayStart = istToIso(ist().date, '00:00');
  for (const v of all("SELECT * FROM fd_visits WHERE status IN ('registered','awaiting_approval','approved') AND COALESCE(expected_arrival, created_at) < ?", dayStart)) {
    update(v, null, { status: 'expired' }, 'Expired (appointment day passed)');
    audit(null, 'FD_VISITOR_EXPIRED', 'fd_visits', v.id, { pass_no: v.pass_no }, { branch: v.branch_id });
    n++;
  }
  const cutoff = new Date(clock() - st.visitors.retention_days * 864e5).toISOString();
  for (const v of all(`SELECT * FROM fd_visits WHERE retention_purged_at IS NULL AND status IN (${inList(TERMINAL)}) AND COALESCE(checked_out_at, updated_at) < ?`, ...TERMINAL, cutoff)) {
    if (v.photo_key) void files().del(v.photo_key).catch(() => {});
    const masked = PURGED + String(v.mobile).replace(/^purged:/, '').slice(-4);
    const hist = pushHistory(v, null, 'Personal data purged (retention)', { retention_days: st.visitors.retention_days });
    run('UPDATE fd_visits SET photo_key = NULL, mobile = ?, retention_purged_at = ?, history = ?, updated_at = ? WHERE id = ?', masked, now(), JSON.stringify(hist), now(), v.id);
    if (!get('SELECT 1 x FROM fd_visits WHERE visitor_id = ? AND retention_purged_at IS NULL', v.visitor_id)) {
      run("UPDATE fd_visitors SET mobile = 'purged:' || id, updated_at = ? WHERE id = ? AND mobile NOT LIKE 'purged:%'", now(), v.visitor_id);
    }
    audit(null, 'FD_VISITOR_RETENTION_PURGED', 'fd_visits', v.id, { pass_no: v.pass_no, retention_days: st.visitors.retention_days }, { branch: v.branch_id });
    n++;
  }
  return n;
});

// ───────── dashboard ─────────
registerSummary('visitors', ({ s, branch, date }) => {
  const b = fdBranchSql(s, 'v.branch_id', branch);
  const ds = istToIso(date, '00:00'), de = new Date(Date.parse(istToIso(date, '23:59')) + 59999).toISOString();
  const arrived = all(`${SELECT} WHERE ${b.sql} AND v.checked_in_at BETWEEN ? AND ?`, ...b.params, ds, de);
  const expected = all(`${SELECT} WHERE ${b.sql} AND v.status IN ('registered','awaiting_approval','approved') AND COALESCE(v.expected_arrival, v.created_at) <= ?`, ...b.params, de);
  const inside = all(`${SELECT} WHERE ${b.sql} AND v.status = 'checked_in'`, ...b.params);
  const pend = expected.filter((v) => v.status === 'awaiting_approval').sort((a, c) => String(a.created_at).localeCompare(String(c.created_at)));
  const over = inside.filter(isOverstay);
  const departed = all(`${SELECT} WHERE ${b.sql} AND v.checked_out_at BETWEEN ? AND ?`, ...b.params, ds, de);
  const activity: Row[] = [
    ...arrived.map((v) => ({ at: v.checked_in_at, type: 'visitor', text: `${v.name} checked in to meet ${v.host_name ?? '—'} · ${v.pass_no}`, link: '/front-desk/visitors?tab=inside' })),
    ...departed.map((v) => ({ at: v.checked_out_at, type: 'visitor', text: `${v.name} checked out · ${v.pass_no}`, link: '/front-desk/visitors?tab=register&status=checked_out' })),
  ];
  return {
    cards: {
      visitors_today: arrived.length,
      visitors_inside: inside.length,
      visitors_inside_headcount: inside.reduce((n, v) => n + 1 + (v.accompanying || 0), 0),
      expected_visitors: expected.length,
      pending_visitor_approvals: pend.length,
      overdue_visitors: over.length,
    },
    pending: pend.map((v) => ({ at: v.created_at, type: 'visitor', text: `${v.name} is awaiting approval from ${v.host_name ?? 'the host'} · ${v.pass_no}`, link: '/front-desk/visitors?tab=expected&status=awaiting_approval' })),
    alerts: over.map((v) => ({ at: v.checked_in_at, type: 'visitor', text: `${v.name} (pass ${v.pass_no}) is overstaying — checked in ${ist(new Date(v.checked_in_at)).time} IST to meet ${v.host_name ?? '—'}`, link: '/front-desk/visitors?tab=inside' })),
    activity,
  };
});

// ───────── reports ─────────
const fmt = (iso: string | null) => (iso ? `${ist(new Date(iso)).date} ${ist(new Date(iso)).time}` : '');
const mins = (a: string | null, b: string | null) => (a && b ? Math.max(0, Math.round((ms(b) - ms(a)) / 60e3)) : null);
function reportRows(s: FdScope, q: ReportQuery, extra = ''): Row[] {
  const b = fdBranchSql(s, 'v.branch_id', q.branch);
  const where = [b.sql, 'COALESCE(v.checked_in_at, v.expected_arrival, v.created_at) BETWEEN ? AND ?'];
  const p: (string | number)[] = [...b.params, istToIso(q.from, '00:00'), new Date(Date.parse(istToIso(q.to, '23:59')) + 59999).toISOString()];
  if (q.status) { where.push('v.status = ?'); p.push(q.status); }
  if (q.department) { where.push('v.department = ?'); p.push(q.department); }
  if (q.employee) { where.push('v.host_employee_id = ?'); p.push(q.employee); }
  if (q.q) { const like = `%${q.q.toLowerCase()}%`; where.push("(lower(v.name) LIKE ? OR lower(v.pass_no) LIKE ? OR lower(coalesce(v.company,'')) LIKE ? OR lower(coalesce(e.name,'')) LIKE ?)"); p.push(like, like, like, like); }
  if (extra) where.push(extra);
  const sec = s.mode === 'security';
  return all(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY COALESCE(v.checked_in_at, v.expected_arrival, v.created_at)`, ...p)
    .map((v) => ({ ...v, mobile: sec || String(v.mobile).startsWith(PURGED) ? maskMobile(v.mobile) : v.mobile }));
}
const G = 'Visitors';
registerReport({ key: 'visitor-register', title: 'Visitor Register', group: G, sub: 'visitors', build: (_u, s, q) => ({
  title: 'Visitor Register',
  columns: ['Pass no.', 'Visitor', 'Mobile', 'Company', 'Category', 'Purpose', 'Host', 'Department', 'Branch', 'Accompanying', 'Vehicle', 'Check-in', 'Check-out', 'Status', 'Receptionist'],
  rows: reportRows(s, q).map((v) => [v.pass_no, v.name, v.mobile, v.company, v.category, v.purpose, v.host_name, v.department, v.branch_name, v.accompanying, v.vehicle_no,
    fmt(v.checked_in_at), fmt(v.checked_out_at), VISIT_STATUS[v.status], v.receptionist_name]),
}) });
registerReport({ key: 'visitor-category', title: 'Visitor Category Report', group: G, sub: 'visitors', build: (_u, s, q) => {
  const m = new Map<string, { visits: number; inside: number; people: number }>();
  for (const v of reportRows(s, q, 'v.checked_in_at IS NOT NULL')) {
    const x = m.get(v.category) ?? { visits: 0, inside: 0, people: 0 };
    x.visits++; x.people += 1 + (v.accompanying || 0); if (v.status === 'checked_in') x.inside++;
    m.set(v.category, x);
  }
  return { title: 'Visitor Category Report', columns: ['Category', 'Visits', 'People (incl. accompanying)', 'Inside now'],
    rows: [...m.entries()].sort((a, b) => b[1].visits - a[1].visits).map(([c, x]) => [c, x.visits, x.people, x.inside]) };
} });
registerReport({ key: 'visitor-employee', title: 'Employee-wise Visitor Report', group: G, sub: 'visitors', build: (_u, s, q) => {
  const m = new Map<string, { name: string; code: string; dept: string; visits: number; minutes: number; n: number }>();
  for (const v of reportRows(s, q, 'v.checked_in_at IS NOT NULL')) {
    const x = m.get(v.host_employee_id) ?? { name: v.host_name, code: v.host_code, dept: v.department, visits: 0, minutes: 0, n: 0 };
    x.visits++;
    const d = mins(v.checked_in_at, v.checked_out_at); if (d != null) { x.minutes += d; x.n++; }
    m.set(v.host_employee_id, x);
  }
  return { title: 'Employee-wise Visitor Report', columns: ['Emp ID', 'Host employee', 'Department', 'Visits', 'Average duration (min)'],
    rows: [...m.values()].sort((a, b) => b.visits - a.visits).map((x) => [x.code, x.name, x.dept, x.visits, x.n ? Math.round(x.minutes / x.n) : null]) };
} });
registerReport({ key: 'visitor-duration', title: 'Visitor Duration Report', group: G, sub: 'visitors', build: (_u, s, q) => ({
  title: 'Visitor Duration Report', columns: ['Pass no.', 'Visitor', 'Company', 'Host', 'Check-in', 'Check-out', 'Duration (min)', 'Status'],
  rows: reportRows(s, q, 'v.checked_in_at IS NOT NULL').map((v) => [v.pass_no, v.name, v.company, v.host_name, fmt(v.checked_in_at), fmt(v.checked_out_at),
    mins(v.checked_in_at, v.checked_out_at ?? (v.status === 'checked_in' ? now() : null)), VISIT_STATUS[v.status]]),
  note: 'Visitors still inside show the duration so far.',
}) });
function insideRows(s: FdScope, q: ReportQuery): Row[] {
  const b = fdBranchSql(s, 'v.branch_id', q.branch);
  return all(`${SELECT} WHERE ${b.sql} AND v.status = 'checked_in' ORDER BY b.name, v.checked_in_at`, ...b.params);
}
registerReport({ key: 'visitors-inside', title: 'Visitors Currently Inside', group: G, sub: 'visitors', build: (_u, s, q) => ({
  title: 'Visitors Currently Inside', columns: ['Pass no.', 'Visitor', 'Company', 'Category', 'Host', 'Branch', 'Accompanying', 'Check-in', 'Valid until', 'Overstay'],
  rows: insideRows(s, q).map((v) => [v.pass_no, v.name, v.company, v.category, v.host_name, v.branch_name, v.accompanying, fmt(v.checked_in_at), fmt(v.valid_until), isOverstay(v) ? 'Yes' : 'No']),
  note: 'Current status; the date range does not apply.',
}) });
registerReport({ key: 'visitor-overstay', title: 'Visitor Overstay Report', group: G, sub: 'visitors', build: (_u, s, q) => {
  const grace = fdSettings().visitors.overstay_minutes * 60e3;
  const limitOf = (v: Row) => (v.expected_departure ? ms(v.expected_departure) + grace : v.valid_until ? ms(v.valid_until) : ms(v.checked_in_at) + grace);
  const endOf = (v: Row) => (v.checked_out_at ? ms(v.checked_out_at) : v.status === 'checked_in' ? clock() : NaN);
  const rows = reportRows(s, q, 'v.checked_in_at IS NOT NULL').filter((v) => endOf(v) > limitOf(v));
  return { title: 'Visitor Overstay Report', columns: ['Pass no.', 'Visitor', 'Host', 'Branch', 'Check-in', 'Expected departure / validity', 'Check-out', 'Over by (min)'],
    rows: rows.map((v) => [v.pass_no, v.name, v.host_name, v.branch_name, fmt(v.checked_in_at), fmt(v.expected_departure ?? v.valid_until), fmt(v.checked_out_at) || 'Still inside',
      Math.round((endOf(v) - limitOf(v)) / 60e3)]),
    note: `Overstay = inside after the expected departure plus ${grace / 60e3} minutes' grace, or after the pass validity when no departure time was given.` };
} });
registerReport({ key: 'emergency-occupancy', title: 'Emergency Occupancy (Visitors)', group: G, sub: 'visitors', build: (_u, s, q) => {
  const rows = insideRows(s, q);
  return { title: 'Emergency Occupancy (Visitors)', columns: ['Branch', 'Pass no.', 'Visitor', 'Company', 'Host', 'Accompanying', 'Headcount', 'Check-in', 'Vehicle'],
    rows: rows.map((v) => [v.branch_name, v.pass_no, v.name, v.company, v.host_name, v.accompanying, 1 + (v.accompanying || 0), fmt(v.checked_in_at), v.vehicle_no]),
    note: `Visitors inside now: ${rows.length}; total headcount ${rows.reduce((n, v) => n + 1 + (v.accompanying || 0), 0)}. Current status; the date range does not apply.` };
} });
registerReport({ key: 'receptionist-activity-visitors', title: 'Receptionist Activity (Visitors)', group: G, sub: 'visitors', build: (_u, s, q) => {
  const m = new Map<string, { reg: number; inn: number; out: number }>();
  const from = istToIso(q.from, '00:00'), to = new Date(Date.parse(istToIso(q.to, '23:59')) + 59999).toISOString();
  const b = fdBranchSql(s, 'v.branch_id', q.branch);
  for (const v of all(`SELECT v.history FROM fd_visits v WHERE ${b.sql} AND v.updated_at >= ?`, ...b.params, from)) {
    for (const e of JSON.parse(v.history || '[]') as Row[]) {
      if (e.at < from || e.at > to) continue;
      const kind = e.action === 'Registered' ? 'reg' : e.action === 'Checked in' ? 'inn' : String(e.action).startsWith('Checked out') ? 'out' : null;
      if (!kind) continue;
      const x = m.get(e.by) ?? { reg: 0, inn: 0, out: 0 };
      x[kind]++;
      m.set(e.by, x);
    }
  }
  return { title: 'Receptionist Activity (Visitors)', columns: ['User', 'Registered', 'Checked in', 'Checked out'], rows: [...m.entries()].sort().map(([k, x]) => [k, x.reg, x.inn, x.out]) };
} });
