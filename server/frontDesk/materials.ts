// Front Desk — Material Inward / Outward Register with returnable tracking, outward approval, partial returns,
// printable material gate passes (QR FD:M:<token>), reminders and reports. Records are never deleted; a cancelled or
// rejected pass stays in the register with its history.
import express from 'express';
import { all, get, run, now, uid, tx } from '../db.ts';
import type { Row } from '../db.ts';
import { HttpError, bad, forbid, notFound, audit, str, ist, isDate, addDays } from '../util.ts';
import type { SessionUser } from '../util.ts';
import { canSeeEmployee } from '../privacy.ts';
import {
  h, needFd, requireSub, fdBranchSql, fdBranchAllowed, fdSettings, pickBranch, nextNumber, qrToken, fdEmployee, pushHistory, parseRow, phoneAny, vehicle,
  storeDataUrl, registerFiles, fdNotifyEmployee, fdNotifyDesk, idempotent, idemKey, registerSummary, registerReport, registerVerifier, numberLookups, registerSweep,
} from './core.ts';
import type { FdScope, ReportQuery } from './core.ts';
import { MATERIAL_UNITS, MAT_STATUS, fdQr } from '../../shared/frontDesk.ts';

export const fdMaterialsRouter = express.Router();

const SELECT = `SELECT m.*, b.name AS branch_name, b.code AS branch_code, e.code AS emp_code, e.name AS emp_name, e.designation AS emp_designation
  FROM fd_materials m JOIN branches b ON b.id = m.branch_id LEFT JOIN employees e ON e.id = m.responsible_employee_id`;
const RETURN_OPEN = ['out', 'partially_returned', 'open'];
const outstanding = (m: Row) => Math.round((Number(m.quantity) - Number(m.returned_qty)) * 1000) / 1000;
const trackable = (m: Row) => !!m.returnable && RETURN_OPEN.includes(m.status) && outstanding(m) > 0;
const isOverdue = (m: Row, today = ist().date) => trackable(m) && !!m.expected_return && m.expected_return < today;

function assetOf(id: string | null): Row | null {
  if (!id) return null;
  const r = get("SELECT id, collection, data FROM records WHERE id = ? AND collection IN ('assets','lab-tools')", id);
  if (!r) return null;
  const d = JSON.parse(r.data);
  return r.collection === 'assets'
    ? { id: r.id, collection: 'assets', label: `${d.tag ?? ''}${d.asset_type ? ' · ' + d.asset_type : ''}${d.model ? ' · ' + d.model : ''}`, tag: d.tag ?? null }
    : { id: r.id, collection: 'lab-tools', label: `${d.tool_id ?? ''} · ${d.name ?? ''}`, tag: d.tool_id ?? null };
}

function view(u: SessionUser, m: Row, full = false): Row {
  const p = parseRow(m)!;
  const out: Row = {
    id: m.id, kind: 'material', pass_no: m.pass_no, qr: fdQr('M', m.qr_token), branch_id: m.branch_id, branch_name: m.branch_name, direction: m.direction, txn_at: m.txn_at,
    description: m.description, category: m.category, quantity: m.quantity, unit: m.unit, serial_no: m.serial_no, asset: assetOf(m.asset_id), item_condition: m.item_condition,
    vendor: m.vendor, carrier_name: m.carrier_name, carrier_phone: m.carrier_phone, vehicle_no: m.vehicle_no,
    responsible: m.responsible_employee_id ? { id: m.responsible_employee_id, code: m.emp_code, name: m.emp_name, designation: m.emp_designation } : null,
    department: m.department, purpose: m.purpose, returnable: !!m.returnable, expected_return: m.expected_return, returned_qty: m.returned_qty, outstanding: m.returnable ? outstanding(m) : 0,
    actual_return_at: m.actual_return_at, status: m.status, status_label: MAT_STATUS[m.status] ?? m.status, approval_status: m.approval_status, approved_by: m.approved_by,
    approved_at: m.approved_at, approval_note: m.approval_note, has_photo: !!m.photo_key, has_challan: !!m.challan_key, receptionist_name: m.receptionist_name, remarks: m.remarks,
    overdue: isOverdue(m), exit_verified: (p.history as Row[]).some((x) => x.action === 'Exit verified at gate'), created_at: m.created_at,
    can_approve: m.status === 'pending_approval' && m.created_by !== u.id,
  };
  if (full) {
    out.history = p.history;
    out.returns = all('SELECT id, quantity, returned_at, item_condition, received_by_name, remarks FROM fd_material_returns WHERE material_id = ? ORDER BY returned_at', m.id);
  }
  return out;
}
const visible = (s: FdScope, m: Row | undefined): boolean => !!m && fdBranchAllowed(s, m.branch_id);
function load(s: FdScope, id: string): Row {
  const m = get(`${SELECT} WHERE m.id = ?`, id);
  if (!visible(s, m)) notFound('Material pass not found in your branches.');
  return m!;
}

// ───────── list / detail ─────────
fdMaterialsRouter.get('/front-desk/materials', h((req, res) => {
  const u = req.user; const s = needFd(u); requireSub('materials');
  const b = fdBranchSql(s, 'm.branch_id', req.query.branch);
  const tab = String(req.query.tab ?? 'all');
  const where: string[] = [b.sql]; const p: (string | number)[] = [...b.params];
  if (tab === 'inward') where.push("m.direction = 'in'");
  else if (tab === 'outward') where.push("m.direction = 'out'");
  else if (tab === 'pending') where.push("m.returnable = 1 AND m.status IN ('out','partially_returned','open') AND m.returned_qty < m.quantity");
  else if (tab === 'approvals') where.push("m.status = 'pending_approval'");
  const st = str(req.query.status, 30);
  if (st === 'overdue') { where.push("m.returnable = 1 AND m.status IN ('out','partially_returned','open') AND m.returned_qty < m.quantity AND m.expected_return < ?"); p.push(ist().date); }
  else if (st && MAT_STATUS[st]) { where.push('m.status = ?'); p.push(st); }
  if (tab !== 'pending' && isDate(req.query.from)) { where.push('m.txn_at >= ?'); p.push(new Date(Date.parse(req.query.from + 'T00:00:00+05:30')).toISOString()); }
  if (tab !== 'pending' && isDate(req.query.to)) { where.push('m.txn_at < ?'); p.push(new Date(Date.parse(addDays(req.query.to as string, 1) + 'T00:00:00+05:30')).toISOString()); }
  const q = str(req.query.q, 60).toLowerCase();
  if (q) { where.push("(lower(m.pass_no) LIKE ? OR lower(m.description) LIKE ? OR lower(coalesce(m.serial_no,'')) LIKE ? OR lower(coalesce(m.vendor,'')) LIKE ? OR lower(coalesce(e.name,'')) LIKE ? OR lower(coalesce(e.code,'')) LIKE ?)"); p.push(...Array(6).fill(`%${q}%`)); }
  const rows = all(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY ${tab === 'pending' ? 'm.expected_return' : 'm.txn_at DESC'} LIMIT 1000`, ...p);
  res.json(rows.map((m) => view(u, m)));
}));

/** assets / lab tools that can be linked to a material pass (tag and name only; custody is not changed here) */
fdMaterialsRouter.get('/front-desk/materials/assets', h((req, res) => {
  const s = needFd(req.user); requireSub('materials');
  const q = str(req.query.q, 60).toLowerCase();
  const b = fdBranchSql(s, 'branch_id', req.query.branch);
  const rows = all(`SELECT id FROM records WHERE collection IN ('assets','lab-tools') AND (branch_id IS NULL OR ${b.sql}) AND lower(data) LIKE ? ORDER BY collection, created_at LIMIT 30`, ...b.params, `%${q}%`);
  res.json(rows.map((r) => assetOf(r.id)).filter(Boolean));
}));

fdMaterialsRouter.get('/front-desk/materials/:id', h((req, res) => {
  const s = needFd(req.user); requireSub('materials');
  res.json(view(req.user, load(s, String(req.params.id)), true));
}));

// ───────── create ─────────
function needsApproval(direction: string, returnable: boolean): boolean {
  if (direction !== 'out') return false;
  const rule = fdSettings().materials.outward_approval;
  return rule === 'always' || (rule === 'returnable' && returnable);
}
fdMaterialsRouter.post('/front-desk/materials', h(async (req, res) => {
  const u = req.user; const s = needFd(u, 'create'); requireSub('materials');
  if (s.mode === 'security') forbid('Security can verify material passes and record returns, but cannot create them.');
  const b = req.body ?? {};
  const st = fdSettings().materials;
  const branch = pickBranch(u, s, b.branch_id);
  const direction = b.direction === 'in' || b.direction === 'out' ? b.direction : bad('Choose inward or outward.');
  const description = str(b.description, 300) || bad('Describe the material.');
  const category = str(b.category, 60) || bad('Choose the material category.');
  if (!st.categories.includes(category)) bad('Choose a category from the list.');
  const quantity = Number(b.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e7) bad('Quantity must be greater than zero.');
  const unit = MATERIAL_UNITS.includes(b.unit) ? b.unit : bad('Choose the unit.');
  const returnable = !!b.returnable;
  const expected = returnable ? (isDate(b.expected_return) ? b.expected_return : bad('Enter the expected return date for returnable material.')) : null;
  if (expected && expected < ist().date) bad('The expected return date cannot be in the past.');
  let resp = null;
  if (b.responsible_employee_id) resp = fdEmployee(u, s, b.responsible_employee_id, 'Responsible employee');
  else if (direction === 'out') bad('Select the employee responsible for the outgoing material.');
  let assetId: string | null = null;
  if (b.asset_id) { if (!assetOf(String(b.asset_id))) bad('The selected asset or tool no longer exists.'); assetId = String(b.asset_id); }
  if (st.photo === 'mandatory' && !b.photo) bad('A photo of the material is required.');
  const photo = st.photo === 'disabled' ? null : await storeDataUrl('mat', b.photo, 2_500_000, false);
  const challan = await storeDataUrl('mat', b.challan, 4_000_000, true);
  const approval = needsApproval(direction, returnable);
  const status = approval ? 'pending_approval' : direction === 'in' ? 'open' : returnable ? 'out' : 'closed';
  const out = idempotent(u, idemKey(req), () => tx(() => {
    const id = uid('fdmat'); const t = now();
    const pass = nextNumber(direction === 'in' ? 'material_in' : 'material_out', branch);
    run(`INSERT INTO fd_materials (id, pass_no, qr_token, branch_id, direction, txn_at, description, category, quantity, unit, serial_no, asset_id, item_condition, vendor, carrier_name,
        carrier_phone, vehicle_no, responsible_employee_id, department, purpose, returnable, expected_return, returned_qty, status, approval_status, photo_key, challan_key,
        receptionist_id, receptionist_name, remarks, history, created_by, created_at, updated_by, updated_at) VALUES (${Array(35).fill('?').join(',')})`,
      id, pass, qrToken(), branch, direction, t, description, category, quantity, unit, str(b.serial_no, 80) || null, assetId, str(b.item_condition, 60) || null,
      str(b.vendor, 120) || null, str(b.carrier_name, 120) || null, phoneAny(b.carrier_phone), vehicle(b.vehicle_no), resp?.id ?? null, resp?.department ?? null,
      str(b.purpose, 300) || null, returnable ? 1 : 0, expected, 0, status, approval ? 'pending' : 'not_required', photo, challan, u.employee_id ?? null, u.name,
      str(b.remarks, 500) || null, JSON.stringify(pushHistory({ history: [] }, u, direction === 'in' ? 'Inward recorded' : 'Outward recorded', { status })), u.id, t, u.id, t);
    audit(u, 'FD_MATERIAL_CREATED', 'fd_materials', id, { pass_no: pass, direction, quantity, unit, status }, { branch, ip: req.ip });
    if (approval) fdNotifyDesk(branch, 'Material outward approval needed', `${pass}: ${quantity} ${unit} ${description}`, '/front-desk/materials?tab=approvals', undefined, u.id);
    if (resp && resp.id !== u.employee_id) fdNotifyEmployee(resp.id, direction === 'in' ? 'Material received for you' : 'Material pass in your name', `${pass}: ${quantity} ${unit} ${description}${returnable ? ` (return by ${expected})` : ''}`, '/my-front-desk');
    return view(u, get(`${SELECT} WHERE m.id = ?`, id)!, true);
  }));
  res.status(201).json(out);
}));

// ───────── approval (never by the creator) ─────────
fdMaterialsRouter.post('/front-desk/materials/:id/decision', h((req, res) => {
  const u = req.user; const s = needFd(u, 'approve'); requireSub('materials');
  const approve = req.body?.decision === 'approve' ? true : req.body?.decision === 'reject' ? false : bad('Choose approve or reject.');
  const note = str(req.body?.note, 300) || null;
  if (!approve && !note) bad('Give a reason for rejecting the material pass.');
  const out = tx(() => {
    const m = load(s, String(req.params.id));
    if (m.status !== 'pending_approval') throw new HttpError(409, 'This material pass is not awaiting approval.');
    if (m.created_by === u.id) forbid('You created this material pass, so another approver must decide it.');
    const to = !approve ? 'rejected' : m.returnable ? 'out' : 'closed';
    const t = now();
    run('UPDATE fd_materials SET status = ?, approval_status = ?, approved_by = ?, approved_at = ?, approval_note = ?, history = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      to, approve ? 'approved' : 'rejected', u.name, t, note, JSON.stringify(pushHistory(m, u, approve ? 'Outward approved' : 'Outward rejected', { from: m.status, to, note })), u.id, t, m.id);
    audit(u, approve ? 'FD_MATERIAL_APPROVED' : 'FD_MATERIAL_REJECTED', 'fd_materials', m.id, { pass_no: m.pass_no, note }, { branch: m.branch_id, ip: req.ip });
    fdNotifyEmployee(m.responsible_employee_id, approve ? 'Material pass approved' : 'Material pass rejected', `${m.pass_no}${note ? ': ' + note : ''}`, '/my-front-desk');
    return view(u, get(`${SELECT} WHERE m.id = ?`, m.id)!, true);
  });
  res.json(out);
}));

// ───────── returns (partial allowed; never above the outstanding quantity) ─────────
fdMaterialsRouter.post('/front-desk/materials/:id/returns', h((req, res) => {
  const u = req.user; const s = needFd(u, 'edit'); requireSub('materials');
  const qty = Number(req.body?.quantity);
  if (!Number.isFinite(qty) || qty <= 0) bad('Returned quantity must be greater than zero.');
  const out = idempotent(u, idemKey(req), () => tx(() => {
    const m = load(s, String(req.params.id));
    if (!m.returnable) throw new HttpError(409, 'This material is not returnable.');
    if (!RETURN_OPEN.includes(m.status)) throw new HttpError(409, `A return cannot be recorded on a pass that is “${MAT_STATUS[m.status] ?? m.status}”.`);
    const left = outstanding(m);
    if (qty > left + 1e-9) bad(`Only ${left} ${m.unit} is outstanding; a return of ${qty} is more than that.`);
    const t = now();
    const done = Math.abs(left - qty) < 1e-9;
    const to = done ? 'returned' : 'partially_returned';
    run('INSERT INTO fd_material_returns (id, material_id, quantity, returned_at, item_condition, received_by, received_by_name, remarks) VALUES (?,?,?,?,?,?,?,?)',
      uid('fdmr'), m.id, qty, t, str(req.body?.item_condition, 60) || null, u.id, u.name, str(req.body?.remarks, 300) || null);
    run('UPDATE fd_materials SET returned_qty = ?, status = ?, actual_return_at = ?, history = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      done ? m.quantity : Number(m.returned_qty) + qty, to, done ? t : m.actual_return_at, JSON.stringify(pushHistory(m, u, done ? 'Fully returned' : 'Partly returned', { quantity: qty, from: m.status, to })), u.id, t, m.id);
    audit(u, 'FD_MATERIAL_RETURN', 'fd_materials', m.id, { pass_no: m.pass_no, quantity: qty, outstanding: done ? 0 : left - qty }, { branch: m.branch_id, ip: req.ip });
    return view(u, get(`${SELECT} WHERE m.id = ?`, m.id)!, true);
  }));
  res.json(out);
}));

/** gate check of an outward pass (security may do this): the pass must be approved or not need approval; recorded once */
fdMaterialsRouter.post('/front-desk/materials/:id/verify-exit', h((req, res) => {
  const u = req.user; const s = needFd(u, 'edit'); requireSub('materials');
  const out = tx(() => {
    const m = load(s, String(req.params.id));
    if (m.direction !== 'out') throw new HttpError(409, 'Only outward material passes are checked at the gate.');
    if (m.status === 'pending_approval') throw new HttpError(409, 'This material pass is not approved yet. The material cannot leave.');
    if (m.status === 'rejected' || m.status === 'cancelled') throw new HttpError(409, `This material pass is ${MAT_STATUS[m.status].toLowerCase()}. The material cannot leave.`);
    if ((parseRow(m)!.history as Row[]).some((x) => x.action === 'Exit verified at gate')) throw new HttpError(409, 'The exit of this material was already verified.');
    const t = now();
    run('UPDATE fd_materials SET history = ?, updated_by = ?, updated_at = ? WHERE id = ?', JSON.stringify(pushHistory(m, u, 'Exit verified at gate')), u.id, t, m.id);
    audit(u, 'FD_MATERIAL_EXIT_VERIFIED', 'fd_materials', m.id, { pass_no: m.pass_no }, { branch: m.branch_id, ip: req.ip });
    return view(u, get(`${SELECT} WHERE m.id = ?`, m.id)!, true);
  });
  res.json(out);
}));

/** close an inward, non-returnable entry once handed over; cancel a pass that has not moved (reason required) */
fdMaterialsRouter.post('/front-desk/materials/:id/close', h((req, res) => {
  const u = req.user; const s = needFd(u, 'edit'); requireSub('materials');
  if (s.mode === 'security') forbid('Security cannot close material entries.');
  const out = tx(() => {
    const m = load(s, String(req.params.id));
    if (m.status !== 'open' || m.returnable) throw new HttpError(409, m.returnable ? 'Returnable material closes when it is fully returned.' : 'Only a recorded inward entry can be closed.');
    const t = now();
    run("UPDATE fd_materials SET status = 'closed', history = ?, updated_by = ?, updated_at = ? WHERE id = ?", JSON.stringify(pushHistory(m, u, 'Closed', { from: 'open', to: 'closed', remarks: str(req.body?.remarks, 300) || null })), u.id, t, m.id);
    audit(u, 'FD_MATERIAL_CLOSED', 'fd_materials', m.id, { pass_no: m.pass_no }, { branch: m.branch_id, ip: req.ip });
    return view(u, get(`${SELECT} WHERE m.id = ?`, m.id)!, true);
  });
  res.json(out);
}));
fdMaterialsRouter.post('/front-desk/materials/:id/cancel', h((req, res) => {
  const u = req.user; const s = needFd(u, 'edit'); requireSub('materials');
  if (s.mode === 'security') forbid('Security cannot cancel material passes.');
  const reason = str(req.body?.reason, 300) || bad('Give the reason for cancelling.');
  const out = tx(() => {
    const m = load(s, String(req.params.id));
    if (!['pending_approval', 'open', 'out'].includes(m.status) || Number(m.returned_qty) > 0) throw new HttpError(409, 'Only a pass with no returns recorded and still pending, recorded or out can be cancelled.');
    if ((parseRow(m)!.history as Row[]).some((x) => x.action === 'Exit verified at gate')) throw new HttpError(409, 'The material has already left through the gate; record its return instead.');
    const t = now();
    run("UPDATE fd_materials SET status = 'cancelled', history = ?, updated_by = ?, updated_at = ? WHERE id = ?", JSON.stringify(pushHistory(m, u, 'Cancelled', { from: m.status, to: 'cancelled', reason })), u.id, t, m.id);
    audit(u, 'FD_MATERIAL_CANCELLED', 'fd_materials', m.id, { pass_no: m.pass_no, reason }, { branch: m.branch_id, ip: req.ip });
    return view(u, get(`${SELECT} WHERE m.id = ?`, m.id)!, true);
  });
  res.json(out);
}));

// employee self-service: material passes in my name
fdMaterialsRouter.get('/front-desk/my/materials', h((req, res) => {
  const u = req.user;
  if (!u.employee_id) { res.json([]); return; }
  res.json(all(`${SELECT} WHERE m.responsible_employee_id = ? ORDER BY m.txn_at DESC LIMIT 200`, u.employee_id).map((m) => {
    const v = view(u, m);
    return { ...v, can_approve: false };
  }));
}));

// QR + typed numbers, attachments
registerVerifier('M', (u, s, token) => { const m = get(`${SELECT} WHERE m.qr_token = ?`, token); return visible(s, m) && fdSettings().modules.materials ? view(u, m!, true) : null; });
numberLookups.push((u, s, text) => {
  if (!/^MAT-/i.test(text) || !fdSettings().modules.materials) return null;
  const m = get(`${SELECT} WHERE upper(m.pass_no) = ?`, text.toUpperCase());
  return visible(s, m) ? view(u, m!, true) : null;
});
registerFiles('mat', ['photo_key', 'challan_key'], (u, id) => {
  const m = get('SELECT * FROM fd_materials WHERE id = ?', id);
  if (!m) return null;
  if (m.responsible_employee_id && m.responsible_employee_id === u.employee_id) return m;
  try { const s = needFd(u); return visible(s, m) ? m : null; } catch { return null; }
});

// ───────── reminders ─────────
registerSweep('materials-returns', () => {
  const st = fdSettings();
  if (!st.modules.materials) return 0;
  const today = ist().date;
  let n = 0;
  for (const m of all(`${SELECT} WHERE m.returnable = 1 AND m.status IN ('out','partially_returned','open') AND m.returned_qty < m.quantity AND m.expected_return IS NOT NULL`)) {
    const text = `${m.pass_no}: ${outstanding(m)} ${m.unit} ${m.description}`;
    if (m.expected_return >= today && m.expected_return <= addDays(today, st.materials.reminder_days_before)) {
      if (fdNotifyEmployee(m.responsible_employee_id, 'Material return due', `${text} is due back on ${m.expected_return}.`, '/my-front-desk', `mat:due:${m.id}`)) n++;
    } else if (m.expected_return < today) {
      if (fdNotifyEmployee(m.responsible_employee_id, 'Material return overdue', `${text} was due back on ${m.expected_return}.`, '/my-front-desk', `mat:over:emp:${m.id}:${today}`)) n++;
      fdNotifyDesk(m.branch_id, 'Material return overdue', `${text} (${m.emp_name ?? 'no employee'}) was due back on ${m.expected_return}.`, '/front-desk/materials?tab=pending&status=overdue', `mat:over:desk:${m.id}:${today}`);
    }
  }
  return n;
});

// ───────── dashboard ─────────
registerSummary('materials', ({ u, s, branch, date }) => {
  const b = fdBranchSql(s, 'm.branch_id', branch);
  const pend = all(`${SELECT} WHERE ${b.sql} AND m.returnable = 1 AND m.status IN ('out','partially_returned','open') AND m.returned_qty < m.quantity ORDER BY m.expected_return`, ...b.params);
  const approvals = all(`${SELECT} WHERE ${b.sql} AND m.status = 'pending_approval' ORDER BY m.created_at`, ...b.params);
  const overdue = pend.filter((m) => isOverdue(m, date));
  const start = new Date(Date.parse(date + 'T00:00:00+05:30')).toISOString();
  const todays = all(`${SELECT} WHERE ${b.sql} AND m.updated_at >= ? ORDER BY m.updated_at DESC LIMIT 30`, ...b.params, start);
  return {
    cards: { materials_pending_return: pend.length, materials_overdue: overdue.length, material_approvals_pending: approvals.length },
    pending: [
      ...approvals.map((m) => ({ at: m.created_at, type: 'material_approval', text: `Approve outward ${m.pass_no}: ${m.quantity} ${m.unit} ${m.description}`, link: '/front-desk/materials?tab=outward&status=pending_approval' })),
      ...pend.slice(0, 15).map((m) => ({ at: m.txn_at, type: 'material_return', text: `${m.pass_no}: ${outstanding(m)} ${m.unit} ${m.description} due ${m.expected_return}`, link: '/front-desk/materials?tab=pending' })),
    ],
    alerts: overdue.map((m) => ({ at: m.txn_at, type: 'material_overdue', text: `${m.pass_no} overdue since ${m.expected_return}: ${outstanding(m)} ${m.unit} ${m.description}${m.emp_name ? ` (${m.emp_name})` : ''}`, link: '/front-desk/materials?tab=pending&status=overdue' })),
    activity: todays.map((m) => ({ at: m.updated_at, type: 'material', text: `${m.pass_no} ${m.direction === 'in' ? 'inward' : 'outward'}: ${m.description} — ${MAT_STATUS[m.status] ?? m.status}`, link: `/front-desk/materials?tab=${m.direction === 'in' ? 'inward' : 'outward'}` })),
  };
});

// ───────── reports ─────────
const dt = (iso: string | null) => (iso ? `${ist(new Date(iso)).date} ${ist(new Date(iso)).time}` : '');
function rowsFor(u: SessionUser, s: FdScope, q: ReportQuery, extra: string, p: (string | number)[], range = true): Row[] {
  const b = fdBranchSql(s, 'm.branch_id', q.branch);
  const w = [b.sql, extra]; const params: (string | number)[] = [...b.params, ...p];
  if (range) { w.push('m.txn_at >= ? AND m.txn_at < ?'); params.push(new Date(Date.parse(q.from + 'T00:00:00+05:30')).toISOString(), new Date(Date.parse(addDays(q.to, 1) + 'T00:00:00+05:30')).toISOString()); }
  if (q.department) { w.push('m.department = ?'); params.push(q.department); }
  if (q.employee) { w.push('(m.responsible_employee_id = ? OR e.code = ?)'); params.push(q.employee, q.employee); }
  if (q.status) { w.push('m.status = ?'); params.push(q.status); }
  return all(`${SELECT} WHERE ${w.join(' AND ')} ORDER BY m.txn_at`, ...params).filter((m) => !m.responsible_employee_id || canSeeEmployee(u, m.responsible_employee_id));
}
const COLS = ['Date & Time', 'Pass No.', 'Branch', 'Description', 'Category', 'Qty', 'Unit', 'Serial / Asset No.'];
const base = (m: Row) => [dt(m.txn_at), m.pass_no, m.branch_name, m.description, m.category, m.quantity, m.unit, [m.serial_no, assetOf(m.asset_id)?.tag].filter(Boolean).join(' / ')];
registerReport({ key: 'material-inward-register', title: 'Material Inward Register', group: 'Materials', sub: 'materials', build: (u, s, q) => ({
  title: 'Material Inward Register', columns: [...COLS, 'Vendor / From', 'Carrier', 'Vehicle', 'Received For', 'Department', 'Returnable', 'Status', 'Recorded By'],
  rows: rowsFor(u, s, q, "m.direction = 'in'", []).map((m) => [...base(m), m.vendor, m.carrier_name, m.vehicle_no, m.emp_name ? `${m.emp_name} (${m.emp_code})` : '', m.department, m.returnable ? 'Yes' : 'No', MAT_STATUS[m.status], m.receptionist_name]),
}) });
registerReport({ key: 'material-outward-register', title: 'Material Outward Register', group: 'Materials', sub: 'materials', build: (u, s, q) => ({
  title: 'Material Outward Register', columns: [...COLS, 'Purpose', 'Responsible', 'Department', 'Returnable', 'Expected Return', 'Returned Qty', 'Approval', 'Approved By', 'Status', 'Recorded By'],
  rows: rowsFor(u, s, q, "m.direction = 'out'", []).map((m) => [...base(m), m.purpose, m.emp_name ? `${m.emp_name} (${m.emp_code})` : '', m.department, m.returnable ? 'Yes' : 'No', m.expected_return, m.returned_qty, m.approval_status, m.approved_by, MAT_STATUS[m.status], m.receptionist_name]),
}) });
registerReport({ key: 'material-pending-returns', title: 'Pending Material Returns', group: 'Materials', sub: 'materials', build: (u, s, q) => {
  const today = ist().date;
  return {
    title: 'Pending Material Returns', columns: [...COLS, 'Direction', 'Responsible', 'Department', 'Expected Return', 'Returned', 'Outstanding', 'Days Overdue', 'Status'],
    rows: rowsFor(u, s, q, "m.returnable = 1 AND m.status IN ('out','partially_returned','open') AND m.returned_qty < m.quantity", [], false)
      .map((m) => [...base(m), m.direction === 'in' ? 'Inward' : 'Outward', m.emp_name ? `${m.emp_name} (${m.emp_code})` : '', m.department, m.expected_return, m.returned_qty, outstanding(m),
        m.expected_return && m.expected_return < today ? Math.round((Date.parse(today) - Date.parse(m.expected_return)) / 864e5) : 0, MAT_STATUS[m.status]]),
    note: 'All outstanding returnable material as of today (the date range does not apply).',
  };
} });

