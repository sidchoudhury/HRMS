// Upgrade of a database created by the previous version: automatic VACUUM INTO backup, versioned migration,
// row counts and money totals preserved, and a restore drill of the pre-migration backup on a disposable copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, makeEmployee } from './helpers.mjs';

const counts = (db) => Object.fromEntries(['employees', 'attendance', 'payroll_runs', 'payslips', 'audit_logs', 'records', 'users']
  .map((t) => [t, db.prepare(`SELECT count(*) c FROM ${t}`).get().c]));
const money = (db) => db.prepare('SELECT COALESCE(SUM(gross),0) g, COALESCE(SUM(net),0) n, COALESCE(SUM(deductions),0) d FROM payslips').get();

test('previous-version database upgrades with a backup, keeps every row and total, and the backup restores', async (t) => {
  const srv = await startServer();
  t.after(() => srv.clean());
  await srv.at('2026-02-10T10:00');
  const hr = await srv.login('hr'), fin = await srv.login('finance');
  for (let i = 0; i < 5; i++) await makeEmployee(hr, { monthly_gross: 20000 + i * 1000 });
  assert.equal((await fin.post('/payroll-runs', { month: '2026-01' })).status, 201);
  await srv.stop();

  // turn the database back into the previous version's shape (no migration table, no new columns)
  const file = path.join(srv.dir, 'zkc_hrms.sqlite');
  let db = new DatabaseSync(file);
  db.exec(`DROP TABLE schema_migrations; DROP INDEX IF EXISTS attendance_open; DROP TABLE statutory_rules; DROP TABLE erp_postings;
    ALTER TABLE attendance DROP COLUMN shift_start; ALTER TABLE attendance DROP COLUMN shift_end;
    ALTER TABLE attendance DROP COLUMN overtime_minutes; ALTER TABLE attendance DROP COLUMN early_leave_minutes; ALTER TABLE branches DROP COLUMN timezone;
    DROP TABLE photos; DROP TABLE capture_tokens; ALTER TABLE employees DROP COLUMN photo_id;
    ALTER TABLE attendance DROP COLUMN in_photo_id; ALTER TABLE attendance DROP COLUMN out_photo_id; ALTER TABLE attendance DROP COLUMN in_accuracy;
    ALTER TABLE attendance DROP COLUMN out_accuracy; ALTER TABLE attendance DROP COLUMN photo_status; ALTER TABLE attendance DROP COLUMN photo_exception;
    DROP TABLE sensitive_access_log; DROP TABLE owner_stepups; DROP TABLE privacy_changes; DROP TABLE employee_access_grants; DROP TABLE user_roles;
    DROP INDEX employees_privacy; ALTER TABLE employees DROP COLUMN app_access; ALTER TABLE employees DROP COLUMN privacy_level;
    DROP TABLE custom_roles; DROP TABLE user_access;
    DROP TABLE tp_payments; DROP TABLE tp_attendance_history; DROP TABLE tp_attendance; DROP TABLE tp_status_history; DROP TABLE tp_workers; DROP TABLE tp_companies;
    DROP TABLE geofence_state; DROP TABLE geofences; DROP INDEX gps_pings_session; ALTER TABLE gps_pings DROP COLUMN session_id; DROP TABLE gps_sessions;
    DROP TABLE onboarding_registrations; ALTER TABLE documents DROP COLUMN archived_reason; ALTER TABLE documents DROP COLUMN archived_at;
    DROP TABLE tool_audits; DROP TABLE tool_custody;
    DROP TABLE fd_notify_log; DROP TABLE fd_idempotency; DROP TABLE fd_devices; DROP TABLE fd_interview_checkins; DROP TABLE fd_material_returns; DROP TABLE fd_materials;
    DROP TABLE fd_couriers_out; DROP TABLE fd_couriers_in; DROP TABLE fd_visits; DROP TABLE fd_visitors; DROP TABLE fd_sequences;`);
  const before = counts(db), totals = money(db);
  db.close();

  await srv.restart();
  db = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.ok(db.prepare("SELECT 1 FROM pragma_table_info('attendance') WHERE name = 'shift_start'").get());
  assert.ok(db.prepare("SELECT 1 FROM pragma_table_info('branches') WHERE name = 'timezone'").get());
  for (const [table, col] of [['gps_pings', 'session_id'], ['documents', 'archived_at']]) assert.ok(db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col), `${table}.${col} added`);
  for (const table of ['tp_companies', 'tp_workers', 'tp_attendance', 'tp_payments', 'gps_sessions', 'geofences', 'onboarding_registrations', 'tool_custody', 'tool_audits', 'fd_visits', 'fd_visitors', 'fd_couriers_in', 'fd_couriers_out', 'fd_materials', 'fd_material_returns', 'fd_interview_checkins', 'fd_devices', 'fd_sequences']) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `${table} created`);
  assert.equal(db.prepare("SELECT count(*) c FROM statutory_rules WHERE status = 'unreviewed'").get().c, 5, 'statutory rules seeded as unreviewed');
  const after = counts(db);
  for (const k of Object.keys(before)) if (k !== 'audit_logs') assert.equal(after[k], before[k], `${k} rows preserved`);
  assert.deepEqual(money(db), totals, 'payslip gross / net / deductions totals unchanged');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  db.close();
  const backups = fs.readdirSync(path.join(srv.dir, 'backups')).filter((f) => f.includes('premigrate1'));
  assert.equal(backups.length, 1, 'one pre-migration backup');

  // restore drill on a disposable copy of the whole data folder
  const copy = fs.mkdtempSync(srv.dir + '-restore-');
  fs.cpSync(srv.dir, copy, { recursive: true });
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  const drill = await startServer({ HRMS_DATA_DIR: copy });
  t.after(() => drill.stop());
  const admin = await drill.login('admin');
  const r = await admin.post(`/backups/${backups[0]}/restore`, { confirm: 'RESTORE' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const restored = new DatabaseSync(path.join(copy, 'zkc_hrms.sqlite'), { readOnly: true });
  assert.deepEqual(money(restored), totals, 'restored totals match');
  assert.equal(restored.prepare('SELECT count(*) c FROM employees').get().c, before.employees);
  // the restored (old-shape) database is migrated again by the running server, so the app keeps working
  assert.equal((await admin.get('/employees')).status, 200);
  assert.equal((await admin.get('/statutory-rules')).data.length, 5, 'rules present after restoring an old-shape backup');
  restored.close();
});
