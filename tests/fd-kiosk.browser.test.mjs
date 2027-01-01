// Front Desk attendance kiosk in a real browser (Chromium via Playwright, production build, synthetic fixtures on a
// throwaway server): a changed Employee ID clears the selection even while a lookup is in flight, success is shown only
// after the server replies, the camera-denied path offers the selfie exception, and the full-screen kiosk resets itself
// after inactivity and exits only with the operator's password.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
let srv, browser, admin, operator, t1, t2;
const PW = 'Synthetic1234';
const SHOTS = process.env.UA_SHOTS || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  if (!pw) return;
  srv = await startServer();
  await srv.at('2026-03-10T09:50');
  admin = await srv.login('admin');
  const A = (await admin.get('/meta')).data.branches[0].id;
  const op = await makeEmployee(admin, { name: 'Kiosk Browser Operator', role: 'employee', branch_id: A });
  operator = await loginNew(srv, op, PW);
  assert.equal((await admin.put(`/admin/users/${operator.user.id}/access`, { front_desk: true, front_desk_branches: [A] })).status, 200);
  t1 = await makeEmployee(admin, { name: 'Kiosk Browser One', role: 'employee', branch_id: A });
  t2 = await makeEmployee(admin, { name: 'Kiosk Browser Two', role: 'employee', branch_id: A });
  const hr = await srv.login('hr');
  assert.equal((await hr.put('/settings/attendance-photo', { policy: { mode: 'mandatory', punch_in: true, punch_out: true, allow_exception: true, retention_days: 365, branches: {}, categories: {} } })).status, 200);
  assert.equal((await admin.put('/front-desk/settings', { kiosk: { inactivity_seconds: 5, success_reset_seconds: 30, sound: false } })).status, 200);
  browser = await pw.chromium.launch();
});
after(async () => { await browser?.close(); await srv?.clean(); });

async function page() {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  // the camera is refused, as when a kiosk browser has no camera permission
  await ctx.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(srv.base + '/login');
  await p.getByPlaceholder('you@zkcindia.com or EMP001').fill(operator.user.email);
  await p.getByPlaceholder('••••••••').fill(PW);
  await p.getByRole('button', { name: /^login$/i }).click();
  await p.getByRole('link', { name: 'Employee Attendance Kiosk' }).click();
  await p.getByRole('heading', { name: 'Employee Attendance Kiosk' }).waitFor();
  return { p, ctx, errors };
}

test('changing the Employee ID before a lookup finishes clears the selection; the stale answer is ignored', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page();
  // hold the first lookup on the wire
  await p.route('**/attendance/kiosk/lookup**', async (route) => {
    if (route.request().url().includes(encodeURIComponent(t1.code)) || route.request().url().includes(t1.code)) await sleep(1500);
    await route.continue();
  });
  const id = p.getByLabel('Employee ID', { exact: true });
  await id.fill(t1.code);
  await p.getByRole('button', { name: 'Find' }).click();
  await p.getByText('Looking up…').waitFor();
  await id.fill(t2.code);                       // the person corrects the ID while the first lookup is still running
  await sleep(2200);                            // the stale answer for t1 has arrived by now
  assert.equal(await p.getByTestId('kiosk-employee').count(), 0, 'nothing selected after the ID changed');
  assert.equal(await p.getByText('Kiosk Browser One').count(), 0, 'stale employee never shown');
  await p.getByRole('button', { name: 'Find' }).click();
  await p.getByTestId('kiosk-employee').getByText('Kiosk Browser Two').waitFor();
  // editing the ID again clears the confirmed employee at once
  await id.fill(t2.code + '9');
  assert.equal(await p.getByTestId('kiosk-employee').count(), 0);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/kiosk-operator.png` });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('camera refused → selfie exception flow; success is shown only after the server confirms the punch', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page();
  let release;
  const held = new Promise((r) => { release = r; });
  await p.route('**/api/v1/attendance/kiosk', async (route) => { if (route.request().method() === 'POST') await held; await route.continue(); });
  await p.getByLabel('Employee ID', { exact: true }).fill(t2.code);
  await p.getByRole('button', { name: 'Find' }).click();
  await p.getByTestId('kiosk-employee').getByText('Kiosk Browser Two').waitFor();
  await p.getByRole('button', { name: 'Confirm Punch In' }).click();
  await p.getByText("Can't take a photo? Continue with a reason.").waitFor();
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/kiosk-camera-exception.png` });
  await p.getByLabel('Reason').fill('Synthetic: camera permission refused on kiosk');
  await p.getByRole('button', { name: 'Continue without photo' }).click();
  await sleep(800);
  assert.equal(await p.getByTestId('kiosk-success').count(), 0, 'no success before the server replies');
  const before = (await admin.get(`/attendance?from=2026-03-10&to=2026-03-10&employee_id=${t2.id}`)).data;
  assert.equal(before.length, 0, 'nothing recorded yet');
  release();
  await p.getByTestId('kiosk-success').waitFor();
  await p.getByTestId('kiosk-success').getByText('Punched in').waitFor();
  await p.getByTestId('kiosk-success').getByText('Kiosk Browser Two').waitFor();
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/kiosk-success.png` });
  const rec = (await admin.get(`/attendance?from=2026-03-10&to=2026-03-10&employee_id=${t2.id}`)).data;
  assert.equal(rec.length, 1);
  assert.equal(rec[0].source, 'kiosk');
  assert.equal(rec[0].photo_status, 'exception', 'mandatory selfie policy kept: recorded as an exception for review');
  // a refused punch shows the error screen, never success
  await p.getByRole('button', { name: 'Back to employee search' }).click();
  await p.unroute('**/api/v1/attendance/kiosk');
  await p.getByLabel('Employee ID', { exact: true }).fill(t2.code);
  await p.getByRole('button', { name: 'Find' }).click();
  await p.getByRole('button', { name: 'Confirm Punch Out' }).waitFor();
  await admin.put('/front-desk/settings', { modules: { kiosk: false } });
  await p.getByRole('button', { name: 'Confirm Punch Out' }).click();
  await p.getByLabel('Reason').fill('Synthetic: camera refused');
  await p.getByRole('button', { name: 'Continue without photo' }).click();
  await p.getByTestId('kiosk-error').getByText(/switched off/).waitFor();
  assert.equal(await p.getByTestId('kiosk-success').count(), 0);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/kiosk-error.png` });
  await admin.put('/front-desk/settings', { modules: { kiosk: true } });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('full-screen kiosk: online indicator, inactivity reset, exit only with the operator password', { skip: !pw && 'playwright not installed' }, async () => {
  const { p, ctx, errors } = await page();
  await p.getByRole('button', { name: 'Open full-screen kiosk' }).click();
  await p.getByTestId('kiosk-screen').waitFor();
  await p.getByTestId('kiosk-network').getByText('Online').waitFor();
  const id = p.getByLabel('Employee ID', { exact: true });
  await id.fill(t1.code);
  await p.getByRole('button', { name: 'Find' }).click();
  await p.getByTestId('kiosk-employee').getByText('Kiosk Browser One').waitFor();
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/kiosk-screen.png` });
  // no touch for the configured 5 seconds → back to an empty search
  await p.getByTestId('kiosk-employee').waitFor({ state: 'detached', timeout: 9000 });
  assert.equal(await id.inputValue(), '');
  // exit needs the operator's password (no exit PIN set)
  await p.getByRole('button', { name: 'Exit kiosk' }).click();
  await p.getByLabel('Password', { exact: true }).fill('not-the-password');
  await p.getByRole('button', { name: 'Exit', exact: true }).click();
  await p.getByText('Wrong password.').waitFor();
  assert.ok(p.url().endsWith('/kiosk/screen'));
  await p.getByLabel('Password', { exact: true }).fill(PW);
  await p.getByRole('button', { name: 'Exit', exact: true }).click();
  await p.getByRole('heading', { name: 'Employee Attendance Kiosk' }).waitFor();
  assert.ok(p.url().endsWith('/kiosk'));
  assert.deepEqual(errors, []);
  await ctx.close();
});
