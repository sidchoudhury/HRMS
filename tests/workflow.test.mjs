// Connected workflow on synthetic data: candidate → offer → employee → payroll (reject, rerun, approve) → journal → ERP posting retry
// (mock adapter) → payment recorded separately → resignation → exit clearance → access revoked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, loginNew, reviewRules } from './helpers.mjs';

test('candidate to exit, with rejection, retry and revocation', async () => {
  const srv = await startServer({ HRMS_ERP_POSTING_ADAPTER: 'mock', HRMS_MOCK_ERP_FAILURES: '1' });
  try {
    await srv.at('2025-12-10T10:00');
    const hr = await srv.login('hr'), fin = await srv.login('finance'), admin = await srv.login('admin'), mgr = await srv.login('manager');
    const branch = (await hr.get('/meta')).data.branches[0].id;

    // ── recruitment
    const job = await hr.post('/job-openings', { branch_id: branch, data: { title: 'Sales Executive', department: 'Sales', openings: 1, employment_type: 'Full-time' } });
    assert.equal(job.status, 201, JSON.stringify(job.data));
    const cand = (name) => hr.post('/candidates', { branch_id: branch, data: { name, job_id: job.data.id, email: `${name.replace(/\s/g, '').toLowerCase()}@example.test`, phone: '9876543210', expected_ctc: 30000 } });
    const a = (await cand('Asha Synthetic')).data, b = (await cand('Bala Synthetic')).data;
    const convert = (id, n) => hr.post(`/candidates/${id}/convert`, { email: `syn.hire${n}@zkcindia.example`, doj: '2025-12-15' });
    assert.equal((await convert(a.id, 1)).status, 409, 'cannot convert before hire');
    for (const [action, extra] of [['screen', {}], ['interview', { interview_date: '2025-12-11' }], ['offer', {}], ['hire', {}]]) {
      const r = await hr.post(`/candidates/${a.id}/transition`, { action, ...extra, data: extra });
      assert.equal(r.status, 200, `${action}: ${JSON.stringify(r.data)}`);
    }
    assert.equal((await hr.post(`/candidates/${b.id}/transition`, { action: 'reject', remarks: 'Not shortlisted', data: { remarks: 'Not shortlisted' } })).status, 200);
    assert.equal((await convert(b.id, 2)).status, 409, 'rejected candidate never becomes an employee');

    const before = (await hr.get('/employees')).data.length;
    const [c1, c2] = await Promise.all([convert(a.id, 1), convert(a.id, 1)]);   // double click / retry
    assert.deepEqual([c1.status, c2.status].sort(), [200, 201]);
    assert.equal(c1.data.id, c2.data.id, 'one employee for one candidate');
    assert.equal((await hr.get('/employees')).data.length, before + 1);
    const created = c1.status === 201 ? c1.data : c2.data;
    assert.equal(created.name, 'Asha Synthetic'); assert.equal(created.designation, 'Sales Executive');
    const emp = { ...created, email: 'syn.hire1@zkcindia.example' };
    const empClient = await loginNew(srv, emp);
    assert.equal((await empClient.get('/attendance/today')).status, 200, 'new employee can sign in');

    // ── payroll: rejected → reprocessed → reviewed rules → approved; payment is a separate step
    await srv.at('2026-01-05T10:00');
    let run = await fin.post('/payroll-runs', { month: '2025-12' });
    assert.equal(run.status, 201, JSON.stringify(run.data));
    assert.equal((await admin.post(`/payroll-runs/${run.data.id}/decision`, { action: 'reject' })).status, 400, 'a reason is required');
    assert.equal((await admin.post(`/payroll-runs/${run.data.id}/decision`, { action: 'reject', remarks: 'Recheck joiner days' })).status, 200);
    run = await fin.post('/payroll-runs', { month: '2025-12' });
    assert.equal(run.status, 201);
    assert.equal((await fin.get(`/payroll-runs/${run.data.id}/journal`)).status, 409, 'no journal before approval');
    await reviewRules(fin);
    assert.equal((await admin.post(`/payroll-runs/${run.data.id}/decision`, { action: 'approve', acknowledge_missing_punches: true })).status, 200);
    const reg = (await fin.get(`/payroll-runs/${run.data.id}`)).data;
    assert.ok(reg.payslips.every((p) => p.payment_status === 'unpaid'), 'approval does not record payment');
    const mine = reg.payslips.find((p) => p.employee_id === emp.id);
    assert.ok(mine, 'joiner is in December payroll');

    // ── journal balanced; ERP posting fails once, retry posts once, further retries are no-ops
    const jr = await fin.get(`/payroll-runs/${run.data.id}/journal`);
    assert.equal(jr.status, 200);
    assert.equal(jr.data.journal.total_debit, jr.data.journal.total_credit, 'balanced');
    assert.equal(jr.data.journal.lines.find((l) => l.account === 'Net salary payable').credit, reg.run.totals.net);
    assert.equal((await mgr.get(`/payroll-runs/${run.data.id}/journal`)).status, 403);
    const p1 = (await fin.post(`/payroll-runs/${run.data.id}/journal/post`)).data;
    assert.equal(p1.status, 'failed'); assert.match(p1.last_error, /unavailable/);
    const [p2, p3] = await Promise.all([fin.post(`/payroll-runs/${run.data.id}/journal/post`), fin.post(`/payroll-runs/${run.data.id}/journal/post`)]);
    assert.equal(p2.data.status, 'posted'); assert.equal(p3.data.external_ref, p2.data.external_ref);
    const p4 = (await fin.post(`/payroll-runs/${run.data.id}/journal/post`)).data;
    assert.equal(p4.external_ref, p2.data.external_ref);
    const posts = (await fin.get(`/payroll-runs/${run.data.id}/journal`)).data.postings;
    assert.equal(posts.length, 1, 'one journal for one run');
    assert.equal(posts[0].attempts, 2, 'one failed attempt + one successful post');

    // payment recorded separately, by Finance, with a reference
    const pay = await fin.post(`/payslips/${mine.id}/pay`, { payment_mode: 'NEFT', payment_ref: 'UTRSYN0001', payment_date: '2026-01-05' });
    assert.equal(pay.status, 200, JSON.stringify(pay.data));

    // ── exit: resignation → accept → clearance → complete → access revoked
    let r = await empClient.post('/resignations', { data: { reason: 'Synthetic relocation' } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const rid = r.data.id;
    assert.equal((await empClient.post(`/resignations/${rid}/transition`, { action: 'accept', last_working_day: '2026-01-31', data: { last_working_day: '2026-01-31' } })).status, 403, 'cannot accept own resignation');
    r = await hr.post(`/resignations/${rid}/transition`, { action: 'accept', last_working_day: '2026-01-31', data: { last_working_day: '2026-01-31' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await hr.post(`/resignations/${rid}/transition`, { action: 'complete', data: {} })).status, 400, 'clearance must be complete');
    for (const key of ['manager', 'it', 'admin', 'hr']) assert.equal((await hr.post(`/resignations/${rid}/clearance`, { key, done: true })).status, 200, key);
    assert.equal((await hr.post(`/resignations/${rid}/clearance`, { key: 'finance', done: true })).status, 403, 'finance line is signed by Finance');
    assert.equal((await fin.post(`/resignations/${rid}/clearance`, { key: 'finance', done: true })).status, 200);
    assert.equal((await hr.post(`/resignations/${rid}/transition`, { action: 'complete', data: {} })).status, 200);
    assert.equal((await empClient.get('/attendance/today')).status, 401, 'existing session revoked');
    await assert.rejects(srv.login(emp.email, 'Synthetic1234'), /401|403|disabled|Invalid/i, 'sign-in refused after exit');
  } finally { await srv.clean(); }
});
