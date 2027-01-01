// The API application (no static files): shared by the Node server (server.ts) and the Vercel function (server/vercel.ts)
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { HttpError } from './util.ts';
import { impossibleDates } from '../shared/dates.ts';
import { TEST_CLOCK, setTestClock } from './clock.ts';
import { authRouter, requireAuth, requirePasswordChanged } from './auth.ts';
import { userAdminRouter } from './userAdmin.ts';
import { engineRouter } from './engine.ts';
import { api } from './routes.ts';
import { probationRouter } from './probation.ts';
import { recruitmentRouter } from './recruitment.ts';
import { lettersRouter } from './letters.ts';
import { dossierRouter } from './dossier.ts';
import { thirdPartyRouter } from './thirdParty.ts';
import { gpsRouter } from './gps.ts';
import { onboardingRouter } from './onboarding.ts';
import { toolsLabRouter } from './toolsLab.ts';
import { photoRouter } from './photos.ts';
import { ownerRouter } from './owner.ts';
import { erpRouter } from './erp.ts';
import { frontDeskRouter } from './frontDesk/index.ts';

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
  // No impossible calendar date (2025-02-30, 2025-04-31 …) enters through any route, body or query: rejected before any handler runs
  app.use('/api', (req, _res, next) => {
    const badDates = [...impossibleDates(req.body), ...impossibleDates(req.query)];
    next(badDates.length ? new HttpError(400, `Invalid date: ${badDates.join(', ')} does not exist on the calendar.`) : undefined);
  });

  if (TEST_CLOCK) {   // automated tests only — never set HRMS_TEST_CLOCK in a real deployment
    console.warn('[test] HRMS_TEST_CLOCK=1: the application clock can be moved through POST /api/test/clock');
    app.post('/api/test/clock', (req, res) => { try { setTestClock(String(req.body?.at)); res.json({ at: new Date(Date.parse(String(req.body?.at))).toISOString() }); } catch (e) { res.status(400).json({ error: (e as Error).message }); } });
  }
  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'indo-hrms', time: new Date().toISOString() }));
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/integrations/erp', erpRouter);
  // a temporary password must be replaced before anything else: only /auth/me, /auth/change-password and /auth/logout work until then
  app.use('/api/v1', requireAuth, requirePasswordChanged, userAdminRouter, ownerRouter, photoRouter, probationRouter, recruitmentRouter, lettersRouter, dossierRouter, thirdPartyRouter, gpsRouter, onboardingRouter, toolsLabRouter, frontDeskRouter, api, engineRouter);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'API route not found')));

  // API error handler — JSON only, never leaks stack traces
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { status?: number; message?: string; type?: string; code?: string };
    if (e instanceof HttpError) { res.status(e.status).json(e.code ? { error: e.message, code: e.code } : { error: e.message }); return; }
    if (e?.type === 'entity.too.large') { res.status(413).json({ error: 'Upload is too large.' }); return; }
    if (e?.type === 'entity.parse.failed') { res.status(400).json({ error: 'Invalid JSON body.' }); return; }
    if (String(e?.message ?? '').includes('UNIQUE constraint failed')) { res.status(409).json({ error: 'A record with the same unique value already exists.' }); return; }
    console.error('[api error]', err);
    res.status(500).json({ error: 'Something went wrong on the server. The error has been logged.' });
  });
  return app;
}
