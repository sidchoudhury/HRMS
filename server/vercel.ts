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

const URL_ = process.env.HRMS_DATABASE_URL || process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '';
const LOCK = 7702;                 // the ERP uses 7701
const KEEP_BACKUPS = 15;
const ERP_CHECK_MS = 60_000;

let pool: pg.Pool;
const db = () => pool || (pool = new pg.Pool({ connectionString: URL_, max: 3, idleTimeoutMillis: 10000 }));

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
  erp.setErpDbSource(readErpMasters);
  return (mods = { dbm, app: createApiApp() as unknown as Mods['app'], erp, bootstrap });
}

/** ERP masters straight from the ERP tables in the shared database (null when the ERP tables are not there) */
async function readErpMasters(): Promise<Record<string, any> | null> {
  try {
    const rows = (await db().query(`select k, v from erp_kv where v is not null and (k like 'd/branches/%' or k like 'd/banks/%' or k in ('m/settings/companies','m/settings/coCodes','w/_co'))`)).rows;
    return (await loadModules()).erp.payloadFromErpRows(rows);
  } catch (e) { if ((e as { code?: string }).code === '42P01') return null; throw e; }
}
async function erpVersion(): Promise<string | null> {
  try {
    const r = (await db().query(`select coalesce(max(ver),0)::text v from erp_kv where k like 'd/branches/%' or k like 'd/banks/%' or k in ('m/settings/companies','m/settings/coCodes','w/_co')`)).rows[0];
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
    await c.query('select pg_advisory_xact_lock($1)', [LOCK]);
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
    await c.query('select pg_advisory_xact_lock($1)', [LOCK]);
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
  if (!URL_) { res.statusCode = 503; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ error: 'Database is not connected. Connect the Postgres database (DATABASE_URL) to this Vercel project.' })); return; }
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

export default function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // one request at a time per function instance: the engine is synchronous and shares one database connection
  const run = queue.then(() => serve(req, res)).catch((e) => {
    console.error('[cloud] request failed:', e);
    if (!res.headersSent) { res.statusCode = 500; res.setHeader('content-type', 'application/json'); }
    if (!res.writableEnded) (Object.getPrototypeOf(res).end as (...a: unknown[]) => void).call(res, JSON.stringify({ error: 'Something went wrong on the server. The error has been logged.' }));
  });
  queue = run;
  return run;
}
