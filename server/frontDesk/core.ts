// Front Desk Management — shared server core.
// Scope (which branches a user may operate), module switches, settings, collision-free numbering, opaque QR tokens,
// minimal employee cards (never salary / bank / identity fields), attachment storage, de-duplicated notifications,
// idempotent submissions and the registries the sub-modules plug into (dashboard summaries, reports, verify, files, sweeps).
import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response } from 'express';
import { all, get, run, now, uid, getSetting, setSetting, tx } from '../db.ts';
import type { Row } from '../db.ts';
import { HttpError, bad, forbid, notFound, can, need, isGlobal, restrictedBranches, accessOf, audit, str, ist, isDate, notifyUser } from '../util.ts';
import type { SessionUser, Req, Handler } from '../util.ts';
import { canSeeEmployee } from '../privacy.ts';
import { files } from '../files.ts';
import { sendMail } from '../auth.ts';
import { DEFAULT_FD_SETTINGS, FD_SUBMODULES, FORBIDDEN_CATEGORY, parseFdQr } from '../../shared/frontDesk.ts';
import type { FdSettings, FdSubmodule, FdQrKind } from '../../shared/frontDesk.ts';

export const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
export const fdRouter = express.Router();

// ───────── settings ─────────
const SETTINGS_KEY = 'front_desk_settings';
function merge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: Row = { ...(base as Row) };
  for (const [k, v] of Object.entries(over as Row)) out[k] = k in out && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? merge(out[k], v) : v;
  return out as T;
}
export const fdSettings = (): FdSettings => merge(DEFAULT_FD_SETTINGS, getSetting<Partial<FdSettings>>(SETTINGS_KEY, {}));
export const saveFdSettings = (s: FdSettings): void => setSetting(SETTINGS_KEY, s);
export function requireSub(sub: FdSubmodule): void {
  if (!fdSettings().modules[sub]) throw new HttpError(403, 'This front desk module is switched off in Front Desk Settings.', 'module_disabled');
}

// ───────── scope ─────────
export type FdMode = 'admin' | 'hr' | 'manager' | 'reception' | 'security' | 'none';
export interface FdScope { mode: FdMode; all: boolean; branches: string[]; create: boolean; edit: boolean; approve: boolean; export: boolean; configure: boolean; delete: boolean }
/** Front desk scope. Company-wide profiles see every branch (or their restricted list); managers their own branch; Front Desk
 *  operators (reception / security opt-in) exactly the branches they were assigned. Nothing here widens employee visibility. */
export function fdScope(u: SessionUser): FdScope {
  const a = accessOf(u);
  const v = can(u, 'front_desk', 'view');
  const mode: FdMode = !v ? 'none' : u.role === 'super_admin' ? 'admin' : u.role === 'hr' ? 'hr' : u.role === 'manager' ? 'manager' : a.front_desk ? a.front_desk_mode : 'none';
  let branches: string[] = [];
  let everywhere = false;
  if (v) {
    if (isGlobal(u)) everywhere = true;
    else {
      const set = new Set<string>(restrictedBranches(u) ?? []);
      if (u.role === 'manager' && u.branch_id) set.add(u.branch_id);
      if (a.front_desk) for (const b of a.front_desk_branches) set.add(b);
      branches = [...set];
    }
  }
  return {
    mode, all: everywhere, branches, create: can(u, 'front_desk', 'create'), edit: can(u, 'front_desk', 'edit'), approve: can(u, 'front_desk', 'approve'),
    export: can(u, 'front_desk', 'export'), configure: u.role === 'super_admin' && can(u, 'settings', 'edit'), delete: can(u, 'front_desk', 'delete'),
  };
}
export function needFd(u: SessionUser, action: 'view' | 'create' | 'edit' | 'approve' | 'export' = 'view'): FdScope {
  need(u, 'front_desk', action);
  const s = fdScope(u);
  if (!s.all && !s.branches.length) forbid('No front desk branch is assigned to your login.');
  return s;
}
export const fdBranchAllowed = (s: FdScope, branchId: string | null | undefined): boolean => !!branchId && (s.all || s.branches.includes(branchId));
/** SQL restricting a branch_id column to the scope, honouring an optional branch filter */
export function fdBranchSql(s: FdScope, col: string, filter?: unknown): { sql: string; params: string[] } {
  const f = typeof filter === 'string' && filter && filter !== 'all' ? filter : null;
  if (s.all) return f ? { sql: `${col} = ?`, params: [f] } : { sql: '1=1', params: [] };
  if (f) return s.branches.includes(f) ? { sql: `${col} = ?`, params: [f] } : { sql: '1=0', params: [] };
  return { sql: `${col} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(s.branches)] };
}
/** Branch for a new record: the asked branch if in scope, else the only branch in scope, else the operator's own branch if in scope */
export function pickBranch(u: SessionUser, s: FdScope, asked: unknown): string {
  const b = typeof asked === 'string' && asked && asked !== 'all' ? asked : (!s.all && s.branches.length === 1 ? s.branches[0] : u.branch_id);
  if (!b || !get('SELECT id FROM branches WHERE id = ? AND active = 1', b)) bad('Choose the branch.');
  if (!fdBranchAllowed(s, b)) forbid('This branch is outside your front desk assignment.');
  return b!;
}
export const branchRow = (id: string | null | undefined): Row | undefined => (id ? get('SELECT id, code, name, city, address FROM branches WHERE id = ?', id) : undefined);

// ───────── numbering ─────────
/** Next number for a register, e.g. VIS-BR01-2027-00001. Must run inside the caller's transaction: the counter row is
 *  incremented atomically (one writer at a time) and every number column also carries a UNIQUE index as a second guard. */
export function nextNumber(kind: keyof FdSettings['numbering'], branchId: string): string {
  const fmt = fdSettings().numbering[kind] || DEFAULT_FD_SETTINGS.numbering[kind];
  const br = branchRow(branchId)?.code ?? 'HO';
  const { year, date } = ist();
  const key = `${kind}:${/\{BR\}/.test(fmt) ? branchId : '*'}:${/\{YY(YY)?\}/.test(fmt) ? year : '*'}`;
  const n = Number(get('INSERT INTO fd_sequences (key, value) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET value = value + 1 RETURNING value', key)!.value);
  return fmt.replace(/\{BR\}/g, br).replace(/\{YYYY\}/g, String(year)).replace(/\{YY\}/g, String(year).slice(2)).replace(/\{MM\}/g, date.slice(5, 7))
    .replace(/\{SEQ(\d)?\}/g, (_m, w) => String(n).padStart(Number(w || 5), '0'));
}
export function validNumberFormat(fmt: unknown): string {
  const f = str(fmt, 60);
  if (!/\{SEQ\d?\}/.test(f)) bad('Each numbering format must contain {SEQ} (or {SEQ4} … {SEQ9}) so numbers stay unique.');
  if (/[^A-Za-z0-9\-/_{}]/.test(f)) bad('Numbering formats may use letters, digits, - / _ and the tokens {BR} {YYYY} {YY} {MM} {SEQ5}.');
  return f;
}

export const qrToken = (): string => crypto.randomBytes(15).toString('base64url');

// ───────── people (minimal cards only) ─────────
export interface EmpLite { id: string; code: string; name: string; designation: string | null; department: string | null; branch_id: string; branch_name: string | null; photo_id: string | null; manager_id: string | null }
const LITE = `SELECT e.id, e.code, e.name, e.designation, e.department, e.branch_id, b.name AS branch_name, e.photo_id, e.manager_id, e.status FROM employees e JOIN branches b ON b.id = e.branch_id`;
export function empLite(u: SessionUser, id: string | null | undefined): EmpLite | null {
  if (!id) return null;
  const e = get(`${LITE} WHERE e.id = ?`, id);
  if (!e || (!canSeeEmployee(u, e.id) && e.id !== u.employee_id)) return null;
  const { status: _s, ...rest } = e;
  return rest as EmpLite;
}
/** An active employee the operator may name on a front desk record (host, recipient, requester, responsible person) */
export function fdEmployee(u: SessionUser, s: FdScope, id: unknown, what = 'Employee'): EmpLite {
  const e = typeof id === 'string' && id ? get(`${LITE} WHERE e.id = ?`, id) : undefined;
  if (!e || e.status === 'exited' || !canSeeEmployee(u, e.id)) bad(`${what}: select an active employee.`);
  if (!fdBranchAllowed(s, e!.branch_id) && e!.id !== u.employee_id) forbid(`${what} belongs to a branch outside your front desk assignment.`);
  const { status: _s, ...rest } = e!;
  return rest as EmpLite;
}
export const nameOf = (id: string | null | undefined): string | null => (id ? get('SELECT name FROM employees WHERE id = ?', id)?.name ?? null : null);

fdRouter.get('/front-desk/employees', h((req, res) => {
  const s = needFd(req.user);
  const q = str(req.query.q, 60).toLowerCase();
  const b = fdBranchSql(s, 'e.branch_id', req.query.branch);
  const rows = all(`${LITE} WHERE e.status != 'exited' AND ${b.sql} ${q ? "AND (lower(e.name) LIKE ? OR lower(e.code) LIKE ? OR lower(coalesce(e.department,'')) LIKE ?)" : ''} ORDER BY e.name LIMIT 50`,
    ...b.params, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []));
  res.json(rows.filter((e) => canSeeEmployee(req.user, e.id)).map(({ status: _s, ...e }) => e));
}));

// ───────── history / audit ─────────
export function pushHistory(row: Row, u: SessionUser | null, action: string, extra: Row = {}): Row[] {
  const h2 = typeof row.history === 'string' ? JSON.parse(row.history || '[]') : (row.history ?? []);
  h2.push({ at: now(), by: u?.name ?? 'System', role: u?.role ?? 'system', action, ...extra });
  return h2;
}
export const parseRow = (r: Row | undefined): Row | undefined => (r ? { ...r, history: JSON.parse(r.history || '[]') } : undefined);

// ───────── validation helpers ─────────
export const mobile10 = (v: unknown, required = true): string | null => {
  const d = str(v, 20).replace(/[\s\-()]/g, '').replace(/^\+?91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
  if (!d) return required ? bad('Mobile number is required.') : null;
  if (!/^[6-9]\d{9}$/.test(d)) bad('Enter a valid 10-digit Indian mobile number.');
  return d;
};
export const phoneAny = (v: unknown): string | null => {
  const d = str(v, 20).replace(/[\s\-()]/g, '');
  if (!d) return null;
  if (!/^\+?\d{6,15}$/.test(d)) bad('Enter a valid contact number.');
  return d;
};
export const isoOrNull = (v: unknown, label: string): string | null => {
  if (v == null || v === '') return null;
  // a value without a zone (what <input type="datetime-local"> sends) is Indian Standard Time, not server time
  let x = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(x)) x += '+05:30';
  const t = Date.parse(x);
  if (!Number.isFinite(t)) bad(`${label} is not a valid date and time.`);
  return new Date(t).toISOString();
};
export const dateOrNull = (v: unknown, label: string): string | null => {
  if (v == null || v === '') return null;
  if (!isDate(v)) bad(`${label} is not a valid date.`);
  return v as string;
};
export const oneOf = <T extends string>(v: unknown, list: readonly T[], label: string): T => {
  const x = str(v, 80);
  const hit = list.find((o) => o.toLowerCase() === x.toLowerCase());
  return hit ?? bad(`Choose a valid ${label}.`);
};
export const nonCustomerCategory = (c: string): string => { if (FORBIDDEN_CATEGORY.test(c)) bad('Customer and sales visits are handled in the CRM, not in HRMS.'); return c; };
export const vehicle = (v: unknown): string | null => { const x = str(v, 15).toUpperCase().replace(/\s+/g, ''); if (x && !/^[A-Z0-9-]{4,15}$/.test(x)) bad('Enter a valid vehicle number.'); return x || null; };
export const pincode = (v: unknown): string => { const p = str(v, 6); if (!/^[1-9]\d{5}$/.test(p)) bad('Enter a valid 6-digit PIN code.'); return p; };

// ───────── attachments ─────────
const MIME: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
/** Stores a data: URL (photo / scan / PDF) in the private file store and returns its key. Files are never public. */
export async function storeDataUrl(prefix: string, dataUrl: unknown, maxBytes = 2_500_000, allowPdf = true): Promise<string | null> {
  if (dataUrl == null || dataUrl === '') return null;
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m || !MIME[m[1]] || (!allowPdf && m[1] === 'application/pdf')) bad('Attach a JPEG, PNG or WebP image' + (allowPdf ? ' or a PDF.' : '.'));
  const buf = Buffer.from(m![2], 'base64');
  if (!buf.length || buf.length > maxBytes) bad(`Attachments must be smaller than ${Math.round(maxBytes / 1e6)} MB.`);
  const sig = buf.subarray(0, 4).toString('hex');
  const okSig = m![1] === 'application/pdf' ? buf.subarray(0, 4).toString() === '%PDF' : ['ffd8ffe0', 'ffd8ffe1', 'ffd8ffdb', 'ffd8ffee', 'ffd8ffe2'].includes(sig) || sig === '89504e47' || buf.subarray(8, 12).toString() === 'WEBP';
  if (!okSig) bad('The attachment does not match its file type.');
  const key = `fd-${prefix}/${uid('f')}.${MIME[m![1]]}`;
  await files().put(key, buf, m![1]);
  return key;
}
/** File access: each kind registers a loader that returns the owning row only when this user may see it */
type FileLoader = (u: SessionUser, id: string) => Row | null;
const fileKinds = new Map<string, { load: FileLoader; fields: string[] }>();
export const registerFiles = (kind: string, fields: string[], load: FileLoader): void => { fileKinds.set(kind, { load, fields }); };
fdRouter.get('/front-desk/files/:kind/:id/:field', h(async (req, res) => {
  const k = fileKinds.get(String(req.params.kind));
  if (!k || !k.fields.includes(String(req.params.field))) notFound('File not found');
  const row = k!.load(req.user, String(req.params.id));
  const key = row?.[String(req.params.field)];
  if (!key) notFound('File not found');
  const f = await files().get(key);
  if (!f) notFound('File not found');
  res.setHeader('Content-Type', f!.mime);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', 'inline');
  res.send(f!.buf);
}));

// ───────── notifications (in-app first; e-mail only when enabled and SMTP is configured) ─────────
/** true the first time a key is seen; later calls return false (reminder / escalation de-duplication) */
export function firstTime(key: string): boolean {
  return run('INSERT INTO fd_notify_log (key, at) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', key, now()).changes > 0;
}
export function fdNotifyEmployee(employeeId: string | null | undefined, title: string, body: string, link: string, onceKey?: string): boolean {
  if (!employeeId) return false;
  if (onceKey && !firstTime(onceKey)) return false;
  const st = fdSettings().notifications;
  const users = all("SELECT u.id, e.email FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.employee_id = ? AND u.status = 'active'", employeeId);
  if (st.in_app) for (const x of users) notifyUser(x.id, title, body, link);
  if (st.email && users[0]?.email) void sendMail(users[0].email, `INDO HRMS — ${title}`, `${body}\n\nOpen INDO HRMS: ${link}`).catch(() => { /* optional channel */ });
  return true;
}
/** notify the front desk operators, HR and administrators who cover a branch */
export function fdNotifyDesk(branchId: string, title: string, body: string, link: string, onceKey?: string, exceptUserId?: string): void {
  if (onceKey && !firstTime(onceKey)) return;
  for (const r of all("SELECT u.id, u.role, e.branch_id, a.front_desk, a.front_desk_branches, a.branch_ids FROM users u LEFT JOIN employees e ON e.id = u.employee_id LEFT JOIN user_access a ON a.user_id = u.id WHERE u.status = 'active'")) {
    if (r.id === exceptUserId) continue;
    const fd = r.front_desk && JSON.parse(r.front_desk_branches || '[]').includes(branchId);
    const adm = (r.role === 'super_admin' || r.role === 'hr') && (!r.branch_ids || JSON.parse(r.branch_ids).includes(branchId));
    if (fd || adm) notifyUser(r.id, title, body, link);
  }
}

// ───────── idempotent submissions ─────────
/** Replays the stored response for a repeated Idempotency-Key from the same user (double taps, retries after a lost reply). */
export function idempotent<T>(u: SessionUser, key: unknown, work: () => T): T {
  const k = typeof key === 'string' && /^[A-Za-z0-9_\-:.]{8,80}$/.test(key) ? `${u.id}:${key}` : null;
  if (!k) return work();
  const hit = get('SELECT response FROM fd_idempotency WHERE key = ?', k);
  if (hit) return JSON.parse(hit.response) as T;
  return tx(() => {
    const out = work();
    run('INSERT INTO fd_idempotency (key, user_id, response, at) VALUES (?,?,?,?) ON CONFLICT(key) DO NOTHING', k, u.id, JSON.stringify(out ?? null), now());
    return out;
  });
}
export const idemKey = (req: Req): unknown => req.header('idempotency-key') ?? req.body?.idempotency_key;

// ───────── registries used by the dashboard, reports, QR verification and reminders ─────────
export interface SummaryCtx { u: SessionUser; s: FdScope; branch: string | null; date: string; settings: FdSettings }
export type SummaryFn = (c: SummaryCtx) => { cards?: Row; pending?: Row[]; alerts?: Row[]; activity?: Row[] };
export const summaries: { sub: FdSubmodule; fn: SummaryFn }[] = [];
export const registerSummary = (sub: FdSubmodule, fn: SummaryFn): void => { summaries.push({ sub, fn }); };

export interface ReportQuery { from: string; to: string; branch: string | null; department: string | null; employee: string | null; status: string | null; q: string }
export interface ReportOut { title: string; columns: string[]; rows: (string | number | null)[][]; note?: string }
export interface ReportDef { key: string; title: string; group: string; sub: FdSubmodule | 'all'; build: (u: SessionUser, s: FdScope, q: ReportQuery) => ReportOut }
export const reports = new Map<string, ReportDef>();
export const registerReport = (d: ReportDef): void => { reports.set(d.key, d); };

export type VerifyFn = (u: SessionUser, s: FdScope, token: string) => Row | null;
export const verifiers = new Map<FdQrKind, VerifyFn>();
export const registerVerifier = (kind: FdQrKind, fn: VerifyFn): void => { verifiers.set(kind, fn); };
/** Resolve a scanned code: an FD:<kind>:<token> QR, or a typed pass / receipt / dispatch number handled by `fallback` verifiers */
export const numberLookups: ((u: SessionUser, s: FdScope, text: string) => Row | null)[] = [];
fdRouter.get('/front-desk/verify', h((req, res) => {
  const s = needFd(req.user);
  const text = str(req.query.code, 120).trim();
  if (!text) bad('Scan a QR code or type a pass number.');
  const qr = parseFdQr(text);
  let hit: Row | null = null;
  if (qr) hit = verifiers.get(qr.kind)?.(req.user, s, qr.token) ?? null;
  else for (const f of numberLookups) { hit = f(req.user, s, text); if (hit) break; }
  audit(req.user, 'FD_VERIFY', 'front_desk', hit?.id ?? null, { found: !!hit, kind: hit?.kind ?? qr?.kind ?? 'number' }, { ip: req.ip });
  if (!hit) notFound('No valid pass in your branches matches this code.');
  res.json(hit);
}));

type SweepFn = () => number;
const sweeps: { name: string; fn: SweepFn }[] = [];
export const registerSweep = (name: string, fn: SweepFn): void => { sweeps.push({ name, fn }); };
/** Reminders, overstay / overdue alerts, expiry of stale appointments and retention. Runs at most every 5 minutes, on
 *  front desk traffic (no background scheduler is needed on serverless hosting). Each alert is sent once per key. */
export function runSweeps(force = false): Record<string, number> {
  const last = getSetting<string>('fd_last_sweep', '');
  if (!force && last && Date.now() - Date.parse(last) < 5 * 60e3) return {};
  setSetting('fd_last_sweep', now());
  const out: Record<string, number> = {};
  for (const sw of sweeps) { try { out[sw.name] = tx(() => sw.fn()); } catch (e) { console.error('[front-desk] sweep failed:', sw.name, e); } }
  return out;
}
fdRouter.post('/front-desk/sweep', h((req, res) => {
  const s = needFd(req.user);
  if (!['admin', 'hr'].includes(s.mode)) forbid('Only HR and administrators can run reminders on demand.');
  res.json(runSweeps(true));
}));

export { FD_SUBMODULES, isGlobal };
