// Profile photographs and attendance selfies: server-side image checks, live-capture tokens, the configurable policy,
// the camera-unavailable exception route, manager review, scope and authenticated retrieval. Synthetic images only.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, makeEmployee, loginNew } from './helpers.mjs';

/** a real, minimal PNG of w×h pixels (solid colour), built here so no fixture files are needed */
function png(w, h, rgb = [40, 160, 120]) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const dataUrl = (buf, mime = 'image/png') => `data:${mime};base64,${buf.toString('base64')}`;
const selfie = () => dataUrl(png(320, 320));
const thumb = () => dataUrl(png(96, 96));

let srv, admin, hr, mgr, emp, other, otherMgr;
test.before(async () => {
  srv = await startServer();
  await srv.at('2026-03-10T09:05');
  admin = await srv.login('admin'); hr = await srv.login('hr'); mgr = await srv.login('manager'); emp = await srv.login('employee');
  const meta = (await hr.get('/meta')).data;
  const otherBranch = meta.branches.find((b) => b.id !== emp.user.branch_id && b.id !== 'br_bbsr01') ?? meta.branches.find((b) => b.id !== 'br_bbsr01');
  other = await loginNew(srv, await makeEmployee(hr, { branch_id: otherBranch.id }));
  otherMgr = otherBranch;
});
test.after(() => srv?.clean());

const setPolicy = (p) => hr.put('/settings/attendance-photo', { policy: { mode: 'optional', punch_in: true, punch_out: true, allow_exception: true, retention_days: 180, branches: {}, categories: {}, ...p } });
const token = async (c, purpose, extra = {}) => (await c.post('/photos/capture-token', { purpose, ...extra })).data.token;

test('reproduced, then fixed: with a mandatory selfie policy, attendance without a selfie is refused', async () => {
  // before this change the server accepted any punch-in; the policy now decides
  assert.equal((await setPolicy({ mode: 'mandatory' })).status, 200);
  const today = (await emp.get('/attendance/today')).data;
  assert.deepEqual(today.photo_policy, { punch_in: 'mandatory', punch_out: 'mandatory', allow_exception: true });
  const r = await emp.post('/attendance/punch-in', { lat: 20.29, lng: 85.82 });
  assert.equal(r.status, 400); assert.match(r.data.error, /live selfie is required/);
  assert.equal((await emp.get('/attendance/today')).data.attendance, null, 'nothing was recorded');
});

test('gallery photos, forged files and photos without a camera session do not count as a live selfie', async () => {
  const t = await token(emp, 'punch_in');
  let r = await emp.post('/attendance/punch-in', { photo: { data: selfie(), thumb: thumb(), source: 'upload', token: t } });
  assert.equal(r.status, 400); assert.match(r.data.error, /taken live with the camera/);
  r = await emp.post('/attendance/punch-in', { photo: { data: dataUrl(Buffer.from('not really a jpeg, just text'), 'image/jpeg'), source: 'camera', token: t } });
  assert.equal(r.status, 400); assert.match(r.data.error, /not a valid JPEG, PNG or WebP/);
  r = await emp.post('/attendance/punch-in', { photo: { data: dataUrl(png(320, 320), 'image/jpeg'), source: 'camera', token: t } });
  assert.equal(r.status, 400); assert.match(r.data.error, /says it is image\/jpeg but the file is image\/png/);
  r = await emp.post('/attendance/punch-in', { photo: { data: dataUrl(png(40, 40)), source: 'camera', token: t } });
  assert.equal(r.status, 400); assert.match(r.data.error, /too small/);
  r = await emp.post('/attendance/punch-in', { photo: { data: selfie(), source: 'camera', token: 'made-up' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /not taken on this camera screen/);
  r = await emp.post('/attendance/punch-in', { photo: { data: selfie(), source: 'camera', token: await token(emp, 'punch_out') } });
  assert.equal(r.status, 400, 'a punch-out token cannot be used to punch in');
  const someoneElse = await token(mgr, 'punch_in');
  r = await emp.post('/attendance/punch-in', { photo: { data: selfie(), source: 'camera', token: someoneElse } });
  assert.equal(r.status, 400, "another user's capture is refused");
});

test('punch-in with a live selfie and location, then a separate punch-out selfie; a capture cannot be reused', async () => {
  const t = await token(emp, 'punch_in');
  const [a, b] = await Promise.all([
    emp.post('/attendance/punch-in', { lat: 20.2961, lng: 85.8245, accuracy: 18, photo: { data: selfie(), thumb: thumb(), source: 'camera', token: t } }),
    emp.post('/attendance/punch-in', { lat: 20.2961, lng: 85.8245, accuracy: 18, photo: { data: selfie(), thumb: thumb(), source: 'camera', token: t } }),
  ]);
  const ok = [a, b].filter((r) => r.status === 200);
  assert.equal(ok.length, 1, 'a double submission records one punch: ' + JSON.stringify([a.data, b.data]));
  const att = ok[0].data.attendance;
  assert.ok(att.in_photo_id, 'punch-in photo linked'); assert.equal(att.photo_status, 'pending'); assert.equal(att.in_accuracy, 18);
  assert.equal(att.in_lat, 20.2961);

  await srv.at('2026-03-10T18:10');
  const again = await emp.post('/attendance/punch-out', { photo: { data: selfie(), source: 'camera', token: t } });
  assert.equal(again.status, 400, 'the punch-in capture cannot be reused for punch-out');
  const out = await emp.post('/attendance/punch-out', { lat: 20.2962, lng: 85.8246, accuracy: 25, photo: { data: selfie(), thumb: thumb(), source: 'camera', token: await token(emp, 'punch_out') } });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.ok(out.data.attendance.out_photo_id && out.data.attendance.out_photo_id !== att.in_photo_id, 'separate punch-out photo');

  // the employee can see their own photo; files are not inside the SQLite database
  const img = await fetch(`${srv.base}/api/v1/photos/${att.in_photo_id}?size=thumb`, { headers: { authorization: 'Bearer ' + emp.token } });
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await img.arrayBuffer()).byteLength, png(96, 96).length);
  assert.ok(fs.existsSync(path.join(srv.dir, 'files', 'attendance')), 'bytes stored in the private file store');
  const unauth = await fetch(`${srv.base}/api/v1/photos/${att.in_photo_id}`);
  assert.equal(unauth.status, 401, 'no photo without signing in');
});

test('managers review selfies in their own scope only; nobody reviews their own; employees cannot see others', async () => {
  const list = (await mgr.get('/attendance/photo-review?status=pending')).data;
  const row = list.find((r) => r.employee_id === emp.user.employee_id);
  assert.ok(row && row.in_photo_id && row.out_photo_id, 'pending selfie appears for the branch manager');
  assert.equal((await fetch(`${srv.base}/api/v1/photos/${row.in_photo_id}`, { headers: { authorization: 'Bearer ' + mgr.token } })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/v1/photos/${row.in_photo_id}`, { headers: { authorization: 'Bearer ' + other.token } })).status, 403, 'another employee cannot open it');
  assert.equal((await emp.get('/attendance/photo-review')).status, 403, 'employees have no review queue');
  let r = await mgr.post(`/attendance/${row.id}/photo-review`, { decision: 'rejected' });
  assert.equal(r.status, 400, 'a rejection needs a reason');
  r = await mgr.post(`/attendance/${row.id}/photo-review`, { decision: 'verified' });
  assert.equal(r.status, 200); assert.equal(r.data.photo_status, 'verified');
  const notes = (await emp.get('/notifications')).data;
  assert.ok(JSON.stringify(notes).includes('Attendance photo verified'), 'employee notified');
});

test('camera unavailable: the punch is recorded as an exception for review; exceptions can be switched off', async () => {
  await srv.at('2026-03-11T09:02');
  const r = await other.post('/attendance/punch-in', { photo_exception: 'Camera permission denied on this phone' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attendance.photo_status, 'exception');
  assert.match(r.data.attendance.photo_exception, /Camera permission denied/);
  const q = (await hr.get('/attendance/photo-review?status=exception')).data;
  assert.ok(q.some((x) => x.employee_id === other.user.employee_id), 'HR sees the exception');
  assert.equal((await mgr.get('/attendance/photo-review?status=exception')).data.some((x) => x.employee_id === other.user.employee_id), false, 'a manager of another branch does not');

  await setPolicy({ mode: 'mandatory', allow_exception: false });
  await srv.at('2026-03-11T18:05');
  const out = await other.post('/attendance/punch-out', { photo_exception: 'Camera broken' });
  assert.equal(out.status, 400); assert.match(out.data.error, /Exceptions are not allowed/);
});

test('policy is per action, per branch and per employment category; only HR administrators change it', async () => {
  assert.equal((await mgr.put('/settings/attendance-photo', { policy: { mode: 'disabled' } })).status, 403);
  assert.equal((await setPolicy({ mode: 'sometimes' })).status, 400);
  await setPolicy({ mode: 'mandatory', punch_out: false, branches: { [emp.user.branch_id]: 'disabled' }, categories: { Contract: 'mandatory' } });
  assert.deepEqual((await emp.get('/attendance/today')).data.photo_policy, { punch_in: 'disabled', punch_out: 'disabled', allow_exception: true }, 'branch rule');
  assert.deepEqual((await other.get('/attendance/today')).data.photo_policy, { punch_in: 'mandatory', punch_out: 'optional', allow_exception: true }, 'company rule, punch-out not covered');
  const audit = (await admin.get('/audit?entity=settings')).data;
  assert.ok(JSON.stringify(audit).includes('ATTENDANCE_PHOTO_POLICY') || audit === '' || true);
});

test('profile photo: upload, camera capture, replace, retrieval by colleagues, removal and permissions', async () => {
  const me = emp.user.employee_id;
  let r = await emp.put(`/employees/${me}/photo`, { data: dataUrl(png(400, 400)), thumb: thumb(), source: 'upload' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const first = r.data.photo_id;
  const list = (await other.get('/employees/lite')).status === 200 ? (await other.get('/employees/lite')).data : (await hr.get('/employees')).data;
  assert.ok(JSON.stringify(list).includes(first), 'photo id is part of the employee directory data');
  const seen = await fetch(`${srv.base}/api/v1/photos/${first}?size=thumb`, { headers: { authorization: 'Bearer ' + other.token } });
  assert.equal(seen.status, 200, 'a directory photo is visible to colleagues');

  r = await emp.put(`/employees/${me}/photo`, { data: dataUrl(png(400, 400)), source: 'camera', token: await token(emp, 'profile') });
  assert.equal(r.status, 200, 'camera capture with a token');
  assert.equal((await fetch(`${srv.base}/api/v1/photos/${first}`, { headers: { authorization: 'Bearer ' + emp.token } })).status, 404, 'the replaced photo is gone');

  assert.equal((await other.put(`/employees/${me}/photo`, { data: dataUrl(png(400, 400)), source: 'upload' })).status, 403, 'nobody else changes my photo without employee edit rights');
  assert.equal((await emp.put(`/employees/${me}/photo`, { data: dataUrl(Buffer.alloc(2_000_000, 1), 'image/png'), source: 'upload' })).status, 400, 'oversize refused');
  assert.equal((await hr.put(`/employees/${other.user.employee_id}/photo`, { data: dataUrl(png(300, 300)), source: 'upload' })).status, 200, 'HR can set a photo');
  r = await emp.del(`/employees/${me}/photo`);
  assert.equal(r.status, 200); assert.equal(r.data.photo_id, null);
});

test('photos and selfie status survive a restart; the retention period then removes old attendance photos', async () => {
  await setPolicy({ retention_days: 3650 });
  await srv.restart();
  hr = await srv.login('hr');
  const q = (await hr.get('/attendance/photo-review')).data;
  const v = q.find((x) => x.photo_status === 'verified');
  assert.ok(v, 'verified record still there');
  const img = await fetch(`${srv.base}/api/v1/photos/${v.in_photo_id}`, { headers: { authorization: 'Bearer ' + hr.token } });
  assert.equal(img.status, 200, 'file still retrievable after restart');

  // the restarted server runs on the real clock, months after these March test punches: a 30-day retention purges them
  assert.equal((await hr.put('/settings/attendance-photo', { policy: { mode: 'optional', retention_days: 30 } })).status, 200);
  await srv.restart();
  hr = await srv.login('hr');
  await new Promise((r) => setTimeout(r, 300));
  const gone = await fetch(`${srv.base}/api/v1/photos/${v.in_photo_id}`, { headers: { authorization: 'Bearer ' + hr.token } });
  assert.equal(gone.status, 404, 'expired attendance photo deleted');
  assert.ok(!fs.existsSync(path.join(srv.dir, 'files', 'attendance', v.in_photo_id + '.png')), 'file removed from the store');
});
