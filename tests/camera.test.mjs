// Camera flows in a real browser. Chromium's fake camera (--use-fake-device-for-media-stream) supplies a synthetic
// video feed, so these are SIMULATED camera tests: they prove the screens, permissions handling and server linkage,
// not behaviour on a physical Android phone or iPhone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { startServer } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
let srv, browser, hr;
const skip = !pw && 'playwright not installed';
before(async () => {
  if (!pw) return;
  srv = await startServer();
  await srv.at('2026-04-06T09:10');
  browser = await pw.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  hr = await srv.login('hr');
  const r = await hr.put('/settings/attendance-photo', { policy: { mode: 'mandatory', punch_in: true, punch_out: true, allow_exception: true, retention_days: 3650, branches: {}, categories: {} } });
  assert.equal(r.status, 200);
});
after(async () => { await browser?.close(); await srv?.clean(); });

async function open(who, pass, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, permissions: ['camera', 'geolocation'], geolocation: { latitude: 20.2961, longitude: 85.8245, accuracy: 20 }, ...opts });
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);   // these run next to the load test; a slow first render is not a failure
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(srv.base + '/login');
  await page.getByPlaceholder('you@zkcindia.com or EMP001').fill(who);
  await page.getByPlaceholder('••••••••').fill(pass);
  await page.getByRole('button', { name: /^login$/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  return { ctx, page, errors };
}

test('desktop: punch in with a live selfie (simulated camera) and see it recorded', { skip }, async () => {
  const { ctx, page, errors } = await open('employee@zkcindia.com', 'Employee@123');
  await page.goto(srv.base + '/attendance');
  await page.getByRole('button', { name: 'Punch In' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByText('Camera on').waitFor({ timeout: 25000 });
  await dlg.getByRole('button', { name: 'Capture' }).click();
  await dlg.getByRole('img', { name: 'Captured photo' }).waitFor();
  await dlg.getByRole('button', { name: 'Use this photo' }).click();
  await page.getByText(/Punched in at/).waitFor({ timeout: 25000 });
  await page.getByText('Selfie awaiting review').waitFor();
  await page.getByRole('img', { name: 'Punch-in selfie' }).waitFor({ timeout: 25000 });
  const today = (await (await srv.login('employee')).get('/attendance/today')).data.attendance;
  assert.ok(today.in_photo_id, 'selfie linked to the attendance record');
  assert.equal(today.in_lat, 20.2961, 'permitted location recorded');
  assert.equal(today.photo_status, 'pending');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: camera permission denied (simulated) leads to the exception route with a reason', { skip }, async () => {
  const { ctx, page, errors } = await open('manager@zkcindia.com', 'Manager@123', { permissions: ['geolocation'] });
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError')); });
  await page.goto(srv.base + '/attendance');
  await page.getByRole('button', { name: 'Punch In' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('alert').filter({ hasText: 'Camera permission was denied' }).waitFor({ timeout: 25000 });
  assert.equal(await dlg.getByRole('button', { name: 'Capture' }).count(), 0, 'no capture without a camera');
  await dlg.getByRole('button', { name: 'Camera permission denied' }).click();
  await dlg.getByRole('button', { name: 'Continue without photo' }).click();
  await page.getByText(/Punched in at/).waitFor({ timeout: 25000 });
  await page.getByText('No selfie: exception for review').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the branch manager reviews the selfie and verifies it; their own exception is not reviewable by them', { skip }, async () => {
  const { ctx, page, errors } = await open('manager@zkcindia.com', 'Manager@123');
  await page.goto(srv.base + '/attendance?tab=selfies');
  const row = page.getByRole('row').filter({ hasText: 'EMP005' });
  await row.getByRole('img', { name: 'Punch-in selfie' }).waitFor({ timeout: 25000 });
  await row.getByRole('button', { name: 'Verify' }).click();
  await page.getByText('Marked verified.').waitFor();
  await page.getByLabel('Review status').selectOption('exception');
  await page.getByRole('row').filter({ hasText: 'Your own record' }).waitFor({ timeout: 25000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('profile photo: take with the camera, crop, save, and it appears in the header; then upload from a file', { skip }, async () => {
  const { ctx, page, errors } = await open('employee@zkcindia.com', 'Employee@123');
  await page.goto(srv.base + '/');
  await page.getByRole('button', { name: /Amit Behera/ }).first().click();
  await page.getByRole('menuitem', { name: 'Profile photo' }).click();
  await page.getByRole('button', { name: /Take a photo/ }).click();
  let dlg = page.getByRole('dialog');
  await dlg.getByText('Camera on').waitFor({ timeout: 25000 });
  await dlg.getByRole('button', { name: 'Capture' }).click();
  await dlg.getByRole('button', { name: 'Use this photo' }).click();
  dlg = page.locator('body');
  await dlg.getByLabel('Photo crop preview').waitFor();
  await dlg.getByLabel('Zoom').fill('1.4');
  await dlg.getByRole('button', { name: 'Rotate right' }).click();
  await dlg.getByRole('button', { name: 'Save photo' }).click();
  await page.getByText('Profile photo saved.').waitFor({ timeout: 25000 });
  await page.getByRole('img', { name: "Amit Behera's photo" }).first().waitFor({ timeout: 25000 });

  // replace by uploading a file from the computer
  const file = path.join(srv.dir, 'upload.png');
  fs.writeFileSync(file, png(500, 400));
  await page.getByRole('button', { name: /Amit Behera/ }).first().click();
  await page.getByRole('menuitem', { name: 'Profile photo' }).click();
  await page.getByLabel('Choose photo file').setInputFiles(file);
  await page.getByRole('button', { name: 'Save photo' }).click();
  await page.getByText('Profile photo saved.').first().waitFor({ timeout: 25000 });
  const emp = await srv.login('employee');
  const opts = (await emp.get('/employees/options')).data.find((e) => e.id === emp.user.employee_id);
  assert.ok(opts.photo_id, 'photo id in the directory');
  const img = await fetch(`${srv.base}/api/v1/photos/${opts.photo_id}`, { headers: { authorization: 'Bearer ' + emp.token } });
  assert.equal(img.headers.get('content-type'), 'image/jpeg', 'stored as a re-encoded JPEG (orientation applied, metadata stripped)');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the mobile app punches out with a selfie through the same server rules', { skip }, async () => {
  await srv.at('2026-04-06T18:20');
  const ctx = await browser.newContext({ ...pw.devices['Pixel 7'], permissions: ['camera', 'geolocation'], geolocation: { latitude: 20.2962, longitude: 85.8246, accuracy: 30 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);   // these run next to the load test; a slow first render is not a failure
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(srv.base + '/login');
  await page.getByPlaceholder('you@zkcindia.com or EMP001').fill('employee@zkcindia.com');
  await page.getByPlaceholder('••••••••').fill('Employee@123');
  await page.getByRole('button', { name: /^login$/i }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/m'), { timeout: 15000 });
  await page.getByRole('button', { name: 'Punch Out' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByText('Camera on').waitFor({ timeout: 25000 });
  await dlg.getByRole('button', { name: 'Capture' }).click();
  await dlg.getByRole('button', { name: 'Use this photo' }).click();
  await page.getByText(/Punched out at/).waitFor({ timeout: 25000 });
  const a = (await (await srv.login('employee')).get('/attendance?mine=1&from=2026-04-06&to=2026-04-06')).data[0];
  assert.ok(a.in_photo_id && a.out_photo_id && a.in_photo_id !== a.out_photo_id, 'separate punch-in (desktop) and punch-out (phone) selfies');
  assert.deepEqual(errors, []);
  await ctx.close();
});

function png(w, h) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, (_, i) => [i % 255, 120, 200]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
