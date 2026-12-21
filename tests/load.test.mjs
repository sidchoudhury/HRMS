// Concurrency, failed ERP sync and synthetic-volume performance. Timings are local-machine figures, not production capacity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, makeEmployee, loginNew, reviewRules } from './helpers.mjs';

test('concurrent approvals settle exactly once', async () => {
  const srv = await startServer();
  try {
    await srv.at('2026-02-10T10:00');
    const hr = await srv.login('hr'), mgr = await srv.login('manager'), fin = await srv.login('finance'), admin = await srv.login('admin');
    const e = await makeEmployee(hr, { branch_id: 'br_bbsr01' });
    const ec = await loginNew(srv, e);
    const lv = await ec.post('/leave-requests', { data: { leave_type: 'CL', from_date: '2026-02-16', to_date: '2026-02-16', reason: 'Synthetic' } });
    assert.equal(lv.status, 201, JSON.stringify(lv.data));
    const res = await Promise.all([mgr, hr, admin].map((c) => c.post(`/leave-requests/${lv.data.id}/transition`, { action: 'approve', data: {} })));
    assert.equal(res.filter((r) => r.status === 200).length, 1, JSON.stringify(res.map((r) => [r.status, r.data.error])));
    const bal = (await ec.get('/leave-balances')).data;
    assert.equal(JSON.stringify(bal).includes('"used":1') || JSON.stringify(bal).includes('"used":1.0'), true, 'balance deducted once: ' + JSON.stringify(bal));

    const run = await fin.post('/payroll-runs', { month: '2026-01' });
    await reviewRules(fin);
    const ap = await Promise.all([1, 2, 3].map(() => admin.post(`/payroll-runs/${run.data.id}/decision`, { action: 'approve', acknowledge_missing_punches: true })));
    assert.deepEqual(ap.map((r) => r.status).sort(), [200, 409, 409]);
    const audits = (await admin.get('/audit-logs?action=PAYROLL_APPROVED')).data;
    assert.equal(JSON.stringify(audits).split('PAYROLL_APPROVED').length - 1, 1, 'one approval in the audit trail');
  } finally { await srv.clean(); }
});

test('failed ERP sync leaves masters unchanged and is reported', async () => {
  const srv = await startServer({ ERP_SYNC_URL: 'http://127.0.0.1:9/erp/masters', ERP_API_KEY: 'fake-test-key' });
  try {
    const admin = await srv.login('admin');
    const before = JSON.stringify((await admin.get('/branches')).data);
    const r = await admin.post('/erp/sync-now');
    assert.ok(r.status >= 500, JSON.stringify(r.data));
    assert.equal(JSON.stringify((await admin.get('/branches')).data), before);
    assert.match(JSON.stringify((await admin.get('/erp/status')).data), /failed/);
  } finally { await srv.clean(); }
});

test('synthetic volume: 1,500 employees × 31 days attendance', async () => {
  const srv = await startServer();
  try {
    await srv.login('admin');                      // first start creates the schema and masters
    await srv.stop();
    const db = new DatabaseSync(path.join(srv.dir, 'zkc_hrms.sqlite'));
    const N = 1500, t = new Date().toISOString(), branches = ['br_bbsr01', 'br_lcjdv01', 'br_zhbn01'];
    db.exec('BEGIN');
    const ins = db.prepare('INSERT INTO employees (id, code, name, email, doj, branch_id, monthly_gross, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
    const att = db.prepare("INSERT INTO attendance (id, employee_id, date, status, work_minutes) VALUES (?,?,?, 'present', 540)");
    for (let i = 0; i < N; i++) {
      const id = `emp_vol${i}`;
      ins.run(id, `VOL${String(i).padStart(5, '0')}`, `Volume ${i}`, `vol${i}@example.test`, '2024-01-01', branches[i % 3], 15000 + (i % 40) * 2500, 'active', t, t);
      for (let d = 1; d <= 31; d++) att.run(`att_vol${i}_${d}`, id, `2026-01-${String(d).padStart(2, '0')}`);
    }
    db.exec('COMMIT'); db.close();
    await srv.restart();
    await srv.at('2026-02-10T10:00');
    const fin = await srv.login('finance'), hr = await srv.login('hr');
    let t0 = performance.now();
    const run = await fin.post('/payroll-runs', { month: '2026-01' });
    const payrollMs = performance.now() - t0;
    assert.equal(run.status, 201, JSON.stringify(run.data));
    assert.ok(run.data.totals.employees >= N);
    t0 = performance.now();
    const list = await hr.get('/employees');
    const listMs = performance.now() - t0;
    assert.equal(list.status, 200);
    t0 = performance.now();
    await hr.get('/attendance?from=2026-01-01&to=2026-01-31');
    const attMs = performance.now() - t0;
    console.log(`[volume] payroll ${N} employees: ${Math.round(payrollMs)} ms · employee list: ${Math.round(listMs)} ms · month attendance query: ${Math.round(attMs)} ms`);
    assert.ok(payrollMs < 60000, 'payroll for 1,500 employees under 60 s locally');
  } finally { await srv.clean(); }
});
