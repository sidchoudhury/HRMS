// Front Desk — Visitor Management in a real browser (Chromium via Playwright, production build, synthetic fixtures on a throwaway
// server): a branch receptionist registers a visitor, the host approves, the desk checks the visitor in from the Expected tab,
// the pass prints, check-out by typed pass number, deep links (?tab= / ?status=), evacuation list, and the masked security view.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
let srv, browser, admin, host, hostEmp, recepEmp, guardEmp;
const SHOTS = process.env.UA_SHOTS || null;
const shot = async (p, name) => { if (SHOTS) { await p.waitForTimeout(400); await p.screenshot({ path: `${SHOTS}/fd-visitors-${name}.png` }); } };

before(async () => {
  if (!pw) return;
  srv = await startServer();
  await srv.at('2027-03-10T09:30');
  admin = await srv.login('admin');
  const A = (await admin.get('/meta')).data.branches[0].id;
  hostEmp = await makeEmployee(admin, { name: 'Browser Host Person', role: 'employee', branch_id: A, department: 'Operations' });
  recepEmp = await makeEmployee(admin, { name: 'Browser Receptionist', role: 'employee', branch_id: A });
  guardEmp = await makeEmployee(admin, { name: 'Browser Guard', role: 'employee', branch_id: A });
  host = await loginNew(srv, hostEmp);
  const r = await loginNew(srv, recepEmp), g = await loginNew(srv, guardEmp);
  await admin.put(`/admin/users/${r.user.id}/access`, { front_desk: true, front_desk_branches: [A] });
  await admin.put(`/admin/users/${g.user.id}/access`, { front_desk: true, front_desk_branches: [A], front_desk_mode: 'security' });
  browser = await pw.chromium.launch();
});
after(async () => { await browser?.close(); await srv?.clean(); });

async function page(email, password) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(srv.base + '/login');
  await p.getByPlaceholder('you@zkcindia.com or EMP001').fill(email);
  await p.getByPlaceholder('••••••••').fill(password);
  await p.getByRole('button', { name: /^login$/i }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { p, ctx, errors };
}

test('receptionist: register → host approves → check in → print pass → check out by pass number → evacuation list', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page(recepEmp.email, 'Synthetic1234');
  await p.goto(srv.base + '/front-desk/visitors?tab=new');
  await p.getByTestId('fd-visitor-form').waitFor();
  await p.getByText(/are recorded for security/).waitFor();   // privacy notice shown at registration
  await p.getByPlaceholder('10-digit mobile').fill('9876501234');
  await p.getByLabel('Visitor name').fill('Synthetic Browser Visitor');
  await p.getByLabel('Company / organisation').fill('Synthetic Works');
  await p.getByLabel('Visitor category').selectOption('Vendor');
  // customer categories are not even offered
  assert.equal(await p.locator('option', { hasText: /customer|sales/i }).count(), 0);
  await p.getByLabel('Purpose of visit').fill('Equipment demo');
  await p.getByLabel('Person to meet').fill('Browser Host');
  await p.getByRole('option', { name: /Browser Host Person/ }).click();
  await p.getByText('Department: Operations').waitFor();
  await p.getByLabel('Accompanying persons').fill('2');
  await shot(p, 'new');
  await p.getByRole('button', { name: 'Register visitor' }).click();
  await p.getByRole('dialog').getByText('Awaiting approval').first().waitFor();
  const passNo = (await p.getByRole('dialog').getByRole('heading').textContent()).replace('Pass ', '').trim();
  assert.match(passNo, /^VIS-[A-Z0-9]+-2027-\d{5}$/);
  await shot(p, 'registered');
  await p.getByRole('button', { name: 'Register another' }).click();

  // the host approves from self-service
  const mine = (await host.get('/front-desk/my/visitors')).data;
  assert.equal((await host.post(`/front-desk/my/visitors/${mine[0].id}/decision`, { decision: 'approve' })).status, 200);

  // expected tab (deep link with status filter) → open → check in
  await p.goto(srv.base + '/front-desk/visitors?tab=expected&status=approved');
  await p.getByRole('button', { name: `Open ${passNo}` }).waitFor();
  await shot(p, 'expected');
  await p.getByRole('row', { name: new RegExp(passNo) }).getByRole('button', { name: 'Open', exact: true }).click();
  await p.getByRole('button', { name: 'Check in' }).click();
  await p.getByRole('button', { name: 'Confirm' }).click();
  await p.getByRole('dialog').getByText('Checked in').first().waitFor();
  // print pass opens a print window with the pass number and QR
  const [popup] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', { name: 'Print pass' }).click()]);
  await popup.waitForLoadState();
  assert.ok((await popup.content()).includes(passNo));
  assert.ok(await popup.locator('img[alt="QR"]').count() === 1);
  await popup.close();
  await p.keyboard.press('Escape');

  await p.goto(srv.base + '/front-desk/visitors?tab=inside');
  await p.getByRole('button', { name: `Open ${passNo}` }).waitFor();
  await p.getByText(/3 people incl\. accompanying/).waitFor();
  await shot(p, 'inside');
  const [evac] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', { name: 'Emergency evacuation list' }).click()]);
  await evac.waitForLoadState();
  assert.ok((await evac.content()).includes('Synthetic Browser Visitor'));
  await evac.close();

  await p.goto(srv.base + '/front-desk/visitors?tab=checkout');
  await p.getByLabel('Visitor pass').fill(passNo);
  await p.getByRole('button', { name: 'Verify' }).click();
  await p.getByTestId('fd-visitor-verify').getByText('Valid pass').waitFor();
  await shot(p, 'verify');
  await p.getByTestId('fd-visitor-verify').getByRole('button', { name: 'Check out' }).click();
  await p.getByRole('button', { name: 'Confirm' }).click();
  await p.getByText(/checked out ·/).waitFor();

  await p.goto(srv.base + '/front-desk/visitors?tab=register&status=checked_out');
  await p.getByRole('button', { name: `Open ${passNo}` }).waitFor();
  assert.equal(await p.getByLabel('Status filter').inputValue(), 'checked_out');
  await shot(p, 'register');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('security guard: no New Visitor tab, masked mobiles, no remarks', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page(guardEmp.email, 'Synthetic1234');
  await p.goto(srv.base + '/front-desk/visitors?tab=new');
  await p.getByTestId('fd-visitors').waitFor();
  assert.equal(await p.getByRole('tab', { name: 'New Visitor' }).count(), 0);
  await p.getByRole('tab', { name: 'Visitor Register' }).click();
  await p.getByRole('cell', { name: /Synthetic Browser Visitor/ }).waitFor();
  assert.equal(await p.getByText('9876501234').count(), 0, 'full mobile never shown to security');
  await p.getByText(/••••••1234/).first().waitFor();
  await shot(p, 'security');
  assert.deepEqual(errors, []);
  await ctx.close();
});
