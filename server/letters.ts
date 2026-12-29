// HR Letters: administrator-managed templates with {{TOKENS}}, drafts → approval (never by the author) → issue, unique reference
// numbers, a digital seal (integrity code over the issued text), A4 PDF download and cancellation instead of deletion.
// Letters stay in the existing 'hr-letters' records collection; letters made before templates keep rendering as they did.
import express from 'express';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import { all, get, run, now, tx, getSetting, setSetting } from './db.ts';
import type { Row } from './db.ts';
import { bad, forbid, notFound, can, need, audit, ist, isDate, str, empRow, inEmpScope, notifyEmployee, SELF_APPROVAL } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { canSeeEmployee, canSeeSalary } from './privacy.ts';
import { getRec, insertRecord, nextLetterRef } from './engine.ts';
import { COLLECTION_MAP } from '../shared/collections.ts';
import { DEFAULT_TEMPLATES, LETTER_TYPES, TOKEN_KEYS, renderTokens, unknownTokens, missingTokens } from '../shared/letters.ts';
import type { LetterTemplate } from '../shared/letters.ts';
import { letterPdf } from './pdf.ts';

export const lettersRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

const fmt = (d?: string | null) => {
  if (!d) return '';
  const dt = new Date(d.length === 10 ? d + 'T00:00:00Z' : d);
  return Number.isNaN(dt.getTime()) ? d : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: d.length === 10 ? 'UTC' : 'Asia/Kolkata' });
};
const inr = (n: unknown) => (n === null || n === undefined || n === '' || Number.isNaN(Number(n)) ? '' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const isAdmin = (u: SessionUser) => (u.role === 'super_admin' || u.role === 'hr') && can(u, 'letters', 'create');
const company = () => getSetting<Row>('company', {});

// ───────── templates ─────────
export function templates(): LetterTemplate[] {
  const saved = getSetting<LetterTemplate[]>('letter_templates', []);
  const byKey = new Map(saved.map((t) => [t.key, t]));
  return [...DEFAULT_TEMPLATES.map((d) => byKey.get(d.key) ?? d), ...saved.filter((t) => !DEFAULT_TEMPLATES.some((d) => d.key === t.key))];
}
function checkTemplate(b: Row, partial = false): Partial<LetterTemplate> {
  const out: Partial<LetterTemplate> = {};
  if (!partial || b.name !== undefined) { out.name = str(b.name, 80); if (!out.name) bad('Template name is required.'); }
  if (!partial || b.letter_type !== undefined) { if (!LETTER_TYPES.includes(b.letter_type)) bad('Choose the letter type.'); out.letter_type = b.letter_type; }
  if (!partial || b.subject !== undefined) { out.subject = str(b.subject, 160); if (!out.subject) bad('Subject is required.'); }
  if (!partial || b.body !== undefined) { out.body = String(b.body ?? '').replace(/\r/g, '').slice(0, 12000).trim(); if (out.body.length < 20) bad('Write the letter body.'); }
  const unknown = unknownTokens(`${out.subject ?? ''} ${out.body ?? ''}`);
  if (unknown.length) bad(`Unknown token(s): ${unknown.map((k) => `{{${k}}}`).join(', ')}.`);
  if (b.active !== undefined) out.active = !!b.active;
  return out;
}
function saveTemplates(list: LetterTemplate[]) { setSetting('letter_templates', list.filter((t) => !t.builtin || JSON.stringify(t) !== JSON.stringify(DEFAULT_TEMPLATES.find((d) => d.key === t.key)))); }

lettersRouter.get('/letters/templates', h((req, res) => {
  const u = req.user;
  if (!can(u, 'letters', 'view')) forbid();
  res.json({ templates: templates(), tokens: TOKEN_KEYS, can_manage: isAdmin(u) });
}));
lettersRouter.post('/letters/templates', h((req, res) => {
  const u = req.user;
  if (!isAdmin(u)) forbid('Only HR and the Super Administrator manage letter templates.');
  const t = checkTemplate(req.body ?? {}) as LetterTemplate;
  const list = templates();
  const key = 'custom_' + crypto.randomBytes(4).toString('hex');
  const tpl: LetterTemplate = { ...t, key, active: t.active ?? true, version: 1, updated_at: now(), updated_by: u.name };
  saveTemplates([...list, tpl]);
  audit(u, 'LETTER_TEMPLATE_CREATED', 'letter_template', key, { name: tpl.name, type: tpl.letter_type });
  res.status(201).json(tpl);
}));
lettersRouter.put('/letters/templates/:key', h((req, res) => {
  const u = req.user;
  if (!isAdmin(u)) forbid('Only HR and the Super Administrator manage letter templates.');
  const list = templates();
  const i = list.findIndex((t) => t.key === req.params.key);
  if (i < 0) notFound('Template not found');
  const before = list[i];
  const patch = checkTemplate(req.body ?? {}, true);
  if (before.builtin && patch.letter_type && patch.letter_type !== before.letter_type) bad('The letter type of a standard template cannot change.');
  const next: LetterTemplate = { ...before, ...patch, version: (before.version ?? 1) + 1, updated_at: now(), updated_by: u.name };
  const hist = getSetting<Row[]>('letter_template_history', []);
  hist.push({ key: before.key, version: before.version ?? 1, saved_at: now(), by: u.name, template: before });
  setSetting('letter_template_history', hist.slice(-200));
  list[i] = next;
  saveTemplates(list);
  audit(u, 'LETTER_TEMPLATE_UPDATED', 'letter_template', before.key, { name: next.name, version: next.version, changed: Object.keys(patch) });
  res.json(next);
}));

// ───────── token values ─────────
const OVERRIDABLE = ['DESIGNATION', 'SALARY', 'JOINING_DATE', 'EFFECTIVE_DATE', 'LAST_WORKING_DAY', 'DETAILS'];
const DATE_TOKENS = ['JOINING_DATE', 'EFFECTIVE_DATE', 'LAST_WORKING_DAY'];
function cleanOverrides(u: SessionUser, e: Row, raw: unknown): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries((raw && typeof raw === 'object' ? raw : {}) as Row)) {
    if (!OVERRIDABLE.includes(k) || v === null || v === undefined || v === '') continue;
    if (DATE_TOKENS.includes(k)) { if (!isDate(v)) bad(`${k.replace(/_/g, ' ').toLowerCase()} must be a valid date.`); out[k] = v; }
    else if (k === 'SALARY') { if (!canSeeSalary(u, e.id)) forbid('You cannot set the salary of this employee.'); const n = Number(v); if (!(n > 0) || n > 1e8) bad('Enter a valid monthly salary.'); out[k] = n; }
    else out[k] = str(v, k === 'DETAILS' ? 3000 : 120);
  }
  return out;
}
/** token values for a letter about this employee; salary appears only where the viewer may see it */
export function tokenValues(u: SessionUser | null, e: Row, o: { issue_date?: string | null; ref_no?: string | null; overrides?: Row } = {}): { values: Row; salary_hidden: boolean } {
  const co = company();
  const branch = e.branch_id ? get('SELECT name FROM branches WHERE id = ?', e.branch_id) : null;
  const mgr = e.manager_id ? get('SELECT name FROM employees WHERE id = ?', e.manager_id) : null;
  const ov = o.overrides ?? {};
  const salaryHidden = !!u && !canSeeSalary(u, e.id);
  const values: Row = {
    COMPANY_NAME: co.legal_name || co.name || '', EMPLOYEE_NAME: e.name, EMPLOYEE_CODE: e.code, DESIGNATION: ov.DESIGNATION ?? e.designation ?? '',
    DEPARTMENT: e.department ?? '', BRANCH_NAME: branch?.name ?? '', JOINING_DATE: fmt(ov.JOINING_DATE ?? e.doj), REPORTING_MANAGER: mgr?.name ?? '',
    SALARY: salaryHidden ? '[confidential]' : inr(ov.SALARY ?? e.monthly_gross), ISSUE_DATE: fmt(o.issue_date ?? ist().date), EFFECTIVE_DATE: fmt(ov.EFFECTIVE_DATE),
    LAST_WORKING_DAY: fmt(ov.LAST_WORKING_DAY ?? e.exit_date), DETAILS: ov.DETAILS ?? '', REF_NO: o.ref_no ?? '',
  };
  return { values, salary_hidden: salaryHidden };
}
lettersRouter.get('/letters/tokens', h((req, res) => {
  const u = req.user;
  need(u, 'letters', 'create');
  const e = empFor(u, String(req.query.employee_id ?? ''));
  res.json(tokenValues(u, e, { issue_date: isDate(req.query.issue_date) ? String(req.query.issue_date) : undefined }));
}));
function empFor(u: SessionUser, id: string): Row {
  const e = empRow(id);
  if (!e || (!canSeeEmployee(u, e.id) && e.id !== u.employee_id)) notFound('Employee not found');
  if (!inEmpScope(u, e)) forbid('This employee is outside your authorised branch.');
  return e!;
}

// ───────── letters ─────────
const statusOf = (r: Row) => r.status ?? 'issued';     // letters made before the workflow were issued on creation
const isNew = (r: Row) => !!r.data.template_key;
function legacyContent(r: Row, e: Row): { subject: string; body: string; overrides: Row } {
  const t = DEFAULT_TEMPLATES.find((x) => x.letter_type === r.data.letter_type) ?? DEFAULT_TEMPLATES[0];
  const d = r.data;
  return { subject: t.subject, body: t.body, overrides: { DESIGNATION: d.designation || undefined, SALARY: d.monthly_ctc || undefined, JOINING_DATE: (['Offer', 'Appointment'].includes(d.letter_type) ? d.effective_date : null) || e.doj, EFFECTIVE_DATE: d.effective_date, LAST_WORKING_DAY: d.last_working_day, DETAILS: d.details } };
}
function rendered(u: SessionUser | null, r: Row): { subject: string; body: string; salary_hidden: boolean } {
  const e = empRow(r.employee_id)!;
  const src = isNew(r) ? { subject: r.data.subject, body: r.data.body, overrides: r.data.overrides ?? {} } : legacyContent(r, e);
  let values: Row, salaryHidden = false;
  if (r.data.values) {             // issued: the frozen values, with the salary masked for viewers without salary access
    values = { ...r.data.values };
    if (u && !canSeeSalary(u, e.id)) { values.SALARY = '[confidential]'; salaryHidden = true; }
  } else ({ values, salary_hidden: salaryHidden } = tokenValues(u, e, { issue_date: r.data.issue_date, ref_no: r.data.ref_no, overrides: src.overrides }));
  values.REF_NO = r.data.ref_no;
  return { subject: renderTokens(src.subject, values), body: renderTokens(src.body, values), salary_hidden: salaryHidden };
}
const sealOf = (r: Row, full: { subject: string; body: string }) => crypto.createHash('sha256').update([r.data.ref_no, r.employee_id, r.data.issue_date, full.subject, full.body, r.data.issued_at].join('\u241e')).digest('hex').slice(0, 16).toUpperCase();

function access(u: SessionUser, r: Row): { view: boolean; staff: boolean } {
  const e = empRow(r.employee_id);
  if (!e) return { view: false, staff: false };
  const staff = can(u, 'letters', 'view') && inEmpScope(u, e) && canSeeEmployee(u, e.id);
  const own = e.id === u.employee_id && ['issued', 'cancelled'].includes(statusOf(r));
  return { view: staff || own, staff };
}
function load(u: SessionUser, id: string): Row {
  const r = getRec('hr-letters', id);
  if (!r || !access(u, r).view) notFound('Letter not found');
  return r!;
}
function view(u: SessionUser, r: Row, full = false): Row {
  const e = empRow(r.employee_id)!;
  const st = statusOf(r), mine = r.created_by === u.id, staff = access(u, r).staff, admin = isAdmin(u) && staff;
  const out: Row = {
    id: r.id, status: st, legacy: !isNew(r), employee: { id: e.id, name: e.name, code: e.code, designation: e.designation, department: e.department, branch_id: e.branch_id },
    letter_type: r.data.letter_type, template_key: r.data.template_key ?? null, ref_no: r.data.ref_no, issue_date: r.data.issue_date,
    created_by_name: r.data.created_by_name ?? r.data.issued_by ?? null, issued_at: r.data.issued_at ?? null, updated_at: r.updated_at, created_at: r.created_at,
    can: {
      edit: staff && isNew(r) && ['draft', 'pending_approval'].includes(st) && can(u, 'letters', 'create'),
      submit: staff && isNew(r) && st === 'draft' && can(u, 'letters', 'create'),
      approve: admin && isNew(r) && st === 'pending_approval' && !mine,
      return: admin && isNew(r) && st === 'pending_approval',
      issue: admin && isNew(r) && st === 'approved',
      cancel: admin && st === 'issued' && isNew(r),
      delete: staff && isNew(r) && st === 'draft' && can(u, 'letters', 'delete'),
    },
  };
  if (full) {
    const rr = rendered(u, r);
    Object.assign(out, { subject_template: r.data.subject ?? null, body_template: r.data.body ?? null, overrides: staff ? (r.data.overrides ?? {}) : undefined,
      rendered: rr, missing: missingTokens(rr.subject + ' ' + rr.body).filter((k) => !(rr.salary_hidden && k === 'SALARY')), seal: r.data.seal ?? null, signed_by: r.data.signed_by ?? null, signed_at: r.data.signed_at ?? null,
      cancel_reason: r.data.cancel_reason ?? null, history: staff ? (r.data.history ?? []) : (r.data.history ?? []).filter((x: Row) => ['Issued', 'Cancelled'].includes(x.action)),
      legacy_data: !isNew(r) ? { designation: r.data.designation, monthly_ctc: rr.salary_hidden ? null : r.data.monthly_ctc, effective_date: r.data.effective_date, last_working_day: r.data.last_working_day, details: r.data.details } : undefined });
  }
  return out;
}
const save = (r: Row) => run('UPDATE records SET status = ?, data = ?, updated_at = ? WHERE id = ?', r.status, JSON.stringify(r.data), now(), r.id);
const hist = (r: Row, u: SessionUser, action: string, extra: Row = {}) => (r.data.history ??= []).push({ at: now(), by: u.name, action, ...extra });

lettersRouter.get('/letters', h((req, res) => {
  const u = req.user;
  const rows: Row[] = all("SELECT * FROM records WHERE collection = 'hr-letters' ORDER BY created_at DESC").map((r) => ({ ...r, data: JSON.parse(r.data) }));
  const visible = rows.filter((r) => access(u, r).view);
  const staffRows = visible.filter((r) => access(u, r).staff);
  const mine = visible.filter((r) => r.employee_id === u.employee_id && ['issued', 'cancelled'].includes(statusOf(r)));
  const action = staffRows.filter((r) => isNew(r) && ((statusOf(r) === 'pending_approval' && isAdmin(u) && r.created_by !== u.id) || (statusOf(r) === 'approved' && isAdmin(u)) || (statusOf(r) === 'draft' && r.created_by === u.id)));
  const tab = String(req.query.tab ?? 'all');
  const pick = tab === 'mine' ? mine : tab === 'action' ? action : staffRows;
  res.json({ rows: pick.map((r) => view(u, r)), counts: { all: staffRows.length, mine: mine.length, action: action.length }, staff: can(u, 'letters', 'view') });
}));
lettersRouter.get('/letters/:id', h((req, res) => res.json(view(req.user, load(req.user, String(req.params.id)), true))));

lettersRouter.post('/letters', h((req, res) => {
  const u = req.user;
  need(u, 'letters', 'create');
  const b = req.body ?? {};
  const e = empFor(u, String(b.employee_id ?? ''));
  const tpl = templates().find((t) => t.key === b.template_key);
  if (!tpl) bad('Choose a letter template.');
  if (!tpl!.active) bad('This template is inactive.');
  const issueDate = b.issue_date || ist().date;
  if (!isDate(issueDate)) bad('Issue date is not valid.');
  const subject = b.subject !== undefined ? str(b.subject, 160) : tpl!.subject;
  const body = b.body !== undefined ? String(b.body).replace(/\r/g, '').slice(0, 12000).trim() : tpl!.body;
  if (!subject || body.length < 20) bad('Subject and letter body are required.');
  const unknown = unknownTokens(subject + ' ' + body);
  if (unknown.length) bad(`Unknown token(s): ${unknown.map((k) => `{{${k}}}`).join(', ')}.`);
  const overrides = cleanOverrides(u, e, b.overrides);
  const rec = tx(() => {
    const data: Row = { letter_type: tpl!.letter_type, template_key: tpl!.key, template_version: tpl!.version ?? 1, ref_no: nextLetterRef(tpl!.letter_type), issue_date: issueDate, subject, body, overrides, created_by_name: u.name,
      history: [{ at: now(), by: u.name, action: 'Created', to: 'draft', details: tpl!.name }] };
    const r = insertRecord(COLLECTION_MAP['hr-letters'], { branch_id: e.branch_id, employee_id: e.id, status: 'draft', data, created_by: u.id });
    audit(u, 'LETTER_CREATED', 'hr-letters', r.id, { ref_no: data.ref_no, type: data.letter_type, employee: e.code }, { branch: e.branch_id, ip: req.ip });
    return r;
  });
  res.status(201).json(view(u, getRec('hr-letters', rec.id)!, true));
}));
lettersRouter.put('/letters/:id', h((req, res) => {
  const u = req.user;
  const r = load(u, String(req.params.id));
  if (!view(u, r).can.edit) forbid('This letter can no longer be edited. Cancel it and create a new one if needed.');
  const b = req.body ?? {}, e = empRow(r.employee_id)!;
  const changed: string[] = [];
  if (b.subject !== undefined) { const s = str(b.subject, 160); if (!s) bad('Subject is required.'); if (s !== r.data.subject) changed.push('subject'); r.data.subject = s; }
  if (b.body !== undefined) { const s = String(b.body).replace(/\r/g, '').slice(0, 12000).trim(); if (s.length < 20) bad('Write the letter body.'); if (s !== r.data.body) changed.push('body'); r.data.body = s; }
  if (b.issue_date !== undefined) { if (!isDate(b.issue_date)) bad('Issue date is not valid.'); if (b.issue_date !== r.data.issue_date) changed.push('issue_date'); r.data.issue_date = b.issue_date; }
  if (b.overrides !== undefined) { const o = cleanOverrides(u, e, b.overrides); if (JSON.stringify(o) !== JSON.stringify(r.data.overrides ?? {})) changed.push('overrides'); r.data.overrides = o; }
  const unknown = unknownTokens(r.data.subject + ' ' + r.data.body);
  if (unknown.length) bad(`Unknown token(s): ${unknown.map((k) => `{{${k}}}`).join(', ')}.`);
  if (!changed.length) return res.json(view(u, r, true));
  const from = r.status;
  if (from === 'pending_approval') r.status = 'draft';        // a change after submission needs a fresh approval
  hist(r, u, 'Edited', { fields: changed, ...(from !== r.status ? { from, to: r.status } : {}) });
  save(r);
  audit(u, 'LETTER_EDITED', 'hr-letters', r.id, { ref_no: r.data.ref_no, changed }, { branch: r.branch_id });
  res.json(view(u, getRec('hr-letters', r.id)!, true));
}));

function step(action: 'submit' | 'approve' | 'return' | 'issue' | 'cancel') {
  return h((req, res) => {
    const u = req.user;
    const r = load(u, String(req.params.id));
    const v = view(u, r);
    if (action === 'approve' && statusOf(r) === 'pending_approval' && r.created_by === u.id) forbid(SELF_APPROVAL);
    if (!v.can[action]) bad(`This letter cannot be ${({ submit: 'submitted', approve: 'approved', return: 'returned', issue: 'issued', cancel: 'cancelled' })[action]} now.`);
    const reason = str(req.body?.reason, 500);
    const from = r.status;
    if (action === 'submit') {
      const miss = missingTokens(rendered(u, r).subject + ' ' + rendered(u, r).body);
      if (miss.length) bad(`Fill these values before submitting: ${miss.join(', ')}.`);
      r.status = 'pending_approval';
    } else if (action === 'approve') {
      r.status = 'approved'; r.data.signed_by = u.name; r.data.signed_at = now();
    } else if (action === 'return') {
      if (reason.length < 5) bad('Give a reason for returning the letter.');
      r.status = 'draft'; r.data.signed_by = null; r.data.signed_at = null;
    } else if (action === 'issue') {
      if (r.data.issue_date > ist().date) bad('The issue date is in the future. Issue the letter on or after its issue date.');
      const e = empRow(r.employee_id)!;
      r.data.values = tokenValues(null, e, { issue_date: r.data.issue_date, ref_no: r.data.ref_no, overrides: r.data.overrides ?? {} }).values;
      r.data.issued_at = now(); r.data.issued_by = u.name;
      r.status = 'issued';
      r.data.seal = { code: sealOf(r, rendered(null, r)), at: r.data.issued_at };
    } else {
      if (reason.length < 5) bad('Give a reason for cancelling the letter.');
      r.status = 'cancelled'; r.data.cancel_reason = reason; r.data.cancelled_by = u.name; r.data.cancelled_at = now();
    }
    tx(() => {
      hist(r, u, ({ submit: 'Submitted for approval', approve: 'Approved', return: 'Returned', issue: 'Issued', cancel: 'Cancelled' })[action], { from, to: r.status, ...(reason ? { remarks: reason } : {}) });
      save(r);
      audit(u, `LETTER_${({ submit: 'SUBMITTED', approve: 'APPROVED', return: 'RETURNED', issue: 'ISSUED', cancel: 'CANCELLED' })[action]}`, 'hr-letters', r.id, { ref_no: r.data.ref_no, from, to: r.status, reason: reason || undefined }, { branch: r.branch_id, ip: req.ip });
      if (action === 'issue') notifyEmployee(r.employee_id, `${r.data.letter_type} letter issued`, `Your letter ${r.data.ref_no} is available in HR Letters.`, '/letters');
    });
    res.json(view(u, getRec('hr-letters', r.id)!, true));
  });
}
lettersRouter.post('/letters/:id/submit', step('submit'));
lettersRouter.post('/letters/:id/approve', step('approve'));
lettersRouter.post('/letters/:id/return', step('return'));
lettersRouter.post('/letters/:id/issue', step('issue'));
lettersRouter.post('/letters/:id/cancel', step('cancel'));

lettersRouter.get('/letters/:id/verify', h((req, res) => {
  const r = load(req.user, String(req.params.id));
  if (!r.data.seal) return res.json({ sealed: false, valid: false });
  res.json({ sealed: true, valid: sealOf(r, rendered(null, r)) === r.data.seal.code, code: r.data.seal.code, issued_at: r.data.issued_at, status: statusOf(r) });
}));

lettersRouter.get('/letters/:id/pdf', h((req, res) => {
  const u = req.user;
  const r = load(u, String(req.params.id));
  const e = empRow(r.employee_id)!;
  const co = company();
  const rr = rendered(u, r);
  const st = statusOf(r);
  const cert = r.data.letter_type === 'Experience';
  const body = cert ? rr.body.replace(/^TO WHOMSOEVER IT MAY CONCERN\s*/i, '') : rr.body;
  const pdf = letterPdf({
    company: { name: co.name || co.legal_name || '', legal_name: co.legal_name, address: co.address, contact: [co.phone, co.email, co.website].filter(Boolean).join(' · ') },
    ref_no: r.data.ref_no, issue_date: fmt(r.data.issue_date), to: cert ? null : { name: e.name, code: e.code }, subject: cert ? `To whomsoever it may concern — ${rr.subject}` : rr.subject, body,
    signatory: { name: co.signatory_name || 'Authorised Signatory', title: co.signatory_title, signed_by: r.data.signed_by, signed_at: r.data.signed_at ? fmt(r.data.signed_at) : null },
    seal: r.data.seal ? { code: r.data.seal.code, issued_at: fmt(r.data.issued_at) } : null,
    status_note: st === 'issued' ? null : st === 'cancelled' ? `CANCELLED — ${r.data.cancel_reason ?? ''}` : `${st.replace(/_/g, ' ').toUpperCase()} — NOT ISSUED`,
    acceptance: ['Offer', 'Appointment'].includes(r.data.letter_type),
  });
  audit(u, 'LETTER_DOWNLOADED', 'hr-letters', r.id, { ref_no: r.data.ref_no, status: st }, { branch: r.branch_id });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${String(r.data.ref_no).replace(/[^\w-]/g, '_')}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf);
}));
