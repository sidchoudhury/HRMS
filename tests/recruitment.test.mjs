// Recruitment ATS: dashboard counts, Kanban moves with history and permissions, interviews, offers, résumé files,
// AI résumé parsing without a key, skill match and hire → one employee. Synthetic candidates only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

test('recruitment pipeline: moves, interviews, offers, résumé, skill match and hire', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-10T10:00');
    const hr = await srv.login('hr'), mgr = await srv.login('manager'), emp = await srv.login('employee'), fin = await srv.login('finance');
    const me = (await mgr.get('/auth/me')).data.user;
    const branch = (await hr.get(`/employees/${me.employee_id}`)).data.branch_id;
    const meta = (await hr.get('/meta')).data;
    const other = meta.branches.find((b) => b.id !== branch).id;

    const job = (await hr.post('/job-openings', { branch_id: branch, data: { title: 'Sales Executive', department: 'Sales', openings: 2, employment_type: 'Full-time', skills: 'Wiring, PLC, Safety, AutoCAD' } })).data;
    assert.equal(job.data.skills, 'Wiring, PLC, Safety, AutoCAD');
    const add = (name, b = branch, extra = {}) => hr.post('/candidates', { branch_id: b, data: { name, job_id: job.id, phone: '9876543210', email: `${name.split(' ')[0].toLowerCase()}@example.test`, ...extra } });
    const a = (await add('Asha Synthetic', branch, { skills: 'wiring, safety, MS Excel' })).data;
    const b = (await add('Bala Synthetic')).data;
    const far = (await add('Chitra Synthetic', other)).data;

    let s = (await hr.get('/recruitment/summary')).data;
    assert.ok(s.total >= 3 && s.new_applications >= 3);
    assert.equal(s.applications_by_job[job.id], 3);
    assert.equal((await emp.get('/recruitment/summary')).status, 403, 'employees have no recruitment access');
    assert.equal((await fin.get('/recruitment/summary')).status, 403);

    // skill match is computed from the job's skills
    const m = (await hr.get(`/recruitment/jobs/${job.id}/candidates`)).data;
    assert.equal(m.find((x) => x.id === a.id).match, 50);
    assert.equal(m.find((x) => x.id === b.id).match, 0);

    // Kanban moves: history + audit; managers move only within their branch and never offer/hire
    const move = (c, id, to, extra = {}) => c.post(`/recruitment/candidates/${id}/move`, { to, ...extra });
    let r = await move(mgr, a.id, 'screening');
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'screening');
    assert.equal(r.data.data.history.at(-1).to, 'screening');
    assert.equal((await move(mgr, far.id, 'screening')).status, 404, 'other branch is invisible to the manager');
    assert.equal((await move(emp, a.id, 'technical')).status, 403);
    assert.equal((await move(hr, a.id, 'nowhere')).status, 400);
    assert.equal((await move(mgr, a.id, 'technical')).status, 200);
    assert.equal((await move(mgr, a.id, 'offered')).status, 403, 'offers are HR only');
    assert.equal((await move(hr, a.id, 'offered')).status, 400, 'an offer must be recorded first');

    // interviews
    r = await mgr.post(`/recruitment/candidates/${a.id}/interviews`, { round: 'technical', date: '2025-12-10', time: '11:30', interviewer: 'Site Lead' });
    assert.equal(r.status, 201); const iv = r.data.data.interviews[0];
    assert.equal(r.data.data.interview_date, '2025-12-10');
    assert.equal((await mgr.post(`/recruitment/candidates/${a.id}/interviews`, { round: 'technical', date: '2025-12-10' })).status, 400, 'interviewer needed');
    s = (await hr.get('/recruitment/summary')).data;
    assert.equal(s.interviews_today, 1); assert.equal(s.today[0].name, 'Asha Synthetic');
    assert.equal((await mgr.put(`/recruitment/candidates/${a.id}/interviews/${iv.id}`, { result: 'pass' })).status, 400, 'feedback required with a result');
    assert.equal((await mgr.put(`/recruitment/candidates/${a.id}/interviews/${iv.id}`, { result: 'pass', feedback: 'Strong on wiring diagrams', next: 'HR round' })).status, 200);
    assert.equal((await move(hr, a.id, 'hr_interview')).status, 200);

    // offers
    assert.equal((await mgr.post(`/recruitment/candidates/${a.id}/offer`, { salary: 28000, joining_date: '2026-01-02' })).status, 403);
    assert.equal((await hr.post(`/recruitment/candidates/${b.id}/offer`, { salary: 28000, joining_date: '2026-01-02' })).status, 400, 'no offer straight from Applied');
    assert.equal((await hr.post(`/recruitment/candidates/${a.id}/offer`, { salary: 28000, offer_date: '2025-12-10', joining_date: '2025-12-01' })).status, 400, 'joining before offer');
    r = await hr.post(`/recruitment/candidates/${a.id}/offer`, { salary: 28000, offer_date: '2025-12-10', joining_date: '2026-01-02' });
    assert.equal(r.status, 201); assert.equal(r.data.status, 'offered'); assert.equal(r.data.data.offer.response, 'pending');
    assert.equal((await hr.get('/recruitment/summary')).data.offers_pending, 1);
    assert.equal((await move(hr, a.id, 'hired')).status, 400, 'acceptance needed before hire');
    assert.equal((await hr.post(`/recruitment/candidates/${a.id}/offer/response`, { response: 'declined' })).status, 400, 'reason for a decline');
    assert.equal((await hr.post(`/recruitment/candidates/${a.id}/offer/response`, { response: 'accepted' })).status, 200);
    assert.equal((await move(hr, a.id, 'screening')).status, 400, 'accepted offer cannot slide back');

    // résumé file: stored privately, served only through the API
    const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 synthetic résumé').toString('base64');
    assert.equal((await hr.post(`/recruitment/candidates/${a.id}/resume`, { file: 'data:image/gif;base64,R0lGOD' })).status, 400);
    r = await hr.post(`/recruitment/candidates/${a.id}/resume`, { file: pdf, name: 'asha.pdf' });
    assert.equal(r.status, 201); assert.equal(r.data.data.resume.name, 'asha.pdf');
    const res = await fetch(`${srv.base}/api/v1/recruitment/candidates/${a.id}/resume`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(res.status, 200); assert.match(await res.text(), /synthetic/);
    assert.equal((await fetch(`${srv.base}/api/v1/recruitment/candidates/${a.id}/resume`)).status, 401);

    // AI parsing: never invents; without a key it says so plainly
    r = await hr.post('/recruitment/parse-cv', { text: 'Asha Synthetic, electrician' });
    assert.equal(r.status, 503); assert.match(r.data.error, /not configured/);
    assert.equal((await emp.post('/recruitment/parse-cv', { text: 'x' })).status, 403);

    // hire → exactly one employee, with the offer's salary and joining date
    r = await move(hr, a.id, 'hired');
    assert.equal(r.status, 200); assert.equal(r.data.status, 'hired');
    assert.equal((await move(hr, a.id, 'offered')).status, 400, 'hired is final');
    const conv = await hr.post(`/candidates/${a.id}/convert`, { email: 'syn.asha@zkcindia.example' });
    assert.equal(conv.status, 201, 'convert: ' + JSON.stringify(conv.data));
    assert.equal(conv.data.monthly_gross, 28000); assert.equal(conv.data.doj, '2026-01-02');
    const again = await hr.post(`/candidates/${a.id}/convert`, { email: 'syn.asha@zkcindia.example' });
    assert.equal(again.status, 200); assert.equal(again.data.id, conv.data.id, 'no duplicate employee');
    assert.equal((await hr.get('/recruitment/summary')).data.hired_this_month, 1);

    // the generic transitions still work, including the new stages
    assert.equal((await hr.post(`/candidates/${b.id}/transition`, { action: 'screen' })).status, 200);
    assert.equal((await hr.post(`/candidates/${b.id}/transition`, { action: 'technical' })).status, 200);
    assert.equal((await hr.post(`/candidates/${b.id}/transition`, { action: 'reject', remarks: 'Not shortlisted', data: { remarks: 'Not shortlisted' } })).status, 200);
    assert.equal((await move(hr, b.id, 'screening')).status, 400, 'rejected candidates stay rejected');

    const log = (await hr.get('/audit-logs?q=CANDIDATE')).data.rows.map((x) => x.action);
    assert.ok(log.includes('CANDIDATE_STAGE_CHANGED'));
  } finally { await srv.clean(); }
});
