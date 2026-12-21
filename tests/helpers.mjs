// Test harness: each test file starts its own throwaway INDO HRMS server on a free port with an empty temporary database.
// Synthetic users only (the isolated demo logins: admin, HR, manager, finance, employee). No production data, no network services.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const ROOT = path.resolve(import.meta.dirname, '..');
export const ACCOUNTS = {
  admin: ['admin@zkcindia.com', 'Admin@123'], hr: ['hr@zkcindia.com', 'HR@123'], manager: ['manager@zkcindia.com', 'Manager@123'],
  finance: ['finance@zkcindia.com', 'Finance@123'], employee: ['employee@zkcindia.com', 'Employee@123'],
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });

export async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'indo-hrms-test-'));
  const port = await freePort();
  const env = { ...process.env, NODE_ENV: 'production', PORT: String(port), HRMS_DATA_DIR: dir, ENABLE_DEMO_ACCOUNTS: 'true', HRMS_ISOLATED_DEMO: 'true', HRMS_TEST_CLOCK: '1', JWT_SECRET: 'test-only-secret-' + port, ...extraEnv };
  delete env.DATABASE_URL; delete env.GEMINI_API_KEY; if (!extraEnv.ERP_SYNC_URL) delete env.ERP_SYNC_URL;
  const proc = spawn(process.execPath, ['server.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    if (proc.exitCode !== null) throw new Error('server exited:\n' + log);
    await new Promise((r) => setTimeout(r, 100));
  }
  const srv = {
    base, dir, proc, log: () => log,
    async stop() { const p = srv.proc; if (p.exitCode !== null || p.signalCode !== null) return; const done = new Promise((r) => p.once('exit', r)); p.kill(); await done; },
    async clean() { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); },
    async restart() { await srv.stop(); const again = await startServer({ ...extraEnv, HRMS_DATA_DIR: dir }); Object.assign(srv, { proc: again.proc, base: again.base, log: again.log, at: again.at, login: again.login }); return srv; },
    /** move the server clock (IST wall time "2026-01-31T22:05" or a full ISO instant) */
    async at(t) {
      const iso = /Z|[+-]\d\d:\d\d$/.test(t) ? t : new Date(Date.parse(t + ':00.000Z') - 5.5 * 3600e3).toISOString();
      const r = await fetch(base + '/api/test/clock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ at: iso }) });
      if (!r.ok) throw new Error(await r.text());
    },
    async login(who, password) {
      const [email, pw] = ACCOUNTS[who] ?? [who, password];
      const r = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: email, password: password ?? pw }) });
      const j = await r.json();
      if (!r.ok) throw new Error(`login ${email}: ${r.status} ${j.error}`);
      return client(base, j.accessToken, j.user, r.headers.get('set-cookie'));
    },
  };
  return srv;
}

export function client(base, token, user, cookie) {
  const call = async (method, p, body) => {
    const r = await fetch(base + '/api/v1' + p, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'X-ZKC-CSRF': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { user, token, cookie, get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), patch: (p, b = {}) => call('PATCH', p, b), put: (p, b = {}) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}

/** create a synthetic employee (with an optional login) through the API as HR */
export async function makeEmployee(hr, over = {}) {
  const meta = (await hr.get('/meta')).data;
  const n = Math.random().toString(36).slice(2, 8);
  const body = { name: 'Synthetic ' + n, email: `syn.${n}@example.test`, doj: '2024-01-01', branch_id: meta.branches[0].id, department: 'Sales', designation: 'Sales Executive', monthly_gross: 30000, ...over };
  const r = await hr.post('/employees', body);
  if (r.status !== 201) throw new Error('makeEmployee: ' + r.status + ' ' + JSON.stringify(r.data));
  return r.data;
}

/** sign in a newly created employee with the temporary password, set a permanent one, and return a client */
export async function loginNew(srv, emp, password = 'Synthetic1234') {
  const first = await srv.login(emp.email, emp.temp_password);
  const r = await first.post('/auth/change-password', { current: emp.temp_password, password });
  if (r.status !== 200) throw new Error('change-password: ' + JSON.stringify(r.data));
  return srv.login(emp.email, password);
}

/** create a shift through the Shift Master and return its id */
export async function makeShift(hr, data) {
  const r = await hr.post('/shifts', { data: { weekly_off: 'Sunday', grace_minutes: 15, ...data } });
  if (r.status !== 201) throw new Error('makeShift: ' + JSON.stringify(r.data));
  return r.data.id;
}

/** Synthetic payroll review: Finance marks every unreviewed statutory rule as reviewed (required before payroll approval). */
export async function reviewRules(fin) {
  const rules = (await fin.get('/statutory-rules')).data;
  for (const r of rules.filter((x) => x.status === 'unreviewed')) {
    const res = await fin.post(`/statutory-rules/${r.id}/review`, { notes: 'Synthetic test review against fixture values' });
    if (res.status !== 200) throw new Error(`review failed: ${JSON.stringify(res.data)}`);
  }
}
