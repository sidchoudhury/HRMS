// Dedicated workflow APIs: employees, lifecycle, attendance, payroll, GPS, dashboards, reports, settings, AI proxy.
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import { erpStatus, pullFromErp } from './erp.ts';
import { all, get, run, now, uid, tx, getSetting, setSetting, createBackup, listBackups, restoreBackup, backupPath } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, can, need, isGlobal, branchAllowed, frontDeskCovers, seesSensitive, empRow, inEmpScope, scopedEmployee, empScopeSql, redactEmployee, audit, verifyAuditChain,
  ist, isDate, isMonth, addDays, str, loadMatrix, saveMatrix, permissionsFor, notifyUser, notifyEmployee, SELF_APPROVAL, round2, monthDays } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { hashPassword, tempPassword, sendMail } from './auth.ts';
import { ROLES, MODULES, COLLECTION_MAP } from '../shared/collections.ts';
import type { Role } from '../shared/collections.ts';
import { balances, ensureBalances, getRules, DEFAULT_RULES, shiftFor, holidaySet, processPayroll, validatePayment, computeFnf, recs } from './domain.ts';
import { punchIn, punchOut, currentAttendance, shiftWindow } from './attendance.ts';
import { pendingApprovals, insertRecord, getRec } from './engine.ts';
import { purgeDemoData } from './purge.ts';
import { listRules, reviewRule, addRuleVersion } from './statutory.ts';
import { payrollJournal, postPayrollJournal, postingsFor } from './journal.ts';
import { punchWithPhoto, policyFor } from './photos.ts';
import { privacyCtx, privacySql, salaryVisibleSql, canSeeEmployee, canSeeSalary, guardSlip, logSensitiveAccess } from './privacy.ts';
import { listCustomRoles, createCustomRole, updateCustomRole, setCustomRoleActive } from './customRoles.ts';
import { SCOPE_STATEMENT } from '../shared/roles.ts';
import { BANK_NAME_RE } from '../shared/banks.ts';

const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
export const api = express.Router();

// ───────── Meta / RBAC ─────────
api.get('/meta', h((req, res) => {
  res.json({ permissions: permissionsFor(req.user), branches: all('SELECT * FROM branches WHERE active = 1 ORDER BY name').filter((b) => branchAllowed(req.user, b.id)), company: getSetting('company', {}), today: ist().date,
    banks: all('SELECT code, name FROM banks WHERE active = 1 ORDER BY name') });
}));
api.get('/permissions', h((req, res) => { need(req.user, 'permissions', 'view'); res.json({ matrix: loadMatrix(), modules: MODULES, roles: ROLES, custom_roles: listCustomRoles() }); }));
// Custom roles: listed to anyone who may view Role Permissions, created only by those who may edit them (server/customRoles.ts)
api.get('/roles/custom', h((req, res) => { need(req.user, 'permissions', 'view'); res.json(listCustomRoles()); }));
api.post('/roles/custom', h((req, res) => { res.status(201).json(createCustomRole(req.user, req.body, req.ip)); }));
api.patch('/roles/custom/:key', h((req, res) => { res.json(updateCustomRole(req.user, String(req.params.key), req.body, req.ip)); }));
api.post('/roles/custom/:key/deactivate', h((req, res) => { res.json(setCustomRoleActive(req.user, String(req.params.key), false, req.ip)); }));
api.post('/roles/custom/:key/activate', h((req, res) => { res.json(setCustomRoleActive(req.user, String(req.params.key), true, req.ip)); }));
api.put('/permissions', h((req, res) => {
  need(req.user, 'permissions', 'edit');
  const before = loadMatrix();
  saveMatrix(req.body?.matrix);
  const after = loadMatrix();
  const changes: Row = {};
  for (const r of ROLES) for (const m of MODULES) if (JSON.stringify(before[r][m.key]) !== JSON.stringify(after[r][m.key])) changes[`${r}.${m.key}`] = after[r][m.key];
  audit(req.user, 'RBAC_UPDATED', 'role_permissions', null, changes, { ip: req.ip });
  res.json({ matrix: after });
}));

api.get('/branches', h((_req, res) => res.json(all('SELECT * FROM branches ORDER BY name'))));
api.post('/branches', h(() => forbid('Branches are created in the ERP and synced to HRMS. They cannot be created here.')));
api.delete('/branches/:id', h(() => forbid('Branches are managed in the ERP. They cannot be deleted here.')));
/** Bank master: created in the ERP, view-only here. Company account numbers are shown in full only to Super Admin and Finance. */
api.get('/banks', h((req, res) => {
  need(req.user, 'settings', 'view');
  const full = req.user.role === 'super_admin' || req.user.role === 'finance';
  res.json(all('SELECT * FROM banks ORDER BY active DESC, name').map((b) => ({ ...b, account_no: b.account_no ? (full ? b.account_no : '•'.repeat(Math.max(0, String(b.account_no).length - 4)) + String(b.account_no).slice(-4)) : '' })));
}));
api.get('/companies', h((req, res) => {
  need(req.user, 'settings', 'view');
  res.json(all('SELECT c.*, (SELECT COUNT(*) FROM branches b WHERE b.company = c.name AND b.active = 1) AS branches FROM companies c ORDER BY c.active DESC, c.name'));
}));
/** An employee's salary bank: any bank in India. The ERP Bank master lists the company's own accounts, so it cannot limit this. */
function checkBank(name: unknown, previous?: unknown): void {
  if (!name || name === previous) return;
  if (!BANK_NAME_RE.test(String(name).trim())) bad('Enter a valid bank name (2–80 letters, digits, spaces and & . , \' ( ) / -).');
}
api.get('/erp/status', h((req, res) => { need(req.user, 'settings', 'view'); res.json(erpStatus()); }));
api.post('/erp/sync-now', h(async (req, res) => { need(req.user, 'settings', 'edit'); res.json({ result: await pullFromErp(req.user), status: erpStatus() }); }));
api.patch('/branches/:id', h((req, res) => {
  need(req.user, 'settings', 'edit');
  const b = get('SELECT * FROM branches WHERE id = ?', String(req.params.id));
  if (!b) notFound('Branch not found');
  const lat = Number(req.body?.lat ?? b!.lat), lng = Number(req.body?.lng ?? b!.lng), radius = Math.round(Number(req.body?.geofence_m ?? b!.geofence_m));
  if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) bad('Enter valid branch coordinates.');
  if (!(radius >= 50 && radius <= 5000)) bad('Geofence radius must be between 50 and 5000 metres.');
  // name, code, address and status come from the ERP; only the HRMS attendance geofence is set here
  run('UPDATE branches SET lat = ?, lng = ?, geofence_m = ? WHERE id = ?', lat, lng, radius, b!.id);
  audit(req.user, 'BRANCH_GEOFENCE_UPDATED', 'branch', b!.id, { lat, lng, geofence_m: radius }, { branch: b!.id });
  res.json(get('SELECT * FROM branches WHERE id = ?', b!.id));
}));

// ───────── Employees ─────────
const EMP_SELECT = `SELECT e.*, b.name AS branch_name, b.code AS branch_code, m.name AS manager_name, u.role AS role, u.status AS account_status, u.last_login
  FROM employees e JOIN branches b ON b.id = e.branch_id LEFT JOIN employees m ON m.id = e.manager_id LEFT JOIN users u ON u.employee_id = e.id`;

/** Minimal, non-sensitive directory for pickers (names only) — available to every signed-in user */
api.get('/employees/options', h((req, res) => {
  const pv = privacySql(req.user, 'e');
  res.json(all(`SELECT e.id, e.code, e.name, e.designation, e.department, e.branch_id, e.manager_id, e.status, e.photo_id FROM employees e WHERE e.status != 'exited' AND ${pv.sql} ORDER BY e.name`, ...pv.params).map((e) => (e.manager_id && !canSeeEmployee(req.user, e.manager_id) ? { ...e, manager_id: null } : e)));
}));
api.get('/employees', h((req, res) => {
  need(req.user, 'employees', 'view');
  const sc = empScopeSql(req.user, 'e', req.query.branch);
  res.json(all(`${EMP_SELECT} WHERE ${sc.sql} ORDER BY e.code`, ...sc.params).map((e) => redactEmployee(req.user, e)));
}));
api.get('/employees/:id', h((req, res) => {
  const e = get(`${EMP_SELECT} WHERE e.id = ?`, String(req.params.id));
  if (!e) notFound('Employee not found');
  if (e!.id !== req.user.employee_id) {
    need(req.user, 'employees', 'view');
    if (!canSeeEmployee(req.user, e!.id)) { logSensitiveAccess(req.user, e!.id, 'employee.view', 'denied', req.ip); notFound('Employee not found'); }
    if (!inEmpScope(req.user, e)) forbid('This employee is outside your authorised branch.');
    logSensitiveAccess(req.user, e!.id, 'employee.view', 'allowed', req.ip);
  }
  res.json(redactEmployee(req.user, e!));
}));

const PAN = /^[A-Z]{5}\d{4}[A-Z]$/, IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/, EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function cleanEmployee(body: Row, existing?: Row): Row {
  const v = (k: string, max = 160) => (k in body ? str(body[k], max) || null : existing?.[k] ?? null);
  const e: Row = {
    name: v('name'), email: (v('email') ?? '').toLowerCase(), phone: v('phone', 15), gender: v('gender', 20), dob: v('dob', 10), doj: v('doj', 10),
    department: v('department'), designation: v('designation'), branch_id: v('branch_id'), manager_id: v('manager_id'), shift_id: v('shift_id'),
    employment_type: v('employment_type', 30) ?? 'Full-time', monthly_gross: 'monthly_gross' in body ? Number(body.monthly_gross) : existing?.monthly_gross ?? 0,
    bank_name: v('bank_name'), bank_account: v('bank_account', 20), ifsc: (v('ifsc', 11) ?? '').toUpperCase() || null, pan: (v('pan', 10) ?? '').toUpperCase() || null,
    aadhaar: (v('aadhaar', 14) ?? '').replace(/\s/g, '') || null, uan: v('uan', 12), esi_no: v('esi_no', 17), address: v('address', 400), emergency_contact: v('emergency_contact', 160),
    personal_email: (v('personal_email') ?? '').toLowerCase() || null, official_phone: v('official_phone', 15),
    notice_days: 'notice_days' in body ? Number(body.notice_days) : existing?.notice_days ?? 30,
  };
  if (!e.name || e.name.length < 2) bad('Employee name is required.');
  if (!EMAIL.test(e.email)) bad('A valid official email is required.');
  if (!isDate(e.doj)) bad('Date of joining is required.');
  if (e.dob && (!isDate(e.dob) || e.dob >= e.doj)) bad('Date of birth must be a valid date before the joining date.');
  if (!e.branch_id || !get('SELECT id FROM branches WHERE id = ? AND active = 1', e.branch_id)) bad('Select one of the active branches.');
  if (e.manager_id && !empRow(e.manager_id)) bad('Reporting manager not found.');
  if (existing && e.manager_id === existing.id) bad('An employee cannot report to themselves.');
  if (!Number.isFinite(e.monthly_gross) || e.monthly_gross < 0 || e.monthly_gross > 5e6) bad('Monthly gross salary must be between 0 and 50,00,000.');
  if (e.phone && !/^[6-9]\d{9}$/.test(e.phone)) bad('Personal mobile must be a 10-digit Indian mobile number.');
  if (e.official_phone && !/^[6-9]\d{9}$/.test(e.official_phone)) bad('Official mobile must be a 10-digit Indian mobile number.');
  if (e.personal_email && !EMAIL.test(e.personal_email)) bad('Personal email is not a valid email address.');
  // department / designation must come from the masters (only checked when the value is being set or changed)
  for (const [key, coll, label] of [['department', 'departments', 'Department'], ['designation', 'designations', 'Designation']] as const) {
    if (!e[key] || e[key] === existing?.[key]) continue;
    const names = recs(coll).map((r) => String(r.data.name).toLowerCase());
    if (names.length && !names.includes(String(e[key]).toLowerCase())) bad(`${label} "${e[key]}" is not in the ${label} Master. Add it there first.`);
  }
  if (e.pan && !PAN.test(e.pan)) bad('PAN must be in the format ABCDE1234F.');
  if (e.aadhaar && !/^\d{12}$/.test(e.aadhaar)) bad('Aadhaar must be 12 digits.');
  if (e.ifsc && !IFSC.test(e.ifsc)) bad('IFSC must be in the format ABCD0123456.');
  if (e.bank_account && !/^\d{9,18}$/.test(e.bank_account)) bad('Bank account number must be 9–18 digits.');
  if (!Number.isInteger(e.notice_days) || e.notice_days < 0 || e.notice_days > 180) bad('Notice period must be between 0 and 180 days.');
  return e;
}
const DEFAULT_MILESTONES = ['Offer accepted & joining confirmed', 'Joining formalities completed', 'Company induction session', 'HR policy & code of conduct briefing', 'Team & reporting manager introduction', 'HRMS and systems walkthrough'];
const DEFAULT_CHECKLIST = ['Personal & emergency details verified', 'Bank details validated for payroll', 'PF / ESI nomination forms collected', 'Offer / appointment letter issued and signed', 'Employee ID card issued'];
const DEFAULT_PROVISIONING = ['Official email account', 'Laptop / desktop', 'Mobile phone & SIM', 'ID card', 'Access card / biometric enrolment', 'HRMS login credentials', 'Tools / safety kit'];
export function createLifecycle(employeeId: string, doj: string, complete = false): void {
  const mk = (labels: string[]) => labels.map((label, i) => ({ key: 'i' + i, label, done: complete, at: complete ? now() : null, by: complete ? 'System (legacy record)' : null }));
  run(`INSERT OR IGNORE INTO lifecycle (employee_id, milestones, checklist, onboarding_status, onboarding_completed_at, provisioning, probation_end, probation_status)
    VALUES (?,?,?,?,?,?,?,?)`, employeeId, JSON.stringify(mk(DEFAULT_MILESTONES)), JSON.stringify(mk(DEFAULT_CHECKLIST)), complete ? 'completed' : 'in_progress', complete ? now() : null,
    JSON.stringify(DEFAULT_PROVISIONING.map((label, i) => ({ key: 'p' + i, label, status: complete ? 'issued' : 'pending', ref: null }))), addDays(doj, 180), complete ? 'confirmed' : 'on_probation');
}
const mayGrant = (u: SessionUser, role: string): boolean => ROLES.includes(role as Role) && (u.role === 'super_admin' || (u.role === 'hr' && (role === 'employee' || role === 'manager')));

/** Creates an employee with a login and lifecycle record. Shared by the employee form and candidate conversion. */
export function createEmployee(u: SessionUser, body: Row, ip: string | undefined, privacy?: { level: number; app_access: Row | null }): { id: string; code: string; temp_password: string } {
  const e = cleanEmployee(body);
  checkBank(e.bank_name);
  const role = str(body.role) || 'employee';
  if (!mayGrant(u, role)) forbid('Only the Super Administrator can grant HR, Finance or Super Administrator roles.');
  if (get('SELECT id FROM employees WHERE lower(email) = ?', e.email) || get('SELECT id FROM users WHERE lower(email) = ?', e.email)) bad('An employee with this email already exists.');
  return tx(() => {
    // restricted / owner-private employees use their own code series, so the regular EMP sequence shows no tell-tale gaps
    const series = privacy && privacy.level >= 3 ? 'PRV' : 'EMP';
    const maxCode = all(`SELECT code FROM employees WHERE code LIKE '${series}%'`).reduce((m, r) => Math.max(m, Number(String(r.code).slice(3)) || 0), 0);
    const id = uid('emp'), code = series + String(maxCode + 1).padStart(3, '0'), t = now();
    run(`INSERT INTO employees (id, code, name, email, phone, gender, dob, doj, department, designation, branch_id, manager_id, shift_id, employment_type, status, monthly_gross,
      bank_name, bank_account, ifsc, pan, aadhaar, uan, esi_no, address, emergency_contact, notice_days, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'probation',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, code, e.name, e.email, e.phone, e.gender, e.dob, e.doj, e.department, e.designation, e.branch_id, e.manager_id, e.shift_id, e.employment_type, e.monthly_gross,
      e.bank_name, e.bank_account, e.ifsc, e.pan, e.aadhaar, e.uan, e.esi_no, e.address, e.emergency_contact, e.notice_days, t, t);
    run('UPDATE employees SET personal_email = ?, official_phone = ? WHERE id = ?', e.personal_email, e.official_phone, id);
    // privacy is set inside the same transaction, so a private employee is never visible as Level 1, even briefly
    if (privacy) run('UPDATE employees SET privacy_level = ?, app_access = ? WHERE id = ?', privacy.level, privacy.app_access ? JSON.stringify(privacy.app_access) : null, id);
    const pw = tempPassword();
    run("INSERT INTO users (id, email, employee_id, role, password_hash, status, must_change, created_at) VALUES (?,?,?,?,?,'active',1,?)", uid('usr'), e.email, id, role, hashPassword(pw), t);
    createLifecycle(id, e.doj);
    ensureBalances(id, ist().year);
    if (privacy && privacy.level > 1) audit(u, 'OWNER_PRIVATE_EMPLOYEE_CREATED', 'employee', id, { code, level: privacy.level }, { ip });
    else audit(u, 'EMPLOYEE_CREATED', 'employee', id, { code, name: e.name, branch_id: e.branch_id, designation: e.designation, role }, { branch: e.branch_id, ip });
    return { id, code, temp_password: pw };
  });
}
api.post('/employees', h((req, res) => {
  need(req.user, 'employees', 'create');
  const out = createEmployee(req.user, req.body ?? {}, req.ip);
  res.status(201).json({ ...redactEmployee(req.user, get(`${EMP_SELECT} WHERE e.id = ?`, out.id)!), temp_password: out.temp_password });
}));

/** Hired candidate → employee. Idempotent: the candidate keeps the employee id, so a retry or double click returns the same employee. */
api.post('/candidates/:id/convert', h((req, res) => {
  const u = req.user;
  need(u, 'employees', 'create');
  need(u, 'recruitment', 'view');
  const result = tx(() => {
    const c = getRec('candidates', String(req.params.id));
    if (!c || (c.branch_id && !isGlobal(u) && !inEmpScope(u, { branch_id: c.branch_id } as Row))) notFound('Candidate not found');
    const linked = c!.data.employee_id ? empRow(String(c!.data.employee_id)) : undefined;
    if (linked) return { id: linked.id as string, created: false, temp_password: undefined as string | undefined };
    if (c!.status !== 'hired') throw new HttpError(409, `Only a hired candidate can become an employee (this candidate is “${c!.status}”).`);
    const job = c!.data.job_id ? getRec('job-openings', String(c!.data.job_id)) : undefined;
    const b = req.body ?? {};
    const out = createEmployee(u, { name: c!.data.name, phone: c!.data.phone, personal_email: c!.data.email, designation: job?.data.title, department: job?.data.department,
      branch_id: c!.branch_id ?? job?.branch_id, monthly_gross: c!.data.expected_ctc ?? 0, ...b }, req.ip);
    c!.data.employee_id = out.id; c!.data.employee_code = out.code;
    run('UPDATE records SET data = ?, updated_at = ? WHERE id = ?', JSON.stringify(c!.data), now(), c!.id);
    audit(u, 'CANDIDATE_CONVERTED', 'candidates', c!.id, { employee: out.code }, { ip: req.ip });
    return { id: out.id, created: true, temp_password: out.temp_password };
  });
  res.status(result.created ? 201 : 200).json({ ...redactEmployee(u, get(`${EMP_SELECT} WHERE e.id = ?`, result.id)!), temp_password: result.temp_password, already_converted: !result.created });
}));

api.patch('/employees/:id', h((req, res) => {
  const u = req.user;
  const cur = empRow(String(req.params.id));
  if (!cur) notFound('Employee not found');
  const self = cur!.id === u.employee_id;
  const body: Row = { ...(req.body ?? {}) };
  if (!can(u, 'employees', 'edit')) {
    if (!self) forbid();
    // self-service: contact details only
    for (const k of Object.keys(body)) if (!['phone', 'personal_email', 'address', 'emergency_contact'].includes(k)) delete body[k];
  } else if (!canSeeEmployee(u, cur!.id)) notFound('Employee not found');
  else if (!inEmpScope(u, cur)) forbid();
  // a user who cannot see this salary cannot change it (and a masked/blank value must never overwrite the real one)
  if (!self && !canSeeSalary(u, cur!.id)) delete body.monthly_gross;
  for (const k of ['privacy_level', 'app_access']) delete body[k];
  if (self) {
    // nobody edits their own pay, role, statutory identity or reporting line
    for (const k of ['monthly_gross', 'role', 'manager_id', 'branch_id', 'pan', 'aadhaar', 'bank_account', 'ifsc', 'bank_name', 'doj', 'notice_days']) {
      if (k in body && String(body[k] ?? '') !== String(k === 'role' ? u.role : cur![k] ?? '')) forbid('You cannot change your own salary, role, bank / KYC identity or reporting line. Ask another administrator.');
    }
  }
  const e = cleanEmployee(body, cur);
  checkBank(e.bank_name, cur!.bank_name);
  if (get('SELECT id FROM employees WHERE lower(email) = ? AND id != ?', e.email, cur!.id)) bad('Another employee already uses this email.');
  tx(() => {
    run(`UPDATE employees SET name=?, email=?, phone=?, gender=?, dob=?, doj=?, department=?, designation=?, branch_id=?, manager_id=?, shift_id=?, employment_type=?, monthly_gross=?,
      bank_name=?, bank_account=?, ifsc=?, pan=?, aadhaar=?, uan=?, esi_no=?, address=?, emergency_contact=?, notice_days=?, updated_at=? WHERE id=?`,
      e.name, e.email, e.phone, e.gender, e.dob, e.doj, e.department, e.designation, e.branch_id, e.manager_id, e.shift_id, e.employment_type, e.monthly_gross,
      e.bank_name, e.bank_account, e.ifsc, e.pan, e.aadhaar, e.uan, e.esi_no, e.address, e.emergency_contact, e.notice_days, now(), cur!.id);
    run('UPDATE employees SET personal_email = ?, official_phone = ? WHERE id = ?', e.personal_email, e.official_phone, cur!.id);
    run('UPDATE users SET email = ? WHERE employee_id = ?', e.email, cur!.id);
    const changed = Object.keys(e).filter((k) => String(e[k] ?? '') !== String(cur![k] ?? ''));
    const SENSITIVE = ['monthly_gross', 'bank_account', 'pan', 'aadhaar', 'ifsc', 'uan', 'esi_no'];
    const details: Row = Object.fromEntries(changed.map((k) => [k, SENSITIVE.includes(k) ? '[changed]' : { from: cur![k], to: e[k] }]));
    if (typeof body.role === 'string' && !self) {
      const usr = get('SELECT id, role FROM users WHERE employee_id = ?', cur!.id);
      if (usr && usr.role !== body.role) {
        if (!mayGrant(u, body.role) || !mayGrant(u, usr.role)) forbid('Only the Super Administrator can change HR, Finance or Super Administrator roles.');
        run('UPDATE users SET role = ?, token_version = token_version + 1 WHERE id = ?', body.role, usr.id);
        details.role = { from: usr.role, to: body.role };
      }
    }
    if (Object.keys(details).length) audit(u, 'EMPLOYEE_UPDATED', 'employee', cur!.id, details, { branch: e.branch_id, ip: req.ip });
  });
  res.json(redactEmployee(u, get(`${EMP_SELECT} WHERE e.id = ?`, cur!.id)!));
}));

api.patch('/employees/:id/mapping', h((req, res) => {
  need(req.user, 'employee_mapping', 'edit');
  const cur = scopedEmployee(req.user, String(req.params.id));
  if (cur.id === req.user.employee_id) forbid('You cannot change your own branch or reporting line.');
  const b = req.body ?? {};
  const next = { branch_id: b.branch_id ?? cur.branch_id, manager_id: 'manager_id' in b ? b.manager_id || null : cur.manager_id, department: 'department' in b ? str(b.department) || null : cur.department, shift_id: 'shift_id' in b ? b.shift_id || null : cur.shift_id };
  if (!get('SELECT id FROM branches WHERE id = ? AND active = 1', next.branch_id)) bad('Select one of the active branches.');
  if (next.manager_id && (next.manager_id === cur.id || !empRow(next.manager_id))) bad('Select a valid reporting manager.');
  if (next.shift_id && !get("SELECT id FROM records WHERE collection = 'shifts' AND id = ?", next.shift_id)) bad('Shift not found.');
  run('UPDATE employees SET branch_id = ?, manager_id = ?, department = ?, shift_id = ?, updated_at = ? WHERE id = ?', next.branch_id, next.manager_id, next.department, next.shift_id, now(), cur.id);
  audit(req.user, 'EMPLOYEE_MAPPING_UPDATED', 'employee', cur.id, { from: { branch_id: cur.branch_id, manager_id: cur.manager_id, department: cur.department, shift_id: cur.shift_id }, to: next }, { branch: next.branch_id });
  res.json(redactEmployee(req.user, get(`${EMP_SELECT} WHERE e.id = ?`, cur.id)!));
}));

api.post('/employees/:id/reset-password', h((req, res) => {
  need(req.user, 'employees', 'edit');
  const e = scopedEmployee(req.user, String(req.params.id));
  if (e.id === req.user.employee_id) bad('Use “Change password” for your own account.');
  const usr = get('SELECT id, role, is_demo FROM users WHERE employee_id = ?', e.id);
  if (!usr) notFound('This employee has no login account.');
  if (!mayGrant(req.user, usr!.role)) forbid('Only the Super Administrator can reset this account.');
  if (usr!.is_demo) bad('Demo account passwords are fixed and cannot be reset.');
  const pw = tempPassword();
  run('UPDATE users SET password_hash = ?, must_change = 1, token_version = token_version + 1 WHERE id = ?', hashPassword(pw), usr!.id);
  run('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now(), usr!.id);
  audit(req.user, 'PASSWORD_RESET_BY_ADMIN', 'user', usr!.id, { employee: e.code }, { branch: e.branch_id, ip: req.ip });
  res.json({ temp_password: pw });
}));

api.get('/users/pending', h((req, res) => {
  need(req.user, 'employees', 'edit');
  const pv = privacySql(req.user, 'e');
  res.json(all(`SELECT u.id, u.email, u.created_at, e.name, e.code, e.designation, b.name AS branch_name FROM users u JOIN employees e ON e.id = u.employee_id JOIN branches b ON b.id = e.branch_id WHERE u.status = 'pending' AND ${pv.sql} ORDER BY u.created_at`, ...pv.params));
}));
api.post('/users/:id/decision', h((req, res) => {
  need(req.user, 'employees', 'edit');
  const usr = get("SELECT * FROM users WHERE id = ? AND status = 'pending'", String(req.params.id));
  if (!usr) notFound('Sign-up request not found');
  if (req.body?.approve) run("UPDATE users SET status = 'active' WHERE id = ?", usr!.id);
  else run('DELETE FROM users WHERE id = ?', usr!.id);
  audit(req.user, req.body?.approve ? 'SIGNUP_APPROVED' : 'SIGNUP_REJECTED', 'user', usr!.id, { email: usr!.email }, { ip: req.ip });
  res.json({ ok: true });
}));

// ───────── Lifecycle: onboarding (KYC vault) + provisioning / probation ─────────
const DOC_TYPES: Record<string, { label: string; mandatory: boolean }> = {
  aadhaar: { label: 'Aadhaar Card', mandatory: true }, pan: { label: 'PAN Card', mandatory: true }, bank: { label: 'Bank Proof (cancelled cheque / passbook)', mandatory: true },
  photo: { label: 'Passport Photograph', mandatory: false }, education: { label: 'Education Certificates', mandatory: false }, experience: { label: 'Experience / Relieving Letter', mandatory: false },
  address_proof: { label: 'Address Proof (utility bill / rent agreement)', mandatory: false }, payslips: { label: 'Previous Employer Payslips (last 3 months)', mandatory: false },
  offer_signed: { label: 'Signed Offer / Appointment Letter', mandatory: false }, pf_form: { label: 'PF / ESI Nomination Form (signed)', mandatory: false },
  passport: { label: 'Passport / Driving Licence', mandatory: false }, medical: { label: 'Medical Fitness Certificate', mandatory: false },
};
const POLICIES: { key: string; label: string; summary: string }[] = [
  { key: 'code_of_conduct', label: 'Code of Conduct & Workplace Discipline', summary: 'Professional behaviour, punctuality, dress code, conflict of interest and disciplinary procedure.' },
  { key: 'posh', label: 'Prevention of Sexual Harassment (POSH) Policy', summary: 'Zero tolerance for sexual harassment; how to report to the Internal Committee and the protection given to complainants.' },
  { key: 'attendance_leave', label: 'Attendance, Leave & Gate Pass Policy', summary: 'Shift timings, grace period, half-day rule, leave entitlement and approval, and gate pass for official movement.' },
  { key: 'it_security', label: 'IT, Data Security & Acceptable Use Policy', summary: 'Use of company devices, email and customer data; password hygiene; no sharing of login credentials.' },
  { key: 'confidentiality', label: 'Confidentiality & Non-Disclosure Undertaking', summary: 'Company, customer, pricing and project information must not be disclosed during or after employment.' },
];
const BGV_CHECKS: [string, string][] = [['identity', 'Identity check (Aadhaar / PAN)'], ['address', 'Address verification'], ['education', 'Education verification'],
  ['employment', 'Previous employment verification'], ['reference', 'Professional reference check'], ['court', 'Police / court record check']];
const BGV_STATUS = ['pending', 'in_progress', 'clear', 'discrepancy', 'not_required'];
function extrasOf(employeeId: string, doj: string): Row {
  const x: Row = JSON.parse(get('SELECT extras FROM lifecycle WHERE employee_id = ?', employeeId)?.extras || '{}');
  return { form: x.form ?? {}, form_submitted_at: x.form_submitted_at ?? null, nominees: x.nominees ?? [], education: x.education ?? [], employment: x.employment ?? [], declarations: x.declarations ?? {},
    acks: x.acks ?? [], bgv: BGV_CHECKS.map(([key, label]): Row => ({ status: 'pending', remarks: null, ...((x.bgv ?? []) as Row[]).find((b) => b.key === key), key, label })),
    buddy_id: x.buddy_id ?? null, first_day: x.first_day ?? {}, target_date: x.target_date ?? addDays(doj, 7), reminders: x.reminders ?? [] };
}
const saveExtras = (employeeId: string, x: Row) => run('UPDATE lifecycle SET extras = ? WHERE employee_id = ?', JSON.stringify(x), employeeId);
const nomineesOk = (n: Row[]) => n.length > 0 && Math.round(n.reduce((s, r) => s + Number(r.share || 0), 0)) === 100;
const maskNo = (s: string | null) => (s ? '•'.repeat(Math.max(0, s.length - 4)) + s.slice(-4) : null);
function lifecycleView(u: SessionUser, e: Row): Row {
  createLifecycle(e.id, e.doj);
  const l = get('SELECT * FROM lifecycle WHERE employee_id = ?', e.id)!;
  const full = seesSensitive(u) || e.id === u.employee_id;
  const docs = all('SELECT id, type, doc_number, file_name, mime, status, remarks, uploaded_at, verified_by, verified_at FROM documents WHERE employee_id = ? ORDER BY uploaded_at', e.id)
    .map((d): Row => ({ ...d, doc_number: full ? d.doc_number : maskNo(d.doc_number), label: DOC_TYPES[d.type]?.label ?? d.type }));
  const kyc = Object.entries(DOC_TYPES).filter(([, v]) => v.mandatory).map(([type, v]) => ({ type, label: v.label, status: docs.find((d) => d.type === type)?.status ?? 'missing' }));
  const b = get('SELECT name FROM branches WHERE id = ?', e.branch_id);
  const x = extrasOf(e.id, e.doj);
  const done = l.onboarding_status === 'completed';
  const milestones: Row[] = JSON.parse(l.milestones), checklist: Row[] = JSON.parse(l.checklist);
  const policies = POLICIES.map((p) => ({ ...p, ack: (x.acks as Row[]).find((a) => a.key === p.key) ?? null }));
  const pending: string[] = [];
  if (!x.form_submitted_at) pending.push('Joining form not submitted');
  if (!nomineesOk(x.nominees)) pending.push('Nominee details incomplete (shares must total 100%)');
  for (const k of kyc) if (k.status !== 'verified') pending.push(`${k.label}: ${k.status === 'missing' ? 'not uploaded' : k.status === 'rejected' ? 'rejected, upload again' : 'awaiting HR verification'}`);
  const unacked = policies.filter((p) => !p.ack).length;
  if (unacked) pending.push(`${unacked} policy acknowledgement(s) pending`);
  if (milestones.some((m) => !m.done)) pending.push('Induction milestones incomplete');
  if (checklist.some((m) => !m.done)) pending.push('Final HR checklist incomplete');
  const bgvBad = (x.bgv as Row[]).filter((c) => c.status === 'discrepancy');
  if (bgvBad.length) pending.push(`Background verification discrepancy: ${bgvBad.map((c) => c.label).join(', ')}`);
  const units = [!!x.form_submitted_at, nomineesOk(x.nominees), ...kyc.map((k) => k.status === 'verified'), ...policies.map((p) => !!p.ack), ...milestones.map((m) => !!m.done), ...checklist.map((m) => !!m.done),
    ...(x.bgv as Row[]).map((c) => c.status === 'clear' || c.status === 'not_required')];
  const buddy = x.buddy_id ? empRow(x.buddy_id) : null;
  const onboarding: Row = { progress: done ? 100 : Math.round((units.filter(Boolean).length / units.length) * 100), pending: done ? [] : pending, target_date: x.target_date,
    overdue: !done && ist().date > x.target_date, policies, policies_done: policies.length - unacked, bgv: x.bgv, bgv_clear: (x.bgv as Row[]).filter((c) => c.status === 'clear' || c.status === 'not_required').length,
    buddy: buddy ? { id: buddy.id, name: buddy.name, designation: buddy.designation, phone: buddy.official_phone ?? null } : null, first_day: x.first_day, reminders: x.reminders,
    form_submitted_at: x.form_submitted_at, nominees_ok: nomineesOk(x.nominees),
    // family, nominee and employment-history details are personal data: HR / Finance / Super Admin and the employee only
    ...(full ? { form: x.form, nominees: x.nominees, education: x.education, employment: x.employment, declarations: x.declarations, restricted: false } : { form: null, nominees: [], education: [], employment: [], declarations: null, restricted: true }) };
  return { ...onboarding, employee: { id: e.id, code: e.code, name: e.name, designation: e.designation, department: e.department, doj: e.doj, branch_id: e.branch_id, branch_name: b?.name, status: e.status },
    milestones, checklist, onboarding_status: l.onboarding_status, onboarding_completed_at: l.onboarding_completed_at, onboarding_completed_by: l.onboarding_completed_by,
    documents: docs, kyc, kyc_verified: kyc.every((k) => k.status === 'verified'), doc_types: DOC_TYPES,
    provisioning: JSON.parse(l.provisioning), acknowledged_at: l.acknowledged_at, ack_name: l.ack_name, probation_end: l.probation_end, probation_status: l.probation_status, probation_remarks: l.probation_remarks, probation_by: l.probation_by,
    is_self: e.id === u.employee_id };
}
const lifeModule = (u: SessionUser) => { if (!can(u, 'onboarding', 'view') && !can(u, 'provisioning', 'view')) forbid(); };

api.get('/lifecycle', h((req, res) => {
  lifeModule(req.user);
  const sc = empScopeSql(req.user, 'e', req.query.branch);
  res.json(all(`SELECT e.* FROM employees e WHERE ${sc.sql} AND e.status != 'exited' ORDER BY e.doj DESC`, ...sc.params).map((e) => {
    const v = lifecycleView(req.user, e);
    return { employee: v.employee, onboarding_status: v.onboarding_status, kyc: v.kyc, kyc_verified: v.kyc_verified, milestones_done: v.milestones.filter((m: Row) => m.done).length, milestones_total: v.milestones.length,
      checklist_done: v.checklist.filter((m: Row) => m.done).length, checklist_total: v.checklist.length, provisioned: v.provisioning.filter((p: Row) => p.status === 'issued').length, provisioning_total: v.provisioning.length,
      acknowledged_at: v.acknowledged_at, probation_end: v.probation_end, probation_status: v.probation_status, is_self: v.is_self,
      progress: v.progress, pending_count: v.pending.length, overdue: v.overdue, target_date: v.target_date, form_submitted: !!v.form_submitted_at, policies_done: v.policies_done, policies_total: v.policies.length, bgv_clear: v.bgv_clear, bgv_total: v.bgv.length, buddy: v.buddy?.name ?? null };
  }));
}));
api.get('/lifecycle/:id', h((req, res) => { lifeModule(req.user); res.json(lifecycleView(req.user, scopedEmployee(req.user, String(req.params.id)))); }));

api.post('/lifecycle/:id/documents', h((req, res) => {
  const u = req.user;
  need(u, 'onboarding', 'create');
  const e = scopedEmployee(u, String(req.params.id));
  if (u.role === 'manager' && e.id !== u.employee_id) forbid('Managers cannot upload KYC documents for other employees.');
  const type = str(req.body?.type);
  if (!DOC_TYPES[type]) bad('Unknown document type.');
  let num = str(req.body?.doc_number, 30).replace(/\s/g, '').toUpperCase();
  if (type === 'aadhaar' && !/^\d{12}$/.test(num)) bad('Aadhaar number must be 12 digits.');
  if (type === 'pan' && !PAN.test(num)) bad('PAN must be in the format ABCDE1234F.');
  let ifsc: string | null = null;
  if (type === 'bank') {
    ifsc = str(req.body?.ifsc, 11).toUpperCase();
    if (!/^\d{9,18}$/.test(num)) bad('Bank account number must be 9–18 digits.');
    if (!IFSC.test(ifsc)) bad('IFSC must be in the format ABCD0123456.');
    if (!str(req.body?.bank_name)) bad('Bank name is required.');
    checkBank(str(req.body?.bank_name, 80));
    num = `${num}|${ifsc}|${str(req.body?.bank_name, 80)}`;
  }
  const m = /^data:(application\/pdf|image\/png|image\/jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.data_url ?? ''));
  if (!m) bad('Attach the document as a PDF, PNG or JPEG file.');
  const content = Buffer.from(m![2], 'base64');
  if (content.length > 3 * 1024 * 1024) bad('Document must be smaller than 3 MB.');
  const prev = get('SELECT id, status FROM documents WHERE employee_id = ? AND type = ?', e.id, type);
  if (prev?.status === 'verified') bad('This document is already verified. Ask HR to reject it before uploading a replacement.');
  const id = uid('doc');
  tx(() => {
    if (prev) run('DELETE FROM documents WHERE id = ?', prev.id);
    run("INSERT INTO documents (id, employee_id, type, doc_number, file_name, mime, content, status, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?,?,'submitted',?,?)", id, e.id, type, num || null, str(req.body?.file_name, 120) || `${type}.${m![1].split('/')[1]}`, m![1], content, u.name, now());
    audit(u, 'DOCUMENT_UPLOADED', 'document', id, { employee: e.code, type, size: content.length }, { branch: e.branch_id, ip: req.ip });
  });
  if (e.id === u.employee_id) for (const a of all("SELECT id FROM users WHERE role = 'hr' AND status = 'active'")) notifyUser(a.id, 'KYC document submitted', `${e.name} uploaded ${DOC_TYPES[type].label}.`, '/onboarding');
  res.status(201).json(lifecycleView(u, e));
}));
api.get('/documents/:id/file', h((req, res) => {
  const d = get('SELECT * FROM documents WHERE id = ?', String(req.params.id));
  if (!d) notFound('Document not found');
  const e = scopedEmployee(req.user, d!.employee_id);
  if (e.id !== req.user.employee_id && !seesSensitive(req.user)) forbid('Only HR can open KYC documents of other employees.');
  audit(req.user, 'DOCUMENT_VIEWED', 'document', d!.id, { employee: e.code, type: d!.type }, { branch: e.branch_id });
  res.setHeader('Content-Type', d!.mime);
  res.setHeader('Content-Disposition', `inline; filename="${String(d!.file_name).replace(/[^\w.\-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(Buffer.from(d!.content));
}));
api.post('/documents/:id/verify', h((req, res) => {
  const u = req.user;
  need(u, 'onboarding', 'approve');
  const d = get('SELECT * FROM documents WHERE id = ?', String(req.params.id));
  if (!d) notFound('Document not found');
  const e = scopedEmployee(u, d!.employee_id);
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const status = req.body?.status === 'verified' ? 'verified' : req.body?.status === 'rejected' ? 'rejected' : bad('Choose verify or reject.');
  const remarks = str(req.body?.remarks, 300);
  if (status === 'rejected' && !remarks) bad('Give a reason for rejecting the document.');
  tx(() => {
    run('UPDATE documents SET status = ?, remarks = ?, verified_by = ?, verified_at = ? WHERE id = ?', status, remarks || null, u.name, now(), d!.id);
    if (status === 'verified') {
      if (d!.type === 'aadhaar') run('UPDATE employees SET aadhaar = ?, updated_at = ? WHERE id = ?', d!.doc_number, now(), e.id);
      if (d!.type === 'pan') run('UPDATE employees SET pan = ?, updated_at = ? WHERE id = ?', d!.doc_number, now(), e.id);
      if (d!.type === 'bank') { const [acc, ifsc, bank] = String(d!.doc_number).split('|'); run('UPDATE employees SET bank_account = ?, ifsc = ?, bank_name = ?, updated_at = ? WHERE id = ?', acc, ifsc, bank, now(), e.id); }
    } else if (status === 'rejected') {
      run("UPDATE lifecycle SET onboarding_status = 'in_progress', onboarding_completed_at = NULL WHERE employee_id = ? AND ? IN ('aadhaar','pan','bank')", e.id, d!.type);
    }
    audit(u, status === 'verified' ? 'KYC_VERIFIED' : 'KYC_REJECTED', 'document', d!.id, { employee: e.code, type: d!.type, remarks }, { branch: e.branch_id, ip: req.ip });
  });
  notifyEmployee(e.id, `${DOC_TYPES[d!.type]?.label} ${status}`, remarks || `Reviewed by ${u.name}`, '/onboarding');
  res.json(lifecycleView(u, e));
}));
function toggleList(col: 'milestones' | 'checklist') {
  return h((req, res) => {
    const u = req.user;
    need(u, 'onboarding', 'edit');
    const e = scopedEmployee(u, String(req.params.id));
    if (e.id === u.employee_id) forbid(SELF_APPROVAL);
    const l = lifecycleView(u, e);
    if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
    const item = l[col].find((x: Row) => x.key === req.body?.key);
    if (!item) bad('Unknown item.');
    Object.assign(item, { done: !!req.body?.done, at: req.body?.done ? now() : null, by: req.body?.done ? u.name : null });
    run(`UPDATE lifecycle SET ${col} = ? WHERE employee_id = ?`, JSON.stringify(l[col]), e.id);
    audit(u, col === 'milestones' ? 'ONBOARDING_MILESTONE' : 'ONBOARDING_CHECKLIST', 'lifecycle', e.id, { item: item.label, done: item.done }, { branch: e.branch_id });
    res.json(lifecycleView(u, e));
  });
}
api.patch('/lifecycle/:id/milestones', toggleList('milestones'));
api.patch('/lifecycle/:id/checklist', toggleList('checklist'));
api.post('/lifecycle/:id/complete-onboarding', h((req, res) => {
  const u = req.user;
  need(u, 'onboarding', 'approve');
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const l = lifecycleView(u, e);
  if (l.onboarding_status === 'completed') bad('Onboarding is already completed.');
  const missing = l.kyc.filter((k: Row) => k.status !== 'verified').map((k: Row) => k.label);
  if (missing.length) bad(`Mandatory KYC not verified: ${missing.join(', ')}.`);
  if (l.milestones.some((m: Row) => !m.done)) bad('All induction milestones must be completed first.');
  if (l.checklist.some((m: Row) => !m.done)) bad('The final HR checklist is incomplete.');
  if (!l.form_submitted_at) bad('The employee joining form has not been submitted.');
  if (!l.nominees_ok) bad('Nominee details are incomplete: at least one nominee with shares totalling 100% is required.');
  if (l.policies_done < l.policies.length) bad('The employee has not acknowledged all company policies.');
  if (l.bgv.some((c: Row) => c.status === 'discrepancy')) bad('A background verification check is marked as discrepancy. Resolve it before completing onboarding.');
  run("UPDATE lifecycle SET onboarding_status = 'completed', onboarding_completed_at = ?, onboarding_completed_by = ? WHERE employee_id = ?", now(), u.name, e.id);
  audit(u, 'ONBOARDING_COMPLETED', 'lifecycle', e.id, { employee: e.code }, { branch: e.branch_id, ip: req.ip });
  notifyEmployee(e.id, 'Onboarding completed', 'Welcome aboard! Your onboarding has been signed off by HR.', '/onboarding');
  res.json(lifecycleView(u, e));
}));

// ── Joining form: personal & family details, nominees, education, previous employment, statutory declarations
const cleanList = (v: unknown, keys: [string, number][], max: number): Row[] => (Array.isArray(v) ? v : []).slice(0, max)
  .map((r: Row) => Object.fromEntries(keys.map(([k, n]) => [k, str(r?.[k], n)]))).filter((r) => Object.values(r).some(Boolean));
api.put('/lifecycle/:id/joining-form', h((req, res) => {
  const u = req.user;
  const e = scopedEmployee(u, String(req.params.id));
  const self = e.id === u.employee_id;
  if (!self && !(can(u, 'onboarding', 'edit') && seesSensitive(u))) forbid('Only the employee or HR can fill the joining form.');
  createLifecycle(e.id, e.doj);
  if (get('SELECT onboarding_status s FROM lifecycle WHERE employee_id = ?', e.id)!.s === 'completed') bad('Onboarding is completed; the joining form is locked.');
  const b: Row = req.body ?? {};
  const f: Row = Object.fromEntries(['father_name', 'mother_name', 'marital_status', 'spouse_name', 'blood_group', 'nationality', 'emergency_name', 'emergency_relation', 'emergency_phone'].map((k) => [k, str(b.form?.[k], 120)]));
  f.current_address = str(b.form?.current_address, 400); f.permanent_address = str(b.form?.permanent_address, 400);
  const nominees = cleanList(b.nominees, [['name', 120], ['relation', 40], ['dob', 10], ['share', 6]], 5).map((n): Row => ({ ...n, share: Number(n.share) || 0 }));
  const education = cleanList(b.education, [['qualification', 120], ['institute', 160], ['year', 4], ['score', 20]], 8);
  const employment = cleanList(b.employment, [['company', 160], ['designation', 120], ['from', 10], ['to', 10], ['reason', 200]], 8);
  const d: Row = { pf_previous_member: !!b.declarations?.pf_previous_member, previous_uan: str(b.declarations?.previous_uan, 12), previous_esi_no: str(b.declarations?.previous_esi_no, 17),
    tax_regime: b.declarations?.tax_regime === 'old' ? 'old' : 'new', declaration_true: !!b.declarations?.declaration_true };
  if (f.emergency_phone && !/^[6-9]\d{9}$/.test(f.emergency_phone)) bad('Emergency contact number must be a 10-digit Indian mobile number.');
  if (d.previous_uan && !/^\d{12}$/.test(d.previous_uan)) bad('UAN must be 12 digits.');
  for (const n of nominees) {
    if (!n.name || !n.relation) bad('Each nominee needs a name and relationship.');
    if (n.dob && !isDate(n.dob)) bad('Nominee date of birth is not a valid date.');
    if (!(n.share > 0 && n.share <= 100)) bad('Each nominee share must be between 1 and 100%.');
  }
  for (const r of employment) if ((r.from && !isDate(r.from)) || (r.to && !isDate(r.to)) || (r.from && r.to && r.from > r.to)) bad('Previous employment dates are not valid.');
  const submit = !!b.submit;
  if (submit) {
    for (const [k, label] of [['father_name', "Father's name"], ['current_address', 'Current address'], ['permanent_address', 'Permanent address'], ['emergency_name', 'Emergency contact name'], ['emergency_phone', 'Emergency contact number']]) if (!f[k]) bad(`${label} is required to submit the joining form.`);
    if (!nomineesOk(nominees)) bad('Add at least one nominee; nominee shares must total exactly 100%.');
    if (!education.length) bad('Add at least your highest qualification.');
    if (d.pf_previous_member && !d.previous_uan) bad('Enter your previous UAN, or untick "previously a PF member".');
    if (!d.declaration_true) bad('Tick the declaration to confirm the details are true and complete.');
  }
  const x = extrasOf(e.id, e.doj);
  tx(() => {
    saveExtras(e.id, { ...x, form: f, nominees, education, employment, declarations: d, form_submitted_at: submit ? now() : x.form_submitted_at, form_by: u.name });
    if (submit) {
      run('UPDATE employees SET address = ?, emergency_contact = ?, uan = COALESCE(NULLIF(uan, \'\'), ?), updated_at = ? WHERE id = ?', f.current_address,
        `${f.emergency_name}${f.emergency_relation ? ` (${f.emergency_relation})` : ''} ${f.emergency_phone}`.trim(), d.previous_uan || null, now(), e.id);
      audit(u, 'JOINING_FORM_SUBMITTED', 'lifecycle', e.id, { employee: e.code, nominees: nominees.length, education: education.length, employment: employment.length, tax_regime: d.tax_regime }, { branch: e.branch_id, ip: req.ip });
    }
  });
  if (submit && self) for (const a of all("SELECT id FROM users WHERE role = 'hr' AND status = 'active'")) notifyUser(a.id, 'Joining form submitted', `${e.name} (${e.code}) submitted the joining form.`, '/onboarding');
  res.json(lifecycleView(u, e));
}));
api.post('/lifecycle/:id/policies/:key', h((req, res) => {
  const u = req.user;
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id !== u.employee_id) forbid('Only the employee can acknowledge company policies for themselves.');
  const p = POLICIES.find((q) => q.key === req.params.key);
  if (!p) notFound('Policy not found');
  createLifecycle(e.id, e.doj);
  const x = extrasOf(e.id, e.doj);
  if ((x.acks as Row[]).some((a) => a.key === p!.key)) bad('You have already acknowledged this policy.');
  const name = str(req.body?.name, 120);
  if (!req.body?.agree || name.toLowerCase() !== String(e.name).toLowerCase()) bad('Type your full name exactly as on record and tick the declaration to acknowledge.');
  saveExtras(e.id, { ...x, acks: [...x.acks, { key: p!.key, at: now(), name }] });
  audit(u, 'POLICY_ACKNOWLEDGED', 'lifecycle', e.id, { policy: p!.label }, { branch: e.branch_id, ip: req.ip });
  res.json(lifecycleView(u, e));
}));
api.patch('/lifecycle/:id/bgv', h((req, res) => {
  const u = req.user;
  need(u, 'onboarding', 'approve');
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  createLifecycle(e.id, e.doj);
  const x = extrasOf(e.id, e.doj);
  const c = (x.bgv as Row[]).find((k) => k.key === req.body?.key);
  if (!c) bad('Unknown verification check.');
  const status = BGV_STATUS.includes(req.body?.status) ? req.body.status : bad('Invalid status.');
  const remarks = str(req.body?.remarks, 300);
  if (status === 'discrepancy' && !remarks) bad('Describe the discrepancy that was found.');
  Object.assign(c!, { status, remarks: remarks || null, at: now(), by: u.name });
  tx(() => {
    saveExtras(e.id, x);
    if (status === 'discrepancy') run("UPDATE lifecycle SET onboarding_status = 'in_progress', onboarding_completed_at = NULL WHERE employee_id = ?", e.id);
    audit(u, 'BGV_UPDATED', 'lifecycle', e.id, { check: c!.label, status, remarks }, { branch: e.branch_id, ip: req.ip });
  });
  res.json(lifecycleView(u, e));
}));
api.patch('/lifecycle/:id/plan', h((req, res) => {
  const u = req.user;
  need(u, 'onboarding', 'edit');
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  createLifecycle(e.id, e.doj);
  const x = extrasOf(e.id, e.doj);
  const buddyId = str(req.body?.buddy_id) || null;
  if (buddyId && (buddyId === e.id || !empRow(buddyId))) bad('Choose another active employee as the buddy.');
  const target = str(req.body?.target_date, 10) || x.target_date;
  if (!isDate(target) || target < e.doj) bad('Target completion date must be on or after the joining date.');
  const fd: Row = { report_time: str(req.body?.first_day?.report_time, 5), venue: str(req.body?.first_day?.venue, 160), report_to: str(req.body?.first_day?.report_to, 120), notes: str(req.body?.first_day?.notes, 400) };
  if (fd.report_time && !/^\d{2}:\d{2}$/.test(fd.report_time)) bad('Reporting time is not valid.');
  saveExtras(e.id, { ...x, buddy_id: buddyId, target_date: target, first_day: fd });
  audit(u, 'ONBOARDING_PLAN_UPDATED', 'lifecycle', e.id, { buddy: buddyId ? empRow(buddyId)!.name : null, target_date: target, first_day: fd }, { branch: e.branch_id });
  if (buddyId && buddyId !== x.buddy_id) {
    notifyEmployee(buddyId, 'You are an onboarding buddy', `Please help ${e.name} (${e.designation ?? 'new joiner'}) settle in from ${e.doj}.`, '/org-chart');
    notifyEmployee(e.id, 'Your onboarding buddy', `${empRow(buddyId)!.name} will help you settle in. Details are in your onboarding page.`, '/onboarding');
  }
  res.json(lifecycleView(u, e));
}));
api.post('/lifecycle/:id/remind', h((req, res) => {
  const u = req.user;
  need(u, 'onboarding', 'edit');
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id === u.employee_id) forbid('You cannot send a reminder to yourself.');
  const v = lifecycleView(u, e);
  if (!v.pending.length) bad('Nothing is pending for this employee.');
  const x = extrasOf(e.id, e.doj);
  saveExtras(e.id, { ...x, reminders: [...x.reminders, { at: now(), by: u.name }].slice(-20) });
  notifyEmployee(e.id, 'Onboarding reminder from HR', `Please complete: ${v.pending.slice(0, 4).join('; ')}${v.pending.length > 4 ? '…' : ''}`, '/onboarding');
  audit(u, 'ONBOARDING_REMINDER_SENT', 'lifecycle', e.id, { pending: v.pending.length }, { branch: e.branch_id });
  res.json(lifecycleView(u, e));
}));
api.patch('/lifecycle/:id/provisioning', h((req, res) => {
  const u = req.user;
  need(u, 'provisioning', 'edit');
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const l = lifecycleView(u, e);
  const item = l.provisioning.find((x: Row) => x.key === req.body?.key);
  if (!item) bad('Unknown provisioning item.');
  const status = ['issued', 'pending', 'not_required'].includes(req.body?.status) ? req.body.status : bad('Invalid status.');
  Object.assign(item, { status, ref: str(req.body?.ref, 80) || null, at: now(), by: u.name });
  tx(() => {
    // any change after acknowledgement requires the employee to acknowledge again
    run('UPDATE lifecycle SET provisioning = ?, acknowledged_at = NULL, ack_name = NULL WHERE employee_id = ?', JSON.stringify(l.provisioning), e.id);
    audit(u, 'PROVISIONING_UPDATED', 'lifecycle', e.id, { item: item.label, status, ref: item.ref }, { branch: e.branch_id });
  });
  res.json(lifecycleView(u, e));
}));
api.post('/lifecycle/:id/acknowledge', h((req, res) => {
  const u = req.user;
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id !== u.employee_id) forbid('Only the employee can acknowledge receipt of their own provisioned items.');
  const l = lifecycleView(u, e);
  if (l.provisioning.some((p: Row) => p.status === 'pending')) bad('Some items are still pending issue. You can acknowledge once every item is issued or marked not required.');
  const name = str(req.body?.name, 120);
  if (!req.body?.agree || name.toLowerCase() !== String(e.name).toLowerCase()) bad('Type your full name exactly as on record and tick the declaration to acknowledge.');
  run('UPDATE lifecycle SET acknowledged_at = ?, ack_name = ? WHERE employee_id = ?', now(), name, e.id);
  audit(u, 'PROVISIONING_ACKNOWLEDGED', 'lifecycle', e.id, { items: l.provisioning.filter((p: Row) => p.status === 'issued').map((p: Row) => p.label) }, { branch: e.branch_id, ip: req.ip });
  res.json(lifecycleView(u, e));
}));
api.post('/lifecycle/:id/probation', h((req, res) => {
  const u = req.user;
  need(u, 'provisioning', 'approve');
  const e = scopedEmployee(u, String(req.params.id));
  if (e.id === u.employee_id) forbid(SELF_APPROVAL);
  const l = lifecycleView(u, e);
  if (l.probation_status === 'confirmed') bad('This employee is already confirmed.');
  const remarks = str(req.body?.remarks, 400);
  if (req.body?.action === 'confirm') {
    if (u.role === 'manager') forbid('Managers can recommend an extension; confirmation is issued by HR.');
    if (l.onboarding_status !== 'completed') bad('Complete onboarding and KYC before confirming probation.');
    tx(() => {
      run("UPDATE lifecycle SET probation_status = 'confirmed', probation_remarks = ?, probation_by = ? WHERE employee_id = ?", remarks || null, u.name, e.id);
      run("UPDATE employees SET status = 'active', updated_at = ? WHERE id = ? AND status = 'probation'", now(), e.id);
      audit(u, 'PROBATION_CONFIRMED', 'lifecycle', e.id, { remarks }, { branch: e.branch_id, ip: req.ip });
    });
    notifyEmployee(e.id, 'Probation confirmed', 'Congratulations — your employment has been confirmed.', '/provisioning');
  } else if (req.body?.action === 'extend') {
    const to = req.body?.extend_to;
    if (!isDate(to) || to <= l.probation_end) bad('New probation end date must be after the current end date.');
    if (!remarks) bad('Give a reason for extending probation.');
    run("UPDATE lifecycle SET probation_status = 'extended', probation_end = ?, probation_remarks = ?, probation_by = ? WHERE employee_id = ?", to, remarks, u.name, e.id);
    audit(u, 'PROBATION_EXTENDED', 'lifecycle', e.id, { from: l.probation_end, to, remarks }, { branch: e.branch_id, ip: req.ip });
    notifyEmployee(e.id, 'Probation extended', `Your probation now ends on ${to}.`, '/provisioning');
  } else bad('Choose confirm or extend.');
  res.json(lifecycleView(u, e));
}));

// ───────── Attendance ─────────
const selfEmp = (u: SessionUser): Row => { const e = empRow(u.employee_id); if (!e) bad('Your login is not linked to an employee record.'); return e!; };
function todayState(e: Row) {
  // “today” is the current shift: after midnight a night-shift worker still sees (and closes) the shift that began yesterday
  const { shift_date: date, attendance } = currentAttendance(e);
  const shift = shiftFor(e), w = shiftWindow(e, date);
  return { date, shift_date: date, calendar_date: ist().date, attendance, shift, photo_policy: policyFor(e), shift_window: { start: w.start.toISOString(), end: w.end.toISOString(), overnight: w.overnight, timezone: w.tz },
    rules: getRules(), holiday: holidaySet(e.branch_id).get(date) ?? null,
    leave: recs('leave-requests', "AND employee_id = ? AND status = 'approved'", e.id).find((l) => l.data.from_date <= date && l.data.to_date >= date)?.data ?? null };
}
api.get('/attendance/today', h((req, res) => { need(req.user, 'attendance', 'view'); res.json(todayState(selfEmp(req.user))); }));
api.post('/attendance/punch-in', h(async (req, res) => {
  need(req.user, 'attendance', 'create');
  const e = selfEmp(req.user);
  const row = await punchWithPhoto(req.user, e, 'in', req.body, 'web');
  audit(req.user, 'PUNCH_IN', 'attendance', row.id, { date: row.date, status: row.status, late_minutes: row.late_minutes }, { branch: e.branch_id, ip: req.ip });
  res.json(todayState(e));
}));
api.post('/attendance/punch-out', h(async (req, res) => {
  need(req.user, 'attendance', 'create');
  const e = selfEmp(req.user);
  const row = await punchWithPhoto(req.user, e, 'out', req.body, 'web');
  audit(req.user, 'PUNCH_OUT', 'attendance', row.id, { date: row.date, status: row.status, work_minutes: row.work_minutes }, { branch: e.branch_id, ip: req.ip });
  res.json(todayState(e));
}));
api.get('/attendance', h((req, res) => {
  const u = req.user;
  need(u, 'attendance', 'view');
  const { month } = ist();
  const from = isDate(req.query.from) ? req.query.from : `${month}-01`;
  const to = isDate(req.query.to) ? req.query.to : ist().date;
  const sc = req.query.mine === '1' ? { sql: 'e.id = ?', params: [u.employee_id ?? '-'] } : empScopeSql(u, 'e', req.query.branch);
  const extra = typeof req.query.employee_id === 'string' && req.query.employee_id ? ' AND e.id = ?' : '';
  res.json(all(`SELECT a.*, e.name AS employee_name, e.code AS employee_code, b.name AS branch_name FROM attendance a JOIN employees e ON e.id = a.employee_id JOIN branches b ON b.id = e.branch_id
    WHERE ${sc.sql}${extra} AND a.date BETWEEN ? AND ? ORDER BY a.date DESC, e.code LIMIT 5000`, ...sc.params, ...(extra ? [String(req.query.employee_id)] : []), from, to));
}));
/** Today's roster for the user's scope: who is in, late, on leave or not yet punched */
api.get('/attendance/board', h((req, res) => {
  need(req.user, 'attendance', 'view');
  const { date } = ist();
  const sc = empScopeSql(req.user, 'e', req.query.branch);
  const onLeave = new Set(recs('leave-requests', "AND status = 'approved'").filter((l) => l.data.from_date <= date && l.data.to_date >= date).map((l) => l.employee_id));
  res.json(all(`SELECT e.id, e.code, e.name, e.designation, e.photo_id, b.name AS branch_name, a.punch_in, a.punch_out, a.status, a.late_minutes, a.work_minutes, a.source
    FROM employees e JOIN branches b ON b.id = e.branch_id LEFT JOIN attendance a ON a.id = COALESCE((SELECT o.id FROM attendance o WHERE o.employee_id = e.id AND o.punch_out IS NULL AND o.status != 'missing_punch' AND o.date >= ? ORDER BY o.punch_in DESC LIMIT 1), (SELECT t.id FROM attendance t WHERE t.employee_id = e.id AND t.date = ?)) WHERE ${sc.sql} AND e.status != 'exited' ORDER BY e.name`, addDays(date, -1), date, ...sc.params)
    .map((r) => ({ ...r, state: r.punch_in ? r.status : onLeave.has(r.id) ? 'on_leave' : 'not_in' })));
}));
function kioskEmployee(u: SessionUser, code: unknown): Row {
  need(u, 'kiosk', 'create');
  const e = get('SELECT * FROM employees WHERE upper(code) = ?', str(code, 20).toUpperCase());
  if (!e || e.status === 'exited' || !canSeeEmployee(u, e.id)) notFound('No active employee with this Employee ID.');
  if (!inEmpScope(u, e) && !frontDeskCovers(u, e!.branch_id)) forbid('This employee belongs to another branch.');
  return e!;
}
api.get('/attendance/kiosk/lookup', h((req, res) => {
  const e = kioskEmployee(req.user, req.query.code);
  const b = get('SELECT name FROM branches WHERE id = ?', e.branch_id);
  res.json({ employee: { id: e.id, code: e.code, name: e.name, designation: e.designation, branch_name: b?.name, photo_id: e.photo_id }, ...todayState(e) });
}));
api.post('/attendance/kiosk', h(async (req, res) => {
  const e = kioskEmployee(req.user, req.body?.code);
  const row = await punchWithPhoto(req.user, e, req.body?.action === 'out' ? 'out' : 'in', { photo: req.body?.photo, photo_exception: req.body?.photo_exception }, 'kiosk');
  if (req.body?.action === 'out') run("UPDATE attendance SET note = COALESCE(note, '') || ' Kiosk punch-out' WHERE id = ?", row.id);
  audit(req.user, req.body?.action === 'out' ? 'KIOSK_PUNCH_OUT' : 'KIOSK_PUNCH_IN', 'attendance', row.id, { employee: e.code, date: row.date, status: row.status }, { branch: e.branch_id, ip: req.ip });
  res.json({ employee: { id: e.id, code: e.code, name: e.name, designation: e.designation }, ...todayState(e) });
}));

api.get('/leave-balances', h((req, res) => {
  need(req.user, 'leave', 'view');
  const id = typeof req.query.employee_id === 'string' && req.query.employee_id ? req.query.employee_id : req.user.employee_id;
  const e = scopedEmployee(req.user, id ?? '-');
  res.json(balances(e.id, Number(req.query.year) || ist().year));
}));

// ───────── Settings ─────────
api.get('/settings/attendance-rules', h((_req, res) => res.json(getRules())));
api.put('/settings/attendance-rules', h((req, res) => {
  need(req.user, 'rules', 'edit');
  const b = req.body ?? {};
  const cur = getRules();
  const r = { grace_minutes: Math.round(Number(b.grace_minutes)), half_day_cutoff: str(b.half_day_cutoff), min_hours_full_day: Number(b.min_hours_full_day), allow_remote_punch: b.allow_remote_punch !== false,
    overtime_min_minutes: b.overtime_min_minutes == null ? cur.overtime_min_minutes : Math.round(Number(b.overtime_min_minutes)),
    overtime_pay_multiplier: b.overtime_pay_multiplier == null ? cur.overtime_pay_multiplier : Number(b.overtime_pay_multiplier) };
  if (!(r.overtime_min_minutes >= 0 && r.overtime_min_minutes <= 240)) bad('Minimum overtime must be 0–240 minutes.');
  if (!(r.overtime_pay_multiplier >= 0 && r.overtime_pay_multiplier <= 3)) bad('Overtime pay multiplier must be between 0 (unpaid) and 3.');
  if (!(r.grace_minutes >= 0 && r.grace_minutes <= 120)) bad('Grace period must be 0–120 minutes.');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.half_day_cutoff)) bad('Half-day cut-off must be a valid time.');
  if (!(r.min_hours_full_day >= 1 && r.min_hours_full_day <= 12)) bad('Minimum hours for a full day must be between 1 and 12.');
  audit(req.user, 'ATTENDANCE_RULES_UPDATED', 'settings', 'attendance_rules', { from: getRules(), to: r });
  setSetting('attendance_rules', r);
  res.json({ ...DEFAULT_RULES, ...r });
}));
api.get('/settings/company', h((_req, res) => res.json(getSetting('company', {}))));
api.put('/settings/company', h((req, res) => {
  need(req.user, 'settings', 'edit');
  // the company profile is owned by the ERP; only the letter signatory is an HRMS setting
  const out: Row = { ...getSetting<Row>('company', {}) };
  for (const k of ['signatory_name', 'signatory_title']) out[k] = str(req.body?.[k], 300);
  setSetting('company', out);
  audit(req.user, 'COMPANY_PROFILE_UPDATED', 'settings', 'company', out, { ip: req.ip });
  res.json(out);
}));
api.get('/settings/smtp', h((req, res) => {
  need(req.user, 'settings', 'view');
  const s = getSetting<Row>('smtp', {});
  res.json({ host: s.host ?? '', port: s.port ?? 587, user: s.user ?? '', from: s.from ?? '', has_password: !!s.pass });
}));
api.put('/settings/smtp', h((req, res) => {
  need(req.user, 'settings', 'edit');
  const prev = getSetting<Row>('smtp', {});
  const s = { host: str(req.body?.host, 120), port: Number(req.body?.port) || 587, user: str(req.body?.user, 160), from: str(req.body?.from, 160), pass: typeof req.body?.pass === 'string' && req.body.pass ? req.body.pass : prev.pass ?? '' };
  if (s.host && !/^[a-z0-9.\-]+$/i.test(s.host)) bad('Enter a valid SMTP host name.');
  if (!(s.port > 0 && s.port < 65536)) bad('Enter a valid SMTP port.');
  setSetting('smtp', s);
  audit(req.user, 'SMTP_CONFIG_UPDATED', 'settings', 'smtp', { host: s.host, port: s.port, user: s.user, from: s.from }, { ip: req.ip });
  res.json({ host: s.host, port: s.port, user: s.user, from: s.from, has_password: !!s.pass });
}));
api.post('/settings/smtp/test', h(async (req, res) => {
  need(req.user, 'settings', 'edit');
  try {
    const sent = await sendMail(req.user.email, 'INDO HRMS — SMTP test', 'SMTP is configured correctly for INDO HRMS.');
    if (!sent) bad('Save an SMTP host first.');
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'SMTP test failed: ' + (e as Error).message);
  }
  res.json({ ok: true, message: `Test email sent to ${req.user.email}.` });
}));
api.get('/backups', h((req, res) => { need(req.user, 'settings', 'view'); res.json(listBackups()); }));
api.post('/backups', h((req, res) => {
  need(req.user, 'settings', 'edit');
  const b = createBackup('manual');
  audit(req.user, 'BACKUP_CREATED', 'backup', b.name, { size: b.size }, { ip: req.ip });
  res.status(201).json(b);
}));
api.get('/system/demo-data', h((req, res) => {
  need(req.user, 'settings', 'view');
  const n = (sql: string) => Number(get(sql)!.c);
  res.json({ removed: getSetting<boolean>('demo_data_removed', false),
    sample_employees: n("SELECT count(*) c FROM employees WHERE id GLOB 'emp_emp0[0-9][0-9]' "),
    demo_logins: n('SELECT count(*) c FROM users WHERE is_demo = 1') });
}));
api.post('/system/purge-demo-data', h((req, res) => {
  need(req.user, 'settings', 'edit');
  if (req.user.role !== 'super_admin') forbid('Only a Super Admin can remove demo data.');
  if (req.body?.confirm !== 'REMOVE DEMO DATA') bad('Type REMOVE DEMO DATA to confirm.');
  res.json(purgeDemoData(req.user, { ip: req.ip }));
}));
api.get('/backups/:name/download', h((req, res) => {
  need(req.user, 'settings', 'edit');
  let file = '';
  try { file = backupPath(String(req.params.name)); } catch { bad('Invalid backup name.'); }
  if (!fs.existsSync(file)) notFound('Backup not found');
  audit(req.user, 'BACKUP_DOWNLOADED', 'backup', String(req.params.name), {}, { ip: req.ip });
  res.download(file);
}));
api.post('/backups/:name/restore', h((req, res) => {
  need(req.user, 'settings', 'edit');
  if (req.body?.confirm !== 'RESTORE') bad('Type RESTORE to confirm.');
  const actor = { ...req.user };
  try { restoreBackup(String(req.params.name)); } catch (e) { bad((e as Error).message); }
  audit(actor, 'BACKUP_RESTORED', 'backup', String(req.params.name), { note: 'Database replaced from backup; a pre-restore backup was taken automatically.' }, { ip: req.ip });
  res.json({ ok: true });
}));
/** Audit rows about employees hidden from this user (and owner-vault actions) are withheld; the hash chain itself is verified server-side */
function auditVisible(u: SessionUser, rows: Row[]): Row[] {
  const ctx = privacyCtx(u);
  if (ctx.owner) return rows;
  const hidden = [...ctx.hidden];
  const marks = hidden.length ? all(`SELECT id, code FROM employees WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(hidden)).flatMap((e) => [String(e.id), `"${e.code}"`]) : [];
  return rows.filter((r) => !String(r.action).startsWith('OWNER_') && !marks.some((m) => r.entity_id === m || String(r.details ?? '').includes(m)));
}
api.get('/audit-logs', h((req, res) => {
  const u = req.user;
  if (u.role !== 'super_admin' && u.role !== 'hr') forbid('Only HR and the Super Administrator can read the audit trail.');
  const where: string[] = ['1=1'], p: string[] = [];
  if (typeof req.query.entity === 'string' && req.query.entity) { where.push('entity = ?'); p.push(req.query.entity); }
  if (typeof req.query.q === 'string' && req.query.q) { where.push('(action LIKE ? OR actor_name LIKE ? OR details LIKE ?)'); const q = `%${req.query.q}%`; p.push(q, q, q); }
  res.json({ rows: auditVisible(u, all(`SELECT id, at, actor_name, actor_role, action, entity, entity_id, branch_id, details, hash FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 500`, ...p)), chain: u.role === 'super_admin' ? verifyAuditChain() : null });
}));

// ───────── Payroll ─────────
const payrollWide = (u: SessionUser) => ['super_admin', 'finance', 'hr'].includes(u.role) && can(u, 'payroll', 'view');
const runViewAll = (r: Row): Row => ({ ...r, totals: r.totals ? JSON.parse(r.totals) : null, processed_by_name: get('SELECT e.name FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', r.processed_by ?? '')?.name ?? null,
  approved_by_name: get('SELECT e.name FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', r.approved_by ?? '')?.name ?? null,
  paid_count: get("SELECT count(*) c FROM payslips WHERE run_id = ? AND payment_status = 'paid'", r.id)!.c, slip_count: get('SELECT count(*) c FROM payslips WHERE run_id = ?', r.id)!.c });
/** Run summary as this user may see it: totals and counts are recomputed over the payslips they are authorised for */
function runView(r: Row, u: SessionUser): Row {
  const base = runViewAll(r);
  const ctx = privacyCtx(u);
  if (!ctx.salaryHidden.size) return base;
  const slips = all('SELECT employee_id, gross, deductions, net, payment_status, data FROM payslips WHERE run_id = ?', r.id).filter((p) => !ctx.hidden.has(p.employee_id));
  const pay = slips.filter((p) => !ctx.salaryHidden.has(p.employee_id));
  if (pay.length === base.slip_count) return base;
  const t: Row = { employees: 0, gross: 0, deductions: 0, net: 0, employer_pf: 0, employer_esi: 0, lop_days: 0, missing_punches: 0, overtime_hours: 0 };
  for (const p of pay) {
    const d = JSON.parse(p.data);
    t.employees++; t.gross += p.gross; t.deductions += p.deductions; t.net += p.net;
    t.employer_pf += d.employer?.pf ?? 0; t.employer_esi += d.employer?.esi ?? 0; t.lop_days += d.attendance?.lop ?? 0; t.missing_punches += d.attendance?.missing_punch ?? 0; t.overtime_hours += d.attendance?.overtime_hours ?? 0;
  }
  for (const k of Object.keys(t)) t[k] = round2(t[k]);
  return { ...base, totals: { ...t, confidential_excluded: slips.length - pay.length, scope: SCOPE_STATEMENT }, slip_count: slips.length, paid_count: slips.filter((p) => p.payment_status === 'paid').length };
}
const slipView = (p: Row, withData = false) => ({ id: p.id, run_id: p.run_id, employee_id: p.employee_id, month: p.month, gross: p.gross, deductions: p.deductions, net: p.net, payment_status: p.payment_status,
  payment_mode: p.payment_mode, payment_ref: p.payment_ref, payment_date: p.payment_date, paid_by: p.paid_by, employee_name: p.employee_name, employee_code: p.employee_code, branch_name: p.branch_name, run_status: p.run_status,
  ...(withData ? { data: JSON.parse(p.data) } : { lop: JSON.parse(p.data).attendance.lop, payable: JSON.parse(p.data).attendance.payable }) });
/** A payslip row whose amounts this user may not see: identity and payment status only */
const confidentialSlip = (p: Row) => ({ id: p.id, run_id: p.run_id, employee_id: p.employee_id, month: p.month, gross: null, deductions: null, net: null, payment_status: p.payment_status,
  payment_mode: null, payment_ref: null, payment_date: null, paid_by: null, employee_name: p.employee_name, employee_code: p.employee_code, branch_name: p.branch_name, run_status: p.run_status, lop: null, payable: null, confidential: true });
const SLIP_SQL = `SELECT p.*, e.name AS employee_name, e.code AS employee_code, b.name AS branch_name, r.status AS run_status FROM payslips p JOIN employees e ON e.id = p.employee_id
  JOIN payroll_runs r ON r.id = p.run_id LEFT JOIN branches b ON b.id = p.branch_id`;

api.get('/payroll-runs', h((req, res) => {
  need(req.user, 'payroll', 'view');
  res.json(payrollWide(req.user) ? all('SELECT * FROM payroll_runs ORDER BY month DESC').map((r) => runView(r, req.user)) : []);
}));
api.post('/payroll-runs', h((req, res) => {
  need(req.user, 'payroll', 'create');
  if (!payrollWide(req.user)) forbid();
  res.status(201).json(runView(processPayroll(String(req.body?.month ?? ''), req.user), req.user));
}));
api.get('/payroll-runs/:id', h((req, res) => {
  need(req.user, 'payroll', 'view');
  if (!payrollWide(req.user)) forbid('Payroll registers are restricted to Finance, HR and the Super Administrator.');
  const r = get('SELECT * FROM payroll_runs WHERE id = ?', String(req.params.id));
  if (!r) notFound('Payroll run not found');
  const b = req.query.branch;
  const slips = all(`${SLIP_SQL} WHERE p.run_id = ? ${typeof b === 'string' && b && b !== 'all' ? 'AND p.branch_id = ?' : ''} ORDER BY e.code`, r!.id, ...(typeof b === 'string' && b && b !== 'all' ? [b] : []));
  res.json({ run: runView(r!, req.user), payslips: slips.map((s) => guardSlip(req.user, s)).filter((s): s is Row => !!s).map((s) => s.confidential ? confidentialSlip(s) : slipView(s)), scope: SCOPE_STATEMENT });
}));
// ───────── Payroll accounting journal (balanced, idempotent ERP posting outbox; no live ERP write adapter) ─────────
const financeOnly = (u: SessionUser) => { need(u, 'payroll', 'view'); if (!['super_admin', 'finance'].includes(u.role)) forbid('Payroll journals are restricted to Finance and the Super Administrator.'); };
api.get('/payroll-runs/:id/journal', h((req, res) => { financeOnly(req.user); res.json({ journal: payrollJournal(String(req.params.id)), postings: postingsFor(String(req.params.id)) }); }));
api.post('/payroll-runs/:id/journal/post', h((req, res) => {
  financeOnly(req.user);
  const p = postPayrollJournal(String(req.params.id));
  audit(req.user, 'PAYROLL_JOURNAL_POST', 'payroll_run', String(req.params.id), { key: p.idem_key, status: p.status, attempts: p.attempts, ref: p.external_ref }, { ip: req.ip });
  res.json(p);
}));

// ───────── Statutory payroll rules (effective-dated, reviewed) ─────────
api.get('/statutory-rules', h((req, res) => {
  need(req.user, 'payroll', 'view');
  if (!payrollWide(req.user)) forbid();
  res.json(listRules());
}));
api.post('/statutory-rules', h((req, res) => {
  const u = req.user;
  need(u, 'payroll', 'edit');
  const r = addRuleVersion(req.body ?? {}, u, isDate);
  audit(u, 'STATUTORY_RULE_ADDED', 'statutory_rule', r.id as string, { kind: r.kind, jurisdiction: r.jurisdiction, effective_from: r.effective_from, source: r.source, params: r.params }, { ip: req.ip });
  res.status(201).json(r);
}));
api.post('/statutory-rules/:id/review', h((req, res) => {
  const u = req.user;
  need(u, 'payroll', 'view');
  const r = reviewRule(String(req.params.id), u, String(req.body?.notes ?? ''));
  audit(u, 'STATUTORY_RULE_REVIEWED', 'statutory_rule', r.id as string, { kind: r.kind, jurisdiction: r.jurisdiction, effective_from: r.effective_from, notes: r.review_notes }, { ip: req.ip });
  res.json(r);
}));
api.post('/payroll-runs/:id/decision', h((req, res) => {
  const u = req.user;
  need(u, 'payroll', 'approve');
  if (u.role !== 'super_admin') forbid('Payroll is approved by the Super Administrator.');
  const r = get('SELECT * FROM payroll_runs WHERE id = ?', String(req.params.id));
  if (!r) notFound('Payroll run not found');
  if (r!.status !== 'processed') throw new HttpError(409, `Payroll is “${r!.status}” and cannot be actioned.`);
  if (r!.processed_by === u.id) { audit(u, 'SELF_APPROVAL_BLOCKED', 'payroll_run', r!.id, { month: r!.month }); forbid(SELF_APPROVAL); }
  const approve = req.body?.action === 'approve';
  const pendingMissing = Number(JSON.parse(r!.totals ?? '{}').missing_punches) || 0;
  if (approve && pendingMissing > 0 && req.body?.acknowledge_missing_punches !== true)
    throw new HttpError(409, `${pendingMissing} attendance day(s) in this payroll have a missing punch-out and are paid as loss of pay. Correct them and reprocess, or confirm you have reviewed them.`);
  if (approve) {
    // payroll review gate: every statutory rule the run used must have been reviewed by a named reviewer
    const ruleIds = (JSON.parse(r!.totals ?? '{}').rule_ids ?? []) as string[];
    if (!ruleIds.length) throw new HttpError(409, 'This payroll was calculated before statutory rules were versioned. Reprocess it, then approve.');
    const open = ruleIds.map((id) => get('SELECT kind, jurisdiction, effective_from, status FROM statutory_rules WHERE id = ?', id)).filter((x) => !x || x.status !== 'reviewed');
    if (open.length) throw new HttpError(409, `Payroll review required: ${open.length} statutory rule(s) used by this run have not been reviewed (${open.map((x) => x ? `${x.kind} ${x.jurisdiction}` : 'deleted rule').join(', ')}). Review them under Payroll → Statutory rules, then approve.`);
  }
  const remarks = str(req.body?.remarks, 400);
  if (!approve && !remarks) bad('Give a reason for sending payroll back.');
  run('UPDATE payroll_runs SET status = ?, approved_by = ?, approved_at = ?, remarks = ? WHERE id = ?', approve ? 'approved' : 'rejected', u.id, now(), remarks || null, r!.id);
  audit(u, approve ? 'PAYROLL_APPROVED' : 'PAYROLL_REJECTED', 'payroll_run', r!.id, { month: r!.month, remarks, totals: JSON.parse(r!.totals ?? '{}') }, { ip: req.ip });
  if (r!.processed_by) notifyUser(r!.processed_by, `Payroll ${r!.month} ${approve ? 'approved' : 'sent back'}`, approve ? 'Record salary payments with UTR / NEFT / RTGS / cash receipt details.' : remarks, '/payroll');
  if (approve) for (const s of all('SELECT employee_id FROM payslips WHERE run_id = ?', r!.id)) notifyEmployee(s.employee_id, `Payslip for ${r!.month} is available`, 'Your salary slip has been approved.', '/payroll');
  res.json(runView(get('SELECT * FROM payroll_runs WHERE id = ?', r!.id)!, req.user));
}));
api.post('/payslips/:id/pay', h((req, res) => {
  const u = req.user;
  need(u, 'payroll', 'edit');
  if (!payrollWide(u)) forbid();
  const p = get(`${SLIP_SQL} WHERE p.id = ?`, String(req.params.id));
  if (!p || !canSeeSalary(u, p.employee_id)) notFound('Payslip not found');
  if (p!.run_status !== 'approved') throw new HttpError(409, 'Payments can be recorded only after the Super Administrator approves the payroll.');
  if (p!.payment_status === 'paid') throw new HttpError(409, 'Payment is already recorded for this payslip.');
  if (p!.employee_id === u.employee_id) { audit(u, 'SELF_APPROVAL_BLOCKED', 'payslip', p!.id, { month: p!.month }); forbid('You cannot record your own salary payment. Another authorised payroll user must do this.'); }
  const pay = validatePayment(req.body ?? {});
  if (pay.payment_date < `${p!.month}-01`) bad(`Payment date cannot be before the payroll month (${p!.month}).`);
  if (pay.payment_mode !== 'Cash Receipt' && get('SELECT id FROM payslips WHERE payment_ref = ? AND payment_mode != ?', pay.payment_ref, 'Cash Receipt')) bad('This bank reference is already recorded against another payslip.');
  tx(() => {
    run("UPDATE payslips SET payment_status = 'paid', payment_mode = ?, payment_ref = ?, payment_date = ?, paid_by = ?, paid_at = ? WHERE id = ?", pay.payment_mode, pay.payment_ref, pay.payment_date, u.name, now(), p!.id);
    for (const emi of JSON.parse(p!.data).loan_emis ?? []) {
      const loan = recs('loans', 'AND id = ?', emi.loan_id)[0];
      if (!loan) continue;
      const outstanding = Math.max(0, round2(Number(loan.data.outstanding) - emi.amount));
      (loan.data.repayments ??= []).push({ month: p!.month, amount: emi.amount, payslip: p!.id });
      run('UPDATE records SET status = ?, data = ?, updated_at = ? WHERE id = ?', outstanding <= 0 ? 'closed' : 'disbursed', JSON.stringify({ ...loan.data, outstanding }), now(), loan.id);
    }
    if (!get("SELECT id FROM payslips WHERE run_id = ? AND payment_status != 'paid'", p!.run_id)) run("UPDATE payroll_runs SET status = 'paid' WHERE id = ?", p!.run_id);
    audit(u, 'SALARY_PAYMENT_RECORDED', 'payslip', p!.id, { employee: p!.employee_code, month: p!.month, net: p!.net, ...pay }, { branch: p!.branch_id, ip: req.ip });
  });
  notifyEmployee(p!.employee_id, `Salary for ${p!.month} paid`, `${pay.payment_mode} · Ref ${pay.payment_ref}`, '/payroll');
  res.json(slipView(get(`${SLIP_SQL} WHERE p.id = ?`, p!.id)!));
}));
api.get('/payslips', h((req, res) => {
  need(req.user, 'payroll', 'view');
  const rows = all(`${SLIP_SQL} WHERE p.employee_id = ? AND r.status IN ('approved','paid') ORDER BY p.month DESC`, req.user.employee_id ?? '-');
  res.json(rows.map((s) => slipView(s)));
}));
api.get('/payslips/:id', h((req, res) => {
  need(req.user, 'payroll', 'view');
  const p = get(`${SLIP_SQL} WHERE p.id = ?`, String(req.params.id));
  if (!p) notFound('Payslip not found');
  const own = p!.employee_id === req.user.employee_id && ['approved', 'paid'].includes(p!.run_status);
  if (!own && !payrollWide(req.user)) notFound('Payslip not found');
  if (!own && !canSeeSalary(req.user, p!.employee_id)) { logSensitiveAccess(req.user, p!.employee_id, 'payslip.view', 'denied', req.ip); notFound('Payslip not found'); }
  if (!own) logSensitiveAccess(req.user, p!.employee_id, 'payslip.view', 'allowed', req.ip);
  if (!own) audit(req.user, 'PAYSLIP_VIEWED', 'payslip', p!.id, { employee: p!.employee_code, month: p!.month }, { branch: p!.branch_id });
  res.json({ ...slipView(p!, true), company: getSetting('company', {}) });
}));

// ───────── Full & Final ─────────
api.post('/fnf/calculate', h((req, res) => {
  need(req.user, 'fnf', 'view');
  const fe = scopedEmployee(req.user, String(req.body?.employee_id ?? ''));
  if (!canSeeSalary(req.user, fe.id) && fe.id !== req.user.employee_id) forbid('This employee\'s salary is confidential. The owner or a Confidential Payroll Officer must prepare the settlement.');
  res.json(computeFnf(fe, req.body ?? {}));
}));
api.post('/fnf', h((req, res) => {
  const u = req.user;
  need(u, 'fnf', 'create');
  const e = scopedEmployee(u, String(req.body?.employee_id ?? ''));
  if (e.id === u.employee_id) forbid('You cannot prepare your own Full & Final settlement.');
  if (recs('fnf-settlements', "AND employee_id = ? AND status IN ('pending','approved','paid')", e.id).length) bad('A settlement already exists for this employee.');
  const calc = computeFnf(e, req.body ?? {});
  const rec = insertRecord(COLLECTION_MAP['fnf-settlements'], { branch_id: e.branch_id, employee_id: e.id, created_by: u.id,
    data: { ...calc, remarks: str(req.body?.remarks, 400), prepared_by: u.name, history: [{ at: now(), by: u.name, action: 'Prepared', to: 'pending' }] } });
  audit(u, 'FNF_PREPARED', 'fnf-settlements', rec.id, { employee: e.code, net_payable: calc.net_payable }, { branch: e.branch_id, ip: req.ip });
  for (const a of all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' AND id != ?", u.id)) notifyUser(a.id, 'F&F settlement awaiting approval', `${e.name} (${e.code})`, '/fnf');
  res.status(201).json({ id: rec.id });
}));

// ───────── GPS telemetry ─────────
function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, toRad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(toRad(lat2 - lat1) / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
api.post('/gps/pings', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'create');
  const e = selfEmp(u);
  const lat = Number(req.body?.lat), lng = Number(req.body?.lng);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) bad('Invalid coordinates.');
  const b = get('SELECT * FROM branches WHERE id = ?', e.branch_id)!;
  const dist = Math.round(distanceM(lat, lng, b.lat, b.lng));
  const inside = dist <= b.geofence_m ? 1 : 0;
  const last = get('SELECT inside FROM gps_pings WHERE employee_id = ? ORDER BY id DESC LIMIT 1', e.id);
  run('INSERT INTO gps_pings (employee_id, lat, lng, accuracy, at, inside) VALUES (?,?,?,?,?,?)', e.id, lat, lng, Number(req.body?.accuracy) || null, now(), inside);
  let event: string | null = null;
  if (last && last.inside !== inside) {
    event = inside ? 'ENTER' : 'EXIT';
    insertRecord(COLLECTION_MAP['geofence-events'], { branch_id: e.branch_id, employee_id: e.id, created_by: u.id, data: { event, branch_name: b.name, at: now(), distance_m: dist } });
  }
  res.status(201).json({ inside: !!inside, distance_m: dist, branch: b.name, event });
}));
api.get('/gps/latest', h((req, res) => {
  need(req.user, 'gps', 'view');
  const sc = empScopeSql(req.user, 'e', req.query.branch);
  res.json(all(`SELECT g.employee_id, g.lat, g.lng, g.accuracy, g.at, g.inside, e.name, e.code, e.designation, b.name AS branch_name FROM gps_pings g JOIN employees e ON e.id = g.employee_id JOIN branches b ON b.id = e.branch_id
    WHERE g.id IN (SELECT max(id) FROM gps_pings GROUP BY employee_id) AND ${sc.sql} ORDER BY g.at DESC`, ...sc.params));
}));
api.get('/gps/history', h((req, res) => {
  need(req.user, 'gps', 'view');
  const e = scopedEmployee(req.user, String(req.query.employee_id ?? req.user.employee_id ?? ''));
  const date = isDate(req.query.date) ? req.query.date : ist().date;
  const from = new Date(Date.parse(date + 'T00:00:00Z') - 5.5 * 3600e3).toISOString();
  const to = new Date(Date.parse(date + 'T00:00:00Z') + 18.5 * 3600e3).toISOString();
  res.json(all('SELECT lat, lng, accuracy, at, inside FROM gps_pings WHERE employee_id = ? AND at >= ? AND at < ? ORDER BY id', e.id, from, to));
}));

// ───────── Celebrations / search / notifications ─────────
api.get('/celebrations', h((req, res) => {
  need(req.user, 'celebrations', 'view');
  const today = ist().date, year = Number(today.slice(0, 4));
  const out: Row[] = [];
  const pv = privacySql(req.user, 'e');
  for (const e of all(`SELECT e.id, e.name, e.designation, e.dob, e.doj, b.name AS branch_name FROM employees e JOIN branches b ON b.id = e.branch_id WHERE e.status != 'exited' AND ${pv.sql}`, ...pv.params)) {
    for (const [type, src] of [['birthday', e.dob], ['anniversary', e.doj]] as const) {
      if (!src) continue;
      let next = `${year}${String(src).slice(4)}`;
      if (next < today) next = `${year + 1}${String(src).slice(4)}`;
      const years = Number(next.slice(0, 4)) - Number(String(src).slice(0, 4));
      if (type === 'anniversary' && years < 1) continue;
      const inDays = Math.round((Date.parse(next) - Date.parse(today)) / 864e5);
      if (inDays <= 60) out.push({ employee_id: e.id, name: e.name, designation: e.designation, branch_name: e.branch_name, type, date: next, in_days: inDays, years: type === 'anniversary' ? years : null });
    }
  }
  res.json(out.sort((a, b) => a.in_days - b.in_days));
}));
api.post('/celebrations/wish', h((req, res) => {
  need(req.user, 'celebrations', 'view');
  const e = empRow(String(req.body?.employee_id ?? ''));
  if (!e) notFound('Employee not found');
  const msg = str(req.body?.message, 280);
  if (!msg) bad('Write a short wish first.');
  notifyEmployee(e!.id, `${req.user.name} sent you a wish 🎉`, msg, '/celebrations');
  res.json({ ok: true });
}));
api.get('/search', h((req, res) => {
  const q = str(req.query.q, 60);
  if (q.length < 2 || !can(req.user, 'employees', 'view')) { res.json([]); return; }
  const sc = empScopeSql(req.user, 'e');
  const like = `%${q}%`;
  res.json(all(`SELECT e.id, e.code, e.name, e.designation, b.name AS branch_name FROM employees e JOIN branches b ON b.id = e.branch_id WHERE ${sc.sql} AND (e.name LIKE ? OR e.code LIKE ? OR e.designation LIKE ? OR e.department LIKE ?) ORDER BY e.name LIMIT 8`, ...sc.params, like, like, like, like));
}));
api.get('/notifications', h((req, res) => {
  res.json({ items: all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 40', req.user.id), unread: get('SELECT count(*) c FROM notifications WHERE user_id = ? AND read = 0', req.user.id)!.c });
}));
api.post('/notifications/read', h((req, res) => {
  if (req.body?.id) run('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?', Number(req.body.id), req.user.id);
  else run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
  res.json({ ok: true });
}));

// ───────── Dossier ─────────
api.get('/employees/:id/dossier', h((req, res) => {
  const u = req.user;
  need(u, 'dossier', 'view');
  const e = get(`${EMP_SELECT} WHERE e.id = ?`, String(req.params.id));
  if (!e) notFound('Employee not found');
  const self = e!.id === u.employee_id;
  if (!self && !canSeeEmployee(u, e!.id)) { logSensitiveAccess(u, e!.id, 'dossier.view', 'denied', req.ip); notFound('Employee not found'); }
  if (!self && (u.role === 'employee' || !inEmpScope(u, e))) forbid('This dossier is outside your access.');
  if (!self) logSensitiveAccess(u, e!.id, 'dossier.view', 'allowed', req.ip);
  const pay = self || (seesSensitive(u) && canSeeSalary(u, e!.id));
  const year = ist().year;
  const coll = (name: string) => recs(name, 'AND employee_id = ? ORDER BY created_at DESC LIMIT 100', e!.id).map((r) => ({ id: r.id, status: r.status, data: (({ history: _h, receipt: _r, image: _i, ...d }) => d)(r.data), created_at: r.created_at }));
  if (!self) audit(u, 'DOSSIER_VIEWED', 'employee', e!.id, { code: e!.code }, { branch: e!.branch_id });
  res.json({
    profile: redactEmployee(u, e!), lifecycle: lifecycleView(u, e!),
    attendance: all('SELECT date, punch_in, punch_out, status, work_minutes, late_minutes, source FROM attendance WHERE employee_id = ? ORDER BY date DESC LIMIT 62', e!.id),
    leave_balances: balances(e!.id, year), leaves: coll('leave-requests'),
    payslips: pay ? all(`${SLIP_SQL} WHERE p.employee_id = ? ${seesSensitive(u) ? '' : "AND r.status IN ('approved','paid')"} ORDER BY p.month DESC`, e!.id).map((s) => slipView(s)) : null,
    loans: pay ? coll('loans') : null, assets: coll('assets'), tools: coll('lab-tools'), gate_passes: coll('gate-passes'), letters: seesSensitive(u) ? coll('hr-letters') : [],
    audit: u.role === 'super_admin' || u.role === 'hr' ? auditVisible(u, all("SELECT at, actor_name, action, entity, details FROM audit_logs WHERE entity_id = ? OR details LIKE ? ORDER BY id DESC LIMIT 100", e!.id, `%"${e!.code}"%`)) : null,
  });
}));

// ───────── Dashboards (every figure is computed live from the database) ─────────
api.get('/dashboard', h((req, res) => {
  const u = req.user;
  need(u, 'dashboard', 'view');
  const { date, month } = ist();
  const out: Row = { role: u.role, today: date };
  const me = empRow(u.employee_id);
  if (me) {
    const hol = recs('holidays').filter((x) => (!x.branch_id || x.branch_id === me.branch_id) && x.data.date >= date).sort((a, b) => a.data.date.localeCompare(b.data.date)).slice(0, 5).map((x) => x.data);
    const lastSlip = get(`${SLIP_SQL} WHERE p.employee_id = ? AND r.status IN ('approved','paid') ORDER BY p.month DESC LIMIT 1`, me.id);
    const mine = (c: string, st: string[]) => get(`SELECT count(*) c FROM records WHERE collection = ? AND employee_id = ? AND status IN (${st.map(() => '?').join(',')})`, c, me.id, ...st)!.c as number;
    const mAtt = all('SELECT status, count(*) c FROM attendance WHERE employee_id = ? AND date LIKE ? GROUP BY status', me.id, month + '%');
    out.me = {
      today: todayState(me), balances: balances(me.id, ist().year), upcoming_holidays: hol,
      last_payslip: lastSlip ? { id: lastSlip.id, month: lastSlip.month, net: lastSlip.net, payment_status: lastSlip.payment_status } : null,
      pending: { leave: mine('leave-requests', ['pending']), expenses: mine('expenses', ['pending', 'approved']), gate_passes: mine('gate-passes', ['pending', 'approved', 'out']), tickets: mine('tickets', ['open', 'in_progress']), tasks: mine('tasks', ['todo', 'in_progress', 'review']) },
      month_attendance: Object.fromEntries(mAtt.map((r) => [r.status, r.c])),
      announcements: recs('announcements', 'ORDER BY created_at DESC LIMIT 30').filter((a) => !a.branch_id || a.branch_id === me.branch_id || isGlobal(u)).sort((a, b) => Number(!!b.data.pinned) - Number(!!a.data.pinned)).slice(0, 5).map((a) => ({ id: a.id, ...a.data, history: undefined })),
    };
  }
  if (u.role !== 'employee') {
    const sc = empScopeSql(u, 'e', req.query.branch);
    const emps = all(`SELECT e.id, e.status, e.branch_id, e.department, e.doj FROM employees e WHERE ${sc.sql} AND e.status != 'exited'`, ...sc.params);
    const ids = new Set(emps.map((e) => e.id));
    const inScope = (r: Row) => ids.has(r.employee_id);
    const att = all('SELECT employee_id, status, date FROM attendance WHERE date >= ?', addDays(date, -6)).filter(inScope);
    const todayAtt = att.filter((a) => a.date === date);
    const leaves = recs('leave-requests').filter(inScope);
    const onLeave = leaves.filter((l) => l.status === 'approved' && l.data.from_date <= date && l.data.to_date >= date).length;
    const life = all('SELECT employee_id, onboarding_status, probation_status, probation_end FROM lifecycle').filter(inScope);
    const count = (c: string, st: string[]) => recs(c).filter((r) => st.includes(r.status) && (r.employee_id ? inScope(r) : isGlobal(u) || !r.branch_id || r.branch_id === u.branch_id)).length;
    out.org = {
      headcount: emps.length, on_probation: emps.filter((e) => e.status === 'probation').length, on_notice: emps.filter((e) => e.status === 'notice').length,
      new_joiners_30d: emps.filter((e) => e.doj >= addDays(date, -30)).length,
      present_today: todayAtt.length, late_today: todayAtt.filter((a) => a.status === 'late').length, half_day_today: todayAtt.filter((a) => a.status === 'half_day').length, on_leave_today: onLeave,
      not_in_today: Math.max(0, emps.length - todayAtt.length - onLeave),
      trend: Array.from({ length: 7 }, (_, i) => addDays(date, i - 6)).map((d) => ({ date: d, present: att.filter((a) => a.date === d).length, late: att.filter((a) => a.date === d && a.status === 'late').length })),
      by_branch: all('SELECT id, name, code FROM branches WHERE active = 1 ORDER BY name').map((b): Row => ({ ...b, count: emps.filter((e) => e.branch_id === b.id).length })).filter((b) => isGlobal(u) || b.id === u.branch_id),
      by_department: Object.entries(emps.reduce((m: Row, e) => { m[e.department ?? 'Unassigned'] = (m[e.department ?? 'Unassigned'] ?? 0) + 1; return m; }, {})).map(([name, c]) => ({ name, count: c })),
      approvals: pendingApprovals(u),
      onboarding_in_progress: life.filter((l) => l.onboarding_status !== 'completed').length,
      probation_due_30d: life.filter((l) => l.probation_status !== 'confirmed' && l.probation_end <= addDays(date, 30)).length,
      open_tickets: count('tickets', ['open', 'in_progress']), open_positions: count('job-openings', ['open']), active_gate_passes: count('gate-passes', ['approved', 'out', 'returned']),
      leave_pending: leaves.filter((l) => l.status === 'pending').length,
    };
    if (payrollWide(u)) {
      const runs = all('SELECT * FROM payroll_runs ORDER BY month DESC LIMIT 6').map((r) => runView(r, u));
      const sumRecs = (c: string, st: string[], key: string) => recs(c).filter((r) => st.includes(r.status)).reduce((s, r) => s + (Number(r.data[key]) || 0), 0);
      out.finance = {
        runs: runs.reverse(), current_month: month, current_run: runs.find((r) => r.month === month) ?? null,
        monthly_gross_commitment: (() => { const sv = salaryVisibleSql(u, 'e'); return all(`SELECT sum(e.monthly_gross) s FROM employees e WHERE e.status != 'exited' AND ${sv.sql}`, ...sv.params)[0].s ?? 0; })(),
        unpaid_payslips: (() => { const sv = salaryVisibleSql(u, 'e'); return get(`SELECT count(*) c, coalesce(sum(p.net),0) s FROM payslips p JOIN payroll_runs r ON r.id = p.run_id JOIN employees e ON e.id = p.employee_id WHERE r.status = 'approved' AND p.payment_status = 'unpaid' AND ${sv.sql}`, ...sv.params); })(),
        scope: SCOPE_STATEMENT,
        expenses_pending: sumRecs('expenses', ['pending'], 'amount'), expenses_to_reimburse: sumRecs('expenses', ['approved'], 'amount'),
        loans_outstanding: sumRecs('loans', ['disbursed'], 'outstanding'), travel_claims_open: sumRecs('travel-claims', ['pending', 'approved'], 'total'),
        vendor_payments_open: sumRecs('vendor-payments', ['pending', 'approved'], 'amount'),
      };
    }
  }
  res.json(out);
}));


// ───────── Live analytics (every series is computed from SQLite for the caller's role / branch scope) ─────────
function buildAnalytics(u: SessionUser, q: Row): Row {
  const { date, year } = ist();
  let to = isDate(q.to) ? String(q.to) : date;
  if (to > date) to = date;
  let from = isDate(q.from) ? String(q.from) : addDays(to, -29);
  if (from > to) from = to;
  if (from < addDays(to, -183)) from = addDays(to, -183);
  const out: Row = { from, to, generated_at: now(), scope: isGlobal(u) ? (typeof q.branch === 'string' && q.branch && q.branch !== 'all' ? get('SELECT name FROM branches WHERE id = ?', q.branch)?.name ?? 'All branches' : 'All branches') : u.role === 'manager' ? get('SELECT name FROM branches WHERE id = ?', u.branch_id ?? '')?.name ?? 'My branch' : 'My records' };
  const taskOrder = ['todo', 'in_progress', 'review', 'done'];
  const taskCounts = (rows: Row[]) => taskOrder.map((st) => ({ status: st, count: rows.filter((r) => r.status === st).length }));
  const me = empRow(u.employee_id);
  if (me) {
    const att = all('SELECT status, count(*) c FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ? GROUP BY status', me.id, from, to);
    out.me = { leave: balances(me.id, year), tasks: taskCounts(recs('tasks', 'AND employee_id = ?', me.id)), attendance: att.map((a) => ({ status: a.status, count: a.c })) };
  }
  if (u.role === 'employee') return out;

  const sc = empScopeSql(u, 'e', q.branch);
  const emps = all(`SELECT e.id, e.name, e.code, e.branch_id, e.department, e.status FROM employees e WHERE ${sc.sql} AND e.status != 'exited'`, ...sc.params);
  const ids = new Set(emps.map((e) => e.id));
  const inScope = (r: Row) => ids.has(r.employee_id);
  const pick = isGlobal(u) && typeof q.branch === 'string' && q.branch && q.branch !== 'all' ? q.branch : null;
  const branches = all('SELECT id, name, code FROM branches WHERE active = 1 ORDER BY name').filter((b) => (isGlobal(u) ? !pick || b.id === pick : b.id === u.branch_id));
  const att = all('SELECT employee_id, status, date FROM attendance WHERE date BETWEEN ? AND ?', from, to).filter(inScope);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const byDate = new Map<string, Row[]>();
  for (const a of att) (byDate.get(a.date) ?? byDate.set(a.date, []).get(a.date)!).push(a);
  const operating = [...byDate.keys()];
  const life = all('SELECT employee_id, onboarding_status, checklist, extras, acknowledged_at FROM lifecycle').filter(inScope);
  const mandatory = Object.entries(DOC_TYPES).filter(([, v]) => v.mandatory).map(([k]) => k);
  const verified = new Map<string, Set<string>>();
  for (const d of all("SELECT employee_id, type FROM documents WHERE status = 'verified'")) (verified.get(d.employee_id) ?? verified.set(d.employee_id, new Set()).get(d.employee_id)!).add(d.type);
  const docsDone = (l: Row) => mandatory.every((t) => verified.get(l.employee_id)?.has(t));
  const extra = (l: Row): Row => { try { return JSON.parse(l.extras ?? '{}') ?? {}; } catch { return {}; } };
  const policiesDone = (l: Row) => { const acks = (extra(l).acks as Row[] | undefined) ?? []; return POLICIES.every((p) => acks.some((k) => k.key === p.key)); };
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
  const compliance = (isGlobal(u) && branches.length > 1
    ? branches.map((b) => { const es = emps.filter((e) => e.branch_id === b.id); const set = new Set(es.map((e) => e.id)); const rows = att.filter((a) => set.has(a.employee_id));
      return { label: b.name, code: b.code, attended: rows.length, late: rows.filter((a) => a.status === 'late').length, expected: es.length * operating.length }; })
    : emps.map((e) => { const rows = att.filter((a) => a.employee_id === e.id); return { label: e.name, code: e.code, attended: rows.length, late: rows.filter((a) => a.status === 'late').length, expected: operating.length }; }))
    .map((c) => ({ ...c, pct: pct(c.attended, c.expected), on_time_pct: pct(c.attended - c.late, c.expected) })).sort((a, b) => b.pct - a.pct).slice(0, 12);
  const leaveAgg = new Map<string, Row>();
  for (const e of emps) for (const b of balances(e.id, year)) {
    const x = leaveAgg.get(b.type) ?? leaveAgg.set(b.type, { type: b.type, label: b.label, allotted: 0, used: 0, pending: 0, available: 0 }).get(b.type)!;
    x.allotted += b.allotted; x.used += b.used; x.pending += b.pending; x.available += b.available;
  }
  const reviews = recs('reviews').filter((r) => inScope(r) && ['reviewed', 'acknowledged'].includes(r.status) && Number(r.data.manager_rating) >= 1);
  out.org = {
    headcount: emps.length, operating_days: operating.length,
    by_branch: branches.map((b) => ({ name: b.name, code: b.code, count: emps.filter((e) => e.branch_id === b.id).length })),
    by_department: Object.entries(emps.reduce((m: Record<string, number>, e) => { const k = e.department || 'Unassigned'; m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    trend: days.map((d) => { const rows = byDate.get(d) ?? []; const late = rows.filter((a) => a.status === 'late').length; const half = rows.filter((a) => a.status === 'half_day').length; return { date: d, present: rows.length, on_time: rows.length - late - half, late, half_day: half }; }),
    funnel: [
      { stage: 'Joined', count: life.length },
      { stage: 'Joining form submitted', count: life.filter((l) => l.onboarding_status === 'completed' || !!extra(l).form_submitted_at).length },
      { stage: 'Mandatory documents verified', count: life.filter((l) => l.onboarding_status === 'completed' || docsDone(l)).length },
      { stage: 'Policies acknowledged', count: life.filter((l) => l.onboarding_status === 'completed' || policiesDone(l)).length },
      { stage: 'Onboarding completed', count: life.filter((l) => l.onboarding_status === 'completed').length },
    ],
    compliance, compliance_by: isGlobal(u) && branches.length > 1 ? 'branch' : 'employee',
    leave: [...leaveAgg.values()],
    tasks: taskCounts(recs('tasks').filter(inScope)),
    performance: [1, 2, 3, 4, 5].map((r) => ({ rating: r, count: reviews.filter((x) => Math.round(Number(x.data.manager_rating)) === r).length })),
  };

  if (payrollWide(u)) {
    const bf = typeof q.branch === 'string' && q.branch && q.branch !== 'all' ? q.branch : null;
    const runs = all('SELECT id, month, status FROM payroll_runs ORDER BY month DESC LIMIT 6').reverse();
    const part = (d: Row, re: RegExp) => (d.deductions as Row[] ?? []).filter((x) => re.test(x.label)).reduce((t, x) => t + Number(x.amount || 0), 0);
    const pctx = privacyCtx(u);
    const slipsOf = (runId: string) => all('SELECT employee_id, branch_id, gross, deductions, net, payment_status, data FROM payslips WHERE run_id = ?', runId).filter((p) => (!bf || p.branch_id === bf) && !pctx.salaryHidden.has(p.employee_id));
    const payroll = runs.map((r) => {
      const t = { month: r.month, status: r.status, net: 0, pf: 0, esi: 0, pt: 0, tds: 0, other: 0, gross: 0, employees: 0 };
      for (const p of slipsOf(r.id)) {
        const d = JSON.parse(p.data);
        const pf = part(d, /^Provident/i), esi = part(d, /^ESI/i), pt = part(d, /^Professional/i), tds = part(d, /^TDS/i);
        t.net += p.net; t.gross += p.gross; t.pf += pf; t.esi += esi; t.pt += pt; t.tds += tds; t.other += Math.max(0, p.deductions - pf - esi - pt - tds); t.employees++;
      }
      return t;
    });
    const lastRun = runs.at(-1);
    const lastSlips = lastRun ? slipsOf(lastRun.id) : [];
    const allB = all('SELECT id, name, code FROM branches ORDER BY name');
    const months: string[] = [];
    for (let i = 5; i >= 0; i--) { const d = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1 - i, 1)); months.push(d.toISOString().slice(0, 7)); }
    const sumBy = (coll: string, st: string[], m: string) => recs(coll).filter((r) => st.includes(r.status) && String(r.created_at).slice(0, 7) === m && (!bf || r.branch_id === bf)).reduce((t, r) => t + (Number(r.data.amount) || 0), 0);
    const settled = all("SELECT p.employee_id, p.branch_id, p.net, p.payment_status FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE r.status IN ('approved','paid')").filter((p) => (!bf || p.branch_id === bf) && !pctx.salaryHidden.has(p.employee_id));
    out.finance = {
      payroll, last_month: lastRun?.month ?? null,
      branch_cost: allB.map((b) => { const ps = lastSlips.filter((p) => p.branch_id === b.id); return { name: b.name, code: b.code, gross: ps.reduce((t, p) => t + p.gross, 0), net: ps.reduce((t, p) => t + p.net, 0), employees: ps.length }; }).filter((b) => b.employees > 0),
      spend_trend: months.map((m) => ({ month: m, expenses: sumBy('expenses', ['approved', 'paid'], m), loans: sumBy('loans', ['approved', 'disbursed', 'closed'], m) })),
      payment_split: [{ status: 'Paid (UTR / receipt recorded)', count: settled.filter((p) => p.payment_status === 'paid').length, amount: settled.filter((p) => p.payment_status === 'paid').reduce((t, p) => t + p.net, 0) },
        { status: 'Approved, payment pending', count: settled.filter((p) => p.payment_status !== 'paid').length, amount: settled.filter((p) => p.payment_status !== 'paid').reduce((t, p) => t + p.net, 0) }],
    };
  }
  return out;
}
api.get('/analytics', h((req, res) => {
  need(req.user, 'dashboard', 'view');
  const a = buildAnalytics(req.user, req.query as Row);
  if (req.query.format !== 'csv') { res.json(a); return; }
  need(req.user, 'reports', 'export');
  const rows: (string | number | null)[][] = [['Section', 'Label', 'Metric', 'Value']];
  const push = (section: string, list: Row[] | undefined, labelKey: string) => { for (const r of list ?? []) for (const [k, v] of Object.entries(r)) if (k !== labelKey && typeof v === 'number') rows.push([section, String(r[labelKey]), k, v]); };
  push('Headcount by branch', a.org?.by_branch, 'name'); push('Headcount by department', a.org?.by_department, 'name'); push('Attendance trend', a.org?.trend, 'date');
  push('Onboarding funnel', a.org?.funnel, 'stage'); push('Attendance compliance', a.org?.compliance, 'label'); push('Leave balance vs used', a.org?.leave, 'type');
  push('Tasks', a.org?.tasks, 'status'); push('Performance ratings', a.org?.performance, 'rating'); push('Payroll breakdown', a.finance?.payroll, 'month');
  push('Branch payroll cost', a.finance?.branch_cost, 'name'); push('Expense and loan trend', a.finance?.spend_trend, 'month'); push('Salary payment status', a.finance?.payment_split, 'status');
  audit(req.user, 'REPORT_EXPORTED', 'report', 'analytics', { rows: rows.length - 1, from: a.from, to: a.to, scope: a.scope }, { ip: req.ip });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="HRMS_Analytics_${a.from}_to_${a.to}.csv"`);
  res.send('﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'));
}));

// ───────── Reports & exports ─────────
const fmtIst = (iso: string | null) => (iso ? ist(new Date(iso)).time : '');
function buildReport(u: SessionUser, type: string, q: Row): { title: string; columns: string[]; rows: (string | number | null)[][] } {
  const sc = empScopeSql(u, 'e', q.branch);
  const { month } = ist();
  const from = isDate(q.from) ? q.from : `${month}-01`, to = isDate(q.to) ? q.to : ist().date;
  if (type === 'employees') {
    const rows = all(`${EMP_SELECT} WHERE ${sc.sql} ORDER BY e.code`, ...sc.params).map((e) => redactEmployee(u, e));
    return { title: 'Employee Master', columns: ['Emp ID', 'Name', 'Designation', 'Department', 'Branch', 'Date of Joining', 'Status', 'Phone', 'Email', 'Reporting Manager', 'PAN', 'Bank A/C', 'Monthly Gross'],
      rows: rows.map((e) => [e.code, e.name, e.designation, e.department, e.branch_name, e.doj, e.status, e.phone, e.email, e.manager_name, e.pan, e.bank_account, e.monthly_gross ?? 'Restricted']) };
  }
  if (type === 'attendance') {
    const rows = all(`SELECT a.*, e.code, e.name, b.name AS branch FROM attendance a JOIN employees e ON e.id = a.employee_id JOIN branches b ON b.id = e.branch_id WHERE ${sc.sql} AND a.date BETWEEN ? AND ? ORDER BY a.date, e.code`, ...sc.params, from, to);
    return { title: `Attendance Register (${from} to ${to})`, columns: ['Date', 'Emp ID', 'Name', 'Branch', 'Punch In', 'Punch Out', 'Hours', 'Status', 'Late (min)', 'Source'],
      rows: rows.map((a) => [a.date, a.code, a.name, a.branch, fmtIst(a.punch_in), fmtIst(a.punch_out), round2(a.work_minutes / 60), a.status, a.late_minutes, a.source]) };
  }
  if (type === 'leave') {
    const emps = new Map(all(`SELECT e.id, e.code, e.name, b.name AS branch FROM employees e JOIN branches b ON b.id = e.branch_id WHERE ${sc.sql}`, ...sc.params).map((e) => [e.id, e]));
    const rows = recs('leave-requests').filter((l) => emps.has(l.employee_id) && l.data.from_date <= to && l.data.to_date >= from).sort((a, b) => a.data.from_date.localeCompare(b.data.from_date));
    return { title: `Leave Register (${from} to ${to})`, columns: ['Emp ID', 'Name', 'Branch', 'Type', 'From', 'To', 'Days', 'Status', 'Reason'],
      rows: rows.map((l) => { const e = emps.get(l.employee_id)!; return [e.code, e.name, e.branch, l.data.leave_type, l.data.from_date, l.data.to_date, l.data.days, l.status, l.data.reason]; }) };
  }
  if (type === 'leave-balance') {
    const rows = all(`SELECT e.id, e.code, e.name, b.name AS branch FROM employees e JOIN branches b ON b.id = e.branch_id WHERE ${sc.sql} AND e.status != 'exited' ORDER BY e.code`, ...sc.params);
    return { title: `Leave Balances ${ist().year}`, columns: ['Emp ID', 'Name', 'Branch', 'CL Available', 'SL Available', 'EL Available', 'Total Used'],
      rows: rows.map((e) => { const b = balances(e.id, ist().year); const g = (t: string) => b.find((x) => x.type === t)?.available ?? 0; return [e.code, e.name, e.branch, g('CL'), g('SL'), g('EL'), b.reduce((s, x) => s + x.used, 0)]; }) };
  }
  if (type === 'payroll') {
    if (!payrollWide(u)) forbid('Payroll reports are restricted to Finance, HR and the Super Administrator.');
    const m = isMonth(q.month) ? q.month : month;
    const rows = all(`${SLIP_SQL} WHERE p.month = ? ${typeof q.branch === 'string' && q.branch && q.branch !== 'all' ? 'AND p.branch_id = ?' : ''} ORDER BY e.code`, m, ...(typeof q.branch === 'string' && q.branch && q.branch !== 'all' ? [q.branch] : []));
    const ded = (d: Row, k: string) => d.deductions.find((x: Row) => x.label.startsWith(k))?.amount ?? 0;
    return { title: `Payroll Register ${m}`, columns: ['Emp ID', 'Name', 'Branch', 'Payable Days', 'LOP Days', 'Gross Earned', 'PF', 'ESI', 'Prof. Tax', 'TDS', 'Total Deductions', 'Net Payable', 'Run Status', 'Payment', 'Mode', 'Reference'],
      rows: rows.filter((p) => canSeeEmployee(u, p.employee_id)).map((p) => { if (!canSeeSalary(u, p.employee_id)) return [p.employee_code, p.employee_name, p.branch_name, ...Array(9).fill('Confidential'), p.run_status, p.payment_status, null, null]; const d = JSON.parse(p.data); return [p.employee_code, p.employee_name, p.branch_name, d.attendance.payable, d.attendance.lop, p.gross, ded(d, 'Provident'), ded(d, 'ESI'), ded(d, 'Professional'), ded(d, 'TDS'), p.deductions, p.net, p.run_status, p.payment_status, p.payment_mode, p.payment_ref]; }) };
  }
  if (type === 'audit') {
    if (u.role !== 'super_admin' && u.role !== 'hr') forbid('Only HR and the Super Administrator can export the audit trail.');
    const rows = auditVisible(u, all('SELECT * FROM audit_logs WHERE at >= ? AND at < ? ORDER BY id', from, addDays(to, 1)));
    return { title: `Audit Trail (${from} to ${to})`, columns: ['#', 'Timestamp (UTC)', 'Actor', 'Role', 'Action', 'Entity', 'Entity ID', 'Details', 'Hash'], rows: rows.map((a) => [a.id, a.at, a.actor_name, a.actor_role, a.action, a.entity, a.entity_id, a.details, String(a.hash).slice(0, 16)]) };
  }
  return bad('Unknown report type.');
}
const csvCell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
api.get('/reports/:type', h((req, res) => {
  need(req.user, 'reports', 'view');
  const rep = buildReport(req.user, String(req.params.type), req.query as Row);
  if (req.query.format === 'csv') {
    need(req.user, 'reports', 'export');
    audit(req.user, 'REPORT_EXPORTED', 'report', String(req.params.type), { rows: rep.rows.length, title: rep.title }, { ip: req.ip });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${rep.title.replace(/[^\w\-]+/g, '_')}.csv"`);
    res.send('﻿' + [rep.columns, ...rep.rows, [], [SCOPE_STATEMENT]].map((r) => r.map(csvCell).join(',')).join('\r\n'));
    return;
  }
  res.json({ ...rep, scope: SCOPE_STATEMENT, generated_at: now(), generated_by: req.user.name });
}));

// ───────── AI proxy (key stays on the server) ─────────
const aiClient = () => { const key = process.env.GEMINI_API_KEY; if (!key) throw new HttpError(503, 'AI is not configured. Set GEMINI_API_KEY on the server to enable INDO HR Copilot and card OCR.'); return new GoogleGenAI({ apiKey: key }); };
const AI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
api.get('/ai/status', h((_req, res) => res.json({ configured: !!process.env.GEMINI_API_KEY, model: AI_MODEL })));
api.post('/ai/copilot', h(async (req, res) => {
  const u = req.user;
  need(u, 'copilot', 'view');
  const msgs = Array.isArray(req.body?.messages) ? req.body.messages.slice(-12) : [];
  if (!msgs.length || msgs.some((m: Row) => typeof m?.text !== 'string' || !['user', 'model'].includes(m.role))) bad('Send at least one message.');
  const ai = aiClient();
  const me = empRow(u.employee_id);
  const ctx: Row = { today: ist().date, company: getSetting<Row>('company', {}).name, user: { name: u.name, role: u.role, designation: u.designation }, attendance_rules: getRules(),
    policies: recs('policy-rules', "AND status = 'active'").map((p) => ({ title: p.data.title, category: p.data.category, rule: p.data.description })),
    upcoming_holidays: recs('holidays').filter((x) => x.data.date >= ist().date).map((x) => x.data).slice(0, 12) };
  if (me) Object.assign(ctx, { my_shift: shiftFor(me), my_leave_balances: balances(me.id, ist().year), my_attendance_today: todayState(me).attendance,
    my_recent_leaves: recs('leave-requests', 'AND employee_id = ? ORDER BY created_at DESC LIMIT 5', me.id).map((l) => ({ ...l.data, status: l.status, history: undefined })) });
  if (u.role !== 'employee') ctx.pending_approvals_for_me = pendingApprovals(u);
  try {
    const r = await ai.models.generateContent({
      model: AI_MODEL,
      contents: msgs.map((m: Row) => ({ role: m.role, parts: [{ text: String(m.text).slice(0, 4000) }] })),
      config: { temperature: 0.3, systemInstruction: `You are INDO HR Copilot, the HR assistant inside INDO HRMS. Answer concisely and practically for an Indian workplace (Odisha).
Use ONLY the JSON context for facts about this user and company; if something is not in the context say you don't have that data and point to the relevant HRMS module. Never reveal other employees' personal or salary data. Statutory explanations (PF, ESI, PT, TDS, gratuity, leave) are general guidance, not legal advice.
CONTEXT: ${JSON.stringify(ctx)}` },
    });
    audit(u, 'COPILOT_QUERY', 'ai', null, { chars: String(msgs.at(-1).text).length });
    res.json({ text: r.text ?? 'No response.' });
  } catch (e) {
    throw new HttpError(502, 'The AI service returned an error: ' + String((e as Error).message).slice(0, 200));
  }
}));
api.post('/ai/card-ocr', h(async (req, res) => {
  need(req.user, 'site_visits', 'create');
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image ?? ''));
  if (!m || m[2].length > 2_800_000) bad('Attach a PNG, JPEG or WebP image under 2 MB.');
  const ai = aiClient();
  try {
    const r = await ai.models.generateContent({ model: AI_MODEL,
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: m![1], data: m![2] } }, { text: 'Extract the business card. Reply with JSON only: {"name":"","company":"","designation":"","phone":"","email":"","address":""}. Use empty strings for missing fields.' }] }],
      config: { temperature: 0, responseMimeType: 'application/json' } });
    const parsed = JSON.parse(r.text ?? '{}');
    res.json(Object.fromEntries(['name', 'company', 'designation', 'phone', 'email', 'address'].map((k) => [k, str(parsed[k], 300)])));
  } catch (e) {
    throw new HttpError(502, 'Card OCR failed: ' + String((e as Error).message).slice(0, 200));
  }
}));

export { monthDays };
