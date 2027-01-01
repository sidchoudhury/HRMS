// Courier Management in the browser: receive a parcel, hand it over with a signature, create and dispatch an outward
// courier, pending collection, register with expenses, dashboard deep links (?tab=, ?status=) and a phone-width layout.
// Synthetic fixtures only. Set UA_SHOTS=<dir> to save fd-couriers-*.png screenshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from './helpers.mjs';

const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = null; }
const shot = async (p, name) => { if (process.env.UA_SHOTS) await p.screenshot({ path: `${process.env.UA_SHOTS}/fd-couriers-${name}.png`, fullPage: true }); };

async function login(p, base, email, password) {
  await p.goto(base + '/login');
  await p.getByPlaceholder('you@zkcindia.com or EMP001').fill(email);
  await p.getByPlaceholder('••••••••').fill(password);
  await p.getByRole('button', { name: /^login$/i }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
}

test('browser: inward receipt, signature hand-over, outward dispatch, pending, register and deep links', { skip: !pw && 'playwright not installed' }, async (t) => {
  const srv = await startServer();
  t.after(() => srv.clean());
  await srv.at('2026-03-10T10:00');
  const browser = await pw.chromium.launch();
  t.after(() => browser.close());
  const p = await browser.newPage({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 2 });
  const errors = []; p.on('pageerror', (x) => errors.push(x.message));
  await login(p, srv.base, 'admin@zkcindia.com', 'Admin@123');

  await p.goto(srv.base + '/front-desk/couriers');
  await p.getByRole('heading', { name: 'Courier Management' }).waitFor();
  for (const name of ['Inward Courier', 'Outward Courier', 'Pending Collection', 'Courier Register']) await p.getByRole('tab', { name }).waitFor();
  const prov = p.getByTestId('courier-providers');
  await prov.getByText('Blue Dart').waitFor();
  await prov.getByRole('link', { name: 'Edit in Front Desk Settings' }).waitFor();
  await p.getByText('No inward couriers').waitFor();

  // receive a parcel: validation first, then a complete entry
  await p.getByRole('button', { name: 'Receive courier' }).click();
  const dlg = p.getByRole('dialog', { name: 'Receive courier' });
  await dlg.getByRole('button', { name: 'Save receipt' }).click();
  await dlg.getByRole('alert').getByText('Sender name is required.').waitFor();
  await dlg.getByRole('textbox', { name: 'AWB' }).fill('BDB 7788 9900');
  await dlg.getByRole('textbox', { name: 'Sender name' }).fill('Synthetic Supplier Pvt Ltd');
  await dlg.getByRole('textbox', { name: 'Recipient employee' }).fill('Amit');
  await dlg.getByRole('listbox').getByRole('option').first().click();
  await dlg.getByText('Department').waitFor();
  await dlg.getByRole('combobox', { name: 'Package type' }).selectOption('Parcel');
  await dlg.getByPlaceholder('e.g. Rack B-2').fill('Rack B-2');
  await shot(p, 'receive-form');
  await dlg.getByRole('button', { name: 'Save receipt' }).click();
  const detail = p.getByTestId('courier-in-detail');
  await detail.waitFor();
  const receiptNo = (await p.getByRole('dialog').filter({ has: detail }).locator('h2, h3').first().textContent()).trim();
  assert.match(receiptNo, /^CIN-[A-Z0-9]+-2026-00001$/);
  await detail.getByText('Notified').first().waitFor();
  await shot(p, 'inward-detail');

  // hand over with a signature drawn on the pad
  await detail.getByRole('button', { name: 'Hand over with signature' }).click();
  const pad = detail.getByTestId('signature-pad');
  const box = await pad.boundingBox();
  await p.mouse.move(box.x + 30, box.y + 60); await p.mouse.down();
  for (let i = 0; i < 12; i++) await p.mouse.move(box.x + 40 + i * 25, box.y + 50 + (i % 2) * 40);
  await p.mouse.up();
  await detail.getByRole('button', { name: 'Confirm hand-over' }).click();
  await detail.getByText('Collected', { exact: true }).first().waitFor();
  await detail.getByAltText('Collector signature').waitFor();
  await shot(p, 'handover-signed');
  await p.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  // outward: create, then dispatch with AWB and charges
  await p.getByRole('tab', { name: 'Outward Courier' }).click();
  await p.getByRole('button', { name: 'New dispatch' }).click();
  const od = p.getByRole('dialog', { name: 'New outward dispatch' });
  await od.getByRole('textbox', { name: 'Recipient name' }).fill('Synthetic Client Ltd');
  await od.getByRole('textbox', { name: 'Address' }).fill('12 Synthetic Road, Industrial Estate');
  await od.getByRole('textbox', { name: 'City' }).fill('Pune');
  await od.getByRole('textbox', { name: 'State' }).fill('Maharashtra');
  await od.getByRole('textbox', { name: 'PIN code' }).fill('01234');
  await od.getByRole('textbox', { name: 'Package description' }).fill('Signed agreement');
  await od.getByRole('button', { name: 'Create dispatch' }).click();
  await od.getByRole('alert').getByText('Enter a valid 6-digit PIN code.').waitFor();
  await od.getByRole('textbox', { name: 'PIN code' }).fill('411001');
  await od.getByRole('button', { name: 'Create dispatch' }).click();
  const out = p.getByTestId('courier-out-detail');
  await out.waitFor();
  await out.getByText('Ready for dispatch').first().waitFor();
  await out.getByRole('button', { name: 'Dispatch', exact: true }).click();
  await out.getByRole('textbox', { name: 'Dispatch AWB' }).fill('BD100200');
  await out.getByRole('spinbutton', { name: 'Charges' }).fill('180');
  await out.getByRole('button', { name: 'Confirm dispatch' }).click();
  await out.getByText('Dispatched', { exact: true }).first().waitFor();
  await out.getByText('₹180').waitFor();
  await out.getByRole('button', { name: 'Address label' }).waitFor();
  await shot(p, 'outward-dispatched');
  await p.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  // deep links used by the dashboard cards
  await p.goto(srv.base + '/front-desk/couriers?tab=outward&status=dispatched');
  await p.getByRole('combobox', { name: 'Outward status' }).waitFor();
  assert.equal(await p.getByRole('combobox', { name: 'Outward status' }).inputValue(), 'dispatched');
  await p.getByText('Synthetic Client Ltd').waitFor();
  await p.goto(srv.base + '/front-desk/couriers?tab=pending');
  await p.getByText('Nothing waiting at the desk').waitFor();
  await shot(p, 'pending');
  await p.goto(srv.base + '/front-desk/couriers?tab=register');
  await p.getByRole('cell', { name: receiptNo }).waitFor();
  await p.getByTestId('courier-expenses').getByText('₹180').first().waitFor();
  await shot(p, 'register');

  // phone width
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  m.on('pageerror', (x) => errors.push(x.message));
  await login(m, srv.base, 'admin@zkcindia.com', 'Admin@123');
  await m.goto(srv.base + '/front-desk/couriers?tab=inward&status=all');
  await m.getByText(receiptNo).first().waitFor();
  await shot(m, 'mobile');
  assert.deepEqual(errors, []);
});
