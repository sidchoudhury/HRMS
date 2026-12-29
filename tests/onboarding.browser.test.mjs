// Employee Onboarding in the browser: the seven tabs, the four-step registration (validation, draft, submit), Stage 03
// enforcement from the Onboarding Document Rules, the final review checklist and the rules panel in System Settings.
// Synthetic fixtures only.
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

test('browser: onboarding tabs, registration wizard, Stage 03 rules and final review', { skip: !pw && 'playwright not installed' }, async (t) => {
  const srv = await startServer();
  t.after(() => srv.clean());
  await srv.at('2026-03-02T10:00');
  const browser = await pw.chromium.launch();
  t.after(async () => {
    if (process.env.UA_SHOTS) { let i = 0; for (const pg of browser.contexts().flatMap((c) => c.pages())) await pg.screenshot({ path: `${process.env.UA_SHOTS}/onb-last-${i++}.png` }).catch(() => {}); }
    await browser.close();
  });
  const p = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors = []; p.on('pageerror', (x) => errors.push(x.message));
  await login(p, srv.base, 'hr@zkcindia.com', 'HR@123');
  await p.goto(srv.base + '/onboarding');

  for (const name of ['01 New Joiners', '02 Employee Onboarding', '03 Documents', '04 Induction', '05 Checklist', '06 Final Review', '07 Completed'])
    await p.getByRole('tab', { name: new RegExp(name) }).waitFor();
  await p.getByTestId('joiner-cards').getByText('Total New Joiners').waitFor();

  // Document rules: defaults are 3 mandatory, 4 optional
  await p.getByRole('button', { name: 'Document Rules' }).first().click();
  const rules = p.getByTestId('doc-rules');
  await rules.getByTestId('rules-mandatory').getByText('3 Mandatory').waitFor();
  await rules.getByTestId('rules-optional').getByText('4 Optional').waitFor();
  await p.keyboard.press('Escape');
  await rules.waitFor({ state: 'detached' });

  // four-step registration: an empty step cannot be passed
  await p.getByRole('button', { name: 'Register new joiner' }).click();
  const wiz = p.getByRole('dialog', { name: 'Register new joiner' });
  await wiz.getByTestId('wizard-steps').waitFor();
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByTestId('step-errors').waitFor();
  const field = (label) => wiz.getByLabel(label, { exact: false }).first();
  await field('Employee full name').fill('Browser Joiner');
  await field('Date of birth').fill('1996-04-12');
  await field('Personal email').fill('browser.joiner@example.test');
  await field('Phone number').fill('9811122233');
  await field('Emergency contact name').fill('Synthetic Contact');
  await field('Emergency contact phone').fill('9811122244');
  await field('Current address').fill('12 Synthetic Road, Bhubaneswar');
  await wiz.getByLabel('Permanent address is the same as the current address').check();
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByText('Official email (HRMS login)').waitFor();
  // step 2
  await field('Official email').fill('browser.joiner@zkcindia.test');
  const pick = async (label) => { await wiz.locator('label').filter({ has: p.locator('span.label', { hasText: new RegExp(`^${label} \\*$`) }) }).locator('select').selectOption({ index: 1 }); };
  for (const l of ['Department', 'Designation', 'Branch', 'Reporting manager', 'Employment category']) await pick(l);
  await field('Joining date').fill('2026-03-02');
  await field('Probation duration').fill('6');
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByText('Account holder name').waitFor();
  // step 3
  await field('IFSC').fill('SBIN0001083');
  await field('Account holder name').fill('Browser Joiner');
  await field('Account number').fill('123456789012');
  await field('PAN').fill('ABCPB1234K');
  await field('Aadhaar').fill('234567890123');
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByText('Annual CTC').waitFor();
  // step 4 — saving a draft keeps progress
  await field('Annual CTC').fill('360000');
  await field('Monthly gross').fill('30000');
  await field('Effective date').fill('2026-03-02');
  await wiz.getByRole('button', { name: 'Save draft' }).click();
  await p.getByText('Draft saved.').waitFor();
  await wiz.getByRole('button', { name: 'Recalculate' }).click();
  await wiz.getByText('Total earnings').waitFor();
  await wiz.getByRole('button', { name: 'Validate & submit' }).click();
  const confirm = p.getByRole('dialog', { name: 'Create the employee?' });
  await confirm.getByRole('button', { name: 'Create employee' }).click();
  const done = p.getByTestId('registration-done');
  await done.waitFor();
  const code = (await done.locator('.font-mono').first().textContent()).trim();
  assert.match(code, /^EMP\d{3,}$/);
  if (process.env.UA_SHOTS) await p.screenshot({ path: `${process.env.UA_SHOTS}/onb-created.png` });
  await p.getByRole('button', { name: 'Continue to documents' }).click();

  // Stage 03: mandatory documents missing → the button is disabled and the missing list names them
  const s03 = p.getByTestId('stage03');
  await s03.waitFor();
  await p.getByTestId('missing-docs').getByText(/Aadhaar Card.*PAN Card.*Bank Account Proof/).waitFor();
  assert.equal(await s03.getByRole('button', { name: 'Complete Stage 03' }).isDisabled(), true);
  assert.equal(await s03.locator('[data-doc="education"]').getByText('Optional').count(), 1);
  if (process.env.UA_SHOTS) await p.screenshot({ path: `${process.env.UA_SHOTS}/onb-stage03.png` });

  // upload Aadhaar through the UI
  await s03.locator('[data-doc="aadhaar"]').getByRole('button', { name: 'Upload' }).click();
  const up = p.getByRole('dialog', { name: /Upload Aadhaar/ });
  await up.getByLabel('Aadhaar number', { exact: false }).fill('234567890123');
  await up.locator('input[type=file]').setInputFiles({ name: 'aadhaar.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') });
  await up.getByRole('button', { name: 'Upload' }).click();
  await up.waitFor({ state: 'detached' });
  await s03.locator('[data-doc="aadhaar"]').getByText('Uploaded · Pending Verification').waitFor();

  // induction, checklist and final review tabs render for the same joiner
  await p.getByRole('tab', { name: /04 Induction/ }).click();
  await p.getByTestId('induction').getByText('Company induction session').waitFor();
  await p.getByRole('tab', { name: /05 Checklist/ }).click();
  await p.getByTestId('checklist').waitFor();
  await p.getByRole('tab', { name: /06 Final Review/ }).click();
  const fr = p.getByTestId('final-review');
  await fr.locator('[data-check="docs_uploaded"]').waitFor();
  assert.equal(await p.getByRole('button', { name: 'Approve Onboarding' }).isDisabled(), true, 'approval blocked while checks fail');
  if (process.env.UA_SHOTS) await p.screenshot({ path: `${process.env.UA_SHOTS}/onb-review.png` });

  // the tracker on 01 lists the joiner; 02 opens the existing onboarding file
  await p.getByRole('tab', { name: /01 New Joiners/ }).click();
  await p.getByRole('cell', { name: /Browser Joiner/ }).waitFor();
  await p.getByRole('tab', { name: /02 Employee Onboarding/ }).click();
  await p.getByTestId('stage-tracker').waitFor();
  await p.getByText('Onboarding file').waitFor();
  await p.getByRole('tab', { name: /07 Completed/ }).click();
  await p.getByText('Completed onboarding').first().waitFor();

  // System Settings → Onboarding Document Rules (Super Administrator)
  const admin = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  admin.on('pageerror', (x) => errors.push(x.message));
  await login(admin, srv.base, 'admin@zkcindia.com', 'Admin@123');
  await admin.goto(srv.base + '/settings');
  await admin.getByRole('tab', { name: 'Onboarding Document Rules' }).click();
  const panel = admin.getByTestId('doc-rules');
  await panel.locator('[data-rule="education"]').getByRole('button', { name: 'Mandatory' }).click();
  await panel.getByText('Unsaved changes').waitFor();
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await panel.getByTestId('rules-mandatory').getByText('4 Mandatory').waitFor();
  if (process.env.UA_SHOTS) await admin.screenshot({ path: `${process.env.UA_SHOTS}/settings-doc-rules.png` });
  await panel.getByRole('button', { name: 'Reset Defaults' }).click();
  await admin.getByRole('dialog', { name: 'Reset to default rules?' }).getByRole('button', { name: 'Reset Defaults' }).click();
  await panel.getByTestId('rules-mandatory').getByText('3 Mandatory').waitFor();

  assert.deepEqual(errors, []);
});
