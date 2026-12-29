// Live GPS telemetry: consent-based tracking sessions authorised by a real field movement (a gate pass whose departure was
// marked, or a planned site visit while the employee is punched in), session-linked pings, route history with measured
// distance, branch and site geofences with ENTER / EXIT events, and site-visit linkage.
// Location is never invented: every coordinate shown comes from a ping the employee's own device sent during a session.
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { all, get, run, now, uid, tx, getSetting, setSetting } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, forbid, notFound, need, audit, ist, isDate, str, empRow, inEmpScope, empScopeSql } from './util.ts';
import type { SessionUser, Req, Handler } from './util.ts';
import { insertRecord, getRec } from './engine.ts';
import { COLLECTION_MAP } from '../shared/collections.ts';

const h = (fn: Handler) => (req: Request, res: Response) => fn(req as Req, res);
export const gpsRouter = express.Router();

/** points less accurate than this are kept and shown but left out of distance and stop calculations */
export const LOW_ACCURACY_M = 100;
const STALE_MS = 5 * 60_000;
const STOP_RADIUS_M = 50, STOP_MIN_MS = 5 * 60_000;
const IST_MS = 5.5 * 3600e3;

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, toRad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(toRad(lat2 - lat1) / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const dayStartIso = (date: string) => new Date(Date.parse(date + 'T00:00:00Z') - IST_MS).toISOString();
const dayEndIso = (date: string) => new Date(Date.parse(date + 'T00:00:00Z') + 24 * 3600e3 - IST_MS).toISOString();
const istDateOf = (iso: string) => new Date(Date.parse(iso) + IST_MS).toISOString().slice(0, 10);

// ───────── who may see whose location ─────────
/** HR and the Super Administrator see everyone in their scope, a manager sees their branch, everyone else only themselves. Finance has no location access. */
const locationRole = (u: SessionUser): 'all' | 'branch' | 'self' => (u.role === 'super_admin' || u.role === 'hr' ? 'all' : u.role === 'manager' ? 'branch' : 'self');
export function canSeeLocation(u: SessionUser, emp: Row | undefined): boolean {
  if (!emp) return false;
  if (emp.id === u.employee_id) return true;
  return locationRole(u) !== 'self' && inEmpScope(u, emp);
}
function locScopeSql(u: SessionUser, alias: string, branch?: unknown): { sql: string; params: string[] } {
  if (locationRole(u) === 'self') return { sql: `${alias}.id = ?`, params: [u.employee_id ?? '-'] };
  return empScopeSql(u, alias, branch);
}
function locEmployee(u: SessionUser, id: string): Row {
  const e = empRow(id);
  if (!e || !canSeeLocation(u, e)) {
    if (e && inEmpScope(u, e)) forbid('Location history is visible only to the employee, their branch manager, HR and the Super Administrator.');
    notFound('Employee not found');
  }
  return e!;
}
function selfEmp(u: SessionUser): Row {
  const e = empRow(u.employee_id);
  if (!e) bad('Your login is not linked to an employee record, so there is no location to share.');
  return e!;
}
const mayManageGeofences = (u: SessionUser) => u.role === 'super_admin' || u.role === 'hr';

// ───────── authorisation of a tracking session ─────────
const openPunch = (employeeId: string): Row | undefined =>
  get('SELECT id, date, punch_in FROM attendance WHERE employee_id = ? AND punch_in IS NOT NULL AND punch_out IS NULL AND punch_in >= ? ORDER BY punch_in DESC LIMIT 1',
    employeeId, new Date(Date.parse(now()) - 20 * 3600e3).toISOString());

interface Authorisation { source: 'gate_pass' | 'site_visit'; source_id: string; label: string }
function authorise(emp: Row, source?: string, sourceId?: string): Authorisation {
  const today = ist().date;
  const gatePass = (id: string): Authorisation => {
    const gp = getRec('gate-passes', id);
    if (!gp || gp.employee_id !== emp.id) notFound('Gate pass not found');
    if (gp!.status !== 'out') throw new HttpError(409, `Tracking starts only after departure is marked on the gate pass. This pass is “${gp!.status}”; a requested or approved pass does not mean you have left.`);
    return { source: 'gate_pass', source_id: gp!.id, label: `Gate pass ${gp!.data.pass_no ?? ''} · ${gp!.data.destination ?? ''}`.trim() };
  };
  const siteVisit = (id: string): Authorisation => {
    const sv = getRec('site-visits', id);
    if (!sv || sv.employee_id !== emp.id) notFound('Site visit not found');
    if (sv!.status !== 'planned') throw new HttpError(409, `This site visit is “${sv!.status}”. Only a planned visit can be tracked.`);
    if (sv!.data.visit_date !== today) throw new HttpError(409, `This site visit is scheduled for ${sv!.data.visit_date}. Tracking is allowed only on the visit day.`);
    if (!openPunch(emp.id)) throw new HttpError(409, 'Punch in for the day before tracking a site visit. Off-duty employees are never tracked.');
    return { source: 'site_visit', source_id: sv!.id, label: `Site visit · ${sv!.data.client_name ?? ''}` };
  };
  if (source === 'gate_pass') return gatePass(str(sourceId, 60));
  if (source === 'site_visit') return siteVisit(str(sourceId, 60));
  if (source) bad('Unknown tracking source.');
  // no source named: use the employee's gate pass that is currently out, else today's planned site visit
  const out = get("SELECT id FROM records WHERE collection = 'gate-passes' AND employee_id = ? AND status = 'out' ORDER BY updated_at DESC LIMIT 1", emp.id);
  if (out) return gatePass(out.id);
  const sv = get("SELECT id FROM records WHERE collection = 'site-visits' AND employee_id = ? AND status = 'planned' AND json_extract(data, '$.visit_date') = ? ORDER BY created_at LIMIT 1", emp.id, today);
  if (sv) return siteVisit(sv.id);
  throw new HttpError(409, 'Tracking needs an authorised field movement: mark departure on an approved gate pass, or punch in and have a site visit planned for today.');
}

/** why an active session is no longer authorised, with the moment it ended (null while still authorised) */
function endOf(s: Row): { reason: string; at: string } | null {
  const startDay = istDateOf(s.started_at);
  if (startDay !== ist().date) return { reason: 'day_ended', at: dayEndIso(startDay) };
  if (s.source === 'gate_pass') {
    const gp = getRec('gate-passes', s.source_id);
    if (!gp) return { reason: 'gate_pass_missing', at: now() };
    if (gp.status !== 'out') return { reason: `gate_pass_${gp.status}`, at: (gp.data.returned_at as string) || now() };
  } else if (s.source === 'site_visit') {
    const sv = getRec('site-visits', s.source_id);
    if (!sv) return { reason: 'site_visit_missing', at: now() };
    if (sv.status !== 'planned') return { reason: `site_visit_${sv.status}`, at: now() };
    if (!openPunch(s.employee_id)) return { reason: 'punched_out', at: now() };
  }
  return null;
}
/** stops every session whose authorisation has ended; runs at the start of every GPS request */
export function reconcileSessions(): number {
  let n = 0;
  for (const s of all("SELECT * FROM gps_sessions WHERE status = 'active'")) {
    const end = endOf(s);
    if (!end) continue;
    const at = end.at < s.started_at ? s.started_at : end.at > now() ? now() : end.at;
    run("UPDATE gps_sessions SET status = 'auto_stopped', stopped_at = ?, stop_reason = ?, stopped_by = 'system' WHERE id = ? AND status = 'active'", at, end.reason, s.id);
    audit(null, 'GPS_SESSION_AUTO_STOPPED', 'gps_session', s.id, { employee_id: s.employee_id, reason: end.reason });
    n++;
  }
  return n;
}
gpsRouter.use('/gps', (_req: Request, _res: Response, next: NextFunction) => { reconcileSessions(); next(); });

const activeSession = (employeeId: string) => get("SELECT * FROM gps_sessions WHERE employee_id = ? AND status = 'active'", employeeId);
function sessionView(s: Row): Row {
  const src = s.source === 'gate_pass' ? getRec('gate-passes', s.source_id) : s.source === 'site_visit' ? getRec('site-visits', s.source_id) : undefined;
  const st = get('SELECT COUNT(*) n, MIN(at) first_at, MAX(at) last_at FROM gps_pings WHERE session_id = ?', s.id)!;
  return { ...s, points: st.n, first_ping_at: st.first_at, last_ping_at: st.last_at,
    source_label: src ? (s.source === 'gate_pass' ? `Gate pass ${src.data.pass_no ?? ''} · ${src.data.destination ?? ''}` : `Site visit · ${src.data.client_name ?? ''}`) : s.source,
    source_status: src?.status ?? null };
}

// ───────── employee: own tracking status and sessions ─────────
gpsRouter.get('/gps/sessions/current', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const e = empRow(u.employee_id);
  if (!e) return void res.json({ linked: false, session: null, options: [], on_duty: false, retention_days: retentionDays() });
  const s = activeSession(e.id);
  const today = ist().date;
  const options = [
    ...all("SELECT id, status, data FROM records WHERE collection = 'gate-passes' AND employee_id = ? AND status IN ('approved','out') AND json_extract(data, '$.date') = ?", e.id, today)
      .map((r) => { const d = JSON.parse(r.data); return { source: 'gate_pass', source_id: r.id, label: `Gate pass ${d.pass_no ?? ''} · ${d.destination ?? ''}`, status: r.status, ready: r.status === 'out',
        hint: r.status === 'out' ? 'Departure marked' : 'Mark departure on the gate pass first' }; }),
    ...all("SELECT id, status, data FROM records WHERE collection = 'site-visits' AND employee_id = ? AND status = 'planned' AND json_extract(data, '$.visit_date') = ?", e.id, today)
      .map((r) => { const d = JSON.parse(r.data); const duty = !!openPunch(e.id); return { source: 'site_visit', source_id: r.id, label: `Site visit · ${d.client_name ?? ''}`, status: r.status, ready: duty,
        hint: duty ? 'Punched in — ready' : 'Punch in first' }; }),
  ];
  res.json({ linked: true, session: s ? sessionView(s) : null, options, on_duty: !!openPunch(e.id), retention_days: retentionDays(), low_accuracy_m: LOW_ACCURACY_M });
}));

gpsRouter.post('/gps/sessions', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'create');
  const e = selfEmp(u);
  if (req.body?.consent !== true) bad('Location tracking needs your explicit consent for this field movement.');
  const result = tx(() => {
    const existing = activeSession(e.id);
    if (existing) throw new HttpError(409, 'A tracking session is already active. Stop it before starting another.');
    const a = authorise(e, req.body?.source ? str(req.body.source, 20) : undefined, req.body?.source_id);
    const id = uid('gps'), t = now();
    run("INSERT INTO gps_sessions (id, employee_id, source, source_id, status, consent_at, device, started_at, created_by) VALUES (?,?,?,?,'active',?,?,?,?)",
      id, e.id, a.source, a.source_id, t, str(req.body?.device, 80) || 'browser', t, u.id);
    audit(u, 'GPS_SESSION_STARTED', 'gps_session', id, { source: a.source, source_id: a.source_id, consent_at: t }, { branch: e.branch_id, ip: req.ip });
    return get('SELECT * FROM gps_sessions WHERE id = ?', id)!;
  });
  res.status(201).json(sessionView(result));
}));

gpsRouter.post('/gps/sessions/:id/stop', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const s = get('SELECT * FROM gps_sessions WHERE id = ?', String(req.params.id));
  if (!s) notFound('Tracking session not found');
  const emp = empRow(s!.employee_id);
  const own = s!.employee_id === u.employee_id;
  if (!own && !(locationRole(u) !== 'self' && inEmpScope(u, emp))) {
    if (!canSeeLocation(u, emp)) notFound('Tracking session not found');
    forbid('Only the employee, their branch manager, HR or the Super Administrator can stop this session.');
  }
  if (s!.status !== 'active') bad(`This session is already ${s!.status.replace('_', ' ')}.`);
  const reason = str(req.body?.reason, 300);
  if (!own && !reason) bad('Give a reason for ending another employee’s tracking session.');
  run("UPDATE gps_sessions SET status = 'stopped', stopped_at = ?, stop_reason = ?, stopped_by = ? WHERE id = ? AND status = 'active'", now(), reason || (own ? 'stopped_by_employee' : null), u.name, s!.id);
  audit(u, own ? 'GPS_SESSION_STOPPED' : 'GPS_SESSION_TERMINATED', 'gps_session', s!.id, { employee_id: s!.employee_id, reason }, { branch: emp?.branch_id, ip: req.ip });
  res.json(sessionView(get('SELECT * FROM gps_sessions WHERE id = ?', s!.id)!));
}));

// ───────── pings ─────────
function geofenceEvent(u: SessionUser, e: Row, data: Row) {
  insertRecord(COLLECTION_MAP['geofence-events'], { branch_id: e.branch_id, employee_id: e.id, created_by: u.id, data });
}
gpsRouter.post('/gps/pings', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'create');
  const e = selfEmp(u);
  const s = activeSession(e.id);
  if (!s) throw new HttpError(409, 'No active tracking session. Start tracking from Live GPS after your departure is marked on the gate pass (or while punched in for a planned site visit); your consent is asked first.');
  const lat = Number(req.body?.lat), lng = Number(req.body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) bad('Invalid coordinates.');
  let accuracy: number | null = null;
  if (req.body?.accuracy != null && req.body.accuracy !== '') {
    accuracy = Number(req.body.accuracy);
    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100000) bad('Invalid location accuracy.');
    accuracy = Math.round(accuracy * 10) / 10;
  }
  const out = tx(() => {
    const t = now();
    const b = get('SELECT * FROM branches WHERE id = ?', e.branch_id)!;
    const dist = Math.round(distanceM(lat, lng, b.lat, b.lng));
    const inside = dist <= b.geofence_m ? 1 : 0;
    const last = get('SELECT inside FROM gps_pings WHERE session_id = ? ORDER BY id DESC LIMIT 1', s.id);
    run('INSERT INTO gps_pings (employee_id, lat, lng, accuracy, at, inside, session_id) VALUES (?,?,?,?,?,?,?)', e.id, lat, lng, accuracy, t, inside, s.id);
    const events: Row[] = [];
    if (last && last.inside !== inside) {
      const ev = { event: inside ? 'ENTER' : 'EXIT', kind: 'branch', branch_name: b.name, geofence_id: null, session_id: s.id, at: t, distance_m: dist, lat, lng };
      geofenceEvent(u, e, ev); events.push(ev);
    }
    // site geofences: the first fix of a session sets the baseline; entry / exit is recorded on each change after that
    for (const g of all('SELECT * FROM geofences WHERE active = 1')) {
      const d = Math.round(distanceM(lat, lng, g.lat, g.lng));
      const ins = d <= g.radius_m ? 1 : 0;
      const prev = get('SELECT inside FROM geofence_state WHERE session_id = ? AND geofence_id = ?', s.id, g.id);
      run('INSERT INTO geofence_state (session_id, geofence_id, inside, at) VALUES (?,?,?,?) ON CONFLICT(session_id, geofence_id) DO UPDATE SET inside = excluded.inside, at = excluded.at', s.id, g.id, ins, t);
      if (prev && prev.inside !== ins) {
        const ev = { event: ins ? 'ENTER' : 'EXIT', kind: 'site', branch_name: g.name, geofence_id: g.id, site: g.site, session_id: s.id, at: t, distance_m: d, lat, lng };
        geofenceEvent(u, e, ev); events.push(ev);
      }
    }
    return { inside: !!inside, distance_m: dist, branch: b.name, event: events.find((x) => x.kind === 'branch')?.event ?? null, events, session_id: s.id,
      low_accuracy: accuracy != null && accuracy > LOW_ACCURACY_M };
  });
  res.status(201).json(out);
}));

// ───────── live map / dashboard ─────────
const liveViewLog = new Map<string, number>();
function logLiveView(u: SessionUser, ip?: string) {
  const last = liveViewLog.get(u.id) ?? 0;
  if (Date.now() - last < 10 * 60_000) return;
  liveViewLog.set(u.id, Date.now());
  audit(u, 'GPS_LIVE_MAP_VIEWED', 'gps', null, { scope: locationRole(u) }, { ip });
}
/** employees with an active session in scope, with their latest real ping (or none yet) */
function liveRows(u: SessionUser, branch?: unknown): Row[] {
  const sc = locScopeSql(u, 'e', branch);
  return all(`SELECT s.id AS session_id, s.source, s.source_id, s.started_at, e.id AS employee_id, e.name, e.code, e.designation, e.branch_id, b.name AS branch_name,
      p.lat, p.lng, p.accuracy, p.at, p.inside
    FROM gps_sessions s JOIN employees e ON e.id = s.employee_id JOIN branches b ON b.id = e.branch_id
    LEFT JOIN gps_pings p ON p.id = (SELECT max(id) FROM gps_pings WHERE session_id = s.id)
    WHERE s.status = 'active' AND ${sc.sql} ORDER BY e.name`, ...sc.params).map((r) => {
    const sites = all('SELECT g.name FROM geofence_state gs JOIN geofences g ON g.id = gs.geofence_id WHERE gs.session_id = ? AND gs.inside = 1 AND g.active = 1', r.session_id).map((x) => x.name);
    const v = sessionView({ id: r.session_id, source: r.source, source_id: r.source_id });
    const tracking = r.at == null ? 'no_fix' : Date.parse(now()) - Date.parse(r.at) > STALE_MS ? 'stale' : 'live';
    return { ...r, inside: r.at == null ? null : !!r.inside, inside_sites: sites, inside_any: r.at == null ? null : !!r.inside || sites.length > 0, tracking, source_label: v.source_label };
  });
}
gpsRouter.get('/gps/latest', h((req, res) => {
  need(req.user, 'gps', 'view');
  logLiveView(req.user, req.ip);
  res.json(liveRows(req.user, req.query.branch));
}));
gpsRouter.get('/gps/dashboard', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const today = ist().date;
  const sc = locScopeSql(u, 'e', req.query.branch);
  const live = liveRows(u, req.query.branch);
  const field = all(`SELECT DISTINCT r.employee_id FROM records r JOIN employees e ON e.id = r.employee_id WHERE ${sc.sql} AND (
      (r.collection = 'gate-passes' AND (r.status = 'out' OR (json_extract(r.data, '$.date') = ? AND r.status IN ('out','returned','verified'))))
      OR (r.collection = 'site-visits' AND json_extract(r.data, '$.visit_date') = ? AND r.status != 'cancelled'))`, ...sc.params, today, today);
  const outPasses = get(`SELECT COUNT(*) n FROM records r JOIN employees e ON e.id = r.employee_id WHERE ${sc.sql} AND r.collection = 'gate-passes' AND r.status = 'out'`, ...sc.params)!.n;
  const sessionsToday = get(`SELECT COUNT(*) n FROM gps_sessions s JOIN employees e ON e.id = s.employee_id WHERE ${sc.sql} AND s.started_at >= ? AND s.started_at < ?`, ...sc.params, dayStartIso(today), dayEndIso(today))!.n;
  res.json({
    date: today, scope: locationRole(u),
    active_tracking: live.length,
    total_field_employees: field.length,
    inside_geofence: live.filter((r) => r.inside_any === true).length,
    outside_geofence: live.filter((r) => r.inside_any === false).length,
    no_fix: live.filter((r) => r.tracking === 'no_fix').length,
    stale: live.filter((r) => r.tracking === 'stale').length,
    active_field_visits: outPasses + live.filter((r) => r.source === 'site_visit').length,
    tracking_sessions_today: sessionsToday,
    retention_days: retentionDays(),
    definitions: {
      total_field_employees: 'Employees in your scope with a gate pass out now or used today, or a site visit scheduled today (not cancelled).',
      inside_geofence: 'Active sessions whose latest ping is inside their branch geofence or any active site geofence.',
      active_field_visits: 'Gate passes currently out plus active site-visit tracking sessions.',
    },
  });
}));

// ───────── sessions and route history ─────────
gpsRouter.get('/gps/sessions', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const e = locEmployee(u, String(req.query.employee_id || u.employee_id || ''));
  const date = isDate(req.query.date) ? (req.query.date as string) : ist().date;
  res.json(all('SELECT * FROM gps_sessions WHERE employee_id = ? AND started_at < ? AND (stopped_at IS NULL OR stopped_at >= ?) ORDER BY started_at', e.id, dayEndIso(date), dayStartIso(date)).map(sessionView));
}));

export function routeStats(points: Row[]): Row {
  const used = points.filter((p) => p.accuracy == null || p.accuracy <= LOW_ACCURACY_M);
  let distance = 0;
  for (let i = 1; i < used.length; i++) distance += distanceM(used[i - 1].lat, used[i - 1].lng, used[i].lat, used[i].lng);
  const stops: Row[] = [];
  for (let i = 0; i < used.length;) {
    let j = i;
    while (j + 1 < used.length && distanceM(used[i].lat, used[i].lng, used[j + 1].lat, used[j + 1].lng) <= STOP_RADIUS_M) j++;
    const ms = Date.parse(used[j].at) - Date.parse(used[i].at);
    if (j > i && ms >= STOP_MIN_MS) {
      const grp = used.slice(i, j + 1);
      stops.push({ lat: grp.reduce((s, p) => s + p.lat, 0) / grp.length, lng: grp.reduce((s, p) => s + p.lng, 0) / grp.length, from: used[i].at, to: used[j].at, minutes: Math.round(ms / 60000), points: grp.length });
      i = j + 1;
    } else i++;
  }
  return {
    total_points: points.length, used_points: used.length, low_accuracy_points: points.length - used.length, low_accuracy_threshold_m: LOW_ACCURACY_M,
    distance_m: Math.round(distance), start: used[0] ?? null, end: used.at(-1) ?? null,
    duration_minutes: points.length > 1 ? Math.round((Date.parse(points.at(-1)!.at) - Date.parse(points[0].at)) / 60000) : 0, stops,
  };
}
gpsRouter.get('/gps/sessions/:id/route', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const s = get('SELECT * FROM gps_sessions WHERE id = ?', String(req.params.id));
  if (!s) notFound('Tracking session not found');
  const e = locEmployee(u, s!.employee_id);
  const points = all('SELECT lat, lng, accuracy, at, inside FROM gps_pings WHERE session_id = ? ORDER BY id', s!.id);
  const events = all("SELECT data FROM records WHERE collection = 'geofence-events' AND employee_id = ? AND json_extract(data, '$.session_id') = ? ORDER BY created_at", e.id, s!.id).map((r) => JSON.parse(r.data));
  if (e.id !== u.employee_id) audit(u, 'GPS_ROUTE_VIEWED', 'gps_session', s!.id, { employee: e.code }, { branch: e.branch_id, ip: req.ip });
  res.json({ session: sessionView(s!), employee: { id: e.id, name: e.name, code: e.code, designation: e.designation }, points, events, stats: routeStats(points),
    note: points.length === 0 ? 'No location points were received during this session.' : null });
}));
/** all points for an employee on a date (kept for the gate-pass route map) */
gpsRouter.get('/gps/history', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const e = locEmployee(u, String(req.query.employee_id || u.employee_id || ''));
  const date = isDate(req.query.date) ? (req.query.date as string) : ist().date;
  if (e.id !== u.employee_id) audit(u, 'GPS_ROUTE_VIEWED', 'employee', e.id, { employee: e.code, date }, { branch: e.branch_id, ip: req.ip });
  res.json(all('SELECT lat, lng, accuracy, at, inside, session_id FROM gps_pings WHERE employee_id = ? AND at >= ? AND at < ? ORDER BY id', e.id, dayStartIso(date), dayEndIso(date)));
}));

// ───────── geofence events (real ENTER / EXIT only) ─────────
gpsRouter.get('/gps/events', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const date = isDate(req.query.date) ? (req.query.date as string) : ist().date;
  const sc = locScopeSql(u, 'e', req.query.branch);
  const extra = req.query.employee_id ? ' AND e.id = ?' : '';
  const params = req.query.employee_id ? [String(req.query.employee_id)] : [];
  res.json(all(`SELECT r.id, r.employee_id, r.data, e.name, e.code FROM records r JOIN employees e ON e.id = r.employee_id
    WHERE r.collection = 'geofence-events' AND ${sc.sql}${extra} AND r.created_at >= ? AND r.created_at < ? ORDER BY r.created_at DESC LIMIT 500`,
  ...sc.params, ...params, dayStartIso(date), dayEndIso(date)).map((r) => ({ id: r.id, employee_id: r.employee_id, name: r.name, code: r.code, ...JSON.parse(r.data), kind: JSON.parse(r.data).kind ?? 'branch' })));
}));

// ───────── site visits linked to GPS sessions ─────────
gpsRouter.get('/gps/field-visits', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  const date = isDate(req.query.date) ? (req.query.date as string) : ist().date;
  const sc = locScopeSql(u, 'e', req.query.branch);
  res.json(all(`SELECT r.id, r.status, r.data, r.employee_id, e.name, e.code FROM records r JOIN employees e ON e.id = r.employee_id
    WHERE r.collection = 'site-visits' AND ${sc.sql} AND json_extract(r.data, '$.visit_date') = ? ORDER BY e.name`, ...sc.params, date).map((r) => {
    const d = JSON.parse(r.data);
    const sessions = all("SELECT * FROM gps_sessions WHERE source = 'site_visit' AND source_id = ? ORDER BY started_at", r.id).map(sessionView);
    const active = sessions.some((s) => s.status === 'active');
    return { id: r.id, employee_id: r.employee_id, name: r.name, code: r.code, site: d.client_name, address: d.address ?? null, status: r.status, visit_date: d.visit_date,
      lat: d.lat ?? null, lng: d.lng ?? null, visit_start: sessions[0]?.started_at ?? null, visit_end: active ? null : sessions.at(-1)?.stopped_at ?? null,
      sessions: sessions.map((s) => ({ id: s.id, status: s.status, started_at: s.started_at, stopped_at: s.stopped_at, points: s.points })) };
  }));
}));

// ───────── site geofences ─────────
function cleanGeofence(b: Row, existing?: Row): Row {
  const v = (k: string) => (k in b ? b[k] : existing?.[k]);
  const g = { name: str(v('name'), 120), branch_id: str(v('branch_id'), 60) || null, site: str(v('site'), 160) || null, lat: Number(v('lat')), lng: Number(v('lng')),
    radius_m: Math.round(Number(v('radius_m'))), active: v('active') === undefined ? 1 : v('active') === false || v('active') === 0 ? 0 : 1 };
  if (g.name.length < 2) bad('Geofence name is required.');
  if (!Number.isFinite(g.lat) || Math.abs(g.lat) > 90 || !Number.isFinite(g.lng) || Math.abs(g.lng) > 180 || (g.lat === 0 && g.lng === 0)) bad('Enter a valid latitude and longitude, or pick the point on the map.');
  if (!Number.isInteger(g.radius_m) || g.radius_m < 25 || g.radius_m > 5000) bad('Radius must be between 25 and 5,000 metres.');
  if (g.branch_id && !get('SELECT id FROM branches WHERE id = ?', g.branch_id)) bad('Branch not found.');
  const dup = get('SELECT id FROM geofences WHERE lower(name) = lower(?) AND id != ?', g.name, existing?.id ?? '-');
  if (dup) bad('A geofence with this name already exists.');
  return g;
}
gpsRouter.get('/gps/geofences', h((req, res) => {
  const u = req.user;
  need(u, 'gps', 'view');
  if (locationRole(u) === 'self') forbid('Geofence configuration is available to HR, branch managers and the Super Administrator.');
  const rows = all('SELECT g.*, b.name AS branch_name FROM geofences g LEFT JOIN branches b ON b.id = g.branch_id ORDER BY g.active DESC, g.name');
  res.json({ can_manage: mayManageGeofences(u), geofences: locationRole(u) === 'branch' ? rows.filter((g) => !g.branch_id || g.branch_id === u.branch_id) : rows });
}));
gpsRouter.post('/gps/geofences', h((req, res) => {
  const u = req.user;
  if (!mayManageGeofences(u)) forbid('Only HR or the Super Administrator can configure geofences.');
  const g = cleanGeofence(req.body ?? {});
  const id = uid('geo'), t = now();
  run('INSERT INTO geofences (id, name, branch_id, site, lat, lng, radius_m, active, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, g.name, g.branch_id, g.site, g.lat, g.lng, g.radius_m, g.active, u.id, t, t);
  audit(u, 'GEOFENCE_CREATED', 'geofence', id, g, { branch: g.branch_id, ip: req.ip });
  res.status(201).json(get('SELECT * FROM geofences WHERE id = ?', id));
}));
gpsRouter.put('/gps/geofences/:id', h((req, res) => {
  const u = req.user;
  if (!mayManageGeofences(u)) forbid('Only HR or the Super Administrator can configure geofences.');
  const before = get('SELECT * FROM geofences WHERE id = ?', String(req.params.id));
  if (!before) notFound('Geofence not found');
  const g = cleanGeofence(req.body ?? {}, before);
  run('UPDATE geofences SET name = ?, branch_id = ?, site = ?, lat = ?, lng = ?, radius_m = ?, active = ?, updated_at = ? WHERE id = ?', g.name, g.branch_id, g.site, g.lat, g.lng, g.radius_m, g.active, now(), before!.id);
  // a moved or deactivated fence starts a new baseline, so no false ENTER / EXIT is recorded from stale state
  if (before!.lat !== g.lat || before!.lng !== g.lng || before!.radius_m !== g.radius_m || before!.active !== g.active) run('DELETE FROM geofence_state WHERE geofence_id = ?', before!.id);
  const { created_by: _c, created_at: _a, updated_at: _u, ...prev } = before!;
  audit(u, 'GEOFENCE_UPDATED', 'geofence', before!.id, { previous: prev, next: g }, { branch: g.branch_id, ip: req.ip });
  res.json(get('SELECT * FROM geofences WHERE id = ?', before!.id));
}));

// ───────── retention ─────────
const retentionDays = (): number => getSetting<number>('gps_retention_days', 90);
gpsRouter.get('/gps/settings', h((req, res) => {
  need(req.user, 'gps', 'view');
  const days = retentionDays();
  const cutoff = new Date(Date.parse(now()) - days * 864e5).toISOString();
  res.json({ retention_days: days, low_accuracy_m: LOW_ACCURACY_M, can_manage: req.user.role === 'super_admin',
    points_past_retention: req.user.role === 'super_admin' ? get('SELECT COUNT(*) n FROM gps_pings WHERE at < ?', cutoff)!.n : undefined });
}));
gpsRouter.put('/gps/settings', h((req, res) => {
  const u = req.user;
  if (u.role !== 'super_admin') forbid('Only the Super Administrator can change the location retention period.');
  const days = Math.round(Number(req.body?.retention_days));
  if (!Number.isInteger(days) || days < 7 || days > 1095) bad('Retention must be between 7 and 1,095 days.');
  const prev = retentionDays();
  setSetting('gps_retention_days', days);
  audit(u, 'GPS_RETENTION_CHANGED', 'settings', 'gps_retention_days', { previous: prev, next: days }, { ip: req.ip });
  res.json({ retention_days: days });
}));
/** explicit, audited deletion of location points older than the retention period (location points only; nothing else is touched) */
gpsRouter.post('/gps/purge-expired', h((req, res) => {
  const u = req.user;
  if (u.role !== 'super_admin') forbid('Only the Super Administrator can purge expired location data.');
  if (req.body?.confirm !== 'PURGE') bad('Type PURGE to confirm deletion of location points older than the retention period.');
  const days = retentionDays();
  const cutoff = new Date(Date.parse(now()) - days * 864e5).toISOString();
  const r = run('DELETE FROM gps_pings WHERE at < ?', cutoff);
  audit(u, 'GPS_POINTS_PURGED', 'gps', null, { retention_days: days, cutoff, deleted: Number(r.changes) }, { ip: req.ip });
  res.json({ deleted: Number(r.changes), cutoff });
}));
