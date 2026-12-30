// INDO HRMS on Vercel — same environment as the ERP: one serverless function + the ERP's Postgres database.
//
// The HRMS engine stays exactly as it is (SQLite, synchronous, transactional). On Vercel there is no permanent disk, so the
// SQLite database file is kept in Postgres as one versioned snapshot:
//   • before a request the function makes sure its local copy is the latest version (downloads it only when it is stale);
//   • requests that change data run one at a time under a Postgres advisory lock, and the new snapshot is saved in the
//     same Postgres transaction before the response is sent, so a reply is never sent for data that was not saved;
//   • read requests take no lock.
// Backups (VACUUM INTO files) are stored in Postgres too. The ERP's company / branch / bank masters are read straight
// from the ERP tables in the same database.
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

process.env.HRMS_DATA_DIR ||= '/tmp/indo-hrms';
process.env.HRMS_JOURNAL = 'delete';
process.env.NODE_ENV ||= 'production';

/** every name Vercel, Neon or a person might give the connection string; a value pasted with quotes or spaces is cleaned */
const URL_NAMES = ['HRMS_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING', 'NEON_DATABASE_URL', 'PG_URL'];
function findUrl(): string {
  for (const n of URL_NAMES) {
    const v = (process.env[n] || '').trim().replace(/^["']|["']$/g, '').trim();
    if (/^postgres(ql)?:\/\//i.test(v)) return v;
  }
  const { PGHOST, PGUSER, PGPASSWORD, PGDATABASE } = process.env;   // Neon also provides the parts separately
  if (PGHOST && PGUSER && PGPASSWORD) return `postgresql://${encodeURIComponent(PGUSER)}:${encodeURIComponent(PGPASSWORD)}@${PGHOST}/${PGDATABASE || 'neondb'}?sslmode=require`;
  return '';
}
const URL_ = findUrl();
/** names only (never values), so the error can say what the deployment actually received */
function dbHint(): string {
  const seen = Object.keys(process.env).filter((k) => /DATABASE|POSTGRES|^PG|NEON/i.test(k));
  const bad = URL_NAMES.filter((n) => process.env[n] !== undefined);
  return seen.length
    ? `This deployment has ${seen.join(', ')}${bad.length ? ` but ${bad.join(', ')} does not start with postgres:// or postgresql://` : ''}. Check the value, then redeploy.`
    : `This deployment (${process.env.VERCEL_ENV || 'unknown'} environment) has no database variable. Add DATABASE_URL for the ${process.env.VERCEL_ENV || 'Production'} environment in Project → Settings → Environment Variables, then redeploy (a new variable only reaches new deployments).`;
}
const LOCK = 7702;                 // the ERP uses 7701
const KEEP_BACKUPS = 15;
const ERP_CHECK_MS = 60_000;

let pool: pg.Pool;
const db = () => pool || (pool = new pg.Pool({ connectionString: URL_, max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000 }));

/** Vercel stops a request after 60 s. A writer session that has sat idle inside its transaction for longer than this
 *  belongs to a request that was killed mid-save (its connection was never closed), so it can never release the lock. */
const ORPHAN_SECS = 90;
const LOCK_WAIT_MS = 25_000;
const REQUEST_BUDGET_MS = 55_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Takes the writer lock inside the open transaction on `c`, waiting at most LOCK_WAIT_MS.
 * A lock held by an abandoned session (idle in its transaction for over ORPHAN_SECS) is freed by ending that session;
 * no other session is ever touched. Every locked transaction also expires by itself if it is ever abandoned.
 */
async function acquireLock(c: pg.ClientBase): Promise<void> {
  await c.query(`set local idle_in_transaction_session_timeout = '${ORPHAN_SECS}s'`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    if ((await c.query('select pg_try_advisory_xact_lock($1) as ok', [LOCK])).rows[0].ok) return;
    const stale = await c.query(
      `select a.pid, extract(epoch from now() - a.state_change)::int as idle from pg_locks l join pg_stat_activity a on a.pid = l.pid
        where l.locktype = 'advisory' and l.classid = 0 and l.objid = $1 and l.objsubid = 1 and l.granted and a.pid <> pg_backend_pid()
          and a.state like 'idle in transaction%' and now() - a.state_change > make_interval(secs => $2)`, [LOCK, ORPHAN_SECS]);
    for (const r of stale.rows) {
      console.warn(`[cloud] writer lock held by an abandoned session (idle ${r.idle}s in its transaction); ending it`);
      await c.query('select pg_terminate_backend($1)', [r.pid]);
    }
    if (Date.now() > deadline) throw new Error('writer lock busy: another save is still running');
    await sleep(stale.rowCount ? 100 : 500);
  }
}

type Mods = { dbm: typeof import('./db.ts'); app: (req: IncomingMessage, res: ServerResponse) => void; erp: typeof import('./erp.ts'); bootstrap: () => void };
let mods: Mods | null = null;
let localVer = -1;                 // version of the snapshot this instance holds (-1 = none)
let booted = false;
let lastErpCheck = 0;
let knownBackups = new Set<string>();
let unsaved = false;                // start-up work (migrations, housekeeping) changed the local copy and it is not stored yet

async function ensureSchema(): Promise<void> {
  await db().query(`
    create table if not exists hrms_db (id int primary key, ver bigint not null, data bytea not null, updated_at timestamptz not null default now());
    create table if not exists hrms_meta (k text primary key, v text not null);
    create table if not exists hrms_backup (name text primary key, at timestamptz not null default now(), size int not null, data bytea not null);
    create table if not exists hrms_files (key text primary key, mime text not null, size int not null, data bytea not null, created_at timestamptz not null default now());
  `);
  if (!process.env.JWT_SECRET) {   // one signing secret for every function instance, kept in the database (as the ERP does)
    await db().query('insert into hrms_meta(k,v) values($1,$2) on conflict(k) do nothing', ['jwt_secret', crypto.randomBytes(48).toString('hex')]);
    process.env.JWT_SECRET = (await db().query('select v from hrms_meta where k=$1', ['jwt_secret'])).rows[0].v;
  }
}

async function loadModules(): Promise<Mods> {
  if (mods) return mods;
  const dbm = await import('./db.ts');
  const { createApiApp } = await import('./app.ts');
  const erp = await import('./erp.ts');
  const { bootstrap } = await import('./seed.ts');
  const { setFileStore } = await import('./files.ts');
  // photographs live in their own Postgres table, outside the SQLite snapshot (see server/files.ts)
  setFileStore({
    name: 'postgres',
    async put(key, buf, mime) { await db().query('insert into hrms_files(key, mime, size, data) values($1,$2,$3,$4) on conflict(key) do update set mime = excluded.mime, size = excluded.size, data = excluded.data', [key, mime, buf.length, buf]); },
    async get(key) { const r = await db().query('select mime, data from hrms_files where key = $1', [key]); return r.rows[0] ? { buf: r.rows[0].data, mime: r.rows[0].mime } : null; },
    async del(key) { await db().query('delete from hrms_files where key = $1', [key]); },
  });
  erp.setErpDbSource(readErpMasters);
  return (mods = { dbm, app: createApiApp() as unknown as Mods['app'], erp, bootstrap });
}

/** The ERP's database: ERP_DATABASE_URL when the HRMS has a database of its own, otherwise the shared one.
 *  ERP tables are only ever read, inside READ ONLY transactions, so the HRMS cannot change ERP data. */
const ERP_URL = (process.env.ERP_DATABASE_URL || '').trim().replace(/^["']|["']$/g, '').trim();
let erpPool: pg.Pool | undefined;
const erpDb = () => (ERP_URL ? (erpPool ||= new pg.Pool({ connectionString: ERP_URL, max: 2, idleTimeoutMillis: 10000 })) : db());
async function erpRead(sql: string): Promise<any[]> {
  const c = await erpDb().connect();
  try {
    await c.query('begin transaction read only');
    const r = await c.query(sql);
    await c.query('commit');
    return r.rows;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}

/** ERP masters straight from the ERP tables (null when the ERP tables are not there) */
async function readErpMasters(): Promise<Record<string, any> | null> {
  try {
    const rows = await erpRead(`select k, v from erp_kv where v is not null and (k like 'd/branches/%' or k like 'd/banks/%' or k in ('m/settings/companies','m/settings/coCodes','w/_co'))`);
    return (await loadModules()).erp.payloadFromErpRows(rows);
  } catch (e) { if ((e as { code?: string }).code === '42P01') return null; throw e; }
}
async function erpVersion(): Promise<string | null> {
  try {
    const r = (await erpRead(`select coalesce(max(ver),0)::text v from erp_kv where k like 'd/branches/%' or k like 'd/banks/%' or k in ('m/settings/companies','m/settings/coCodes','w/_co')`))[0];
    return r?.v ?? null;
  } catch (e) { if ((e as { code?: string }).code === '42P01') return null; throw e; }
}

/** make the local SQLite file match snapshot `ver` (c may be a pooled client or the pool) */
async function loadSnapshot(c: pg.ClientBase | pg.Pool, ver: number): Promise<void> {
  const m = await loadModules();
  const row = (await c.query('select ver, data from hrms_db where id = 1')).rows[0];
  m.dbm.replaceDbFile((file) => fs.writeFileSync(file, zlib.gunzipSync(row.data)));
  localVer = Number(row.ver);
  await syncBackupsDown(c);
  if (!booted) { const b = marker(); m.bootstrap(); booted = true; if (marker() !== b) unsaved = true; }
  void ver;
}
async function syncBackupsDown(c: pg.ClientBase | pg.Pool): Promise<void> {
  const m = await loadModules();
  fs.mkdirSync(m.dbm.BACKUP_DIR, { recursive: true });
  const remote = (await c.query('select name, at from hrms_backup')).rows as { name: string; at: Date }[];
  const names = new Set(remote.map((r) => r.name));
  for (const f of fs.readdirSync(m.dbm.BACKUP_DIR)) if (!names.has(f)) fs.rmSync(path.join(m.dbm.BACKUP_DIR, f), { force: true });
  for (const r of remote) {
    const file = path.join(m.dbm.BACKUP_DIR, r.name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, zlib.gunzipSync((await c.query('select data from hrms_backup where name = $1', [r.name])).rows[0].data));
    fs.utimesSync(file, r.at, r.at);
  }
  knownBackups = names;
}
async function syncBackupsUp(c: pg.ClientBase): Promise<void> {
  const m = mods!;
  const local = fs.readdirSync(m.dbm.BACKUP_DIR);
  for (const f of local) if (!knownBackups.has(f)) {
    const buf = fs.readFileSync(path.join(m.dbm.BACKUP_DIR, f));
    await c.query('insert into hrms_backup(name, size, data) values($1,$2,$3) on conflict(name) do nothing', [f, buf.length, zlib.gzipSync(buf)]);
  }
  await c.query('delete from hrms_backup where name not in (select name from hrms_backup order by at desc limit $1)', [KEEP_BACKUPS]);
  knownBackups = new Set(local);
}
const backupsChanged = (): boolean => { const l = fs.readdirSync(mods!.dbm.BACKUP_DIR); return l.length !== knownBackups.size || l.some((f) => !knownBackups.has(f)); };

/** state marker: changes whenever this instance's database content may have changed */
const marker = (): string => `${mods!.dbm.dbGeneration}:${mods!.dbm.totalChanges()}`;

/**
 * Runs `work` against an up-to-date local database and saves the result.
 * exclusive = true  → holds the writer lock for the whole of `work` (all changing requests);
 * exclusive = false → no lock while working; if `work` changed something anyway, it is saved only if nobody else saved meanwhile.
 * Returns false when changes could not be saved (the caller must not report success).
 */
async function cycle(exclusive: boolean, work: () => Promise<void>): Promise<boolean> {
  const m = await loadModules();
  if (!exclusive) {
    const row = (await db().query('select ver from hrms_db where id = 1')).rows[0];
    if (!row) return cycle(true, work);                              // very first request ever: create the database under the lock
    if (Number(row.ver) !== localVer) await loadSnapshot(db(), Number(row.ver));
    const before = marker();
    await work();
    if (marker() === before && !backupsChanged() && !unsaved) return true;
    return save(m, false);
  }
  const c = await db().connect();
  try {
    await c.query('begin');
    await acquireLock(c);
    const row = (await c.query('select ver from hrms_db where id = 1')).rows[0];
    if (!row) {                                                      // first run: build a new database and store it
      m.dbm.replaceDbFile(() => { /* start empty */ });
      m.bootstrap(); booted = true;
      await c.query('insert into hrms_db(id, ver, data) values(1, 1, $1)', [zlib.gzipSync(fs.readFileSync(m.dbm.DB_FILE))]);
      localVer = 1; knownBackups = new Set();
    } else if (Number(row.ver) !== localVer) await loadSnapshot(c, Number(row.ver));
    const before = marker();
    await work();
    if (marker() !== before || backupsChanged() || unsaved) {
      const r = await c.query('update hrms_db set data = $1, ver = ver + 1, updated_at = now() where id = 1 and ver = $2 returning ver', [zlib.gzipSync(fs.readFileSync(m.dbm.DB_FILE)), localVer]);
      if (!r.rowCount) throw new Error('snapshot version moved while holding the writer lock');
      await syncBackupsUp(c);
      localVer = Number(r.rows[0].ver);
    }
    await c.query('commit');
    unsaved = false;
    return true;
  } catch (e) {
    await c.query('rollback').catch(() => { /* connection gone */ });
    localVer = -1; unsaved = false;                                  // local copy may hold unsaved changes: reload before the next request
    console.error('[cloud] save failed:', e);
    return false;
  } finally { c.release(); }
}
/** save changes made without holding the lock (reads that lazily created something): only if still on the same version */
async function save(m: Mods, _x: boolean): Promise<boolean> {
  const c = await db().connect();
  try {
    await c.query('begin');
    await acquireLock(c);
    const r = await c.query('update hrms_db set data = $1, ver = ver + 1, updated_at = now() where id = 1 and ver = $2 returning ver', [zlib.gzipSync(fs.readFileSync(m.dbm.DB_FILE)), localVer]);
    if (r.rowCount) { await syncBackupsUp(c); localVer = Number(r.rows[0].ver); } else localVer = -1;
    unsaved = false;   // someone else saved first: drop ours, reload next time
    await c.query('commit');
    return true;
  } catch (e) { await c.query('rollback').catch(() => { /* ignore */ }); localVer = -1; console.error('[cloud] lazy save failed:', e); return true; } finally { c.release(); }
}

/** pick up ERP master changes automatically (checked at most once a minute per instance) */
async function autoErpSync(): Promise<void> {
  if (Date.now() - lastErpCheck < ERP_CHECK_MS) return;
  lastErpCheck = Date.now();
  const v = await erpVersion();
  if (v === null || v === '0') return;
  const m = await loadModules();
  if (localVer !== -1 && m.dbm.getSetting<string>('erp_db_ver', '') === v) return;
  await cycle(true, async () => {
    if (m.dbm.getSetting<string>('erp_db_ver', '') === v) return;
    const payload = await readErpMasters();
    if (payload && (payload.companies || payload.branches || payload.banks)) {
      try { m.erp.applyErpSync(payload, 'erp-db', null); } catch (e) { m.dbm.setSetting('erp_sync', { at: m.dbm.now(), source: 'erp-db', status: 'failed', error: (e as Error).message }); }
    }
    m.dbm.setSetting('erp_db_ver', v);
  });
}

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
const NO_LOCK = /^\/api\/v1\/ai\//;        // slow external AI calls must not hold the writer lock
let ready: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url || '/';
  if (!URL_) { res.statusCode = 503; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ error: 'Database is not connected. ' + dbHint() })); return; }
  await (ready ||= ensureSchema().catch((e) => { ready = null; throw e; }));
  await autoErpSync().catch((e) => console.error('[cloud] ERP auto-sync skipped:', e));
  const exclusive = !READ.has(req.method || 'GET') && !NO_LOCK.test(url);
  const m = await loadModules();

  // The response is held back until the data is saved: res.end is deferred until the save has finished.
  let finish: () => void = () => { /* set below */ };
  const done = new Promise<void>((r) => { finish = r; });
  const realEnd = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
  let ended: unknown[] | null = null;
  (res as unknown as { end: (...a: unknown[]) => ServerResponse }).end = (...a: unknown[]) => { if (!ended) { ended = a; finish(); } return res; };
  res.on('close', finish);

  const ok = await cycle(exclusive, async () => { m.app(req, res); await done; });
  if (!ok && !res.headersSent) {
    res.statusCode = 503; res.setHeader('content-type', 'application/json'); res.removeHeader('set-cookie'); res.removeHeader('content-length');
    realEnd(JSON.stringify({ error: 'Your change could not be saved. Please try again.' }));
    return;
  }
  realEnd(...(ended ?? []));
}

/** a plain explanation when the database itself cannot be reached (never echoes the connection string) */
function dbError(e: unknown): string {
  const err = e as { code?: string; message?: string };
  const m = String(err?.message || ''), c = String(err?.code || '');
  if (c === '28P01' || /password authentication failed/i.test(m)) return 'Database password rejected. Copy DATABASE_URL again from the ERP project (the password may have been changed), then redeploy.';
  if (c === '3D000' || /database .* does not exist/i.test(m)) return 'The database name in DATABASE_URL does not exist. Copy DATABASE_URL again from the ERP project, then redeploy.';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(c)) return 'The database host in DATABASE_URL was not found. Copy the full DATABASE_URL again from the ERP project, then redeploy.';
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'].includes(c) || /timeout|terminated unexpectedly/i.test(m)) return 'The database could not be reached just now. Please try again in a minute.';
  if (/ssl|certificate/i.test(m)) return 'Database SSL connection failed. Make sure DATABASE_URL ends with ?sslmode=require, then redeploy.';
  return '';
}
export default function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // A new browser has no refresh credential. Return the same unauthenticated
  // status without opening the database, syncing masters or queuing a writer.
  if (req.method === 'POST' && req.url?.split('?')[0] === '/api/v1/auth/refresh' &&
      !(req.headers.cookie || '').split(';').some(part => part.trim().startsWith('zkc_rt='))) {
    res.statusCode = 401;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Not signed in' }));
    return Promise.resolve();
  }
  // one request at a time per function instance: the engine is synchronous and shares one database connection
  // A request that has not finished within REQUEST_BUDGET_MS is answered with "busy" and the queue moves on, so one
  // stuck request can never block every later request on this instance (its own work is left to finish or fail).
  const guarded = () => new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error('request exceeded its time budget'), { busy: true })), REQUEST_BUDGET_MS);
    serve(req, res).then(() => { clearTimeout(t); resolve(); }, (e) => { clearTimeout(t); reject(e); });
  });
  const run = queue.then(guarded).catch((e) => {
    console.error('[cloud] request failed:', e);
    if (!res.headersSent) { res.statusCode = 500; res.setHeader('content-type', 'application/json'); }
    if (!res.headersSent && (e as { busy?: boolean })?.busy) res.statusCode = 503;
    if (!res.writableEnded) (Object.getPrototypeOf(res).end as (...a: unknown[]) => void).call(res, JSON.stringify({ error: (e as { busy?: boolean })?.busy ? 'The server is busy right now. Please try again in a moment.' : dbError(e) || 'Something went wrong on the server. The error has been logged.' }));
  });
  queue = run;
  return run;
}
