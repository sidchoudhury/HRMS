// node:sqlite DatabaseSync on top of sql.js (asm.js build: no WebAssembly needed).
import initSqlJs from 'sql.js/dist/sql-asm.js';
import fs from './fs.ts';

let SQL: any;
export async function initSql(): Promise<void> { SQL = await (initSqlJs as any)(); }

export class DatabaseSync {
  static current: DatabaseSync;
  db: any;
  file: string;
  constructor(file: string, _opts?: unknown) {
    this.file = file;
    if (!_opts) DatabaseSync.current = this;
    this.db = fs.existsSync(file) ? new SQL.Database(fs.readFileSync(file)) : new SQL.Database();
  }
  exec(sql: string): void {
    const m = /^VACUUM INTO '(.+)'$/.exec(sql.trim());
    if (m) { fs.writeFileSync(m[1].replace(/''/g, "'"), this.export()); return; }
    this.db.exec(sql);
  }
  /** sql.js drops connection pragmas on export, so re-enable foreign keys afterwards */
  export(): Uint8Array { const out = this.db.export(); this.db.exec('PRAGMA foreign_keys = ON'); return out; }
  prepare(sql: string) {
    const db = this.db;
    const rows = (p: any[]) => {
      const st = db.prepare(sql);
      try { st.bind(p.map((v) => (typeof v === 'bigint' ? Number(v) : v === undefined ? null : v))); const out: any[] = []; while (st.step()) out.push(st.getAsObject()); return out; } finally { st.free(); }
    };
    return {
      all: (...p: any[]) => rows(p),
      get: (...p: any[]) => rows(p)[0],
      run: (...p: any[]) => { rows(p); return { changes: db.getRowsModified(), lastInsertRowid: db.exec('SELECT last_insert_rowid()')[0]?.values[0][0] ?? 0 }; },
    };
  }
  close(): void { this.db.close(); }
}
