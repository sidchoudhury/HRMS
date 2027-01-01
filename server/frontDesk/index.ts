// Front Desk Management: one router for the app. Importing the sub-modules registers their dashboard summaries,
// reports, QR verifiers, file kinds and reminder sweeps with core.ts.
import express from 'express';
import { fdRouter } from './core.ts';
import './hub.ts';
import { fdKioskRouter } from './kiosk.ts';
import { fdVisitorsRouter } from './visitors.ts';
import { fdCouriersRouter } from './couriers.ts';
import { fdInterviewsRouter } from './interviews.ts';
import { fdMovementRouter } from './movement.ts';
import { fdMaterialsRouter } from './materials.ts';

export const frontDeskRouter = express.Router();
frontDeskRouter.use(fdRouter, fdKioskRouter, fdVisitorsRouter, fdCouriersRouter, fdInterviewsRouter, fdMovementRouter, fdMaterialsRouter);
