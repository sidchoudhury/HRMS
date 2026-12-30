// Live GPS: consent-based tracking sessions authorised only by a real departure (gate pass "out") or a planned site visit
// while punched in, session-linked pings, measured route distance and stops, site geofence ENTER / EXIT across several
// sites, auto-stop on return, and location privacy by role. Synthetic employees and coordinates only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const hav = (a, b) => {
  const R = 6371000, r = (d) => (d * Math.PI) / 180;
  const x = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

test('GPS tracking sessions, routes, site geofences and privacy', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-10T09:00');
    const hr = await srv.login('hr'), mgr = await srv.login('manager'), fin = await srv.login('finance'), other = await srv.login('employee'), admin = await srv.login('admin');
    const me = (await mgr.get('/auth/me')).data.user;
    const branch = (await hr.get(`/employees/${me.employee_id}`)).data.branch_id;
    const meta = (await hr.get('/meta')).data;
    const otherBranch = meta.branches.find((b) => b.id !== branch).id;
    const empRec = await makeEmployee(hr, { branch_id: branch, manager_id: me.employee_id });
    const emp = await loginNew(srv, empRec);
    const farMgrRec = await makeEmployee(hr, { branch_id: otherBranch, role: 'manager' });
    const farMgr = await loginNew(srv, farMgrRec);

    // no session → no pings; no consent / no authorised movement → no session
    assert.equal((await emp.post('/gps/pings', { lat: 20.29, lng: 85.82 })).status, 409, 'pings need an active session');
    assert.equal((await emp.post('/gps/sessions', {})).status, 400, 'consent is required');
    assert.equal((await emp.post('/gps/sessions', { consent: true })).status, 409, 'off duty, no movement: nothing to track');

    // gate pass: requested and approved passes do not authorise tracking; departure does
    const gp = (await emp.post('/gate-passes', { data: { visit_type: 'Customer Visit', destination: 'Synthetic Plant', date: '2025-12-10', expected_out: '10:00', expected_return: '16:00', purpose: 'Synthetic inspection' } })).data;
    assert.ok(gp.id, JSON.stringify(gp));
    let r = await emp.post('/gps/sessions', { consent: true, source: 'gate_pass', source_id: gp.id });
    assert.equal(r.status, 409); assert.match(r.data.error, /pending/);
    assert.equal((await mgr.post(`/gate-passes/${gp.id}/transition`, { action: 'approve', data: {} })).status, 200);
    r = await emp.post('/gps/sessions', { consent: true, source: 'gate_pass', source_id: gp.id });
    assert.equal(r.status, 409, 'approved is not departed'); assert.match(r.data.error, /approved/);
    await srv.at('2025-12-10T10:00');
    assert.equal((await emp.post(`/gate-passes/${gp.id}/transition`, { action: 'depart', data: {} })).status, 200);
    r = await emp.post('/gps/sessions', { consent: true });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const sid = r.data.id;
    assert.equal(r.data.source, 'gate_pass'); assert.ok(r.data.consent_at);
    assert.equal((await emp.post('/gps/sessions', { consent: true })).status, 409, 'one active session at a time');
    assert.equal((await emp.get('/gps/sessions/current')).data.session.id, sid);

    // site geofences: HR configures; managers read; employees and finance cannot configure
    const A = { name: 'Synthetic Site A', site: 'Plant A', branch_id: branch, lat: 20.30, lng: 85.85, radius_m: 100 };
    const B = { name: 'Synthetic Site B', site: 'Plant B', branch_id: branch, lat: 20.32, lng: 85.87, radius_m: 100 };
    assert.equal((await mgr.post('/gps/geofences', A)).status, 403);
    assert.equal((await hr.post('/gps/geofences', { ...A, radius_m: 10 })).status, 400, 'radius limits');
    const ga = (await hr.post('/gps/geofences', A)).data, gb = (await hr.post('/gps/geofences', B)).data;
    assert.equal((await hr.post('/gps/geofences', A)).status, 400, 'no duplicate names');
    assert.equal((await mgr.get('/gps/geofences')).data.geofences.length, 2);
    assert.equal((await mgr.get('/gps/geofences')).data.can_manage, false);
    assert.equal((await emp.get('/gps/geofences')).status, 403);
    assert.equal((await fin.put(`/gps/geofences/${ga.id}`, { radius_m: 300 })).status, 403);

    // a route across two sites (times advance with the test clock)
    const pts = [
      { t: '10:05', lat: 20.2900, lng: 85.8300, accuracy: 12 },   // baseline, outside both
      { t: '10:15', lat: 20.3001, lng: 85.8501, accuracy: 10 },   // inside A
      { t: '10:18', lat: 20.3002, lng: 85.8502, accuracy: 9 },    // still A …
      { t: '10:24', lat: 20.3001, lng: 85.8500, accuracy: 11 },   // … six minutes: a stop
      { t: '10:30', lat: 20.3100, lng: 85.8600, accuracy: 500 },  // low accuracy, between sites
      { t: '10:40', lat: 20.3200, lng: 85.8700, accuracy: 15 },   // inside B
      { t: '10:50', lat: 20.3300, lng: 85.8800, accuracy: 14 },   // left B
    ];
    for (const p of pts) {
      await srv.at('2025-12-10T' + p.t);
      r = await emp.post('/gps/pings', p);
      assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.session_id, sid);
    }
    assert.equal((await emp.post('/gps/pings', { lat: 95, lng: 85 })).status, 400);
    assert.equal((await emp.post('/gps/pings', { lat: 20.3, lng: 85.8, accuracy: -1 })).status, 400);

    const ev = (await mgr.get('/gps/events?date=2025-12-10')).data.filter((e) => e.kind === 'site' && e.session_id === sid);
    assert.deepEqual(ev.reverse().map((e) => `${e.event} ${e.branch_name}`), ['ENTER Synthetic Site A', 'EXIT Synthetic Site A', 'ENTER Synthetic Site B', 'EXIT Synthetic Site B']);

    const sessions = (await mgr.get(`/gps/sessions?employee_id=${empRec.id}&date=2025-12-10`)).data;
    assert.equal(sessions.length, 1); assert.equal(sessions[0].points, 7);
    const route = (await mgr.get(`/gps/sessions/${sid}/route`)).data;
    const used = pts.filter((p) => p.accuracy <= 100);
    const expected = Math.round(used.slice(1).reduce((s, p, i) => s + hav(used[i], p), 0));
    assert.equal(route.stats.distance_m, expected, 'distance is measured from actual points only');
    assert.equal(route.stats.low_accuracy_points, 1);
    assert.equal(route.stats.used_points, 6);
    assert.equal(route.stats.duration_minutes, 45);
    assert.equal(route.stats.stops.length, 1); assert.ok(route.stats.stops[0].minutes >= 5);
    assert.equal(route.events.filter((e) => e.kind === 'site').length, 4);

    // live view and dashboard for the branch manager; nobody else sees the location
    const live = (await mgr.get('/gps/latest')).data;
    const row = live.find((x) => x.employee_id === empRec.id);
    assert.ok(row && row.lat === 20.33 && row.tracking === 'live');
    const dash = (await mgr.get('/gps/dashboard')).data;
    assert.ok(dash.active_tracking >= 1 && dash.total_field_employees >= 1 && dash.active_field_visits >= 1 && dash.tracking_sessions_today >= 1);
    assert.equal(dash.outside_geofence + dash.inside_geofence + dash.no_fix, dash.active_tracking);
    assert.ok(!(await fin.get('/gps/latest')).data.some((x) => x.employee_id === empRec.id), 'finance has no location access');
    assert.ok(!(await farMgr.get('/gps/latest')).data.some((x) => x.employee_id === empRec.id), 'manager of another branch');
    assert.ok(!(await other.get('/gps/latest')).data.some((x) => x.employee_id === empRec.id), 'other employees');
    for (const c of [fin, farMgr, other]) {
      assert.ok([403, 404].includes((await c.get(`/gps/sessions/${sid}/route`)).status));
      assert.ok([403, 404].includes((await c.get(`/gps/history?employee_id=${empRec.id}&date=2025-12-10`)).status));
    }
    assert.equal((await emp.get(`/gps/sessions/${sid}/route`)).status, 200, 'the employee sees their own route');

    // return from the gate pass → the session stops by itself and pings are refused
    await srv.at('2025-12-10T11:30');
    assert.equal((await emp.post(`/gate-passes/${gp.id}/transition`, { action: 'return', data: {} })).status, 200);
    const cur = (await emp.get('/gps/sessions/current')).data;
    assert.equal(cur.session, null);
    const done = (await emp.get('/gps/sessions?date=2025-12-10')).data.find((s) => s.id === sid);
    assert.equal(done.status, 'auto_stopped'); assert.equal(done.stop_reason, 'gate_pass_returned');
    assert.equal((await emp.post('/gps/pings', { lat: 20.33, lng: 85.88 })).status, 409);

    // site visit: authorised only while punched in on the visit day
    const sv = (await emp.post('/site-visits', { data: { client_name: 'Synthetic Client', visit_date: '2025-12-10', purpose: 'Synthetic meeting', lat: 20.31, lng: 85.86 } })).data;
    assert.ok(sv.id, JSON.stringify(sv));
    r = await emp.post('/gps/sessions', { consent: true, source: 'site_visit', source_id: sv.id });
    assert.equal(r.status, 409); assert.match(r.data.error, /Punch in/);
    assert.equal((await emp.post('/attendance/punch-in', { lat: 20.29, lng: 85.82 })).status, 200);
    r = await emp.post('/gps/sessions', { consent: true, source: 'site_visit', source_id: sv.id });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const s2 = r.data.id;
    assert.equal((await emp.post(`/gps/sessions/${s2}/stop`, {})).status, 200, 'owner stops');
    const s3 = (await emp.post('/gps/sessions', { consent: true, source: 'site_visit', source_id: sv.id })).data.id;
    assert.equal((await farMgr.post(`/gps/sessions/${s3}/stop`, { reason: 'x' })).status, 404, 'other branch cannot end it');
    assert.equal((await mgr.post(`/gps/sessions/${s3}/stop`, {})).status, 400, 'termination needs a reason');
    assert.equal((await mgr.post(`/gps/sessions/${s3}/stop`, { reason: 'Visit over' })).data.status, 'stopped');
    const fv = (await mgr.get('/gps/field-visits?date=2025-12-10')).data.find((v) => v.id === sv.id);
    assert.equal(fv.sessions.length, 2); assert.ok(fv.visit_start && fv.visit_end);

    // punching out ends an active site-visit session; the next day ends any session
    const s4 = (await emp.post('/gps/sessions', { consent: true, source: 'site_visit', source_id: sv.id })).data.id;
    assert.equal((await emp.post('/attendance/punch-out', { lat: 20.29, lng: 85.82 })).status, 200);
    assert.equal((await emp.get('/gps/sessions?date=2025-12-10')).data.find((s) => s.id === s4).stop_reason, 'punched_out');

    // retention: visible to all, changeable by the Super Administrator only
    assert.equal((await emp.get('/gps/settings')).data.retention_days, 90);
    assert.equal((await hr.put('/gps/settings', { retention_days: 30 })).status, 403);
    assert.equal((await admin.put('/gps/settings', { retention_days: 30 })).data.retention_days, 30);
    assert.equal((await admin.post('/gps/purge-expired', {})).status, 400, 'explicit confirmation');
    assert.equal((await admin.post('/gps/purge-expired', { confirm: 'PURGE' })).data.deleted, 0, 'recent points are kept');
    assert.equal((await hr.put(`/gps/geofences/${gb.id}`, { active: false })).data.active, 0);
  } finally {
    await srv.clean();
  }
});
