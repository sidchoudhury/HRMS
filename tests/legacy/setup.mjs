// Test fixtures only: the product no longer seeds sample staff, so the regression suite creates its own.
const B = process.env.BASE || 'http://localhost:3000/api/v1';
const j = await (await fetch(B + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'hr@zkcindia.com', password: 'HR@123' }) })).json();
const H = { authorization: 'Bearer ' + j.accessToken, 'content-type': 'application/json' };
const list = await (await fetch(B + '/employees', { headers: H })).json();
const id = (c) => list.find((e) => e.code === c).id;
const F = [['Fixture Six', 'br_bbsr01', 19500, 'EMP003'], ['Fixture Seven', 'br_bbsr01', 24000, 'EMP003'], ['Fixture Eight', 'br_lcjdv01', 46000, 'EMP001'], ['Fixture Nine', 'br_lcjdv01', 54000, 'EMP001'],
  ['Fixture Ten', 'br_zhbn01', 38000, 'EMP001'], ['Fixture Eleven', 'br_zhbn01', 28000, 'EMP001'], ['Fixture Twelve', 'br_zhbn01', 21000, 'EMP001']];
let n = 6;
for (const [name, branch_id, monthly_gross, mgr] of F) {
  const r = await fetch(B + '/employees', { method: 'POST', headers: H, body: JSON.stringify({ name, email: name.toLowerCase().replace(' ', '.') + '@zkcindia.com', doj: '2022-01-10', branch_id, department: 'Sales', designation: 'Sales Executive',
    monthly_gross, manager_id: id(mgr), bank_name: 'Test Bank', bank_account: '3412000' + (1000 + n), ifsc: 'TEST0000001', pan: 'ABCPT' + (1000 + n) + 'K', aadhaar: '41002000' + (1000 + n) }) });
  const d = await r.json(); console.log(r.status, d.code ?? JSON.stringify(d)); n++;
}
// demo profiles get test bank details too (redaction checks)
for (const c of ['EMP002', 'EMP003', 'EMP005']) { const r = await fetch(B + '/employees/' + id(c), { method: 'PATCH', headers: H, body: JSON.stringify({ bank_name: 'Test Bank', bank_account: '34120009' + c.slice(3), ifsc: 'TEST0000001', pan: 'ABCPT9' + c.slice(3) + 'K' }) }); console.log('patch', c, r.status); }
for (const [tag, branch_id] of [['TST-LT-001', 'br_zhbn01'], ['TST-LT-002', 'br_bbsr01']]) { const r = await fetch(B + '/assets', { method: 'POST', headers: H, body: JSON.stringify({ branch_id, data: { asset_type: 'Laptop', tag, model: 'Test Laptop', serial_no: 'SN-' + tag, condition: 'Good' } }) }); console.log('asset', r.status, r.status > 299 ? await r.text() : ''); }
