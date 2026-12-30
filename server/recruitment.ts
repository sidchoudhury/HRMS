// Recruitment & ATS: dashboard figures, Kanban stage moves with history, interviews, offers, résumé files and AI résumé parsing.
// Candidates and job openings stay in the existing records collections ('candidates', 'job-openings'), so the generic screens,
// transitions and the hire → employee conversion keep working on the same rows.
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { run, now, uid, tx } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, can, need, branchAllowed, audit, ist, isDate, isTime, str } from './util.ts';
import type { Req, Handler, SessionUser } from './util.ts';
import { getRec } from './engine.ts';
import { recs } from './domain.ts';
import { files } from './files.ts';

export const recruitmentRouter = express.Router();
const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);

export const PIPELINE = ['applied', 'screening', 'technical', 'hr_interview', 'offered', 'hired'] as const;
const STAGE_LABEL: Record<string, string> = { applied: 'Applied', screening: 'Screening', technical: 'Technical Round', interview: 'Technical Round', hr_interview: 'HR Interview', offered: 'Offered', hired: 'Hired', rejected: 'Rejected' };
const HR_ONLY = (u: SessionUser) => u.role === 'super_admin' || u.role === 'hr';
/** the earlier single "interview" stage is shown in the Technical Round column */
export const stageOf = (status: string) => (status === 'interview' ? 'technical' : status);

const save = (r: Row) => run('UPDATE records SET status = ?, data = ?, updated_at = ? WHERE id = ?', r.status, JSON.stringify(r.data), now(), r.id);
function visible(u: SessionUser, r: Row | undefined): boolean { return !!r && can(u, 'recruitment', 'view') && (!r.branch_id || branchAllowed(u, r.branch_id)); }
function loadCand(u: SessionUser, id: string): Row {
  need(u, 'recruitment', 'view');
  const r = getRec('candidates', id);
  if (!visible(u, r)) notFound('Candidate not found');
  return r!;
}
function editable(u: SessionUser, r: Row): void {
  need(u, 'recruitment', 'edit');
  if (!['super_admin', 'hr', 'manager'].includes(u.role)) forbid('Your role cannot change candidates.');
  if (!r.branch_id ? u.role === 'manager' : !branchAllowed(u, r.branch_id)) forbid('This candidate is outside your authorised branch.');
}
const pushHist = (r: Row, entry: Row) => { (r.data.history ??= []).push({ at: now(), ...entry }); };
const upcoming = (r: Row) => ((r.data.interviews ?? []) as Row[]).filter((i) => i.result === 'pending' && i.date >= ist().date).sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')))[0];
const syncInterviewDate = (r: Row) => { const n = upcoming(r); if (n) r.data.interview_date = n.date; };

// ───────── dashboard ─────────
recruitmentRouter.get('/recruitment/summary', h((req, res) => {
  const u = req.user;
  need(u, 'recruitment', 'view');
  const { date, month } = ist();
  const cands = recs('candidates').filter((r) => visible(u, r));
  const jobs = recs('job-openings').filter((r) => visible(u, r));
  const stageCount = Object.fromEntries([...PIPELINE, 'rejected'].map((s) => [s, cands.filter((c) => stageOf(c.status) === s).length]));
  const todays: Row[] = [];
  for (const c of cands) {
    const list = (c.data.interviews ?? []) as Row[];
    for (const i of list) if (i.date === date) todays.push({ candidate_id: c.id, name: c.data.name, round: i.round, time: i.time ?? null, interviewer: i.interviewer ?? null, mode: i.mode ?? null, result: i.result });
    if (!list.length && c.status === 'interview' && c.data.interview_date === date) todays.push({ candidate_id: c.id, name: c.data.name, round: 'technical', time: null, interviewer: null, mode: null, result: 'pending' });
  }
  const hiredAt = (c: Row) => ((c.data.history ?? []) as Row[]).filter((x) => x.to === 'hired').map((x) => String(x.at)).pop() ?? c.updated_at;
  res.json({
    total: cands.length,
    new_applications: stageCount.applied,
    interviews_today: todays.length,
    offers_pending: cands.filter((c) => c.status === 'offered' && (c.data.offer?.response ?? 'pending') === 'pending').length,
    hired_this_month: cands.filter((c) => c.status === 'hired' && ist(new Date(hiredAt(c))).month === month).length,
    stages: stageCount, today: todays.sort((a, b) => String(a.time).localeCompare(String(b.time))),
    applications_by_job: Object.fromEntries(jobs.map((j) => [j.id, cands.filter((c) => c.data.job_id === j.id).length])),
  });
}));

// ───────── Kanban move ─────────
function needOffer(r: Row): void {
  const o = r.data.offer;
  if (!o || !(Number(o.salary) > 0) || !isDate(o.offer_date) || !isDate(o.joining_date)) bad('Record the offer (salary, offer date and joining date) before moving the candidate to Offered.');
}
recruitmentRouter.post('/recruitment/candidates/:id/move', h((req, res) => {
  const u = req.user;
  const r = loadCand(u, String(req.params.id));
  editable(u, r);
  const to = String(req.body?.to ?? '');
  if (!(PIPELINE as readonly string[]).includes(to)) bad('Choose a pipeline stage.');
  const from = r.status as string;
  if (stageOf(from) === to) return res.json(r);
  if (from === 'rejected') bad('This candidate was rejected. Add them again as a new application if they re-apply.');
  if (from === 'hired') bad('A hired candidate cannot be moved back in the pipeline.');
  if ((to === 'offered' || to === 'hired') && !HR_ONLY(u)) forbid('Offers and hiring are recorded by HR.');
  if (to === 'offered') needOffer(r);
  if (to === 'hired') {
    needOffer(r);
    if (r.data.offer.response !== 'accepted') bad('Record the candidate’s acceptance of the offer before marking them hired.');
  }
  if (from === 'offered' && to !== 'hired' && r.data.offer?.response === 'accepted') bad('The candidate has accepted the offer; mark them hired or reject the application.');
  const remarks = str(req.body?.remarks, 300) || null;
  tx(() => {
    r.status = to;
    pushHist(r, { by: u.name, action: `Moved to ${STAGE_LABEL[to]}`, from, to, remarks });
    save(r);
    audit(u, 'CANDIDATE_STAGE_CHANGED', 'candidates', r.id, { name: r.data.name, from, to, remarks }, { branch: r.branch_id, ip: req.ip });
  });
  res.json(getRec('candidates', r.id));
}));

// ───────── interviews ─────────
const ROUNDS = ['screening', 'technical', 'hr'], MODES = ['In person', 'Video call', 'Phone'], RESULTS = ['pending', 'pass', 'fail', 'hold'];
recruitmentRouter.post('/recruitment/candidates/:id/interviews', h((req, res) => {
  const u = req.user;
  const r = loadCand(u, String(req.params.id));
  editable(u, r);
  if (['hired', 'rejected'].includes(r.status)) bad('Interviews cannot be scheduled for a closed application.');
  const b = req.body ?? {};
  const round = ROUNDS.includes(b.round) ? b.round : bad('Choose the interview round.');
  if (!isDate(b.date)) bad('Interview date is required.');
  if (b.time && !isTime(b.time)) bad('Interview time must be HH:MM.');
  const mode = !b.mode ? 'In person' : MODES.includes(b.mode) ? b.mode : bad('Choose the interview mode.');
  const interviewer = str(b.interviewer, 120);
  if (!interviewer) bad('Name the interviewer.');
  const iv = { id: uid('iv'), round, date: b.date, time: b.time || null, interviewer, mode, location: str(b.location, 200) || null, result: 'pending', feedback: null, scheduled_by: u.name, scheduled_at: now() };
  tx(() => {
    (r.data.interviews ??= []).push(iv);
    syncInterviewDate(r);
    pushHist(r, { by: u.name, action: `Scheduled ${round === 'hr' ? 'HR' : round} interview`, details: `${b.date}${b.time ? ' ' + b.time : ''} with ${interviewer}` });
    save(r);
    audit(u, 'INTERVIEW_SCHEDULED', 'candidates', r.id, { name: r.data.name, round, date: b.date, interviewer }, { branch: r.branch_id });
  });
  res.status(201).json(getRec('candidates', r.id));
}));
recruitmentRouter.put('/recruitment/candidates/:id/interviews/:iid', h((req, res) => {
  const u = req.user;
  const r = loadCand(u, String(req.params.id));
  editable(u, r);
  const iv = ((r.data.interviews ?? []) as Row[]).find((i) => i.id === req.params.iid);
  if (!iv) notFound('Interview not found');
  const b = req.body ?? {};
  const result = b.result === undefined ? iv!.result : RESULTS.includes(b.result) ? b.result : bad('Choose the interview result.');
  const feedback = b.feedback === undefined ? iv!.feedback : str(b.feedback, 1500) || null;
  if (result !== 'pending' && !feedback) bad('Write the interview feedback with the result.');
  if (b.date !== undefined && !isDate(b.date)) bad('Interview date is not valid.');
  if (b.time !== undefined && b.time && !isTime(b.time)) bad('Interview time must be HH:MM.');
  tx(() => {
    Object.assign(iv!, { result, feedback, ...(b.date ? { date: b.date } : {}), ...(b.time !== undefined ? { time: b.time || null } : {}), ...(b.interviewer ? { interviewer: str(b.interviewer, 120) } : {}),
      ...(b.next ? { next: str(b.next, 200) } : {}), updated_by: u.name, updated_at: now() });
    syncInterviewDate(r);
    pushHist(r, { by: u.name, action: `Interview ${iv!.round === 'hr' ? 'HR' : iv!.round}: ${result}`, details: feedback });
    save(r);
    audit(u, 'INTERVIEW_UPDATED', 'candidates', r.id, { name: r.data.name, round: iv!.round, result }, { branch: r.branch_id });
  });
  res.json(getRec('candidates', r.id));
}));

// ───────── offers ─────────
recruitmentRouter.post('/recruitment/candidates/:id/offer', h((req, res) => {
  const u = req.user;
  const r = loadCand(u, String(req.params.id));
  editable(u, r);
  if (!HR_ONLY(u)) forbid('Offers are made by HR.');
  if (['hired', 'rejected'].includes(r.status)) bad('This application is closed.');
  if (['applied', 'screening'].includes(r.status)) bad('Make an offer after the technical or HR interview.');
  const b = req.body ?? {};
  const salary = Number(b.salary);
  if (!(salary > 0) || salary > 1e8) bad('Enter the offered monthly salary.');
  const offerDate = str(b.offer_date, 10) || ist().date;
  if (!isDate(offerDate) || offerDate > ist().date) bad('Offer date must be a valid date, not in the future.');
  if (!isDate(b.joining_date) || b.joining_date < offerDate) bad('Joining date must be on or after the offer date.');
  const offer = { id: uid('of'), salary, offer_date: offerDate, joining_date: b.joining_date, remarks: str(b.remarks, 500) || null, response: 'pending', by: u.name, at: now() };
  tx(() => {
    if (r.data.offer) (r.data.offers ??= []).push({ ...r.data.offer, superseded_at: now() });
    r.data.offer = offer;
    const from = r.status;
    r.status = 'offered';
    pushHist(r, { by: u.name, action: 'Offer made', from, to: 'offered', details: `₹${salary}/month, joining ${b.joining_date}` });
    save(r);
    audit(u, 'OFFER_MADE', 'candidates', r.id, { name: r.data.name, salary, joining_date: b.joining_date }, { branch: r.branch_id, ip: req.ip });
  });
  res.status(201).json(getRec('candidates', r.id));
}));
recruitmentRouter.post('/recruitment/candidates/:id/offer/response', h((req, res) => {
  const u = req.user;
  const r = loadCand(u, String(req.params.id));
  editable(u, r);
  if (!HR_ONLY(u)) forbid('Offer responses are recorded by HR.');
  if (r.status !== 'offered' || !r.data.offer) bad('There is no open offer for this candidate.');
  if (r.data.offer.response !== 'pending') bad(`The offer was already ${r.data.offer.response}.`);
  const response = ['accepted', 'declined'].includes(req.body?.response) ? req.body.response : bad('Choose accepted or declined.');
  const remarks = str(req.body?.remarks, 400) || null;
  if (response === 'declined' && !remarks) bad('Record why the offer was declined.');
  tx(() => {
    Object.assign(r.data.offer, { response, response_at: now(), response_by: u.name, response_remarks: remarks });
    if (response === 'declined') r.status = 'rejected';
    pushHist(r, { by: u.name, action: `Offer ${response}`, ...(response === 'declined' ? { from: 'offered', to: 'rejected' } : {}), remarks });
    save(r);
    audit(u, response === 'accepted' ? 'OFFER_ACCEPTED' : 'OFFER_DECLINED', 'candidates', r.id, { name: r.data.name, remarks }, { branch: r.branch_id, ip: req.ip });
  });
  res.json(getRec('candidates', r.id));
}));

// ───────── résumé file ─────────
const RESUME_MIME: Record<string, string> = { 'application/pdf': 'pdf', 'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'text/plain': 'txt' };
function decodeFile(raw: unknown, types: Record<string, string>): { mime: string; buf: Buffer } {
  const m = /^data:([\w./+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(raw ?? ''));
  if (!m || !types[m[1]]) bad(`Attach a ${[...new Set(Object.values(types))].join(', ').toUpperCase()} file.`);
  const buf = Buffer.from(m![2], 'base64');
  if (buf.length > 2 * 1024 * 1024) bad('The file must be smaller than 2 MB.');
  return { mime: m![1], buf };
}
recruitmentRouter.post('/recruitment/candidates/:id/resume', h(async (req, res) => {
  const u = req.user;
  const r = loadCand(u, String(req.params.id));
  editable(u, r);
  const { mime, buf } = decodeFile(req.body?.file, RESUME_MIME);
  const key = `resumes/${r.id}.${RESUME_MIME[mime]}`;
  await files().put(key, buf, mime);
  const name = str(req.body?.name, 120).replace(/[^\w.\- ]/g, '_') || `resume.${RESUME_MIME[mime]}`;
  r.data.resume = { key, name, mime, size: buf.length, at: now(), by: u.name };
  pushHist(r, { by: u.name, action: 'Résumé uploaded', details: name });
  save(r);
  audit(u, 'RESUME_UPLOADED', 'candidates', r.id, { name: r.data.name, file: name }, { branch: r.branch_id });
  res.status(201).json(getRec('candidates', r.id));
}));
recruitmentRouter.get('/recruitment/candidates/:id/resume', h(async (req, res) => {
  const r = loadCand(req.user, String(req.params.id));
  if (!r.data.resume) notFound('No résumé uploaded');
  const f = await files().get(r.data.resume.key);
  if (!f) notFound('The résumé file is missing from storage');
  audit(req.user, 'RESUME_VIEWED', 'candidates', r.id, { name: r.data.name }, { branch: r.branch_id });
  res.setHeader('Content-Type', f!.mime);
  res.setHeader('Content-Disposition', `inline; filename="${String(r.data.resume.name).replace(/[^\w.\-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f!.buf);
}));

// ───────── AI résumé parsing (the key stays on the server; HR verifies before saving) ─────────
const CV_FIELDS = ['name', 'email', 'phone', 'skills', 'education', 'work_experience', 'previous_companies', 'current_designation', 'qualifications'] as const;
export function cleanParsed(parsed: Row): Row {
  const out: Row = {};
  for (const k of CV_FIELDS) {
    const v = parsed?.[k];
    out[k] = Array.isArray(v) ? v.map((x) => str(x, 200)).filter(Boolean).join(', ').slice(0, 2000) : str(v, 2000);
  }
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) out.email = '';
  out.phone = String(out.phone ?? '').replace(/[^\d+]/g, '').slice(0, 15);
  const years = Number(parsed?.experience_years);
  out.experience_years = Number.isFinite(years) && years >= 0 && years < 60 ? Math.round(years * 10) / 10 : null;
  return out;
}
recruitmentRouter.post('/recruitment/parse-cv', h(async (req, res) => {
  const u = req.user;
  need(u, 'recruitment', 'create');
  const text = str(req.body?.text, 20000);
  let part: Row;
  if (text) part = { text: 'RÉSUMÉ TEXT:\n' + text };
  else { const { mime, buf } = decodeFile(req.body?.file, { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'text/plain': 'txt' }); part = mime === 'text/plain' ? { text: 'RÉSUMÉ TEXT:\n' + buf.toString('utf8').slice(0, 20000) } : { inlineData: { mimeType: mime, data: buf.toString('base64') } }; }
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(503, 'AI résumé parsing is not configured. Set GEMINI_API_KEY on the server, or fill the candidate form by hand.');
  const ai = new GoogleGenAI({ apiKey: key });
  try {
    const r = await ai.models.generateContent({ model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [part, { text: `Extract facts from this résumé. Reply with JSON only, keys: ${CV_FIELDS.join(', ')}, experience_years. skills, previous_companies and qualifications are comma-separated strings; education and work_experience are short multi-line strings. Copy only what is written in the résumé. If a value is not present, use an empty string (or null for experience_years). Never guess or invent.` }] }],
      config: { temperature: 0, responseMimeType: 'application/json' } });
    const out = cleanParsed(JSON.parse(r.text ?? '{}'));
    audit(u, 'RESUME_PARSED_AI', 'candidates', null, { fields_found: Object.values(out).filter((v) => v !== '' && v !== null).length });
    res.json({ ...out, verify: 'Check every field against the résumé before saving.' });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'Résumé parsing failed: ' + String((e as Error).message).slice(0, 200));
  }
}));

/** skill overlap between a candidate and a job opening, 0–100; null when the job lists no skills */
export function skillMatch(candidateSkills: string, jobSkills: string): number | null {
  const norm = (s: string) => [...new Set(String(s ?? '').toLowerCase().split(/[,;\n/]+/).map((x) => x.trim()).filter(Boolean))];
  const need = norm(jobSkills); if (!need.length) return null;
  const have = norm(candidateSkills);
  return Math.round((need.filter((n) => have.some((h) => h === n || h.includes(n) || n.includes(h))).length / need.length) * 100);
}
recruitmentRouter.get('/recruitment/jobs/:id/candidates', h((req, res) => {
  const u = req.user;
  const j = getRec('job-openings', String(req.params.id));
  if (!visible(u, j)) notFound('Job opening not found');
  res.json(recs('candidates').filter((c) => c.data.job_id === j!.id && visible(u, c)).map((c) => ({ id: c.id, name: c.data.name, status: c.status, stage: stageOf(c.status), match: skillMatch(c.data.skills, j!.data.skills), updated_at: c.updated_at })));
}));
