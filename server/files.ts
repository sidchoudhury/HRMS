// Private file storage for photographs. File contents never go into the SQLite database: on Vercel that database is
// one snapshot rewritten on every save, so photos there would make every save slower. The database keeps the
// metadata (who, when, which attendance, size, checksum); the bytes live in a store:
//   • local / Docker / Render: files under HRMS_DATA_DIR/files (kept out of the public web root);
//   • Vercel: the hrms_files table in the same Postgres database (registered by server/vercel.ts).
// Files are only ever served through an authenticated, permission-checked API route.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db.ts';

export interface FileStore {
  name: string;
  put(key: string, buf: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<{ buf: Buffer; mime: string } | null>;
  del(key: string): Promise<void>;
}

const safeKey = (key: string): string => {
  if (!/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(key)) throw new Error('Invalid file key');
  return key;
};

export function diskStore(root = path.join(DATA_DIR, 'files')): FileStore {
  const where = (key: string) => path.join(root, safeKey(key));
  return {
    name: 'disk',
    async put(key, buf, mime) {
      const p = where(key);
      await fs.promises.mkdir(path.dirname(p), { recursive: true });
      await fs.promises.writeFile(p + '.tmp', buf);
      await fs.promises.rename(p + '.tmp', p);
      await fs.promises.writeFile(p + '.mime', mime);
    },
    async get(key) {
      const p = where(key);
      try { return { buf: await fs.promises.readFile(p), mime: (await fs.promises.readFile(p + '.mime', 'utf8')).trim() }; } catch { return null; }
    },
    async del(key) {
      const p = where(key);
      await fs.promises.rm(p, { force: true });
      await fs.promises.rm(p + '.mime', { force: true });
    },
  };
}

let store: FileStore = diskStore();
export const setFileStore = (s: FileStore): void => { store = s; };
export const files = (): FileStore => store;
