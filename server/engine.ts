// Generic resource engine: per-record REST with RBAC, ownership, branch scope and state-machine validation.
import express from 'express';
import type { Request, Response } from 'express';
import { COLLECTIONS } from '../shared/collections.ts';
import type { CollectionDef, FieldDef, TransitionDef } from '../shared/collections.ts';
import { all, get, run, now, uid, tx } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, can, need, isGlobal, empRow, audit, ist, isDate, isMonth, isTime, addDays, notifyApprovers, notifyEmployee, SELF_APPROVAL, str, restrictedBranches } from './util.ts';
import type { SessionUser, Req, Handler } from './util.ts';
import { canSeeEmployee } from './privacy.ts';
import { prepareLeave, deductLeave, restoreLeave, validatePayment, recs } from './domain.ts';
import { applyCorrection, correctionInstants } from './attendance.ts';
import { checkTool, genericToolTransition } from './toolsShared.ts';

type Rec = Row & { data: Row };
const parse = (r: Row | undefined): Rec | undefined => (r ? ({ ...r, data: JSON.parse(r.data) } as Rec) : undefined);
export const getRec = (collection: string, id: string): Rec | undefined => parse(get('SELECT * FROM records WHERE collection = ? AND id = ?', collection, id));
const save = (r: Rec) => run('UPDATE records SET branch_id = ?, employee_id = ?, status = ?, data = ?, updated_at = ? WHERE id = ?', r.branch_id, r.employee_id, r.status, JSON.stringify(r.data), now(), r.id);
export function insertRecord(def: CollectionDef, o: { branch_id: string | null; employee_id: string | null; status?: string | null; data: Row; created_by: string | null }): Rec {
  const id = uid(def.name.replace(/[^a-z]/g, '').slice(0, 4));
  const t = now();
  run('INSERT INTO records (id, collection, branch_id, employee_id, status, data, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, def.name, o.branch_id, o.employee_id, o.status ?? def.initial ?? null, JSON.stringify(o.data), o.created_by, t, t);
  return getRec(def.name, id)!;
}

// ───────── Field validation ─────────
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function validate(fields: FieldDef[], body: Row, partial: boolean): Row {
  const out: Row = {};
  for (const f of fields) {
    if (f.computed) continue;
    const raw = body?.[f.key];
    if (raw === undefined && partial) continue;
    const empty = raw === undefined || raw === null || raw === '';
    if (empty) {
      if (f.required && f.type !== 'checkbox') bad(`${f.label} is required.`);
      out[f.key] = f.type === 'checkbox' ? false : null;
      continue;
    }
    switch (f.type) {
      case 'number': {
        const v = Number(raw);
        if (!Number.isFinite(v)) bad(`${f.label} must be a number.`);
        if (f.min !== undefined && v < f.min) bad(`${f.label} must be at least ${f.min}.`);
        if (f.max !== undefined && v > f.max) bad(`${f.label} must be at most ${f.max}.`);
        if (v > 1e9) bad(`${f.label} is too large.`);
        out[f.key] = v; break;
      }
      case 'date': if (!isDate(raw)) bad(`${f.label} must be a valid date.`); out[f.key] = raw; break;
      case 'month': if (!isMonth(raw)) bad(`${f.label} must be a valid month.`); out[f.key] = raw; break;
      case 'time': if (!isTime(raw)) bad(`${f.label} must be a valid time (HH:MM).`); out[f.key] = raw; break;
      case 'select': if (!f.options?.includes(String(raw))) bad(`${f.label}: choose one of the listed options.`); out[f.key] = String(raw); break;
      case 'checkbox': out[f.key] = raw === true || raw === 'true' || raw === 1; break;
      case 'employee': if (!empRow(String(raw))) bad(`${f.label}: employee not found.`); out[f.key] = String(raw); break;
      case 'ref': if (!getRec(f.ref!, String(raw))) bad(`${f.label}: selected item no longer exists.`); out[f.key] = String(raw); break;
      case 'email': if (!EMAIL.test(String(raw))) bad(`${f.label} must be a valid email address.`); out[f.key] = str(raw, 160).toLowerCase(); break;
      case 'image':
        if (typeof raw !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(raw)) bad(`${f.label} must be a PNG, JPEG or WebP image.`);
        if (raw.length > 2_800_000) bad(`${f.label} must be smaller than 2 MB.`);
        out[f.key] = raw; break;
      case 'textarea': out[f.key] = str(raw, 5000); break;
      default: out[f.key] = str(raw, 300);
    }
  }
  return out;
}

// ───────── Scope & authorisation ─────────
const isOwner = (u: SessionUser, r: Rec) => !!r.employee_id && r.employee_id === u.employee_id;
const isMine = (u: SessionUser, r: Rec) => isOwner(u, r) || r.created_by === u.id;
const hasApproval = (def: CollectionDef) => !!def.transitions?.some((t) => t.noSelf);

function canSee(u: SessionUser, def: CollectionDef, r: Rec): boolean {
  if (!can(u, def.module, 'view')) return false;
  if (isMine(u, r)) return true;
  // records about a restricted / owner-private employee are invisible to users who cannot see that employee
  if (r.employee_id && !canSeeEmployee(u, r.employee_id)) return false;
  if (isGlobal(u)) {
    // grievances stay confidential between the employee, HR and the Super Administrator
    return !(def.name === 'tickets' && r.data.category === 'Grievance' && u.role === 'finance');
  }
  const rb = restrictedBranches(u);   // company-wide profile narrowed to some branches by User & Access Management
  if (rb) {
    if (def.name === 'tickets' && r.data.category === 'Grievance' && u.role === 'finance') return false;
    return def.owner ? !!r.branch_id && rb.includes(r.branch_id) : !r.branch_id || rb.includes(r.branch_id);
  }
  if (u.role === 'manager') {
    if (def.name === 'tickets' && r.data.category === 'Grievance') return false;
    return def.owner ? r.branch_id === u.branch_id : !r.branch_id || r.branch_id === u.branch_id;
  }
  return def.owner ? false : !r.branch_id || r.branch_id === u.branch_id;
}
/** may act on this record as approver / editor (beyond merely seeing it) */
function inActScope(u: SessionUser, r: Rec): boolean {
  if (isGlobal(u)) return true;
  const rb = restrictedBranches(u);
  if (rb) return !!r.branch_id && rb.includes(r.branch_id);
  if (u.role === 'manager') return !!r.branch_id && r.branch_id === u.branch_id;
  return isMine(u, r);
}
const roleMayManage = (u: SessionUser, def: CollectionDef) => !def.manageRoles || def.manageRoles.includes(u.role);
function canEdit(u: SessionUser, def: CollectionDef, r: Rec): boolean {
  if (hasApproval(def)) return isMine(u, r) && r.status === def.initial && can(u, def.module, 'create');
  if (isOwner(u, r) && def.ownerEditableIn?.includes(r.status)) return true;
  if (!def.initial && !def.manageRoles && r.created_by === u.id) return true;
  if (def.sharedManage) return can(u, def.module, 'edit') && roleMayManage(u, def);
  return can(u, def.module, 'edit') && roleMayManage(u, def) && inActScope(u, r);
}
function canDelete(u: SessionUser, def: CollectionDef, r: Rec): boolean {
  if (hasApproval(def)) return isMine(u, r) && r.status === def.initial;
  if (isMine(u, r) && (!def.initial || r.status === def.initial) && (!def.manageRoles || roleMayManage(u, def))) return true;
  if (def.sharedManage) return can(u, def.module, 'delete') && roleMayManage(u, def);
  return can(u, def.module, 'delete') && roleMayManage(u, def) && inActScope(u, r);
}
/** returns 'ok' | 'self' | 'no' */
function transitionAccess(u: SessionUser, def: CollectionDef, r: Rec, t: TransitionDef): 'ok' | 'self' | 'no' {
  if (!t.from.includes(r.status)) return 'no';
  let self = false;
  for (const by of t.by) {
    if (by === 'owner') { if (isOwner(u, r)) return 'ok'; continue; }
    if (t.roles && !t.roles.includes(u.role)) continue;
    if (by === 'approver') {
      if (!can(u, def.module, 'approve') || u.role === 'employee' || !inActScope(u, r)) continue;
      if (t.noSelf && isMine(u, r)) { self = true; continue; }
      return 'ok';
    }
    if (by === 'editor' && can(u, def.module, 'edit') && roleMayManage(u, def) && inActScope(u, r)) return 'ok';
  }
  return self ? 'self' : 'no';
}

// ───────── Serialisation ─────────
function serializer(u: SessionUser, def: CollectionDef) {
  const emps = new Map(all('SELECT id, name, code, designation FROM employees').map((e) => [e.id as string, e]));
  const branches = new Map(all('SELECT id, name, code FROM branches').map((b) => [b.id as string, b]));
  const refCache = new Map<string, string | null>();
  const refLabel = (f: FieldDef, id: string) => {
    const k = f.ref + ':' + id;
    if (!refCache.has(k)) refCache.set(k, getRec(f.ref!, id)?.data?.[f.refLabel!] ?? null);
    return refCache.get(k);
  };
  return (r: Rec) => {
    const e = r.employee_id ? emps.get(r.employee_id) : null;
    const refs: Row = {};
    for (const f of def.fields) if (f.type === 'ref' && r.data[f.key]) refs[f.key] = refLabel(f, r.data[f.key]);
    return {
      id: r.id, collection: def.name, status: r.status, branch_id: r.branch_id, branch_name: r.branch_id ? branches.get(r.branch_id)?.name ?? null : null,
      employee_id: r.employee_id, employee_name: e?.name ?? null, employee_code: e?.code ?? null, employee_designation: e?.designation ?? null,
      data: r.data, refs, created_at: r.created_at, updated_at: r.updated_at, is_mine: isMine(u, r),
      _actions: (def.transitions ?? []).filter((t) => transitionAccess(u, def, r, t) === 'ok').map((t) => t.key),
      _can: { edit: canEdit(u, def, r), delete: canDelete(u, def, r) },
    };
  };
}

// ───────── Workflow hooks ─────────
interface Ctx { u: SessionUser; def: CollectionDef; rec: Rec; emp?: Row; t?: TransitionDef; payload: Row; from?: string }
interface Hooks { beforeCreate?: (c: Ctx) => void; beforeUpdate?: (c: Ctx) => void; afterSave?: (c: Ctx) => void; beforeTransition?: (c: Ctx) => void }
const nextSeq = (collection: string) => (get('SELECT count(*) c FROM records WHERE collection = ?', collection)!.c as number) + 1;
/** unique letter reference ZKC/HR/{TYPE}/{YEAR}/{NNNN}: one running number per year across all letter types, never reused */
export function nextLetterRef(letterType: string): string {
  const code: Row = { Offer: 'OFR', Appointment: 'APT', Promotion: 'PRM', Warning: 'WRN', Experience: 'EXP', Relieving: 'REL', General: 'GEN' };
  const year = ist().year;
  let max = 0;
  for (const r of all("SELECT json_extract(data, '$.ref_no') ref FROM records WHERE collection = 'hr-letters'")) {
    const m = /\/(\d{4})\/(\d+)$/.exec(String(r.ref ?? ''));
    if (m && Number(m[1]) === year) max = Math.max(max, Number(m[2]));
  }
  return `ZKC/HR/${code[letterType] ?? 'GEN'}/${year}/${String(max + 1).padStart(4, '0')}`;
}
const payHook = (c: Ctx) => { if (c.t!.key === 'pay' || c.t!.key === 'disburse') Object.assign(c.rec.data, validatePayment(c.payload), { paid_by: c.u.name }); };

const uniqueName = (label: string) => (c: Ctx) => {
  const name = String(c.rec.data.name ?? '').trim().toLowerCase();
  if (recs(c.def.name).some((r) => r.id !== c.rec.id && String(r.data.name).trim().toLowerCase() === name)) bad(`This ${label} already exists in the master.`);
};
const HOOKS: Record<string, Hooks> = {
  departments: { beforeCreate: uniqueName('department') },
  'birthday-templates': {
    beforeCreate: uniqueName('birthday template'),
    afterSave: (c) => {
      if (!c.rec.data.is_default) return;
      for (const s of recs('birthday-templates')) if (s.id !== c.rec.id && s.data.is_default) run('UPDATE records SET data = ? WHERE id = ?', JSON.stringify({ ...s.data, is_default: false }), s.id);
    },
  },
  designations: { beforeCreate: uniqueName('designation') },
  'leave-requests': {
    beforeCreate: (c) => prepareLeave(c.emp!, c.rec.data),
    beforeTransition: (c) => {
      if (c.t!.key === 'approve') deductLeave(c.rec);
      if (c.t!.key === 'cancel' && c.from === 'approved' && c.rec.data.from_date <= ist().date) bad('This leave has already started. Ask your approver to revoke it instead.');
      if (c.t!.key === 'revoke' || c.t!.key === 'cancel') restoreLeave(c.rec);
    },
  },
  'attendance-corrections': {
    beforeCreate: (c) => {
      const d = c.rec.data;
      if (d.date > ist().date) bad('Corrections can only be requested for today or past dates.');
      if (d.date < c.emp!.doj) bad('Date is before the date of joining.');
      correctionInstants(c.emp!, d.date, d.punch_in, d.punch_out || null);   // overnight aware: 22:00 → 06:00 is next morning; rejects sessions over 20 h
      const lock = get("SELECT status FROM payroll_runs WHERE month = ? AND status IN ('approved','paid')", d.date.slice(0, 7));
      if (lock) bad('Payroll for this month is already approved; attendance is locked.');
    },
    beforeTransition: (c) => { if (c.t!.key === 'approve') applyCorrection(c.emp!, c.rec.data.date, c.rec.data.punch_in, c.rec.data.punch_out, `Correction ${c.rec.id} approved by ${c.u.name}`); },
  },
  'gate-passes': {
    beforeCreate: (c) => {
      const d = c.rec.data;
      if (d.date < ist().date) bad('Gate pass date cannot be in the past.');
      if (d.expected_return <= d.expected_out) bad('Expected return must be after the expected out time.');
      if ((d.dest_lat == null) !== (d.dest_lng == null)) bad('Provide both latitude and longitude for the destination, or pick it on the map.');
      d.pass_no = `GP-${ist().date.replace(/-/g, '')}-${String(nextSeq('gate-passes')).padStart(4, '0')}`;
    },
    beforeTransition: (c) => {
      const d = c.rec.data, k = c.t!.key;
      if (k === 'approve') { d.approved_by = c.u.name; d.approved_at = now(); }
      if (k === 'depart') { if (d.date !== ist().date) bad('This gate pass is valid only on ' + d.date + '.'); d.out_at = now(); }
      if (k === 'return') d.returned_at = now();
      if (k === 'verify') { d.verified_by = c.u.name; d.verified_at = now(); }
    },
  },
  expenses: { beforeCreate: (c) => { if (c.rec.data.expense_date > ist().date) bad('Expense date cannot be in the future.'); }, beforeTransition: payHook },
  'travel-claims': {
    beforeCreate: (c) => {
      const d = c.rec.data;
      if (d.end_date < d.start_date) bad('Tour end date cannot be before the start date.');
      d.total = ['fare', 'lodging', 'daily_allowance', 'other'].reduce((s, k) => s + (Number(d[k]) || 0), 0);
      if (d.total <= 0) bad('Enter at least one claim amount.');
    },
    beforeTransition: payHook,
  },
  'vendor-payments': { beforeTransition: payHook },
  'fnf-settlements': {
    beforeTransition: (c) => {
      payHook(c);
      if (c.t!.key === 'pay') for (const l of recs('loans', "AND employee_id = ? AND status = 'disbursed'", c.rec.employee_id)) {
        run("UPDATE records SET status = 'closed', data = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...l.data, outstanding: 0, closed_via: 'F&F ' + c.rec.id }), now(), l.id);
      }
    },
  },
  loans: {
    beforeCreate: (c) => {
      const d = c.rec.data, gross = Number(c.emp!.monthly_gross) || 0;
      const cap = d.loan_type === 'Salary Advance' ? gross : gross * 6;
      if (d.amount > cap) bad(`${d.loan_type} is limited to ${d.loan_type === 'Salary Advance' ? 'one month' : 'six months'} of gross salary.`);
      if (recs('loans', "AND employee_id = ? AND status IN ('pending','approved','disbursed')", c.emp!.id).length) bad('An active loan / advance request already exists for this employee.');
      d.emi = Math.ceil(d.amount / d.tenure_months);
      d.outstanding = 0;
    },
    beforeTransition: (c) => { payHook(c); if (c.t!.key === 'disburse') c.rec.data.outstanding = c.rec.data.amount; },
  },
  promotions: {
    beforeCreate: (c) => { c.rec.data.current_designation = c.emp!.designation; },
    beforeTransition: (c) => {
      if (c.t!.key !== 'approve') return;
      const d = c.rec.data, e = c.emp!;
      const gross = d.increment_pct ? Math.round(e.monthly_gross * (1 + d.increment_pct / 100)) : e.monthly_gross;
      run('UPDATE employees SET designation = ?, monthly_gross = ?, updated_at = ? WHERE id = ?', d.new_designation, gross, now(), e.id);
      audit(c.u, 'EMPLOYEE_PROMOTED', 'employee', e.id, { from: e.designation, to: d.new_designation, increment_pct: d.increment_pct ?? 0 }, { branch: e.branch_id });
    },
  },
  'feedback-360': { beforeCreate: (c) => { if (c.rec.employee_id === c.u.employee_id) bad('You cannot submit 360° feedback about yourself.'); c.rec.data.reviewer = c.u.name; } },
  'hr-letters': {
    beforeCreate: (c) => {
      c.rec.data.ref_no = nextLetterRef(c.rec.data.letter_type);
      c.rec.data.issued_by = c.u.name;
    },
    // letters made from a template follow the draft → approval → issue workflow in server/letters.ts
    beforeUpdate: (c) => { if (c.rec.data.template_key) bad('Edit this letter from HR Letters, where drafts go through approval.'); },
  },
  shifts: {
    beforeCreate: (c) => { if (c.rec.data.end_time === c.rec.data.start_time) bad('Shift start and end time cannot be the same.'); },
    afterSave: (c) => {
      if (!c.rec.data.is_default) return;
      for (const s of recs('shifts')) if (s.id !== c.rec.id && s.data.is_default) run('UPDATE records SET data = ? WHERE id = ?', JSON.stringify({ ...s.data, is_default: false }), s.id);
    },
  },
  holidays: { beforeCreate: (c) => { if (recs('holidays').some((h) => h.id !== c.rec.id && h.data.date === c.rec.data.date && (h.branch_id ?? null) === (c.rec.branch_id ?? null))) bad('A holiday already exists on this date for the same branch scope.'); } },
  resignations: {
    beforeCreate: (c) => {
      const e = c.emp!, d = c.rec.data, today = ist().date;
      if (e.status === 'exited') bad('This employee has already exited.');
      if (recs('resignations', "AND employee_id = ? AND status IN ('submitted','accepted')", e.id).length) bad('An active resignation already exists for this employee.');
      d.resignation_date = today;
      d.notice_days = e.notice_days ?? 30;
      d.last_working_day = addDays(today, d.notice_days);
      if (d.requested_lwd && d.requested_lwd < today) bad('Requested last working day cannot be in the past.');
    },
    beforeTransition: (c) => {
      const e = c.emp!, d = c.rec.data, k = c.t!.key;
      if (k === 'accept') {
        if (d.last_working_day < d.resignation_date) bad('Last working day cannot be before the resignation date.');
        d.clearance = [
          { key: 'manager', label: 'Reporting manager — handover & knowledge transfer', done: false },
          { key: 'it', label: 'IT — laptop, email, system access revoked', done: false },
          { key: 'admin', label: 'Admin — ID card, access card, SIM, keys returned', done: false },
          { key: 'finance', label: 'Finance — loans, advances & claims settled', done: false },
          { key: 'hr', label: 'HR — exit interview & documentation', done: false },
        ];
        run("UPDATE employees SET status = 'notice', exit_date = ?, updated_at = ? WHERE id = ?", d.last_working_day, now(), e.id);
      }
      if (k === 'withdraw' && c.from === 'accepted') run("UPDATE employees SET status = 'active', exit_date = NULL, updated_at = ? WHERE id = ?", now(), e.id);
      if (k === 'complete') {
        const open = (d.clearance ?? []).filter((x: Row) => !x.done);
        if (open.length) bad(`Exit clearance is incomplete: ${open.length} department(s) pending.`);
        run("UPDATE employees SET status = 'exited', exit_date = ?, updated_at = ? WHERE id = ?", d.last_working_day, now(), e.id);
        run("UPDATE users SET status = 'disabled', token_version = token_version + 1 WHERE employee_id = ?", e.id);
        run('UPDATE refresh_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE employee_id = ?)', now(), e.id);
        audit(c.u, 'EMPLOYEE_EXITED', 'employee', e.id, { last_working_day: d.last_working_day }, { branch: e.branch_id });
      }
    },
  },
  assets: { beforeCreate: (c) => { if (recs('assets').some((a) => a.id !== c.rec.id && String(a.data.tag).toLowerCase() === String(c.rec.data.tag).toLowerCase())) bad('An asset with this tag already exists.'); } },
  'lab-calibrations': {
    beforeCreate: (c) => { if (c.rec.data.due_on <= c.rec.data.calibrated_on) bad('Next due date must be after the calibration date.'); },
    afterSave: (c) => {
      const tool = getRec('lab-tools', c.rec.data.tool_id);
      if (tool && (!tool.data.calibration_due || tool.data.calibration_due < c.rec.data.due_on)) { tool.data.calibration_due = c.rec.data.due_on; save(tool); }
    },
  },
  goals: { beforeCreate: (c) => { c.rec.data.progress = c.rec.data.progress ?? 0; } },
  // Electrical Tools Lab: unique Tool ID / serial with Asset Inventory link; the old issue / return actions keep custody history
  'lab-tools': { beforeCreate: (c) => checkTool(c.rec), beforeTransition: (c) => genericToolTransition(c.u, c.rec, c.t!.key, c.payload) },
};

// ───────── Router ─────────
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
export const engineRouter = express.Router();
const LINK: Record<string, string> = { leave: '/leave', attendance: '/attendance', gate_pass: '/gate-pass', expenses_loans: '/expenses-loans', travel_claims: '/travel-claims', performance: '/performance',
  exit: '/exit', helpdesk: '/helpdesk', third_party: '/third-party', fnf: '/fnf', tasks: '/tasks', assets: '/assets' };

for (const def of COLLECTIONS) {
  const base = `/${def.name}`;
  const hooks = HOOKS[def.name] ?? {};
  const link = LINK[def.module] ?? '/';
  const load = (req: Req): Rec => {
    const r = getRec(def.name, String(req.params.id));
    if (!r || !canSee(req.user, def, r)) notFound(`${def.singular} not found`);
    return r!;
  };

  engineRouter.get(base, h((req, res) => {
    need(req.user, def.module, 'view');
    const u = req.user;
    const where: string[] = [];
    const p: string[] = [];
    if (typeof req.query.status === 'string' && req.query.status) { where.push('AND status = ?'); p.push(req.query.status); }
    if (typeof req.query.employee_id === 'string' && req.query.employee_id) { where.push('AND employee_id = ?'); p.push(req.query.employee_id); }
    if (req.query.mine === '1') { where.push('AND employee_id = ?'); p.push(u.employee_id ?? '-'); }
    const b = req.query.branch;
    if (isGlobal(u) && typeof b === 'string' && b && b !== 'all') { where.push(def.owner ? 'AND branch_id = ?' : 'AND (branch_id IS NULL OR branch_id = ?)'); p.push(b); }
    const ser = serializer(u, def);
    const rows = all(`SELECT * FROM records WHERE collection = ? ${where.join(' ')} ORDER BY created_at DESC LIMIT 2000`, def.name, ...p).map((r) => parse(r)!).filter((r) => canSee(u, def, r));
    res.json(rows.map(ser));
  }));

  engineRouter.get(`${base}/:id`, h((req, res) => res.json(serializer(req.user, def)(load(req)))));

  engineRouter.post(base, h((req, res) => {
    const u = req.user;
    need(u, def.module, 'create');
    if (def.noCreate) forbid('This record type is created by its workflow, not directly.');
    if (!roleMayManage(u, def)) forbid(`Your role cannot create ${def.label.toLowerCase()}.`);
    const data = validate(def.fields, req.body?.data ?? {}, false);
    let employeeId: string | null = null;
    let emp: Row | undefined;
    if (def.owner) {
      const asked = typeof req.body?.employee_id === 'string' && req.body.employee_id ? req.body.employee_id : null;
      const onBehalf = def.anyOwner || (u.role !== 'employee' && (can(u, def.module, 'edit') || can(u, def.module, 'approve') || !!def.manageRoles));
      employeeId = asked && asked !== u.employee_id ? (onBehalf ? asked : forbid('You can only create this record for yourself.')) : (asked ?? (def.owner === 'required' ? u.employee_id : null));
      if (def.owner === 'required' && !employeeId) bad(`${def.ownerLabel ?? 'Employee'} is required.`);
      if (employeeId) {
        emp = empRow(employeeId);
        if (!emp || (emp.id !== u.employee_id && !canSeeEmployee(u, emp.id))) bad('Employee not found.');
        if (u.role === 'manager' && !def.anyOwner && emp!.branch_id !== u.branch_id) forbid('This employee is outside your authorised branch.');
        if (emp!.status === 'exited' && def.name !== 'hr-letters') bad('This employee has exited the organisation.');
      }
    }
    let branchId: string | null = emp?.branch_id ?? null;
    if (!emp && (def.branchField || def.owner === 'optional')) {
      const asked = typeof req.body?.branch_id === 'string' && req.body.branch_id ? req.body.branch_id : null;
      branchId = isGlobal(u) ? asked : u.branch_id;
      if (branchId && !get('SELECT id FROM branches WHERE id = ? AND active = 1', branchId)) bad('Branch not found.');
    }
    const out = tx(() => {
      const rec = { id: '', branch_id: branchId, employee_id: employeeId, status: def.initial ?? null, data, created_by: u.id } as unknown as Rec;
      hooks.beforeCreate?.({ u, def, rec, emp, payload: req.body ?? {} });
      rec.data.history = [{ at: now(), by: u.name, action: 'Created', to: rec.status }];
      const saved = insertRecord(def, rec as any);
      hooks.afterSave?.({ u, def, rec: saved, emp, payload: req.body ?? {} });
      const { history: _h, ...loggable } = saved.data;
      for (const f of def.fields) if (f.type === 'image' && loggable[f.key]) loggable[f.key] = '[image]';
      audit(u, 'CREATE', def.name, saved.id, loggable, { branch: branchId, ip: req.ip });
      if (hasApproval(def)) {
        const first = def.transitions!.find((t) => t.noSelf && t.from.includes(def.initial!));
        notifyApprovers(def.module, branchId, u.id, `${def.singular} awaiting approval`, `${emp?.name ?? u.name} · ${def.singular}`, link, first?.roles, employeeId);
      } else if (employeeId && employeeId !== u.employee_id) notifyEmployee(employeeId, `New ${def.singular.toLowerCase()}`, `${u.name} added a ${def.singular.toLowerCase()} for you.`, link);
      return saved;
    });
    res.status(201).json(serializer(u, def)(out));
  }));

  engineRouter.patch(`${base}/:id`, h((req, res) => {
    const u = req.user;
    const rec = load(req);
    if (!canEdit(u, def, rec)) forbid(hasApproval(def) ? 'Only the requester can edit this record, and only while it is still pending.' : undefined);
    const patch = validate(def.fields, req.body?.data ?? {}, true);
    const out = tx(() => {
      const before = { ...rec.data };
      Object.assign(rec.data, patch);
      // full required-field validation on the merged record
      for (const f of def.fields) if (f.required && !f.computed && (rec.data[f.key] === null || rec.data[f.key] === undefined || rec.data[f.key] === '')) bad(`${f.label} is required.`);
      if (def.branchField && !def.owner && isGlobal(u) && 'branch_id' in (req.body ?? {})) {
        const b = req.body.branch_id || null;
        if (b && !get('SELECT id FROM branches WHERE id = ?', b)) bad('Branch not found.');
        rec.branch_id = b;
      }
      const emp = empRow(rec.employee_id);
      hooks.beforeUpdate?.({ u, def, rec, emp, payload: req.body ?? {} });
      if (def.name === 'leave-requests') prepareLeave(emp!, rec.data, rec.id);
      else hooks.beforeCreate && !['loans', 'resignations', 'hr-letters', 'gate-passes', 'feedback-360', 'promotions'].includes(def.name) && hooks.beforeCreate({ u, def, rec, emp, payload: req.body ?? {} });
      const changed = Object.keys(patch).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(rec.data[k]));
      (rec.data.history ??= []).push({ at: now(), by: u.name, action: 'Edited', fields: changed });
      save(rec);
      hooks.afterSave?.({ u, def, rec, emp, payload: req.body ?? {} });
      audit(u, 'UPDATE', def.name, rec.id, { changed: Object.fromEntries(changed.map((k) => [k, def.fields.find((f) => f.key === k)?.type === 'image' ? '[image]' : { from: before[k], to: rec.data[k] }])) }, { branch: rec.branch_id, ip: req.ip });
      return rec;
    });
    res.json(serializer(u, def)(getRec(def.name, out.id)!));
  }));

  engineRouter.delete(`${base}/:id`, h((req, res) => {
    const rec = load(req);
    if (!canDelete(req.user, def, rec)) forbid(hasApproval(def) ? 'Records in an approval workflow can only be withdrawn by the requester while pending.' : undefined);
    if (def.name === 'hr-letters' && rec.data.template_key && rec.status !== 'draft') bad('Only draft letters can be deleted. Cancel an issued letter instead; its record is kept.');
    tx(() => {
      run('DELETE FROM records WHERE id = ?', rec.id);
      const { history: _h, ...snapshot } = rec.data;
      for (const f of def.fields) if (f.type === 'image' && snapshot[f.key]) snapshot[f.key] = '[image]';
      audit(req.user, 'DELETE', def.name, rec.id, { status: rec.status, employee_id: rec.employee_id, snapshot }, { branch: rec.branch_id, ip: req.ip });
    });
    res.json({ ok: true });
  }));

  engineRouter.post(`${base}/:id/transition`, h((req, res) => {
    const u = req.user;
    const rec = load(req);
    const t = def.transitions?.find((x) => x.key === req.body?.action);
    if (!t) bad('Unknown action.');
    if (!t!.from.includes(rec.status)) throw new HttpError(409, `This ${def.singular.toLowerCase()} is “${rec.status}” — “${t!.label}” is not allowed from that state.`);
    const access = transitionAccess(u, def, rec, t!);
    if (access === 'self') {
      audit(u, 'SELF_APPROVAL_BLOCKED', def.name, rec.id, { action: t!.key }, { branch: rec.branch_id, ip: req.ip });
      forbid(SELF_APPROVAL);
    }
    if (access !== 'ok') forbid(`You are not authorised to “${t!.label.toLowerCase()}” this ${def.singular.toLowerCase()}.`);
    const payload = req.body?.data ?? {};
    const extra = validate(t!.fields ?? [], payload, false);
    const out = tx(() => {
      const from = rec.status;
      const emp = empRow(rec.employee_id);
      if (t!.assign) {
        const target = empRow(String(req.body?.employee_id ?? ''));
        if (!target || target.status === 'exited') bad('Select an active employee.');
        if (u.role === 'manager' && target!.branch_id !== u.branch_id) forbid('This employee is outside your authorised branch.');
        rec.employee_id = target!.id;
        (rec.data.custody ??= []).push({ employee: target!.name, code: target!.code, from: now(), by: u.name });
      }
      Object.assign(rec.data, extra);
      hooks.beforeTransition?.({ u, def, rec, emp, t, payload, from });
      if (t!.unassign) {
        const last = (rec.data.custody ?? []).at(-1);
        if (last && !last.to) { last.to = now(); last.returned_to = u.name; last.condition = extra.condition ?? extra.return_condition ?? null; }
        rec.employee_id = null;
      }
      rec.status = t!.to;
      (rec.data.history ??= []).push({ at: now(), by: u.name, role: u.role, action: t!.label, from, to: t!.to, remarks: extra.decision_remarks ?? null });
      save(rec);
      audit(u, `TRANSITION_${t!.key.toUpperCase()}`, def.name, rec.id, { from, to: t!.to, ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v != null)) }, { branch: rec.branch_id, ip: req.ip });
      const subject = rec.employee_id ?? emp?.id ?? null;
      if (subject && subject !== u.employee_id) notifyEmployee(subject, `${def.singular}: ${t!.to.replace(/_/g, ' ')}`, `${u.name} — ${t!.label}`, link);
      if (isOwner(u, rec) && ['return', 'submit'].includes(t!.key)) notifyApprovers(def.module, rec.branch_id, u.id, `${def.singular}: ${t!.to}`, `${u.name} — ${t!.label}`, link, undefined, rec.employee_id);
      return rec;
    });
    res.json(serializer(u, def)(getRec(def.name, out.id)!));
  }));

  if (def.comments) {
    engineRouter.post(`${base}/:id/comments`, h((req, res) => {
      const rec = load(req);
      const text = str(req.body?.text, 2000);
      if (!text) bad('Write a comment first.');
      (rec.data.comments ??= []).push({ at: now(), by: req.user.name, role: req.user.role, text });
      save(rec);
      audit(req.user, 'COMMENT', def.name, rec.id, {}, { branch: rec.branch_id });
      if (rec.employee_id !== req.user.employee_id) notifyEmployee(rec.employee_id, `New reply on your ${def.singular.toLowerCase()}`, text.slice(0, 80), link);
      res.json(serializer(req.user, def)(rec));
    }));
  }
}

// Exit clearance: each department signs off its own line; the exiting employee can never sign their own clearance.
engineRouter.post('/resignations/:id/clearance', h((req, res) => {
  const u = req.user;
  const def = COLLECTIONS.find((c) => c.name === 'resignations')!;
  const rec = getRec('resignations', String(req.params.id));
  if (!rec || !canSee(u, def, rec)) notFound();
  if (rec!.status !== 'accepted') bad('Clearance can only be updated for accepted resignations.');
  if (isOwner(u, rec!)) forbid(SELF_APPROVAL);
  const item = (rec!.data.clearance ?? []).find((c: Row) => c.key === req.body?.key);
  if (!item) bad('Unknown clearance item.');
  const allowed: Row = { manager: ['manager', 'hr', 'super_admin'], it: ['hr', 'super_admin'], admin: ['hr', 'super_admin'], finance: ['finance', 'super_admin'], hr: ['hr', 'super_admin'] };
  if (!allowed[item.key].includes(u.role) || !inActScope(u, rec!)) forbid('Your role cannot sign off this clearance line.');
  item.done = !!req.body?.done;
  item.by = item.done ? u.name : null;
  item.at = item.done ? now() : null;
  save(rec!);
  audit(u, 'EXIT_CLEARANCE', 'resignations', rec!.id, { key: item.key, done: item.done }, { branch: rec!.branch_id });
  res.json(serializer(u, def)(rec!));
}));

/** Items the user is authorised to approve right now (never includes their own requests). */
export function pendingApprovals(u: SessionUser): { collection: string; label: string; count: number; link: string }[] {
  const out: { collection: string; label: string; count: number; link: string }[] = [];
  for (const def of COLLECTIONS) {
    if (!hasApproval(def) || !can(u, def.module, 'approve')) continue;
    const ts = def.transitions!.filter((t) => t.noSelf);
    const payable = ts.some((t) => t.key === 'pay' || t.key === 'disburse');
    const states = [...new Set(ts.flatMap((t) => t.from))].filter((s) => ['pending', 'submitted', 'returned'].includes(s) || (s === 'approved' && payable));
    if (!states.length) continue;
    const count = all(`SELECT * FROM records WHERE collection = ? AND status IN (${states.map(() => '?').join(',')})`, def.name, ...states)
      .map((r) => parse(r)!).filter((r) => canSee(u, def, r) && ts.some((t) => transitionAccess(u, def, r, t) === 'ok')).length;
    if (count) out.push({ collection: def.name, label: def.label, count, link: LINK[def.module] ?? '/' });
  }
  return out;
}
