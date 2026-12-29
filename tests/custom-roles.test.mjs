// Create New Role: unique validated names, optional description, allowed permissions defaulting to none, persistence,
// server-side authorisation, synced lists across sessions, reserved roles protected and no privilege escalation.
// Synthetic accounts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

let srv, admin, admin2, hr, mgr, fin, emp, hrUser, hrUserId;
test.before(async () => {
  srv = await startServer();
  await srv.at('2026-03-10T10:00');
  admin = await srv.login('admin'); admin2 = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); fin = await srv.login('finance'); emp = await srv.login('employee');
  const e = await makeEmployee(admin, { role: 'hr', name: 'Synthetic HR Narrowed' });
  hrUser = await loginNew(srv, e); hrUserId = hrUser.user.id;
});
test.after(() => srv?.clean());

const create = (c, body) => c.post('/roles/custom', body);

test('an authorised administrator creates a role: validated name, optional description, permissions default to none', async () => {
  const before = { hr: (await hr.get('/auth/me')).data.permissions, emp: (await emp.get('/auth/me')).data.permissions };
  const a = await create(admin, { name: '  Site   Auditor ' });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.equal(a.data.name, 'Site Auditor', 'name is trimmed and spaces collapsed');
  assert.equal(a.data.description, '');
  assert.deepEqual(a.data.permissions, {}, 'no permissions unless chosen');
  assert.match(a.data.key, /^custom:/);

  const b = await create(admin, { name: 'Payroll Viewer', description: 'Reads payroll registers only', permissions: { payroll: ['export'], employees: ['view'] } });
  assert.equal(b.status, 201, JSON.stringify(b.data));
  assert.deepEqual(b.data.permissions, { payroll: ['view', 'export'], employees: ['view'] }, 'any action implies view; order normalised');
  assert.equal(b.data.description, 'Reads payroll registers only');

  // creating roles changes nobody's access and assigns nobody
  assert.deepEqual((await hr.get('/auth/me')).data.permissions, before.hr);
  assert.deepEqual((await emp.get('/auth/me')).data.permissions, before.emp);
  const owners = (await admin.get('/owner/roles')).data;
  assert.ok(owners.users.every((u) => u.business_roles.every((r) => !r.role.startsWith('custom:'))), 'no assignments created');
  // audited
  const log = (await admin.get('/audit-logs?action=ROLE_CREATED')).data;
  const rows = Array.isArray(log) ? log : log.rows ?? [];
  assert.ok(rows.some((r) => r.action === 'ROLE_CREATED'), 'creation is in the audit trail');
});

test('new roles appear at once in every session\'s role list and assignment drop-down, and persist across restarts', async () => {
  const r = await create(admin, { name: 'Gate Supervisor', permissions: { gate_pass: ['view', 'approve'] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  // another session of another administrator, without any reload of its own state
  assert.ok((await admin2.get('/roles/custom')).data.some((x) => x.name === 'Gate Supervisor'));
  assert.ok((await admin2.get('/permissions')).data.custom_roles.some((x) => x.name === 'Gate Supervisor'));
  const cat = (await admin2.get('/owner/roles')).data.catalogue;
  assert.ok(cat.some((c) => c.label === 'Gate Supervisor' && c.custom === true), 'listed in the assignment drop-down catalogue');
  assert.ok(cat.some((c) => c.key === 'business_owner'), 'built-in roles still listed');

  await srv.restart();
  admin = await srv.login('admin'); admin2 = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); fin = await srv.login('finance'); emp = await srv.login('employee');
  hrUser = await srv.login(hrUser.user.email, 'Synthetic1234');
  const names = (await admin.get('/roles/custom')).data.map((x) => x.name);
  for (const n of ['Site Auditor', 'Payroll Viewer', 'Gate Supervisor']) assert.ok(names.includes(n), `${n} persisted`);
});

test('names are validated, unique (ignoring case, spacing and punctuation) and reserved names are refused', async () => {
  const bad = async (body, status, re) => { const r = await create(admin, body); assert.equal(r.status, status, `${JSON.stringify(body)} → ${r.status} ${JSON.stringify(r.data)}`); if (re) assert.match(r.data.error, re); };
  await bad({}, 400, /Enter a role name/);
  await bad({ name: '   ' }, 400, /Enter a role name/);
  await bad({ name: 42 }, 400, /Enter a role name/);
  await bad({ name: 'AB' }, 400, /3 to 50/);
  await bad({ name: 'A'.repeat(51) }, 400, /3 to 50/);
  await bad({ name: '1st Line' }, 400, /start with a letter/);
  await bad({ name: 'Role <script>' }, 400, /start with a letter/);
  await bad({ name: "Robert'); DROP TABLE users;--" }, 400, /start with a letter/);
  for (const reserved of ['HR Manager', 'H.R', 'Employee', 'Manager', 'Finance Manager', 'super_admin', 'Super Administrator (Technical)', 'Business Owner', 'business-owner',
    'Authorized Director', 'Confidential Payroll Officer', 'Accountant', 'Auditor', 'Technical Administrator', 'Owner', 'Deputy Owner', 'Super Admin', 'Admin', 'Root'])
    await bad({ name: reserved }, 400, /reserved/);
  await bad({ name: 'site auditor' }, 409, /already exists/);
  await bad({ name: 'SITE-AUDITOR' }, 409, /already exists/);
  await bad({ name: 'Valid Name', description: 'x'.repeat(301) }, 400, /300/);
  await bad({ name: 'Valid Name', description: { a: 1 } }, 400, /text/);
  await bad({ name: 'Valid Name', permissions: ['payroll'] }, 400, /Permissions must/);
  await bad({ name: 'Valid Name', permissions: { nonsense: ['view'] } }, 400, /cannot be set/);
  await bad({ name: 'Valid Name', permissions: { permissions: ['view', 'edit'] } }, 400, /cannot be set/);
  await bad({ name: 'Valid Name', permissions: { settings: ['edit'] } }, 400, /cannot be set/);
  await bad({ name: 'Valid Name', permissions: { payroll: ['launch'] } }, 400, /Invalid actions/);
  await bad({ name: 'Valid Name', permissions: { payroll: 'view' } }, 400, /Invalid actions/);
  assert.ok(!(await admin.get('/roles/custom')).data.some((x) => x.name === 'Valid Name'), 'nothing stored by refused requests');
});

test('only users who may edit Role Permissions can create roles; listing needs view access; anonymous requests are refused', async () => {
  for (const c of [hr, mgr, fin, emp, hrUser]) {
    const r = await create(c, { name: 'Sneaky Role' });
    assert.equal(r.status, 403, `${c.user.role} must not create roles`);
  }
  for (const c of [hr, mgr, fin, emp]) assert.equal((await c.get('/roles/custom')).status, 403, `${c.user.role} cannot list roles`);
  assert.equal((await fetch(srv.base + '/api/v1/roles/custom', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Anon Role"}' })).status, 401);
  assert.ok(!(await admin.get('/roles/custom')).data.some((x) => x.name === 'Sneaky Role' || x.name === 'Anon Role'));
});

test('no privilege escalation: creators cannot include actions they do not hold', async () => {
  // the technical administrator does not hold "create" on Full & Final Settlement in the default matrix
  const r = await create(admin, { name: 'Settlement Maker', permissions: { fnf: ['create'] } });
  assert.equal(r.status, 403, JSON.stringify(r.data));
  assert.match(r.data.error, /do not hold yourself/);

  // a delegated administrator (HR given Role Permissions edit) cannot build a role with payroll edit, which HR lacks
  const m = (await admin.get('/permissions')).data.matrix;
  const before = structuredClone(m);
  m.hr.permissions = ['view', 'edit'];
  assert.equal((await admin.put('/permissions', { matrix: m })).status, 200);
  try {
    const x = await create(hr, { name: 'Payroll Editor', permissions: { payroll: ['view', 'edit'] } });
    assert.equal(x.status, 403, JSON.stringify(x.data));
    const ok = await create(hr, { name: 'Leave Desk', permissions: { leave: ['view', 'approve'] } });
    assert.equal(ok.status, 201, 'within their own permissions it works');
  } finally {
    assert.equal((await admin.put('/permissions', { matrix: before })).status, 200);
  }
  assert.ok(!(await admin.get('/roles/custom')).data.some((x) => ['Settlement Maker', 'Payroll Editor'].includes(x.name)));
});

test('an assigned custom role only narrows access and never adds any; removing it restores the profile', async () => {
  const roles = (await admin.get('/roles/custom')).data;
  const viewer = roles.find((x) => x.name === 'Payroll Viewer');   // payroll view/export + employees view
  const meBefore = (await hrUser.get('/auth/me')).data.permissions;

  const a = await admin.post('/owner/roles', { user_id: hrUserId, role: viewer.key });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  const me = (await hrUser.get('/auth/me')).data;
  assert.equal(me.user.role, 'hr', 'access profile unchanged');
  assert.deepEqual(me.permissions.employees, ['view'], 'narrowed to the role');
  assert.deepEqual(me.permissions.payroll, meBefore.payroll.filter((x) => ['view', 'export'].includes(x)), 'never more than the profile allows (HR has no payroll export)');
  assert.ok(!me.permissions.payroll.includes('export'), 'export allowed by the role but not by the HR profile is not granted');
  assert.deepEqual(me.permissions.leave, [], 'modules the role does not allow are removed');
  assert.deepEqual(me.permissions.dashboard, meBefore.dashboard, 'home dashboard always follows the profile');
  assert.equal((await hrUser.get('/employees')).status, 200);
  const created = await hrUser.post('/employees', { name: 'Blocked Create', email: 'blocked.create@example.test', doj: '2026-03-01', branch_id: 'x' });
  assert.equal(created.status, 403, 'create removed by the custom role is refused by the server');
  assert.equal((await hrUser.post('/roles/custom', { name: 'Escalation Attempt' })).status, 403);

  // the same role on an Employee profile gives nothing extra
  const empMeBefore = (await emp.get('/auth/me')).data.permissions;
  assert.equal((await admin.post('/owner/roles', { user_id: emp.user.id, role: viewer.key })).status, 201);
  const empMe = (await emp.get('/auth/me')).data.permissions;
  for (const [mod, acts] of Object.entries(empMe)) for (const x of acts) assert.ok(empMeBefore[mod]?.includes(x), `employee gained ${mod}.${x}`);
  assert.equal((await emp.get('/payroll-runs')).status === 200 && !empMeBefore.payroll?.includes('view'), false);

  // remove the assignments: profiles restored exactly
  const list = (await admin.get('/owner/roles')).data.users;
  for (const uid of [hrUserId, emp.user.id]) {
    const asg = list.find((u) => u.id === uid).business_roles.find((r) => r.role === viewer.key);
    assert.equal((await admin.post(`/owner/roles/${asg.id}/revoke`)).status, 200);
  }
  assert.deepEqual((await hrUser.get('/auth/me')).data.permissions, meBefore);
  assert.deepEqual((await emp.get('/auth/me')).data.permissions, empMeBefore);
});

test('reserved roles stay protected: built-in matrix rows and business roles cannot be replaced through custom roles', async () => {
  const before = (await admin.get('/permissions')).data.matrix;
  // a matrix save cannot smuggle in a custom role row
  const m = structuredClone(before);
  const key = (await admin.get('/roles/custom')).data[0].key;
  m[key] = { payroll: ['view', 'create', 'edit', 'delete', 'approve', 'export'] };
  assert.equal((await admin.put('/permissions', { matrix: m })).status, 200);
  const after = (await admin.get('/permissions')).data;
  assert.equal(after.matrix[key], undefined);
  assert.deepEqual(after.custom_roles.find((x) => x.key === key).permissions, (await admin.get('/roles/custom')).data.find((x) => x.key === key).permissions);
  assert.deepEqual(Object.keys(after.matrix).sort(), ['employee', 'finance', 'hr', 'manager', 'super_admin']);
  // business roles keep their definitions; an unknown role key cannot be assigned
  const cat = (await admin.get('/owner/roles')).data.catalogue;
  assert.equal(cat.find((c) => c.key === 'business_owner').base, 'super_admin');
  assert.equal((await admin.post('/owner/roles', { user_id: hrUserId, role: 'custom:does-not-exist' })).status, 400);
  // the technical administrator keeps lock-out protection
  const adm = (await admin.get('/auth/me')).data.permissions;
  assert.deepEqual(adm.permissions, ['view', 'edit']);
});
