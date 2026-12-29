import { clockNow } from './clock.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import nodemailer from 'nodemailer';
import { DATA_DIR, all, get, run, now, uid, tx, getSetting } from './db.ts';
import { HttpError, bad, audit, str, clientIp, permissionsFor, notifyUser, pendingActivation } from './util.ts';
import type { SessionUser, Req, Handler } from './util.ts';
import type { Role } from '../shared/collections.ts';
import { ROLE_HOME } from '../shared/collections.ts';
import { capsOf } from '../shared/roles.ts';
import { rolesOf } from './privacy.ts';

// Demo logins (and their demo employee profiles) are off by default. ENABLE_DEMO_ACCOUNTS=true turns them on; DISABLE_DEMO_ACCOUNTS=true always wins.
// A production server (NODE_ENV=production) or the cloud runtime additionally needs HRMS_ISOLATED_DEMO=true, stating that this
// installation is a throw-away demo with no real data: fixed, published demo passwords must never reach a real installation.
const flag = (k: string) => String(process.env[k]).toLowerCase() === 'true';
const DEMO_ISOLATION_OK = !(process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.DATABASE_URL || process.env.POSTGRES_URL) || flag('HRMS_ISOLATED_DEMO');
export const DEMO_REQUESTED = flag('ENABLE_DEMO_ACCOUNTS') && !flag('DISABLE_DEMO_ACCOUNTS');
export const DEMO_DISABLED = !DEMO_REQUESTED || !DEMO_ISOLATION_OK;
if (DEMO_REQUESTED && !DEMO_ISOLATION_OK) console.warn('[security] ENABLE_DEMO_ACCOUNTS=true ignored: this is a production server. Set HRMS_ISOLATED_DEMO=true only on a throw-away demo installation.');
/** Browser preview only: the administrator login is fixed and shown on the sign-in page. */
// Only the in-browser artifact build defines __HRMS_BROWSER_PREVIEW__ (each visitor gets a private database in their own browser).
// It is a compile-time constant: no environment variable can switch the published administrator autofill on for a real server.
declare const __HRMS_BROWSER_PREVIEW__: boolean | undefined;
export const PREVIEW_ADMIN = typeof __HRMS_BROWSER_PREVIEW__ !== 'undefined' && __HRMS_BROWSER_PREVIEW__ === true && String(process.env.PREVIEW_ADMIN_LOGIN).toLowerCase() === 'true';
export const DEMO_ACCOUNTS: { role: Role; label: string; email: string; password: string }[] = [
  { role: 'super_admin', label: 'Super Administrator', email: 'admin@zkcindia.com', password: 'Admin@123' },
  { role: 'hr', label: 'HR Manager', email: 'hr@zkcindia.com', password: 'HR@123' },
  { role: 'manager', label: 'Manager', email: 'manager@zkcindia.com', password: 'Manager@123' },
  { role: 'finance', label: 'Finance Manager', email: 'finance@zkcindia.com', password: 'Finance@123' },
  { role: 'employee', label: 'Employee', email: 'employee@zkcindia.com', password: 'Employee@123' },
];

// ───────── Password hashing (scrypt) ─────────
export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, N, r, p, salt, key] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expect = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), expect.length, { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(expect, got);
}
export function checkPasswordPolicy(pw: unknown): string {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) bad('Password must be at least 8 characters and contain a letter and a number.');
  return pw as string;
}
export const tempPassword = (): string => 'Zkc@' + crypto.randomBytes(5).toString('base64url');

// ───────── Signed JWT access tokens (HS256) ─────────
let SECRET: Buffer;
function secret(): Buffer {
  if (SECRET) return SECRET;
  if (process.env.JWT_SECRET) return (SECRET = Buffer.from(process.env.JWT_SECRET));
  if (String(process.env.STRICT_JWT_SECRET).toLowerCase() === 'true') throw new Error('JWT_SECRET is required when STRICT_JWT_SECRET=true.');
  // Graceful fallback: a random secret generated once and kept beside the database, so sessions survive restarts.
  const f = path.join(DATA_DIR, '.jwt_secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return (SECRET = Buffer.from(fs.readFileSync(f, 'utf8').trim()));
}
/** Resolve the signing secret at startup so a misconfiguration fails fast instead of at the first login */
export const initJwtSecret = (): void => { secret(); };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const ACCESS_TTL = 15 * 60;
function signJwt(payload: Record<string, unknown>): string {
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...payload, iat, exp: iat + ACCESS_TTL })}`;
  return `${body}.${crypto.createHmac('sha256', secret()).update(body).digest('base64url')}`;
}
function verifyJwt(token: string): Record<string, any> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const sig = crypto.createHmac('sha256', secret()).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (sig.length !== given.length || !crypto.timingSafeEqual(sig, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return typeof p.exp === 'number' && p.exp > Date.now() / 1000 ? p : null;
  } catch {
    return null;
  }
}

export function sessionUser(userId: string): (SessionUser & { status: string; token_version: number; owner: boolean }) | null {
  const r = get(`SELECT u.id, u.email, u.role, u.status, u.token_version, u.must_change, u.employee_id, e.name, e.code, e.branch_id, e.designation
    FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?`, userId);
  if (!r) return null;
  const roles = rolesOf(r.id);
  return { id: r.id, email: r.email, role: r.role, employee_id: r.employee_id, name: r.name ?? r.email, code: r.code, branch_id: r.branch_id, designation: r.designation,
    must_change: !!r.must_change, status: r.status, token_version: r.token_version, roles, owner: capsOf(roles).has('owner') };
}

/** Bearer-token guard. Every request re-checks the account status and token version, so revocation is immediate. */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const hdr = req.headers.authorization ?? '';
  const p = hdr.startsWith('Bearer ') ? verifyJwt(hdr.slice(7)) : null;
  if (!p) throw new HttpError(401, 'Session expired. Please sign in again.');
  const u = sessionUser(p.sub);
  if (!u || u.status !== 'active' || u.token_version !== p.tv) throw new HttpError(401, 'Session revoked. Please sign in again.');
  (req as Req).user = u;
  next();
}

/** Mandatory first-login password change: a temporary (administrator-issued) password unlocks nothing but changing it. */
export const PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED';
export function requirePasswordChanged(req: Request, _res: Response, next: NextFunction): void {
  if ((req as Req).user?.must_change) throw new HttpError(403, 'You are signed in with a temporary password. Change your password to continue.', PASSWORD_CHANGE_REQUIRED);
  next();
}

// ───────── Refresh tokens: HttpOnly SameSite cookie, rotated, revocable ─────────
const COOKIE = 'zkc_rt';
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
function setRefreshCookie(req: Request, res: Response, value: string, remember: boolean): void {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [`${COOKIE}=${value}`, 'Path=/api/v1/auth', 'HttpOnly', 'SameSite=Strict'];
  if (secure) attrs.push('Secure');
  if (value === '') attrs.push('Max-Age=0');
  else if (remember) attrs.push(`Max-Age=${30 * 86400}`);
  res.setHeader('Set-Cookie', attrs.join('; '));
}
function readRefreshCookie(req: Request): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}
function issueSession(req: Request, res: Response, userId: string, remember: boolean) {
  const id = uid('rt');
  const tok = crypto.randomBytes(32).toString('base64url');
  const ttl = remember ? 30 * 86400e3 : 12 * 3600e3;
  run('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, remember, user_agent, created_at) VALUES (?,?,?,?,?,?,?)',
    id, userId, sha(tok), new Date(clockNow().getTime() + ttl).toISOString(), remember ? 1 : 0, str(req.headers['user-agent'], 200), now());
  setRefreshCookie(req, res, `${id}.${tok}`, remember);
  const u = sessionUser(userId)!;
  const { status: _s, token_version: tv, ...user } = u;
  return { accessToken: signJwt({ sub: u.id, role: u.role, tv }), expiresIn: ACCESS_TTL, user, permissions: permissionsFor(u), home: pendingActivation(u.employee_id) ? '/onboarding' : ROLE_HOME[u.role] };
}
/** CSRF defence for the cookie-authenticated endpoints: custom header (not sendable cross-site without CORS) + same-origin check */
function csrfCheck(req: Request): void {
  if (req.headers['x-zkc-csrf'] !== '1') throw new HttpError(403, 'CSRF check failed');
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* invalid origin */ }
    const expected = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
    if (host !== expected) throw new HttpError(403, 'CSRF check failed (origin mismatch)');
  }
}

const attempts = new Map<string, { n: number; reset: number }>();
function rateLimit(key: string, max = 10, windowMs = 15 * 60e3): void {
  const t = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < t) { attempts.set(key, { n: 1, reset: t + windowMs }); return; }
  if (++a.n > max) throw new HttpError(429, 'Too many attempts. Please try again in a few minutes.');
}

export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  const smtp = getSetting<any>('smtp', null);
  if (!smtp?.host) return false;
  const transport = nodemailer.createTransport({ host: smtp.host, port: Number(smtp.port) || 587, secure: Number(smtp.port) === 465,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined, connectionTimeout: 8000 });
  await transport.sendMail({ from: smtp.from || smtp.user, to, subject, text });
  return true;
}

const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
export const authRouter = express.Router();

authRouter.get('/demo-accounts', (_req, res) => {
  if (DEMO_DISABLED && PREVIEW_ADMIN) {
    res.json({ enabled: true, title: 'Administrator Login', accounts: [{ role: 'super_admin', label: 'Super Administrator', email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, home: ROLE_HOME.super_admin }] });
    return;
  }
  res.json({ enabled: !DEMO_DISABLED, accounts: DEMO_DISABLED ? [] : DEMO_ACCOUNTS.map((a) => ({ ...a, home: ROLE_HOME[a.role] })) });
});

authRouter.post('/login', (req, res) => {
  const identifier = str(req.body?.identifier, 120).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!identifier || !password) bad('Enter your email / employee ID and password.');
  rateLimit(`${clientIp(req)}|${identifier}`);
  const row = get(`SELECT u.* FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE lower(u.email) = ? OR lower(e.code) = ?`, identifier, identifier);
  if (!row || !verifyPassword(password, row.password_hash)) {
    audit(null, 'LOGIN_FAILED', 'auth', null, { identifier }, { ip: clientIp(req) });
    throw new HttpError(401, 'Invalid credentials. Check your email / employee ID and password.');
  }
  if (row.status === 'pending') throw new HttpError(403, 'Your account is awaiting HR approval.');
  if (row.status !== 'active') throw new HttpError(403, 'This account has been disabled. Contact HR.');
  run('UPDATE users SET last_login = ? WHERE id = ?', now(), row.id);
  const out = issueSession(req, res, row.id, !!req.body?.remember);
  audit(out.user as SessionUser, 'LOGIN', 'auth', row.id, { remember: !!req.body?.remember }, { ip: clientIp(req) });
  res.json(out);
});

authRouter.post('/refresh', (req, res) => {
  csrfCheck(req);
  const raw = readRefreshCookie(req);
  const [id, tok] = (raw ?? '').split('.');
  const row = id && tok ? get('SELECT * FROM refresh_tokens WHERE id = ?', id) : undefined;
  const valid = row && !row.revoked_at && row.expires_at > now() && crypto.timingSafeEqual(Buffer.from(row.token_hash), Buffer.from(sha(tok)));
  if (!valid) {
    // presenting a revoked (already rotated) token signals theft → revoke the whole family
    if (row?.revoked_at && clockNow().getTime() - Date.parse(row.revoked_at) > 30e3) run('UPDATE refresh_tokens SET revoked_at = ?, expires_at = min(expires_at, ?) WHERE user_id = ? AND revoked_at IS NULL', now(), now(), row.user_id);
    // Rotated moments ago by a parallel refresh (another tab, or a page reload racing the old page): the browser already holds the
    // new cookie, so clearing it here would sign the user out. Answer 409 and let the client retry with the cookie it now has.
    else if (row?.revoked_at && row.expires_at > now()) throw new HttpError(409, 'Session was refreshed in another tab. Retry.');
    setRefreshCookie(req, res, '', false);
    throw new HttpError(401, 'Not signed in');
  }
  const u = sessionUser(row!.user_id);
  if (!u || u.status !== 'active') throw new HttpError(401, 'Account disabled');
  run('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?', now(), id);
  res.json(issueSession(req, res, u.id, !!row!.remember));
});

authRouter.post('/logout', (req, res) => {
  csrfCheck(req);
  const [id] = (readRefreshCookie(req) ?? '').split('.');
  if (id) run('UPDATE refresh_tokens SET revoked_at = ?, expires_at = ? WHERE id = ? AND revoked_at IS NULL', now(), now(), id);  // ended, not rotated: never eligible for the parallel-refresh retry
  setRefreshCookie(req, res, '', false);
  res.json({ ok: true });
});

authRouter.post('/signup', (req, res) => {
  rateLimit(`signup|${clientIp(req)}`, 8);
  const email = str(req.body?.email, 120).toLowerCase();
  const code = str(req.body?.employee_code, 20).toUpperCase();
  const pw = checkPasswordPolicy(req.body?.password);
  const emp = get('SELECT * FROM employees WHERE upper(code) = ? AND lower(email) = ?', code, email);
  if (!emp) bad('No employee record matches this Employee ID and official email. Please contact HR to be added first.');
  const existing = get('SELECT status FROM users WHERE employee_id = ? OR lower(email) = ?', emp!.id, email);
  if (existing) bad(existing.status === 'pending' ? 'A sign-up request for this employee is already awaiting HR approval.' : 'An account already exists for this employee. Use Forgot Password instead.');
  const id = uid('usr');
  run("INSERT INTO users (id, email, employee_id, role, password_hash, status, created_at) VALUES (?,?,?,?,?,'pending',?)", id, email, emp!.id, 'employee', hashPassword(pw), now());
  audit(null, 'SIGNUP_REQUESTED', 'user', id, { email, code }, { ip: clientIp(req), branch: emp!.branch_id });
  for (const a of all("SELECT id FROM users WHERE role IN ('super_admin','hr') AND status = 'active'")) notifyUser(a.id, 'New sign-up request', `${emp!.name} (${emp!.code}) requested portal access.`, '/employees');
  res.status(201).json({ ok: true, message: 'Sign-up request submitted. You can log in once HR approves your account.' });
});

authRouter.post('/forgot', async (req, res) => {
  rateLimit(`forgot|${clientIp(req)}`, 6);
  const identifier = str(req.body?.identifier, 120).toLowerCase();
  const row = get("SELECT u.id, u.email, e.name FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE (lower(u.email) = ? OR lower(e.code) = ?) AND u.status = 'active'", identifier, identifier);
  let emailed = false;
  if (row) {
    const tok = crypto.randomBytes(32).toString('base64url');
    const id = uid('pr');
    run('INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?,?,?,?)', id, row.id, sha(tok), new Date(clockNow().getTime() + 3600e3).toISOString());
    const link = `${req.protocol}://${req.headers.host}/login?reset=${id}.${tok}`;
    try {
      emailed = await sendMail(row.email, 'INDO HRMS — password reset', `Hello ${row.name ?? ''},\n\nUse this link within 60 minutes to reset your password:\n${link}\n\nIf you did not request this, ignore this email.`);
    } catch { emailed = false; }
    audit(null, 'PASSWORD_RESET_REQUESTED', 'user', row.id, { emailed }, { ip: clientIp(req) });
    if (!emailed) for (const a of all("SELECT id FROM users WHERE role IN ('super_admin','hr') AND status = 'active' AND id != ?", row.id)) notifyUser(a.id, 'Password reset requested', `${row.name ?? row.email} asked for a password reset. Issue a temporary password from Employees.`, '/employees');
  }
  // identical response whether or not the account exists
  res.json({ ok: true, message: 'If the account exists, a reset link has been emailed. If email is not configured, HR has been notified to issue a temporary password.' });
});

authRouter.post('/reset', (req, res) => {
  const [id, tok] = str(req.body?.token, 200).split('.');
  const pw = checkPasswordPolicy(req.body?.password);
  const row = id && tok ? get('SELECT * FROM password_resets WHERE id = ?', id) : undefined;
  if (!row || row.used_at || row.expires_at < now() || row.token_hash !== sha(tok)) bad('This reset link is invalid or has expired.');
  tx(() => {
    run('UPDATE users SET password_hash = ?, token_version = token_version + 1, must_change = 0 WHERE id = ?', hashPassword(pw), row!.user_id);
    run('UPDATE password_resets SET used_at = ? WHERE id = ?', now(), id);
    run('UPDATE refresh_tokens SET revoked_at = ?, expires_at = min(expires_at, ?) WHERE user_id = ? AND revoked_at IS NULL', now(), now(), row!.user_id);
    audit(null, 'PASSWORD_RESET', 'user', row!.user_id, {}, { ip: clientIp(req) });
  });
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, h((req, res) => {
  res.json({ user: req.user, permissions: permissionsFor(req.user), home: pendingActivation(req.user.employee_id) ? '/onboarding' : ROLE_HOME[req.user.role] });
}));

authRouter.post('/change-password', requireAuth, h((req, res) => {
  const row = get('SELECT password_hash FROM users WHERE id = ?', req.user.id)!;
  if (!verifyPassword(String(req.body?.current ?? ''), row.password_hash)) bad('Current password is incorrect.');
  const pw = checkPasswordPolicy(req.body?.password);
  tx(() => {
    run('UPDATE users SET password_hash = ?, token_version = token_version + 1, must_change = 0 WHERE id = ?', hashPassword(pw), req.user.id);
    run('UPDATE refresh_tokens SET revoked_at = ?, expires_at = min(expires_at, ?) WHERE user_id = ? AND revoked_at IS NULL', now(), now(), req.user.id);
    audit(req.user, 'PASSWORD_CHANGED', 'user', req.user.id, {}, { ip: clientIp(req) });
  });
  res.json(issueSession(req, res, req.user.id, false));
}));
