// Electrical Tools Lab & Calibration Store.
// Tools stay in the existing 'lab-tools' records (calibrations and maintenance in 'lab-calibrations' / 'lab-maintenance'),
// so the earlier generic screens and actions keep working on the same rows. Custody history and physical audits have
// their own tables (migration 11). Tool movements go through the existing Staff Movement & Gate Pass records and
// workflow (approve → depart → return → verify); nothing here is a second gate pass system.
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, tx, getSetting, setSetting } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, can, need, isGlobal, restrictedBranches, scopedEmployee, audit, ist, isDate, isTime, str, notifyApprovers, notifyEmployee } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { getRec, insertRecord } from './engine.ts';
import { COLLECTION_MAP } from '../shared/collections.ts';
import { files } from './files.ts';
import { checkTool, calibrationState, lastCalibration, assertIssuable, activeCustody, openCustody, closeCustody } from './toolsShared.ts';

export const toolsLabRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

type Rec = Row & { data: Row };
const MOD = 'tools_lab';
const CONDITIONS = ['New', 'Good', 'Fair', 'Needs calibration', 'Damaged'];
const RETURN_CONDITIONS: Record<string, string> = { Good: 'available', 'Needs calibration': 'under_calibration', Damaged: 'damaged' };
const DEFAULT_CATEGORIES = ['Multimeter', 'Clamp Meter', 'Insulation Tester', 'Earth Resistance Tester', 'Power Quality Analyser', 'Relay Test Kit', 'Hand Tools', 'Safety Equipment', 'Other'];
/** gate pass states in which the tools are (or are about to be) outside the premises */
const OPEN_PASS = ['pending', 'approved', 'out', 'returned'];

const save = (r: Rec) => run('UPDATE records SET branch_id = ?, employee_id = ?, status = ?, data = ?, updated_at = ? WHERE id = ?', r.branch_id, r.employee_id, r.status, JSON.stringify(r.data), now(), r.id);
const recRows = (collection: string, where = '', ...p: (string | null)[]): Rec[] =>
  all(`SELECT * FROM records WHERE collection = ? ${where} ORDER BY created_at DESC`, collection, ...p).map((r) => ({ ...r, data: JSON.parse(r.data) }));
const pushHist = (r: Rec, u: SessionUser, action: string, extra: Row = {}) => { (r.data.history ??= []).push({ at: now(), by: u.name, role: u.role, action, ...extra }); };
const empName = (id: string | null | undefined): Row | undefined => (id ? get('SELECT id, code, name, branch_id, status FROM employees WHERE id = ?', id) : undefined);

// ───────── scope ─────────
/** May the user see this tool? Company-wide roles see all (a branch-restricted user its branches); a manager sees the
 *  tools of their branch; anyone else sees only tools in their own custody. */
function toolVisible(u: SessionUser, r: Row | undefined): boolean {
  if (!r || !can(u, MOD, 'view')) return false;
  if (r.employee_id && r.employee_id === u.employee_id) return true;
  if (isGlobal(u)) return true;
  const rb = restrictedBranches(u);
  if (rb) return !!r.branch_id && rb.includes(r.branch_id);
  if (u.role === 'manager') return !!r.branch_id && r.branch_id === u.branch_id;
  return false;
}
/** Lab in-charge rights: Super Administrator anywhere (within any branch restriction), a Manager within their own branch. */
function mayManage(u: SessionUser, r?: Row | null): boolean {
  if (!can(u, MOD, 'create') && !can(u, MOD, 'edit')) return false;
  if (u.role === 'super_admin') return !r || !restrictedBranches(u) || (!!r.branch_id && restrictedBranches(u)!.includes(r.branch_id));
  if (u.role === 'manager') return !r || (!!r.branch_id && r.branch_id === u.branch_id);
  return false;
}
function manage(u: SessionUser, r?: Row | null): void {
  if (!mayManage(u, r)) forbid(r && ['super_admin', 'manager'].includes(u.role) ? 'This tool is outside your authorised branch.' : 'Only the lab in-charge (Manager) or the Super Administrator can change tools.');
}
function loadTool(u: SessionUser, id: string): Rec {
  need(u, MOD, 'view');
  const r = getRec('lab-tools', id) as Rec | undefined;
  if (!toolVisible(u, r)) notFound('Tool not found');
  return r!;
}
const seesValuation = (u: SessionUser) => ['super_admin', 'manager', 'finance', 'hr'].includes(u.role) && can(u, MOD, 'view');
const branchSql = (u: SessionUser, b: unknown): { sql: string; p: string[] } => {
  if (isGlobal(u)) return typeof b === 'string' && b && b !== 'all' ? { sql: 'AND branch_id = ?', p: [b] } : { sql: '', p: [] };
  const rb = restrictedBranches(u);
  if (rb) return { sql: 'AND branch_id IN (SELECT value FROM json_each(?))', p: [JSON.stringify(rb)] };
  if (u.role === 'manager') return { sql: 'AND branch_id = ?', p: [u.branch_id ?? '-'] };
  return { sql: 'AND employee_id = ?', p: [u.employee_id ?? '-'] };
};
const visibleTools = (u: SessionUser, branch?: unknown): Rec[] => { const b = branchSql(u, branch); return recRows('lab-tools', b.sql, ...b.p).filter((r) => toolVisible(u, r)); };
const page = (q: Row) => ({ page: Math.max(1, Number(q.page) || 1), size: Math.min(200, Math.max(1, Number(q.size) || 25)) });
const paged = <T,>(rows: T[], q: Row) => { const { page: p, size } = page(q); return { rows: rows.slice((p - 1) * size, p * size), total: rows.length, page: p, size }; };

// ───────── derived tool view ─────────
const categories = (): string[] => getSetting<string[]>('tool_categories', DEFAULT_CATEGORIES);
const plusDays = (date: string, n: number) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
function maintenanceDue(tool: Rec, logs: Row[]): string | null {
  const mine = logs.filter((l) => l.data.tool_id === tool.id && l.data.next_due).sort((a, b) => String(a.data.date).localeCompare(String(b.data.date)));
  return mine.at(-1)?.data.next_due ?? tool.data.next_maintenance ?? null;
}
function depreciation(): { method: 'slm'; rate_pct: number } | null {
  const d = getSetting<Row | null>('tool_depreciation', null);
  return d && d.method === 'slm' && Number(d.rate_pct) > 0 && Number(d.rate_pct) <= 100 ? { method: 'slm', rate_pct: Number(d.rate_pct) } : null;
}
function bookValue(t: Row, dep: { rate_pct: number } | null, today: string): number | null {
  if (!dep || !(Number(t.purchase_value) > 0) || !isDate(t.purchase_date)) return null;
  const years = Math.max(0, (Date.parse(today) - Date.parse(t.purchase_date)) / (365.25 * 864e5));
  return Math.round(Math.max(0, Number(t.purchase_value) * (1 - (dep.rate_pct / 100) * years)) * 100) / 100;
}
function toolView(u: SessionUser, t: Rec, ctx: { logs: Row[]; today: string }): Row {
  const cus = activeCustody(t.id);
  const holder = empName(cus?.employee_id ?? t.employee_id);
  const mdue = maintenanceDue(t, ctx.logs);
  const val = seesValuation(u);
  return {
    id: t.id, branch_id: t.branch_id, status: t.status, employee_id: t.employee_id, created_at: t.created_at, updated_at: t.updated_at,
    ...t.data, history: undefined, custody: undefined,
    purchase_value: val ? t.data.purchase_value ?? null : undefined, current_value: val ? t.data.current_value ?? null : undefined,
    custodian: holder ? { id: holder.id, code: holder.code, name: holder.name } : null,
    active_custody: cus ? { id: cus.id, site: cus.site, issued_at: cus.issued_at, expected_return: cus.expected_return, acknowledged_at: cus.acknowledged_at, overdue: !!cus.expected_return && cus.expected_return < ctx.today } : null,
    calibration_state: calibrationState(t.data, ctx.today), maintenance_due: mdue, maintenance_state: !mdue ? null : mdue < ctx.today ? 'overdue' : mdue <= plusDays(ctx.today, 7) ? 'due_soon' : 'ok',
    can_manage: mayManage(u, t),
  };
}

// ───────── tool master ─────────
const toolFields = (b: Row, existing?: Row): Row => {
  const v = (k: string, n = 160) => (k in b ? str(b[k], n) || null : existing?.[k] ?? null);
  const num = (k: string) => {
    if (!(k in b)) return existing?.[k] ?? null;
    if (b[k] === '' || b[k] == null) return null;
    const x = Number(b[k]);
    if (!Number.isFinite(x) || x < 0 || x > 1e9) bad('Values must be a positive amount.');
    return Math.round(x * 100) / 100;
  };
  const date = (k: string, label: string) => { const x = v(k, 10); if (x && !isDate(x)) bad(`${label} is not a valid date.`); return x; };
  const d: Row = {
    name: v('name'), tool_id: (v('tool_id', 40) ?? '').toUpperCase() || null, category: v('category', 60), brand: v('brand', 80), model: v('model', 80), make: v('make', 120),
    serial_no: v('serial_no', 60), range: v('range', 120), description: v('description', 1000), location: v('location', 120), supplier: v('supplier', 120),
    purchase_date: date('purchase_date', 'Purchase date'), purchase_value: num('purchase_value'), current_value: num('current_value'),
    condition: v('condition', 30), calibration_required: 'calibration_required' in b ? !!b.calibration_required : existing?.calibration_required ?? false,
    calibration_due: date('calibration_due', 'Calibration due date'), next_maintenance: date('next_maintenance', 'Next maintenance date'),
  };
  if (!d.name || d.name.length < 2) bad('Tool name is required.');
  if (!d.tool_id || !/^[A-Z0-9][A-Z0-9\-\/]{1,39}$/.test(d.tool_id)) bad('Tool ID is required (letters, digits, - or /).');
  if (d.condition && !CONDITIONS.includes(d.condition)) bad('Select a valid condition.');
  if (d.category && !categories().includes(d.category)) bad(`Category "${d.category}" is not in the category list. Add it under Categories first.`);
  if (d.purchase_date && d.purchase_date > ist().date) bad('Purchase date cannot be in the future.');
  if (!d.make && (d.brand || d.model)) d.make = [d.brand, d.model].filter(Boolean).join(' ');
  return d;
};

toolsLabRouter.get('/tools-lab/summary', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const today = ist().date;
  const tools = visibleTools(u, req.query.branch);
  const ids = new Set(tools.map((t) => t.id));
  const logs = recRows('lab-maintenance').filter((l) => ids.has(l.data.tool_id));
  const views = tools.map((t) => toolView(u, t, { logs, today }));
  const by = (s: string) => tools.filter((t) => t.status === s).length;
  const cus = all("SELECT * FROM tool_custody WHERE status = 'active'").filter((c) => ids.has(c.tool_id));
  const pick = (v: Row) => ({ id: v.id, tool_id: v.tool_id, name: v.name, status: v.status, calibration_due: v.calibration_due, maintenance_due: v.maintenance_due, custodian: v.custodian?.name ?? null });
  const repairs = logs.filter((l) => l.data.repair_status === 'Open').map((l) => ({ id: l.id, tool_id: l.data.tool_id, tool: tools.find((t) => t.id === l.data.tool_id)?.data.tool_id, date: l.data.date, type: l.data.type, description: l.data.description }));
  const live = views.filter((v) => v.status !== 'retired');
  res.json({
    today, total: tools.length, by_status: { available: by('available'), issued: by('issued'), under_calibration: by('under_calibration'), under_maintenance: by('under_maintenance'), damaged: by('damaged'), missing: by('missing'), retired: by('retired') },
    alerts: {
      calibration_overdue: live.filter((v) => v.calibration_state === 'overdue').map(pick),
      calibration_due_soon: live.filter((v) => v.calibration_state === 'due_soon').map(pick),
      calibration_not_scheduled: live.filter((v) => v.calibration_state === 'not_scheduled').map(pick),
      maintenance_due: live.filter((v) => v.maintenance_state === 'overdue' || v.maintenance_state === 'due_soon').map(pick),
      repair_pending: repairs,
      custody_overdue: cus.filter((c) => c.expected_return && c.expected_return < today).map((c) => ({ id: c.id, tool_id: tools.find((t) => t.id === c.tool_id)?.data.tool_id, employee: empName(c.employee_id)?.name, expected_return: c.expected_return })),
      unacknowledged: cus.filter((c) => !c.acknowledged_at).length,
    },
    active_custody: cus.length, can_manage: mayManage(u), sees_valuation: seesValuation(u), categories: categories(),
  });
}));

toolsLabRouter.get('/tools-lab/tools', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const today = ist().date;
  const q = str(req.query.q, 80).toLowerCase();
  const tools = visibleTools(u, req.query.branch);
  const logs = recRows('lab-maintenance');
  let rows = tools.map((t) => toolView(u, t, { logs, today }));
  if (q) rows = rows.filter((r) => [r.tool_id, r.name, r.serial_no, r.brand, r.model, r.make, r.category, r.location, r.custodian?.name].some((x) => String(x ?? '').toLowerCase().includes(q)));
  if (typeof req.query.status === 'string' && req.query.status) rows = rows.filter((r) => r.status === req.query.status);
  if (typeof req.query.category === 'string' && req.query.category) rows = rows.filter((r) => r.category === req.query.category);
  if (req.query.alert === 'calibration') rows = rows.filter((r) => ['overdue', 'due_soon', 'not_scheduled'].includes(r.calibration_state));
  rows.sort((a, b) => String(a.tool_id).localeCompare(String(b.tool_id)));
  res.json(paged(rows, req.query));
}));

toolsLabRouter.post('/tools-lab/tools', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'create');
  manage(u);
  const b = req.body ?? {};
  const data = toolFields(b);
  let branchId: string | null = u.role === 'manager' ? u.branch_id : str(b.branch_id) || null;
  if (u.role !== 'manager' && restrictedBranches(u) && (!branchId || !restrictedBranches(u)!.includes(branchId))) bad('Select one of your authorised branches.');
  if (branchId && !get('SELECT id FROM branches WHERE id = ? AND active = 1', branchId)) bad('Branch not found.');
  const out = tx(() => {
    checkTool({ data });
    data.history = [{ at: now(), by: u.name, role: u.role, action: 'Registered', to: 'available' }];
    const rec = insertRecord(COLLECTION_MAP['lab-tools'], { branch_id: branchId, employee_id: null, status: 'available', data, created_by: u.id });
    audit(u, 'TOOL_REGISTERED', 'lab-tools', rec.id, { tool_id: data.tool_id, serial_no: data.serial_no, asset_id: data.asset_id }, { branch: branchId, ip: req.ip });
    return rec as Rec;
  });
  res.status(201).json({ ...toolView(u, out, { logs: [], today: ist().date }), linked_asset: out.data.asset_id ? getRec('assets', out.data.asset_id)?.data.tag ?? null : null });
}));

toolsLabRouter.put('/tools-lab/tools/:id', h((req, res) => {
  const u = req.user;
  const t = loadTool(u, String(req.params.id));
  manage(u, t);
  const before = { ...t.data };
  const next = toolFields(req.body ?? {}, t.data);
  const out = tx(() => {
    Object.assign(t.data, next);
    checkTool(t);
    if (t.data.calibration_due !== before.calibration_due && !str(req.body?.reason)) bad('Give a reason when changing the calibration due date by hand (normally it comes from a calibration certificate).');
    const changed = Object.keys(next).concat('asset_id').filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(t.data[k] ?? null));
    if (u.role === 'super_admin' && 'branch_id' in (req.body ?? {})) {
      const b = str(req.body.branch_id) || null;
      if (b && !get('SELECT id FROM branches WHERE id = ?', b)) bad('Branch not found.');
      if (b !== t.branch_id) { t.branch_id = b; changed.push('branch'); }
    }
    pushHist(t, u, 'Edited', { fields: changed, reason: str(req.body?.reason, 300) || null });
    save(t);
    audit(u, 'TOOL_UPDATED', 'lab-tools', t.id, { changed: Object.fromEntries(changed.filter((k) => k !== 'branch').map((k) => [k, { from: before[k] ?? null, to: t.data[k] ?? null }])) }, { branch: t.branch_id, ip: req.ip });
    return t;
  });
  res.json(toolView(u, out, { logs: recRows('lab-maintenance'), today: ist().date }));
}));

/** Tool with its full history: record actions, custody, calibrations, maintenance, gate passes and physical audits. */
toolsLabRouter.get('/tools-lab/tools/:id', h((req, res) => {
  const u = req.user;
  const t = loadTool(u, String(req.params.id));
  const logs = recRows('lab-maintenance').filter((l) => l.data.tool_id === t.id);
  const custody = all('SELECT * FROM tool_custody WHERE tool_id = ? ORDER BY issued_at DESC, rowid DESC', t.id).map((c) => ({ ...c, employee: empName(c.employee_id)?.name ?? null, employee_code: empName(c.employee_id)?.code ?? null, transferred_to_name: empName(c.transferred_to)?.name ?? null }));
  const passes = recRows('gate-passes').filter((g) => (g.data.tool_items ?? []).some((i: Row) => i.tool_id === t.id))
    .map((g) => ({ id: g.id, pass_no: g.data.pass_no, status: g.status, date: g.data.date, destination: g.data.destination, employee: empName(g.employee_id)?.name ?? null }));
  const audits = all('SELECT id, audit_date, audited_by_name, items FROM tool_audits ORDER BY audit_date DESC')
    .map((a): Row => ({ id: a.id, audit_date: a.audit_date, audited_by_name: a.audited_by_name, item: (JSON.parse(a.items) as Row[]).find((i) => i.tool_id === t.id) })).filter((a) => a.item);
  const linked = t.data.asset_id ? getRec('assets', t.data.asset_id) : undefined;
  res.json({
    tool: toolView(u, t, { logs, today: ist().date }), history: t.data.history ?? [], custody,
    calibrations: recRows('lab-calibrations').filter((c) => c.data.tool_id === t.id).map((c) => ({ id: c.id, ...c.data, certificate_file: c.data.certificate_file ? { name: c.data.certificate_file.name, size: c.data.certificate_file.size, at: c.data.certificate_file.at } : null })),
    maintenance: logs.map((l) => ({ id: l.id, ...l.data, history: undefined })), gate_passes: passes, audits,
    linked_asset: linked ? { id: linked.id, tag: linked.data.tag, asset_type: linked.data.asset_type, status: linked.status } : null,
  });
}));

toolsLabRouter.get('/tools-lab/categories', h((req, res) => { need(req.user, MOD, 'view'); res.json(categories()); }));
toolsLabRouter.put('/tools-lab/categories', h((req, res) => {
  const u = req.user;
  manage(u);
  const list = [...new Set((Array.isArray(req.body?.categories) ? req.body.categories : []).map((c: unknown) => str(c, 60)).filter(Boolean))] as string[];
  if (!list.length) bad('Keep at least one category.');
  if (list.length > 60) bad('At most 60 categories.');
  const inUse = [...new Set(recRows('lab-tools').map((t) => t.data.category).filter(Boolean))].filter((c) => !list.includes(c));
  if (inUse.length) bad(`Category in use by registered tools, so it cannot be removed: ${inUse.join(', ')}.`);
  const before = categories();
  setSetting('tool_categories', list);
  audit(u, 'TOOL_CATEGORIES_UPDATED', 'settings', 'tool_categories', { from: before, to: list }, { ip: req.ip });
  res.json(list);
}));

// ───────── custody & handover ─────────
/** a tool listed on a gate pass that is not yet closed is outside (or about to leave): custody must not change under it */
const openPassFor = (toolId: string): Rec | undefined => recRows('gate-passes').find((g) => OPEN_PASS.includes(g.status) && (g.data.tool_items ?? []).some((i: Row) => i.tool_id === toolId));
function custodyDates(b: Row): { issued_at: string; expected_return: string | null } {
  const issued_at = str(b.issue_date, 10) || ist().date;
  if (!isDate(issued_at) || issued_at > ist().date) bad('Issue date must be a valid date that is not in the future.');
  const expected_return = str(b.expected_return, 10) || null;
  if (expected_return && (!isDate(expected_return) || expected_return < issued_at)) bad('Expected return date must be on or after the issue date.');
  return { issued_at, expected_return };
}
function targetEmployee(u: SessionUser, id: unknown): Row {
  const e = scopedEmployee(u, str(id));
  if (e.status === 'exited') bad('This employee has exited the organisation.');
  return e;
}

toolsLabRouter.post('/tools-lab/tools/:id/issue', h((req, res) => {
  const u = req.user;
  const t = loadTool(u, String(req.params.id));
  manage(u, t);
  if (t.status !== 'available') throw new HttpError(409, `${t.data.tool_id} is “${t.status.replace(/_/g, ' ')}”, so it cannot be issued. Only available tools can be issued.`);
  assertIssuable(t);
  const e = targetEmployee(u, req.body?.employee_id);
  if (u.role === 'manager' && e.branch_id !== u.branch_id) forbid('This employee is outside your authorised branch.');
  const dates = custodyDates(req.body ?? {});
  const site = str(req.body?.site, 160) || null;
  const out = tx(() => {
    const cid = openCustody(u, t.id, e.id, { site, ...dates, remarks: str(req.body?.remarks, 300) || null });
    t.employee_id = e.id; t.status = 'issued';
    (t.data.custody ??= []).push({ employee: e.name, code: e.code, from: now(), by: u.name });
    pushHist(t, u, 'Issued to custodian', { from: 'available', to: 'issued', custodian: `${e.name} (${e.code})`, site });
    save(t);
    audit(u, 'TOOL_ISSUED', 'lab-tools', t.id, { tool_id: t.data.tool_id, employee: e.code, site, expected_return: dates.expected_return, custody: cid }, { branch: t.branch_id, ip: req.ip });
    return cid;
  });
  notifyEmployee(e.id, `Tool issued: ${t.data.tool_id}`, `${t.data.name} was issued to you by ${u.name}. Please acknowledge the handover in Electrical Tools Lab.`, '/tools-lab');
  res.status(201).json({ custody_id: out, tool: toolView(u, getRec('lab-tools', t.id) as Rec, { logs: [], today: ist().date }) });
}));

const loadCustody = (u: SessionUser, id: string): { c: Row; t: Rec } => {
  need(u, MOD, 'view');
  const c = get('SELECT * FROM tool_custody WHERE id = ?', id);
  if (!c) notFound('Custody record not found');
  const t = getRec('lab-tools', c!.tool_id) as Rec | undefined;
  if (!t || !(toolVisible(u, t) || c!.employee_id === u.employee_id)) notFound('Custody record not found');
  return { c: c!, t: t! };
};

toolsLabRouter.post('/tools-lab/custody/:id/acknowledge', h((req, res) => {
  const u = req.user;
  const { c, t } = loadCustody(u, String(req.params.id));
  if (c.employee_id !== u.employee_id) forbid('Only the custodian can acknowledge receiving this tool.');
  if (c.status !== 'active') bad('This custody record is closed.');
  if (c.acknowledged_at) bad('You have already acknowledged this handover.');
  const name = str(req.body?.name, 120);
  if (!name || name.toLowerCase() !== u.name.toLowerCase()) bad('Type your full name exactly as shown to acknowledge the handover.');
  tx(() => {
    run('UPDATE tool_custody SET acknowledged_at = ?, ack_name = ? WHERE id = ?', now(), name, c.id);
    pushHist(t, u, 'Handover acknowledged by custodian');
    save(t);
    audit(u, 'TOOL_HANDOVER_ACKNOWLEDGED', 'lab-tools', t.id, { tool_id: t.data.tool_id, custody: c.id }, { branch: t.branch_id, ip: req.ip });
  });
  res.json(get('SELECT * FROM tool_custody WHERE id = ?', c.id));
}));

toolsLabRouter.post('/tools-lab/custody/:id/transfer', h((req, res) => {
  const u = req.user;
  const { c, t } = loadCustody(u, String(req.params.id));
  manage(u, t);
  if (c.status !== 'active') bad('This custody record is already closed.');
  if (openPassFor(t.id)) bad(`${t.data.tool_id} is on an open gate pass. Close (verify) or cancel that pass before transferring custody.`);
  const e = targetEmployee(u, req.body?.employee_id);
  if (e.id === c.employee_id) bad('The tool is already with this employee.');
  if (u.role === 'manager' && e.branch_id !== u.branch_id) forbid('This employee is outside your authorised branch.');
  const dates = custodyDates({ issue_date: ist().date, expected_return: req.body?.expected_return });
  const site = str(req.body?.site, 160) || c.site || null;
  const remarks = str(req.body?.remarks, 300) || null;
  const prev = empName(c.employee_id);
  const cid = tx(() => {
    closeCustody(u, t.id, 'transferred', { transferred_to: e.id, remarks });
    const id = openCustody(u, t.id, e.id, { site, ...dates, remarks: `Transferred from ${prev?.name ?? 'previous custodian'}${remarks ? ': ' + remarks : ''}` });
    const last = (t.data.custody ?? []).at(-1);
    if (last && !last.to) { last.to = now(); last.returned_to = u.name; }
    (t.data.custody ??= []).push({ employee: e.name, code: e.code, from: now(), by: u.name });
    t.employee_id = e.id;
    pushHist(t, u, 'Custody transferred', { custodian: `${e.name} (${e.code})`, previous: prev ? `${prev.name} (${prev.code})` : null });
    save(t);
    audit(u, 'TOOL_CUSTODY_TRANSFERRED', 'lab-tools', t.id, { tool_id: t.data.tool_id, from: prev?.code, to: e.code, custody: id }, { branch: t.branch_id, ip: req.ip });
    return id;
  });
  notifyEmployee(e.id, `Tool transferred to you: ${t.data.tool_id}`, `${t.data.name} — please acknowledge the handover in Electrical Tools Lab.`, '/tools-lab');
  res.status(201).json({ custody_id: cid });
}));

toolsLabRouter.post('/tools-lab/custody/:id/return', h((req, res) => {
  const u = req.user;
  const { c, t } = loadCustody(u, String(req.params.id));
  manage(u, t);
  if (c.status !== 'active') bad('This custody record is already closed.');
  if (openPassFor(t.id)) bad(`${t.data.tool_id} is on an open gate pass. Verify the gate pass return before receiving the tool into the store.`);
  const condition = str(req.body?.condition, 30);
  const to = RETURN_CONDITIONS[condition];
  if (!to) bad('Record the condition on return: Good, Needs calibration or Damaged.');
  const returned_at = str(req.body?.return_date, 10) || ist().date;
  if (!isDate(returned_at) || returned_at > ist().date || returned_at < c.issued_at) bad('Return date must be between the issue date and today.');
  const remarks = str(req.body?.remarks, 300) || null;
  tx(() => {
    closeCustody(u, t.id, 'returned', { returned_at, condition, remarks });
    const last = (t.data.custody ?? []).at(-1);
    if (last && !last.to) { last.to = now(); last.returned_to = u.name; last.condition = condition; }
    const from = t.status;
    t.employee_id = null; t.status = to; t.data.condition = condition === 'Good' ? (t.data.condition === 'New' ? 'Good' : t.data.condition ?? 'Good') : condition;
    pushHist(t, u, 'Returned to store', { from, to, condition, remarks });
    save(t);
    audit(u, 'TOOL_RETURNED', 'lab-tools', t.id, { tool_id: t.data.tool_id, employee: empName(c.employee_id)?.code, condition, status: to }, { branch: t.branch_id, ip: req.ip });
  });
  res.json({ status: to });
}));

toolsLabRouter.get('/tools-lab/custody', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const today = ist().date;
  const tools = new Map(visibleTools(u, req.query.branch).map((t) => [t.id, t]));
  const status = req.query.status === 'all' ? null : typeof req.query.status === 'string' && req.query.status ? req.query.status : 'active';
  const mine = req.query.mine === '1';
  const q = str(req.query.q, 80).toLowerCase();
  let rows = all(`SELECT * FROM tool_custody ${status ? 'WHERE status = ?' : ''} ORDER BY issued_at DESC, rowid DESC`, ...(status ? [status] : []))
    .filter((c) => tools.has(c.tool_id) || c.employee_id === u.employee_id)
    .filter((c) => !mine || c.employee_id === u.employee_id)
    .map((c) => {
      const t = tools.get(c.tool_id) ?? (getRec('lab-tools', c.tool_id) as Rec);
      const e = empName(c.employee_id);
      return { ...c, site: c.site as string | null, tool_code: t?.data.tool_id, tool_name: t?.data.name, serial_no: t?.data.serial_no, employee: e?.name ?? null, employee_code: e?.code ?? null,
        transferred_to_name: empName(c.transferred_to)?.name ?? null, overdue: c.status === 'active' && !!c.expected_return && c.expected_return < today,
        is_mine: c.employee_id === u.employee_id, can_manage: !!t && mayManage(u, t) };
    });
  if (q) rows = rows.filter((r) => [r.tool_code, r.tool_name, r.employee, r.employee_code, r.site].some((x) => String(x ?? '').toLowerCase().includes(q)));
  res.json(paged(rows, req.query));
}));

// ───────── tool gate passes (existing Staff Movement & Gate Pass workflow) ─────────
toolsLabRouter.get('/tools-lab/gate-passes', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const scope = branchSql(u, req.query.branch);
  const rows = recRows('gate-passes', `AND json_extract(data, '$.tool_items') IS NOT NULL ${scope.sql}`, ...scope.p)
    .filter((g) => g.employee_id === u.employee_id || isGlobal(u) || (u.role === 'manager' && g.branch_id === u.branch_id) || (restrictedBranches(u)?.includes(g.branch_id) ?? false))
    .map((g) => {
      const e = empName(g.employee_id);
      // a tool that is no longer in this employee's custody while the pass is open is flagged for security
      const mismatch = OPEN_PASS.includes(g.status) ? (g.data.tool_items as Row[]).filter((i) => activeCustody(i.tool_id)?.employee_id !== g.employee_id).map((i) => i.tool_code) : [];
      return { id: g.id, pass_no: g.data.pass_no, status: g.status, employee_id: g.employee_id, employee: e?.name ?? null, employee_code: e?.code ?? null, branch_id: g.branch_id,
        destination: g.data.destination, address: g.data.address, date: g.data.date, expected_out: g.data.expected_out, expected_return: g.data.expected_return, purpose: g.data.purpose,
        tool_items: g.data.tool_items, approved_by: g.data.approved_by ?? null, out_at: g.data.out_at ?? null, returned_at: g.data.returned_at ?? null,
        verified_by: g.data.verified_by ?? null, verified_at: g.data.verified_at ?? null, custody_mismatch: mismatch, is_mine: g.employee_id === u.employee_id };
    });
  res.json(paged(rows, req.query));
}));

toolsLabRouter.post('/tools-lab/gate-passes', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  need(u, 'gate_pass', 'create');
  const b = req.body ?? {};
  const empId = str(b.employee_id) || u.employee_id;
  if (!empId) bad('Select the employee carrying the tools.');
  const e = empId === u.employee_id ? empName(empId)! : targetEmployee(u, empId);
  if (e.id !== u.employee_id && !mayManage(u, { branch_id: e.branch_id })) forbid('Only the lab in-charge can raise a tool gate pass for another employee.');
  const items = (Array.isArray(b.tools) ? b.tools : []).slice(0, 50);
  if (!items.length) bad('Select at least one tool in this employee’s custody.');
  const seen = new Set<string>();
  const toolItems = items.map((i: Row) => {
    const t = getRec('lab-tools', str(i.tool_id)) as Rec | undefined;
    if (!t) bad('Tool not found.');
    if (seen.has(t!.id)) bad(`${t!.data.tool_id} is listed twice.`);
    seen.add(t!.id);
    if (activeCustody(t!.id)?.employee_id !== e.id) bad(`${t!.data.tool_id} is not in ${e.name}’s custody. Issue it to them first.`);
    if (openPassFor(t!.id)) bad(`${t!.data.tool_id} is already on an open gate pass.`);
    const qty = i.quantity == null || i.quantity === '' ? 1 : Number(i.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) bad('Quantity must be a whole number from 1 to 99.');
    return { tool_id: t!.id, tool_code: t!.data.tool_id, name: t!.data.name, serial_no: t!.data.serial_no ?? null, quantity: qty };
  });
  const date = str(b.date, 10), out = str(b.expected_out, 5), back = str(b.expected_return, 5);
  if (!isDate(date) || date < ist().date) bad('Movement date must be today or later.');
  if (!isTime(out) || !isTime(back)) bad('Enter the expected out and return times.');
  if (back <= out) bad('Expected return must be after the expected out time.');
  const destination = str(b.destination, 160), purpose = str(b.purpose, 500);
  if (!destination) bad('Destination is required.');
  if (!purpose) bad('Purpose of the movement is required.');
  const rec = tx(() => {
    const seq = (get("SELECT count(*) c FROM records WHERE collection = 'gate-passes'")!.c as number) + 1;
    const data: Row = { visit_type: 'Tool Movement', destination, address: str(b.address, 300) || null, dest_lat: null, dest_lng: null, date, expected_out: out, expected_return: back, purpose,
      out_at: null, returned_at: null, verified_by: null, tool_items: toolItems, tools_summary: toolItems.map((i: Row) => `${i.tool_code}${i.quantity > 1 ? ' ×' + i.quantity : ''}`).join(', '),
      pass_no: `GP-${ist().date.replace(/-/g, '')}-${String(seq).padStart(4, '0')}`, raised_from: 'tools_lab',
      history: [{ at: now(), by: u.name, action: 'Created (tool movement)', to: 'pending' }] };
    const r = insertRecord(COLLECTION_MAP['gate-passes'], { branch_id: e.branch_id, employee_id: e.id, status: 'pending', data, created_by: u.id });
    audit(u, 'TOOL_GATE_PASS_CREATED', 'gate-passes', r.id, { pass_no: data.pass_no, employee: e.code, tools: data.tools_summary, destination }, { branch: e.branch_id, ip: req.ip });
    return r;
  });
  notifyApprovers('gate_pass', e.branch_id, u.id, 'Gate Pass awaiting approval', `${e.name} · tool movement ${rec.data.pass_no}`, '/gate-pass', ['manager', 'super_admin'], e.id);
  res.status(201).json({ id: rec.id, pass_no: rec.data.pass_no, status: rec.status });
}));

// ───────── calibration certificates ─────────
const CERT_MIME: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };
const loadCal = (u: SessionUser, id: string): { c: Rec; t: Rec } => {
  need(u, MOD, 'view');
  const c = getRec('lab-calibrations', id) as Rec | undefined;
  if (!c) notFound('Calibration record not found');
  const t = getRec('lab-tools', c!.data.tool_id) as Rec | undefined;
  if (!t || !toolVisible(u, t)) notFound('Calibration record not found');
  return { c: c!, t: t! };
};
toolsLabRouter.post('/tools-lab/calibrations/:id/certificate', h(async (req, res) => {
  const u = req.user;
  const { c, t } = loadCal(u, String(req.params.id));
  manage(u, t);
  const m = /^data:(application\/pdf|image\/png|image\/jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.data_url ?? ''));
  if (!m) bad('Attach the calibration certificate as a PDF, PNG or JPEG file.');
  const buf = Buffer.from(m![2], 'base64');
  if (buf.length > 3 * 1024 * 1024) bad('Certificate file must be smaller than 3 MB.');
  const key = `calibration/${c.id}-${Date.now()}.${CERT_MIME[m![1]]}`;
  await files().put(key, buf, m![1]);
  const prev = c.data.certificate_file ?? null;
  c.data.certificate_file = { key, name: str(req.body?.name, 120).replace(/[^\w.\- ]/g, '_') || `certificate.${CERT_MIME[m![1]]}`, mime: m![1], size: buf.length, at: now(), by: u.name };
  if (prev) (c.data.previous_files ??= []).push(prev);
  (c.data.history ??= []).push({ at: now(), by: u.name, action: prev ? 'Certificate file replaced' : 'Certificate file attached' });
  save(c);
  audit(u, 'CALIBRATION_CERTIFICATE_UPLOADED', 'lab-calibrations', c.id, { tool_id: t.data.tool_id, certificate_no: c.data.certificate_no, size: buf.length, replaced: !!prev }, { branch: t.branch_id, ip: req.ip });
  res.status(201).json({ certificate_file: { name: c.data.certificate_file.name, size: buf.length, at: c.data.certificate_file.at } });
}));
toolsLabRouter.get('/tools-lab/calibrations/:id/certificate', h(async (req, res) => {
  const u = req.user;
  const { c, t } = loadCal(u, String(req.params.id));
  if (!c.data.certificate_file) notFound('No certificate file is attached to this calibration record.');
  const f = await files().get(c.data.certificate_file.key);
  if (!f) notFound('The certificate file is missing from storage.');
  audit(u, 'CALIBRATION_CERTIFICATE_VIEWED', 'lab-calibrations', c.id, { tool_id: t.data.tool_id }, { branch: t.branch_id });
  res.setHeader('Content-Type', f!.mime);
  res.setHeader('Content-Disposition', `inline; filename="${String(c.data.certificate_file.name).replace(/[^\w.\-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f!.buf);
}));
toolsLabRouter.get('/tools-lab/calibrations', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const tools = new Map(visibleTools(u, req.query.branch).map((t) => [t.id, t]));
  const rows = recRows('lab-calibrations').filter((c) => tools.has(c.data.tool_id)).map((c) => {
    const t = tools.get(c.data.tool_id)!;
    return { id: c.id, ...c.data, history: undefined, previous_files: undefined, tool_code: t.data.tool_id, tool_name: t.data.name,
      certificate_file: c.data.certificate_file ? { name: c.data.certificate_file.name, size: c.data.certificate_file.size, at: c.data.certificate_file.at } : null,
      expired: !!c.data.certificate_expiry && c.data.certificate_expiry < ist().date, can_manage: mayManage(u, t) };
  });
  res.json(paged(rows, req.query));
}));
toolsLabRouter.get('/tools-lab/maintenance', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const tools = new Map(visibleTools(u, req.query.branch).map((t) => [t.id, t]));
  const rows = recRows('lab-maintenance').filter((l) => tools.has(l.data.tool_id)).map((l) => ({ id: l.id, ...l.data, history: undefined, tool_code: tools.get(l.data.tool_id)!.data.tool_id, tool_name: tools.get(l.data.tool_id)!.data.name, can_manage: mayManage(u, tools.get(l.data.tool_id)!) }));
  res.json(paged(rows, req.query));
}));
/** Close an open repair (sets repair status Closed and, when the tool was out of service, can put it back in service). */
toolsLabRouter.post('/tools-lab/maintenance/:id/close', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  const l = getRec('lab-maintenance', String(req.params.id)) as Rec | undefined;
  const t = l ? (getRec('lab-tools', l.data.tool_id) as Rec | undefined) : undefined;
  if (!l || !t || !toolVisible(u, t)) notFound('Maintenance record not found');
  manage(u, t!);
  if (l!.data.repair_status !== 'Open') bad('This repair is not open.');
  const condition = str(req.body?.condition_after, 30);
  if (!['Good', 'Fair', 'Needs calibration', 'Damaged'].includes(condition)) bad('Record the condition after the repair.');
  const cost = req.body?.cost == null || req.body.cost === '' ? l!.data.cost ?? null : Number(req.body.cost);
  if (cost != null && (!Number.isFinite(cost) || cost < 0)) bad('Repair cost must be a positive amount.');
  tx(() => {
    Object.assign(l!.data, { repair_status: 'Closed', condition_after: condition, cost, closed_at: now(), closed_by: u.name, closing_remarks: str(req.body?.remarks, 500) || null });
    (l!.data.history ??= []).push({ at: now(), by: u.name, action: 'Repair closed', condition });
    save(l!);
    t!.data.condition = condition;
    if (['under_maintenance', 'damaged'].includes(t!.status) && condition !== 'Damaged') {
      const from = t!.status;
      t!.status = condition === 'Needs calibration' ? 'under_calibration' : 'available';
      pushHist(t!, u, 'Back from repair', { from, to: t!.status, condition });
    } else pushHist(t!, u, 'Repair closed', { condition });
    save(t!);
    audit(u, 'TOOL_REPAIR_CLOSED', 'lab-maintenance', l!.id, { tool_id: t!.data.tool_id, condition, cost }, { branch: t!.branch_id, ip: req.ip });
  });
  res.json({ ok: true, tool_status: t!.status });
}));

// ───────── physical audit & valuation ─────────
const AUDIT_RESULTS = ['found', 'missing', 'damaged'];
toolsLabRouter.post('/tools-lab/audits', h((req, res) => {
  const u = req.user;
  manage(u);
  const b = req.body ?? {};
  const date = str(b.audit_date, 10) || ist().date;
  if (!isDate(date) || date > ist().date) bad('Audit date must be a valid date that is not in the future.');
  const branchId = u.role === 'manager' ? u.branch_id : str(b.branch_id) || null;
  if (branchId && !get('SELECT id FROM branches WHERE id = ?', branchId)) bad('Branch not found.');
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 2000);
  if (!items.length) bad('Record the result for at least one tool.');
  const seen = new Set<string>();
  const clean = items.map((i: Row) => {
    const t = getRec('lab-tools', str(i.tool_id)) as Rec | undefined;
    if (!t || !toolVisible(u, t)) notFound('Tool not found');
    if (!mayManage(u, t)) forbid(`${t!.data.tool_id} is outside your authorised branch.`);
    if (branchId && t!.branch_id !== branchId) bad(`${t!.data.tool_id} belongs to another branch than the one being audited.`);
    if (seen.has(t!.id)) bad(`${t!.data.tool_id} is listed twice.`);
    seen.add(t!.id);
    const result = str(i.result, 10);
    if (!AUDIT_RESULTS.includes(result)) bad(`Choose found, missing or damaged for ${t!.data.tool_id}.`);
    const condition = str(i.condition, 30) || null;
    if (condition && !CONDITIONS.includes(condition)) bad('Select a valid condition.');
    if (result === 'damaged' && !str(i.remarks)) bad(`Describe the damage found on ${t!.data.tool_id}.`);
    return { tool: t!, item: { tool_id: t!.id, tool_code: t!.data.tool_id, name: t!.data.name, status_before: t!.status, result, condition: result === 'damaged' ? 'Damaged' : condition, remarks: str(i.remarks, 300) || null,
      custodian: empName(activeCustody(t!.id)?.employee_id)?.name ?? null } };
  });
  const summary = { audited: clean.length, found: clean.filter((c: Row) => c.item.result === 'found').length, missing: clean.filter((c: Row) => c.item.result === 'missing').length, damaged: clean.filter((c: Row) => c.item.result === 'damaged').length };
  const id = uid('taud');
  tx(() => {
    for (const { tool: t, item } of clean as { tool: Rec; item: Row }[]) {
      const from = t.status;
      if (item.result === 'missing' && t.status !== 'missing' && t.status !== 'retired') t.status = 'missing';
      // a damaged tool that someone holds stays in their custody until it is returned; it is only marked damaged
      if (item.result === 'damaged' && ['available', 'under_calibration'].includes(t.status)) t.status = 'damaged';
      if (item.condition) t.data.condition = item.condition;
      t.data.last_audit = { audit_id: id, date, result: item.result, by: u.name };
      item.status_after = t.status;
      pushHist(t, u, `Physical audit: ${item.result}`, { from, to: t.status, audit: id, remarks: item.remarks });
      save(t);
    }
    run('INSERT INTO tool_audits (id, audit_date, branch_id, audited_by, audited_by_name, items, summary, remarks, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, date, branchId, u.id, u.name, JSON.stringify(clean.map((c: Row) => c.item)), JSON.stringify(summary), str(b.remarks, 1000) || null, now());
    audit(u, 'TOOL_LAB_AUDIT_RECORDED', 'tool_audits', id, { date, branch: branchId, ...summary }, { branch: branchId, ip: req.ip });
  });
  res.status(201).json({ id, summary });
}));
toolsLabRouter.get('/tools-lab/audits', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  if (u.role === 'employee') forbid('Lab audits are visible to the lab in-charge, HR, Finance and the Super Administrator.');
  const scope = branchSql(u, req.query.branch);
  const rows = all(`SELECT * FROM tool_audits WHERE 1=1 ${scope.sql.replace('employee_id', 'audited_by')} ORDER BY audit_date DESC, created_at DESC`, ...scope.p)
    .map((a) => ({ ...a, items: JSON.parse(a.items), summary: JSON.parse(a.summary) }));
  res.json(paged(rows, req.query));
}));

toolsLabRouter.get('/tools-lab/valuation', h((req, res) => {
  const u = req.user;
  if (!seesValuation(u)) forbid('Tool valuation is visible to the lab in-charge, HR, Finance and the Super Administrator.');
  const today = ist().date, dep = depreciation();
  const rows = visibleTools(u, req.query.branch).map((t) => ({ id: t.id, tool_id: t.data.tool_id, name: t.data.name, category: t.data.category ?? null, status: t.status, branch_id: t.branch_id,
    purchase_date: t.data.purchase_date ?? null, purchase_value: t.data.purchase_value ?? null, current_value: t.data.current_value ?? null, book_value: bookValue(t.data, dep, today) }));
  const sum = (k: 'purchase_value' | 'current_value' | 'book_value', live = true) => Math.round(rows.filter((r) => !live || r.status !== 'retired').reduce((s, r) => s + (Number(r[k]) || 0), 0) * 100) / 100;
  res.json({ rows, depreciation: dep, totals: { tools: rows.filter((r) => r.status !== 'retired').length, purchase_value: sum('purchase_value'), current_value: sum('current_value'), book_value: dep ? sum('book_value') : null,
    missing_value: Math.round(rows.filter((r) => r.status === 'missing').reduce((s, r) => s + (Number(r.current_value ?? r.purchase_value) || 0), 0) * 100) / 100,
    without_purchase_value: rows.filter((r) => r.status !== 'retired' && !(Number(r.purchase_value) > 0)).length },
    can_configure: u.role === 'super_admin' || u.role === 'finance' });
}));
toolsLabRouter.put('/tools-lab/settings/depreciation', h((req, res) => {
  const u = req.user;
  if (!(u.role === 'super_admin' || u.role === 'finance') || !can(u, MOD, 'view')) forbid('Only Finance or the Super Administrator can configure tool depreciation.');
  const before = depreciation();
  if (req.body?.method === 'none' || req.body?.rate_pct === null) { setSetting('tool_depreciation', null); audit(u, 'TOOL_DEPRECIATION_UPDATED', 'settings', 'tool_depreciation', { from: before, to: null }, { ip: req.ip }); res.json({ depreciation: null }); return; }
  const rate = Number(req.body?.rate_pct);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 100) bad('Depreciation rate must be between 0 and 100 % a year.');
  const next = { method: 'slm' as const, rate_pct: Math.round(rate * 100) / 100 };
  setSetting('tool_depreciation', next);
  audit(u, 'TOOL_DEPRECIATION_UPDATED', 'settings', 'tool_depreciation', { from: before, to: next }, { ip: req.ip });
  res.json({ depreciation: next });
}));

// ───────── CSV exports ─────────
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map((v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
toolsLabRouter.get('/tools-lab/export/:kind', h((req, res) => {
  const u = req.user;
  need(u, MOD, 'view');
  if (u.role === 'employee') forbid('Exports are available to the lab in-charge, HR, Finance and the Super Administrator.');
  const kind = String(req.params.kind);
  const tools = visibleTools(u, req.query.branch);
  const ids = new Map(tools.map((t) => [t.id, t]));
  const today = ist().date;
  let body: string;
  if (kind === 'inventory') {
    const logs = recRows('lab-maintenance');
    body = csv(['Tool ID', 'Name', 'Category', 'Brand', 'Model', 'Serial no.', 'Status', 'Condition', 'Location', 'Custodian', 'Calibration due', 'Calibration state', 'Maintenance due', 'Supplier', 'Linked asset'],
      tools.map((t) => { const v = toolView(u, t, { logs, today }); return [v.tool_id, v.name, v.category, v.brand, v.model ?? v.make, v.serial_no, v.status, v.condition, v.location, v.custodian?.name, v.calibration_due, v.calibration_state, v.maintenance_due, v.supplier, v.asset_id ? getRec('assets', v.asset_id)?.data.tag : '']; }));
  } else if (kind === 'custody') {
    body = csv(['Tool ID', 'Tool', 'Employee', 'Code', 'Site', 'Issued', 'Expected return', 'Acknowledged', 'Returned', 'Condition', 'Status', 'Issued by', 'Received by'],
      all('SELECT * FROM tool_custody ORDER BY issued_at DESC').filter((c) => ids.has(c.tool_id)).map((c) => { const e = empName(c.employee_id); const t = ids.get(c.tool_id)!; return [t.data.tool_id, t.data.name, e?.name, e?.code, c.site, c.issued_at, c.expected_return, c.acknowledged_at, c.returned_at, c.return_condition, c.status, c.issued_by, c.received_by]; }));
  } else if (kind === 'calibration') {
    body = csv(['Tool ID', 'Tool', 'Certificate no.', 'Agency', 'NABL no.', 'Calibrated on', 'Next due', 'Certificate expiry', 'Result', 'Certificate file'],
      recRows('lab-calibrations').filter((c) => ids.has(c.data.tool_id)).map((c) => [ids.get(c.data.tool_id)!.data.tool_id, ids.get(c.data.tool_id)!.data.name, c.data.certificate_no, c.data.agency, c.data.nabl_cert_no, c.data.calibrated_on, c.data.due_on, c.data.certificate_expiry, c.data.result, c.data.certificate_file ? 'Attached' : 'Not attached']));
  } else if (kind === 'valuation') {
    if (!seesValuation(u)) forbid();
    const dep = depreciation();
    body = csv(['Tool ID', 'Name', 'Category', 'Status', 'Purchase date', 'Purchase value', 'Current value', dep ? `Book value (SLM ${dep.rate_pct}%/yr)` : 'Book value (depreciation not configured)'],
      tools.map((t) => [t.data.tool_id, t.data.name, t.data.category, t.status, t.data.purchase_date, t.data.purchase_value, t.data.current_value, bookValue(t.data, dep, today)]));
  } else if (kind === 'audits') {
    body = csv(['Audit ID', 'Audit date', 'Audited by', 'Tool ID', 'Tool', 'Result', 'Condition', 'Status before', 'Status after', 'Remarks'],
      all('SELECT * FROM tool_audits ORDER BY audit_date DESC').flatMap((a) => (JSON.parse(a.items) as Row[]).filter((i) => ids.has(i.tool_id)).map((i) => [a.id, a.audit_date, a.audited_by_name, i.tool_code, i.name, i.result, i.condition, i.status_before, i.status_after, i.remarks])));
  } else { bad('Unknown export.'); return; }
  audit(u, 'TOOL_LAB_EXPORTED', 'lab-tools', null, { kind, rows: body.split('\n').length - 1 }, { ip: req.ip });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="tools-lab-${kind}-${today}.csv"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send('\ufeff' + body);
}));

/** Last-calibration lookup for the UI (shown beside the issue button). */
toolsLabRouter.get('/tools-lab/tools/:id/last-calibration', h((req, res) => { const t = loadTool(req.user, String(req.params.id)); res.json(lastCalibration(t.id)); }));
