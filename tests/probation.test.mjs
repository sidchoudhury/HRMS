// Provisioning & probation: six stages in order, locks, asset acknowledgement, training, attendance evaluation, feedback,
// reopen with reason, final decision rules. Synthetic employees on a throwaway server only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const RATINGS = { performance: 4, work_quality: 4, discipline: 5, attendance: 4, communication: 3, teamwork: 4 };

test('probation lifecycle: stage order, assets, training, evaluation, feedback, reopen and decision', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-10T10:00');
    let hr = await srv.login('hr'), mgr = await srv.login('manager'), admin = await srv.login('admin');
    const me = (await mgr.get('/auth/me')).data;
    const mgrEmp = (await hr.get(`/employees/${me.user?.employee_id ?? me.employee_id}`)).data;
    const emp = await makeEmployee(hr, { doj: '2025-10-01', branch_id: mgrEmp.branch_id, manager_id: mgrEmp.id });
    const P = `/probation/${emp.id}`;

    let r = await hr.get('/probation');
    assert.equal(r.status, 200);
    const row = r.data.rows.find((x) => x.employee.id === emp.id);
    assert.ok(row, 'new employee listed'); assert.equal(row.probation_status, 'on_probation');
    assert.ok(r.data.counts.pending_provisioning >= 1 && r.data.counts.active >= 1);

    let d = (await hr.get(P)).data;
    assert.deepEqual(d.stages.map((s) => s.status), ['completed', 'pending', 'locked', 'locked', 'locked', 'locked']);
    assert.equal(d.provisioning.length, 8, 'eight default provisioning items for a new joiner');
    assert.equal(d.probation_end, '2026-03-30');

    // stage 3 is locked until provisioning is completed
    r = await hr.post(`${P}/training`, { title: 'Induction' });
    assert.equal(r.status, 400); assert.match(r.data.error, /locked/);
    r = await hr.post(`${P}/stages/provisioning/complete`);
    assert.equal(r.status, 400); assert.match(r.data.error, /still pending/);

    // assets: update, add, duplicate tag refused, future issue date refused
    for (const [i, it] of d.provisioning.entries()) {
      r = await hr.put(`${P}/assets/${it.key}`, i === 3 ? { status: 'not_required' } : { status: 'issued', tag: `TAG-${i}` });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    r = await hr.post(`${P}/assets`, { label: 'Safety helmet', tag: 'tag-1', status: 'issued' });
    assert.equal(r.status, 400, 'asset tags are unique per employee');
    r = await hr.post(`${P}/assets`, { label: 'Safety helmet', tag: 'HLM-9', status: 'issued', issue_date: '2026-01-05' });
    assert.equal(r.status, 400, 'issue date cannot be in the future');
    r = await hr.post(`${P}/assets`, { label: 'Safety helmet', tag: 'HLM-9', status: 'pending' });
    assert.equal(r.status, 201);
    const helmet = r.data.provisioning.find((x) => x.label === 'Safety helmet');
    assert.equal((await hr.post(`${P}/stages/provisioning/complete`)).status, 400, 'a pending required asset blocks completion');
    assert.equal((await hr.put(`${P}/assets/${helmet.key}`, { status: 'issued' })).status, 200);

    // the employee acknowledges from their own login; HR cannot do it for them; employee cannot edit assets
    const empC = await loginNew(srv, emp);
    assert.equal((await hr.post(`/lifecycle/${emp.id}/acknowledge`, { name: emp.name, agree: true })).status, 403);
    assert.equal((await empC.put(`${P}/assets/${helmet.key}`, { status: 'pending' })).status, 403);
    assert.equal((await empC.post(`/lifecycle/${emp.id}/acknowledge`, { name: 'Someone Else', agree: true })).status, 400);
    r = await empC.post(`/lifecycle/${emp.id}/acknowledge`, { name: emp.name, agree: true });
    assert.equal(r.status, 200); assert.ok(r.data.acknowledged_at); assert.equal(r.data.ack_history.length, 1);
    r = await hr.put(`${P}/assets/${helmet.key}`, { ref: 'Size L' });
    assert.equal(r.data.acknowledged_at, null, 'a change after acknowledgement needs a fresh acknowledgement');
    assert.ok(r.data.asset_history.length >= 10);
    assert.equal((await empC.post(`/lifecycle/${emp.id}/acknowledge`, { name: emp.name, agree: true })).data.ack_history.length, 2);

    r = await hr.post(`${P}/stages/provisioning/complete`);
    assert.equal(r.status, 200); assert.equal(r.data.stages[1].status, 'completed'); assert.equal(r.data.stages[2].status, 'pending');

    // stage 3: LMS training
    const course = await hr.post('/courses', { data: { title: 'Electrical Safety Basics', category: 'Safety', mode: 'Classroom', duration_hours: 4 } });
    assert.equal(course.status, 201, JSON.stringify(course.data));
    r = await hr.post(`${P}/training`, { course_id: course.data.id });
    assert.equal(r.status, 201); const t = r.data.training.items[0];
    assert.equal(t.title, 'Electrical Safety Basics');
    assert.equal((await hr.post(`${P}/training`, { course_id: course.data.id })).status, 400, 'no duplicate assignment');
    assert.equal((await hr.post(`${P}/stages/training/complete`)).status, 400, 'open training blocks completion');
    assert.equal((await hr.put(`${P}/training/${t.key}`, { status: 'completed', assessment: 'passed' })).status, 400, 'score needed for a result');
    assert.equal((await hr.put(`${P}/training/${t.key}`, { status: 'completed', assessment: 'passed', score: 140 })).status, 400);
    assert.equal((await hr.put(`${P}/training/${t.key}`, { status: 'completed', assessment: 'passed', score: 82 })).status, 200);
    r = await hr.post(`${P}/stages/training/complete`);
    assert.equal(r.status, 200); assert.equal(r.data.stages[3].status, 'pending');

    // stage 4: attendance evaluation from Attendance & Punches
    assert.ok(r.data.attendance.live.working_days > 0);
    assert.equal((await hr.post(`${P}/stages/attendance/complete`, { remarks: '' })).status, 400);
    r = await hr.post(`${P}/stages/attendance/complete`, { remarks: 'Regular attendance during probation.' });
    assert.equal(r.status, 200); assert.ok(r.data.attendance.snapshot); assert.equal(r.data.stages[4].status, 'pending');

    // stage 5: feedback — each party gives only their own form
    assert.equal((await empC.post(`${P}/feedback`, { kind: 'hr', ratings: RATINGS, strengths: 'x', recommendation: 'confirm' })).status, 403);
    assert.equal((await empC.post(`${P}/feedback`, { kind: 'self', ratings: { ...RATINGS, teamwork: 9 } })).status, 400, 'ratings are 1–5');
    assert.equal((await empC.post(`${P}/feedback`, { kind: 'self', ratings: RATINGS, strengths: 'Quick learner' })).status, 201);
    assert.equal((await hr.post(`${P}/feedback`, { kind: 'manager', ratings: RATINGS, strengths: 'x', recommendation: 'confirm' })).status, 403, 'HR is not the reporting manager');
    assert.equal((await mgr.post(`${P}/feedback`, { kind: 'manager', ratings: RATINGS, strengths: 'Reliable', recommendation: 'maybe' })).status, 400);
    assert.equal((await mgr.post(`${P}/feedback`, { kind: 'manager', ratings: RATINGS, strengths: 'Reliable on site', recommendation: 'confirm' })).status, 201);
    assert.equal((await hr.post(`${P}/final`, { action: 'confirm' })).status, 400, 'final review is locked until feedback is complete');
    r = await hr.post(`${P}/feedback`, { kind: 'hr', ratings: RATINGS, improvements: 'Documentation', recommendation: 'confirm' });
    assert.equal(r.status, 201); assert.equal(r.data.stages[4].status, 'completed');
    // the employee sees only their own self-feedback
    d = (await empC.get(P)).data;
    assert.deepEqual(d.feedback.entries.map((f) => f.kind), ['self']); assert.equal(d.feedback.hidden, 2);

    // reopen: HR / Super Administrator only, with a reason; later stages reopen too
    assert.equal((await mgr.post(`${P}/reopen`, { stage: 'attendance', reason: 'Recheck late marks' })).status, 403);
    assert.equal((await hr.post(`${P}/reopen`, { stage: 'attendance', reason: '' })).status, 400);
    r = await hr.post(`${P}/reopen`, { stage: 'attendance', reason: 'Recheck late marks' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.stages.map((s) => s.status).slice(1), ['completed', 'completed', 'pending', 'locked', 'locked']);
    assert.equal(r.data.reopens.length, 1);
    assert.equal((await hr.post(`${P}/stages/attendance/complete`, { remarks: 'Rechecked; acceptable.' })).status, 200);
    r = await hr.post(`${P}/feedback`, { kind: 'hr', ratings: RATINGS, strengths: 'Improving', recommendation: 'confirm' });
    assert.equal(r.data.stages[4].status, 'in_progress', 'reopened feedback needs fresh manager and HR feedback');
    r = await mgr.post(`${P}/feedback`, { kind: 'manager', ratings: RATINGS, strengths: 'Good', recommendation: 'confirm' });
    assert.equal(r.data.stages[4].status, 'completed'); assert.equal(r.data.feedback.entries.length, 5, 'earlier feedback kept as history');

    // final decision: managers recommend, HR decides; onboarding must be complete
    assert.equal((await mgr.post(`${P}/final`, { action: 'confirm' })).status, 403);
    assert.equal((await empC.post(`${P}/final`, { action: 'confirm' })).status, 403);
    r = await hr.post(`${P}/final`, { action: 'confirm' });
    assert.equal(r.status, 400); assert.match(r.data.error, /onboarding/i);

    // a second employee: extension (any time) and the legacy route keep working
    const emp2 = await makeEmployee(hr, { doj: '2025-11-01', branch_id: mgrEmp.branch_id });
    assert.equal((await hr.post(`/probation/${emp2.id}/final`, { action: 'extend', extend_months: 2 })).status, 400, 'reason required');
    r = await mgr.post(`/probation/${emp2.id}/final`, { action: 'extend', extend_months: 2, remarks: 'Needs more site exposure' });
    assert.equal(r.status, 200); assert.equal(r.data.probation_end, '2026-06-30'); assert.equal(r.data.probation_status, 'extended');
    r = await hr.post(`/lifecycle/${emp2.id}/probation`, { action: 'extend', extend_to: '2026-07-15', remarks: 'Pending certification' });
    assert.equal(r.status, 200); assert.equal(r.data.extensions.length, 2);
    assert.equal((await hr.post(`/probation/${emp2.id}/final`, { action: 'not_confirm', remarks: 'Did not meet expectations' })).status, 400, 'stages first');

    // complete onboarding for the first employee directly in the database (KYC flow is covered elsewhere), then confirm
    await srv.stop();
    const db = new DatabaseSync(path.join(srv.dir, 'zkc_hrms.sqlite'));
    db.prepare("UPDATE lifecycle SET onboarding_status = 'completed' WHERE employee_id = ?").run(emp.id);
    db.close();
    await srv.restart();
    hr = await srv.login('hr'); admin = await srv.login('admin');
    assert.equal((await hr.post(`${P}/final`, { action: 'confirm', confirmation_date: '2025-09-01' })).status, 400, 'not before joining');
    r = await hr.post(`${P}/final`, { action: 'confirm', confirmation_date: '2025-12-10', remarks: 'Confirmed after review' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.probation_status, 'confirmed'); assert.equal(r.data.final.confirmation_date, '2025-12-10'); assert.equal(r.data.employee.status, 'active');
    assert.equal(r.data.progress, 100);
    assert.equal((await hr.post(`${P}/final`, { action: 'confirm' })).status, 400);
    assert.equal((await admin.post(`${P}/reopen`, { stage: 'feedback', reason: 'Late change' })).status, 403, 'closed after the decision');
    r = await hr.get('/probation');
    assert.ok(r.data.counts.confirmed >= 1);

    const log = (await admin.get('/audit-logs?q=PROBATION')).data;
    const actions = new Set((log.rows ?? log).map((a) => a.action));
    for (const a of ['PROBATION_STAGE_REOPENED', 'PROBATION_CONFIRMED', 'PROBATION_EXTENDED', 'PROBATION_FEEDBACK_SUBMITTED', 'PROBATION_TRAINING_COMPLETED']) assert.ok(actions.has(a), a);
  } finally { await srv.clean(); }
});
