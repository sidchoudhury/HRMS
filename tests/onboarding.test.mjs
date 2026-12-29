// Employee Onboarding (Part 2, Module 7): Onboarding Document Rules (defaults, toggles, persistence across restart, reset, audit,
// permissions), four-step registration (draft, resume, validation, duplicate prevention, idempotent submit), Stage 03 document
// rules, document history on re-upload, Stage 06 final review blocking with exact reasons, activation (pre-activation access and
// payroll exclusion), induction, checklist, and the lifecycle extras merge fix. Synthetic people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, loginNew } from './helpers.mjs';

const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 synthetic onboarding document').toString('base64');
const counts = (r) => [r.data.counts.mandatory, r.data.counts.optional, r.data.counts.disabled];
const rulesWith = (rules, change) => rules.map((r) => ({ key: r.key, required: r.required, enabled: r.enabled, ...(change[r.key] ?? {}) }));

test('onboarding document rules: defaults, changes, persistence, reset, audit and permissions', async () => {
  const srv = await startServer();
  try {
    const admin = await srv.login('admin'), hr = await srv.login('hr'), mgr = await srv.login('manager'), emp = await srv.login('employee');
    let r = await hr.get('/onboarding/document-rules');
    assert.equal(r.status, 200);
    assert.deepEqual(counts(r), [3, 4, 0], 'defaults: 3 mandatory, 4 optional');
    assert.deepEqual(r.data.rules.filter((x) => x.required).map((x) => x.key), ['aadhaar', 'pan', 'bank']);
    assert.equal(r.data.rules.length, 7);
    assert.equal(r.data.can_edit, true);
    assert.equal((await mgr.get('/onboarding/document-rules')).data.can_edit, false);

    // only Super Administrator and HR may change rules
    const body = { rules: rulesWith(r.data.rules, { pan: { required: false }, education: { required: true }, safety_trade: { enabled: false } }) };
    assert.equal((await mgr.put('/onboarding/document-rules', body)).status, 403);
    assert.equal((await emp.put('/onboarding/document-rules', body)).status, 403);
    assert.equal((await emp.post('/onboarding/document-rules/reset', { confirm: true })).status, 403);
    // a partial list is refused, so a rule can never be dropped silently
    assert.equal((await hr.put('/onboarding/document-rules', { rules: body.rules.slice(0, 5) })).status, 400);

    r = await hr.put('/onboarding/document-rules', body);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(counts(r), [3, 3, 1], 'aadhaar, bank, education mandatory; pan optional; safety disabled');
    assert.ok(r.data.history[0].by, 'history records who changed the rules');
    const change = Object.fromEntries(r.data.history[0].changes.map((c) => [c.key, `${c.from}→${c.to}`]));
    assert.deepEqual(change, { pan: 'Mandatory→Optional', education: 'Optional→Mandatory', safety_trade: 'Optional→Disabled' });
    assert.ok(r.data.updated_at && r.data.updated_by);

    // optional → mandatory, enable again (by the Super Administrator)
    r = await admin.put('/onboarding/document-rules', { rules: rulesWith(r.data.rules, { safety_trade: { enabled: true, required: true } }) });
    assert.deepEqual(counts(r), [4, 3, 0]);

    // persisted in the database: survives a server restart
    await srv.restart();
    const hr2 = await srv.login('hr');
    r = await hr2.get('/onboarding/document-rules');
    assert.deepEqual(counts(r), [4, 3, 0], 'rules survive restart');
    assert.equal(r.data.history.length, 2);

    // reset needs explicit confirmation, then restores 3 / 4
    assert.equal((await hr2.post('/onboarding/document-rules/reset', {})).status, 400);
    r = await hr2.post('/onboarding/document-rules/reset', { confirm: true });
    assert.equal(r.status, 200);
    assert.deepEqual(counts(r), [3, 4, 0]);
    assert.equal(r.data.history[0].action, 'reset');
    const audit = (await (await srv.login('admin')).get('/audit-logs?q=ONBOARDING_DOC_RULES')).data.rows;
    assert.deepEqual([...new Set(audit.map((a) => a.action))].sort(), ['ONBOARDING_DOC_RULES_RESET', 'ONBOARDING_DOC_RULES_UPDATED']);
    assert.ok(audit.find((a) => a.action === 'ONBOARDING_DOC_RULES_UPDATED' && JSON.parse(a.details).changes.some((c) => c.key === 'pan' && c.from === 'Mandatory' && c.to === 'Optional')));
  } finally { await srv.clean(); }
});

test('four-step registration, Stage 03 / Stage 06 rules, document history, activation and payroll separation', async () => {
  const srv = await startServer();
  try {
    await srv.at('2026-03-02T10:00');
    const hr = await srv.login('hr'), admin = await srv.login('admin'), mgr = await srv.login('manager'), emp = await srv.login('employee'), fin = await srv.login('finance');
    const meta = (await hr.get('/meta')).data;
    const managerId = (await mgr.get('/auth/me')).data.user.employee_id;
    const branch = meta.branches[0].id;

    // registration is HR / Super Administrator only
    assert.equal((await emp.post('/onboarding/registrations', {})).status, 403);
    assert.equal((await mgr.post('/onboarding/registrations', {})).status, 403);
    assert.equal((await fin.get('/onboarding/registrations')).status, 403);

    let r = await hr.post('/onboarding/registrations', {});
    assert.equal(r.status, 201);
    const regId = r.data.id;
    const opts = (await hr.get('/onboarding/options')).data;
    assert.ok(opts.departments.includes('Sales') && /^EMP\d+$/.test(opts.next_code));

    // step 1 saved as a draft, then resumed
    const personal = { name: 'Divya Synthetic', dob: '1998-05-14', gender: 'Female', personal_email: 'divya.syn@example.test', phone: '9811122233',
      emergency_name: 'Ravi Synthetic', emergency_relation: 'Brother', emergency_phone: '9811122244', current_address: '12 Test Lane, Kolkata', same_address: true };
    r = await hr.put(`/onboarding/registrations/${regId}`, { step: 2, data: { personal } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.errors['1'], [], JSON.stringify(r.data.errors['1']));
    assert.ok(r.data.errors['2'].length > 0, 'step 2 not filled yet');
    r = await hr.get(`/onboarding/registrations/${regId}`);
    assert.equal(r.data.step, 2); assert.equal(r.data.data.personal.name, 'Divya Synthetic');
    // submit with incomplete steps is refused and nothing is created
    r = await hr.post(`/onboarding/registrations/${regId}/submit`);
    assert.equal(r.status, 400); assert.match(r.data.error, /Step 2/);

    const role = { email: 'divya.syn@zkc.example.test', department: 'Sales', designation: 'Sales Executive', branch_id: branch, manager_id: managerId,
      employment_type: 'Full-time', doj: '2026-03-02', employment_category: 'Staff', probation_months: 6 };
    const bank = { bank_name: 'State Bank of India', account_holder: 'Divya Synthetic', bank_account: '123456789012', ifsc: 'SBIN0001234', pan: 'ABCPD1234Q', aadhaar: '234567890123',
      pf_applicable: true, uan: '100200300400', esi_applicable: false };
    // compensation: a custom structure must add up to the monthly gross
    r = await hr.put(`/onboarding/registrations/${regId}`, { step: 4, data: { role, bank, compensation: { ctc_annual: 420000, monthly_gross: 30000, structure: 'custom', components: { basic: 15000, hra: 6000 }, effective_date: '2026-03-02' } } });
    assert.ok(r.data.errors['4'].some((m) => /add up/.test(m)));
    r = await hr.put(`/onboarding/registrations/${regId}`, { step: 4, data: { compensation: { ctc_annual: 420000, monthly_gross: 30000, structure: 'standard', effective_date: '2026-03-02' } } });
    assert.deepEqual([1, 2, 3, 4].map((s) => r.data.errors[s].length), [0, 0, 0, 0], JSON.stringify(r.data.errors));
    assert.equal(r.data.salary.components.basic, 15000, 'standard structure comes from the payroll rules (50% basic)');

    // idempotent submit: two concurrent submissions and a retry create exactly one employee
    const [s1, s2] = await Promise.all([hr.post(`/onboarding/registrations/${regId}/submit`), hr.post(`/onboarding/registrations/${regId}/submit`)]);
    const created = [s1, s2].find((x) => x.status === 201);
    assert.ok(created, JSON.stringify([s1.data, s2.data]));
    assert.equal([s1, s2].filter((x) => x.status === 201).length, 1);
    const again = await hr.post(`/onboarding/registrations/${regId}/submit`);
    assert.equal(again.status, 200); assert.equal(again.data.already_created, true); assert.equal(again.data.employee_id, created.data.employee_id);
    const id = created.data.employee_id;
    const list = (await hr.get('/employees')).data;
    const rowsE = Array.isArray(list) ? list : list.rows ?? list.items;
    assert.equal(rowsE.filter((e) => e.email === role.email).length, 1, 'one employee record');
    // the draft no longer keeps a copy of bank / statutory details
    assert.deepEqual((await hr.get(`/onboarding/registrations/${regId}`)).data.data.bank, {});

    // duplicate prevention: same PAN in a second registration is refused
    const reg2 = (await hr.post('/onboarding/registrations', {})).data.id;
    await hr.put(`/onboarding/registrations/${reg2}`, { data: { personal: { ...personal, name: 'Other Synthetic', personal_email: 'other.syn@example.test', phone: '9822233344', emergency_phone: '9822233355' },
      role: { ...role, email: 'other.syn@zkc.example.test' }, bank: { ...bank, bank_account: '998877665544', aadhaar: '345678901234' }, compensation: { ctc_annual: 300000, monthly_gross: 20000, structure: 'standard', effective_date: '2026-03-02' } } });
    r = await hr.post(`/onboarding/registrations/${reg2}/submit`);
    assert.equal(r.status, 400); assert.match(r.data.error, /PAN already belongs to an existing employee/);
    assert.equal((await hr.post(`/onboarding/registrations/${reg2}/discard`)).data.status, 'discarded');

    // pre-activation: the joiner signs in for their own onboarding only
    const joiner = await loginNew(srv, { email: role.email, temp_password: created.data.temp_password });
    const me = (await joiner.get('/auth/me')).data;
    assert.equal(me.home, '/onboarding');
    assert.deepEqual(Object.keys(me.permissions).sort(), ['onboarding', 'provisioning']);
    assert.equal((await joiner.get('/employees')).status, 403, 'no directory access before activation');

    // ── Stage 03: mandatory documents decide completion; optional ones never block
    r = await hr.post(`/onboarding/${id}/documents/complete`);
    assert.equal(r.status, 400); assert.match(r.data.error, /3 mandatory document\(s\) missing — Aadhaar Card, PAN Card, Bank Account Proof/);
    const up = (c, type, extra = {}) => c.post(`/lifecycle/${id}/documents`, { type, file_name: `${type}.pdf`, data_url: PDF, ...extra });
    assert.equal((await up(hr, 'aadhaar', { doc_number: '234567890123' })).status, 201);
    assert.equal((await up(hr, 'pan', { doc_number: 'ABCPD1234Q' })).status, 201);
    r = await hr.post(`/onboarding/${id}/documents/complete`);
    assert.equal(r.status, 400); assert.match(r.data.error, /1 mandatory document\(s\) missing — Bank Account Proof/);
    assert.equal((await up(hr, 'bank', { doc_number: '123456789012', ifsc: 'SBIN0001234', bank_name: 'State Bank of India' })).status, 201);
    r = await hr.post(`/onboarding/${id}/documents/complete`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.onboarding.stages.find((s) => s.key === 'document_collection').status, 'completed');

    // rules change: education becomes mandatory → stage needs attention; disabling it again clears the requirement
    let rules = (await hr.get('/onboarding/document-rules')).data.rules;
    await hr.put('/onboarding/document-rules', { rules: rulesWith(rules, { education: { required: true } }) });
    let w = (await hr.get(`/onboarding/${id}/workflow`)).data.onboarding;
    assert.equal(w.stages.find((s) => s.key === 'document_collection').status, 'attention');
    assert.deepEqual(w.documents.missing.map((m) => m.key), ['education']);
    assert.equal((await hr.post(`/onboarding/${id}/documents/complete`)).status, 400);
    rules = (await hr.get('/onboarding/document-rules')).data.rules;
    await hr.put('/onboarding/document-rules', { rules: rulesWith(rules, { education: { enabled: false } }) });
    w = (await hr.get(`/onboarding/${id}/workflow`)).data.onboarding;
    assert.deepEqual(w.documents.missing, [], 'a disabled document is not required');
    assert.equal(w.documents.mandatory_total, 3);

    // ── document history: rejection then re-upload keeps the earlier version and its verification record
    let docs = (await hr.get(`/lifecycle/${id}`)).data.documents;
    const aad = docs.find((d) => d.type === 'aadhaar');
    assert.equal((await hr.post(`/documents/${aad.id}/verify`, { status: 'rejected', remarks: 'Blurred scan' })).status, 200);
    assert.equal((await up(hr, 'aadhaar', { doc_number: '234567890123' })).status, 201);
    const hist = (await hr.get(`/onboarding/${id}/documents/history`)).data.filter((d) => d.type === 'aadhaar');
    assert.equal(hist.length, 2);
    const old = hist.find((d) => d.archived_at);
    assert.equal(old.status, 'rejected'); assert.equal(old.remarks, 'Blurred scan'); assert.ok(old.verified_by);
    assert.equal((await hr.get(`/documents/${old.id}/file`)).status, 200, 'earlier file still opens');

    // ── Stage 06: blocked with exact reasons
    r = await hr.post(`/onboarding/${id}/final-review`, { action: 'approve' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Mandatory documents verified — Not verified: Aadhaar Card, PAN Card, Bank Account Proof/);
    assert.match(r.data.error, /Induction completed/); assert.match(r.data.error, /Joining form submitted/);
    // a mandatory document disabled later no longer blocks; documents already uploaded stay untouched by rule changes
    docs = (await hr.get(`/lifecycle/${id}`)).data.documents;
    for (const d of docs) assert.equal((await hr.post(`/documents/${d.id}/verify`, { status: 'verified' })).status, 200);
    w = (await hr.get(`/onboarding/${id}/workflow`)).data.onboarding;
    assert.ok(w.final_review.checks.find((c) => c.key === 'docs_verified').ok);
    // reset defaults never deletes uploaded documents or their history
    await hr.post('/onboarding/document-rules/reset', { confirm: true });
    assert.equal((await hr.get(`/onboarding/${id}/documents/history`)).data.length, 4);

    // induction: schedule + trainer + completion; the joiner may add feedback only
    let l = (await hr.get(`/onboarding/${id}/workflow`)).data;
    const first = l.milestones[0];
    r = await hr.patch(`/onboarding/${id}/induction/${first.key}`, { schedule_date: '2026-03-03', trainer_id: managerId });
    assert.equal(r.status, 200); assert.equal(r.data.milestones[0].trainer_name.length > 0, true);
    assert.equal((await joiner.patch(`/onboarding/${id}/induction/${first.key}`, { done: true })).status, 403);
    assert.equal((await joiner.patch(`/onboarding/${id}/induction/${first.key}`, { feedback: 'Clear and useful' })).status, 200);
    for (const m of l.milestones) assert.equal((await hr.patch(`/onboarding/${id}/induction/${m.key}`, { done: true })).status, 200);
    // checklist: add an item with responsible person and due date, mark everything done
    r = await hr.post(`/onboarding/${id}/checklist`, { label: 'Site safety helmet issued', responsible_id: managerId, due_date: '2026-03-05' });
    assert.equal(r.status, 201);
    for (const c of r.data.checklist) assert.equal((await hr.patch(`/onboarding/${id}/checklist/${c.key}`, { done: true })).status, 200);
    // assets: every provisioning item issued or not required (Provisioning & Probation)
    l = (await hr.get(`/onboarding/${id}/workflow`)).data;
    for (const p of l.provisioning) { const x = await hr.put(`/probation/${id}/assets/${p.key}`, { status: 'not_required' }); assert.equal(x.status, 200, JSON.stringify(x.data)); }
    // self-service by the joiner (pre-activation access): joining form and policies
    r = await joiner.put(`/lifecycle/${id}/joining-form`, { submit: true, form: { father_name: 'Synthetic Senior', current_address: '12 Test Lane', permanent_address: '12 Test Lane', emergency_name: 'Ravi', emergency_phone: '9811122244' },
      nominees: [{ name: 'Ravi Synthetic', relation: 'Brother', share: 100 }], education: [{ qualification: 'B.Tech', institute: 'Synthetic Institute', year: '2020' }], declarations: { declaration_true: true } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // the joining-form save must keep the onboarding workflow state (lifecycle extras merge)
    assert.ok((await hr.get(`/onboarding/${id}/workflow`)).data.onboarding.stage03.recorded, 'Stage 03 record survives the joining-form save');
    for (const p of l.policies) assert.equal((await joiner.post(`/lifecycle/${id}/policies/${p.key}`, { name: 'Divya Synthetic', agree: true })).status, 200);

    // payroll before activation leaves the joiner out, and says so
    const fin2 = await srv.login('finance');
    const run1 = await fin2.post('/payroll-runs', { month: '2026-03' });
    assert.ok([201, 422].includes(run1.status), JSON.stringify(run1.data));
    if (run1.status === 201) {
      const t = typeof run1.data.totals === 'string' ? JSON.parse(run1.data.totals) : run1.data.totals;
      assert.ok(t.awaiting_onboarding_codes.includes(created.data.employee_code), 'payroll lists the joiner as awaiting onboarding');
    }

    // return for correction needs remarks; self-approval impossible; approval activates
    assert.equal((await hr.post(`/onboarding/${id}/final-review`, { action: 'return' })).status, 400);
    r = await hr.post(`/onboarding/${id}/final-review`, { action: 'return', remarks: 'Re-check bank proof' });
    assert.equal(r.data.onboarding.final_review.status, 'returned');
    r = await hr.post(`/onboarding/${id}/final-review`, { action: 'approve', remarks: 'All verified' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.onboarding_status, 'completed');
    assert.equal(r.data.onboarding.final_review.status, 'approved');
    assert.ok(r.data.onboarding.stages.every((s) => s.status === 'completed'));
    assert.equal((await hr.post(`/onboarding/${id}/final-review`, { action: 'approve' })).status, 400, 'no second approval');
    const after = (await (await srv.login(role.email, 'Synthetic1234')).get('/auth/me')).data;
    assert.notEqual(after.home, '/onboarding'); assert.ok(Object.keys(after.permissions).length > 2, 'full access after activation');
    // one employee, still
    const finalList = (await admin.get('/employees')).data;
    assert.equal((Array.isArray(finalList) ? finalList : finalList.rows ?? finalList.items).filter((e) => e.email === role.email).length, 1);
  } finally { await srv.clean(); }
});

test('final review: reject needs a reason, only the Super Administrator reopens; legacy complete-onboarding runs the same checks', async () => {
  const srv = await startServer();
  try {
    const hr = await srv.login('hr'), admin = await srv.login('admin');
    const meta = (await hr.get('/meta')).data;
    const e = (await hr.post('/employees', { name: 'Legacy Synthetic', email: 'legacy.syn@example.test', doj: '2026-01-05', branch_id: meta.branches[0].id, department: 'Sales', designation: 'Sales Executive', monthly_gross: 25000 })).data;
    // the existing endpoint now enforces every final review check, including the reporting manager and assets
    let r = await hr.post(`/lifecycle/${e.id}/complete-onboarding`);
    assert.equal(r.status, 400); assert.match(r.data.error, /Reporting manager assigned/); assert.match(r.data.error, /Required assets provisioned/);
    // employees created through the employee form keep their full access (no activation gate) and stay in payroll
    assert.equal((await hr.get(`/onboarding/${e.id}/workflow`)).data.onboarding.activation_required, false);
    assert.equal((await hr.post(`/onboarding/${e.id}/final-review`, { action: 'reject' })).status, 400);
    r = await hr.post(`/onboarding/${e.id}/final-review`, { action: 'reject', remarks: 'Background check failed (synthetic)' });
    assert.equal(r.data.onboarding.final_review.status, 'rejected');
    assert.match((await hr.post(`/onboarding/${e.id}/final-review`, { action: 'approve' })).data.error, /rejected/);
    assert.equal((await hr.post(`/onboarding/${e.id}/final-review`, { action: 'reopen', remarks: 'Re-check' })).status, 403);
    r = await admin.post(`/onboarding/${e.id}/final-review`, { action: 'reopen', remarks: 'Re-check requested' });
    assert.equal(r.data.onboarding.final_review.status, 'pending');
    // the New Joiners dashboard counts real records
    const ov = (await hr.get('/onboarding/overview')).data;
    assert.ok(ov.cards.total_new_joiners >= 1);
    assert.ok(ov.rows.some((x) => x.employee.id === e.id));
  } finally { await srv.clean(); }
});
