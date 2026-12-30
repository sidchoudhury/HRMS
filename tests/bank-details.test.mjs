// Employee bank details are not limited to the company's own banks (the ERP Bank master). Synthetic fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';
import { bankFromIfsc, bankOptions } from '../shared/banks.ts';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
const KEY = 'synthetic-erp-key-for-tests';
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 synthetic bank proof').toString('base64');
let srv, hr, emp;

test.before(async () => {
  srv = await startServer({ ERP_SYNC_KEY: KEY });
  // the company's Bank master holds one company account, as in production
  const r = await fetch(srv.base + '/api/v1/integrations/erp/sync', { method: 'POST', headers: { 'content-type': 'application/json', 'X-ERP-Key': KEY },
    body: JSON.stringify({ banks: [{ code: 'CO-AXIS', name: 'Axis Bank - Company Current A/c', ifsc: 'UTIB0000001', account_no: '912020000000001' }] }) });
  assert.equal(r.status, 200, await r.text());
  hr = await srv.login('hr');
  const e = await makeEmployee(hr, { name: 'Bank Proof Person' });
  emp = { ...e, client: await loginNew(srv, e) };
});
test.after(() => srv?.clean());

test('IFSC suggests the bank; options merge reference banks with the Bank master without duplicates', () => {
  assert.equal(bankFromIfsc('sbin0001083'), 'State Bank of India');
  assert.equal(bankFromIfsc('HDFC0000123'), 'HDFC Bank');
  assert.equal(bankFromIfsc('UTIB0000001'), 'Axis Bank');
  assert.equal(bankFromIfsc('ZZZZ0000001'), null);
  assert.equal(bankFromIfsc('SBIN1001083'), null, 'fifth character must be 0');
  const o = bankOptions(['state bank of india', 'Axis Bank - Company Current A/c']);
  assert.equal(o.filter((x) => x.toLowerCase() === 'state bank of india').length, 1);
  assert.ok(o.includes('Axis Bank - Company Current A/c') && o.includes('Punjab National Bank'));
});

test('an employee can upload bank proof for a bank that is not in the company Bank master, and HR verification copies it', async () => {
  const up = (body) => emp.client.post(`/lifecycle/${emp.id}/documents`, { type: 'bank', file_name: 'proof.pdf', data_url: PDF, ...body });
  const r = await up({ bank_name: 'State Bank of India', doc_number: '123456789012', ifsc: 'SBIN0001083' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const other = await up({ bank_name: 'Odisha State Co-operative Bank', doc_number: '123456789012', ifsc: 'YESB0OSCB01' });
  assert.equal(other.status, 201, 'any bank can be typed in: ' + JSON.stringify(other.data));
  // validation still applies
  assert.equal((await up({ bank_name: 'State Bank of India', doc_number: '12345', ifsc: 'SBIN0001083' })).status, 400);
  assert.equal((await up({ bank_name: 'State Bank of India', doc_number: '123456789012', ifsc: 'SBIN001083' })).status, 400);
  assert.equal((await up({ bank_name: '', doc_number: '123456789012', ifsc: 'SBIN0001083' })).status, 400);
  assert.equal((await up({ bank_name: '<script>', doc_number: '123456789012', ifsc: 'SBIN0001083' })).status, 400);
  const doc = (await hr.get(`/lifecycle/${emp.id}`)).data.documents.find((d) => d.type === 'bank');
  assert.equal((await hr.post(`/documents/${doc.id}/verify`, { status: 'verified' })).status, 200);
  const rec = (await hr.get(`/employees/${emp.id}`)).data;
  assert.equal(rec.bank_name, 'Odisha State Co-operative Bank');
  assert.equal(rec.ifsc, 'YESB0OSCB01');
});

test('HR can save any bank on the employee record; invalid names are refused', async () => {
  const ok = await hr.patch(`/employees/${emp.id}`, { bank_name: 'Punjab National Bank', ifsc: 'PUNB0123400', bank_account: '1234567890' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await hr.patch(`/employees/${emp.id}`, { bank_name: 'x' })).status, 400);
});

test('browser: bank proof upload offers standard banks only, fills the bank from the IFSC and accepts another bank', { skip: !pw && 'playwright not installed' }, async () => {
  const e = await makeEmployee(hr, { name: 'Browser Bank Person' });
  await loginNew(srv, e);
  const browser = await pw.chromium.launch();
  try {
    const p = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errors = []; p.on('pageerror', (x) => errors.push(x.message));
    await p.goto(srv.base + '/login');
    await p.getByPlaceholder('you@zkcindia.com or EMP001').fill(e.email);
    await p.getByPlaceholder('••••••••').fill('Synthetic1234');
    await p.getByRole('button', { name: /^login$/i }).click();
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    await p.goto(srv.base + '/onboarding');
    await p.getByRole('tab', { name: /Documents/ }).click();
    await p.getByRole('button', { name: 'Upload document' }).click();
    const dlg = p.getByRole('dialog');
    await dlg.getByRole('combobox').first().selectOption({ label: 'Bank Proof (cancelled cheque / passbook)' });
    const bank = dlg.getByLabel('Bank name', { exact: true });
    const labels = await bank.locator('option').allTextContents();
    assert.ok(labels.includes('State Bank of India') && labels.includes('HDFC Bank') && labels.includes('Axis Bank'), 'standard bank names offered');
    assert.ok(!labels.some((l) => /company|current a\/c/i.test(l)), 'the company Bank master accounts (branch / account labels) are not offered to employees');
    assert.ok(labels.length > 40);
    await dlg.getByLabel('IFSC', { exact: true }).fill('sbin0001083');
    assert.equal(await bank.inputValue(), 'State Bank of India', 'bank filled from IFSC');
    assert.equal(await dlg.getByLabel('IFSC', { exact: true }).inputValue(), 'SBIN0001083');
    await bank.selectOption({ label: 'Other bank (type the name)…' });
    await dlg.getByLabel('Bank name (other)').fill('Odisha State Co-operative Bank');
    await dlg.getByText(/normally belongs to State Bank of India/).waitFor();
    await dlg.getByLabel('Account number', { exact: true }).fill('1234 5678 9012');
    assert.equal(await dlg.getByLabel('Account number', { exact: true }).inputValue(), '123456789012');
    await dlg.locator('input[type=file]').setInputFiles({ name: 'proof.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') });
    if (process.env.UA_SHOTS) await p.screenshot({ path: `${process.env.UA_SHOTS}/bank-upload.png` });
    await dlg.getByRole('button', { name: 'Upload' }).click();
    await dlg.waitFor({ state: 'detached' });
    const doc = (await hr.get(`/lifecycle/${e.id}`)).data.documents.find((d) => d.type === 'bank');
    assert.ok(doc && doc.status === 'submitted');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
