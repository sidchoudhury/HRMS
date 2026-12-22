// Desktop and phone browser checks against the production build (Chromium via Playwright, synthetic demo accounts on a throwaway server).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
let srv, browser;
before(async () => { if (!pw) return; srv = await startServer(); browser = await pw.chromium.launch(); });
after(async () => { await browser?.close(); await srv?.clean(); });

async function signIn(page, email, password) {
  await page.goto(srv.base + '/login');
  await page.getByPlaceholder('you@zkcindia.com or EMP001').fill(email);
  await page.getByPlaceholder('••••••••').fill(password);
  await page.getByRole('button', { name: /^login$/i }).click();
}

test('desktop: finance sees payroll and the statutory rules review list', { skip: !pw && 'playwright not installed' }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'finance@zkcindia.com', 'Finance@123');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.goto(srv.base + '/payroll');
  await page.getByRole('tab', { name: 'Statutory rules' }).click();
  await page.getByText('Professional tax').first().waitFor({ timeout: 10000 });
  assert.ok(await page.getByRole('button', { name: 'Review' }).count() >= 5, 'five unreviewed rules with a Review button');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: no administrator autofill or demo credentials prefilled on the production build', { skip: !pw && 'playwright not installed' }, async () => {
  const page = await browser.newPage();
  await page.goto(srv.base + '/login');
  assert.equal(await page.getByPlaceholder('you@zkcindia.com or EMP001').inputValue(), '');
  assert.equal(await page.getByPlaceholder('••••••••').inputValue(), '');
  await page.close();
});

test('phone: employee signs in to the mobile app and sees today’s attendance card', { skip: !pw && 'playwright not installed' }, async () => {
  const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'employee@zkcindia.com', 'Employee@123');
  await page.waitForURL((u) => u.pathname.startsWith('/m'), { timeout: 15000 });
  await page.getByText(/punch in|punched in|shift/i).first().waitFor({ timeout: 10000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `no horizontal overflow on the phone (${overflow}px)`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: an empty pick-list explains itself and the missing entry can be added inside the form', { skip: !pw && 'playwright not installed' }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'hr@zkcindia.com', 'HR@123');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.goto(srv.base + '/performance');
  await page.getByRole('button', { name: /new goal|add goal|create/i }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('No cycles have been added yet.').waitFor({ timeout: 10000 });
  await dialog.getByRole('button', { name: 'Add a performance cycle now' }).click();
  await dialog.getByRole('textbox', { name: 'Cycle name' }).fill('FY 2026-27 H2');
  await dialog.getByRole('combobox', { name: 'Type' }).selectOption('Half-yearly');
  await dialog.getByLabel('Start date', { exact: true }).fill('2026-10-01');
  await dialog.getByLabel('End date', { exact: true }).fill('2027-03-31');
  await dialog.getByRole('button', { name: 'Add performance cycle' }).click();
  await dialog.locator('select', { has: page.locator('option', { hasText: 'FY 2026-27 H2' }) }).waitFor({ timeout: 10000 });
  const selected = await dialog.locator('select', { has: page.locator('option', { hasText: 'FY 2026-27 H2' }) }).evaluate((el) => el.selectedOptions[0]?.textContent);
  assert.equal(selected, 'FY 2026-27 H2', 'the new cycle is selected in the goal form');
  // the deep link from the empty-state message opens the right tab
  await page.goto(srv.base + '/performance?tab=cycles');
  await page.getByText('FY 2026-27 H2').first().waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});
