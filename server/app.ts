// The API application (no static files): shared by the Node server (server.ts) and the Vercel function (server/vercel.ts)
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { HttpError } from './util.ts';
import { authRouter, requireAuth } from './auth.ts';
import { engineRouter } from './engine.ts';
import { api } from './routes.ts';
import { erpRouter } from './erp.ts';

export function createApiApp(): express.Express {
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

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'indo-hrms', time: new Date().toISOString() }));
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
  return app;
}
