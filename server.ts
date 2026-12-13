// INDO HRMS — Express server: REST API + Vite middleware (dev) / static dist (production)
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { openDb, DB_FILE } from './server/db.ts';
import { DEMO_DISABLED, initJwtSecret } from './server/auth.ts';
import { createApiApp } from './server/app.ts';
import { bootstrap } from './server/seed.ts';

const PORT = Number(process.env.PORT) || 3000;
const PROD = process.env.NODE_ENV === 'production';
const ROOT = import.meta.dirname;

openDb();
try { initJwtSecret(); } catch (e) { console.error((e as Error).message); process.exit(1); }
if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set — using a generated secret stored beside the database. Set JWT_SECRET in production.');
bootstrap();

const app = createApiApp();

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
