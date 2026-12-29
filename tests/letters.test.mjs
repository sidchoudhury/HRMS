// HR Letters: templates and tokens, draft → approval (not by the author) → issue, unique reference numbers, digital seal,
// PDF download, cancellation instead of deletion, legacy letters and RBAC. Synthetic employees only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee } from './helpers.mjs';

test('HR letters: templates, workflow, references, seal, PDF and access', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-10T10:00');
    const hr = await srv.login('hr'), admin = await srv.login('admin'), mgr = await srv.login('manager'), emp = await srv.login('employee'), fin = await srv.login('finance');
    const e = await makeEmployee(hr, { monthly_gross: 41500, designation: 'Sales Executive' });

    let r = await hr.get('/letters/templates');
    assert.equal(r.status, 200); assert.equal(r.data.templates.length, 6); assert.ok(r.data.can_manage);
    assert.equal((await mgr.get('/letters/templates')).status, 403);
    assert.equal((await emp.get('/letters/tokens?employee_id=' + e.id)).status, 403);

    // tokens from the employee record; nothing invented
    r = await hr.get(`/letters/tokens?employee_id=${e.id}&issue_date=2025-12-10`);
    assert.equal(r.data.values.EMPLOYEE_NAME, e.name); assert.equal(r.data.values.SALARY, '₹41,500'); assert.equal(r.data.values.ISSUE_DATE, '10 Dec 2025');

    // template management
    assert.equal((await hr.post('/letters/templates', { name: 'Bad', letter_type: 'General', subject: 'X', body: 'Hello {{NOT_A_TOKEN}} there, welcome.' })).status, 400);
    r = await hr.post('/letters/templates', { name: 'Address Proof', letter_type: 'General', subject: 'Address proof for {{EMPLOYEE_NAME}}', body: 'This is to certify that {{EMPLOYEE_NAME}} ({{EMPLOYEE_CODE}}) works with {{COMPANY_NAME}} as {{DESIGNATION}}.' });
    assert.equal(r.status, 201); const custom = r.data.key;
    assert.equal((await mgr.post('/letters/templates', { name: 'x', letter_type: 'General', subject: 'x', body: 'x'.repeat(30) })).status, 403);
    r = await hr.put('/letters/templates/offer', { body: (await hr.get('/letters/templates')).data.templates[0].body + '\n\nWelcome aboard.' });
    assert.equal(r.status, 200); assert.equal(r.data.version, 2);
    assert.equal((await hr.put('/letters/templates/offer', { letter_type: 'Warning' })).status, 400);

    // draft → submit → approve (not the author) → issue
    r = await hr.post('/letters', { employee_id: e.id, template_key: 'offer', issue_date: '2025-12-10', overrides: { JOINING_DATE: '2026-01-05', DETAILS: 'Posting at the head office.' } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const L = r.data;
    assert.equal(L.status, 'draft'); assert.match(L.ref_no, /^ZKC\/HR\/OFR\/2025\/\d{4}$/);
    assert.match(L.rendered.body, /₹41,500/); assert.match(L.rendered.body, /05 Jan 2026/); assert.match(L.rendered.body, /Welcome aboard/);
    const r2 = (await hr.post('/letters', { employee_id: e.id, template_key: custom })).data;
    assert.notEqual(r2.ref_no, L.ref_no, 'references are unique'); assert.match(r2.ref_no, /^ZKC\/HR\/GEN\//);
    assert.equal((await hr.post('/letters', { employee_id: e.id, template_key: 'offer', overrides: { SALARY: -5 } })).status, 400);
    assert.equal((await mgr.post('/letters', { employee_id: e.id, template_key: 'offer' })).status, 403);

    assert.equal((await hr.post(`/letters/${L.id}/issue`)).status, 400, 'issue needs approval first');
    r = await hr.post(`/letters/${L.id}/submit`);
    assert.equal(r.status, 400, 'a letter with an empty value cannot be submitted'); assert.match(r.data.error, /REPORTING_MANAGER/);
    const mgrEmp = (await mgr.get('/auth/me')).data.user.employee_id;
    assert.equal((await hr.patch(`/employees/${e.id}`, { manager_id: mgrEmp })).status, 200);
    assert.equal((await hr.post(`/letters/${L.id}/submit`)).status, 200);
    assert.equal((await hr.post(`/letters/${L.id}/approve`)).status, 403, 'self-approval is refused');
    r = await hr.get('/letters?tab=action');
    assert.ok(!r.data.rows.some((x) => x.id === L.id), 'the author has nothing to approve');
    r = await admin.get('/letters?tab=action');
    assert.ok(r.data.rows.some((x) => x.id === L.id), 'the other approver sees it under Needs Action');
    // an edit after submission sends it back to draft
    r = await hr.put(`/letters/${L.id}`, { overrides: { JOINING_DATE: '2026-01-06', DETAILS: 'Posting at the head office.' } });
    assert.equal(r.data.status, 'draft');
    assert.equal((await hr.post(`/letters/${L.id}/submit`)).status, 200);
    assert.equal((await admin.post(`/letters/${L.id}/return`, { reason: '' })).status, 400);
    r = await admin.post(`/letters/${L.id}/approve`);
    assert.equal(r.status, 200); assert.equal(r.data.status, 'approved'); assert.equal(r.data.signed_by, admin.user.name);
    assert.equal((await hr.put(`/letters/${L.id}`, { subject: 'Changed' })).status, 403, 'approved letters are locked');
    r = await hr.post(`/letters/${L.id}/issue`);
    assert.equal(r.status, 200); assert.equal(r.data.status, 'issued'); assert.match(r.data.seal.code, /^[0-9A-F]{16}$/);
    assert.equal((await hr.get(`/letters/${L.id}/verify`)).data.valid, true);

    // the generic API cannot alter or delete it
    assert.ok([400, 403].includes((await hr.patch(`/hr-letters/${L.id}`, { data: { details: 'x' } })).status));
    assert.equal((await admin.del(`/hr-letters/${L.id}`)).status, 400);
    // the issued text is frozen even if the employee record changes later
    await hr.patch(`/employees/${e.id}`, { designation: 'Senior Sales Executive' });
    assert.match((await hr.get(`/letters/${L.id}`)).data.rendered.body, /position of Sales Executive/);
    assert.equal((await hr.get(`/letters/${L.id}/verify`)).data.valid, true);

    // PDF
    const pdf = await fetch(`${srv.base}/api/v1/letters/${L.id}/pdf`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-'); assert.match(bytes.toString('latin1'), /MediaBox \[0 0 595\.28 841\.89\]/); assert.match(bytes.toString('latin1'), /DIGITAL SEAL/);
    assert.equal((await fetch(`${srv.base}/api/v1/letters/${L.id}/pdf`)).status, 401);
    assert.equal((await fin.get(`/letters/${L.id}`)).status, 404, 'finance has no letters access');

    // cancel instead of delete
    assert.equal((await hr.post(`/letters/${L.id}/cancel`, { reason: 'no' })).status, 400);
    r = await hr.post(`/letters/${L.id}/cancel`, { reason: 'Joining date changed; reissued' });
    assert.equal(r.data.status, 'cancelled'); assert.ok(r.data.history.some((x) => x.action === 'Cancelled'));

    // drafts can be deleted; legacy letters (generic create) keep working and render through the default template
    assert.equal((await hr.del(`/hr-letters/${r2.id}`)).status, 200);
    const legacy = await hr.post('/hr-letters', { employee_id: e.id, data: { letter_type: 'Experience', issue_date: '2025-12-10', effective_date: '2024-01-01', last_working_day: '2025-11-30' } });
    assert.equal(legacy.status, 201);
    r = await hr.get(`/letters/${legacy.data.id}`);
    assert.equal(r.data.status, 'issued'); assert.equal(r.data.legacy, true); assert.match(r.data.rendered.body, /30 Nov 2025/);
    assert.equal((await fetch(`${srv.base}/api/v1/letters/${legacy.data.id}/pdf`, { headers: { authorization: 'Bearer ' + hr.token } })).status, 200);

    r = await hr.get('/letters');
    assert.ok(r.data.counts.all >= 2);
    const acts = new Set((await admin.get('/audit-logs?q=LETTER')).data.rows.map((x) => x.action));
    for (const a of ['LETTER_CREATED', 'LETTER_SUBMITTED', 'LETTER_APPROVED', 'LETTER_ISSUED', 'LETTER_CANCELLED', 'LETTER_TEMPLATE_UPDATED']) assert.ok(acts.has(a), a);
  } finally { await srv.clean(); }
});
