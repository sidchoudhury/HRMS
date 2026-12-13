// INDO HRMS — artifact preview. The whole backend (Express routes + SQLite) runs inside this page;
// data is saved in this browser's IndexedDB only.
import './shims/globals.ts';
import { files, dirty, removed } from './shims/fs.ts';
import { initSql, DatabaseSync } from './shims/sqlite.ts';
import express from './shims/express.ts';

const status = (t: string) => { const el = document.getElementById('boot-status'); if (el) el.textContent = t; };

// ───────── persistence (best effort) ─────────
const IDB = 'zkc-hrms-preview';
const idb = (): Promise<IDBDatabase> => new Promise((ok, no) => {
  const r = indexedDB.open(IDB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function loadFiles(): Promise<void> {
  try {
    const d = await idb();
    await new Promise<void>((ok, no) => {
      const c = d.transaction('files').objectStore('files').openCursor();
      c.onsuccess = () => { const cur = c.result; if (!cur) return ok(); files.set(String(cur.key), { data: cur.value.data, mtime: new Date(cur.value.mtime) }); cur.continue(); };
      c.onerror = () => no(c.error);
    });
  } catch { /* storage unavailable: run in memory */ }
}
let DB_FILE = '';
let saveTimer = 0;
async function saveNow(): Promise<void> {
  try {
    const main = (DatabaseSync as any).current as DatabaseSync;
    const d = await idb();
    const tx = d.transaction('files', 'readwrite'); const st = tx.objectStore('files');
    st.put({ data: main.export(), mtime: Date.now() }, DB_FILE);
    for (const p of dirty) { const f = files.get(p); if (f && p !== DB_FILE) st.put({ data: f.data, mtime: f.mtime.getTime() }, p); }
    for (const p of removed) if (p !== DB_FILE) st.delete(p);
    dirty.clear(); removed.clear();
  } catch { /* ignore */ }
}
const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = window.setTimeout(saveNow, 400); };

// ───────── cookie jar for the refresh token ─────────
const jar: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem('zkc_preview_cookies') ?? '{}'); } catch { return {}; } })();
function setCookie(v: string): void {
  const [pair, ...attrs] = v.split(';').map((s) => s.trim());
  const i = pair.indexOf('='); const name = pair.slice(0, i), val = pair.slice(i + 1);
  if (!val || attrs.some((a) => /^max-age=0$/i.test(a))) delete jar[name]; else jar[name] = val;
  try { localStorage.setItem('zkc_preview_cookies', JSON.stringify(jar)); } catch { /* ignore */ }
}

async function boot(): Promise<void> {
  status('Loading database engine…');
  await Promise.all([initSql(), loadFiles()]);
  const firstRun = files.size === 0;
  status(firstRun ? 'Creating the database (first visit takes a few seconds)…' : 'Opening your saved data…');
  await new Promise((r) => setTimeout(r, 30));
  const db = await import('../server/db.ts');
  const { HttpError } = await import('../server/util.ts');
  const { authRouter, requireAuth } = await import('../server/auth.ts');
  const { engineRouter } = await import('../server/engine.ts');
  const { api } = await import('../server/routes.ts');
  const { bootstrap } = await import('../server/seed.ts');
  DB_FILE = db.DB_FILE;
  db.openDb();
  bootstrap();
  // Preview data saved by an earlier version still holds the old sample content and demo employees: remove them once (a backup is taken first).
  if (!db.getSetting<boolean>('demo_profiles_removed', false)) {
    try { (await import('../server/purge.ts')).purgeDemoData(null); } catch (e) { console.warn('Demo data was not removed:', e); }
  }
  await saveNow();

  const app = express();
  app.get('/api/health', (_q: any, res: any) => res.json({ ok: true, service: 'zkc-india-hrms', time: new Date().toISOString() }));
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1', requireAuth, api, engineRouter);
  app.use('/api', (_q: any, _s: any, next: any) => next(new HttpError(404, 'API route not found')));
  app.use('/api', (err: any, _q: any, res: any, _n: any) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (String(err?.message ?? '').includes('UNIQUE constraint failed')) return res.status(409).json({ error: 'A record with the same unique value already exists.' });
    console.error('[api error]', err);
    res.status(500).json({ error: 'Something went wrong. The error has been logged.' });
  });

  const handle = (method: string, url: URL, headers: Headers, bodyText: string | null): Promise<Response> => new Promise((resolve) => {
    const h: Record<string, string> = { host: url.host, 'user-agent': navigator.userAgent };
    headers.forEach((v, k) => { h[k.toLowerCase()] = v; });
    const cookies = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookies) h.cookie = cookies;
    let body: any = {};
    if (bodyText) { try { body = JSON.parse(bodyText); } catch { return resolve(new Response(JSON.stringify({ error: 'Invalid JSON body.' }), { status: 400 })); } }
    const req: any = { method, url: url.pathname + url.search, path: url.pathname, params: {}, query: Object.fromEntries(url.searchParams), body, headers: h, ip: 'in-browser', secure: true, protocol: 'https' };
    let code = 200; const out = new Headers();
    const done = (b: BodyInit | null) => { if (method !== 'GET') scheduleSave(); resolve(new Response(code === 204 || code === 304 ? null : b, { status: code, headers: out })); };
    const res: any = {
      status(c: number) { code = c; return res; },
      setHeader(k: string, v: string) { if (k.toLowerCase() === 'set-cookie') setCookie(v); else out.set(k, v); return res; },
      json(o: unknown) { out.set('Content-Type', 'application/json'); done(JSON.stringify(o)); },
      send(b: any) { done(typeof b === 'string' ? b : new Uint8Array(b)); },
      download(file: string) { out.set('Content-Type', 'application/octet-stream'); done(files.get(file)!.data.slice()); },
      end() { done(null); },
    };
    app(req, res, (err?: unknown) => { code = 404; res.json({ error: err ? 'Unhandled error' : 'Not found' }); });
  });

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    await new Promise((r) => setTimeout(r, 0));
    return handle((init?.method ?? 'GET').toUpperCase(), url, new Headers(init?.headers), typeof init?.body === 'string' ? init.body : null);
  };

  // ───────── things the artifact frame does not allow ─────────
  const note = (t: string) => {
    const el = document.createElement('div');
    el.textContent = t;
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;background:#0f172a;color:#fff;padding:10px 16px;border-radius:12px;font:600 13px system-ui;box-shadow:0 8px 24px rgb(0 0 0/.3);max-width:90vw';
    document.body.appendChild(el); setTimeout(() => el.remove(), 4500);
  };
  window.confirm = () => true;
  window.print = () => note('Printing is not available inside this preview. It works in the hosted version of the app.');
  window.open = () => { note('Opening files in a new tab is not available inside this preview.'); return null; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (!this.download || !this.href.startsWith('blob:')) return click.call(this);
    const { href, download } = this;
    (async () => {
      try {
        const dl = await (window as any).claude?.use?.('downloads');
        if (!dl) throw new Error('unavailable');
        await dl.save({ filename: download, data: await (await realFetch(href)).blob() });
      } catch { note('Downloads are not available in this view of the preview.'); }
    })();
  };

  status('Starting…');
  const [{ createRoot }, { MemoryRouter }, { default: App }, { Providers }, { createElement: e }] = await Promise.all([
    import('react-dom/client'), import('react-router-dom'), import('../src/App.tsx'), import('../src/lib/ctx.tsx'), import('react'),
  ]);
  await import('../src/index.css');
  const root = document.getElementById('root')!;
  root.textContent = '';
  createRoot(root).render(e(MemoryRouter, { initialEntries: ['/'] }, e(Providers, null, e(App))));
  const pill = document.createElement('div');
  pill.textContent = 'Preview · data stays in this browser';
  pill.style.cssText = 'position:fixed;right:12px;bottom:10px;z-index:9999;background:rgb(15 23 42/.85);color:#fff;padding:4px 10px;border-radius:999px;font:600 11px system-ui;pointer-events:none';
  document.body.appendChild(pill);
}
boot().catch((err) => { console.error(err); status('The preview could not start: ' + (err?.message ?? err)); });
