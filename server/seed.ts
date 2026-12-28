// First-run bootstrap: canonical branch master, default shift, statutory holidays and policy defaults. No sample business data is seeded;
// the five demo login profiles are created only while demo accounts are enabled.
import { photoHousekeeping } from './photos.ts';
import { bootstrapOwners } from './owner.ts';
import { all, get, run, now, uid, tx, getSetting, setSetting, createBackup } from './db.ts';
import { seedStatutoryRules } from './statutory.ts';
import { ist, audit } from './util.ts';
import { recs } from './domain.ts';
import { hashPassword, verifyPassword, DEMO_ACCOUNTS, DEMO_DISABLED, PREVIEW_ADMIN, tempPassword } from './auth.ts';
import { ensureBalances } from './domain.ts';
import { flagStalePunches } from './attendance.ts';
import { createLifecycle } from './routes.ts';
import { insertRecord } from './engine.ts';
import { COLLECTION_MAP } from '../shared/collections.ts';
import type { Role } from '../shared/collections.ts';

const BRANCHES = [
  { id: 'br_lcjdv01', code: 'LCJDV01', name: 'Lightcircle Jaidev Vihar', address: 'Jaidev Vihar, Bhubaneswar, Odisha 751013', lat: 20.2969, lng: 85.8206 },
  { id: 'br_bbsr01', code: 'BBSR01', name: 'Lightcircle Bapuji Nagar', address: 'Bapuji Nagar, Bhubaneswar, Odisha 751009', lat: 20.2553, lng: 85.8412 },
  { id: 'br_zhbn01', code: 'ZHBN01', name: 'Zumia Homes Bapuji Nagar', address: 'Janpath Road, Bapuji Nagar, Bhubaneswar, Odisha 751009', lat: 20.2579, lng: 85.8389 },
];

interface SeedEmp { code: string; name: string; email: string; role: Role; branch: string; dept: string; desig: string; gross: number; doj: string; dob: string; gender: string; mgr?: string }
/** Demo login profiles only (one per role). */
const EMPLOYEES: SeedEmp[] = [
  { code: 'EMP001', name: 'Arjun Mohanty', email: 'admin@zkcindia.com', role: 'super_admin', branch: 'br_lcjdv01', dept: 'Management', desig: 'Managing Director', gross: 180000, doj: '2018-04-02', dob: '1980-06-14', gender: 'Male' },
  { code: 'EMP002', name: 'Priya Das', email: 'hr@zkcindia.com', role: 'hr', branch: 'br_lcjdv01', dept: 'Human Resources', desig: 'HR Manager', gross: 68000, doj: '2019-07-15', dob: '1988-12-18', gender: 'Female', mgr: 'EMP001' },
  { code: 'EMP003', name: 'Rakesh Sahoo', email: 'manager@zkcindia.com', role: 'manager', branch: 'br_bbsr01', dept: 'Operations', desig: 'Branch Manager', gross: 75000, doj: '2019-01-10', dob: '1985-03-22', gender: 'Male', mgr: 'EMP001' },
  { code: 'EMP004', name: 'Sneha Patnaik', email: 'finance@zkcindia.com', role: 'finance', branch: 'br_lcjdv01', dept: 'Finance & Accounts', desig: 'Finance Manager', gross: 82000, doj: '2020-02-03', dob: '1987-09-05', gender: 'Female', mgr: 'EMP001' },
  { code: 'EMP005', name: 'Amit Behera', email: 'employee@zkcindia.com', role: 'employee', branch: 'br_bbsr01', dept: 'Sales', desig: 'Sales Executive', gross: 32000, doj: '2022-12-12', dob: '1996-12-21', gender: 'Male', mgr: 'EMP003' },
];

function seedOnce(): void {
  const t = now();
  const { year } = ist();
  for (const b of BRANCHES) run("INSERT INTO branches (id, code, name, city, state, address, lat, lng, geofence_m, active) VALUES (?,?,?, 'Bhubaneswar', 'Odisha', ?,?,?,200,1)", b.id, b.code, b.name, b.address, b.lat, b.lng);
  setSetting('company', { name: 'ZKC INDIA', legal_name: 'ZKC India Private Limited', address: 'Jaidev Vihar, Bhubaneswar, Odisha 751013', phone: '', email: 'hr@zkcindia.com', website: 'www.zkcindia.com',
    gstin: '', pan: '', pf_code: '', esi_code: '', cin: '', signatory_name: '', signatory_title: '' });

  const shift = insertRecord(COLLECTION_MAP.shifts, { branch_id: null, employee_id: null, created_by: null, data: { name: 'General Day Shift', start_time: '09:30', end_time: '18:30', grace_minutes: 15, weekly_off: 'Sunday', is_default: true } });

  const fixed: [string, string, string][] = [['01-26', 'Republic Day', 'National'], ['04-01', 'Utkal Divas (Odisha Day)', 'Regional'], ['05-01', 'May Day', 'National'], ['08-15', 'Independence Day', 'National'], ['10-02', 'Gandhi Jayanti', 'National'], ['12-25', 'Christmas', 'Festival']];
  for (const y of [year, year + 1]) for (const [md, name, type] of fixed) insertRecord(COLLECTION_MAP.holidays, { branch_id: null, employee_id: null, created_by: null, data: { name, date: `${y}-${md}`, type } });

  const ids = new Map<string, string>();
  for (const e of DEMO_DISABLED ? [] : EMPLOYEES) {
    const id = 'emp_' + e.code.toLowerCase();
    ids.set(e.code, id);
    run(`INSERT INTO employees (id, code, name, email, gender, doj, department, designation, branch_id, manager_id, shift_id, employment_type, status, monthly_gross, notice_days, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?, 'Full-time', 'active', ?,?,?,?)`,
      id, e.code, e.name, e.email, e.gender, e.doj, e.dept, e.desig, e.branch, e.mgr ? ids.get(e.mgr)! : null, shift.id, e.gross, e.role === 'employee' ? 30 : 60, t, t);
    const demo = DEMO_ACCOUNTS.find((d) => d.email === e.email)!;
    run("INSERT INTO users (id, email, employee_id, role, password_hash, status, is_demo, created_at) VALUES (?,?,?,?,?,'active',1,?)", 'usr_' + e.code.toLowerCase(), e.email, id, e.role, hashPassword(demo.password), t);
    createLifecycle(id, e.doj, true);
    ensureBalances(id, year);
  }

  const rec = (c: string, data: Record<string, unknown>, o: { branch?: string | null; emp?: string | null; status?: string } = {}) =>
    insertRecord(COLLECTION_MAP[c], { branch_id: o.branch ?? null, employee_id: o.emp ?? null, status: o.status, created_by: null, data });
  rec('policy-rules', { title: 'Working hours & grace period', category: 'Attendance', effective_date: `${year}-01-01`, description: 'General Day Shift is 09:30 to 18:30, Monday to Saturday. A 15 minute grace period applies; later punch-ins are marked Late. Punch-in after 13:30 or under 6 working hours is a Half Day.' });
  rec('policy-rules', { title: 'Leave entitlement', category: 'Leave', effective_date: `${year}-01-01`, description: 'Each calendar year: 12 Casual Leave (CL), 12 Sick Leave (SL) and 15 Earned Leave (EL). Leave must be applied in the HRMS and approved by the reporting manager or HR. Unapproved absence is treated as Loss of Pay.' });
  rec('policy-rules', { title: 'Staff movement during working hours', category: 'Conduct', effective_date: `${year}-01-01`, description: 'Any customer or branch visit during working hours requires an approved Gate Pass. Mark departure and return in the HRMS; the branch manager verifies the return.' });
  rec('privacy-configs', { setting: 'Location capture on punch', value: 'Enabled', description: 'Browser location is stored with web punches only when the employee grants permission.' });
  rec('privacy-configs', { setting: 'Continuous background tracking', value: 'Disabled', description: 'Live GPS is shared only while an employee explicitly turns on location sharing.' });
  rec('privacy-configs', { setting: 'Screenshot / keystroke monitoring', value: 'Disabled', description: 'The company does not capture screens or keystrokes.' });
  audit(null, 'SYSTEM_INITIALISED', 'system', null, { branches: BRANCHES.length, demo_logins: ids.size });
  setSetting('demo_data_removed', true);
  if (DEMO_DISABLED) setSetting('demo_profiles_removed', true);
}

/** Department / Designation masters start from the values already used on employee records */
function ensureMasters(): void {
  if (getSetting<boolean>('masters_seeded', false)) return;
  tx(() => {
    for (const [coll, col] of [['departments', 'department'], ['designations', 'designation']] as const) {
      if (recs(coll).length) continue;
      for (const r of all(`SELECT DISTINCT ${col} AS name, ${coll === 'designations' ? 'min(department)' : 'NULL'} AS dept FROM employees WHERE ${col} IS NOT NULL AND ${col} != '' GROUP BY ${col} ORDER BY ${col}`)) {
        insertRecord(COLLECTION_MAP[coll], { branch_id: null, employee_id: null, created_by: null, data: coll === 'departments' ? { name: r.name } : { name: r.name, department: r.dept } });
      }
    }
    setSetting('masters_seeded', true);
  });
}

function ensureBirthdayTemplates(): void {
  if (getSetting<boolean>('birthday_templates_seeded', false)) return;
  tx(() => {
    if (!recs('birthday-templates').length) {
      const def = COLLECTION_MAP['birthday-templates'];
      for (const d of [
        { name: 'Warm wishes', style: 'Emerald', message: 'Happy Birthday, {name}! Wishing you a wonderful year ahead filled with good health, happiness and success.', is_default: true },
        { name: 'Team celebration', style: 'Sunrise', message: 'Many happy returns of the day, {name}! The whole ZKC INDIA team is glad to have you with us. Have a fantastic birthday!', is_default: false },
        { name: 'Formal greeting', style: 'Classic', message: 'Dear {name}, on behalf of ZKC INDIA we extend our warmest birthday greetings and best wishes for the year ahead.', is_default: false },
      ]) insertRecord(def, { branch_id: null, employee_id: null, created_by: null, data: d });
    }
    setSetting('birthday_templates_seeded', true);
  });
}

/**
 * Owner hand-over / recovery, the supported way to (re)gain Super Administrator access without a working login:
 * set OWNER_EMAIL and a temporary OWNER_PASSWORD in the hosting settings and restart (redeploy). That login becomes an active
 * Super Administrator with the temporary password and must choose a new password at first sign-in; its old sessions are signed out.
 * It runs once per email + password pair (a salted scrypt check is kept, never the password), so a password changed afterwards is
 * not overwritten on the next start. Every hand-over is written to the audit trail. Remove both variables once signed in.
 */
function ownerHandover(): void {
  const email = (process.env.OWNER_EMAIL || '').trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
  const pw = process.env.OWNER_PASSWORD || '';
  if (!email && !pw) return;
  if (!email || !pw) { console.warn('[owner] Set both OWNER_EMAIL and OWNER_PASSWORD to hand over the owner login.'); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.warn('[owner] OWNER_EMAIL is not a valid email address; nothing changed.'); return; }
  if (pw.length < 8 || pw.length > 128 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) { console.warn('[owner] OWNER_PASSWORD must be at least 8 characters with a letter and a number; nothing changed.'); return; }
  const done = getSetting<{ check?: string } | null>('owner_handover', null);
  if (done?.check && verifyPassword(`${email}\n${pw}`, done.check)) return;     // this pair was applied before
  tx(() => {
    const existing = get('SELECT id FROM users WHERE lower(email) = ?', email);
    const id = existing?.id ?? uid('usr');
    if (existing) run("UPDATE users SET role = 'super_admin', status = 'active', is_demo = 0, must_change = 1, password_hash = ? WHERE id = ?", hashPassword(pw), id);
    else run("INSERT INTO users (id, email, employee_id, role, password_hash, status, must_change, created_at) VALUES (?,?,NULL,'super_admin',?,'active',1,?)", id, email, hashPassword(pw), now());
    run('UPDATE refresh_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND user_id = ?', now(), id);
    audit(null, 'OWNER_HANDOVER', 'user', id, { email, created: !existing, via: 'OWNER_EMAIL/OWNER_PASSWORD hosting settings' });
    setSetting('owner_handover', { email, at: now(), check: hashPassword(`${email}\n${pw}`) });
  });
  console.log(`[owner] ${email} is now a Super Administrator. A new password is required at first sign-in. Remove OWNER_EMAIL and OWNER_PASSWORD from the hosting settings.`);
}

export function bootstrap(): void {
  if (!getSetting<boolean>('seeded', false)) tx(() => { seedOnce(); setSetting('seeded', true); });
  // Existing database about to receive new seed data: take an atomic VACUUM INTO backup first.
  if (!getSetting<boolean>('birthday_templates_seeded', false) && get('SELECT count(*) c FROM employees')!.c > 0 && getSetting<boolean>('masters_seeded', false)) {
    try { console.log(`[bootstrap] Pre-update backup created: ${createBackup('preupdate').name}`); } catch (e) { console.warn('[bootstrap] Pre-update backup skipped:', (e as Error).message); }
  }
  ensureMasters();
  ensureBirthdayTemplates();
  seedStatutoryRules();

  // Demo accounts are available in dev and published builds unless DISABLE_DEMO_ACCOUNTS=true
  // When enabled, every demo login is re-activated on startup (whatever state it was left in) with its published password and role.
  const revived = Number(run("UPDATE users SET status = ? WHERE is_demo = 1 AND status != ?", DEMO_DISABLED ? 'disabled' : 'active', DEMO_DISABLED ? 'disabled' : 'active')?.changes ?? 0);
  if (!DEMO_DISABLED) {
    if (revived) console.log(`[bootstrap] Re-activated ${revived} demo account(s).`);
    for (const d of DEMO_ACCOUNTS) {
      const row = get('SELECT id, password_hash FROM users WHERE email = ? AND is_demo = 1', d.email);
      if (row && !verifyPassword(d.password, row.password_hash)) run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?', hashPassword(d.password), row.id);
    }
  }
  if (DEMO_DISABLED) run('UPDATE refresh_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE is_demo = 1)', now());
  else for (const d of DEMO_ACCOUNTS) run("UPDATE users SET role = ? WHERE email = ? AND is_demo = 1", d.role, d.email);
  if (!get("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'")) {
    const email = (process.env.ADMIN_EMAIL || 'owner@zkcindia.com').toLowerCase();
    const pw = process.env.ADMIN_PASSWORD || tempPassword();
    const existing = get('SELECT id FROM users WHERE email = ?', email);
    if (existing) run("UPDATE users SET role = 'super_admin', status = 'active', is_demo = 0, must_change = ?, password_hash = ? WHERE id = ?", PREVIEW_ADMIN ? 0 : 1, hashPassword(pw), existing.id);
    else run("INSERT INTO users (id, email, employee_id, role, password_hash, status, must_change, created_at) VALUES (?,?,NULL,'super_admin',?,'active',?,?)", uid('usr'), email, hashPassword(pw), PREVIEW_ADMIN ? 0 : 1, now());
    console.log(`\n[bootstrap] Demo accounts are disabled. Administrator login: ${email}${process.env.ADMIN_PASSWORD ? '' : ' / one-time password: ' + pw}\n`);
  }
  ownerHandover();
  // housekeeping
  flagStalePunches();
  try { bootstrapOwners(); } catch (e) { console.warn('[owner] bootstrap skipped:', (e as Error).message); }
  void photoHousekeeping().catch((e) => console.warn('[photos] housekeeping skipped:', (e as Error).message));
  run('DELETE FROM refresh_tokens WHERE expires_at < ?', new Date(Date.now() - 7 * 864e5).toISOString());
  for (const e of all("SELECT id FROM employees WHERE status != 'exited'")) ensureBalances(e.id, ist().year);
}
