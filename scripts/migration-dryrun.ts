// Migration dry run: never touches the source database.
//   node scripts/migration-dryrun.ts [path/to/zkc_hrms.sqlite]   (default: $HRMS_DATA_DIR/zkc_hrms.sqlite or data/zkc_hrms.sqlite)
// 1. copies the database to a temporary file
// 2. applies every pending migration to the copy and reports row counts before/after for every table
// 3. reverses the applied migrations (their `down` SQL) on the copy and checks every original row count and column comes back
// 4. deletes the copy. Exit code 1 if any check fails.
// For the cloud runtime (Postgres snapshot), first download the snapshot with the backup tools in Settings → Backups,
// then point this script at the downloaded .sqlite file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../server/db.ts';

type Row = Record<string, any>;
const src = path.resolve(process.argv[2] ?? path.join(process.env.HRMS_DATA_DIR || 'data', 'zkc_hrms.sqlite'));
if (!fs.existsSync(src)) { console.error(`No database at ${src}`); process.exit(1); }
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hrms-dryrun-')), 'copy.sqlite');
const source = new DatabaseSync(src, { readOnly: true });
source.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
source.close();
const db = new DatabaseSync(tmp);

const tables = (): string[] => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Row[]).map((r) => r.name);
const counts = (): Record<string, number> => Object.fromEntries(tables().map((t) => [t, Number((db.prepare(`SELECT count(*) c FROM "${t}"`).get() as Row).c)]));
const columns = (t: string): string[] => (db.prepare(`PRAGMA table_info("${t}")`).all() as Row[]).map((c) => c.name);
let failed = false;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? '  ✔' : '  ✘'} ${msg}`); if (!ok) failed = true; };

try {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const done = new Set((db.prepare('SELECT version FROM schema_migrations').all() as Row[]).map((r) => Number(r.version)));
  const pending = MIGRATIONS.filter((m) => !done.has(m.version));
  console.log(`Source: ${src}`);
  console.log(`Applied versions: [${[...done].sort((a, b) => a - b).join(', ')}]  Pending: [${pending.map((m) => m.version).join(', ')}]`);
  if (!pending.length) { console.log('Nothing to migrate.'); process.exit(0); }
  const before = counts();
  const beforeCols = Object.fromEntries(Object.keys(before).map((t) => [t, columns(t)]));

  console.log('\nApplying to the copy:');
  for (const m of pending) {
    db.exec('BEGIN');
    try { db.exec(m.up); db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)').run(m.version, m.name, new Date().toISOString()); db.exec('COMMIT'); console.log(`  ✔ ${m.version}: ${m.name}`); }
    catch (e) { db.exec('ROLLBACK'); check(false, `${m.version} failed: ${(e as Error).message}`); throw e; }
  }
  const after = counts();
  console.log('\nRow counts (existing tables must be unchanged):');
  for (const [t, n] of Object.entries(before)) if (t !== 'schema_migrations') check(after[t] === n, `${t}: ${n} → ${after[t]}`);
  for (const t of Object.keys(after).filter((t) => !(t in before))) console.log(`  + new table ${t} (${after[t]} rows)`);
  if (columns('employees').includes('privacy_level')) {
    const lv = db.prepare('SELECT privacy_level, count(*) c FROM employees GROUP BY privacy_level').all() as Row[];
    console.log(`\nEmployees by privacy level after migration: ${lv.map((r) => `L${r.privacy_level}=${r.c}`).join(', ') || 'none'}`);
    check(lv.every((r) => Number(r.privacy_level) === 1), 'every existing employee starts at Level 1 (no visibility change until the owner classifies someone)');
  }

  console.log('\nRollback on the copy:');
  for (const m of [...pending].reverse()) {
    if (!m.down) { console.log(`  · ${m.version} has no automatic rollback (restore the pre-migration backup instead)`); continue; }
    db.exec('BEGIN');
    try { db.exec(m.down); db.exec('COMMIT'); console.log(`  ✔ ${m.version} reversed`); } catch (e) { db.exec('ROLLBACK'); check(false, `${m.version} rollback failed: ${(e as Error).message}`); }
  }
  if (pending.every((m) => m.down)) {
    const back = counts();
    for (const [t, n] of Object.entries(before)) if (t !== 'schema_migrations') check(back[t] === n && columns(t).join() === beforeCols[t].join(), `${t} restored (${back[t]} rows, ${columns(t).length} columns)`);
  }
} finally {
  db.close();
  fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
}
console.log(failed ? '\nDRY RUN FAILED' : '\nDry run passed. The source database was not modified.');
process.exit(failed ? 1 : 0);
