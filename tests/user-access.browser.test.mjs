// User & Access Management in a real browser (Chromium via Playwright, production build, synthetic fixtures on a throwaway
// server): admin page, one-time temporary password, forced first sign-in change with working sign-out, access preview and
// Front Desk kiosk opt-in used end to end by an Employee-profile operator, and the page hidden from non-administrators.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
let srv, browser, admin, operator, target, meta;
const SHOTS = process.env.UA_SHOTS || null;
before(async () => {
  if (!pw) return;
  srv = await startServer();
  await srv.at('2026-03-10T09:30');
  admin = await srv.login('admin');
  meta = (await admin.get('/meta')).data;
  const A = meta.branches[0].id;
  const op = await makeEmployee(admin, { name: 'Browser Front Desk', role: 'employee', branch_id: A });
  operator = { ...op, client: await loginNew(srv, op) };
  target = await makeEmployee(admin, { name: 'Browser Kiosk Visitor', role: 'employee', branch_id: A });
  await loginNew(srv, target);
  browser = await pw.chromium.launch();
});
after(async () => { await browser?.close(); await srv?.clean(); });

async function page(email, password) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto(srv.base + '/login');
  await p.getByPlaceholder('you@zkcindia.com or EMP001').fill(email);
  await p.getByPlaceholder('••••••••').fill(password);
  await p.getByRole('button', { name: /^login$/i }).click();
  return { p, ctx, errors };
}

test('administrator: sidebar page, search, reset password shown once, forced change with sign-out, Front Desk opt-in with preview', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page('admin@zkcindia.com', 'Admin@123');
  await p.getByRole('link', { name: 'User & Access Management' }).click();
  await p.getByRole('heading', { name: 'User & Access Management' }).waitFor();
  await p.getByLabel('Search staff').fill('Browser Kiosk');
  await p.getByRole('cell', { name: /Browser Kiosk Visitor/ }).waitFor();
  assert.equal(await p.getByRole('cell', { name: /Arjun|admin@zkcindia/i }).count(), 0, 'own account not listed');

  // reset password → one-time display
  await p.getByRole('row', { name: /Browser Kiosk Visitor/ }).getByRole('button', { name: 'Manage' }).click();
  await p.getByRole('button', { name: 'Reset password' }).click();
  const temp = (await p.getByTestId('temp-password').textContent()).trim();
  assert.match(temp, /\S{8,}/);
  if (SHOTS) { await p.waitForTimeout(500); await p.screenshot({ path: `${SHOTS}/ua-temp-password.png` }); }
  await p.getByRole('button', { name: 'I have given it to the employee' }).click();
  await p.getByTestId('temp-password').waitFor({ state: 'detached' });   // gone after closing, never shown again

  // the employee signs in with it: only the change screen, sign-out works, then change works
  const v = await page(target.email, temp);
  await v.p.getByRole('heading', { name: 'Change your temporary password' }).waitFor();
  assert.equal(await v.p.getByRole('link', { name: /Dashboard/ }).count(), 0, 'no app behind the change screen');
  await v.p.goto(srv.base + '/attendance');
  await v.p.getByRole('heading', { name: 'Change your temporary password' }).waitFor();
  if (SHOTS) await v.p.screenshot({ path: `${SHOTS}/ua-forced-change.png` });
  await v.p.getByRole('button', { name: 'Sign out' }).click();
  await v.p.waitForURL((u) => u.pathname.startsWith('/login'));
  await v.p.getByPlaceholder('you@zkcindia.com or EMP001').fill(target.email);
  await v.p.getByPlaceholder('••••••••').fill(temp);
  await v.p.getByRole('button', { name: /^login$/i }).click();
  await v.p.getByLabel('Temporary password', { exact: true }).fill(temp);
  await v.p.getByLabel('New password', { exact: true }).fill('Browser1234');
  await v.p.getByLabel('Confirm new password', { exact: true }).fill('Browser1234');
  await v.p.getByRole('button', { name: 'Change password' }).click();
  await v.p.getByRole('heading', { name: 'Change your temporary password' }).waitFor({ state: 'detached' });
  await v.p.getByRole('link', { name: 'Employee Dashboard' }).first().waitFor();
  assert.deepEqual(v.errors, []);
  await v.ctx.close();

  // Front Desk opt-in for the operator: preview first, then save
  await p.getByLabel('Search staff').fill('Browser Front Desk');
  await p.getByRole('row', { name: /Browser Front Desk/ }).getByRole('button', { name: 'Manage' }).click();
  await p.getByLabel('Front Desk operator').check();
  assert.ok(await p.getByRole('button', { name: 'Save access' }).isDisabled(), 'save needs a preview first');
  await p.getByRole('button', { name: 'Preview effective permissions' }).click();
  await p.getByTestId('access-preview').getByText(/Employee Attendance Kiosk.*\+ view, create/).waitFor();
  await p.getByTestId('access-preview').getByText(/does not add attendance approval/).waitFor();
  if (SHOTS) { await p.waitForTimeout(300); await p.screenshot({ path: `${SHOTS}/ua-preview.png` }); }
  await p.getByRole('button', { name: 'Save access' }).click();
  await p.getByRole('row', { name: /Browser Front Desk/ }).getByText('Front Desk', { exact: true }).waitFor();
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ua-staff.png` });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Front Desk operator (Employee profile) uses the kiosk for a colleague in the granted branch', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page(operator.email, 'Synthetic1234');
  await p.getByRole('link', { name: 'Employee Attendance Kiosk' }).click();
  await p.getByRole('heading', { name: 'Employee Attendance Kiosk' }).waitFor();
  const code = (await admin.get(`/employees/${target.id}`)).data.code;
  await p.getByLabel('Employee ID', { exact: true }).fill(code);
  await p.getByRole('button', { name: 'Find' }).click();
  await p.getByText('Browser Kiosk Visitor').first().waitFor();
  await p.getByRole('button', { name: /Confirm Punch (In|Out)/ }).waitFor();
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ua-kiosk.png` });
  assert.equal(await p.getByRole('link', { name: 'Employees Directory' }).count(), 0, 'no other modules gained');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the page is hidden from non-administrators and refused on direct navigation', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx } = await page('hr@zkcindia.com', 'HR@123');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.getByRole('link', { name: 'HR Dashboard' }).first().waitFor();
  assert.equal(await p.getByRole('link', { name: 'User & Access Management' }).count(), 0);
  await p.goto(srv.base + '/user-access');
  await p.getByText('Access restricted').waitFor();
  await ctx.close();
});
