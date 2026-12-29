// 360° Dossier additions: attendance calendar (statuses, navigation, summaries) and the work, performance, training and
// probation sections, with access rules. Synthetic employees only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

test('dossier: attendance calendar and extra sections respect access', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-03T09:40');
    const hr = await srv.login('hr'), admin = await srv.login('admin'), mgr = await srv.login('manager'), fin = await srv.login('finance');
    const mgrEmp = (await mgr.get('/auth/me')).data.user.employee_id;
    const branch = (await hr.get(`/employees/${mgrEmp}`)).data.branch_id;
    const e = await makeEmployee(hr, { doj: '2025-11-01', branch_id: branch, manager_id: mgrEmp });
    const ec = await loginNew(srv, e);
    // one punched day
    assert.equal((await ec.post('/attendance/punch-in', { lat: 20.29, lng: 85.82 })).status, 200);
    await srv.at('2025-12-03T18:45');
    assert.equal((await ec.post('/attendance/punch-out', { lat: 20.29, lng: 85.82 })).status, 200);
    await srv.at('2025-12-04T11:00');
    // a task and a goal
    assert.equal((await mgr.post('/tasks', { employee_id: e.id, data: { title: 'Site survey', priority: 'High', due_date: '2025-12-01' } })).status, 201);
    assert.equal((await hr.post('/goals', { employee_id: e.id, data: { title: 'Close 10 leads', progress: 40, due_date: '2026-03-31' } })).status, 201);

    const hol = await hr.post('/holidays', { data: { name: 'Synthetic Holiday', date: '2025-12-24', type: 'National' } });
    assert.equal(hol.status, 201, JSON.stringify(hol.data));
    let r = await hr.get(`/dossier/${e.id}/calendar?month=2025-12`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const day = (d) => r.data.days.find((x) => x.date === d);
    assert.equal(r.data.days.length, 31); assert.equal(r.data.prev, '2025-11'); assert.equal(r.data.next, '2026-01');
    assert.equal(day('2025-12-03').status, 'present'); assert.ok(day('2025-12-03').work_minutes > 500);
    assert.equal(day('2025-12-02').status, 'absent');
    assert.equal(day('2025-12-07').status, 'weekly_off', 'Sunday is the default weekly off');
    assert.equal(day('2025-12-24').status, 'holiday'); assert.equal(day('2025-12-24').holiday, 'Synthetic Holiday');
    assert.equal(day('2025-12-04').status, 'today'); assert.equal(day('2025-12-10').status, 'none', 'future days are blank');
    assert.equal(r.data.summary.present, 1); assert.ok(r.data.summary.absent >= 2);
    assert.ok(r.data.leave_balances.length > 0); assert.ok(r.data.shift.name);
    r = await hr.get(`/dossier/${e.id}/calendar?month=2025-10`);
    assert.ok(r.data.days.every((x) => ['none', 'weekly_off', 'holiday'].includes(x.status)), 'before joining nothing is marked absent');
    assert.equal((await hr.get(`/dossier/${e.id}/calendar?month=2025-13`)).data.month, '2025-12', 'invalid month falls back to the current month');

    // the employee sees their own calendar; another employee does not
    assert.equal((await ec.get(`/dossier/${e.id}/calendar`)).status, 200);
    const stranger = await srv.login('employee');
    assert.equal((await stranger.get(`/dossier/${e.id}/calendar`)).status, 403);
    assert.equal((await stranger.get(`/dossier/${e.id}/extra`)).status, 403);

    r = await hr.get(`/dossier/${e.id}/extra`);
    assert.equal(r.status, 200);
    assert.equal(r.data.tasks.summary.total, 1); assert.equal(r.data.tasks.summary.overdue, 1);
    assert.equal(r.data.performance.goals[0].data.title, 'Close 10 leads');
    assert.ok(r.data.probation.stages.length === 6);
    assert.equal(r.data.can_change_role, false, 'only the Super Administrator gets Change Role');
    assert.equal((await admin.get(`/dossier/${e.id}/extra`)).data.can_change_role, true);
    assert.equal(r.data.letters, null, 'HR sees letters in the main dossier, not here');
    // finance can open the dossier but has no tasks or performance module view? (permissions decide)
    r = await fin.get(`/dossier/${e.id}/extra`);
    assert.equal(r.status, 200);
    assert.ok(r.data.tasks !== undefined && r.data.performance !== undefined);

    // the main dossier still answers with every earlier section
    r = await hr.get(`/employees/${e.id}/dossier`);
    for (const k of ['profile', 'lifecycle', 'attendance', 'leave_balances', 'leaves', 'payslips', 'assets', 'tools', 'gate_passes', 'letters', 'audit']) assert.ok(k in r.data, k);
    assert.ok((await admin.get('/audit-logs?q=DOSSIER_CALENDAR')).data.rows.length >= 1);
  } finally { await srv.clean(); }
});
