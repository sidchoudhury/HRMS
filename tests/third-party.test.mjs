// Third-Party Workforce: parent companies with duplicate checks, workers with generated IDs kept out of the employee
// directory and payroll, attendance entry / correction history / maker-checker approval, payments workflow with
// payment confirmation, reports and role-based access. Synthetic companies and workers only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n% synthetic agreement\n%%EOF').toString('base64');

test('third-party workforce: companies, workers, attendance, payments and RBAC', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-10T10:00');
    const admin = await srv.login('admin'), hr = await srv.login('hr'), mgr = await srv.login('manager'), fin = await srv.login('finance'), emp = await srv.login('employee');
    const meta = (await hr.get('/meta')).data;
    const me = (await mgr.get('/auth/me')).data.user;
    const mgrBranch = (await hr.get(`/employees/${me.employee_id}`)).data.branch_id;
    const otherBranch = meta.branches.find((b) => b.id !== mgrBranch).id;

    // ── companies + duplicate prevention
    let r = await hr.post('/third-party/companies', { name: 'Shakti Manpower Services', code: 'smps', contact_person: 'R. Synthetic', contact_phone: '9876500001', email: 'ops@shakti.example.test',
      gstin: '27ABCDE1234F1Z5', contract_start: '2025-01-01', contract_end: '2026-12-31', branch_ids: [mgrBranch, otherBranch], service_type: 'Electrical labour' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const co = r.data; assert.equal(co.code, 'SMPS'); assert.deepEqual(co.branch_ids, [mgrBranch, otherBranch]);
    assert.equal((await hr.post('/third-party/companies', { name: 'Other Co', code: 'SMPS' })).status, 400, 'duplicate code');
    assert.match((await hr.post('/third-party/companies', { name: 'shakti  manpower services', code: 'SMP2' })).data.error, /already exists/, 'duplicate name, case/space-insensitive');
    assert.match((await hr.post('/third-party/companies', { name: 'GST Clash', code: 'GSTC', gstin: '27ABCDE1234F1Z5' })).data.error, /GSTIN/);
    assert.equal((await hr.post('/third-party/companies', { name: 'Bad GST', code: 'BADG', gstin: '12345' })).status, 400);
    assert.equal((await hr.post('/third-party/companies', { name: 'Bad Dates', code: 'BADD', contract_start: '2025-06-01', contract_end: '2025-01-01' })).status, 400);
    const co2 = (await admin.post('/third-party/companies', { name: 'Volt Facility Partners', code: 'VFP', branch_ids: [otherBranch] })).data;
    assert.equal((await fin.post('/third-party/companies', { name: 'Fin Co', code: 'FINC' })).status, 403, 'finance is read-only on companies');
    assert.equal((await emp.get('/third-party/companies')).status, 403, 'employees have no access');
    r = await hr.post(`/third-party/companies/${co.id}/documents`, { data_url: PDF, title: 'Service agreement 2025', name: 'agreement.pdf' });
    assert.equal(r.status, 201); assert.equal(r.data.documents.length, 1); assert.equal(r.data.documents[0].key, undefined, 'file key is never exposed');
    const doc = await fetch(`${srv.base}/api/v1/third-party/companies/${co.id}/documents/${r.data.documents[0].id}`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(doc.status, 200); assert.equal(doc.headers.get('content-type'), 'application/pdf');

    // ── workers: generated sequential unique IDs, never employees
    const before = (await hr.get('/employees')).data.length ?? (await hr.get('/employees')).data.rows?.length;
    const addW = (c, body) => c.post('/third-party/workers', { company_id: co.id, branch_id: mgrBranch, joining_date: '2025-11-01', designation: 'Electrician', site: 'Plant A', ...body });
    r = await addW(hr, { name: 'Arun Synthetic', phone: '9876500010', photo: PNG });
    assert.equal(r.status, 201, JSON.stringify(r.data)); const w1 = r.data; assert.equal(w1.worker_code, 'TPW-0001'); assert.equal(w1.has_photo, true);
    const w2 = (await addW(hr, { name: 'Bina Synthetic' })).data; assert.equal(w2.worker_code, 'TPW-0002');
    const w3 = (await addW(admin, { name: 'Chetan Synthetic', branch_id: otherBranch, company_id: co2.id })).data; assert.equal(w3.worker_code, 'TPW-0003');
    assert.equal((await addW(hr, { name: 'No Date', joining_date: '' })).status, 400);
    assert.equal((await addW(fin, { name: 'Fin Worker' })).status, 403, 'finance cannot create workers');
    assert.equal((await addW(mgr, { name: 'Mgr Worker' })).status, 403, 'managers are read-only');
    const emps = (await hr.get('/employees')).data; const list = Array.isArray(emps) ? emps : emps.rows;
    assert.equal(list.length, before, 'workers are not employees');
    assert.ok(!list.some((e) => /Synthetic/.test(e.name) && ['Arun Synthetic', 'Bina Synthetic'].includes(e.name)));
    // manager sees only their branch
    let ws = (await mgr.get('/third-party/workers')).data;
    assert.deepEqual(ws.rows.map((w) => w.worker_code).sort(), ['TPW-0001', 'TPW-0002']);
    assert.equal((await mgr.get(`/third-party/workers/${w3.id}`)).status, 404);
    ws = (await hr.get('/third-party/workers?q=chetan&limit=1')).data; assert.equal(ws.total, 1); assert.equal(ws.rows[0].company_name, 'Volt Facility Partners');
    r = await hr.put(`/third-party/workers/${w2.id}`, { site: 'Plant B' }); assert.equal(r.status, 200); assert.equal(r.data.site, 'Plant B');
    r = await hr.post(`/third-party/workers/${w2.id}/documents`, { data_url: PDF, title: 'ID proof' }); assert.equal(r.status, 201);

    // ── attendance: entry, duplicates, correction history, maker-checker approval
    assert.equal((await hr.post('/third-party/attendance', { worker_id: w1.id, date: '2025-12-11', status: 'present' })).status, 400, 'no future dates');
    assert.equal((await hr.post('/third-party/attendance', { worker_id: w1.id, date: '2025-10-15', status: 'present' })).status, 400, 'not before joining');
    assert.equal((await hr.post('/third-party/attendance', { worker_id: w1.id, date: '2025-12-09', status: 'present', check_in: '18:00', check_out: '09:00' })).status, 400);
    r = await hr.post('/third-party/attendance', { worker_id: w1.id, date: '2025-12-09', status: 'present', check_in: '09:00', check_out: '18:00' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); const a1 = r.data; assert.equal(a1.approval, 'pending');
    assert.equal((await hr.post('/third-party/attendance', { worker_id: w1.id, date: '2025-12-09', status: 'absent' })).status, 409, 'one entry per worker per day');
    assert.equal((await mgr.post('/third-party/attendance', { worker_id: w2.id, date: '2025-12-09', status: 'present' })).status, 403);
    r = await hr.post('/third-party/attendance/bulk', { date: '2025-12-10', entries: [{ worker_id: w1.id, status: 'present', check_in: '09:05' }, { worker_id: w2.id, status: 'absent' }] });
    assert.equal(r.status, 201); assert.equal(r.data.created, 2);
    r = await hr.post('/third-party/attendance/bulk', { date: '2025-12-10', entries: [{ worker_id: w1.id, status: 'absent' }] });
    assert.equal(r.data.created, 0); assert.equal(r.data.skipped[0].reason, 'already recorded');
    const sheet = (await hr.get('/third-party/attendance/sheet?date=2025-12-10')).data;
    assert.ok(sheet.rows.find((x) => x.worker.id === w1.id).attendance);

    assert.equal((await hr.post(`/third-party/attendance/${a1.id}/decision`, { decision: 'approve' })).status, 403, 'the person who entered it cannot approve it');
    assert.equal((await mgr.post(`/third-party/attendance/${a1.id}/decision`, { decision: 'approve' })).status, 403, 'managers cannot approve');
    r = await admin.post(`/third-party/attendance/${a1.id}/decision`, { decision: 'approve' });
    assert.equal(r.status, 200); assert.equal(r.data.approval, 'approved');
    assert.equal((await admin.post(`/third-party/attendance/${a1.id}/correct`, { status: 'half_day' })).status, 400, 'reason required');
    r = await admin.post(`/third-party/attendance/${a1.id}/correct`, { status: 'half_day', check_out: '13:30', reason: 'Left early, supervisor confirmed' });
    assert.equal(r.status, 200); assert.equal(r.data.approval, 'pending', 'a correction goes back for approval');
    assert.equal((await admin.post(`/third-party/attendance/${a1.id}/decision`, { decision: 'approve' })).status, 403, 'the corrector cannot approve');
    assert.equal((await hr.post(`/third-party/attendance/${a1.id}/decision`, { decision: 'approve' })).status, 200);
    const hist = (await hr.get(`/third-party/attendance/${a1.id}`)).data.history;
    assert.deepEqual(hist.map((x) => x.action), ['entered', 'approved', 'corrected', 'approved']);
    const corr = hist.find((x) => x.action === 'corrected');
    assert.equal(corr.previous.status, 'present'); assert.equal(corr.next.status, 'half_day'); assert.equal(corr.reason, 'Left early, supervisor confirmed');
    // approve the bulk entries (entered by HR → admin approves)
    for (const a of (await hr.get('/third-party/attendance?approval=pending')).data.rows) assert.equal((await admin.post(`/third-party/attendance/${a.id}/decision`, { decision: 'approve' })).status, 200);
    const rep = (await hr.get('/third-party/reports/attendance?month=2025-12')).data;
    const rw1 = rep.rows.find((x) => x.worker_code === 'TPW-0001');
    assert.equal(rw1.present, 1); assert.equal(rw1.half_day, 1); assert.equal(rw1.approved_days, 1.5);
    const csv = await fetch(`${srv.base}/api/v1/third-party/reports/attendance.csv?month=2025-12`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(csv.status, 200); assert.match(await csv.text(), /TPW-0001,Arun Synthetic/);

    // dashboard from real records
    let d = (await hr.get('/third-party/dashboard?date=2025-12-10')).data;
    assert.equal(d.cards.total_companies, 2); assert.equal(d.cards.total_workers, 3); assert.equal(d.cards.present_today, 1); assert.equal(d.cards.absent_today, 1);
    assert.equal(d.cards.attendance_not_marked, 1, 'Chetan has no entry'); assert.equal(d.cards.payments_processed_amount, null, 'HR never sees amounts');
    d = (await mgr.get('/third-party/dashboard?date=2025-12-10')).data; assert.equal(d.cards.total_workers, 2);

    // ── payments: maker-checker, confirmation, failure, cancel, duplicates, history
    assert.equal((await hr.post('/third-party/payments', { company_id: co.id, worker_id: w1.id, period: '2025-12', amount: 1000 })).status, 403, 'HR cannot create payments');
    assert.equal((await fin.post('/third-party/payments', { company_id: co.id, worker_id: w3.id, period: '2025-12', amount: 1000 })).status, 400, 'worker of another company');
    assert.equal((await fin.post('/third-party/payments', { company_id: co.id, worker_id: w1.id, period: '2026-01', amount: 1000 })).status, 400, 'no future periods');
    assert.equal((await fin.post('/third-party/payments', { company_id: co.id, worker_id: w1.id, period: '2025-12', amount: 100, deductions: 200 })).status, 400);
    r = await fin.post('/third-party/payments', { company_id: co.id, worker_id: w1.id, period: '2025-12', amount: 1500, deductions: 100 });
    assert.equal(r.status, 201, JSON.stringify(r.data)); const p1 = r.data;
    assert.match(p1.payment_no, /^TPP\/2025\/0001$/); assert.equal(p1.net_amount, 1400); assert.equal(p1.status, 'draft');
    assert.equal(p1.attendance_ref.payable_days, 1.5, 'attendance reference uses approved entries only');
    assert.equal((await fin.post('/third-party/payments', { company_id: co.id, worker_id: w1.id, period: '2025-12', amount: 10 })).status, 409, 'duplicate payment blocked');
    r = await fin.put(`/third-party/payments/${p1.id}`, { amount: 1600 }); assert.equal(r.status, 200); assert.equal(r.data.net_amount, 1500);
    assert.equal((await fin.post(`/third-party/payments/${p1.id}/pay`, { payment_method: 'NEFT', payment_ref: 'UTR1234567890', payment_date: '2025-12-10' })).status, 400, 'cannot pay a draft');
    assert.equal((await fin.post(`/third-party/payments/${p1.id}/submit`)).status, 200);
    assert.equal((await fin.put(`/third-party/payments/${p1.id}`, { amount: 1700 })).status, 400, 'only drafts can be edited');
    assert.equal((await fin.post(`/third-party/payments/${p1.id}/approve`)).status, 403, 'creator cannot approve');
    r = await admin.post(`/third-party/payments/${p1.id}/approve`); assert.equal(r.status, 200); assert.equal(r.data.status, 'approved');
    assert.equal((await fin.post(`/third-party/payments/${p1.id}/pay`, { payment_method: 'NEFT', payment_ref: 'x', payment_date: '2025-12-10' })).status, 400, 'reference validated');
    assert.equal((await fin.post(`/third-party/payments/${p1.id}/pay`, { payment_method: 'NEFT', payment_ref: 'UTR1234567890', payment_date: '2025-12-31' })).status, 400, 'no future payment date');
    r = await fin.post(`/third-party/payments/${p1.id}/pay`, { payment_method: 'NEFT', payment_ref: 'utr1234567890', payment_date: '2025-12-10' });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'paid'); assert.equal(r.data.payment_ref, 'UTR1234567890');
    assert.deepEqual(r.data.history.map((x) => x.action), ['created', 'edited', 'submit', 'approve', 'pay']);
    // failure and cancellation
    const p2 = (await fin.post('/third-party/payments', { company_id: co.id, worker_id: w2.id, period: '2025-12', amount: 900 })).data;
    await fin.post(`/third-party/payments/${p2.id}/submit`); await admin.post(`/third-party/payments/${p2.id}/approve`);
    assert.equal((await fin.post(`/third-party/payments/${p2.id}/fail`)).status, 400, 'reason needed');
    r = await fin.post(`/third-party/payments/${p2.id}/fail`, { reason: 'Beneficiary account closed' }); assert.equal(r.data.status, 'failed'); assert.equal(r.data.failure_reason, 'Beneficiary account closed');
    const p3 = (await fin.post('/third-party/payments', { company_id: co.id, worker_id: w2.id, period: '2025-12', amount: 900 })).data;
    assert.equal(p3.payment_no, 'TPP/2025/0003', 'a failed payment can be re-issued');
    r = await fin.post(`/third-party/payments/${p3.id}/cancel`, { reason: 'Raised by mistake' }); assert.equal(r.data.status, 'cancelled');
    const pays = (await fin.get('/third-party/payments')).data; assert.equal(pays.total, 3); assert.equal(pays.counts.paid, 1);
    const hrPays = (await hr.get('/third-party/payments')).data; assert.equal(hrPays.rows.length, 0); assert.equal(hrPays.counts.paid, 1); assert.equal(hrPays.amounts_hidden, true);
    assert.equal((await hr.get(`/third-party/payments/${p1.id}`)).status, 403);
    assert.equal((await mgr.get('/third-party/reports/payments')).status, 403);
    const byW = (await fin.get('/third-party/reports/payments?by=worker')).data.rows;
    assert.equal(byW.find((x) => x.worker_code === 'TPW-0001').paid_net, 1500);
    const byC = (await fin.get('/third-party/reports/payments?by=company')).data.rows; assert.equal(byC[0].paid_count, 1); assert.equal(byC[0].failed, 1);
    d = (await fin.get('/third-party/dashboard?date=2025-12-10')).data; assert.equal(d.cards.payments_processed, 1); assert.equal(d.cards.payments_processed_amount, 1500);
    const wp = (await hr.get(`/third-party/workers/${w1.id}`)).data; assert.equal(wp.payments, null); assert.equal(wp.payments_hidden, true);
    assert.equal((await fin.get(`/third-party/workers/${w1.id}`)).data.payments.length, 1);

    // ── payroll separation: a processed payroll run never includes third-party workers
    r = await fin.post('/payroll-runs', { month: '2025-11' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const reg = (await fin.get(`/payroll-runs/${r.data.id}`)).data;
    assert.ok(reg.payslips.length > 0);
    const regText = JSON.stringify(reg);
    assert.ok(!regText.includes('Arun Synthetic') && !regText.includes('TPW-0001') && !regText.includes('Bina Synthetic'), 'workers are never in payroll');

    // ── status changes with history; inactive workers cannot get attendance
    assert.equal((await hr.post(`/third-party/workers/${w2.id}/status`, { status: 'inactive' })).status, 400, 'reason required');
    r = await hr.post(`/third-party/workers/${w2.id}/status`, { status: 'inactive', reason: 'Contract ended early' }); assert.equal(r.data.status, 'inactive');
    assert.equal((await hr.post('/third-party/attendance', { worker_id: w2.id, date: '2025-12-08', status: 'present' })).status, 400);
    assert.equal((await hr.get(`/third-party/workers/${w2.id}`)).data.status_history[0].reason, 'Contract ended early');
    r = await hr.post(`/third-party/companies/${co2.id}/status`, { status: 'inactive', reason: 'Agreement lapsed' }); assert.equal(r.data.status, 'inactive');
    assert.equal((await hr.get(`/third-party/companies/${co2.id}`)).data.history[0].to_status, 'inactive');
  } finally { await srv.clean(); }
});
