// Front Desk — Courier Management (inward receipts and outward dispatches).
// Inward:  received → notified → awaiting_collection → collected → closed  (also refused, returned_to_sender, damaged)
// Outward: requested → ready → dispatched → in_transit → delivered → closed (also cancelled, delayed, undelivered, lost, returned)
// Tracking is recorded manually by the desk (each update is a history entry); nothing is fetched from or invented for a
// courier provider. A tracking link is shown only when the provider master has a https template containing {AWB}.
// Delayed deliveries raise an alert once (requester + desk) but do NOT change the status automatically: the desk decides
// whether the shipment is really delayed, undelivered or lost.
import crypto from 'node:crypto';
import express from 'express';
import { all, get, run, now, uid, tx } from '../db.ts';
import type { Row } from '../db.ts';
import { bad, forbid, notFound, audit, str, ist, istToIso, addDays, isDate, HttpError } from '../util.ts';
import type { SessionUser } from '../util.ts';
import { canSeeEmployee } from '../privacy.ts';
import { clockNow } from '../clock.ts';
import {
  h, needFd, fdScope, fdBranchSql, fdBranchAllowed, pickBranch, nextNumber, fdEmployee, empLite, phoneAny, pincode, dateOrNull, oneOf, storeDataUrl,
  registerFiles, fdNotifyEmployee, fdNotifyDesk, firstTime, idempotent, idemKey, registerSummary, registerReport, numberLookups, registerSweep, requireSub,
  pushHistory, parseRow, fdSettings,
} from './core.ts';
import type { FdScope, ReportQuery } from './core.ts';
import { CIN_STATUS, COUT_STATUS, CIN_OPEN, COUT_OPEN, PACKAGE_CONDITIONS, PAYMENT_MODES_COURIER } from '../../shared/frontDesk.ts';

export const fdCouriersRouter = express.Router();
const DESK_LINK = '/front-desk/couriers';
const MY_LINK = '/my-front-desk?tab=couriers';

// ───────── helpers ─────────
/** operations (receive, hand over, dispatch, update): Reception / HR / Administrator. Security and managers only view. */
function needDesk(u: SessionUser): FdScope {
  requireSub('couriers');
  const s = needFd(u, 'create');
  if (s.mode === 'security' || !s.edit) forbid('Courier operations are recorded by the front desk (Reception), HR or an administrator.');
  return s;
}
function needView(u: SessionUser): FdScope { requireSub('couriers'); return needFd(u, 'view'); }
const isAdmin = (s: FdScope) => s.mode === 'admin';
const normAwb = (v: unknown): string => str(v, 40).toUpperCase().replace(/[\s\-]/g, '');
const companyName = (v: unknown): string => {
  const x = str(v, 80);
  if (!x) bad('Choose the courier company.');
  const hit = fdSettings().couriers.companies.find((c) => c.name.toLowerCase() === x.toLowerCase());
  if (hit) return hit.name;
  if (/^Other:\s*\S/i.test(x)) return 'Other: ' + x.replace(/^Other:\s*/i, '').slice(0, 60);
  return bad('Choose a courier company from the master, or enter “Other: <name>”.');
};
const awbKey = (company: string, awb: string): string | null => (awb ? `${company.toLowerCase()}|${awb}` : null);
export const trackingUrl = (company: string | null, awb: string | null): string | null => {
  if (!company || !awb) return null;
  const t = fdSettings().couriers.companies.find((c) => c.name === company)?.tracking_url;
  return t && /^https:\/\//.test(t) && t.includes('{AWB}') ? t.replace('{AWB}', encodeURIComponent(awb)) : null;
};
const dayRange = (date: string) => [istToIso(date, '00:00'), istToIso(addDays(date, 1), '00:00')] as const;
const istDate = (iso: string | null | undefined): string | null => (iso ? ist(new Date(iso)).date : null);
const money = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n < 0 || n > 1e7) bad('Courier charges must be a positive amount in rupees.');
  return n;
};

/** the employee the recipient authorised (in HRMS) to collect on their behalf; the last authorise / revoke entry wins */
function authorisedOf(row: Row): string | null {
  const hist: Row[] = Array.isArray(row.history) ? row.history : JSON.parse(row.history || '[]');
  for (let i = hist.length - 1; i >= 0; i--) if (hist[i].kind === 'authorise') return hist[i].authorised_employee_id ?? null;
  return null;
}
function otpState(row: Row): { failures: number } {
  const hist: Row[] = Array.isArray(row.history) ? row.history : JSON.parse(row.history || '[]');
  let failures = 0;
  for (let i = hist.length - 1; i >= 0; i--) { if (hist[i].kind === 'otp_sent') break; if (hist[i].kind === 'otp_failed') failures++; }
  return { failures };
}
const otpHash = (id: string, otp: string) => crypto.createHash('sha256').update(`${id}:${otp}`).digest('hex');

const CIN_SELECT = `SELECT c.*, r.name AS recipient_name, r.code AS recipient_code, r.designation AS recipient_designation, b.name AS branch_name, b.code AS branch_code,
  cb.name AS collector_name_emp, cb.code AS collector_code FROM fd_couriers_in c JOIN employees r ON r.id = c.recipient_employee_id JOIN branches b ON b.id = c.branch_id
  LEFT JOIN employees cb ON cb.id = c.collected_by_employee_id`;
const COUT_SELECT = `SELECT c.*, r.name AS requester_name, r.code AS requester_code, b.name AS branch_name, b.code AS branch_code FROM fd_couriers_out c
  JOIN branches b ON b.id = c.branch_id LEFT JOIN employees r ON r.id = c.requested_by_employee_id`;

/** what a viewer sees: no OTP hash ever; security staff and employees do not see third-party phone numbers they do not need */
function viewIn(u: SessionUser, r: Row, s: FdScope | null): Row {
  const row = parseRow(r)!;
  const { otp_hash: _o, otp_expires_at: oe, ...rest } = row;
  const own = row.recipient_employee_id === u.employee_id || row.collected_by_employee_id === u.employee_id || authorisedOf(row) === u.employee_id;
  const desk = !!s && s.mode !== 'none' && fdBranchAllowed(s, row.branch_id);
  const out: Row = { ...rest, otp_pending: !!oe && Date.parse(oe) > clockNow().getTime(), authorised_employee_id: authorisedOf(row), status_label: CIN_STATUS[row.status] ?? row.status,
    authorised_name: null, open: CIN_OPEN.includes(row.status), age_hours: Math.floor((clockNow().getTime() - Date.parse(row.received_at)) / 36e5) };
  if (out.authorised_employee_id) out.authorised_name = empLite(u, out.authorised_employee_id)?.name ?? null;
  if (!desk || s!.mode === 'security') out.sender_phone = null;
  if (!desk && own) out.history = (row.history as Row[]).map((x) => ({ at: x.at, by: x.by, action: x.action }));
  return out;
}
function viewOut(u: SessionUser, r: Row, s: FdScope | null): Row {
  const row = parseRow(r)!;
  const desk = !!s && s.mode !== 'none' && fdBranchAllowed(s, row.branch_id);
  const out: Row = { ...row, status_label: COUT_STATUS[row.status] ?? row.status, tracking_url: trackingUrl(row.courier_company, row.awb), open: COUT_OPEN.includes(row.status),
    overdue: !!row.expected_delivery && ['dispatched', 'in_transit', 'delayed'].includes(row.status) && row.expected_delivery < ist().date };
  if (desk && s!.mode === 'security') out.recipient_phone = null;
  return out;
}

function loadIn(u: SessionUser, id: string): { row: Row; s: FdScope | null; own: boolean } {
  requireSub('couriers');
  const r = get(`${CIN_SELECT} WHERE c.id = ?`, id);
  if (!r) notFound('Courier receipt not found.');
  const s = fdScope(u);
  const own = r!.recipient_employee_id === u.employee_id || r!.collected_by_employee_id === u.employee_id || authorisedOf(parseRow(r)!) === u.employee_id;
  const desk = s.mode !== 'none' && fdBranchAllowed(s, r!.branch_id);
  if (!desk && !own) {
    if (s.mode !== 'none' && !s.all) forbid('This courier belongs to a branch outside your front desk assignment.');
    notFound('Courier receipt not found.');
  }
  return { row: r!, s: desk ? s : null, own };
}
function loadOut(u: SessionUser, id: string): { row: Row; s: FdScope | null; own: boolean } {
  requireSub('couriers');
  const r = get(`${COUT_SELECT} WHERE c.id = ?`, id);
  if (!r) notFound('Dispatch not found.');
  const s = fdScope(u);
  const own = r!.requested_by_employee_id === u.employee_id;
  const desk = s.mode !== 'none' && fdBranchAllowed(s, r!.branch_id);
  if (!desk && !own) {
    if (s.mode !== 'none' && !s.all) forbid('This dispatch belongs to a branch outside your front desk assignment.');
    notFound('Dispatch not found.');
  }
  return { row: r!, s: desk ? s : null, own };
}
function deskIn(u: SessionUser, id: string): { row: Row; s: FdScope } {
  const s = needDesk(u);
  const r = get(`${CIN_SELECT} WHERE c.id = ?`, id);
  if (!r) notFound('Courier receipt not found.');
  if (!fdBranchAllowed(s, r!.branch_id)) forbid('This courier belongs to a branch outside your front desk assignment.');
  return { row: parseRow(r)!, s };
}
function deskOut(u: SessionUser, id: string): { row: Row; s: FdScope } {
  const s = needDesk(u);
  const r = get(`${COUT_SELECT} WHERE c.id = ?`, id);
  if (!r) notFound('Dispatch not found.');
  if (!fdBranchAllowed(s, r!.branch_id)) forbid('This dispatch belongs to a branch outside your front desk assignment.');
  return { row: parseRow(r)!, s };
}
const getIn = (u: SessionUser, id: string, s: FdScope | null) => viewIn(u, get(`${CIN_SELECT} WHERE c.id = ?`, id)!, s);
const getOut = (u: SessionUser, id: string, s: FdScope | null) => viewOut(u, get(`${COUT_SELECT} WHERE c.id = ?`, id)!, s);

function setIn(id: string, u: SessionUser | null, fields: Row, history: Row[]) {
  const keys = Object.keys(fields);
  run(`UPDATE fd_couriers_in SET ${keys.map((k) => `${k} = ?`).join(', ')}${keys.length ? ', ' : ''}history = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => fields[k]), JSON.stringify(history), u?.id ?? null, now(), id);
}
function setOut(id: string, u: SessionUser | null, fields: Row, history: Row[]) {
  const keys = Object.keys(fields);
  run(`UPDATE fd_couriers_out SET ${keys.map((k) => `${k} = ?`).join(', ')}${keys.length ? ', ' : ''}history = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => fields[k]), JSON.stringify(history), u?.id ?? null, now(), id);
}

// ───────── list filters ─────────
function listWhere(s: FdScope, q: Row, dateCol: string, kind: 'in' | 'out'): { sql: string; params: (string | number)[] } {
  const b = fdBranchSql(s, 'c.branch_id', q.branch);
  const w: string[] = [b.sql]; const p: (string | number)[] = [...b.params];
  const status = str(q.status, 30);
  if (status === 'open') { const o = kind === 'in' ? CIN_OPEN : COUT_OPEN; w.push(`c.status IN (${o.map(() => '?').join(',')})`); p.push(...o); }
  else if (status && status !== 'all') { w.push('c.status = ?'); p.push(status); }
  if (isDate(q.from)) { w.push(`${dateCol} >= ?`); p.push(istToIso(q.from, '00:00')); }
  if (isDate(q.to)) { w.push(`${dateCol} < ?`); p.push(istToIso(addDays(q.to, 1), '00:00')); }
  const text = str(q.q, 60).toLowerCase();
  if (text) {
    const like = `%${text}%`;
    if (kind === 'in') { w.push("(lower(c.receipt_no) LIKE ? OR lower(coalesce(c.awb,'')) LIKE ? OR lower(c.sender_name) LIKE ? OR lower(coalesce(c.sender_company,'')) LIKE ? OR lower(r.name) LIKE ? OR lower(r.code) LIKE ?)"); p.push(like, like, like, like, like, like); }
    else { w.push("(lower(c.dispatch_no) LIKE ? OR lower(coalesce(c.awb,'')) LIKE ? OR lower(c.recipient_name) LIKE ? OR lower(coalesce(c.recipient_company,'')) LIKE ? OR lower(coalesce(r.name,'')) LIKE ? OR lower(c.city) LIKE ?)"); p.push(like, like, like, like, like, like); }
  }
  if (typeof q.employee === 'string' && q.employee) { w.push(kind === 'in' ? 'c.recipient_employee_id = ?' : 'c.requested_by_employee_id = ?'); p.push(q.employee); }
  return { sql: w.join(' AND '), params: p };
}

// ═════════ INWARD ═════════
fdCouriersRouter.get('/front-desk/couriers/in', h((req, res) => {
  const u = req.user;
  const s = needView(u);
  const w = listWhere(s, req.query as Row, 'c.received_at', 'in');
  const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 200));
  const rows = all(`${CIN_SELECT} WHERE ${w.sql} ORDER BY c.received_at DESC LIMIT ?`, ...w.params, limit);
  res.json(rows.filter((r) => canSeeEmployee(u, r.recipient_employee_id)).map((r) => viewIn(u, r, s)));
}));
fdCouriersRouter.get('/front-desk/couriers/in/:id', h((req, res) => {
  const { row, s } = loadIn(req.user, String(req.params.id));
  res.json(viewIn(req.user, row, s));
}));

/** duplicate tracking number for the same provider (a different provider may reuse the same number) */
function duplicateAwb(table: 'fd_couriers_in' | 'fd_couriers_out', key: string | null, exceptId?: string): void {
  if (!key) return;
  const hit = get(`SELECT id, ${table === 'fd_couriers_in' ? 'receipt_no' : 'dispatch_no'} AS no FROM ${table} WHERE awb_key = ? AND id != ?`, key, exceptId ?? '-');
  if (hit) throw new HttpError(409, `This tracking number is already recorded for the same courier company (${hit.no}).`, 'duplicate_awb');
}

fdCouriersRouter.post('/front-desk/couriers/in', h(async (req, res) => {
  const u = req.user;
  const s = needDesk(u);
  const b = req.body ?? {};
  const st = fdSettings().couriers;
  const branch = pickBranch(u, s, b.branch_id);
  const company = companyName(b.courier_company);
  const awb = normAwb(b.awb);
  if (awb && !/^[A-Z0-9]{4,40}$/.test(awb)) bad('The AWB / tracking number may contain letters and digits only.');
  const sender = str(b.sender_name, 120);
  if (!sender) bad('Sender name is required.');
  const recipient = fdEmployee(u, s, b.recipient_employee_id, 'Recipient');
  const ptype = oneOf(b.package_type, st.package_types, 'package type');
  const cond = oneOf(b.package_condition || 'Good', PACKAGE_CONDITIONS, 'package condition');
  const packages = Math.round(Number(b.packages ?? 1));
  if (!(packages >= 1 && packages <= 500)) bad('Number of packages must be between 1 and 500.');
  if (st.photo === 'mandatory' && !b.photo) bad('A parcel photograph is required by the front desk settings.');
  if (st.photo === 'disabled' && b.photo) bad('Parcel photographs are switched off in the front desk settings.');
  const key = awbKey(company, awb);
  duplicateAwb('fd_couriers_in', key);
  const photoKey = b.photo ? await storeDataUrl('cin', b.photo, 2_500_000, false) : null;
  const out = idempotent(u, idemKey(req), () => tx(() => {
    duplicateAwb('fd_couriers_in', key);
    const id = uid('cin');
    const no = nextNumber('courier_in', branch);
    const at = now();
    const damaged = cond !== 'Good';
    let hist: Row[] = pushHistory({ history: '[]' }, u, 'Received at the front desk', { to: 'received', kind: 'received', condition: cond });
    run(`INSERT INTO fd_couriers_in (id, receipt_no, branch_id, received_at, courier_company, awb, awb_key, sender_name, sender_company, sender_phone, recipient_employee_id, department,
      package_type, packages, package_condition, photo_key, received_by, received_by_name, storage_location, remarks, status, history, created_by, created_at, updated_by, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, no, branch, at, company, awb || null, key, sender, str(b.sender_company, 120) || null, phoneAny(b.sender_phone), recipient.id, recipient.department,
      ptype, packages, cond, photoKey, u.id, u.name, str(b.storage_location, 120) || null, str(b.remarks, 500) || null, 'received', JSON.stringify(hist), u.id, at, u.id, at);
    const sent = fdNotifyEmployee(recipient.id, 'Courier received for you', `${no}: ${ptype}${packages > 1 ? ` × ${packages}` : ''} from ${sender}${company ? ` (${company})` : ''} is at the front desk${damaged ? ` — condition: ${cond}` : ''}. Please collect it.`, MY_LINK);
    hist = pushHistory({ history: JSON.stringify(hist) }, null, sent ? 'Recipient notified in HRMS' : 'Recipient has no active login; notify in person', { kind: 'notified', to: damaged ? 'damaged' : 'notified' });
    setIn(id, null, { status: damaged ? 'damaged' : 'notified', notified_at: at }, hist);
    if (damaged) fdNotifyDesk(branch, 'Damaged courier received', `${no} for ${recipient.name}: ${cond}.`, `${DESK_LINK}?tab=inward`, undefined, u.id);
    audit(u, 'FD_COURIER_IN_RECEIVED', 'fd_couriers_in', id, { receipt_no: no, company, awb: awb || null, recipient: recipient.code, condition: cond }, { branch, ip: req.ip });
    return getIn(u, id, s);
  }));
  res.status(201).json(out);
}));

/** edit operational details while the parcel is still at the desk */
fdCouriersRouter.patch('/front-desk/couriers/in/:id', h((req, res) => {
  const u = req.user;
  const { row, s } = deskIn(u, String(req.params.id));
  if (!CIN_OPEN.includes(row.status)) throw new HttpError(409, 'This courier is closed. Use an administrator correction with a reason.');
  const b = req.body ?? {};
  const f: Row = {};
  if ('storage_location' in b) f.storage_location = str(b.storage_location, 120) || null;
  if ('remarks' in b) f.remarks = str(b.remarks, 500) || null;
  if (!Object.keys(f).length) bad('Nothing to update.');
  tx(() => {
    setIn(row.id, u, f, pushHistory(row, u, 'Details updated', { fields: Object.keys(f) }));
    audit(u, 'FD_COURIER_IN_UPDATED', 'fd_couriers_in', row.id, f, { branch: row.branch_id, ip: req.ip });
  });
  res.json(getIn(u, row.id, s));
}));

const IN_ACTIONS: Record<string, { to: string; from: string[]; label: string; reason?: boolean }> = {
  refuse: { to: 'refused', from: ['received', 'notified', 'awaiting_collection', 'damaged'], label: 'Refused', reason: true },
  return_to_sender: { to: 'returned_to_sender', from: ['received', 'notified', 'awaiting_collection', 'damaged', 'refused'], label: 'Returned to sender', reason: true },
  mark_damaged: { to: 'damaged', from: ['received', 'notified', 'awaiting_collection'], label: 'Marked damaged (held)', reason: true },
  release_damaged: { to: 'awaiting_collection', from: ['damaged'], label: 'Released for collection' },
  close: { to: 'closed', from: ['collected'], label: 'Closed' },
};
fdCouriersRouter.post('/front-desk/couriers/in/:id/action', h((req, res) => {
  const u = req.user;
  const { row, s } = deskIn(u, String(req.params.id));
  const a = IN_ACTIONS[String(req.body?.action)];
  if (!a) bad('Unknown action.');
  if (!a!.from.includes(row.status)) throw new HttpError(409, `This courier is “${CIN_STATUS[row.status]}”; “${a!.label}” is not allowed now.`);
  const reason = str(req.body?.reason, 300);
  if (a!.reason && !reason) bad('Give a reason.');
  tx(() => {
    setIn(row.id, u, { status: a!.to }, pushHistory(row, u, a!.label, { from: row.status, to: a!.to, reason: reason || null }));
    audit(u, 'FD_COURIER_IN_' + a!.to.toUpperCase(), 'fd_couriers_in', row.id, { receipt_no: row.receipt_no, from: row.status, reason: reason || null }, { branch: row.branch_id, ip: req.ip });
    if (['refused', 'returned_to_sender', 'damaged'].includes(a!.to)) fdNotifyEmployee(row.recipient_employee_id, `Courier ${CIN_STATUS[a!.to].toLowerCase()}`, `${row.receipt_no} from ${row.sender_name}: ${reason}`, MY_LINK);
  });
  res.json(getIn(u, row.id, s));
}));

const ackAllowed = (m: 'self' | 'otp' | 'signature') => { const cfg = fdSettings().couriers.ack_method; return cfg === 'any' || cfg === m; };

/** one-time collection code, delivered only to the recipient (in-app, and e-mail when enabled); never returned to the desk */
fdCouriersRouter.post('/front-desk/couriers/in/:id/otp', h((req, res) => {
  const u = req.user;
  const { row, s } = deskIn(u, String(req.params.id));
  if (!ackAllowed('otp')) forbid('OTP collection is not enabled in the front desk settings.');
  if (!CIN_OPEN.includes(row.status)) throw new HttpError(409, 'This courier is no longer awaiting collection.');
  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(clockNow().getTime() + 15 * 60e3).toISOString();
  tx(() => {
    setIn(row.id, u, { otp_hash: otpHash(row.id, otp), otp_expires_at: expires }, pushHistory(row, u, 'Collection OTP sent to the recipient', { kind: 'otp_sent' }));
    fdNotifyEmployee(row.recipient_employee_id, 'Courier collection code', `Your code to collect ${row.receipt_no} at the front desk is ${otp}. It is valid for 15 minutes. Share it only at the desk.`, MY_LINK);
    audit(u, 'FD_COURIER_OTP_SENT', 'fd_couriers_in', row.id, { receipt_no: row.receipt_no }, { branch: row.branch_id, ip: req.ip });
  });
  res.json({ ok: true, sent_to: row.recipient_name, expires_at: expires });
}));

/** desk hand-over, verified by the recipient's OTP or a signature captured at the desk */
fdCouriersRouter.post('/front-desk/couriers/in/:id/collect', h(async (req, res) => {
  const u = req.user;
  const { row, s } = deskIn(u, String(req.params.id));
  if (!CIN_OPEN.includes(row.status)) throw new HttpError(409, `This courier is “${CIN_STATUS[row.status]}” and cannot be handed over.`);
  const b = req.body ?? {};
  const method = b.method === 'otp' ? 'otp' : b.method === 'signature' ? 'signature' : bad('Choose how the collection is verified: OTP or signature.');
  if (!ackAllowed(method)) forbid(fdSettings().couriers.ack_method === 'self' ? 'Employees acknowledge collection themselves in HRMS (front desk settings).' : `Collection by ${method === 'otp' ? 'OTP' : 'signature'} is not enabled in the front desk settings.`);
  const collector = b.collected_by_employee_id && b.collected_by_employee_id !== row.recipient_employee_id ? fdEmployee(u, s, b.collected_by_employee_id, 'Collected by') : null;
  if (method === 'otp') {
    if (!row.otp_hash || !row.otp_expires_at || Date.parse(row.otp_expires_at) < clockNow().getTime()) bad('No valid OTP. Send a new code to the recipient.');
    if (otpState(row).failures >= 5) { tx(() => setIn(row.id, u, { otp_hash: null, otp_expires_at: null }, pushHistory(row, u, 'OTP locked after 5 wrong attempts', { kind: 'otp_locked' }))); throw new HttpError(429, 'Too many wrong codes. Send a new OTP to the recipient.'); }
    const given = str(b.otp, 6);
    const ok = /^\d{6}$/.test(given) && crypto.timingSafeEqual(Buffer.from(otpHash(row.id, given)), Buffer.from(row.otp_hash));
    if (!ok) {
      tx(() => { setIn(row.id, u, {}, pushHistory(row, u, 'Wrong OTP entered', { kind: 'otp_failed' })); audit(u, 'FD_COURIER_OTP_FAILED', 'fd_couriers_in', row.id, {}, { branch: row.branch_id, ip: req.ip }); });
      bad('The OTP is not correct.');
    }
  }
  // on behalf: the recipient's OTP is their consent; with a signature the recipient must have authorised that colleague in HRMS
  if (collector && method === 'signature' && authorisedOf(row) !== collector.id) forbid(`${row.recipient_name} has not authorised ${collector.name} to collect this courier. Use the recipient's OTP, or ask the recipient to authorise the colleague in HRMS.`);
  if (method === 'signature' && !b.signature) bad('Capture the collector’s signature.');
  const sigKey = method === 'signature' ? await storeDataUrl('cin-sig', b.signature, 600_000, false) : null;
  const at = now();
  const name = collector?.name ?? row.recipient_name;
  tx(() => {
    const cur = parseRow(get('SELECT * FROM fd_couriers_in WHERE id = ?', row.id))!;
    if (!CIN_OPEN.includes(cur.status)) throw new HttpError(409, 'This courier was handed over a moment ago.');
    setIn(row.id, u, { status: 'collected', collected_at: at, collected_by_employee_id: collector?.id ?? row.recipient_employee_id, collected_by_name: name, on_behalf_of: collector ? 1 : 0,
      ack_method: method, ack_at: at, signature_key: sigKey, handed_over_by: u.name, otp_hash: null, otp_expires_at: null },
      pushHistory(cur, u, `Handed over to ${name}${collector ? ` on behalf of ${row.recipient_name}` : ''} (${method === 'otp' ? 'OTP verified' : 'signature captured'})`, { kind: 'collected', from: cur.status, to: 'collected' }));
    audit(u, 'FD_COURIER_IN_COLLECTED', 'fd_couriers_in', row.id, { receipt_no: row.receipt_no, method, collected_by: collector?.code ?? row.recipient_code, on_behalf: !!collector }, { branch: row.branch_id, ip: req.ip });
    if (collector) fdNotifyEmployee(row.recipient_employee_id, 'Courier collected on your behalf', `${row.receipt_no} was collected by ${collector.name}.`, MY_LINK);
  });
  res.json(getIn(u, row.id, s));
}));

/** administrator correction of a completed record: reason mandatory, before / after kept in history and the audit trail */
const IN_CORRECTABLE = ['storage_location', 'remarks', 'sender_name', 'sender_company', 'sender_phone', 'packages', 'package_type', 'package_condition', 'awb'];
fdCouriersRouter.post('/front-desk/couriers/in/:id/correct', h((req, res) => {
  const u = req.user;
  const { row, s } = deskIn(u, String(req.params.id));
  if (!isAdmin(s)) forbid('Only an administrator can correct a courier record.');
  const reason = str(req.body?.reason, 300);
  if (reason.length < 5) bad('A correction reason is required.');
  const ch = req.body?.changes ?? {};
  const f: Row = {};
  for (const k of IN_CORRECTABLE) if (k in ch) f[k] = k === 'packages' ? Math.max(1, Math.round(Number(ch[k]) || 1)) : k === 'sender_phone' ? phoneAny(ch[k]) : k === 'awb' ? (normAwb(ch[k]) || null) : str(ch[k], 300) || null;
  if ('package_condition' in f) f.package_condition = oneOf(f.package_condition, PACKAGE_CONDITIONS, 'package condition');
  if ('awb' in f) { f.awb_key = awbKey(row.courier_company, f.awb ?? ''); duplicateAwb('fd_couriers_in', f.awb_key, row.id); }
  if (!Object.keys(f).length) bad('Nothing to correct.');
  const before = Object.fromEntries(Object.keys(f).map((k) => [k, row[k] ?? null]));
  tx(() => {
    setIn(row.id, u, f, pushHistory(row, u, 'Administrator correction', { kind: 'correction', reason, before, after: f }));
    audit(u, 'FD_COURIER_IN_CORRECTED', 'fd_couriers_in', row.id, { reason, before, after: f }, { branch: row.branch_id, ip: req.ip });
  });
  res.json(getIn(u, row.id, s));
}));

// ═════════ OUTWARD ═════════
fdCouriersRouter.get('/front-desk/couriers/out', h((req, res) => {
  const u = req.user;
  const s = needView(u);
  const w = listWhere(s, req.query as Row, 'c.created_at', 'out');
  const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 200));
  res.json(all(`${COUT_SELECT} WHERE ${w.sql} ORDER BY c.created_at DESC LIMIT ?`, ...w.params, limit).filter((r) => !r.requested_by_employee_id || canSeeEmployee(u, r.requested_by_employee_id)).map((r) => viewOut(u, r, s)));
}));
fdCouriersRouter.get('/front-desk/couriers/out/:id', h((req, res) => {
  const { row, s } = loadOut(req.user, String(req.params.id));
  res.json(viewOut(req.user, row, s));
}));

function outwardFields(b: Row, requireAll: boolean): Row {
  const st = fdSettings().couriers;
  const recipient = str(b.recipient_name, 120);
  if (!recipient) bad('Recipient name is required.');
  const address = str(b.address, 500);
  if (address.length < 8) bad('Enter the complete delivery address.');
  const city = str(b.city, 80), state = str(b.state, 80);
  if (!city) bad('City is required.');
  if (!state) bad('State is required.');
  const desc = str(b.package_description, 300);
  if (!desc) bad('Describe the package contents.');
  const qty = Math.round(Number(b.quantity ?? 1));
  if (!(qty >= 1 && qty <= 500)) bad('Quantity must be between 1 and 500.');
  const w = b.weight_kg == null || b.weight_kg === '' ? null : Number(b.weight_kg);
  if (w != null && !(w > 0 && w <= 1000)) bad('Weight must be between 0 and 1000 kg.');
  void requireAll;
  return {
    recipient_name: recipient, recipient_company: str(b.recipient_company, 120) || null, recipient_phone: phoneAny(b.recipient_phone),
    address, city, state, pincode: pincode(b.pincode), package_description: desc, package_type: oneOf(b.package_type, st.package_types, 'package type'), quantity: qty,
    weight_kg: w == null ? null : Math.round(w * 1000) / 1000, expected_delivery: dateOrNull(b.expected_delivery, 'Expected delivery date'), remarks: str(b.remarks, 500) || null,
  };
}
function createOutward(u: SessionUser, branch: string, requester: { id: string; department: string | null } | null, f: Row, status: 'requested' | 'ready', extra: Row, ip: string) {
  return tx(() => {
    const id = uid('cout'); const no = nextNumber('courier_out', branch); const at = now();
    const all2: Row = { ...f, ...extra };
    const hist = pushHistory({ history: '[]' }, u, status === 'requested' ? 'Dispatch requested' : 'Dispatch entry created at the desk', { to: status });
    const cols = ['id', 'dispatch_no', 'branch_id', 'requested_by_employee_id', 'department', ...Object.keys(all2), 'status', 'history', 'created_by', 'created_at', 'updated_by', 'updated_at'];
    run(`INSERT INTO fd_couriers_out (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`,
      id, no, branch, requester?.id ?? null, requester?.department ?? null, ...Object.values(all2), status, JSON.stringify(hist), u.id, at, u.id, at);
    audit(u, status === 'requested' ? 'FD_COURIER_OUT_REQUESTED' : 'FD_COURIER_OUT_CREATED', 'fd_couriers_out', id, { dispatch_no: no, recipient: f.recipient_name, city: f.city }, { branch, ip });
    if (status === 'requested') fdNotifyDesk(branch, 'Courier dispatch requested', `${no}: ${u.name} → ${f.recipient_name}, ${f.city}.`, `${DESK_LINK}?tab=outward&status=requested`, undefined, u.id);
    return id;
  });
}
fdCouriersRouter.post('/front-desk/couriers/out', h((req, res) => {
  const u = req.user;
  const s = needDesk(u);
  const b = req.body ?? {};
  const branch = pickBranch(u, s, b.branch_id);
  const requester = b.requested_by_employee_id ? fdEmployee(u, s, b.requested_by_employee_id, 'Requesting employee') : null;
  const f = outwardFields(b, true);
  const out = idempotent(u, idemKey(req), () => getOut(u, createOutward(u, branch, requester, f, 'ready', {}, req.ip ?? ''), s));
  res.status(201).json(out);
}));

fdCouriersRouter.post('/front-desk/couriers/out/:id/dispatch', h(async (req, res) => {
  const u = req.user;
  const { row, s } = deskOut(u, String(req.params.id));
  if (!['requested', 'ready'].includes(row.status)) throw new HttpError(409, `This dispatch is “${COUT_STATUS[row.status]}” and cannot be dispatched again.`);
  const b = req.body ?? {};
  const company = companyName(b.courier_company);
  const awb = normAwb(b.awb);
  if (awb && !/^[A-Z0-9]{4,40}$/.test(awb)) bad('The AWB / tracking number may contain letters and digits only.');
  if (!awb && company !== 'Hand delivery') bad('Enter the AWB / tracking number from the courier receipt.');
  const key = awbKey(company, awb);
  duplicateAwb('fd_couriers_out', key, row.id);
  const charges = money(b.charges);
  const mode = b.payment_mode ? oneOf(b.payment_mode, PAYMENT_MODES_COURIER, 'payment mode') : null;
  const expected = dateOrNull(b.expected_delivery, 'Expected delivery date') ?? row.expected_delivery;
  if (expected && expected < ist().date) bad('Expected delivery cannot be in the past.');
  const w = b.weight_kg == null || b.weight_kg === '' ? row.weight_kg : Number(b.weight_kg);
  if (w != null && !(w > 0 && w <= 1000)) bad('Weight must be between 0 and 1000 kg.');
  const receipt = b.receipt ? await storeDataUrl('cout', b.receipt) : null;
  const at = now();
  tx(() => {
    setOut(row.id, u, { status: 'dispatched', courier_company: company, awb: awb || null, awb_key: key, charges, payment_mode: mode, expected_delivery: expected, weight_kg: w,
      dispatched_at: at, dispatched_by: u.name, ...(receipt ? { receipt_key: receipt } : {}) },
      pushHistory(row, u, `Dispatched via ${company}${awb ? ` (AWB ${awb})` : ''}`, { from: row.status, to: 'dispatched' }));
    audit(u, 'FD_COURIER_OUT_DISPATCHED', 'fd_couriers_out', row.id, { dispatch_no: row.dispatch_no, company, awb: awb || null, charges }, { branch: row.branch_id, ip: req.ip });
    fdNotifyEmployee(row.requested_by_employee_id, 'Your courier was dispatched', `${row.dispatch_no} to ${row.recipient_name}, ${row.city} via ${company}${awb ? ` — AWB ${awb}` : ''}${expected ? `. Expected by ${expected}` : ''}.`, MY_LINK);
  });
  res.json(getOut(u, row.id, s));
}));

/** manual tracking / status updates recorded by the desk */
const OUT_MOVES: Record<string, string[]> = {
  ready: ['requested'], in_transit: ['dispatched', 'delayed', 'undelivered'], delayed: ['dispatched', 'in_transit'], undelivered: ['dispatched', 'in_transit', 'delayed'],
  lost: ['dispatched', 'in_transit', 'delayed', 'undelivered'], returned: ['dispatched', 'in_transit', 'delayed', 'undelivered'], cancelled: ['requested', 'ready'],
  note: ['dispatched', 'in_transit', 'delayed', 'undelivered'], closed: ['delivered', 'returned', 'cancelled', 'lost'],
};
fdCouriersRouter.post('/front-desk/couriers/out/:id/update', h((req, res) => {
  const u = req.user;
  const { row, s } = deskOut(u, String(req.params.id));
  const to = String(req.body?.status ?? '');
  if (!OUT_MOVES[to]) bad('Choose a valid tracking update.');
  if (!OUT_MOVES[to].includes(row.status)) throw new HttpError(409, `This dispatch is “${COUT_STATUS[row.status]}”; that update is not allowed now.`);
  const note = str(req.body?.note, 400);
  if (['delayed', 'undelivered', 'lost', 'returned', 'cancelled', 'note'].includes(to) && !note) bad('Add a note for this update (what the courier reported, or why).');
  tx(() => {
    const label = to === 'note' ? 'Tracking note' : COUT_STATUS[to];
    setOut(row.id, u, to === 'note' ? {} : { status: to }, pushHistory(row, u, label, { from: row.status, to: to === 'note' ? row.status : to, note: note || null, kind: 'tracking' }));
    audit(u, 'FD_COURIER_OUT_' + to.toUpperCase(), 'fd_couriers_out', row.id, { dispatch_no: row.dispatch_no, from: row.status, note: note || null }, { branch: row.branch_id, ip: req.ip });
    if (['delayed', 'undelivered', 'lost', 'returned', 'cancelled'].includes(to)) fdNotifyEmployee(row.requested_by_employee_id, `Courier ${COUT_STATUS[to].toLowerCase()}`, `${row.dispatch_no} to ${row.recipient_name}: ${note}`, MY_LINK);
  });
  res.json(getOut(u, row.id, s));
}));
fdCouriersRouter.post('/front-desk/couriers/out/:id/deliver', h(async (req, res) => {
  const u = req.user;
  const { row, s } = deskOut(u, String(req.params.id));
  if (!['dispatched', 'in_transit', 'delayed', 'undelivered'].includes(row.status)) throw new HttpError(409, `This dispatch is “${COUT_STATUS[row.status]}”; it cannot be marked delivered.`);
  const d = dateOrNull(req.body?.delivered_date, 'Delivery date');
  if (!d) bad('Enter the actual delivery date (from the courier’s proof of delivery or the recipient’s confirmation).');
  if (d! > ist().date) bad('The delivery date cannot be in the future.');
  if (row.dispatched_at && d! < istDate(row.dispatched_at)!) bad('The delivery date cannot be before the dispatch date.');
  const pod = req.body?.pod ? await storeDataUrl('cout', req.body.pod) : null;
  const deliveredAt = istToIso(d!, '12:00');
  tx(() => {
    setOut(row.id, u, { status: 'delivered', delivered_at: deliveredAt, ...(pod ? { pod_key: pod } : {}) }, pushHistory(row, u, `Delivered on ${d}${pod ? ' (proof of delivery attached)' : ''}`, { from: row.status, to: 'delivered', note: str(req.body?.note, 300) || null }));
    audit(u, 'FD_COURIER_OUT_DELIVERED', 'fd_couriers_out', row.id, { dispatch_no: row.dispatch_no, delivered: d, pod: !!pod }, { branch: row.branch_id, ip: req.ip });
    fdNotifyEmployee(row.requested_by_employee_id, 'Your courier was delivered', `${row.dispatch_no} to ${row.recipient_name}, ${row.city} was delivered on ${d}.`, MY_LINK);
  });
  res.json(getOut(u, row.id, s));
}));
const OUT_CORRECTABLE = ['charges', 'payment_mode', 'awb', 'weight_kg', 'remarks', 'expected_delivery', 'recipient_phone'];
fdCouriersRouter.post('/front-desk/couriers/out/:id/correct', h((req, res) => {
  const u = req.user;
  const { row, s } = deskOut(u, String(req.params.id));
  if (!isAdmin(s)) forbid('Only an administrator can correct a dispatch record.');
  const reason = str(req.body?.reason, 300);
  if (reason.length < 5) bad('A correction reason is required.');
  const ch = req.body?.changes ?? {};
  const f: Row = {};
  for (const k of OUT_CORRECTABLE) if (k in ch) {
    if (k === 'charges') f.charges = money(ch.charges);
    else if (k === 'payment_mode') f.payment_mode = ch.payment_mode ? oneOf(ch.payment_mode, PAYMENT_MODES_COURIER, 'payment mode') : null;
    else if (k === 'awb') { f.awb = normAwb(ch.awb) || null; f.awb_key = awbKey(row.courier_company ?? '', f.awb ?? ''); duplicateAwb('fd_couriers_out', f.awb_key, row.id); }
    else if (k === 'weight_kg') f.weight_kg = ch.weight_kg == null || ch.weight_kg === '' ? null : Number(ch.weight_kg);
    else if (k === 'expected_delivery') f.expected_delivery = dateOrNull(ch.expected_delivery, 'Expected delivery date');
    else if (k === 'recipient_phone') f.recipient_phone = phoneAny(ch.recipient_phone);
    else f[k] = str(ch[k], 500) || null;
  }
  if (!Object.keys(f).length) bad('Nothing to correct.');
  const before = Object.fromEntries(Object.keys(f).map((k) => [k, row[k] ?? null]));
  tx(() => {
    setOut(row.id, u, f, pushHistory(row, u, 'Administrator correction', { kind: 'correction', reason, before, after: f }));
    audit(u, 'FD_COURIER_OUT_CORRECTED', 'fd_couriers_out', row.id, { reason, before, after: f }, { branch: row.branch_id, ip: req.ip });
  });
  res.json(getOut(u, row.id, s));
}));
/** edit a dispatch entry before it leaves (recipient / address / package details) */
fdCouriersRouter.patch('/front-desk/couriers/out/:id', h((req, res) => {
  const u = req.user;
  const { row, s } = deskOut(u, String(req.params.id));
  if (!['requested', 'ready'].includes(row.status)) throw new HttpError(409, 'A dispatched shipment cannot be edited. Use an administrator correction with a reason.');
  const f = outwardFields({ ...row, ...(req.body ?? {}) }, true);
  tx(() => {
    setOut(row.id, u, f, pushHistory(row, u, 'Dispatch details updated'));
    audit(u, 'FD_COURIER_OUT_UPDATED', 'fd_couriers_out', row.id, { dispatch_no: row.dispatch_no }, { branch: row.branch_id, ip: req.ip });
  });
  res.json(getOut(u, row.id, s));
}));

// ───────── expenses ─────────
function expenseRows(s: FdScope, from: string, to: string, branch: unknown): Row[] {
  const b = fdBranchSql(s, 'c.branch_id', branch);
  return all(`SELECT c.*, b.name AS branch_name FROM fd_couriers_out c JOIN branches b ON b.id = c.branch_id WHERE ${b.sql} AND c.dispatched_at IS NOT NULL AND c.dispatched_at >= ? AND c.dispatched_at < ? AND c.status != 'cancelled'`,
    ...b.params, istToIso(from, '00:00'), istToIso(addDays(to, 1), '00:00'));
}
fdCouriersRouter.get('/front-desk/couriers/expenses', h((req, res) => {
  const s = needView(req.user);
  if (s.mode === 'security') forbid('Courier expenses are not available to security staff.');
  const today = ist().date;
  const from = isDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`, to = isDate(req.query.to) ? req.query.to : today;
  const rows = expenseRows(s, from, to, req.query.branch);
  const group = (key: (r: Row) => string) => {
    const m = new Map<string, { key: string; shipments: number; amount: number }>();
    for (const r of rows) { const k = key(r); const g = m.get(k) ?? { key: k, shipments: 0, amount: 0 }; g.shipments++; g.amount = Math.round((g.amount + (Number(r.charges) || 0)) * 100) / 100; m.set(k, g); }
    return [...m.values()].sort((a, z) => z.amount - a.amount);
  };
  res.json({ from, to, total: Math.round(rows.reduce((a, r) => a + (Number(r.charges) || 0), 0) * 100) / 100, shipments: rows.length,
    by_department: group((r) => r.department || 'Not specified'), by_month: group((r) => istDate(r.dispatched_at)!.slice(0, 7)).sort((a, z) => a.key.localeCompare(z.key)),
    by_provider: group((r) => r.courier_company || 'Not specified') });
}));

// ═════════ EMPLOYEE SELF-SERVICE ═════════
function needSelf(u: SessionUser): string {
  requireSub('couriers');
  if (!u.employee_id) forbid('Your login is not linked to an employee record.');
  return u.employee_id!;
}
fdCouriersRouter.get('/front-desk/my/couriers', h((req, res) => {
  const u = req.user;
  const me = needSelf(u);
  const inward = all(`${CIN_SELECT} WHERE c.recipient_employee_id = ? OR c.collected_by_employee_id = ? OR c.history LIKE ? ORDER BY c.received_at DESC LIMIT 200`, me, me, `%"authorised_employee_id":"${me}"%`)
    .filter((r) => r.recipient_employee_id === me || r.collected_by_employee_id === me || authorisedOf(parseRow(r)!) === me);
  // opening "My couriers" confirms the employee has seen the notification: notified → awaiting collection
  const seen = inward.filter((r) => r.status === 'notified' && r.recipient_employee_id === me);
  if (seen.length) tx(() => { for (const r of seen) setIn(r.id, null, { status: 'awaiting_collection' }, pushHistory(parseRow(r)!, u, 'Seen by the recipient in HRMS', { from: 'notified', to: 'awaiting_collection' })); });
  const inward2 = seen.length ? inward.map((r) => (seen.some((x) => x.id === r.id) ? get(`${CIN_SELECT} WHERE c.id = ?`, r.id)! : r)) : inward;
  const outward = all(`${COUT_SELECT} WHERE c.requested_by_employee_id = ? ORDER BY c.created_at DESC LIMIT 200`, me);
  res.json({ me, inward: inward2.map((r) => viewIn(u, r, null)), outward: outward.map((r) => viewOut(u, r, null)), ack_method: fdSettings().couriers.ack_method,
    companies: fdSettings().couriers.companies.map((c) => c.name), package_types: fdSettings().couriers.package_types });
}));
fdCouriersRouter.post('/front-desk/my/couriers/in/:id/acknowledge', h((req, res) => {
  const u = req.user;
  const me = needSelf(u);
  const r = get(`${CIN_SELECT} WHERE c.id = ?`, String(req.params.id));
  if (!r) notFound('Courier not found.');
  const row = parseRow(r)!;
  const authorised = authorisedOf(row);
  if (row.recipient_employee_id !== me && authorised !== me) {
    if (canSeeEmployee(u, row.recipient_employee_id) && fdScope(u).mode === 'none') forbid('Only the recipient, or a colleague the recipient authorised, can acknowledge this courier.');
    forbid('Only the recipient, or a colleague the recipient authorised, can acknowledge this courier.');
  }
  if (!ackAllowed('self')) forbid('Collection is verified at the front desk (OTP or signature) under the current settings.');
  if (!CIN_OPEN.includes(row.status)) throw new HttpError(409, `This courier is “${CIN_STATUS[row.status]}” and cannot be acknowledged.`);
  const onBehalf = me !== row.recipient_employee_id;
  const at = now();
  tx(() => {
    setIn(row.id, u, { status: 'collected', collected_at: at, collected_by_employee_id: me, collected_by_name: u.name, on_behalf_of: onBehalf ? 1 : 0, ack_method: 'self', ack_at: at, otp_hash: null, otp_expires_at: null },
      pushHistory(row, u, onBehalf ? `Collection acknowledged in HRMS by ${u.name} on behalf of ${row.recipient_name}` : 'Collection acknowledged in HRMS by the recipient', { kind: 'collected', from: row.status, to: 'collected' }));
    audit(u, 'FD_COURIER_IN_ACKNOWLEDGED', 'fd_couriers_in', row.id, { receipt_no: row.receipt_no, on_behalf: onBehalf }, { branch: row.branch_id, ip: req.ip });
    if (onBehalf) fdNotifyEmployee(row.recipient_employee_id, 'Courier collected on your behalf', `${row.receipt_no} was collected by ${u.name}.`, MY_LINK);
  });
  res.json(viewIn(u, get(`${CIN_SELECT} WHERE c.id = ?`, row.id)!, null));
}));
/** the recipient names (or clears) a colleague who may collect the parcel for them */
fdCouriersRouter.post('/front-desk/my/couriers/in/:id/authorise', h((req, res) => {
  const u = req.user;
  const me = needSelf(u);
  const r = get(`${CIN_SELECT} WHERE c.id = ?`, String(req.params.id));
  if (!r || r.recipient_employee_id !== me) notFound('Courier not found.');
  const row = parseRow(r)!;
  if (!CIN_OPEN.includes(row.status)) throw new HttpError(409, 'This courier is no longer awaiting collection.');
  const target = req.body?.employee_id ? String(req.body.employee_id) : null;
  let who: Row | undefined;
  if (target) {
    who = get("SELECT id, name, code, status FROM employees WHERE id = ?", target);
    if (!who || who.status === 'exited' || !canSeeEmployee(u, who.id) || who.id === me) bad('Choose an active colleague.');
  }
  tx(() => {
    setIn(row.id, u, {}, pushHistory(row, u, who ? `Recipient authorised ${who.name} (${who.code}) to collect` : 'Recipient withdrew the collection authorisation', { kind: 'authorise', authorised_employee_id: who?.id ?? null }));
    audit(u, 'FD_COURIER_COLLECTOR_AUTHORISED', 'fd_couriers_in', row.id, { receipt_no: row.receipt_no, authorised: who?.code ?? null }, { branch: row.branch_id, ip: req.ip });
    if (who) fdNotifyEmployee(who.id, 'You may collect a courier', `${u.name} authorised you to collect ${row.receipt_no} (${row.package_type}) from the front desk.`, MY_LINK);
  });
  res.json(viewIn(u, get(`${CIN_SELECT} WHERE c.id = ?`, row.id)!, null));
}));
fdCouriersRouter.post('/front-desk/my/couriers/out', h((req, res) => {
  const u = req.user;
  const me = needSelf(u);
  const emp = get('SELECT id, branch_id, department, status FROM employees WHERE id = ?', me);
  if (!emp || emp.status === 'exited') forbid('Your employee record is not active.');
  const f = outwardFields(req.body ?? {}, true);
  const id = idempotent(u, idemKey(req), () => createOutward(u, emp!.branch_id, { id: me, department: emp!.department }, f, 'requested', {}, req.ip ?? ''));
  res.status(201).json(viewOut(u, get(`${COUT_SELECT} WHERE c.id = ?`, id)!, null));
}));
fdCouriersRouter.post('/front-desk/my/couriers/out/:id/cancel', h((req, res) => {
  const u = req.user;
  const me = needSelf(u);
  const r = get(`${COUT_SELECT} WHERE c.id = ?`, String(req.params.id));
  if (!r || r.requested_by_employee_id !== me) notFound('Dispatch not found.');
  const row = parseRow(r)!;
  if (!['requested', 'ready'].includes(row.status)) throw new HttpError(409, 'Only a request that has not been dispatched can be cancelled.');
  tx(() => {
    setOut(row.id, u, { status: 'cancelled' }, pushHistory(row, u, 'Cancelled by the requester', { from: row.status, to: 'cancelled', note: str(req.body?.reason, 300) || null }));
    audit(u, 'FD_COURIER_OUT_CANCELLED', 'fd_couriers_out', row.id, { dispatch_no: row.dispatch_no, by: 'requester' }, { branch: row.branch_id, ip: req.ip });
  });
  res.json(viewOut(u, get(`${COUT_SELECT} WHERE c.id = ?`, row.id)!, null));
}));

// ═════════ files, verify, sweeps, dashboard, reports ═════════
registerFiles('cin', ['photo_key', 'signature_key'], (u, id) => { try { const { row } = loadIn(u, id); return row; } catch { return null; } });
registerFiles('cout', ['receipt_key', 'pod_key'], (u, id) => { try { const { row, s, own } = loadOut(u, id); return s || own ? row : null; } catch { return null; } });

numberLookups.push((u, s, text) => {
  if (!fdSettings().modules.couriers) return null;
  const t = text.trim().toUpperCase();
  const b = fdBranchSql(s, 'c.branch_id');
  const cin = get(`${CIN_SELECT} WHERE ${b.sql} AND (upper(c.receipt_no) = ? OR c.awb = ?)`, ...b.params, t, normAwb(t));
  if (cin) return { kind: 'courier_in', id: cin.id, number: cin.receipt_no, status: cin.status, status_label: CIN_STATUS[cin.status], title: `Courier for ${cin.recipient_name}`, detail: `${cin.package_type} from ${cin.sender_name}`, link: `${DESK_LINK}?tab=inward&q=${encodeURIComponent(cin.receipt_no)}` };
  const co = get(`${COUT_SELECT} WHERE ${b.sql} AND (upper(c.dispatch_no) = ? OR c.awb = ?)`, ...b.params, t, normAwb(t));
  if (co) return { kind: 'courier_out', id: co.id, number: co.dispatch_no, status: co.status, status_label: COUT_STATUS[co.status], title: `Dispatch to ${co.recipient_name}`, detail: `${co.city} · ${co.courier_company ?? 'not dispatched yet'}`, link: `${DESK_LINK}?tab=outward&q=${encodeURIComponent(co.dispatch_no)}` };
  return null;
});

/** pending-collection reminders (each level once) with escalation at the last level; delayed-delivery alerts (once) */
registerSweep('couriers', () => {
  const st = fdSettings();
  if (!st.modules.couriers) return 0;
  let n = 0;
  const levels = [...st.couriers.reminder_hours].sort((a, z) => a - z);
  const top = levels[levels.length - 1];
  for (const r of all(`${CIN_SELECT} WHERE c.status IN (${CIN_OPEN.map(() => '?').join(',')})`, ...CIN_OPEN)) {
    const age = (clockNow().getTime() - Date.parse(r.received_at)) / 36e5;
    const reached = levels.filter((hrs) => age >= hrs);
    if (!reached.length) continue;
    const hrs = reached[reached.length - 1];
    // a parcel first seen late (e.g. after a weekend) gets only its highest level, never a burst of lower-level reminders
    for (const lower of reached.slice(0, -1)) firstTime(`cin:remind:${r.id}:${lower}`);
    {
      if (!firstTime(`cin:remind:${r.id}:${hrs}`)) continue;
      n++;
      const row = parseRow(r)!;
      fdNotifyEmployee(r.recipient_employee_id, 'Courier awaiting collection', `${r.receipt_no} (${r.package_type} from ${r.sender_name}) has been at the front desk for over ${hrs} hours. Please collect it.`, MY_LINK);
      const auth = authorisedOf(row); if (auth) fdNotifyEmployee(auth, 'Courier awaiting collection', `${r.receipt_no} for ${r.recipient_name} is still at the front desk.`, MY_LINK);
      const hist = pushHistory(row, null, hrs === top ? `Escalated after ${hrs} hours uncollected` : `Reminder sent after ${hrs} hours`, { kind: 'reminder', hours: hrs });
      if (hrs === top) {
        const mgr = get('SELECT manager_id FROM employees WHERE id = ?', r.recipient_employee_id)?.manager_id;
        if (mgr) fdNotifyEmployee(mgr, 'Uncollected courier in your team', `${r.receipt_no} for ${r.recipient_name} has been waiting at the front desk for over ${hrs} hours.`, '/front-desk/couriers?tab=pending');
        fdNotifyDesk(r.branch_id, 'Courier uncollected', `${r.receipt_no} for ${r.recipient_name}: over ${hrs} hours at the desk.`, `${DESK_LINK}?tab=pending`);
      }
      setIn(r.id, null, r.status === 'notified' ? { status: 'awaiting_collection' } : {}, hist);
    }
  }
  const today = ist().date;
  for (const r of all(`${COUT_SELECT} WHERE c.status IN ('dispatched','in_transit') AND c.expected_delivery IS NOT NULL`)) {
    if (addDays(r.expected_delivery, st.couriers.delay_alert_days) >= today) continue;
    if (!firstTime(`cout:delay:${r.id}`)) continue;
    n++;
    fdNotifyEmployee(r.requested_by_employee_id, 'Courier delivery is late', `${r.dispatch_no} to ${r.recipient_name} was expected by ${r.expected_delivery} and is not marked delivered. The front desk will follow up with ${r.courier_company ?? 'the courier'}.`, MY_LINK);
    fdNotifyDesk(r.branch_id, 'Courier delivery overdue', `${r.dispatch_no} to ${r.recipient_name} (${r.city}) was expected by ${r.expected_delivery}. Check with ${r.courier_company ?? 'the courier'} and update the status.`, `${DESK_LINK}?tab=outward&status=open`);
    setOut(r.id, null, {}, pushHistory(parseRow(r)!, null, `Delivery overdue alert (expected ${r.expected_delivery})`, { kind: 'delay_alert' }));
  }
  return n;
});

registerSummary('couriers', ({ s, branch, date, settings }) => {
  const b = fdBranchSql(s, 'c.branch_id', branch);
  const [d0, d1] = dayRange(date);
  const inToday = get(`SELECT count(*) n FROM fd_couriers_in c WHERE ${b.sql} AND c.received_at >= ? AND c.received_at < ?`, ...b.params, d0, d1)!.n;
  const outToday = get(`SELECT count(*) n FROM fd_couriers_out c WHERE ${b.sql} AND c.dispatched_at >= ? AND c.dispatched_at < ?`, ...b.params, d0, d1)!.n;
  const waiting = all(`${CIN_SELECT} WHERE ${b.sql} AND c.status IN (${CIN_OPEN.map(() => '?').join(',')}) ORDER BY c.received_at`, ...b.params, ...CIN_OPEN);
  const pend = all(`${COUT_SELECT} WHERE ${b.sql} AND c.status IN ('requested','ready') ORDER BY c.created_at`, ...b.params);
  const today = ist().date;
  const delayed = all(`${COUT_SELECT} WHERE ${b.sql} AND (c.status = 'delayed' OR (c.status IN ('dispatched','in_transit') AND c.expected_delivery IS NOT NULL AND c.expected_delivery < ?))`, ...b.params, today);
  const first = Math.min(...settings.couriers.reminder_hours);
  const pending: Row[] = [
    ...pend.map((r) => ({ at: r.created_at, type: 'courier', text: `${r.status === 'requested' ? 'Dispatch requested' : 'Ready to dispatch'}: ${r.dispatch_no} → ${r.recipient_name}, ${r.city}`, link: `/front-desk/couriers?tab=outward&status=${r.status}` })),
    ...waiting.slice(0, 15).map((r) => ({ at: r.received_at, type: 'courier', text: `Awaiting collection: ${r.receipt_no} for ${r.recipient_name}`, link: '/front-desk/couriers?tab=pending' })),
  ];
  const alerts: Row[] = [
    ...waiting.filter((r) => (clockNow().getTime() - Date.parse(r.received_at)) / 36e5 >= first).map((r) => ({ at: r.received_at, type: 'courier', text: `Uncollected for over ${Math.floor((clockNow().getTime() - Date.parse(r.received_at)) / 36e5)} h: ${r.receipt_no} for ${r.recipient_name}`, link: '/front-desk/couriers?tab=pending' })),
    ...delayed.map((r) => ({ at: r.updated_at, type: 'courier', text: `Delivery ${r.status === 'delayed' ? 'delayed' : 'overdue'}: ${r.dispatch_no} to ${r.recipient_name} (expected ${r.expected_delivery ?? '—'})`, link: '/front-desk/couriers?tab=outward&status=open' })),
  ];
  const activity: Row[] = [
    ...all(`${CIN_SELECT} WHERE ${b.sql} AND c.updated_at >= ? ORDER BY c.updated_at DESC LIMIT 10`, ...b.params, d0).map((r) => ({ at: r.updated_at, type: 'courier', text: `Inward ${r.receipt_no} for ${r.recipient_name}: ${CIN_STATUS[r.status]}`, link: `/front-desk/couriers?tab=register&q=${encodeURIComponent(r.receipt_no)}` })),
    ...all(`${COUT_SELECT} WHERE ${b.sql} AND c.updated_at >= ? ORDER BY c.updated_at DESC LIMIT 10`, ...b.params, d0).map((r) => ({ at: r.updated_at, type: 'courier', text: `Outward ${r.dispatch_no} to ${r.recipient_name}: ${COUT_STATUS[r.status]}`, link: `/front-desk/couriers?tab=outward&q=${encodeURIComponent(r.dispatch_no)}` })),
  ];
  return { cards: { inward_today: inToday, outward_today: outToday, awaiting_collection: waiting.length, outward_pending_dispatch: pend.length, couriers_delayed: delayed.length }, pending, alerts, activity };
});

// ───────── reports ─────────
const fmt = (iso: string | null | undefined) => (iso ? `${ist(new Date(iso)).date} ${ist(new Date(iso)).time}` : '');
function inRows(u: SessionUser, s: FdScope, q: ReportQuery, extra = '', extraP: (string | number)[] = []): Row[] {
  const b = fdBranchSql(s, 'c.branch_id', q.branch);
  const w = [b.sql, 'c.received_at >= ?', 'c.received_at < ?'];
  const p: (string | number)[] = [...b.params, istToIso(q.from, '00:00'), istToIso(addDays(q.to, 1), '00:00')];
  if (q.status) { w.push('c.status = ?'); p.push(q.status); }
  if (q.department) { w.push('c.department = ?'); p.push(q.department); }
  if (q.employee) { w.push('c.recipient_employee_id = ?'); p.push(q.employee); }
  return all(`${CIN_SELECT} WHERE ${w.join(' AND ')} ${extra} ORDER BY c.received_at`, ...p, ...extraP).filter((r) => canSeeEmployee(u, r.recipient_employee_id));
}
function outRows(u: SessionUser, s: FdScope, q: ReportQuery, dateCol = 'c.created_at'): Row[] {
  const b = fdBranchSql(s, 'c.branch_id', q.branch);
  const w = [b.sql, `${dateCol} >= ?`, `${dateCol} < ?`];
  const p: (string | number)[] = [...b.params, istToIso(q.from, '00:00'), istToIso(addDays(q.to, 1), '00:00')];
  if (q.status) { w.push('c.status = ?'); p.push(q.status); }
  if (q.department) { w.push('c.department = ?'); p.push(q.department); }
  if (q.employee) { w.push('c.requested_by_employee_id = ?'); p.push(q.employee); }
  return all(`${COUT_SELECT} WHERE ${w.join(' AND ')} ORDER BY ${dateCol}`, ...p).filter((r) => !r.requested_by_employee_id || canSeeEmployee(u, r.requested_by_employee_id));
}
const noSecurity = (s: FdScope) => { if (s.mode === 'security') forbid('This report is not available to security staff.'); };
const r2 = (n: number) => Math.round(n * 100) / 100;

registerReport({ key: 'courier-inward-register', title: 'Inward Courier Register', group: 'Couriers', sub: 'couriers', build: (u, s, q) => ({
  title: 'Inward Courier Register',
  columns: ['Receipt No', 'Received', 'Branch', 'Courier', 'AWB', 'Sender', 'Sender company', 'Recipient', 'Emp ID', 'Department', 'Package', 'Qty', 'Condition', 'Storage', 'Status', 'Collected', 'Collected by', 'On behalf', 'Verified by', 'Received by'],
  rows: inRows(u, s, q).map((r) => [r.receipt_no, fmt(r.received_at), r.branch_name, r.courier_company, r.awb, r.sender_name, r.sender_company, r.recipient_name, r.recipient_code, r.department, r.package_type, r.packages,
    r.package_condition, r.storage_location, CIN_STATUS[r.status], fmt(r.collected_at), r.collected_by_name, r.on_behalf_of ? 'Yes' : '', r.ack_method === 'self' ? 'HRMS acknowledgement' : r.ack_method === 'otp' ? 'OTP' : r.ack_method === 'signature' ? 'Signature' : '', r.received_by_name]),
}) });
registerReport({ key: 'courier-outward-register', title: 'Outward Courier Register', group: 'Couriers', sub: 'couriers', build: (u, s, q) => {
  noSecurity(s);
  return { title: 'Outward Courier Register',
    columns: ['Dispatch No', 'Created', 'Branch', 'Requested by', 'Department', 'Recipient', 'Company', 'City', 'State', 'PIN', 'Courier', 'AWB', 'Package', 'Qty', 'Weight (kg)', 'Charges (INR)', 'Payment', 'Dispatched', 'Expected', 'Delivered', 'Status'],
    rows: outRows(u, s, q).map((r) => [r.dispatch_no, fmt(r.created_at), r.branch_name, r.requester_name, r.department, r.recipient_name, r.recipient_company, r.city, r.state, r.pincode, r.courier_company, r.awb,
      r.package_type, r.quantity, r.weight_kg, r.charges, r.payment_mode, fmt(r.dispatched_at), r.expected_delivery, istDate(r.delivered_at), COUT_STATUS[r.status]]) };
} });
registerReport({ key: 'courier-uncollected', title: 'Uncollected Courier Report', group: 'Couriers', sub: 'couriers', build: (u, s, q) => {
  const rows = inRows(u, s, { ...q, status: null }, `AND c.status IN (${CIN_OPEN.map(() => '?').join(',')})`, CIN_OPEN);
  return { title: 'Uncollected Courier Report', note: 'Parcels still at the front desk (received in the period and not yet collected, refused or returned).',
    columns: ['Receipt No', 'Received', 'Hours waiting', 'Branch', 'Recipient', 'Emp ID', 'Department', 'Package', 'Sender', 'Storage', 'Status', 'Reminders sent'],
    rows: rows.map((r) => [r.receipt_no, fmt(r.received_at), Math.floor((clockNow().getTime() - Date.parse(r.received_at)) / 36e5), r.branch_name, r.recipient_name, r.recipient_code, r.department, r.package_type, r.sender_name, r.storage_location, CIN_STATUS[r.status],
      (JSON.parse(r.history || '[]') as Row[]).filter((x) => x.kind === 'reminder').length]) };
} });
registerReport({ key: 'courier-expense', title: 'Courier Expense Report', group: 'Couriers', sub: 'couriers', build: (u, s, q) => {
  noSecurity(s);
  const rows = outRows(u, s, q, 'c.dispatched_at').filter((r) => r.status !== 'cancelled');
  const total = r2(rows.reduce((a, r) => a + (Number(r.charges) || 0), 0));
  return { title: 'Courier Expense Report', note: `Total ${rows.length} shipment(s), INR ${total.toLocaleString('en-IN')}. Only charges recorded at dispatch are included.`,
    columns: ['Dispatched', 'Dispatch No', 'Branch', 'Department', 'Requested by', 'Courier', 'AWB', 'Recipient', 'City', 'Payment', 'Charges (INR)'],
    rows: [...rows.map((r) => [istDate(r.dispatched_at), r.dispatch_no, r.branch_name, r.department, r.requester_name, r.courier_company, r.awb, r.recipient_name, r.city, r.payment_mode, r.charges ?? 0]),
      ['', '', '', '', '', '', '', '', '', 'TOTAL', total]] };
} });
registerReport({ key: 'courier-provider-performance', title: 'Courier Provider Performance', group: 'Couriers', sub: 'couriers', build: (u, s, q) => {
  noSecurity(s);
  const rows = outRows(u, s, q, 'c.dispatched_at').filter((r) => r.status !== 'cancelled');
  const m = new Map<string, Row[]>();
  for (const r of rows) { const k = r.courier_company || 'Not specified'; m.set(k, [...(m.get(k) ?? []), r]); }
  return { title: 'Courier Provider Performance', note: 'On-time = delivered on or before the expected delivery date recorded at dispatch. Days = dispatch date to recorded delivery date. Only recorded dates are used.',
    columns: ['Courier company', 'Shipments', 'Delivered', 'With expected date', 'On time', 'On-time %', 'Avg days to deliver', 'Delayed', 'Undelivered', 'Lost', 'Returned', 'Charges (INR)'],
    rows: [...m.entries()].map(([k, list]) => {
      const del = list.filter((r) => r.delivered_at);
      const withExp = del.filter((r) => r.expected_delivery);
      const onTime = withExp.filter((r) => istDate(r.delivered_at)! <= r.expected_delivery).length;
      const days = del.map((r) => (Date.parse(istDate(r.delivered_at)!) - Date.parse(istDate(r.dispatched_at)!)) / 864e5);
      const hist = (st: string) => list.filter((r) => r.status === st || (JSON.parse(r.history || '[]') as Row[]).some((x) => x.to === st)).length;
      return [k, list.length, del.length, withExp.length, onTime, withExp.length ? r2((onTime / withExp.length) * 100) : null, days.length ? r2(days.reduce((a, z) => a + z, 0) / days.length) : null,
        hist('delayed'), hist('undelivered'), hist('lost'), hist('returned'), r2(list.reduce((a, r) => a + (Number(r.charges) || 0), 0))];
    }).sort((a, z) => Number(z[1]) - Number(a[1])) };
} });
registerReport({ key: 'courier-department-expense', title: 'Department-wise Courier Expenses', group: 'Couriers', sub: 'couriers', build: (u, s, q) => {
  noSecurity(s);
  const rows = outRows(u, s, q, 'c.dispatched_at').filter((r) => r.status !== 'cancelled');
  const m = new Map<string, { n: number; amt: number }>();
  for (const r of rows) { const k = r.department || 'Not specified'; const g = m.get(k) ?? { n: 0, amt: 0 }; g.n++; g.amt = r2(g.amt + (Number(r.charges) || 0)); m.set(k, g); }
  const total = r2([...m.values()].reduce((a, g) => a + g.amt, 0));
  return { title: 'Department-wise Courier Expenses', columns: ['Department', 'Shipments', 'Charges (INR)', 'Share %'],
    rows: [...[...m.entries()].sort((a, z) => z[1].amt - a[1].amt).map(([k, g]) => [k, g.n, g.amt, total ? r2((g.amt / total) * 100) : 0]), ['TOTAL', rows.length, total, total ? 100 : 0]] };
} });
registerReport({ key: 'courier-monthly-cost', title: 'Monthly Courier Cost Summary', group: 'Couriers', sub: 'couriers', build: (u, s, q) => {
  noSecurity(s);
  const rows = outRows(u, s, q, 'c.dispatched_at').filter((r) => r.status !== 'cancelled');
  const m = new Map<string, { n: number; amt: number; inward: number }>();
  for (const r of rows) { const k = istDate(r.dispatched_at)!.slice(0, 7); const g = m.get(k) ?? { n: 0, amt: 0, inward: 0 }; g.n++; g.amt = r2(g.amt + (Number(r.charges) || 0)); m.set(k, g); }
  for (const r of inRows(u, s, { ...q, status: null, department: null, employee: null })) { const k = istDate(r.received_at)!.slice(0, 7); const g = m.get(k) ?? { n: 0, amt: 0, inward: 0 }; g.inward++; m.set(k, g); }
  return { title: 'Monthly Courier Cost Summary', columns: ['Month', 'Inward received', 'Outward dispatched', 'Outward charges (INR)', 'Average per shipment (INR)'],
    rows: [...m.entries()].sort((a, z) => a[0].localeCompare(z[0])).map(([k, g]) => [k, g.inward, g.n, g.amt, g.n ? r2(g.amt / g.n) : 0]) };
} });
