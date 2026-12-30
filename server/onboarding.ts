// Employee Onboarding (Part 2, Module 7).
//   • Four-step registration (Personal & Contact → Role & Department → Bank & Statutory → Compensation) saved as a draft, resumable,
//     and turned into exactly one employee: a retry, double click or second tab returns the same employee.
//   • Ten workflow stages per joiner, Stage 03 (Documents) and Stage 06 (Final Review) enforced on the server from the
//     Onboarding Document Rules (server/docRules.ts), induction, a configurable checklist, final review and employee activation.
// A joiner registered here signs in for self-service onboarding only; full HRMS access and payroll start when HR approves the final review (activation).
// State lives in the existing lifecycle row (extras.onboarding) and the onboarding_registrations table; nothing is deleted.
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, tx, setSetting } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, can, need, audit, scopedEmployee, empScopeSql, empRow, ist, isDate, addDays, str, SELF_APPROVAL, notifyEmployee, seesSensitive } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { canSeeEmployee } from './privacy.ts';
import { docRules, ruleCounts, mandatoryDocs, docRuleHistory, saveDocRules, resetDocRules, mayEditDocRules } from './docRules.ts';
import { lifecycleView, createEmployee, extrasOf, saveExtras, DOC_TYPES, checklistTemplate, DEFAULT_CHECKLIST, checkBank } from './routes.ts';
import { getRec } from './engine.ts';
import { recs, salaryStructure } from './domain.ts';

export const onboardingRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

const PAN = /^[A-Z]{5}\d{4}[A-Z]$/, IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/, EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, MOBILE = /^[6-9]\d{9}$/;
export const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Contract', 'Intern'];
export const EMPLOYMENT_CATEGORIES = ['Staff', 'Technician / Field', 'Trainee', 'Management', 'Consultant'];
const ID_TYPES = ['Passport', 'Voter ID', 'Driving Licence', 'Other'];
const has = (u: SessionUser, ...roles: string[]) => [u.role, ...(u.roles ?? [])].some((r) => roles.includes(r));
const lifeModule = (u: SessionUser) => { if (!can(u, 'onboarding', 'view') && !can(u, 'provisioning', 'view')) forbid(); };
const registrar = (u: SessionUser) => { need(u, 'onboarding', 'create'); need(u, 'employees', 'create'); };
const editor = (u: SessionUser, e: Row) => { need(u, 'onboarding', 'edit'); if (e.id === u.employee_id) forbid(SELF_APPROVAL); };
const addMonths = (date: string, m: number): string => {
  const [y, mo, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, mo - 1 + m, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};
const latest = (xs: (string | null | undefined)[]): string | null => xs.filter(Boolean).sort().at(-1) ?? null;

// ───────── per-joiner workflow state (lifecycle.extras.onboarding) ─────────
function onbOf(employeeId: string): Row {
  const raw = JSON.parse(get('SELECT extras FROM lifecycle WHERE employee_id = ?', employeeId)?.extras || '{}');
  const o: Row = raw.onboarding ?? {};
  return { ...o, stages: o.stages ?? {}, final_review: { status: 'pending', history: [], ...(o.final_review ?? {}) } };
}
const saveOnb = (employeeId: string, o: Row) => saveExtras(employeeId, { onboarding: o });
const trainingItems = (employeeId: string): Row[] => {
  const raw = JSON.parse(get('SELECT extras FROM lifecycle WHERE employee_id = ?', employeeId)?.extras || '{}');
  return raw.probation?.training?.items ?? [];
};

const DOC_STATUS: Record<string, string> = { submitted: 'pending_verification', verified: 'verified', rejected: 'rejected' };
/** Every onboarding document rule with the joiner's current upload against it (Stage 03 / Stage 06 inputs). */
function documentState(l: Row): Row {
  const docs: Row[] = l.documents;
  const rows = docRules().map((r) => {
    const d = docs.find((x) => x.type === r.key);
    return { ...r, status: d ? DOC_STATUS[d.status] ?? 'pending_verification' : 'not_uploaded', document: d ?? null };
  });
  const mandatory = rows.filter((r) => r.enabled && r.required);
  const uploaded = mandatory.filter((r) => r.status === 'pending_verification' || r.status === 'verified');
  const verified = mandatory.filter((r) => r.status === 'verified');
  const missing = mandatory.filter((r) => r.status === 'not_uploaded' || r.status === 'rejected');
  return { rules: rows, counts: ruleCounts(), mandatory_total: mandatory.length, uploaded: uploaded.length, verified: verified.length, missing: missing.map((r) => ({ key: r.key, label: r.label, status: r.status })),
    unverified: mandatory.filter((r) => r.status !== 'verified').map((r) => ({ key: r.key, label: r.label, status: r.status })),
    other: docs.filter((d) => !rows.some((r) => r.key === d.type)) };
}

interface Check { key: string; label: string; ok: boolean; detail: string }
/** Final Review (Stage 06): every requirement with its exact reason. Approval is refused while any is not met. */
function finalChecks(l: Row, e: Row, ds: Row): Check[] {
  const prov: Row[] = l.provisioning ?? [];
  const pendingProv = prov.filter((p) => p.status === 'pending');
  const ms: Row[] = l.milestones, cl: Row[] = (l.checklist as Row[]).filter((c) => c.required !== false);
  const unacked = l.policies.filter((p: Row) => !p.ack).length;
  const bgvBad = (l.bgv as Row[]).filter((c) => c.status === 'discrepancy');
  return [
    { key: 'registration', label: 'Registration completed', ok: true, detail: 'Employee record exists.' },
    { key: 'docs_uploaded', label: 'Required documents uploaded', ok: ds.missing.length === 0,
      detail: ds.missing.length ? `${ds.missing.length} mandatory document(s) not uploaded or rejected: ${ds.missing.map((m: Row) => m.label).join(', ')}.` : `${ds.uploaded} of ${ds.mandatory_total} mandatory document(s) uploaded.` },
    { key: 'docs_verified', label: 'Mandatory documents verified', ok: ds.unverified.length === 0,
      detail: ds.unverified.length ? `Not verified: ${ds.unverified.map((m: Row) => m.label).join(', ')}.` : `${ds.verified} of ${ds.mandatory_total} verified.` },
    { key: 'department', label: 'Department assigned', ok: !!e.department, detail: e.department ? e.department : 'No department on the employee record.' },
    { key: 'branch', label: 'Branch assigned', ok: !!e.branch_id, detail: e.branch_id ? (get('SELECT name FROM branches WHERE id = ?', e.branch_id)?.name ?? e.branch_id) : 'No branch.' },
    { key: 'manager', label: 'Reporting manager assigned', ok: !!e.manager_id, detail: e.manager_id ? (empRow(e.manager_id)?.name ?? 'Assigned') : 'No reporting manager on the employee record.' },
    { key: 'assets', label: 'Required assets provisioned', ok: pendingProv.length === 0,
      detail: pendingProv.length ? `Pending issue: ${pendingProv.map((p) => p.label).join(', ')} (Provisioning & Probation).` : 'Every item is issued or marked not required.' },
    { key: 'induction', label: 'Induction completed', ok: ms.every((m) => m.done), detail: `${ms.filter((m) => m.done).length} of ${ms.length} induction topic(s) completed.` },
    { key: 'checklist', label: 'Required checklist completed', ok: cl.every((c) => c.done), detail: `${cl.filter((c) => c.done).length} of ${cl.length} required item(s) done.` },
    { key: 'joining_form', label: 'Joining form submitted', ok: !!l.form_submitted_at, detail: l.form_submitted_at ? 'Submitted.' : 'The employee joining form has not been submitted.' },
    { key: 'nominees', label: 'Nominee details complete', ok: !!l.nominees_ok, detail: l.nominees_ok ? 'Shares total 100%.' : 'At least one nominee with shares totalling 100% is required.' },
    { key: 'policies', label: 'Company policies acknowledged', ok: unacked === 0, detail: unacked ? `${unacked} policy acknowledgement(s) pending.` : 'All acknowledged.' },
    { key: 'bgv', label: 'No background-verification discrepancy', ok: bgvBad.length === 0, detail: bgvBad.length ? `Discrepancy: ${bgvBad.map((c) => c.label).join(', ')}.` : 'No discrepancy recorded.' },
  ];
}

const STAGE_LABELS: [string, string][] = [['registration', 'Registration'], ['document_collection', 'Document Collection'], ['document_verification', 'Document Verification'],
  ['induction', 'Induction'], ['department_assignment', 'Department Assignment'], ['asset_provisioning', 'Asset Provisioning'], ['training', 'Training'],
  ['checklist', 'Checklist Completion'], ['final_review', 'Final Review'], ['activation', 'Employee Activation']];

/** Full onboarding picture for one joiner: the existing lifecycle view plus document rules, ten stages and the final review. */
export function workflow(u: SessionUser, e: Row): Row {
  const l = lifecycleView(u, e);
  const o = onbOf(e.id);
  const reg = get('SELECT id, status, submitted_at, submitted_by, created_by_name FROM onboarding_registrations WHERE employee_id = ?', e.id);
  const ds = documentState(l);
  const checks = finalChecks(l, e, ds);
  const ok = (k: string) => checks.find((c) => c.key === k)!.ok;
  const done = l.onboarding_status === 'completed';
  const ms: Row[] = l.milestones, cl: Row[] = (l.checklist as Row[]).filter((c) => c.required !== false), prov: Row[] = l.provisioning ?? [];
  const training = trainingItems(e.id);
  const mandatoryDocsRows = ds.rules.filter((r: Row) => r.enabled && r.required);
  const verifiedDocs = mandatoryDocsRows.filter((r: Row) => r.status === 'verified').map((r: Row) => r.document);
  const s03 = o.stages.document_collection;
  const fr = o.final_review;
  const st: Record<string, Row> = {
    registration: { status: 'completed', completed_at: reg?.submitted_at ?? e.created_at, by: reg?.submitted_by ?? reg?.created_by_name ?? null, note: reg ? '4-step registration' : 'Employee record' },
    document_collection: s03?.status === 'completed'
      ? { status: ds.missing.length ? 'attention' : 'completed', completed_at: s03.at, by: s03.by, note: ds.missing.length ? `Completed earlier; now ${ds.missing.length} mandatory document(s) missing (rules changed or a document was rejected).` : null }
      : { status: ds.uploaded > 0 ? 'in_progress' : 'pending', note: ds.missing.length ? `${ds.missing.length} mandatory document(s) missing` : 'Ready to complete' },
    document_verification: { status: ds.unverified.length === 0 ? 'completed' : ds.verified > 0 ? 'in_progress' : 'pending',
      completed_at: ds.unverified.length === 0 ? latest(verifiedDocs.map((d: Row) => d.verified_at)) : null, by: ds.unverified.length === 0 ? verifiedDocs.at(-1)?.verified_by ?? null : null },
    induction: { status: ms.every((m) => m.done) ? 'completed' : ms.some((m) => m.done) ? 'in_progress' : 'pending', completed_at: ms.every((m) => m.done) ? latest(ms.map((m) => m.at)) : null, by: ms.filter((m) => m.done).at(-1)?.by ?? null },
    department_assignment: { status: ok('department') && ok('branch') && ok('manager') ? 'completed' : 'pending', note: [ok('department') ? null : 'department', ok('branch') ? null : 'branch', ok('manager') ? null : 'reporting manager'].filter(Boolean).join(', ') || null },
    asset_provisioning: { status: ok('assets') ? 'completed' : prov.some((p) => p.status === 'issued') ? 'in_progress' : 'pending', completed_at: ok('assets') ? latest(prov.map((p) => p.at)) : null },
    training: { status: training.length ? 'completed' : 'pending', completed_at: training[0]?.assigned_at ?? null, by: training[0]?.assigned_by ?? null,
      note: training.length ? `${training.length} LMS training(s) assigned` : 'Assign an LMS course in Provisioning & Probation → LMS Training' },
    checklist: { status: cl.every((c) => c.done) ? 'completed' : cl.some((c) => c.done) ? 'in_progress' : 'pending', completed_at: cl.every((c) => c.done) ? latest(cl.map((c) => c.at)) : null },
    final_review: { status: fr.status === 'approved' ? 'completed' : fr.status, completed_at: fr.at ?? null, by: fr.by ?? null, note: fr.remarks ?? null },
    activation: { status: done ? 'completed' : 'pending', completed_at: l.onboarding_completed_at, by: l.onboarding_completed_by },
  };
  // a joiner signed off before this workflow existed: earlier stages without a record are shown as such, not as pending work
  if (done) for (const [k] of STAGE_LABELS) if (st[k].status !== 'completed') st[k] = { status: 'completed', untracked: true, note: 'Completed before stage tracking began; no stage record exists.' };
  const stages: Row[] = STAGE_LABELS.map(([key, label], i) => ({ key, label, no: i + 1, responsible: key === 'registration' || key === 'final_review' || key === 'activation' || key.startsWith('document') ? 'HR' : key === 'asset_provisioning' ? 'Admin / IT' : key === 'induction' || key === 'training' ? 'HR / Trainer' : key === 'department_assignment' ? 'HR / Reporting manager' : 'HR', ...st[key] }));
  const user = { status: o.activation_required && !done ? 'pre_activation' : 'active' };
  return { ...l, onboarding: { stages, progress: Math.round((stages.filter((s) => s.status === 'completed').length / stages.length) * 100),
    documents: ds, stage03: { completed: s03?.status === 'completed' && !ds.missing.length, recorded: s03 ?? null, can_complete: !ds.missing.length, missing: ds.missing },
    final_review: { ...fr, checks, ready: checks.every((c) => c.ok), pending: checks.filter((c) => !c.ok) },
    registration: reg ?? null, activation_required: !!o.activation_required, login_status: user?.status ?? null,
    compensation: seesSensitive(u) ? o.compensation ?? null : null, employment_category: o.employment_category ?? null } };
}

// ───────── Onboarding Document Rules (System Settings) ─────────
const rulesView = (u: SessionUser) => {
  const rules = docRules(), hist = docRuleHistory();
  return { rules, counts: ruleCounts(rules), can_edit: mayEditDocRules(u), updated_at: hist[0]?.at ?? null, updated_by: hist[0]?.by ?? null, history: hist.slice(0, 25) };
};
const rulesReader = (u: SessionUser) => { if (!can(u, 'onboarding', 'view') && !can(u, 'settings', 'view')) forbid(); };
const rulesWriter = (u: SessionUser) => { if (!mayEditDocRules(u)) forbid('Only the Super Administrator or HR can change the onboarding document rules.'); };
onboardingRouter.get('/onboarding/document-rules', h((req, res) => { rulesReader(req.user); res.json(rulesView(req.user)); }));
onboardingRouter.put('/onboarding/document-rules', h((req, res) => {
  const u = req.user; rulesWriter(u);
  const changes = saveDocRules(u, req.body?.rules);
  audit(u, 'ONBOARDING_DOC_RULES_UPDATED', 'settings', 'onboarding_document_rules', { changes }, { ip: req.ip });
  res.json(rulesView(u));
}));
onboardingRouter.post('/onboarding/document-rules/reset', h((req, res) => {
  const u = req.user; rulesWriter(u);
  if (req.body?.confirm !== true) bad('Confirm that you want to restore the seven default document requirements.');
  const changes = resetDocRules(u);
  audit(u, 'ONBOARDING_DOC_RULES_RESET', 'settings', 'onboarding_document_rules', { changes }, { ip: req.ip });
  res.json(rulesView(u));
}));

// ───────── Checklist template (new joiners) ─────────
onboardingRouter.get('/onboarding/checklist-template', h((req, res) => { lifeModule(req.user); res.json({ items: checklistTemplate(), defaults: DEFAULT_CHECKLIST, can_edit: mayEditDocRules(req.user) }); }));
onboardingRouter.put('/onboarding/checklist-template', h((req, res) => {
  const u = req.user; if (!mayEditDocRules(u)) forbid('Only the Super Administrator or HR can change the onboarding checklist.');
  const items = (Array.isArray(req.body?.items) ? req.body.items : []).map((x: unknown) => str(x, 120)).filter(Boolean) as string[];
  if (!items.length || items.length > 40) bad('Keep between 1 and 40 checklist items.');
  if (new Set(items.map((i) => i.toLowerCase())).size !== items.length) bad('Checklist items must be unique.');
  const previous = checklistTemplate();
  setSetting('onboarding_checklist_template', items);
  audit(u, 'ONBOARDING_CHECKLIST_TEMPLATE_UPDATED', 'settings', 'onboarding_checklist_template', { previous, next: items }, { ip: req.ip });
  res.json({ items, defaults: DEFAULT_CHECKLIST, can_edit: true });
}));

// ───────── New Joiners dashboard ─────────
onboardingRouter.get('/onboarding/overview', h((req, res) => {
  const u = req.user; lifeModule(u);
  const q = req.query as Record<string, string | undefined>;
  const sc = empScopeSql(u, 'e', q.branch);
  const since = addDays(ist().date, -90);
  const search = str(q.search, 80).toLowerCase();
  // scope=completed lists every completed onboarding (07 Completed); otherwise joiners still onboarding plus those who joined in the last 90 days
  let emps = q.scope === 'completed'
    ? all(`SELECT e.* FROM employees e JOIN lifecycle l ON l.employee_id = e.id WHERE ${sc.sql} AND l.onboarding_status = 'completed' ORDER BY l.onboarding_completed_at DESC`, ...sc.params)
    : all(`SELECT e.* FROM employees e JOIN lifecycle l ON l.employee_id = e.id WHERE ${sc.sql} AND e.status != 'exited' AND (l.onboarding_status != 'completed' OR e.doj >= ?) ORDER BY e.doj DESC`, ...sc.params, since);
  if (q.department) emps = emps.filter((e) => e.department === q.department);
  if (isDate(q.from)) emps = emps.filter((e) => e.doj >= q.from!);
  if (isDate(q.to)) emps = emps.filter((e) => e.doj <= q.to!);
  if (search) emps = emps.filter((e) => `${e.name} ${e.code} ${e.designation ?? ''}`.toLowerCase().includes(search));
  const rows = emps.map((e) => {
    const w = workflow(u, e), ob = w.onboarding;
    const current = ob.stages.find((s: Row) => s.status !== 'completed');
    const ms: Row[] = w.milestones;
    const state = w.onboarding_status === 'completed' ? 'completed' : ob.final_review.status === 'rejected' ? 'rejected' : ob.documents.unverified.length ? 'documents_pending'
      : !ms.every((m) => m.done) ? 'induction_pending' : ob.final_review.ready ? 'final_review_pending' : 'in_progress';
    return { employee: w.employee, state, current_stage: current ? { key: current.key, label: current.label, no: current.no } : null, progress: ob.progress,
      documents: { mandatory: ob.documents.mandatory_total, uploaded: ob.documents.uploaded, verified: ob.documents.verified, missing: ob.documents.missing.length },
      induction: { done: ms.filter((m) => m.done).length, total: ms.length }, final_review: { status: ob.final_review.status, ready: ob.final_review.ready, pending: ob.final_review.pending.length },
      onboarding_status: w.onboarding_status, completed_at: w.onboarding_completed_at, completed_by: w.onboarding_completed_by, approved_by: ob.final_review.status === 'approved' ? ob.final_review.by : null,
      login_status: ob.login_status, activation_required: ob.activation_required, is_self: w.is_self };
  });
  const drafts = can(u, 'employees', 'create') && can(u, 'onboarding', 'create') ? all("SELECT id, status, step, data, candidate_id, created_by_name, created_at, updated_at FROM onboarding_registrations WHERE status = 'draft' ORDER BY updated_at DESC")
    .map((r) => { const d = JSON.parse(r.data); return { id: r.id, step: r.step, name: d.personal?.name ?? null, department: d.role?.department ?? null, branch_id: d.role?.branch_id ?? null, doj: d.role?.doj ?? null, candidate_id: r.candidate_id, created_by: r.created_by_name, updated_at: r.updated_at }; })
    .filter((r) => (!q.branch || r.branch_id === q.branch) && (!q.department || r.department === q.department) && (!search || String(r.name ?? '').toLowerCase().includes(search))) : [];
  const filtered = q.status ? (q.status === 'registration_pending' ? [] : rows.filter((r) => r.state === q.status)) : rows;
  res.json({
    cards: { total_new_joiners: rows.length + drafts.length, registration_pending: drafts.length, documents_pending: rows.filter((r) => r.state === 'documents_pending').length,
      induction_pending: rows.filter((r) => r.state === 'induction_pending').length, final_review_pending: rows.filter((r) => r.state === 'final_review_pending').length,
      completed: rows.filter((r) => r.state === 'completed').length },
    rows: filtered, drafts: q.status && q.status !== 'registration_pending' ? [] : drafts, window_from: since,
  });
}));

onboardingRouter.get('/onboarding/:id/workflow', h((req, res) => { lifeModule(req.user); res.json(workflow(req.user, scopedEmployee(req.user, String(req.params.id)))); }));

// ───────── Stage 03: documents ─────────
onboardingRouter.post('/onboarding/:id/documents/complete', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id)); editor(u, e);
  const w = workflow(u, e);
  if (w.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const miss: Row[] = w.onboarding.documents.missing;
  if (miss.length) bad(`Stage 03 cannot be completed: ${miss.length} mandatory document(s) missing — ${miss.map((m) => `${m.label}${m.status === 'rejected' ? ' (rejected, upload again)' : ''}`).join(', ')}.`);
  const o = onbOf(e.id);
  o.stages.document_collection = { status: 'completed', at: now(), by: u.name, rules: mandatoryDocs().map((r) => r.key) };
  saveOnb(e.id, o);
  audit(u, 'ONBOARDING_STAGE03_COMPLETED', 'lifecycle', e.id, { employee: e.code, mandatory: mandatoryDocs().map((r) => r.key) }, { branch: e.branch_id, ip: req.ip });
  res.json(workflow(u, e));
}));
onboardingRouter.get('/onboarding/:id/documents/history', h((req, res) => {
  const u = req.user; lifeModule(u); const e = scopedEmployee(u, String(req.params.id));
  const full = seesSensitive(u) || e.id === u.employee_id;
  const mask = (s: string | null) => (s ? '•'.repeat(Math.max(0, String(s).split('|')[0].length - 4)) + String(s).split('|')[0].slice(-4) : null);
  res.json(all('SELECT id, type, doc_number, file_name, mime, status, remarks, uploaded_by, uploaded_at, verified_by, verified_at, archived_at, archived_reason FROM documents WHERE employee_id = ? ORDER BY uploaded_at DESC', e.id)
    .map((d) => ({ ...d, doc_number: full ? d.doc_number : mask(d.doc_number), label: DOC_TYPES[d.type]?.label ?? d.type, uploaded_by_name: d.uploaded_by ? (get('SELECT e.name FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', d.uploaded_by)?.name ?? null) : null })));
}));

// ───────── Induction ─────────
function trainerName(id: string): string | null {
  if (!id) return null;
  const t = getRec('trainers', id); if (t) return String(t.data.name);
  const emp = empRow(id); return emp ? String(emp.name) : bad('Choose a trainer from the LMS trainer list or an employee.');
}
function saveMilestones(e: Row, list: Row[]) { run('UPDATE lifecycle SET milestones = ? WHERE employee_id = ?', JSON.stringify(list), e.id); }
onboardingRouter.post('/onboarding/:id/induction', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id)); editor(u, e);
  const l = lifecycleView(u, e);
  if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const course = req.body?.course_id ? getRec('courses', String(req.body.course_id)) : undefined;
  const label = str(req.body?.label, 120) || (course ? String(course.data.title) : '');
  if (!label) bad('Enter the induction topic.');
  if ((l.milestones as Row[]).some((m) => String(m.label).toLowerCase() === label.toLowerCase())) bad('This topic is already on the induction plan.');
  const sched = str(req.body?.schedule_date, 10) || null;
  if (sched && !isDate(sched)) bad('Enter a valid schedule date.');
  const item = { key: 'x' + Date.now().toString(36), label, done: false, at: null, by: null, schedule_date: sched, trainer_id: str(req.body?.trainer_id) || null, trainer_name: trainerName(str(req.body?.trainer_id)),
    course_id: course?.id ?? null, feedback: null };
  saveMilestones(e, [...l.milestones, item]);
  audit(u, 'INDUCTION_TOPIC_ADDED', 'lifecycle', e.id, { topic: label }, { branch: e.branch_id, ip: req.ip });
  res.status(201).json(workflow(u, e));
}));
onboardingRouter.patch('/onboarding/:id/induction/:key', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id));
  const self = e.id === u.employee_id;
  if (!self) editor(u, e);
  const l = lifecycleView(u, e);
  if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const list: Row[] = l.milestones;
  const item = list.find((m) => m.key === req.params.key);
  if (!item) notFound('Induction topic not found');
  const b = req.body ?? {};
  // the joiner may only leave feedback on a topic; scheduling, trainer and completion are HR's
  if (self && Object.keys(b).some((k) => k !== 'feedback')) forbid('You can add feedback on an induction topic; HR records its schedule, trainer and completion.');
  const before = { ...item! };
  if ('schedule_date' in b) { const d = str(b.schedule_date, 10) || null; if (d && !isDate(d)) bad('Enter a valid schedule date.'); item!.schedule_date = d; }
  if ('trainer_id' in b) { item!.trainer_id = str(b.trainer_id) || null; item!.trainer_name = trainerName(str(b.trainer_id)); }
  if ('feedback' in b) { item!.feedback = str(b.feedback, 500) || null; item!.feedback_by = u.name; item!.feedback_at = now(); }
  if ('done' in b) Object.assign(item!, { done: !!b.done, at: b.done ? now() : null, by: b.done ? u.name : null });
  saveMilestones(e, list);
  audit(u, 'INDUCTION_TOPIC_UPDATED', 'lifecycle', e.id, { topic: item!.label, before: { done: before.done, schedule_date: before.schedule_date ?? null, trainer: before.trainer_name ?? null }, after: { done: item!.done, schedule_date: item!.schedule_date ?? null, trainer: item!.trainer_name ?? null, feedback: !!item!.feedback } }, { branch: e.branch_id, ip: req.ip });
  res.json(workflow(u, e));
}));

// ───────── Checklist (per joiner) ─────────
const respName = (id: string): string | null => { if (!id) return null; const r = empRow(id); return r ? String(r.name) : bad('Responsible person must be an employee.'); };
function saveChecklist(e: Row, list: Row[]) { run('UPDATE lifecycle SET checklist = ? WHERE employee_id = ?', JSON.stringify(list), e.id); }
onboardingRouter.post('/onboarding/:id/checklist', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id)); editor(u, e);
  const l = lifecycleView(u, e);
  if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const label = str(req.body?.label, 120);
  if (!label) bad('Enter the checklist item.');
  if ((l.checklist as Row[]).some((c) => String(c.label).toLowerCase() === label.toLowerCase())) bad('This item is already on the checklist.');
  const due = str(req.body?.due_date, 10) || null; if (due && !isDate(due)) bad('Enter a valid due date.');
  const item = { key: 'c' + Date.now().toString(36), label, done: false, at: null, by: null, required: req.body?.required !== false, responsible_id: str(req.body?.responsible_id) || null, responsible: respName(str(req.body?.responsible_id)), due_date: due };
  saveChecklist(e, [...l.checklist, item]);
  audit(u, 'ONBOARDING_CHECKLIST_ITEM_ADDED', 'lifecycle', e.id, { item: label }, { branch: e.branch_id, ip: req.ip });
  res.status(201).json(workflow(u, e));
}));
onboardingRouter.patch('/onboarding/:id/checklist/:key', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id)); editor(u, e);
  const l = lifecycleView(u, e);
  if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const list: Row[] = l.checklist;
  const item = list.find((c) => c.key === req.params.key);
  if (!item) notFound('Checklist item not found');
  const b = req.body ?? {};
  if ('responsible_id' in b) { item!.responsible_id = str(b.responsible_id) || null; item!.responsible = respName(str(b.responsible_id)); }
  if ('due_date' in b) { const d = str(b.due_date, 10) || null; if (d && !isDate(d)) bad('Enter a valid due date.'); item!.due_date = d; }
  if ('required' in b) item!.required = b.required !== false;
  if ('done' in b) Object.assign(item!, { done: !!b.done, at: b.done ? now() : null, by: b.done ? u.name : null });
  saveChecklist(e, list);
  audit(u, 'ONBOARDING_CHECKLIST', 'lifecycle', e.id, { item: item!.label, done: item!.done, required: item!.required !== false, responsible: item!.responsible ?? null, due_date: item!.due_date ?? null }, { branch: e.branch_id, ip: req.ip });
  res.json(workflow(u, e));
}));

// ───────── Stage 06: Final Review and employee activation ─────────
function approve(u: SessionUser, e: Row, remarks: string, ip?: string): void {
  need(u, 'onboarding', 'approve');
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const w = workflow(u, e);
  if (w.onboarding_status === 'completed') bad('Onboarding is already completed.');
  if (w.onboarding.final_review.status === 'rejected') bad('This onboarding was rejected. The Super Administrator must reopen it before it can be approved.');
  const pending: Check[] = w.onboarding.final_review.pending;
  if (pending.length) throw new HttpError(400, `Final approval is blocked (${pending.length}): ${pending.map((c) => `${c.label} — ${c.detail}`).join(' · ')}`);
  tx(() => {
    const o = onbOf(e.id);
    o.final_review = { ...o.final_review, status: 'approved', by: u.name, by_id: u.id, at: now(), remarks: remarks || null,
      history: [...(o.final_review.history ?? []), { action: 'approved', by: u.name, at: now(), remarks: remarks || null, checks: w.onboarding.final_review.checks.map((c: Check) => ({ key: c.key, ok: c.ok })) }] };
    o.stages.final_review = { status: 'completed', at: now(), by: u.name };
    saveOnb(e.id, o);
    run("UPDATE lifecycle SET onboarding_status = 'completed', onboarding_completed_at = ?, onboarding_completed_by = ? WHERE employee_id = ?", now(), u.name, e.id);
    const activated = !!o.activation_required;
    audit(u, 'ONBOARDING_COMPLETED', 'lifecycle', e.id, { employee: e.code, final_review: 'approved', remarks: remarks || null }, { branch: e.branch_id, ip });
    if (activated) audit(u, 'EMPLOYEE_ACTIVATED', 'employee', e.id, { employee: e.code, via: 'onboarding final review' }, { branch: e.branch_id, ip });
  });
  notifyEmployee(e.id, 'Onboarding completed', 'Welcome aboard! Your onboarding has been signed off by HR.', '/onboarding');
}
onboardingRouter.post('/onboarding/:id/final-review', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id));
  const action = str(req.body?.action), remarks = str(req.body?.remarks, 500);
  if (action === 'approve') { approve(u, e, remarks, req.ip); res.json(workflow(u, e)); return; }
  if (!['return', 'reject', 'reopen'].includes(action)) bad('Choose approve, return for correction, reject or reopen.');
  need(u, 'onboarding', 'approve');
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const l = lifecycleView(u, e);
  if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const o = onbOf(e.id), cur = o.final_review.status;
  if (action === 'reopen') { if (!has(u, 'super_admin')) forbid('Only the Super Administrator can reopen a rejected onboarding.'); if (cur !== 'rejected') bad('Only a rejected onboarding can be reopened.'); }
  else if (cur === 'rejected') bad('This onboarding was rejected. The Super Administrator can reopen it.');
  if (!remarks) bad(action === 'return' ? 'Say what needs to be corrected.' : action === 'reject' ? 'Give the reason for rejecting this onboarding.' : 'Give the reason for reopening.');
  const status = action === 'return' ? 'returned' : action === 'reject' ? 'rejected' : 'pending';
  o.final_review = { ...o.final_review, status, by: u.name, by_id: u.id, at: now(), remarks, history: [...(o.final_review.history ?? []), { action: status, by: u.name, at: now(), remarks }] };
  saveOnb(e.id, o);
  audit(u, action === 'return' ? 'ONBOARDING_RETURNED' : action === 'reject' ? 'ONBOARDING_REJECTED' : 'ONBOARDING_REOPENED', 'lifecycle', e.id, { employee: e.code, remarks }, { branch: e.branch_id, ip: req.ip });
  if (action !== 'reopen') notifyEmployee(e.id, action === 'return' ? 'Onboarding returned for correction' : 'Onboarding not approved', remarks, '/onboarding');
  res.json(workflow(u, e));
}));
// the original "Complete onboarding" endpoint keeps working, now with every Final Review check
onboardingRouter.post('/lifecycle/:id/complete-onboarding', h((req, res) => {
  const u = req.user; const e = scopedEmployee(u, String(req.params.id));
  approve(u, e, str(req.body?.remarks, 500), req.ip);
  res.json(lifecycleView(u, e));
}));

// ───────── Four-step registration ─────────
interface RegData { personal: Row; role: Row; bank: Row; compensation: Row }
const SECTIONS = ['personal', 'role', 'bank', 'compensation'] as const;
const PHOTO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
function cleanSection(key: typeof SECTIONS[number], v: Row): Row {
  const t = (k: string, n = 160) => str(v?.[k], n) || null;
  const num = (k: string) => (v?.[k] === '' || v?.[k] == null ? null : Number(v[k]));
  if (key === 'personal') {
    const photo = typeof v?.photo === 'string' && v.photo ? v.photo : null;
    if (photo && (!PHOTO.test(photo) || photo.length > 2_800_000)) bad('The photograph must be a PNG, JPEG or WebP image under 2 MB.');
    return { name: t('name', 120), dob: t('dob', 10), gender: t('gender', 20), personal_email: (t('personal_email') ?? '').toLowerCase() || null, phone: t('phone', 15),
      emergency_name: t('emergency_name', 80), emergency_relation: t('emergency_relation', 40), emergency_phone: t('emergency_phone', 15),
      current_address: t('current_address', 400), permanent_address: t('permanent_address', 400), same_address: !!v?.same_address,
      id_type: t('id_type', 40), id_number: t('id_number', 40), photo, photo_source: v?.photo_source === 'camera' ? 'camera' : photo ? 'upload' : null };
  }
  if (key === 'role') return { email: (t('email') ?? '').toLowerCase() || null, department: t('department'), designation: t('designation'), branch_id: t('branch_id', 60), manager_id: t('manager_id', 60),
    employment_type: t('employment_type', 30), doj: t('doj', 10), employment_category: t('employment_category', 40), probation_months: num('probation_months'), shift_id: t('shift_id', 60) };
  if (key === 'bank') return { bank_name: t('bank_name', 80), account_holder: t('account_holder', 120), bank_account: (t('bank_account', 20) ?? '').replace(/\s/g, '') || null, ifsc: (t('ifsc', 11) ?? '').toUpperCase() || null,
    pan: (t('pan', 10) ?? '').toUpperCase() || null, aadhaar: (t('aadhaar', 14) ?? '').replace(/\s/g, '') || null, pf_applicable: !!v?.pf_applicable, uan: t('uan', 12), pf_number: t('pf_number', 30),
    esi_applicable: !!v?.esi_applicable, esi_no: t('esi_no', 17), other: t('other', 300) };
  const list = (k: string) => (Array.isArray(v?.[k]) ? v[k] : []).slice(0, 10).map((r: Row) => ({ name: str(r?.name, 60), amount: Number(r?.amount) })).filter((r: Row) => r.name || r.amount);
  const comps = v?.components && typeof v.components === 'object' ? Object.fromEntries(['basic', 'hra', 'conveyance', 'medical', 'special'].map((k) => [k, v.components[k] === '' || v.components[k] == null ? null : Number(v.components[k])])) : null;
  return { ctc_annual: num('ctc_annual'), monthly_gross: num('monthly_gross'), structure: v?.structure === 'custom' ? 'custom' : 'standard', components: comps, other_components: list('other_components'),
    deductions: list('deductions'), effective_date: t('effective_date', 10) };
}
const masterNames = (coll: string) => recs(coll).map((r) => String(r.data.name).toLowerCase());
/** Full validation of one step; returns every problem so the form can show them together. */
function stepErrors(step: number, d: RegData): string[] {
  const p = d.personal ?? {}, r = d.role ?? {}, b = d.bank ?? {}, c = d.compensation ?? {};
  const err: string[] = [];
  if (step === 1) {
    if (!p.name || p.name.length < 2) err.push('Employee full name is required.');
    if (!isDate(p.dob)) err.push('Date of birth is required.');
    else if (addDays(p.dob, 0) > addDays(ist().date, -18 * 365 - 4)) err.push('The employee must be at least 18 years old.');
    if (!p.personal_email || !EMAIL.test(p.personal_email)) err.push('A valid personal email is required.');
    if (!p.phone || !MOBILE.test(p.phone)) err.push('Phone number must be a 10-digit Indian mobile number.');
    if (!p.emergency_name) err.push('Emergency contact name is required.');
    if (!p.emergency_phone || !MOBILE.test(p.emergency_phone)) err.push('Emergency contact phone must be a 10-digit Indian mobile number.');
    if (p.emergency_phone && p.emergency_phone === p.phone) err.push('The emergency contact number must be different from the employee’s own number.');
    if (!p.current_address) err.push('Current address is required.');
    if (!p.same_address && !p.permanent_address) err.push('Permanent address is required (or tick “same as current address”).');
    if (p.id_type && !ID_TYPES.includes(p.id_type)) err.push('Choose a listed identity document type.');
    if (p.id_type && !p.id_number) err.push('Enter the identity document number.');
  }
  if (step === 2) {
    if (!r.email || !EMAIL.test(r.email)) err.push('A valid official email (used for the HRMS login) is required.');
    else if (get('SELECT id FROM employees WHERE lower(email) = ?', r.email) || get('SELECT id FROM users WHERE lower(email) = ?', r.email)) err.push('This official email already belongs to an existing employee or login.');
    for (const [k, coll, label] of [['department', 'departments', 'Department'], ['designation', 'designations', 'Designation']] as const) {
      if (!r[k]) err.push(`${label} is required.`);
      else { const names = masterNames(coll); if (names.length && !names.includes(String(r[k]).toLowerCase())) err.push(`${label} "${r[k]}" is not in the ${label} Master.`); }
    }
    if (!r.branch_id || !get('SELECT id FROM branches WHERE id = ? AND active = 1', r.branch_id)) err.push('Select one of the active branches.');
    if (!r.manager_id) err.push('Reporting manager is required.'); else if (!empRow(r.manager_id) || empRow(r.manager_id)!.status === 'exited') err.push('Reporting manager not found.');
    if (!EMPLOYMENT_TYPES.includes(r.employment_type)) err.push('Choose the employment type.');
    if (!EMPLOYMENT_CATEGORIES.includes(r.employment_category)) err.push('Choose the employment category.');
    if (!isDate(r.doj)) err.push('Joining date is required.');
    else if (isDate(p.dob) && p.dob >= r.doj) err.push('Joining date must be after the date of birth.');
    if (!Number.isInteger(r.probation_months) || r.probation_months < 0 || r.probation_months > 12) err.push('Probation duration must be 0–12 months.');
  }
  if (step === 3) {
    try { checkBank(b.bank_name); } catch (x) { err.push((x as Error).message); }
    if (!b.bank_name) err.push('Bank name is required.');
    if (!b.account_holder) err.push('Account holder name is required.');
    if (!b.bank_account || !/^\d{9,18}$/.test(b.bank_account)) err.push('Bank account number must be 9–18 digits.');
    if (!b.ifsc || !IFSC.test(b.ifsc)) err.push('IFSC must be in the format ABCD0123456.');
    if (!b.pan || !PAN.test(b.pan)) err.push('PAN must be in the format ABCDE1234F.');
    if (!b.aadhaar || !/^\d{12}$/.test(b.aadhaar)) err.push('Aadhaar must be 12 digits.');
    if (b.uan && !/^\d{12}$/.test(b.uan)) err.push('UAN must be 12 digits.');
    if (b.pf_applicable && !b.uan && !b.pf_number) err.push('PF is applicable: enter the UAN or PF number (or untick PF).');
    if (b.esi_no && !/^\d{10}(\d{7})?$/.test(b.esi_no)) err.push('ESIC number must be 10 or 17 digits.');
    if (b.esi_applicable && !b.esi_no) err.push('ESIC is applicable: enter the ESIC number (or untick ESIC).');
  }
  if (step === 4) {
    const gross = Number(c.monthly_gross), ctc = Number(c.ctc_annual);
    if (!(ctc > 0) || ctc > 6e7) err.push('Annual CTC must be a positive amount.');
    if (!(gross > 0) || gross > 5e6) err.push('Monthly gross salary must be between 1 and 50,00,000.');
    if (gross > 0 && ctc > 0 && gross * 12 > ctc + 1) err.push('Monthly gross × 12 cannot exceed the annual CTC.');
    if (c.structure === 'custom') {
      const comps = c.components ?? {};
      if (!(Number(comps.basic) > 0)) err.push('Basic salary is required in a custom structure.');
      for (const [k, v] of Object.entries(comps)) if (v != null && (!Number.isFinite(Number(v)) || Number(v) < 0)) err.push(`${k} must be zero or more.`);
      const sum = Object.values(comps).reduce((s: number, v) => s + (Number(v) || 0), 0) + (c.other_components ?? []).reduce((s: number, o: Row) => s + (Number(o.amount) || 0), 0);
      if (gross > 0 && Math.abs(sum - gross) > 1) err.push(`Salary components add up to ${sum.toFixed(2)}, not the monthly gross ${gross.toFixed(2)}.`);
    }
    for (const o of [...(c.other_components ?? []), ...(c.deductions ?? [])]) { if (!o.name) err.push('Every extra component or deduction needs a name.'); if (!Number.isFinite(o.amount) || o.amount < 0) err.push(`${o.name || 'Amount'} must be zero or more.`); }
    if (!isDate(c.effective_date)) err.push('Salary effective date is required.');
    else if (isDate(r.doj) && c.effective_date < r.doj) err.push('Salary effective date cannot be before the joining date.');
  }
  return err;
}
/** The salary structure as the system's payroll rules will compute it (never invented: derived from the entered gross). */
function structureOf(c: Row): Row {
  const gross = Number(c.monthly_gross) || 0;
  const comps = c.structure === 'custom' ? c.components ?? {} : salaryStructure(gross);
  const other = (c.other_components ?? []) as Row[], ded = (c.deductions ?? []) as Row[];
  return { structure: c.structure, components: comps, other_components: other, deductions: ded,
    total_earnings: Math.round((Object.values(comps).reduce((s: number, v) => s + (Number(v) || 0), 0) + (c.structure === 'custom' ? other.reduce((s, o) => s + (Number(o.amount) || 0), 0) : 0)) * 100) / 100,
    total_deductions: Math.round(ded.reduce((s, o) => s + (Number(o.amount) || 0), 0) * 100) / 100,
    note: 'Statutory deductions (PF, ESI, professional tax, TDS) are computed by the payroll rules each month and are not entered here.' };
}

function loadReg(u: SessionUser, id: string): Row {
  registrar(u);
  const r = get('SELECT * FROM onboarding_registrations WHERE id = ?', id);
  if (!r) notFound('Registration not found');
  return { ...r!, data: JSON.parse(r!.data) };
}
const regView = (r: Row) => {
  const data = r.data as RegData;
  return { id: r.id, status: r.status, step: r.step, data, candidate_id: r.candidate_id, employee_id: r.employee_id, employee_code: r.employee_id ? empRow(r.employee_id)?.code ?? null : null,
    created_by: r.created_by_name, created_at: r.created_at, updated_at: r.updated_at, submitted_at: r.submitted_at,
    errors: Object.fromEntries([1, 2, 3, 4].map((s) => [s, r.status === 'draft' ? stepErrors(s, data) : []])), salary: data.compensation ? structureOf(data.compensation) : null };
};
onboardingRouter.get('/onboarding/registrations', h((req, res) => {
  registrar(req.user);
  const status = str(req.query.status, 20);
  res.json(all(`SELECT * FROM onboarding_registrations ${status ? 'WHERE status = ?' : ''} ORDER BY updated_at DESC LIMIT 200`, ...(status ? [status] : []))
    .map((r) => { const d = JSON.parse(r.data); return { id: r.id, status: r.status, step: r.step, name: d.personal?.name ?? null, department: d.role?.department ?? null, doj: d.role?.doj ?? null,
      employee_id: r.employee_id, employee_code: r.employee_id ? empRow(r.employee_id)?.code ?? null : null, candidate_id: r.candidate_id, created_by: r.created_by_name, updated_at: r.updated_at }; }));
}));
onboardingRouter.post('/onboarding/registrations', h((req, res) => {
  const u = req.user; registrar(u);
  const data: RegData = { personal: {}, role: { employment_type: 'Full-time', probation_months: 6 }, bank: {}, compensation: { structure: 'standard' } };
  let candidateId: string | null = null;
  if (req.body?.candidate_id) {
    need(u, 'recruitment', 'view');
    const c = getRec('candidates', String(req.body.candidate_id));
    if (!c) notFound('Candidate not found');
    if (c!.data.employee_id) bad(`This candidate is already an employee (${c!.data.employee_code ?? 'converted'}).`);
    if (c!.status !== 'hired') bad('Only a hired candidate can be registered as an employee.');
    if (get("SELECT id FROM onboarding_registrations WHERE candidate_id = ? AND status != 'discarded'", c!.id)) bad('A registration for this candidate already exists. Resume it from the New Joiners tab.');
    const job = c!.data.job_id ? getRec('job-openings', String(c!.data.job_id)) : undefined;
    // only what the candidate record really holds is copied; everything else is left blank for HR to enter
    data.personal = { name: c!.data.name ?? null, phone: c!.data.phone ?? null, personal_email: c!.data.email ?? null };
    data.role = { ...data.role, designation: job?.data.title ?? null, department: job?.data.department ?? null, branch_id: c!.branch_id ?? job?.branch_id ?? null, doj: c!.data.offer?.joining_date ?? null };
    data.compensation = { structure: 'standard', monthly_gross: c!.data.offer?.salary ?? null };
    candidateId = c!.id;
  }
  const id = uid('onb'), t = now();
  run('INSERT INTO onboarding_registrations (id, status, step, data, candidate_id, created_by, created_by_name, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)', id, 'draft', 1, JSON.stringify(data), candidateId, u.id, u.name, t, t);
  audit(u, 'ONBOARDING_REGISTRATION_STARTED', 'onboarding_registration', id, { candidate: candidateId }, { ip: req.ip });
  res.status(201).json(regView(loadReg(u, id)));
}));
onboardingRouter.get('/onboarding/registrations/:id', h((req, res) => { res.json(regView(loadReg(req.user, String(req.params.id)))); }));
onboardingRouter.put('/onboarding/registrations/:id', h((req, res) => {
  const u = req.user; const r = loadReg(u, String(req.params.id));
  if (r.status !== 'draft') bad(r.status === 'created' ? 'This registration has already created the employee.' : 'This registration was discarded.');
  const data = r.data as RegData;
  for (const k of SECTIONS) if (req.body?.data?.[k]) data[k] = cleanSection(k, req.body.data[k]);
  const step = Math.min(4, Math.max(1, Number(req.body?.step) || r.step));
  run('UPDATE onboarding_registrations SET data = ?, step = ?, updated_at = ? WHERE id = ?', JSON.stringify(data), Math.max(step, 1), now(), r.id);
  res.json(regView(loadReg(u, r.id)));
}));
onboardingRouter.post('/onboarding/registrations/:id/discard', h((req, res) => {
  const u = req.user; const r = loadReg(u, String(req.params.id));
  if (r.status !== 'draft') bad('Only a draft can be discarded.');
  run("UPDATE onboarding_registrations SET status = 'discarded', updated_at = ? WHERE id = ?", now(), r.id);
  audit(u, 'ONBOARDING_REGISTRATION_DISCARDED', 'onboarding_registration', r.id, { name: r.data.personal?.name ?? null }, { ip: req.ip });
  res.json(regView(loadReg(u, r.id)));
}));
onboardingRouter.get('/onboarding/salary-preview', h((req, res) => {
  registrar(req.user);
  const gross = Number(req.query.gross);
  if (!(gross > 0) || gross > 5e6) bad('Enter a monthly gross between 1 and 50,00,000.');
  res.json(structureOf({ structure: 'standard', monthly_gross: gross }));
}));

/** Submit: validates all four steps and creates exactly one employee. A retry returns the employee created the first time. */
onboardingRouter.post('/onboarding/registrations/:id/submit', h((req, res) => {
  const u = req.user; loadReg(u, String(req.params.id));
  const out = tx(() => {
    const r = loadReg(u, String(req.params.id));   // re-read inside the write lock: two submissions cannot both pass
    if (r.employee_id) return { created: false, id: r.employee_id as string, code: empRow(r.employee_id)?.code as string, temp_password: undefined as string | undefined, photo: null as string | null };
    if (r.status !== 'draft') bad('This registration was discarded.');
    const d = r.data as RegData;
    const errors = [1, 2, 3, 4].flatMap((s) => stepErrors(s, d).map((m) => `Step ${s}: ${m}`));
    if (errors.length) throw new HttpError(400, `Fix ${errors.length} problem(s) before submitting — ${errors.slice(0, 6).join(' ')}${errors.length > 6 ? ' …' : ''}`);
    // duplicate prevention against existing employees (identity, contact and bank details)
    const dupes: [string, string, unknown][] = [['personal email', 'lower(personal_email) = ?', d.personal.personal_email], ['phone number', 'phone = ?', d.personal.phone], ['PAN', 'upper(pan) = ?', d.bank.pan],
      ['Aadhaar', 'aadhaar = ?', d.bank.aadhaar], ['bank account', 'bank_account = ?', d.bank.bank_account]];
    for (const [label, where, val] of dupes) {
      const hit = val ? get(`SELECT id, code FROM employees WHERE ${where}`, String(val)) : undefined;
      if (hit) bad(`This ${label} already belongs to an existing employee${canSeeEmployee(u, hit.id) ? ` (${hit.code})` : ''}. One person must have only one employee record.`);
    }
    if (r.candidate_id) { const c = getRec('candidates', r.candidate_id); if (c?.data.employee_id) bad(`This candidate is already an employee (${c.data.employee_code ?? 'converted'}).`); }
    const p = d.personal, ro = d.role, b = d.bank, c = d.compensation;
    const created = createEmployee(u, {
      name: p.name, email: ro.email, phone: p.phone, gender: p.gender, dob: p.dob, doj: ro.doj, department: ro.department, designation: ro.designation, branch_id: ro.branch_id,
      manager_id: ro.manager_id, shift_id: ro.shift_id, employment_type: ro.employment_type, monthly_gross: c.monthly_gross, bank_name: b.bank_name, bank_account: b.bank_account, ifsc: b.ifsc,
      pan: b.pan, aadhaar: b.aadhaar, uan: b.uan, esi_no: b.esi_no, address: p.current_address, emergency_contact: `${p.emergency_name}${p.emergency_relation ? ` (${p.emergency_relation})` : ''} ${p.emergency_phone}`,
      personal_email: p.personal_email, role: 'employee',
    }, req.ip);
    // the login works for self-service onboarding only (joining form, documents, policies); full access and payroll follow HR's final approval (activation)
    const probEnd = ro.probation_months > 0 ? addMonths(ro.doj, ro.probation_months) : ro.doj;
    run('UPDATE lifecycle SET probation_end = ? WHERE employee_id = ?', probEnd, created.id);
    saveExtras(created.id, { onboarding: { source: 'registration', registration_id: r.id, activation_required: true,
      stages: { registration: { status: 'completed', at: now(), by: u.name } }, final_review: { status: 'pending', history: [] },
      employment_category: ro.employment_category, probation_months: ro.probation_months, permanent_address: p.same_address ? p.current_address : p.permanent_address,
      identity: p.id_type ? { type: p.id_type, number: p.id_number } : null, account_holder: b.account_holder,
      statutory: { pf_applicable: b.pf_applicable, pf_number: b.pf_number, esi_applicable: b.esi_applicable, other: b.other },
      compensation: { ctc_annual: c.ctc_annual, monthly_gross: c.monthly_gross, effective_date: c.effective_date, ...structureOf(c) } } });
    // the employee record now holds the personal, bank and statutory details: the draft keeps only a summary (no duplicate copy of sensitive data)
    const summary = { personal: { name: p.name }, role: { department: ro.department, designation: ro.designation, branch_id: ro.branch_id, doj: ro.doj }, bank: {}, compensation: {} };
    run("UPDATE onboarding_registrations SET status = 'created', employee_id = ?, data = ?, submitted_at = ?, submitted_by = ?, updated_at = ? WHERE id = ?", created.id, JSON.stringify(summary), now(), u.name, now(), r.id);
    if (r.candidate_id) {
      const cand = getRec('candidates', r.candidate_id);
      if (cand) { cand.data.employee_id = created.id; cand.data.employee_code = created.code; run('UPDATE records SET data = ?, updated_at = ? WHERE id = ?', JSON.stringify(cand.data), now(), cand.id); }
      audit(u, 'CANDIDATE_CONVERTED', 'candidates', r.candidate_id, { employee: created.code, via: 'onboarding registration' }, { ip: req.ip });
    }
    audit(u, 'ONBOARDING_REGISTRATION_SUBMITTED', 'onboarding_registration', r.id, { employee: created.code }, { branch: ro.branch_id, ip: req.ip });
    return { created: true, id: created.id, code: created.code, temp_password: created.temp_password, photo: p.photo ?? null };
  });
  res.status(out.created ? 201 : 200).json({ employee_id: out.id, employee_code: out.code, created: out.created, already_created: !out.created, temp_password: out.temp_password, photo: out.photo,
    message: out.created ? 'Employee created. Until HR approves the final review, the login opens only the joiner’s own onboarding, and payroll does not include them.' : 'This registration had already created the employee; no second record was made.' });
}));

/** Options for the registration form (masters reused, never duplicated). */
onboardingRouter.get('/onboarding/options', h((req, res) => {
  registrar(req.user);
  const series = all("SELECT code FROM employees WHERE code LIKE 'EMP%'").reduce((m, r) => Math.max(m, Number(String(r.code).slice(3)) || 0), 0);
  res.json({ departments: recs('departments').map((r) => r.data.name).sort(), designations: recs('designations').map((r) => r.data.name).sort(), employment_types: EMPLOYMENT_TYPES,
    employment_categories: EMPLOYMENT_CATEGORIES, id_types: ID_TYPES, next_code: 'EMP' + String(series + 1).padStart(3, '0'),
    shifts: recs('shifts').map((r) => ({ id: r.id, name: r.data.name, start_time: r.data.start_time, end_time: r.data.end_time })), trainers: recs('trainers').map((t) => ({ id: t.id, name: t.data.name })), courses: recs('courses').map((c) => ({ id: c.id, title: c.data.title })) });
}));

// the joiner (or HR) can read the extras used by the existing joining form; keep a typed re-export for the UI pages
export { extrasOf };
