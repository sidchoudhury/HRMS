// Front Desk operations in the browser: interview check-in, gate pass verification with exit recording, and the material
// register (inward entry, outward approval, partial return, pending returns). Synthetic fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }

async function login(p, base, email, password) {
  await p.goto(base + '/login');
  await p.getByPlaceholder('you@zkcindia.com or EMP001').fill(email);
  await p.getByPlaceholder('••••••••').fill(password);
  await p.getByRole('button', { name: /^login$/i }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
}

test('browser: interview check-in, gate pass exit, material register', { skip: !pw && 'playwright not installed' }, async (t) => {
  const srv = await startServer();
  t.after(() => srv.clean());
  await srv.at('2026-03-10T09:30');
  const admin = await srv.login('admin'), hr = await srv.login('hr'), mgr = await srv.login('manager'), emp = await srv.login('employee');
  const empId = emp.user.employee_id;
  const B = (await hr.get(`/employees/${empId}`)).data.branch_id;
  const job = (await hr.post('/job-openings', { branch_id: B, data: { title: 'Synthetic Site Engineer', department: 'Projects', openings: 1 } })).data;
  const cand = (await hr.post('/candidates', { branch_id: B, data: { name: 'Divya Synthetic', job_id: job.id, phone: '9876500044', expected_ctc: 39000 } })).data;
  await hr.post(`/recruitment/candidates/${cand.id}/interviews`, { round: 'technical', date: '2026-03-10', time: '10:30', interviewer: 'External Panel' });
  const gp = (await emp.post('/gate-passes', { data: { visit_type: 'Customer Visit', destination: 'Synthetic Bank', date: '2026-03-10', expected_out: '10:00', expected_return: '12:00', purpose: 'Synthetic errand', movement_category: 'Bank work' } })).data;
  assert.equal((await mgr.post(`/gate-passes/${gp.id}/transition`, { action: 'approve', data: {} })).status, 200);
  const passNo = (await hr.get(`/gate-passes/${gp.id}`)).data.data.pass_no;
  const out = (await admin.post('/front-desk/materials', { branch_id: B, direction: 'out', description: 'Synthetic insulation tester', category: 'Tools & equipment', quantity: 4, unit: 'Nos', responsible_employee_id: empId, returnable: true, expected_return: '2026-03-12', purpose: 'Site testing' })).data;
  assert.equal(out.status, 'pending_approval');

  const browser = await pw.chromium.launch();
  t.after(async () => {
    if (process.env.UA_SHOTS) { let i = 0; for (const pg of browser.contexts().flatMap((c) => c.pages())) await pg.screenshot({ path: `${process.env.UA_SHOTS}/fd-ops-last-${i++}.png` }).catch(() => {}); }
    await browser.close();
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const p = await ctx.newPage();
  ctx.on('page', (pg) => { if (pg !== p) pg.close().catch(() => {}); }); // printable passes open in a pop-up
  const errors = []; p.on('pageerror', (x) => errors.push(x.message));
  const shot = (n) => (process.env.UA_SHOTS ? p.screenshot({ path: `${process.env.UA_SHOTS}/fd-ops-${n}.png`, fullPage: true }) : null);
  await login(p, srv.base, 'hr@zkcindia.com', 'HR@123');

  // interviews: arrival with confirmation, no confidential fields on screen
  await p.goto(srv.base + '/front-desk/interviews');
  const row = p.getByRole('row', { name: /Divya Synthetic/ });
  await row.waitFor();
  await row.getByText('Synthetic Site Engineer').waitFor();
  assert.equal(await p.getByText('9876500044').count(), 0);
  assert.equal(await p.getByText('39000').count(), 0);
  await row.getByRole('button', { name: 'Mark arrived' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await p.getByRole('dialog').waitFor({ state: 'detached' });
  await row.getByText('Arrived', { exact: true }).waitFor();
  await row.getByText(/Pass VIS-/).waitFor();
  await shot('interviews');
  await p.goto(srv.base + '/front-desk/interviews?status=waiting');
  await p.getByRole('row', { name: /Divya Synthetic/ }).waitFor();

  // movement: verify by pass number, record exit, see the employee outside
  await p.goto(srv.base + '/front-desk/movement?tab=verify');
  await p.getByLabel('Gate pass number').fill(passNo);
  await p.getByRole('button', { name: 'Verify' }).click();
  const card = p.getByTestId('pass-card');
  await card.getByText('Amit Behera').waitFor();
  await card.getByText('Bank work').waitFor();
  await card.getByRole('button', { name: 'Record exit' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await p.getByRole('dialog').waitFor({ state: 'detached' });
  await card.getByText('Out', { exact: true }).waitFor();
  await shot('movement-verify');
  await p.getByRole('tab', { name: /Currently outside/ }).click();
  await p.getByRole('row', { name: /Amit Behera/ }).waitFor();
  assert.match(p.url(), /tab=outside/);
  await shot('movement-outside');

  // materials: inward entry from the form
  await p.goto(srv.base + '/front-desk/materials?tab=inward');
  await p.getByRole('button', { name: 'Inward' }).click();
  const form = p.getByRole('dialog', { name: 'Record material inward' });
  await form.getByLabel('Material description').fill('Synthetic cable drum');
  await form.getByLabel('Quantity').fill('2');
  await form.getByLabel('Received from / vendor').fill('Synthetic Traders');
  await form.getByRole('button', { name: 'Save & print pass' }).click();
  await form.waitFor({ state: 'detached' });
  await p.getByRole('row', { name: /Synthetic cable drum/ }).waitFor();
  await shot('materials-inward');

  // outward: approve (created by admin, approved by HR), then a partial return
  await p.goto(srv.base + '/front-desk/materials?tab=outward&status=pending_approval');
  await p.getByRole('row', { name: /Synthetic insulation tester/ }).click();
  let dlg = p.getByRole('dialog', { name: new RegExp(out.pass_no) });
  await dlg.getByRole('button', { name: 'Approve' }).click();
  await p.getByRole('dialog', { name: 'Approve outward pass' }).getByRole('button', { name: 'Confirm' }).click();
  await dlg.getByText('Out (returnable)').waitFor();
  await dlg.getByRole('button', { name: 'Record return' }).click();
  const ret = p.getByRole('dialog', { name: 'Record return' });
  await ret.getByLabel('Quantity returned').fill('1');
  await ret.getByRole('button', { name: 'Confirm' }).click();
  await dlg.getByText('Partially returned').waitFor();
  await dlg.getByText('Outstanding 3 Nos').waitFor();
  await shot('materials-detail');
  await p.keyboard.press('Escape');
  await p.goto(srv.base + '/front-desk/materials?tab=pending');
  await p.getByRole('row', { name: /Synthetic insulation tester/ }).waitFor();
  await shot('materials-pending');

  // responsive check on a phone width
  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(srv.base + '/front-desk/movement?tab=outside');
  await p.getByRole('row', { name: /Amit Behera/ }).waitFor();
  await shot('movement-mobile');
  assert.deepEqual(errors, []);
});
