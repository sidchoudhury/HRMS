// In-memory file system, persisted to IndexedDB by the artifact runtime.
export const files = new Map<string, { data: Uint8Array; mtime: Date }>();
export const dirty = new Set<string>();
export const removed = new Set<string>();
const enc = new TextEncoder();
const put = (p: string, data: Uint8Array) => { files.set(p, { data, mtime: new Date() }); dirty.add(p); removed.delete(p); };
const need = (p: string) => { const f = files.get(p); if (!f) throw new Error(`ENOENT: ${p}`); return f; };
const fs = {
  mkdirSync() {},
  existsSync: (p: string) => files.has(p),
  readFileSync: (p: string, e?: string): any => (e ? new TextDecoder().decode(need(p).data) : need(p).data),
  writeFileSync: (p: string, d: string | Uint8Array) => put(p, typeof d === 'string' ? enc.encode(d) : d),
  statSync: (p: string) => { const f = need(p); return { size: f.data.length, mtime: f.mtime }; },
  readdirSync: (dir: string) => [...files.keys()].filter((k) => k.startsWith(dir + '/') && !k.slice(dir.length + 1).includes('/')).map((k) => k.slice(dir.length + 1)),
  rmSync: (p: string) => { if (files.delete(p)) { removed.add(p); dirty.delete(p); } },
  copyFileSync: (a: string, b: string) => put(b, need(a).data.slice()),
};
export default fs;
