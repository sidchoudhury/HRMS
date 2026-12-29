// Electrical Tools Lab: tool master with duplicate checks and Asset Inventory link, custody (issue, acknowledgement,
// transfer, return), tool gate passes through the existing gate pass workflow, calibration certificates and alerts,
// repairs, physical audits, valuation, exports and role checks. Synthetic tools and employees only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee } from './helpers.mjs';

const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n% synthetic calibration certificate\n%%EOF').toString('base64');

test('tools lab: inventory, custody, gate pass, calibration, maintenance, audit and valuation', async () => {
  const srv = await startServer();
  try {
    await srv.at('2025-12-10T10:00');
    const admin = await srv.login('admin'), hr = await srv.login('hr'), mgr = await srv.login('manager'), emp = await srv.login('employee'), fin = await srv.login('finance');
    const mgrMe = (await mgr.get('/auth/me')).data.user, empMe = (await emp.get('/auth/me')).data.user;
    const branch = (await hr.get(`/employees/${mgrMe.employee_id}`)).data.branch_id;
    assert.equal((await hr.get(`/employees/${empMe.employee_id}`)).data.branch_id, branch, 'demo employee works in the manager’s branch');
    const other = (await hr.get('/meta')).data.branches.find((b) => b.id !== branch).id;
    const e2 = await makeEmployee(hr, { branch_id: branch });

    // ── tool master: registration, duplicates, Asset Inventory link, roles ──
    const asset = await hr.post('/assets', { branch_id: branch, data: { asset_type: 'Other', tag: 'AST-900', serial_no: 'SN-200', model: 'Synthetic meter' } });
    assert.equal(asset.status, 201, JSON.stringify(asset.data));
    const tool = (body) => mgr.post('/tools-lab/tools', body);
    let r = await tool({ name: 'Digital Multimeter', tool_id: 'tl-001', category: 'Multimeter', brand: 'SynthBrand', model: 'M1', serial_no: 'SN-100', purchase_date: '2025-01-10',
      purchase_value: 10000, current_value: 8000, calibration_required: true, calibration_due: '2026-06-01', condition: 'Good', location: 'Rack A' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const t1 = r.data;
    assert.equal(t1.tool_id, 'TL-001'); assert.equal(t1.status, 'available'); assert.equal(t1.branch_id, branch); assert.equal(t1.make, 'SynthBrand M1');
    assert.equal((await tool({ name: 'Copy', tool_id: 'TL-001' })).status, 400, 'duplicate Tool ID');
    r = await tool({ name: 'Copy', tool_id: 'TL-009', serial_no: 'sn-100' });
    assert.equal(r.status, 400); assert.match(r.data.error, /Serial number/);
    assert.equal((await mgr.post('/lab-tools', { data: { name: 'Generic copy', tool_id: 'tl-001' } })).status, 400, 'the generic form applies the same duplicate check');
    assert.equal((await tool({ name: 'Odd', tool_id: 'TL-010', category: 'Not a category' })).status, 400);
    r = await tool({ name: 'Insulation Tester', tool_id: 'TL-002', category: 'Insulation Tester', serial_no: 'sn-200', purchase_value: 20000, current_value: 15000, next_maintenance: '2025-12-12' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const t2 = r.data;
    assert.equal(t2.asset_id, asset.data.id, 'existing asset with the same serial is linked'); assert.equal(r.data.linked_asset, 'AST-900');
    assert.equal((await hr.get('/assets')).data.filter((a) => a.data.serial_no === 'SN-200').length, 1, 'no duplicate asset created');
    const t3 = (await tool({ name: 'Earth Tester', tool_id: 'TL-003', calibration_required: true, calibration_due: '2025-11-01', purchase_value: 5000 })).data;
    const far = (await admin.post('/tools-lab/tools', { name: 'Clamp Meter', tool_id: 'TL-004', branch_id: other })).data;
    assert.equal((await mgr.get(`/tools-lab/tools/${far.id}`)).status, 404, 'another branch’s tool is invisible to the manager');
    assert.equal((await hr.post('/tools-lab/tools', { name: 'HR tool', tool_id: 'TL-050' })).status, 403, 'HR is read-only');
    assert.equal((await emp.post('/tools-lab/tools', { name: 'Emp tool', tool_id: 'TL-051' })).status, 403, 'employees cannot register tools');
    assert.equal((await hr.get('/tools-lab/tools')).data.total, 4);
    assert.equal((await hr.put(`/tools-lab/tools/${t1.id}`, { location: 'Rack B' })).status, 403);
    r = await mgr.put(`/tools-lab/tools/${t1.id}`, { location: 'Rack B', calibration_due: '2026-07-01' });
    assert.equal(r.status, 400, 'a manual calibration date change needs a reason');
    r = await mgr.put(`/tools-lab/tools/${t1.id}`, { location: 'Rack B' });
    assert.equal(r.status, 200); assert.equal(r.data.location, 'Rack B');
    assert.equal((await emp.get('/tools-lab/valuation')).status, 403);

    // categories are managed, and a category in use cannot be removed
    const cats = (await mgr.get('/tools-lab/categories')).data;
    assert.equal((await mgr.put('/tools-lab/categories', { categories: cats.filter((c) => c !== 'Multimeter') })).status, 400);
    r = await mgr.put('/tools-lab/categories', { categories: [...cats, 'Thermal Imager'] });
    assert.equal(r.status, 200); assert.ok(r.data.includes('Thermal Imager'));

    // ── custody: issue, unavailable / overdue blocked, acknowledgement by the custodian only ──
    r = await mgr.post(`/tools-lab/tools/${t1.id}/issue`, { employee_id: empMe.employee_id, site: 'Synthetic substation', expected_return: '2025-12-20' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const c1 = r.data.custody_id;
    assert.equal(r.data.tool.status, 'issued');
    assert.equal((await mgr.post(`/tools-lab/tools/${t1.id}/issue`, { employee_id: e2.id })).status, 409, 'an issued tool cannot be issued again');
    r = await mgr.post(`/tools-lab/tools/${t3.id}/issue`, { employee_id: e2.id });
    assert.equal(r.status, 400); assert.match(r.data.error, /Calibration/i);
    assert.equal((await mgr.post(`/tools-lab/custody/${c1}/acknowledge`, { name: mgrMe.name })).status, 403, 'only the custodian acknowledges');
    assert.equal((await emp.post(`/tools-lab/custody/${c1}/acknowledge`, { name: 'Someone Else' })).status, 400);
    r = await emp.post(`/tools-lab/custody/${c1}/acknowledge`, { name: empMe.name });
    assert.equal(r.status, 200); assert.ok(r.data.acknowledged_at);
    const mine = (await emp.get('/tools-lab/tools')).data;
    assert.deepEqual(mine.rows.map((t) => t.tool_id), ['TL-001'], 'an employee sees only tools in their custody');
    assert.equal(mine.rows[0].purchase_value, undefined, 'employees do not see tool values');

    // ── tool gate pass through the existing Staff Movement & Gate Pass workflow ──
    const pass = (c, tools) => c.post('/tools-lab/gate-passes', { tools, destination: 'Synthetic site', date: '2025-12-10', expected_out: '11:00', expected_return: '17:00', purpose: 'Testing at site' });
    r = await pass(emp, [{ tool_id: t2.id }]);
    assert.equal(r.status, 400); assert.match(r.data.error, /not in .* custody/);
    r = await pass(emp, [{ tool_id: t1.id, quantity: 1 }]);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const gp = r.data;
    assert.match(gp.pass_no, /^GP-20251210-\d{4}$/);
    assert.equal((await pass(emp, [{ tool_id: t1.id }])).status, 400, 'a tool can be on one open pass only');
    const gpRec = (await mgr.get(`/gate-passes/${gp.id}`)).data;
    assert.equal(gpRec.data.visit_type, 'Tool Movement'); assert.equal(gpRec.data.tools_summary, 'TL-001');
    const tr = (c, action, data = {}) => c.post(`/gate-passes/${gp.id}/transition`, { action, data });
    assert.equal((await tr(mgr, 'approve')).status, 200);
    assert.equal((await tr(emp, 'depart')).status, 200);
    assert.equal((await mgr.post(`/tools-lab/custody/${c1}/transfer`, { employee_id: e2.id })).status, 400, 'custody cannot change while the tool is out on a pass');
    assert.equal((await tr(emp, 'return')).status, 200);
    r = await tr(mgr, 'verify', { decision_remarks: 'Security checked TL-001' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const passes = (await mgr.get('/tools-lab/gate-passes')).data.rows;
    const listed = passes.find((p) => p.id === gp.id);
    assert.equal(listed.status, 'verified'); assert.ok(listed.verified_by && listed.out_at && listed.returned_at);
    assert.equal((await emp.get('/tools-lab/gate-passes')).data.rows.length, 1);

    // ── transfer keeps history, then return with condition ──
    r = await mgr.post(`/tools-lab/custody/${c1}/transfer`, { employee_id: e2.id, expected_return: '2025-12-24', remarks: 'Shift change' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const c2 = r.data.custody_id;
    let det = (await mgr.get(`/tools-lab/tools/${t1.id}`)).data;
    assert.equal(det.custody.length, 2);
    assert.equal(det.custody.find((c) => c.id === c1).status, 'transferred');
    assert.equal(det.custody.find((c) => c.id === c1).transferred_to, e2.id);
    assert.equal(det.custody.find((c) => c.id === c2).status, 'active');
    assert.equal(det.tool.custodian.id, e2.id);
    assert.equal(det.gate_passes.length, 1);
    assert.equal((await mgr.post(`/tools-lab/custody/${c2}/return`, { condition: 'Broken-ish' })).status, 400);
    r = await mgr.post(`/tools-lab/custody/${c2}/return`, { condition: 'Needs calibration', remarks: 'Reading drift' });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'under_calibration');
    det = (await mgr.get(`/tools-lab/tools/${t1.id}`)).data;
    assert.equal(det.custody.find((c) => c.id === c2).return_condition, 'Needs calibration');
    assert.equal(det.tool.custodian, null);
    assert.ok(det.history.some((h) => h.action === 'Custody transferred') && det.history.some((h) => h.action === 'Returned to store'));
    assert.equal((await mgr.get('/tools-lab/custody?status=all')).data.total, 2);

    // ── calibration: overdue alert, certificate upload / download, passing calibration clears the block ──
    let sum = (await mgr.get('/tools-lab/summary')).data;
    assert.ok(sum.alerts.calibration_overdue.some((t) => t.tool_id === 'TL-003'));
    assert.ok(sum.alerts.maintenance_due.some((t) => t.tool_id === 'TL-002'), 'maintenance due within 7 days');
    r = await mgr.post('/lab-calibrations', { branch_id: branch, data: { tool_id: t3.id, certificate_no: 'CAL/SYN/0001', agency: 'Synthetic Cal Lab', calibrated_on: '2025-12-09', due_on: '2026-12-09', result: 'Pass', certificate_expiry: '2026-12-09' } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const cal = r.data;
    assert.equal((await mgr.get(`/tools-lab/tools/${t3.id}`)).data.tool.calibration_due, '2026-12-09');
    assert.equal((await mgr.post(`/tools-lab/calibrations/${cal.id}/certificate`, { data_url: 'data:text/plain;base64,aGk=' })).status, 400);
    assert.equal((await hr.post(`/tools-lab/calibrations/${cal.id}/certificate`, { data_url: PDF })).status, 403);
    r = await mgr.post(`/tools-lab/calibrations/${cal.id}/certificate`, { data_url: PDF, name: 'cal-0001.pdf' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const dl = await fetch(`${srv.base}/api/v1/tools-lab/calibrations/${cal.id}/certificate`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(dl.status, 200); assert.equal(dl.headers.get('content-type'), 'application/pdf');
    assert.match(Buffer.from(await dl.arrayBuffer()).toString(), /synthetic calibration certificate/);
    assert.equal((await emp.get(`/tools-lab/calibrations/${cal.id}/certificate`)).status, 404, 'employee cannot open certificates of tools they do not hold');
    sum = (await mgr.get('/tools-lab/summary')).data;
    assert.ok(!sum.alerts.calibration_overdue.some((t) => t.tool_id === 'TL-003'));
    const calRow = (await mgr.get('/tools-lab/calibrations')).data.rows.find((c) => c.id === cal.id);
    assert.equal(calRow.certificate_file.name, 'cal-0001.pdf');

    // a failed calibration blocks issue even when the due date is in the future
    await mgr.post('/lab-calibrations', { branch_id: branch, data: { tool_id: t3.id, certificate_no: 'CAL/SYN/0002', calibrated_on: '2025-12-10', due_on: '2026-12-10', result: 'Fail' } });
    r = await mgr.post(`/tools-lab/tools/${t3.id}/issue`, { employee_id: e2.id });
    assert.equal(r.status, 400); assert.match(r.data.error, /failed/);

    // ── maintenance: open repair alert, closing it ──
    r = await mgr.post('/lab-maintenance', { branch_id: branch, data: { tool_id: t2.id, date: '2025-12-10', type: 'Repair', description: 'Probe lead replaced', repair_status: 'Open', cost: 450 } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const rep = r.data;
    sum = (await mgr.get('/tools-lab/summary')).data;
    assert.ok(sum.alerts.repair_pending.some((x) => x.id === rep.id));
    assert.equal((await mgr.post(`/tools-lab/maintenance/${rep.id}/close`, {})).status, 400);
    r = await mgr.post(`/tools-lab/maintenance/${rep.id}/close`, { condition_after: 'Good', cost: 500 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await mgr.get('/tools-lab/summary')).data.alerts.repair_pending.length, 0);

    // ── physical audit: missing and damaged ──
    r = await mgr.post('/tools-lab/audits', { audit_date: '2025-12-10', items: [{ tool_id: t2.id, result: 'missing' }, { tool_id: t3.id, result: 'damaged' }] });
    assert.equal(r.status, 400, 'damage needs a description');
    assert.equal((await mgr.post('/tools-lab/audits', { items: [{ tool_id: far.id, result: 'found' }] })).status, 404, 'cannot audit another branch’s tool');
    r = await mgr.post('/tools-lab/audits', { audit_date: '2025-12-10', remarks: 'Quarterly verification', items: [{ tool_id: t2.id, result: 'missing' }, { tool_id: t3.id, result: 'damaged', remarks: 'Cracked casing' }, { tool_id: t1.id, result: 'found', condition: 'Good' }] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(r.data.summary, { audited: 3, found: 1, missing: 1, damaged: 1 });
    assert.equal((await mgr.get(`/tools-lab/tools/${t2.id}`)).data.tool.status, 'missing');
    assert.equal((await mgr.get(`/tools-lab/tools/${t3.id}`)).data.tool.status, 'damaged');
    assert.equal((await mgr.get(`/tools-lab/tools/${t2.id}`)).data.audits.length, 1);
    assert.equal((await hr.get('/tools-lab/audits')).data.total, 1);
    assert.equal((await emp.get('/tools-lab/audits')).status, 403);
    assert.equal((await mgr.post(`/lab-tools/${t2.id}/transition`, { action: 'found', data: { decision_remarks: 'Found in van' } })).status, 200);

    // ── valuation and depreciation (only when configured) ──
    let val = (await fin.get('/tools-lab/valuation')).data;
    assert.equal(val.totals.purchase_value, 35000); assert.equal(val.totals.current_value, 23000);
    assert.equal(val.depreciation, null); assert.equal(val.totals.book_value, null);
    assert.equal((await mgr.put('/tools-lab/settings/depreciation', { rate_pct: 10 })).status, 403);
    assert.equal((await fin.put('/tools-lab/settings/depreciation', { rate_pct: 10 })).status, 200);
    val = (await fin.get('/tools-lab/valuation')).data;
    assert.ok(val.totals.book_value > 0 && val.totals.book_value < val.totals.purchase_value);

    // ── exports ──
    const csv = await fetch(`${srv.base}/api/v1/tools-lab/export/inventory`, { headers: { authorization: 'Bearer ' + hr.token } });
    assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /text\/csv/);
    const text = await csv.text();
    assert.match(text, /TL-001/); assert.match(text, /AST-900/);
    for (const k of ['custody', 'calibration', 'valuation', 'audits']) assert.equal((await fetch(`${srv.base}/api/v1/tools-lab/export/${k}`, { headers: { authorization: 'Bearer ' + fin.token } })).status, 200, k);
    assert.equal((await emp.get('/tools-lab/export/inventory')).status, 403);

    // ── the earlier generic issue / return actions keep custody history in step ──
    r = await mgr.post(`/lab-tools/${t2.id}/transition`, { action: 'issue', employee_id: e2.id, data: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    det = (await mgr.get(`/tools-lab/tools/${t2.id}`)).data;
    assert.equal(det.custody.filter((c) => c.status === 'active').length, 1);
    r = await mgr.post(`/lab-tools/${t2.id}/transition`, { action: 'return', data: { return_condition: 'Good' } });
    assert.equal(r.status, 200);
    det = (await mgr.get(`/tools-lab/tools/${t2.id}`)).data;
    assert.equal(det.custody[0].status, 'returned'); assert.equal(det.custody[0].return_condition, 'Good');
  } finally { await srv.clean(); }
});
