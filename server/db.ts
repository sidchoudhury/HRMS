import { clockNow } from './clock.ts';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.HRMS_DATA_DIR || 'data');
export const DB_FILE = path.join(DATA_DIR, 'zkc_hrms.sqlite');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');

let _db: DatabaseSync;
/** bumped whenever the database file itself is replaced (restore / cloud reload), so callers can tell the connection changed */
export let dbGeneration = 0;
type P = string | number | null | bigint | Uint8Array;
export type Row = Record<string, any>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, city TEXT, state TEXT, address TEXT,
  lat REAL, lng REAL, geofence_m INTEGER NOT NULL DEFAULT 200, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS banks (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, branch_name TEXT, ifsc TEXT, account_no TEXT,
  active INTEGER NOT NULL DEFAULT 1, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, phone TEXT, gender TEXT,
  dob TEXT, doj TEXT NOT NULL, department TEXT, designation TEXT,
  branch_id TEXT NOT NULL REFERENCES branches(id), manager_id TEXT REFERENCES employees(id), shift_id TEXT,
  employment_type TEXT DEFAULT 'Full-time', status TEXT NOT NULL DEFAULT 'active',
  monthly_gross REAL NOT NULL DEFAULT 0, bank_name TEXT, bank_account TEXT, ifsc TEXT, pan TEXT, aadhaar TEXT, uan TEXT, esi_no TEXT,
  address TEXT, emergency_contact TEXT, personal_email TEXT, official_phone TEXT, notice_days INTEGER NOT NULL DEFAULT 30, exit_date TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, employee_id TEXT REFERENCES employees(id), role TEXT NOT NULL,
  password_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', token_version INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0, must_change INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_login TEXT
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT, remember INTEGER NOT NULL DEFAULT 0, user_agent TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE IF NOT EXISTS role_permissions (role TEXT NOT NULL, module TEXT NOT NULL, actions TEXT NOT NULL, PRIMARY KEY (role, module));
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor_id TEXT, actor_name TEXT, actor_role TEXT, action TEXT NOT NULL,
  entity TEXT NOT NULL, entity_id TEXT, branch_id TEXT, details TEXT, ip TEXT, prev_hash TEXT, hash TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is immutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs is immutable'); END;
CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL, punch_in TEXT, punch_out TEXT,
  status TEXT NOT NULL DEFAULT 'present', work_minutes INTEGER NOT NULL DEFAULT 0, late_minutes INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'web', in_lat REAL, in_lng REAL, out_lat REAL, out_lng REAL, note TEXT,
  UNIQUE (employee_id, date)
);
CREATE TABLE IF NOT EXISTS leave_balances (
  employee_id TEXT NOT NULL REFERENCES employees(id), year INTEGER NOT NULL, type TEXT NOT NULL, allotted REAL NOT NULL, used REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (employee_id, year, type)
);
CREATE TABLE IF NOT EXISTS payroll_runs (
  id TEXT PRIMARY KEY, month TEXT NOT NULL UNIQUE, status TEXT NOT NULL, processed_by TEXT, processed_at TEXT,
  approved_by TEXT, approved_at TEXT, remarks TEXT, totals TEXT
);
CREATE TABLE IF NOT EXISTS payslips (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE, employee_id TEXT NOT NULL REFERENCES employees(id),
  branch_id TEXT, month TEXT NOT NULL, data TEXT NOT NULL, gross REAL NOT NULL, deductions REAL NOT NULL, net REAL NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'unpaid', payment_mode TEXT, payment_ref TEXT, payment_date TEXT, paid_by TEXT, paid_at TEXT,
  UNIQUE (run_id, employee_id)
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), type TEXT NOT NULL, doc_number TEXT, file_name TEXT, mime TEXT, content BLOB,
  status TEXT NOT NULL DEFAULT 'submitted', remarks TEXT, uploaded_by TEXT, uploaded_at TEXT, verified_by TEXT, verified_at TEXT
);
CREATE TABLE IF NOT EXISTS lifecycle (
  employee_id TEXT PRIMARY KEY REFERENCES employees(id), milestones TEXT NOT NULL, checklist TEXT NOT NULL,
  onboarding_status TEXT NOT NULL DEFAULT 'in_progress', onboarding_completed_at TEXT, onboarding_completed_by TEXT,
  provisioning TEXT NOT NULL, acknowledged_at TEXT, ack_name TEXT,
  probation_end TEXT, probation_status TEXT NOT NULL DEFAULT 'on_probation', probation_remarks TEXT, probation_by TEXT, extras TEXT
);
CREATE TABLE IF NOT EXISTS gps_pings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL REFERENCES employees(id), lat REAL NOT NULL, lng REAL NOT NULL,
  accuracy REAL, at TEXT NOT NULL, inside INTEGER
);
CREATE INDEX IF NOT EXISTS gps_emp_at ON gps_pings(employee_id, at);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT, link TEXT, read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, read);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY, collection TEXT NOT NULL, branch_id TEXT, employee_id TEXT, status TEXT, data TEXT NOT NULL,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS records_coll ON records(collection, employee_id);
`;

// Modules that keep reference data in the database (e.g. statutory rules) register here, so it is present after every open, migration and restore.
const openHooks: (() => void)[] = [];
export const afterOpen = (fn: () => void): void => { openHooks.push(fn); };
export function openDb(): void {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  _db = new DatabaseSync(DB_FILE);
  // HRMS_JOURNAL=delete keeps everything in the one database file (used by the cloud runtime, which stores that file in Postgres)
  const journal = String(process.env.HRMS_JOURNAL).toLowerCase() === 'delete' ? 'DELETE' : 'WAL';
  _db.exec(`PRAGMA journal_mode = ${journal}; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;`);
  dbGeneration++;
  _db.exec(SCHEMA);
  // additive migrations for databases created by an earlier version
  const cols = new Set((_db.prepare('PRAGMA table_info(employees)').all() as Row[]).map((c) => c.name));
  if (!(_db.prepare('PRAGMA table_info(lifecycle)').all() as Row[]).some((c) => c.name === 'extras')) _db.exec('ALTER TABLE lifecycle ADD COLUMN extras TEXT');
  for (const c of ['personal_email', 'official_phone']) if (!cols.has(c)) _db.exec(`ALTER TABLE employees ADD COLUMN ${c} TEXT`);
  if (!(_db.prepare('PRAGMA table_info(branches)').all() as Row[]).some((c) => c.name === 'company')) _db.exec('ALTER TABLE branches ADD COLUMN company TEXT');
  runMigrations();
  for (const fn of openHooks) fn();
}

// ───────── Versioned migrations ─────────
// Each migration runs once, in order, inside a transaction, and is recorded in schema_migrations.
// A database that already holds employees is copied with VACUUM INTO before the first pending migration runs.
/** `down` reverses a migration on a disposable copy (see scripts/migration-dryrun.ts); production never runs it automatically. */
export const MIGRATIONS: { version: number; name: string; up: string; down?: string }[] = [
  { version: 1, name: 'overnight shifts: scheduled shift window, overtime, early leave; branch time zone', up: `
    ALTER TABLE attendance ADD COLUMN shift_start TEXT;
    ALTER TABLE attendance ADD COLUMN shift_end TEXT;
    ALTER TABLE attendance ADD COLUMN overtime_minutes INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE attendance ADD COLUMN early_leave_minutes INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS attendance_open ON attendance(employee_id) WHERE punch_out IS NULL;
    ALTER TABLE branches ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';` },
  { version: 2, name: 'effective-dated statutory payroll rules with source and review record', up: `
    CREATE TABLE statutory_rules (id TEXT PRIMARY KEY, kind TEXT NOT NULL, jurisdiction TEXT NOT NULL, effective_from TEXT NOT NULL, effective_to TEXT,
      params TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unreviewed', created_by TEXT, created_at TEXT NOT NULL,
      reviewed_by TEXT, reviewed_at TEXT, review_notes TEXT);
    CREATE INDEX statutory_rules_lookup ON statutory_rules(kind, jurisdiction, effective_from);` },
  { version: 3, name: 'idempotent ERP posting outbox for payroll journals', up: `
    CREATE TABLE erp_postings (id TEXT PRIMARY KEY, idem_key TEXT NOT NULL UNIQUE, run_id TEXT NOT NULL, journal TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, external_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);` },
  { version: 4, name: 'profile photographs and attendance selfies (metadata only; bytes are in the private file store)', up: `
    ALTER TABLE employees ADD COLUMN photo_id TEXT;
    ALTER TABLE attendance ADD COLUMN in_photo_id TEXT;
    ALTER TABLE attendance ADD COLUMN out_photo_id TEXT;
    ALTER TABLE attendance ADD COLUMN in_accuracy REAL;
    ALTER TABLE attendance ADD COLUMN out_accuracy REAL;
    ALTER TABLE attendance ADD COLUMN photo_status TEXT;
    ALTER TABLE attendance ADD COLUMN photo_exception TEXT;
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('profile', 'attendance')), employee_id TEXT NOT NULL REFERENCES employees(id),
      attendance_id TEXT REFERENCES attendance(id), action TEXT CHECK (action IS NULL OR action IN ('punch_in', 'punch_out')),
      mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      file_key TEXT NOT NULL, thumb_key TEXT, capture_source TEXT NOT NULL CHECK (capture_source IN ('camera', 'upload')), capture_token TEXT UNIQUE,
      lat REAL, lng REAL, accuracy REAL, branch_id TEXT, shift_name TEXT, server_at TEXT NOT NULL,
      verification TEXT NOT NULL DEFAULT 'pending' CHECK (verification IN ('pending', 'verified', 'rejected', 'not_required')),
      reviewed_by TEXT, reviewed_at TEXT, review_note TEXT, created_by TEXT, created_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS photos_emp ON photos(employee_id, kind);
    CREATE UNIQUE INDEX IF NOT EXISTS photos_att_action ON photos(attendance_id, action) WHERE attendance_id IS NOT NULL AND deleted_at IS NULL;
    CREATE TABLE IF NOT EXISTS capture_tokens (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, employee_id TEXT, purpose TEXT NOT NULL, issued_at TEXT NOT NULL, used_at TEXT);
  ` },
  { version: 5, name: 'owner identity, business roles, employee privacy levels, individual access grants and access history (additive; every employee starts at Level 1)', up: `
    ALTER TABLE employees ADD COLUMN privacy_level INTEGER NOT NULL DEFAULT 1 CHECK (privacy_level BETWEEN 1 AND 4);
    ALTER TABLE employees ADD COLUMN app_access TEXT;
    CREATE INDEX IF NOT EXISTS employees_privacy ON employees(privacy_level) WHERE privacy_level > 1;
    CREATE TABLE IF NOT EXISTS user_roles (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL,
      granted_by TEXT, granted_at TEXT NOT NULL, revoked_by TEXT, revoked_at TEXT, note TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS user_roles_active ON user_roles(user_id, role) WHERE revoked_at IS NULL;
    CREATE TABLE IF NOT EXISTS employee_access_grants (
      id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), user_id TEXT NOT NULL REFERENCES users(id),
      scope TEXT NOT NULL CHECK (scope IN ('profile', 'salary', 'attendance', 'documents')), reason TEXT NOT NULL,
      granted_by TEXT NOT NULL, granted_at TEXT NOT NULL, expires_at TEXT, revoked_by TEXT, revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS grants_user ON employee_access_grants(user_id) WHERE revoked_at IS NULL;
    CREATE TABLE IF NOT EXISTS privacy_changes (
      id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), from_level INTEGER NOT NULL, to_level INTEGER NOT NULL,
      reason TEXT NOT NULL, impact TEXT NOT NULL, changed_by TEXT NOT NULL, changed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_stepups (user_id TEXT PRIMARY KEY, verified_at TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sensitive_access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, employee_id TEXT, action TEXT NOT NULL, outcome TEXT NOT NULL, ip TEXT
    );
    CREATE INDEX IF NOT EXISTS sal_emp ON sensitive_access_log(employee_id, at);
  `, down: `
    DROP TABLE IF EXISTS sensitive_access_log; DROP TABLE IF EXISTS owner_stepups; DROP TABLE IF EXISTS privacy_changes;
    DROP TABLE IF EXISTS employee_access_grants; DROP TABLE IF EXISTS user_roles;
    DROP INDEX IF EXISTS employees_privacy;
    ALTER TABLE employees DROP COLUMN app_access;
    ALTER TABLE employees DROP COLUMN privacy_level;
    DELETE FROM schema_migrations WHERE version = 5;
  ` },
  { version: 6, name: 'custom roles created by authorised administrators (additive; nobody is assigned, so no access changes)', up: `
    CREATE TABLE IF NOT EXISTS custom_roles (
      id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_norm TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
      permissions TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL
    );
  `, down: `
    DROP TABLE IF EXISTS custom_roles;
    DELETE FROM schema_migrations WHERE version = 6;
  ` },
  { version: 7, name: 'user & access management: per-user branch restriction, Front Desk kiosk opt-in, custom role activation (additive; no access changes)', up: `
    CREATE TABLE IF NOT EXISTS user_access (
      user_id TEXT PRIMARY KEY REFERENCES users(id), branch_ids TEXT, front_desk INTEGER NOT NULL DEFAULT 0, front_desk_branches TEXT,
      updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    ALTER TABLE custom_roles ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE custom_roles ADD COLUMN updated_at TEXT;
    ALTER TABLE custom_roles ADD COLUMN updated_by TEXT;
  `, down: `
    DROP TABLE IF EXISTS user_access;
    ALTER TABLE custom_roles DROP COLUMN updated_by;
    ALTER TABLE custom_roles DROP COLUMN updated_at;
    ALTER TABLE custom_roles DROP COLUMN active;
    DELETE FROM schema_migrations WHERE version = 7;
  ` },
  // ── Part 2 (each module owns one migration; all additive: new tables / nullable columns only) ──
  { version: 8, name: 'third-party workforce: parent companies, workers, attendance with correction history, payments (separate from employee payroll)', up: `
    CREATE TABLE IF NOT EXISTS tp_companies (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, contact_person TEXT, contact_phone TEXT, email TEXT, address TEXT,
      gstin TEXT UNIQUE, contract_start TEXT, contract_end TEXT, branch_ids TEXT NOT NULL DEFAULT '[]', service_type TEXT, status TEXT NOT NULL DEFAULT 'active',
      documents TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tp_workers (
      id TEXT PRIMARY KEY, worker_code TEXT NOT NULL UNIQUE, company_id TEXT NOT NULL REFERENCES tp_companies(id), name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT,
      designation TEXT, branch_id TEXT REFERENCES branches(id), site TEXT, joining_date TEXT, contract_end TEXT, photo_key TEXT, documents TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active', created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tp_workers_company ON tp_workers(company_id);
    CREATE TABLE IF NOT EXISTS tp_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL, from_status TEXT, to_status TEXT NOT NULL, reason TEXT, by_user TEXT, by_name TEXT, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tp_status_entity ON tp_status_history(entity, entity_id);
    CREATE TABLE IF NOT EXISTS tp_attendance (
      id TEXT PRIMARY KEY, worker_id TEXT NOT NULL REFERENCES tp_workers(id), company_id TEXT NOT NULL REFERENCES tp_companies(id), branch_id TEXT, site TEXT, date TEXT NOT NULL,
      status TEXT NOT NULL, check_in TEXT, check_out TEXT, approval TEXT NOT NULL DEFAULT 'pending', remarks TEXT, entered_by TEXT, approved_by TEXT, approved_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (worker_id, date)
    );
    CREATE INDEX IF NOT EXISTS tp_att_date ON tp_attendance(date);
    CREATE TABLE IF NOT EXISTS tp_attendance_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, attendance_id TEXT NOT NULL REFERENCES tp_attendance(id), action TEXT NOT NULL, previous TEXT, next TEXT, reason TEXT, by_user TEXT, by_name TEXT, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tp_payments (
      id TEXT PRIMARY KEY, payment_no TEXT NOT NULL UNIQUE, company_id TEXT NOT NULL REFERENCES tp_companies(id), worker_id TEXT REFERENCES tp_workers(id), period TEXT NOT NULL,
      attendance_ref TEXT, amount REAL NOT NULL, deductions REAL NOT NULL DEFAULT 0, net_amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'draft', payment_date TEXT,
      payment_method TEXT, payment_ref TEXT, failure_reason TEXT, history TEXT NOT NULL DEFAULT '[]', created_by TEXT, approved_by TEXT, approved_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS tp_pay_once ON tp_payments(company_id, COALESCE(worker_id, ''), period) WHERE status NOT IN ('cancelled', 'failed');
  `, down: `
    DROP TABLE IF EXISTS tp_payments; DROP TABLE IF EXISTS tp_attendance_history; DROP TABLE IF EXISTS tp_attendance; DROP TABLE IF EXISTS tp_status_history;
    DROP TABLE IF EXISTS tp_workers; DROP TABLE IF EXISTS tp_companies;
    DELETE FROM schema_migrations WHERE version = 8;
  ` },
  { version: 9, name: 'GPS tracking sessions (consent, gate-pass / site-visit authorisation), session-linked pings, site geofences', up: `
    CREATE TABLE IF NOT EXISTS gps_sessions (
      id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), source TEXT NOT NULL, source_id TEXT, status TEXT NOT NULL DEFAULT 'active', consent_at TEXT NOT NULL,
      device TEXT, started_at TEXT NOT NULL, stopped_at TEXT, stop_reason TEXT, stopped_by TEXT, created_by TEXT
    );
    CREATE INDEX IF NOT EXISTS gps_sessions_emp ON gps_sessions(employee_id, started_at);
    ALTER TABLE gps_pings ADD COLUMN session_id TEXT;
    CREATE INDEX IF NOT EXISTS gps_pings_session ON gps_pings(session_id, id);
    CREATE TABLE IF NOT EXISTS geofences (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, branch_id TEXT REFERENCES branches(id), site TEXT, lat REAL NOT NULL, lng REAL NOT NULL, radius_m INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS geofence_state (session_id TEXT NOT NULL, geofence_id TEXT NOT NULL, inside INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session_id, geofence_id));
  `, down: `
    DROP TABLE IF EXISTS geofence_state; DROP TABLE IF EXISTS geofences; DROP INDEX IF EXISTS gps_pings_session; ALTER TABLE gps_pings DROP COLUMN session_id; DROP TABLE IF EXISTS gps_sessions;
    DELETE FROM schema_migrations WHERE version = 9;
  ` },
  { version: 10, name: 'onboarding: 4-step registration drafts (idempotent employee creation); document versions kept instead of deleted on re-upload', up: `
    ALTER TABLE documents ADD COLUMN archived_at TEXT;
    ALTER TABLE documents ADD COLUMN archived_reason TEXT;
    CREATE TABLE IF NOT EXISTS onboarding_registrations (
      id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'draft', step INTEGER NOT NULL DEFAULT 1, data TEXT NOT NULL DEFAULT '{}', candidate_id TEXT,
      employee_id TEXT UNIQUE REFERENCES employees(id), created_by TEXT NOT NULL, created_by_name TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, submitted_at TEXT, submitted_by TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS onb_reg_candidate ON onboarding_registrations(candidate_id) WHERE candidate_id IS NOT NULL AND status != 'discarded';
  `, down: `
    DROP TABLE IF EXISTS onboarding_registrations; ALTER TABLE documents DROP COLUMN archived_reason; ALTER TABLE documents DROP COLUMN archived_at;
    DELETE FROM schema_migrations WHERE version = 10;
  ` },
  { version: 11, name: 'electrical tools lab: custody / handover history and physical lab audits', up: `
    CREATE TABLE IF NOT EXISTS tool_custody (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, employee_id TEXT NOT NULL REFERENCES employees(id), site TEXT, issued_at TEXT NOT NULL, expected_return TEXT, issued_by TEXT,
      acknowledged_at TEXT, ack_name TEXT, returned_at TEXT, return_condition TEXT, received_by TEXT, transferred_to TEXT, status TEXT NOT NULL DEFAULT 'active', remarks TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS tool_custody_active ON tool_custody(tool_id) WHERE status = 'active';
    CREATE TABLE IF NOT EXISTS tool_audits (
      id TEXT PRIMARY KEY, audit_date TEXT NOT NULL, branch_id TEXT, audited_by TEXT, audited_by_name TEXT, items TEXT NOT NULL, summary TEXT NOT NULL, remarks TEXT, created_at TEXT NOT NULL
    );
  `, down: `
    DROP TABLE IF EXISTS tool_audits; DROP TABLE IF EXISTS tool_custody;
    DELETE FROM schema_migrations WHERE version = 11;
  ` },
  // ── Front Desk Management (additive only: new fd_* tables and one nullable user_access column; no existing row is changed) ──
  { version: 12, name: 'front desk: visitors, inward / outward couriers, material register with partial returns, interview check-in, kiosk devices, numbering, reminder log', up: `
    ALTER TABLE user_access ADD COLUMN front_desk_mode TEXT;
    CREATE TABLE IF NOT EXISTS fd_sequences (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS fd_visitors (
      id TEXT PRIMARY KEY, mobile TEXT NOT NULL UNIQUE, name TEXT NOT NULL, company TEXT, visits INTEGER NOT NULL DEFAULT 0, last_visit_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fd_visits (
      id TEXT PRIMARY KEY, pass_no TEXT NOT NULL UNIQUE, qr_token TEXT NOT NULL UNIQUE, visitor_id TEXT NOT NULL REFERENCES fd_visitors(id), branch_id TEXT NOT NULL REFERENCES branches(id),
      name TEXT NOT NULL, mobile TEXT NOT NULL, company TEXT, category TEXT NOT NULL, purpose TEXT NOT NULL, host_employee_id TEXT REFERENCES employees(id), department TEXT,
      accompanying INTEGER NOT NULL DEFAULT 0, vehicle_no TEXT, expected_arrival TEXT, expected_departure TEXT, valid_until TEXT, checked_in_at TEXT, checked_out_at TEXT,
      status TEXT NOT NULL, photo_key TEXT, id_verification TEXT, remarks TEXT, source TEXT NOT NULL DEFAULT 'reception', candidate_id TEXT, interview_id TEXT,
      decision_by TEXT, decision_at TEXT, decision_reason TEXT, checkout_by TEXT, checkout_reason TEXT, receptionist_id TEXT, receptionist_name TEXT, retention_purged_at TEXT,
      history TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS fd_visits_branch ON fd_visits(branch_id, status);
    CREATE INDEX IF NOT EXISTS fd_visits_host ON fd_visits(host_employee_id, status);
    CREATE INDEX IF NOT EXISTS fd_visits_mobile ON fd_visits(mobile);
    CREATE INDEX IF NOT EXISTS fd_visits_created ON fd_visits(created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS fd_visits_inside_once ON fd_visits(visitor_id) WHERE status = 'checked_in';
    CREATE TABLE IF NOT EXISTS fd_couriers_in (
      id TEXT PRIMARY KEY, receipt_no TEXT NOT NULL UNIQUE, branch_id TEXT NOT NULL REFERENCES branches(id), received_at TEXT NOT NULL, courier_company TEXT NOT NULL,
      awb TEXT, awb_key TEXT, sender_name TEXT NOT NULL, sender_company TEXT, sender_phone TEXT, recipient_employee_id TEXT NOT NULL REFERENCES employees(id), department TEXT,
      package_type TEXT NOT NULL, packages INTEGER NOT NULL DEFAULT 1, package_condition TEXT NOT NULL, photo_key TEXT, received_by TEXT, received_by_name TEXT,
      storage_location TEXT, remarks TEXT, status TEXT NOT NULL, notified_at TEXT, collected_at TEXT, collected_by_employee_id TEXT REFERENCES employees(id), collected_by_name TEXT,
      on_behalf_of INTEGER NOT NULL DEFAULT 0, ack_method TEXT, ack_at TEXT, otp_hash TEXT, otp_expires_at TEXT, signature_key TEXT, handed_over_by TEXT,
      history TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS fd_cin_awb ON fd_couriers_in(awb_key) WHERE awb_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS fd_cin_branch ON fd_couriers_in(branch_id, status);
    CREATE INDEX IF NOT EXISTS fd_cin_recipient ON fd_couriers_in(recipient_employee_id, status);
    CREATE TABLE IF NOT EXISTS fd_couriers_out (
      id TEXT PRIMARY KEY, dispatch_no TEXT NOT NULL UNIQUE, branch_id TEXT NOT NULL REFERENCES branches(id), requested_by_employee_id TEXT REFERENCES employees(id), department TEXT,
      recipient_name TEXT NOT NULL, recipient_company TEXT, recipient_phone TEXT, address TEXT NOT NULL, city TEXT NOT NULL, state TEXT NOT NULL, pincode TEXT NOT NULL,
      courier_company TEXT, awb TEXT, awb_key TEXT, package_description TEXT NOT NULL, package_type TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 1, weight_kg REAL,
      charges REAL, payment_mode TEXT, expected_delivery TEXT, dispatched_at TEXT, dispatched_by TEXT, receipt_key TEXT, pod_key TEXT, delivered_at TEXT, status TEXT NOT NULL,
      remarks TEXT, history TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS fd_cout_awb ON fd_couriers_out(awb_key) WHERE awb_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS fd_cout_branch ON fd_couriers_out(branch_id, status);
    CREATE INDEX IF NOT EXISTS fd_cout_requester ON fd_couriers_out(requested_by_employee_id, status);
    CREATE TABLE IF NOT EXISTS fd_materials (
      id TEXT PRIMARY KEY, pass_no TEXT NOT NULL UNIQUE, qr_token TEXT NOT NULL UNIQUE, branch_id TEXT NOT NULL REFERENCES branches(id), direction TEXT NOT NULL CHECK (direction IN ('in','out')),
      txn_at TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, quantity REAL NOT NULL CHECK (quantity > 0), unit TEXT NOT NULL, serial_no TEXT, asset_id TEXT,
      item_condition TEXT, vendor TEXT, carrier_name TEXT, carrier_phone TEXT, vehicle_no TEXT, responsible_employee_id TEXT REFERENCES employees(id), department TEXT, purpose TEXT,
      returnable INTEGER NOT NULL DEFAULT 0, expected_return TEXT, returned_qty REAL NOT NULL DEFAULT 0, actual_return_at TEXT, status TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'not_required', approved_by TEXT, approved_at TEXT, approval_note TEXT, photo_key TEXT, challan_key TEXT,
      receptionist_id TEXT, receptionist_name TEXT, remarks TEXT, history TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL,
      CHECK (returned_qty >= 0 AND returned_qty <= quantity)
    );
    CREATE INDEX IF NOT EXISTS fd_mat_branch ON fd_materials(branch_id, status);
    CREATE INDEX IF NOT EXISTS fd_mat_resp ON fd_materials(responsible_employee_id);
    CREATE TABLE IF NOT EXISTS fd_material_returns (
      id TEXT PRIMARY KEY, material_id TEXT NOT NULL REFERENCES fd_materials(id), quantity REAL NOT NULL CHECK (quantity > 0), returned_at TEXT NOT NULL, item_condition TEXT,
      received_by TEXT, received_by_name TEXT, remarks TEXT
    );
    CREATE INDEX IF NOT EXISTS fd_mat_ret ON fd_material_returns(material_id);
    CREATE TABLE IF NOT EXISTS fd_interview_checkins (
      id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, interview_id TEXT NOT NULL, date TEXT NOT NULL, branch_id TEXT, status TEXT NOT NULL,
      arrived_at TEXT, started_at TEXT, completed_at TEXT, departed_at TEXT, visit_id TEXT REFERENCES fd_visits(id), history TEXT NOT NULL DEFAULT '[]',
      created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL, UNIQUE (candidate_id, interview_id)
    );
    CREATE INDEX IF NOT EXISTS fd_int_date ON fd_interview_checkins(date, branch_id);
    CREATE TABLE IF NOT EXISTS fd_devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, branch_id TEXT NOT NULL REFERENCES branches(id), token_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
      registered_by TEXT, registered_at TEXT NOT NULL, last_seen_at TEXT, revoked_by TEXT, revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS fd_idempotency (key TEXT PRIMARY KEY, user_id TEXT NOT NULL, response TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fd_notify_log (key TEXT PRIMARY KEY, at TEXT NOT NULL);
  `, down: `
    DROP TABLE IF EXISTS fd_notify_log; DROP TABLE IF EXISTS fd_idempotency; DROP TABLE IF EXISTS fd_devices; DROP TABLE IF EXISTS fd_interview_checkins;
    DROP TABLE IF EXISTS fd_material_returns; DROP TABLE IF EXISTS fd_materials; DROP TABLE IF EXISTS fd_couriers_out; DROP TABLE IF EXISTS fd_couriers_in;
    DROP TABLE IF EXISTS fd_visits; DROP TABLE IF EXISTS fd_visitors; DROP TABLE IF EXISTS fd_sequences;
    ALTER TABLE user_access DROP COLUMN front_desk_mode;
    DELETE FROM schema_migrations WHERE version = 12;
  ` },
];
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
function runMigrations(): void {
  _db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const done = new Set((_db.prepare('SELECT version FROM schema_migrations').all() as Row[]).map((r) => Number(r.version)));
  const pending = MIGRATIONS.filter((m) => !done.has(m.version));
  if (!pending.length) return;
  const hasData = Number((_db.prepare('SELECT count(*) c FROM employees').get() as Row).c) > 0;
  if (hasData) {
    const b = createBackup(`premigrate${pending[0].version}`);
    console.log(`[migrate] Backup before schema migration: ${b.name}`);
  }
  for (const m of pending) {
    _db.exec('BEGIN');
    try {
      _db.exec(m.up);
      _db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)').run(m.version, m.name, now());
      _db.exec('COMMIT');
      console.log(`[migrate] Applied ${m.version}: ${m.name}`);
    } catch (e) { _db.exec('ROLLBACK'); throw e; }
  }
}
/** number of rows changed on this connection so far */
export const totalChanges = (): number => Number((_db.prepare('SELECT total_changes() c').get() as Row).c);
/** close the connection, let the caller swap the database file, then open it again */
export function replaceDbFile(write: (file: string) => void): void {
  try { _db?.close(); } catch { /* not open */ }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const ext of ['', '-wal', '-shm', '-journal']) fs.rmSync(DB_FILE + ext, { force: true });
  write(DB_FILE);
  openDb();
}

export const all = (sql: string, ...p: P[]): Row[] => _db.prepare(sql).all(...p) as Row[];
export const get = (sql: string, ...p: P[]): Row | undefined => _db.prepare(sql).get(...p) as Row | undefined;
export const run = (sql: string, ...p: P[]) => _db.prepare(sql).run(...p);

let depth = 0;
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  _db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const out = fn();
    _db.exec('COMMIT');
    return out;
  } catch (e) {
    _db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

export const uid = (prefix = ''): string => (prefix ? prefix + '_' : '') + crypto.randomBytes(8).toString('hex');
export const now = (): string => clockNow().toISOString();

export function getSetting<T>(key: string, fallback: T): T {
  const r = get('SELECT value FROM settings WHERE key = ?', key);
  return r ? (JSON.parse(r.value) as T) : fallback;
}
export function setSetting(key: string, value: unknown): void {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

// ───────── Backups (atomic VACUUM INTO) ─────────
const SAFE = /^zkc_hrms_[0-9A-Za-z_-]+\.sqlite$/;
export function backupPath(name: string): string {
  if (!SAFE.test(name)) throw new Error('Invalid backup name');
  return path.join(BACKUP_DIR, name);
}
export function createBackup(label = 'manual'): { name: string; size: number } {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  let name = `zkc_hrms_${stamp}_${label.replace(/[^a-z0-9]/gi, '')}.sqlite`;
  for (let i = 2; fs.existsSync(backupPath(name)); i++) name = `zkc_hrms_${stamp}_${label.replace(/[^a-z0-9]/gi, '')}${i}.sqlite`; // two backups within the same second
  const file = backupPath(name);
  _db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return { name, size: fs.statSync(file).size };
}
export function listBackups(): { name: string; size: number; created_at: string }[] {
  return fs.readdirSync(BACKUP_DIR).filter((f) => SAFE.test(f)).map((f) => {
    const st = fs.statSync(path.join(BACKUP_DIR, f));
    return { name: f, size: st.size, created_at: st.mtime.toISOString() };
  }).sort((a, b) => b.created_at.localeCompare(a.created_at));
}
export function restoreBackup(name: string): void {
  const file = backupPath(name);
  if (!fs.existsSync(file)) throw new Error('Backup not found');
  // verify the backup is a healthy HRMS database before touching the live one
  const probe = new DatabaseSync(file, { readOnly: true });
  try {
    const ok = probe.prepare('PRAGMA integrity_check').get() as Row;
    const hasUsers = probe.prepare("SELECT count(*) c FROM sqlite_master WHERE name IN ('users','employees','audit_logs')").get() as Row;
    if (ok.integrity_check !== 'ok' || hasUsers.c !== 3) throw new Error('Backup failed integrity verification');
  } finally {
    probe.close();
  }
  createBackup('prerestore');
  _db.close();
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(DB_FILE + ext, { force: true });
  fs.copyFileSync(file, DB_FILE);
  openDb();
}
