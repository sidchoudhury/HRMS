// INDO HRMS — Express server: REST API + Vite middleware (dev) / static dist (production)
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { openDb, DB_FILE } from './server/db.ts';
import { HttpError } from './server/util.ts';
import { authRouter, requireAuth, DEMO_DISABLED, initJwtSecret } from './server/auth.ts';
import { engineRouter } from './server/engine.ts';
import { api } from './server/routes.ts';
import { erpRouter } from './server/erp.ts';
import { bootstrap } from './server/seed.ts';

const PORT = Number(process.env.PORT) || 3000;
const PROD = process.env.NODE_ENV === 'production';
const ROOT = import.meta.dirname;

openDb();
try { initJwtSecret(); } catch (e) { console.error((e as Error).message); process.exit(1); }
if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set — using a generated secret stored beside the database. Set JWT_SECRET in production.');
bootstrap();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use('/api', express.json({ limit: '6mb' }));
app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'zkc-india-hrms', time: new Date().toISOString() }));
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/integrations/erp', erpRouter);
app.use('/api/v1', requireAuth, api, engineRouter);
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'API route not found')));

// API error handler — JSON only, never leaks stack traces
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err as { status?: number; message?: string; type?: string; code?: string };
  if (e instanceof HttpError) { res.status(e.status).json({ error: e.message }); return; }
  if (e?.type === 'entity.too.large') { res.status(413).json({ error: 'Upload is too large.' }); return; }
  if (e?.type === 'entity.parse.failed') { res.status(400).json({ error: 'Invalid JSON body.' }); return; }
  if (String(e?.message ?? '').includes('UNIQUE constraint failed')) { res.status(409).json({ error: 'A record with the same unique value already exists.' }); return; }
  console.error('[api error]', err);
  res.status(500).json({ error: 'Something went wrong on the server. The error has been logged.' });
});

if (PROD) {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error('dist/ not found. Run "npm run build" before "npm start".');
    process.exit(1);
  }
  app.use(express.static(dist, { index: false, maxAge: '7d', setHeaders: (res, file) => { if (/(\.html|sw\.js|\.webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, 'index.html'));
  });
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true, hmr: { port: 24679 } }, appType: 'spa' });
  app.use(vite.middlewares);
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`INDO HRMS running at http://localhost:${PORT}  (${PROD ? 'production' : 'development'})`);
  console.log(`Database: ${DB_FILE}`);
  console.log(`Demo accounts: ${DEMO_DISABLED ? 'disabled (set ENABLE_DEMO_ACCOUNTS=true to enable)' : 'enabled'}`);
});
