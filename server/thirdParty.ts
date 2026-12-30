// Third-Party Workforce: parent companies (contractors / agencies), their workers, daily attendance with correction
// history and maker-checker approval, and payments. Kept fully separate from employees, users and payroll: workers
// live only in tp_* tables, so they never appear in the Employee Directory, attendance punches or salary processing.
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, tx } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, need, branchAllowed, isGlobal, audit, ist, isDate, isMonth, isTime, str, monthDays, SELF_APPROVAL } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { validatePayment, PAYMENT_MODES } from './domain.ts';
import { files } from './files.ts';

export const thirdPartyRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

// ───────── roles ─────────
const hasRole = (u: SessionUser, r: string) => u.role === r || (u.roles ?? []).includes(r);
const viewer = (u: SessionUser) => need(u, 'third_party', 'view');
/** companies, workers and attendance: Super Admin and HR */
function workforceEditor(u: SessionUser, action: 'create' | 'edit' = 'edit') {
  viewer(u);
  if (!hasRole(u, 'super_admin') && !hasRole(u, 'hr')) forbid('Only HR or the Super Administrator can change third-party companies, workers or attendance.');
  if (!hasRole(u, 'super_admin')) need(u, 'third_party', action);
}
/** amounts and payment actions: Super Admin and Finance */
const seesMoney = (u: SessionUser) => hasRole(u, 'super_admin') || hasRole(u, 'finance');
function paymentEditor(u: SessionUser) {
  viewer(u);
  if (!seesMoney(u)) forbid('Only Finance or the Super Administrator can manage third-party payments.');
}
const branchOk = (u: SessionUser, b: string | null | undefined) => isGlobal(u) || branchAllowed(u, b);

// ───────── helpers ─────────
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[6-9]\d{9}$/;
const j = (s: unknown, d: any = []) => { try { return JSON.parse(String(s ?? '')) ?? d; } catch { return d; } };
const page = (req: Req) => ({ limit: Math.min(200, Math.max(1, Number(req.query.limit) || 50)), offset: Math.max(0, Number(req.query.offset) || 0) });
const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const optDate = (v: unknown, label: string): string | null => { if (v == null || v === '') return null; if (!isDate(v)) bad(`${label} must be a valid date.`); return v as string; };
const histAdd = (entity: string, id: string, from: string | null, to: string, reason: string | null, u: SessionUser) =>
  run('INSERT INTO tp_status_history (entity, entity_id, from_status, to_status, reason, by_user, by_name, at) VALUES (?,?,?,?,?,?,?,?)', entity, id, from, to, reason, u.id, u.name, now());
const branchName = (id: string | null) => (id ? (get('SELECT name FROM branches WHERE id = ?', id)?.name as string) ?? null : null);

const DOC_MIME: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
function decodeFile(dataUrl: unknown, maxBytes = 3 * 1024 * 1024, imagesOnly = false): { mime: string; buf: Buffer; ext: string } {
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!m || !DOC_MIME[m[1]] || (imagesOnly && !m[1].startsWith('image/'))) bad(imagesOnly ? 'Attach a PNG, JPEG or WebP image.' : 'Attach a PDF, PNG, JPEG or WebP file.');
  const buf = Buffer.from(m![2], 'base64');
  if (buf.length > maxBytes) bad(`The file must be smaller than ${Math.round(maxBytes / 1048576)} MB.`);
  return { mime: m![1], buf, ext: DOC_MIME[m![1]] };
}

// ───────── companies ─────────
function companyOut(c: Row, u: SessionUser): Row {
  const workers = get("SELECT count(*) n, sum(status = 'active') a FROM tp_workers WHERE company_id = ?", c.id)!;
  return { ...c, name_key: undefined, branch_ids: j(c.branch_ids), documents: j(c.documents).map((d: Row) => ({ ...d, key: undefined })), worker_count: workers.n ?? 0, active_workers: workers.a ?? 0,
    contract_expired: !!c.contract_end && c.contract_end < ist().date, can_edit: hasRole(u, 'super_admin') || hasRole(u, 'hr') };
}
function companyVisible(u: SessionUser, c: Row | undefined): boolean {
  if (!c) return false;
  if (isGlobal(u)) return true;
  const b: string[] = j(c.branch_ids);
  return b.some((x) => branchAllowed(u, x)) || !!get('SELECT 1 FROM tp_workers WHERE company_id = ? AND branch_id = ?', c.id, u.branch_id ?? '');
}
function loadCompany(u: SessionUser, id: string): Row {
  viewer(u);
  const c = get('SELECT * FROM tp_companies WHERE id = ?', id);
  if (!companyVisible(u, c)) notFound('Parent company not found');
  return c!;
}
function cleanCompany(b: Row, existing?: Row): Row {
  const v = (k: string, max = 200) => (k in b ? str(b[k], max) || null : existing?.[k] ?? null);
  const c: Row = { name: v('name', 160), code: (v('code', 20) ?? '').toUpperCase() || null, contact_person: v('contact_person', 120), contact_phone: v('contact_phone', 15), email: (v('email', 160) ?? '').toLowerCase() || null,
    address: v('address', 400), gstin: (v('gstin', 15) ?? '').toUpperCase() || null, contract_start: 'contract_start' in b ? optDate(b.contract_start, 'Contract start date') : existing?.contract_start ?? null,
    contract_end: 'contract_end' in b ? optDate(b.contract_end, 'Contract end date') : existing?.contract_end ?? null, service_type: v('service_type', 80),
    branch_ids: 'branch_ids' in b ? b.branch_ids : j(existing?.branch_ids) };
  if (!c.name || c.name.length < 2) bad('Company name is required.');
  if (!c.code || !/^[A-Z0-9-]{2,20}$/.test(c.code)) bad('Company code is required: 2–20 letters, digits or hyphens.');
  if (c.contact_phone && !PHONE.test(c.contact_phone)) bad('Contact number must be a 10-digit Indian mobile number.');
  if (c.email && !EMAIL.test(c.email)) bad('Email is not a valid email address.');
  if (c.gstin && !GSTIN.test(c.gstin)) bad('GSTIN must be the 15-character format, e.g. 27ABCDE1234F1Z5.');
  if (c.contract_start && c.contract_end && c.contract_end < c.contract_start) bad('Contract end date cannot be before the start date.');
  if (!Array.isArray(c.branch_ids)) bad('Assigned branches must be a list.');
  c.branch_ids = [...new Set((c.branch_ids as unknown[]).map(String))];
  for (const id of c.branch_ids) if (!get('SELECT 1 FROM branches WHERE id = ?', id)) bad('One of the assigned branches does not exist.');
  return c;
}
function duplicateCompany(c: Row, selfId?: string) {
  const other = (sql: string, val: string) => get(`SELECT name FROM tp_companies WHERE ${sql} = ? AND id != ?`, val, selfId ?? '');
  if (other('code', c.code)) bad(`Company code ${c.code} is already used by another parent company.`);
  const n = other('name_key', nameKey(c.name)); if (n) bad(`A parent company named “${n.name}” already exists.`);
  if (c.gstin) { const g = other('gstin', c.gstin); if (g) bad(`GSTIN ${c.gstin} is already registered for “${g.name}”.`); }
}

thirdPartyRouter.get('/third-party/companies', h((req, res) => {
  const u = req.user; viewer(u);
  const q = str(req.query.q, 80).toLowerCase(), status = str(req.query.status, 20);
  let rows = all('SELECT * FROM tp_companies ORDER BY name').filter((c) => companyVisible(u, c));
  if (q) rows = rows.filter((c) => [c.name, c.code, c.contact_person, c.gstin].some((x) => String(x ?? '').toLowerCase().includes(q)));
  if (status) rows = rows.filter((c) => c.status === status);
  const { limit, offset } = page(req);
  res.json({ total: rows.length, rows: rows.slice(offset, offset + limit).map((c) => companyOut(c, u)) });
}));
thirdPartyRouter.get('/third-party/companies/:id', h((req, res) => {
  const u = req.user, c = loadCompany(u, String(req.params.id));
  res.json({ ...companyOut(c, u), history: all("SELECT * FROM tp_status_history WHERE entity = 'company' AND entity_id = ? ORDER BY id DESC", c.id) });
}));
thirdPartyRouter.post('/third-party/companies', h((req, res) => {
  const u = req.user; workforceEditor(u, 'create');
  const c = cleanCompany(req.body ?? {});
  const id = uid('tpc'), t = now();
  tx(() => {
    duplicateCompany(c);
    run(`INSERT INTO tp_companies (id, code, name, name_key, contact_person, contact_phone, email, address, gstin, contract_start, contract_end, branch_ids, service_type, status, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?)`, id, c.code, c.name, nameKey(c.name), c.contact_person, c.contact_phone, c.email, c.address, c.gstin, c.contract_start, c.contract_end,
      JSON.stringify(c.branch_ids), c.service_type, u.id, t, t);
    histAdd('company', id, null, 'active', 'Created', u);
    audit(u, 'TP_COMPANY_CREATED', 'tp_company', id, { code: c.code, name: c.name });
  });
  res.status(201).json(companyOut(get('SELECT * FROM tp_companies WHERE id = ?', id)!, u));
}));
thirdPartyRouter.put('/third-party/companies/:id', h((req, res) => {
  const u = req.user, old = loadCompany(u, String(req.params.id)); workforceEditor(u);
  const c = cleanCompany(req.body ?? {}, old);
  tx(() => {
    duplicateCompany(c, old.id);
    run(`UPDATE tp_companies SET code = ?, name = ?, name_key = ?, contact_person = ?, contact_phone = ?, email = ?, address = ?, gstin = ?, contract_start = ?, contract_end = ?, branch_ids = ?, service_type = ?, updated_at = ? WHERE id = ?`,
      c.code, c.name, nameKey(c.name), c.contact_person, c.contact_phone, c.email, c.address, c.gstin, c.contract_start, c.contract_end, JSON.stringify(c.branch_ids), c.service_type, now(), old.id);
    const changed = Object.keys(c).filter((k) => JSON.stringify(k === 'branch_ids' ? j(old[k]) : old[k] ?? null) !== JSON.stringify(c[k] ?? null));
    audit(u, 'TP_COMPANY_UPDATED', 'tp_company', old.id, { code: c.code, changed });
  });
  res.json(companyOut(get('SELECT * FROM tp_companies WHERE id = ?', old.id)!, u));
}));
thirdPartyRouter.post('/third-party/companies/:id/status', h((req, res) => {
  const u = req.user, c = loadCompany(u, String(req.params.id)); workforceEditor(u);
  const to = req.body?.status === 'active' ? 'active' : req.body?.status === 'inactive' ? 'inactive' : bad('Choose active or inactive.');
  const reason = str(req.body?.reason, 300);
  if (to === c.status) bad(`The company is already ${to}.`);
  if (!reason) bad('Give a reason for the status change.');
  tx(() => {
    run('UPDATE tp_companies SET status = ?, updated_at = ? WHERE id = ?', to, now(), c.id);
    histAdd('company', c.id, c.status, to, reason, u);
    audit(u, to === 'active' ? 'TP_COMPANY_ACTIVATED' : 'TP_COMPANY_DEACTIVATED', 'tp_company', c.id, { code: c.code, reason });
  });
  res.json(companyOut(get('SELECT * FROM tp_companies WHERE id = ?', c.id)!, u));
}));
thirdPartyRouter.post('/third-party/companies/:id/documents', h(async (req, res) => {
  const u = req.user, c = loadCompany(u, String(req.params.id)); workforceEditor(u);
  const f = decodeFile(req.body?.data_url, 5 * 1024 * 1024);
  const title = str(req.body?.title, 120) || 'Agreement';
  const id = uid('doc'), key = `third-party/${c.id}-${id}.${f.ext}`;
  await files().put(key, f.buf, f.mime);
  const docs = j(c.documents);
  docs.push({ id, title, type: str(req.body?.type, 40) || 'agreement', name: str(req.body?.name, 120).replace(/[^\w.\- ]/g, '_') || `${title}.${f.ext}`, mime: f.mime, size: f.buf.length, key, at: now(), by: u.name });
  run('UPDATE tp_companies SET documents = ?, updated_at = ? WHERE id = ?', JSON.stringify(docs), now(), c.id);
  audit(u, 'TP_COMPANY_DOCUMENT_UPLOADED', 'tp_company', c.id, { code: c.code, title, size: f.buf.length });
  res.status(201).json(companyOut(get('SELECT * FROM tp_companies WHERE id = ?', c.id)!, u));
}));
async function sendDoc(res: Response, d: Row | undefined) {
  if (!d) notFound('Document not found');
  const f = await files().get(d!.key);
  if (!f) notFound('The file is no longer in the file store.');
  res.setHeader('Content-Type', f!.mime);
  res.setHeader('Content-Disposition', `inline; filename="${String(d!.name).replace(/[^\w.\-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f!.buf);
}
thirdPartyRouter.get('/third-party/companies/:id/documents/:doc', h(async (req, res) => {
  const u = req.user, c = loadCompany(u, String(req.params.id));
  const d = j(c.documents).find((x: Row) => x.id === req.params.doc);
  audit(u, 'TP_COMPANY_DOCUMENT_VIEWED', 'tp_company', c.id, { code: c.code, doc: d?.title });
  await sendDoc(res, d);
}));

// ───────── workers ─────────
function workerOut(w: Row): Row {
  const c = get('SELECT name, code, status FROM tp_companies WHERE id = ?', w.company_id);
  return { ...w, photo_key: undefined, has_photo: !!w.photo_key, documents: j(w.documents).map((d: Row) => ({ ...d, key: undefined })),
    company_name: c?.name ?? null, company_code: c?.code ?? null, company_status: c?.status ?? null, branch_name: branchName(w.branch_id) };
}
function loadWorker(u: SessionUser, id: string): Row {
  viewer(u);
  const w = get('SELECT * FROM tp_workers WHERE id = ? OR worker_code = ?', id, id);
  if (!w || !branchOk(u, w.branch_id)) notFound('Worker not found');
  return w!;
}
function cleanWorker(b: Row, existing?: Row): Row {
  const v = (k: string, max = 200) => (k in b ? str(b[k], max) || null : existing?.[k] ?? null);
  const w: Row = { name: v('name', 120), phone: v('phone', 15), email: (v('email', 160) ?? '').toLowerCase() || null, address: v('address', 400), company_id: v('company_id', 40),
    designation: v('designation', 80), branch_id: v('branch_id', 40), site: v('site', 160),
    joining_date: 'joining_date' in b ? optDate(b.joining_date, 'Joining date') : existing?.joining_date ?? null,
    contract_end: 'contract_end' in b ? optDate(b.contract_end, 'Contract end date') : existing?.contract_end ?? null };
  if (!w.name || w.name.length < 2) bad('Worker name is required.');
  if (!w.company_id) bad('Select the parent company.');
  const c = get('SELECT status FROM tp_companies WHERE id = ?', w.company_id);
  if (!c) bad('Parent company not found.');
  if (c!.status !== 'active' && w.company_id !== existing?.company_id) bad('The parent company is inactive. Activate it before assigning workers.');
  if (!w.branch_id || !get('SELECT 1 FROM branches WHERE id = ?', w.branch_id)) bad('Select the assigned branch.');
  if (w.phone && !PHONE.test(w.phone)) bad('Phone number must be a 10-digit Indian mobile number.');
  if (w.email && !EMAIL.test(w.email)) bad('Email is not a valid email address.');
  if (!w.joining_date) bad('Joining date is required.');
  if (w.contract_end && w.contract_end < w.joining_date) bad('Contract end date cannot be before the joining date.');
  return w;
}
thirdPartyRouter.get('/third-party/workers', h((req, res) => {
  const u = req.user; viewer(u);
  const q = str(req.query.q, 80).toLowerCase(), company = str(req.query.company_id, 40), branch = str(req.query.branch_id ?? req.query.branch, 40), status = str(req.query.status, 20);
  let rows = all('SELECT * FROM tp_workers ORDER BY worker_code').filter((w) => branchOk(u, w.branch_id));
  if (company) rows = rows.filter((w) => w.company_id === company);
  if (branch && branch !== 'all') rows = rows.filter((w) => w.branch_id === branch);
  if (status) rows = rows.filter((w) => w.status === status);
  if (q) rows = rows.filter((w) => [w.name, w.worker_code, w.phone, w.designation, w.site].some((x) => String(x ?? '').toLowerCase().includes(q)));
  const { limit, offset } = page(req);
  res.json({ total: rows.length, rows: rows.slice(offset, offset + limit).map(workerOut) });
}));
thirdPartyRouter.post('/third-party/workers', h(async (req, res) => {
  const u = req.user; workforceEditor(u, 'create');
  const w = cleanWorker(req.body ?? {});
  if (!branchOk(u, w.branch_id)) forbid('This branch is outside your authorised scope.');
  const photo = req.body?.photo ? decodeFile(req.body.photo, 2 * 1024 * 1024, true) : null;
  const id = uid('tpw'), t = now();
  const code = tx(() => {
    const max = all("SELECT worker_code FROM tp_workers WHERE worker_code LIKE 'TPW-%'").reduce((m, r) => Math.max(m, Number(String(r.worker_code).slice(4)) || 0), 0);
    const code = 'TPW-' + String(max + 1).padStart(4, '0');
    run(`INSERT INTO tp_workers (id, worker_code, company_id, name, phone, email, address, designation, branch_id, site, joining_date, contract_end, status, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?)`, id, code, w.company_id, w.name, w.phone, w.email, w.address, w.designation, w.branch_id, w.site, w.joining_date, w.contract_end, u.id, t, t);
    histAdd('worker', id, null, 'active', 'Registered', u);
    audit(u, 'TP_WORKER_CREATED', 'tp_worker', id, { code, company_id: w.company_id, branch_id: w.branch_id }, { branch: w.branch_id });
    return code;
  });
  if (photo) { const key = `third-party/${id}-photo.${photo.ext}`; await files().put(key, photo.buf, photo.mime); run('UPDATE tp_workers SET photo_key = ? WHERE id = ?', key, id); }
  res.status(201).json({ ...workerOut(get('SELECT * FROM tp_workers WHERE id = ?', id)!), worker_code: code });
}));
thirdPartyRouter.get('/third-party/workers/:id', h((req, res) => {
  const u = req.user, w = loadWorker(u, String(req.params.id));
  const att = all('SELECT * FROM tp_attendance WHERE worker_id = ? ORDER BY date DESC LIMIT 120', w.id);
  const summary = att.reduce((s: Row, a) => { s[a.status] = (s[a.status] ?? 0) + 1; return s; }, {});
  const payments = seesMoney(u) ? all('SELECT * FROM tp_payments WHERE worker_id = ? ORDER BY period DESC, created_at DESC', w.id).map(payOut) : null;
  res.json({ ...workerOut(w), attendance: att, attendance_summary: summary, payments, payments_hidden: !seesMoney(u),
    status_history: all("SELECT * FROM tp_status_history WHERE entity = 'worker' AND entity_id = ? ORDER BY id DESC", w.id),
    can_edit: hasRole(u, 'super_admin') || hasRole(u, 'hr') });
}));
thirdPartyRouter.put('/third-party/workers/:id', h(async (req, res) => {
  const u = req.user, old = loadWorker(u, String(req.params.id)); workforceEditor(u);
  const w = cleanWorker(req.body ?? {}, old);
  if (!branchOk(u, w.branch_id)) forbid('This branch is outside your authorised scope.');
  const changed = Object.keys(w).filter((k) => (old[k] ?? null) !== (w[k] ?? null));
  tx(() => {
    run('UPDATE tp_workers SET name = ?, phone = ?, email = ?, address = ?, company_id = ?, designation = ?, branch_id = ?, site = ?, joining_date = ?, contract_end = ?, updated_at = ? WHERE id = ?',
      w.name, w.phone, w.email, w.address, w.company_id, w.designation, w.branch_id, w.site, w.joining_date, w.contract_end, now(), old.id);
    for (const k of ['company_id', 'branch_id', 'site'] as const) if (changed.includes(k)) histAdd('worker', old.id, old.status, old.status, `${k === 'company_id' ? 'Parent company' : k === 'branch_id' ? 'Branch' : 'Site'} changed`, u);
    audit(u, 'TP_WORKER_UPDATED', 'tp_worker', old.id, { code: old.worker_code, changed }, { branch: w.branch_id });
  });
  if (req.body?.photo) { const p = decodeFile(req.body.photo, 2 * 1024 * 1024, true); const key = `third-party/${old.id}-photo.${p.ext}`; await files().put(key, p.buf, p.mime); run('UPDATE tp_workers SET photo_key = ? WHERE id = ?', key, old.id); }
  res.json(workerOut(get('SELECT * FROM tp_workers WHERE id = ?', old.id)!));
}));
thirdPartyRouter.post('/third-party/workers/:id/status', h((req, res) => {
  const u = req.user, w = loadWorker(u, String(req.params.id)); workforceEditor(u);
  const to = req.body?.status === 'active' ? 'active' : req.body?.status === 'inactive' ? 'inactive' : bad('Choose active or inactive.');
  const reason = str(req.body?.reason, 300);
  if (to === w.status) bad(`The worker is already ${to}.`);
  if (!reason) bad('Give a reason for the status change.');
  if (to === 'active' && get('SELECT status FROM tp_companies WHERE id = ?', w.company_id)?.status !== 'active') bad('The parent company is inactive. Activate it first.');
  tx(() => {
    run('UPDATE tp_workers SET status = ?, updated_at = ? WHERE id = ?', to, now(), w.id);
    histAdd('worker', w.id, w.status, to, reason, u);
    audit(u, to === 'active' ? 'TP_WORKER_ACTIVATED' : 'TP_WORKER_DEACTIVATED', 'tp_worker', w.id, { code: w.worker_code, reason }, { branch: w.branch_id });
  });
  res.json(workerOut(get('SELECT * FROM tp_workers WHERE id = ?', w.id)!));
}));
thirdPartyRouter.post('/third-party/workers/:id/documents', h(async (req, res) => {
  const u = req.user, w = loadWorker(u, String(req.params.id)); workforceEditor(u);
  const f = decodeFile(req.body?.data_url);
  const title = str(req.body?.title, 120) || 'Document';
  const id = uid('doc'), key = `third-party/${w.id}-${id}.${f.ext}`;
  await files().put(key, f.buf, f.mime);
  const docs = j(w.documents);
  docs.push({ id, title, name: str(req.body?.name, 120).replace(/[^\w.\- ]/g, '_') || `${title}.${f.ext}`, mime: f.mime, size: f.buf.length, key, at: now(), by: u.name });
  run('UPDATE tp_workers SET documents = ?, updated_at = ? WHERE id = ?', JSON.stringify(docs), now(), w.id);
  audit(u, 'TP_WORKER_DOCUMENT_UPLOADED', 'tp_worker', w.id, { code: w.worker_code, title }, { branch: w.branch_id });
  res.status(201).json(workerOut(get('SELECT * FROM tp_workers WHERE id = ?', w.id)!));
}));
thirdPartyRouter.get('/third-party/workers/:id/documents/:doc', h(async (req, res) => {
  const u = req.user, w = loadWorker(u, String(req.params.id));
  const d = j(w.documents).find((x: Row) => x.id === req.params.doc);
  audit(u, 'TP_WORKER_DOCUMENT_VIEWED', 'tp_worker', w.id, { code: w.worker_code, doc: d?.title }, { branch: w.branch_id });
  await sendDoc(res, d);
}));
thirdPartyRouter.get('/third-party/workers/:id/photo', h(async (req, res) => {
  const u = req.user, w = loadWorker(u, String(req.params.id));
  if (!w.photo_key) notFound('No photograph');
  await sendDoc(res, { key: w.photo_key, name: `${w.worker_code}.jpg` });
}));

// ───────── attendance ─────────
const ATT = ['present', 'absent', 'half_day'];
function cleanAttendance(b: Row, w: Row): Row {
  const status = String(b.status ?? '');
  if (!ATT.includes(status)) bad('Status must be present, absent or half day.');
  const check_in = b.check_in ? String(b.check_in) : null, check_out = b.check_out ? String(b.check_out) : null;
  if (check_in && !isTime(check_in)) bad('Check-in must be HH:MM.');
  if (check_out && !isTime(check_out)) bad('Check-out must be HH:MM.');
  if (status === 'absent' && (check_in || check_out)) bad('An absent day cannot have check-in or check-out times.');
  if (check_out && !check_in) bad('Enter the check-in time before the check-out time.');
  if (check_in && check_out && check_out <= check_in) bad('Check-out must be after check-in.');
  return { status, check_in, check_out, site: str(b.site, 160) || w.site || null, remarks: str(b.remarks, 300) || null };
}
function attendanceWriteable(u: SessionUser, w: Row, date: unknown) {
  if (!isDate(date)) bad('Attendance date is required.');
  if ((date as string) > ist().date) bad('Attendance cannot be entered for a future date.');
  if (w.joining_date && (date as string) < w.joining_date) bad(`${w.name} joined on ${w.joining_date}; attendance before joining is not allowed.`);
  if (w.contract_end && (date as string) > w.contract_end) bad(`${w.name}'s contract ended on ${w.contract_end}.`);
  if (!branchOk(u, w.branch_id)) forbid('This worker is outside your authorised branch.');
}
function upsertAttendance(u: SessionUser, w: Row, date: string, body: Row): { id: string; created: boolean } {
  if (w.status !== 'active') bad(`${w.worker_code} ${w.name} is inactive.`);
  attendanceWriteable(u, w, date);
  const a = cleanAttendance(body, w);
  const existing = get('SELECT * FROM tp_attendance WHERE worker_id = ? AND date = ?', w.id, date);
  if (existing) throw new HttpError(409, `Attendance for ${w.worker_code} on ${date} is already recorded. Use Correct to change it.`);
  const id = uid('tpa'), t = now();
  run(`INSERT INTO tp_attendance (id, worker_id, company_id, branch_id, site, date, status, check_in, check_out, approval, remarks, entered_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)`, id, w.id, w.company_id, w.branch_id, a.site, date, a.status, a.check_in, a.check_out, a.remarks, u.id, t, t);
  run('INSERT INTO tp_attendance_history (attendance_id, action, previous, next, reason, by_user, by_name, at) VALUES (?,?,?,?,?,?,?,?)', id, 'entered', null, JSON.stringify(a), null, u.id, u.name, t);
  return { id, created: true };
}
const attOut = (a: Row): Row => {
  const w = get('SELECT worker_code, name, designation FROM tp_workers WHERE id = ?', a.worker_id);
  const c = get('SELECT name FROM tp_companies WHERE id = ?', a.company_id);
  const by = (id: string | null) => (id ? (get('SELECT e.name FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', id)?.name ?? get('SELECT email FROM users WHERE id = ?', id)?.email ?? null) : null);
  return { ...a, worker_code: w?.worker_code, worker_name: w?.name, designation: w?.designation, company_name: c?.name, branch_name: branchName(a.branch_id), entered_by_name: by(a.entered_by), approved_by_name: by(a.approved_by) };
};
function scopedAttendance(u: SessionUser, req: Req): Row[] {
  const date = isDate(req.query.date) ? String(req.query.date) : null;
  const month = isMonth(req.query.month) ? String(req.query.month) : null;
  const cond: string[] = [], p: string[] = [];
  if (date) { cond.push('a.date = ?'); p.push(date); }
  else if (month) { cond.push("substr(a.date, 1, 7) = ?"); p.push(month); }
  for (const [k, col] of [['company_id', 'a.company_id'], ['worker_id', 'a.worker_id'], ['approval', 'a.approval'], ['status', 'a.status']] as const) {
    const v = str(req.query[k], 40); if (v) { cond.push(`${col} = ?`); p.push(v); }
  }
  const b = str(req.query.branch_id ?? req.query.branch, 40); if (b && b !== 'all') { cond.push('a.branch_id = ?'); p.push(b); }
  let rows = all(`SELECT a.* FROM tp_attendance a ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY a.date DESC, a.created_at DESC`, ...p).filter((a) => branchOk(u, a.branch_id));
  const q = str(req.query.q, 80).toLowerCase();
  if (q) rows = rows.filter((a) => { const w = get('SELECT name, worker_code FROM tp_workers WHERE id = ?', a.worker_id); return `${w?.name} ${w?.worker_code}`.toLowerCase().includes(q); });
  return rows;
}
thirdPartyRouter.get('/third-party/attendance', h((req, res) => {
  const u = req.user; viewer(u);
  const rows = scopedAttendance(u, req);
  const { limit, offset } = page(req);
  res.json({ total: rows.length, rows: rows.slice(offset, offset + limit).map(attOut) });
}));
/** the daily sheet: every active worker in scope for a date, with any entry already recorded */
thirdPartyRouter.get('/third-party/attendance/sheet', h((req, res) => {
  const u = req.user; viewer(u);
  const date = isDate(req.query.date) ? String(req.query.date) : ist().date;
  const company = str(req.query.company_id, 40), branch = str(req.query.branch_id ?? req.query.branch, 40);
  const ws = all("SELECT * FROM tp_workers WHERE status = 'active' AND (joining_date IS NULL OR joining_date <= ?) AND (contract_end IS NULL OR contract_end >= ?) ORDER BY worker_code", date, date)
    .filter((w) => branchOk(u, w.branch_id) && (!company || w.company_id === company) && (!branch || branch === 'all' || w.branch_id === branch));
  res.json({ date, rows: ws.map((w) => { const a = get('SELECT * FROM tp_attendance WHERE worker_id = ? AND date = ?', w.id, date); return { worker: workerOut(w), attendance: a ? attOut(a) : null }; }) });
}));
thirdPartyRouter.post('/third-party/attendance', h((req, res) => {
  const u = req.user; workforceEditor(u, 'create');
  const w = loadWorker(u, str(req.body?.worker_id, 40));
  const date = String(req.body?.date ?? '');
  const r = tx(() => { const r = upsertAttendance(u, w, date, req.body ?? {}); audit(u, 'TP_ATTENDANCE_ENTERED', 'tp_attendance', r.id, { worker: w.worker_code, date, status: req.body?.status }, { branch: w.branch_id }); return r; });
  res.status(201).json(attOut(get('SELECT * FROM tp_attendance WHERE id = ?', r.id)!));
}));
/** bulk daily entry; entries already recorded are skipped (never overwritten) and reported back */
thirdPartyRouter.post('/third-party/attendance/bulk', h((req, res) => {
  const u = req.user; workforceEditor(u, 'create');
  const date = String(req.body?.date ?? '');
  const entries: Row[] = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 500) : bad('No entries.');
  if (!entries.length) bad('No entries.');
  const out = tx(() => {
    const created: string[] = [], skipped: { worker: string; reason: string }[] = [];
    for (const e of entries) {
      const w = loadWorker(u, str(e.worker_id, 40));
      if (get('SELECT 1 FROM tp_attendance WHERE worker_id = ? AND date = ?', w.id, date)) { skipped.push({ worker: w.worker_code, reason: 'already recorded' }); continue; }
      created.push(upsertAttendance(u, w, date, e).id);
    }
    audit(u, 'TP_ATTENDANCE_BULK_ENTERED', 'tp_attendance', null, { date, created: created.length, skipped: skipped.length });
    return { created: created.length, skipped };
  });
  res.status(201).json(out);
}));
function loadAtt(u: SessionUser, id: string): Row {
  viewer(u);
  const a = get('SELECT * FROM tp_attendance WHERE id = ?', id);
  if (!a || !branchOk(u, a.branch_id)) notFound('Attendance entry not found');
  return a!;
}
thirdPartyRouter.get('/third-party/attendance/:id', h((req, res) => {
  const a = loadAtt(req.user, String(req.params.id));
  res.json({ ...attOut(a), history: all('SELECT * FROM tp_attendance_history WHERE attendance_id = ? ORDER BY id', a.id).map((x) => ({ ...x, previous: j(x.previous, null), next: j(x.next, null) })) });
}));
thirdPartyRouter.post('/third-party/attendance/:id/correct', h((req, res) => {
  const u = req.user, a = loadAtt(u, String(req.params.id)); workforceEditor(u);
  const reason = str(req.body?.reason, 300);
  if (!reason) bad('A reason is required for every attendance correction.');
  const w = get('SELECT * FROM tp_workers WHERE id = ?', a.worker_id)!;
  attendanceWriteable(u, w, a.date);
  const next = cleanAttendance({ status: a.status, check_in: a.check_in, check_out: a.check_out, site: a.site, remarks: a.remarks, ...req.body }, w);
  const prev = { status: a.status, check_in: a.check_in, check_out: a.check_out, site: a.site, remarks: a.remarks, approval: a.approval };
  if (['status', 'check_in', 'check_out', 'site', 'remarks'].every((k) => (prev as Row)[k] === next[k])) bad('Nothing was changed.');
  tx(() => {
    // a correction always goes back for approval, and records who made it, so they cannot approve it themselves
    run("UPDATE tp_attendance SET status = ?, check_in = ?, check_out = ?, site = ?, remarks = ?, approval = 'pending', entered_by = ?, approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ?",
      next.status, next.check_in, next.check_out, next.site, next.remarks, u.id, now(), a.id);
    run('INSERT INTO tp_attendance_history (attendance_id, action, previous, next, reason, by_user, by_name, at) VALUES (?,?,?,?,?,?,?,?)', a.id, 'corrected', JSON.stringify(prev), JSON.stringify(next), reason, u.id, u.name, now());
    audit(u, 'TP_ATTENDANCE_CORRECTED', 'tp_attendance', a.id, { worker: w.worker_code, date: a.date, from: prev.status, to: next.status, reason }, { branch: a.branch_id });
  });
  res.json(attOut(get('SELECT * FROM tp_attendance WHERE id = ?', a.id)!));
}));
thirdPartyRouter.post('/third-party/attendance/:id/decision', h((req, res) => {
  const u = req.user, a = loadAtt(u, String(req.params.id)); workforceEditor(u);
  const approve = req.body?.decision === 'approve' ? true : req.body?.decision === 'reject' ? false : bad('Choose approve or reject.');
  const reason = str(req.body?.reason, 300);
  if (a.approval !== 'pending') bad(`This entry is already ${a.approval}.`);
  if (a.entered_by === u.id) forbid(SELF_APPROVAL);
  if (!approve && !reason) bad('Give a reason for rejecting the entry.');
  const to = approve ? 'approved' : 'rejected';
  tx(() => {
    run('UPDATE tp_attendance SET approval = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?', to, u.id, now(), now(), a.id);
    run('INSERT INTO tp_attendance_history (attendance_id, action, previous, next, reason, by_user, by_name, at) VALUES (?,?,?,?,?,?,?,?)', a.id, to, JSON.stringify({ approval: a.approval }), JSON.stringify({ approval: to }), reason || null, u.id, u.name, now());
    audit(u, approve ? 'TP_ATTENDANCE_APPROVED' : 'TP_ATTENDANCE_REJECTED', 'tp_attendance', a.id, { date: a.date, reason }, { branch: a.branch_id });
  });
  res.json(attOut(get('SELECT * FROM tp_attendance WHERE id = ?', a.id)!));
}));
function monthlyReport(u: SessionUser, req: Req): { month: string; rows: Row[] } {
  const month = isMonth(req.query.month) ? String(req.query.month) : ist().month;
  const company = str(req.query.company_id, 40), branch = str(req.query.branch_id ?? req.query.branch, 40);
  const ws = all('SELECT * FROM tp_workers ORDER BY worker_code').filter((w) => branchOk(u, w.branch_id) && (!company || w.company_id === company) && (!branch || branch === 'all' || w.branch_id === branch));
  const rows = ws.map((w) => {
    const att = all("SELECT status, approval FROM tp_attendance WHERE worker_id = ? AND substr(date, 1, 7) = ?", w.id, month);
    const cnt = (s: string, ap?: string) => att.filter((a) => a.status === s && (!ap || a.approval === ap)).length;
    return { worker_id: w.id, worker_code: w.worker_code, name: w.name, company_name: get('SELECT name FROM tp_companies WHERE id = ?', w.company_id)?.name, branch_name: branchName(w.branch_id),
      present: cnt('present'), half_day: cnt('half_day'), absent: cnt('absent'), pending: att.filter((a) => a.approval === 'pending').length, rejected: att.filter((a) => a.approval === 'rejected').length,
      approved_days: cnt('present', 'approved') + cnt('half_day', 'approved') * 0.5, recorded: att.length };
  }).filter((r) => r.recorded > 0 || ws.find((w) => w.id === r.worker_id)?.status === 'active');
  return { month, rows };
}
thirdPartyRouter.get('/third-party/reports/attendance', h((req, res) => { const u = req.user; viewer(u); res.json(monthlyReport(u, req)); }));
const csv = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map((c) => { const s = String(c ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n') + '\r\n';
const sendCsv = (res: Response, name: string, body: string) => { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${name}"`); res.send('\ufeff' + body); };
thirdPartyRouter.get('/third-party/reports/attendance.csv', h((req, res) => {
  const u = req.user; viewer(u);
  const r = monthlyReport(u, req);
  audit(u, 'TP_ATTENDANCE_EXPORTED', 'tp_attendance', null, { month: r.month, rows: r.rows.length });
  sendCsv(res, `third-party-attendance-${r.month}.csv`, csv([['Worker ID', 'Name', 'Parent company', 'Branch', 'Present', 'Half day', 'Absent', 'Pending approval', 'Rejected', 'Approved payable days'],
    ...r.rows.map((x) => [x.worker_code, x.name, x.company_name, x.branch_name, x.present, x.half_day, x.absent, x.pending, x.rejected, x.approved_days])]));
}));

// ───────── payments ─────────
const PAY_STATUSES = ['draft', 'pending_approval', 'approved', 'paid', 'failed', 'cancelled'];
function payOut(p: Row): Row {
  const w = p.worker_id ? get('SELECT worker_code, name FROM tp_workers WHERE id = ?', p.worker_id) : null;
  return { ...p, attendance_ref: j(p.attendance_ref, null), history: j(p.history), worker_code: w?.worker_code ?? null, worker_name: w?.name ?? null,
    company_name: get('SELECT name FROM tp_companies WHERE id = ?', p.company_id)?.name ?? null };
}
function attendanceRef(companyId: string, workerId: string | null, period: string): Row {
  const days = monthDays(period);
  const rows = all(`SELECT status, approval FROM tp_attendance WHERE company_id = ? ${workerId ? 'AND worker_id = ?' : ''} AND date >= ? AND date <= ?`, companyId, ...(workerId ? [workerId] : []), days[0], days[days.length - 1]);
  const ok = rows.filter((r) => r.approval === 'approved');
  const present = ok.filter((r) => r.status === 'present').length, half = ok.filter((r) => r.status === 'half_day').length, absent = ok.filter((r) => r.status === 'absent').length;
  return { period, approved_entries: ok.length, present, half_day: half, absent, payable_days: present + half * 0.5, unapproved_entries: rows.length - ok.length, captured_at: now() };
}
function loadPayment(u: SessionUser, id: string): Row {
  paymentEditor(u);
  const p = get('SELECT * FROM tp_payments WHERE id = ? OR payment_no = ?', id, id);
  if (!p) notFound('Payment not found');
  return p!;
}
const money = (v: unknown, label: string, min = 0): number => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < min || n > 1e8) bad(`${label} must be a number between ${min} and 10,00,00,000.`);
  return Math.round(n * 100) / 100;
};
function cleanPayment(b: Row, existing?: Row): Row {
  const company_id = str(b.company_id ?? existing?.company_id, 40);
  const c = get('SELECT * FROM tp_companies WHERE id = ?', company_id);
  if (!c) bad('Select the parent company.');
  const worker_id = str(b.worker_id === undefined ? existing?.worker_id : b.worker_id, 40) || null;
  if (worker_id) { const w = get('SELECT company_id FROM tp_workers WHERE id = ?', worker_id); if (!w) bad('Worker not found.'); if (w!.company_id !== company_id) bad('The worker does not belong to the selected parent company.'); }
  const period = String(b.period ?? existing?.period ?? '');
  if (!isMonth(period)) bad('Payment period must be a month (YYYY-MM).');
  if (period > ist().month) bad('Payment period cannot be in the future.');
  const amount = money(b.amount ?? existing?.amount, 'Payment amount', 0.01);
  const deductions = money(b.deductions ?? existing?.deductions ?? 0, 'Deductions');
  if (deductions > amount) bad('Deductions cannot exceed the payment amount.');
  return { company_id, worker_id, period, amount, deductions, net_amount: Math.round((amount - deductions) * 100) / 100, remarks: str(b.remarks ?? existing?.remarks, 300) || null };
}
const pushHist = (p: Row, u: SessionUser, action: string, extra: Row = {}) => JSON.stringify([...j(p.history), { at: now(), by: u.name, by_user: u.id, action, from: p.status, ...extra }]);
function duplicatePay(p: Row, selfId = '') {
  const d = get("SELECT payment_no, status FROM tp_payments WHERE company_id = ? AND COALESCE(worker_id, '') = ? AND period = ? AND status NOT IN ('cancelled','failed') AND id != ?", p.company_id, p.worker_id ?? '', p.period, selfId);
  if (d) throw new HttpError(409, `Payment ${d.payment_no} (${d.status.replace('_', ' ')}) already exists for this ${p.worker_id ? 'worker' : 'company'} and period.`);
}
thirdPartyRouter.get('/third-party/payments', h((req, res) => {
  const u = req.user; viewer(u);
  const cond: string[] = [], p: string[] = [];
  for (const k of ['company_id', 'worker_id', 'status', 'period'] as const) { const v = str(req.query[k], 40); if (v) { cond.push(`${k} = ?`); p.push(v); } }
  let rows = all(`SELECT * FROM tp_payments ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY created_at DESC`, ...p);
  if (!seesMoney(u)) {
    // HR sees how many payments are in each status, never the amounts or references
    const counts = Object.fromEntries(PAY_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
    res.json({ total: rows.length, rows: [], counts, amounts_hidden: true });
    return;
  }
  const q = str(req.query.q, 80).toLowerCase();
  let out = rows.map(payOut);
  if (q) out = out.filter((r) => [r.payment_no, r.company_name, r.worker_name, r.worker_code, r.payment_ref].some((x) => String(x ?? '').toLowerCase().includes(q)));
  const { limit, offset } = page(req);
  res.json({ total: out.length, rows: out.slice(offset, offset + limit), counts: Object.fromEntries(PAY_STATUSES.map((s) => [s, out.filter((r) => r.status === s).length])), amounts_hidden: false, modes: PAYMENT_MODES });
}));
thirdPartyRouter.get('/third-party/payments/attendance-ref', h((req, res) => {
  const u = req.user; paymentEditor(u);
  const company = str(req.query.company_id, 40), period = String(req.query.period ?? '');
  if (!get('SELECT 1 FROM tp_companies WHERE id = ?', company) || !isMonth(period)) bad('Select a company and a period.');
  res.json(attendanceRef(company, str(req.query.worker_id, 40) || null, period));
}));
thirdPartyRouter.get('/third-party/payments/:id', h((req, res) => { res.json(payOut(loadPayment(req.user, String(req.params.id)))); }));
thirdPartyRouter.post('/third-party/payments', h((req, res) => {
  const u = req.user; paymentEditor(u); if (!hasRole(u, 'super_admin')) need(u, 'third_party', 'create');
  const p = cleanPayment(req.body ?? {});
  const id = uid('tpp');
  const no = tx(() => {
    duplicatePay(p);
    const year = ist().year;
    const max = all('SELECT payment_no FROM tp_payments WHERE payment_no LIKE ?', `TPP/${year}/%`).reduce((m, r) => Math.max(m, Number(String(r.payment_no).split('/')[2]) || 0), 0);
    const no = `TPP/${year}/${String(max + 1).padStart(4, '0')}`;
    const ref = attendanceRef(p.company_id, p.worker_id, p.period);
    const hist = JSON.stringify([{ at: now(), by: u.name, by_user: u.id, action: 'created', to: 'draft' }]);
    run(`INSERT INTO tp_payments (id, payment_no, company_id, worker_id, period, attendance_ref, amount, deductions, net_amount, status, history, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`, id, no, p.company_id, p.worker_id, p.period, JSON.stringify({ ...ref, remarks: p.remarks }), p.amount, p.deductions, p.net_amount, hist, u.id, now(), now());
    audit(u, 'TP_PAYMENT_CREATED', 'tp_payment', id, { no, period: p.period, net: p.net_amount });
    return no;
  });
  res.status(201).json({ ...payOut(get('SELECT * FROM tp_payments WHERE id = ?', id)!), payment_no: no });
}));
thirdPartyRouter.put('/third-party/payments/:id', h((req, res) => {
  const u = req.user, old = loadPayment(u, String(req.params.id));
  if (old.status !== 'draft') bad('Only a draft payment can be edited.');
  const p = cleanPayment(req.body ?? {}, old);
  tx(() => {
    duplicatePay(p, old.id);
    const ref = attendanceRef(p.company_id, p.worker_id, p.period);
    run('UPDATE tp_payments SET company_id = ?, worker_id = ?, period = ?, attendance_ref = ?, amount = ?, deductions = ?, net_amount = ?, history = ?, updated_at = ? WHERE id = ?',
      p.company_id, p.worker_id, p.period, JSON.stringify({ ...ref, remarks: p.remarks }), p.amount, p.deductions, p.net_amount,
      pushHist(old, u, 'edited', { to: 'draft', amount: p.amount, deductions: p.deductions }), now(), old.id);
    audit(u, 'TP_PAYMENT_EDITED', 'tp_payment', old.id, { no: old.payment_no, net: p.net_amount });
  });
  res.json(payOut(get('SELECT * FROM tp_payments WHERE id = ?', old.id)!));
}));
const TRANSITIONS: Record<string, { from: string[]; to: string }> = {
  submit: { from: ['draft'], to: 'pending_approval' }, approve: { from: ['pending_approval'], to: 'approved' }, return: { from: ['pending_approval'], to: 'draft' },
  pay: { from: ['approved'], to: 'paid' }, fail: { from: ['approved'], to: 'failed' }, cancel: { from: ['draft', 'pending_approval', 'approved'], to: 'cancelled' },
};
thirdPartyRouter.post('/third-party/payments/:id/:action', h((req, res) => {
  const u = req.user, p = loadPayment(u, String(req.params.id));
  const action = String(req.params.action), t = TRANSITIONS[action];
  if (!t) notFound('Unknown payment action');
  if (!t.from.includes(p.status)) bad(`A ${p.status.replace('_', ' ')} payment cannot be ${action === 'pay' ? 'marked paid' : action + 'ed'}.`);
  const reason = str(req.body?.reason, 300);
  const sets: Row = { status: t.to };
  const extra: Row = { to: t.to };
  if (action === 'approve') {
    if (p.created_by === u.id) forbid(SELF_APPROVAL);
    Object.assign(sets, { approved_by: u.id, approved_at: now() });
  }
  if (action === 'return' || action === 'cancel' || action === 'fail') { if (!reason) bad('A reason is required.'); extra.reason = reason; }
  if (action === 'fail') sets.failure_reason = reason;
  if (action === 'pay') {
    // paid is recorded only against an actual payment confirmation: date, method and the bank / receipt reference
    const v = validatePayment({ payment_mode: req.body?.payment_method, payment_ref: req.body?.payment_ref, payment_date: req.body?.payment_date });
    const dup = get('SELECT payment_no FROM tp_payments WHERE payment_ref = ? AND id != ?', v.payment_ref, p.id);
    if (dup) bad(`Reference ${v.payment_ref} is already recorded on ${dup.payment_no}.`);
    Object.assign(sets, { payment_date: v.payment_date, payment_method: v.payment_mode, payment_ref: v.payment_ref });
    Object.assign(extra, { payment_ref: v.payment_ref, payment_method: v.payment_mode, payment_date: v.payment_date });
  }
  tx(() => {
    if (action === 'submit') duplicatePay(p, p.id);
    const cols = Object.keys(sets);
    run(`UPDATE tp_payments SET ${cols.map((c) => `${c} = ?`).join(', ')}, history = ?, updated_at = ? WHERE id = ?`, ...cols.map((c) => sets[c]), pushHist(p, u, action, extra), now(), p.id);
    audit(u, `TP_PAYMENT_${action.toUpperCase()}`, 'tp_payment', p.id, { no: p.payment_no, from: p.status, to: t.to, reason: reason || undefined, ref: sets.payment_ref });
  });
  res.json(payOut(get('SELECT * FROM tp_payments WHERE id = ?', p.id)!));
}));
function paymentReport(u: SessionUser, req: Req, by: 'company' | 'worker') {
  paymentEditor(u);
  const from = isMonth(req.query.from) ? String(req.query.from) : '0000-00', to = isMonth(req.query.to) ? String(req.query.to) : '9999-12';
  const rows = all('SELECT * FROM tp_payments WHERE period >= ? AND period <= ?', from, to);
  const groups = new Map<string, Row>();
  for (const p of rows) {
    const key = by === 'company' ? p.company_id : p.worker_id ?? `company:${p.company_id}`;
    const g = groups.get(key) ?? (() => {
      const w = by === 'worker' && p.worker_id ? get('SELECT worker_code, name FROM tp_workers WHERE id = ?', p.worker_id) : null;
      const g: Row = { key, company_name: get('SELECT name FROM tp_companies WHERE id = ?', p.company_id)?.name, worker_code: w?.worker_code ?? null, worker_name: w?.name ?? (by === 'worker' ? '(company-level payment)' : null),
        payments: 0, paid_count: 0, paid_net: 0, pending_net: 0, approved_net: 0, failed: 0, cancelled: 0, deductions: 0 };
      groups.set(key, g); return g;
    })();
    g.payments++;
    if (p.status === 'paid') { g.paid_count++; g.paid_net += p.net_amount; g.deductions += p.deductions; }
    if (p.status === 'draft' || p.status === 'pending_approval') g.pending_net += p.net_amount;
    if (p.status === 'approved') g.approved_net += p.net_amount;
    if (p.status === 'failed') g.failed++;
    if (p.status === 'cancelled') g.cancelled++;
  }
  return { from, to, rows: [...groups.values()].map((g): Row => ({ ...g, paid_net: Math.round(g.paid_net * 100) / 100, pending_net: Math.round(g.pending_net * 100) / 100, approved_net: Math.round(g.approved_net * 100) / 100 })) };
}
thirdPartyRouter.get('/third-party/reports/payments', h((req, res) => { const by = req.query.by === 'worker' ? 'worker' : 'company'; res.json(paymentReport(req.user, req, by)); }));
thirdPartyRouter.get('/third-party/reports/payments.csv', h((req, res) => {
  const u = req.user, by = req.query.by === 'worker' ? 'worker' : 'company';
  const r = paymentReport(u, req, by);
  audit(u, 'TP_PAYMENTS_EXPORTED', 'tp_payment', null, { by, from: r.from, to: r.to });
  sendCsv(res, `third-party-payments-by-${by}.csv`, csv([[...(by === 'worker' ? ['Worker ID', 'Worker'] : []), 'Parent company', 'Payments', 'Paid', 'Paid net (INR)', 'Deductions on paid (INR)', 'Approved, unpaid (INR)', 'Draft / pending approval (INR)', 'Failed', 'Cancelled'],
    ...r.rows.map((g) => [...(by === 'worker' ? [g.worker_code, g.worker_name] : []), g.company_name, g.payments, g.paid_count, g.paid_net, g.deductions, g.approved_net, g.pending_net, g.failed, g.cancelled])]));
}));

// ───────── dashboard ─────────
thirdPartyRouter.get('/third-party/dashboard', h((req, res) => {
  const u = req.user; viewer(u);
  const date = isDate(req.query.date) ? String(req.query.date) : ist().date;
  const company = str(req.query.company_id, 40), branch = str(req.query.branch_id ?? req.query.branch, 40), q = str(req.query.q, 80).toLowerCase();
  const companies = all('SELECT * FROM tp_companies').filter((c) => companyVisible(u, c) && (!company || c.id === company) && (!branch || branch === 'all' || j(c.branch_ids).includes(branch) || !!get('SELECT 1 FROM tp_workers WHERE company_id = ? AND branch_id = ?', c.id, branch)));
  const workers = all('SELECT * FROM tp_workers').filter((w) => branchOk(u, w.branch_id) && (!company || w.company_id === company) && (!branch || branch === 'all' || w.branch_id === branch)
    && (!q || `${w.name} ${w.worker_code}`.toLowerCase().includes(q)));
  const ids = new Set(workers.map((w) => w.id));
  const active = workers.filter((w) => w.status === 'active' && (!w.joining_date || w.joining_date <= date) && (!w.contract_end || w.contract_end >= date));
  const day = all('SELECT * FROM tp_attendance WHERE date = ?', date).filter((a) => ids.has(a.worker_id));
  const pendingAll = all("SELECT worker_id FROM tp_attendance WHERE approval = 'pending'").filter((a) => ids.has(a.worker_id)).length;
  const marked = new Set(day.map((a) => a.worker_id));
  const pays = all('SELECT * FROM tp_payments').filter((p) => (!company || p.company_id === company) && (!p.worker_id || ids.has(p.worker_id) || !branch || branch === 'all'));
  const money = seesMoney(u);
  const paid = pays.filter((p) => p.status === 'paid');
  res.json({
    date,
    cards: {
      total_companies: companies.length, active_companies: companies.filter((c) => c.status === 'active').length,
      total_workers: workers.length, active_workers: active.length,
      present_today: day.filter((a) => a.status === 'present').length, half_day_today: day.filter((a) => a.status === 'half_day').length, absent_today: day.filter((a) => a.status === 'absent').length,
      attendance_pending_approval: pendingAll, attendance_not_marked: active.filter((w) => !marked.has(w.id)).length,
      payments_pending: pays.filter((p) => p.status === 'draft' || p.status === 'pending_approval').length,
      payments_processed: paid.length, payments_processed_amount: money ? Math.round(paid.reduce((s, p) => s + p.net_amount, 0) * 100) / 100 : null,
    },
    attendance_summary: { recorded: day.length, approved: day.filter((a) => a.approval === 'approved').length, pending: day.filter((a) => a.approval === 'pending').length, rejected: day.filter((a) => a.approval === 'rejected').length },
    payment_summary: Object.fromEntries(PAY_STATUSES.map((s) => [s, { count: pays.filter((p) => p.status === s).length, amount: money ? Math.round(pays.filter((p) => p.status === s).reduce((t, p) => t + p.net_amount, 0) * 100) / 100 : null }])),
    by_company: companies.map((c) => ({ id: c.id, name: c.name, code: c.code, status: c.status, workers: workers.filter((w) => w.company_id === c.id).length,
      present: day.filter((a) => a.company_id === c.id && a.status !== 'absent').length })),
    amounts_hidden: !money,
    can: { workforce: hasRole(u, 'super_admin') || hasRole(u, 'hr'), payments: money },
  });
}));
