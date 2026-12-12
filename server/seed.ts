// First-run bootstrap: canonical branch master, demo accounts, default shift, statutory holidays and starter records.
import crypto from 'node:crypto';
import { all, get, run, now, uid, tx, getSetting, setSetting, createBackup } from './db.ts';
import { ist, addDays, dow, istToIso, monthDays, audit } from './util.ts';
import { recs } from './domain.ts';
import { hashPassword, verifyPassword, DEMO_ACCOUNTS, DEMO_DISABLED, tempPassword } from './auth.ts';
import { ensureBalances, evaluateAttendance } from './domain.ts';
import { createLifecycle } from './routes.ts';
import { insertRecord } from './engine.ts';
import { COLLECTION_MAP } from '../shared/collections.ts';
import type { Role } from '../shared/collections.ts';

const BRANCHES = [
  { id: 'br_lcjdv01', code: 'LCJDV01', name: 'Lightcircle Jaidev Vihar', address: 'Jaidev Vihar, Bhubaneswar, Odisha 751013', lat: 20.2969, lng: 85.8206 },
  { id: 'br_bbsr01', code: 'BBSR01', name: 'Lightcircle Bapuji Nagar', address: 'Bapuji Nagar, Bhubaneswar, Odisha 751009', lat: 20.2553, lng: 85.8412 },
  { id: 'br_zhbn01', code: 'ZHBN01', name: 'Zumia Homes Bapuji Nagar', address: 'Janpath Road, Bapuji Nagar, Bhubaneswar, Odisha 751009', lat: 20.2579, lng: 85.8389 },
];

interface SeedEmp { code: string; name: string; email: string; role: Role; branch: string; dept: string; desig: string; gross: number; doj: string; dob: string; gender: string; mgr?: string; fresh?: boolean }
const EMPLOYEES: SeedEmp[] = [
  { code: 'EMP001', name: 'Arjun Mohanty', email: 'admin@zkcindia.com', role: 'super_admin', branch: 'br_lcjdv01', dept: 'Management', desig: 'Managing Director', gross: 180000, doj: '2018-04-02', dob: '1980-06-14', gender: 'Male' },
  { code: 'EMP002', name: 'Priya Das', email: 'hr@zkcindia.com', role: 'hr', branch: 'br_lcjdv01', dept: 'Human Resources', desig: 'HR Manager', gross: 68000, doj: '2019-07-15', dob: '1988-12-18', gender: 'Female', mgr: 'EMP001' },
  { code: 'EMP003', name: 'Rakesh Sahoo', email: 'manager@zkcindia.com', role: 'manager', branch: 'br_bbsr01', dept: 'Operations', desig: 'Branch Manager', gross: 75000, doj: '2019-01-10', dob: '1985-03-22', gender: 'Male', mgr: 'EMP001' },
  { code: 'EMP004', name: 'Sneha Patnaik', email: 'finance@zkcindia.com', role: 'finance', branch: 'br_lcjdv01', dept: 'Finance & Accounts', desig: 'Finance Manager', gross: 82000, doj: '2020-02-03', dob: '1987-09-05', gender: 'Female', mgr: 'EMP001' },
  { code: 'EMP005', name: 'Amit Behera', email: 'employee@zkcindia.com', role: 'employee', branch: 'br_bbsr01', dept: 'Sales', desig: 'Sales Executive', gross: 32000, doj: '2022-12-12', dob: '1996-12-21', gender: 'Male', mgr: 'EMP003' },
  { code: 'EMP006', name: 'Sasmita Nayak', email: 'sasmita.nayak@zkcindia.com', role: 'employee', branch: 'br_bbsr01', dept: 'Sales', desig: 'Showroom Associate', gross: 19500, doj: '2023-06-01', dob: '1998-01-09', gender: 'Female', mgr: 'EMP003' },
  { code: 'EMP007', name: 'Bikash Jena', email: 'bikash.jena@zkcindia.com', role: 'employee', branch: 'br_bbsr01', dept: 'Electrical Projects', desig: 'Site Electrician', gross: 24000, doj: '2021-09-20', dob: '1993-07-30', gender: 'Male', mgr: 'EMP003' },
  { code: 'EMP008', name: 'Lipika Mishra', email: 'lipika.mishra@zkcindia.com', role: 'employee', branch: 'br_lcjdv01', dept: 'Design', desig: 'Lighting Designer', gross: 46000, doj: '2021-03-08', dob: '1992-12-28', gender: 'Female', mgr: 'EMP001' },
  { code: 'EMP009', name: 'Debasis Rout', email: 'debasis.rout@zkcindia.com', role: 'employee', branch: 'br_lcjdv01', dept: 'Electrical Projects', desig: 'Project Engineer', gross: 54000, doj: '2020-11-23', dob: '1990-05-17', gender: 'Male', mgr: 'EMP001' },
  { code: 'EMP010', name: 'Ananya Pradhan', email: 'ananya.pradhan@zkcindia.com', role: 'employee', branch: 'br_zhbn01', dept: 'Sales', desig: 'Property Consultant', gross: 38000, doj: '2022-05-16', dob: '1995-02-11', gender: 'Female', mgr: 'EMP001' },
  { code: 'EMP011', name: 'Subrat Swain', email: 'subrat.swain@zkcindia.com', role: 'employee', branch: 'br_zhbn01', dept: 'Operations', desig: 'Site Supervisor', gross: 28000, doj: '2023-01-09', dob: '1991-10-03', gender: 'Male', mgr: 'EMP001' },
  { code: 'EMP012', name: 'Itishree Parida', email: 'itishree.parida@zkcindia.com', role: 'employee', branch: 'br_zhbn01', dept: 'Customer Care', desig: 'CRM Executive', gross: 21000, doj: '', dob: '1999-08-25', gender: 'Female', mgr: 'EMP001', fresh: true },
];

/** deterministic pseudo-random in [0,1) so seeded history is stable across fresh installs */
const rnd = (key: string) => crypto.createHash('md5').update(key).digest().readUInt32BE(0) / 2 ** 32;

function seedOnce(): void {
  const t = now();
  const { date: today, month, year } = ist();
  for (const b of BRANCHES) run("INSERT INTO branches (id, code, name, city, state, address, lat, lng, geofence_m, active) VALUES (?,?,?, 'Bhubaneswar', 'Odisha', ?,?,?,200,1)", b.id, b.code, b.name, b.address, b.lat, b.lng);
  setSetting('company', { name: 'ZKC INDIA', legal_name: 'ZKC India Private Limited', address: 'Jaidev Vihar, Bhubaneswar, Odisha 751013', phone: '', email: 'hr@zkcindia.com', website: 'www.zkcindia.com',
    gstin: '', pan: '', pf_code: '', esi_code: '', cin: '', signatory_name: 'Priya Das', signatory_title: 'HR Manager' });

  const shift = insertRecord(COLLECTION_MAP.shifts, { branch_id: null, employee_id: null, created_by: null, data: { name: 'General Day Shift', start_time: '09:30', end_time: '18:30', grace_minutes: 15, weekly_off: 'Sunday', is_default: true } });

  const fixed: [string, string, string][] = [['01-26', 'Republic Day', 'National'], ['04-01', 'Utkal Divas (Odisha Day)', 'Regional'], ['05-01', 'May Day', 'National'], ['08-15', 'Independence Day', 'National'], ['10-02', 'Gandhi Jayanti', 'National'], ['12-25', 'Christmas', 'Festival']];
  for (const y of [year, year + 1]) for (const [md, name, type] of fixed) insertRecord(COLLECTION_MAP.holidays, { branch_id: null, employee_id: null, created_by: null, data: { name, date: `${y}-${md}`, type } });
  const hol = new Set(fixed.flatMap(([md]) => [`${year}-${md}`, `${year - 1}-${md}`]));

  const ids = new Map<string, string>();
  for (const e of EMPLOYEES) {
    const id = 'emp_' + e.code.toLowerCase();
    ids.set(e.code, id);
    const doj = e.fresh ? addDays(today, -12) : e.doj;
    const n = Number(e.code.slice(3));
    run(`INSERT INTO employees (id, code, name, email, phone, gender, dob, doj, department, designation, branch_id, manager_id, shift_id, employment_type, status, monthly_gross,
      bank_name, bank_account, ifsc, pan, aadhaar, uan, address, emergency_contact, notice_days, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'Full-time', ?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, e.code, e.name, e.email, `98610${String(10000 + n * 731).slice(0, 5)}`, e.gender, e.dob, doj, e.dept, e.desig, e.branch, e.mgr ? ids.get(e.mgr)! : null, shift.id, e.fresh ? 'probation' : 'active', e.gross,
      e.fresh ? null : 'State Bank of India', e.fresh ? null : `3${String(4120000000 + n * 91357)}`, e.fresh ? null : 'SBIN0001083', e.fresh ? null : `ABCPZ${String(1000 + n * 37)}K`, e.fresh ? null : String(410020003000 + n * 1117),
      e.fresh ? null : String(101200340000 + n * 53), 'Bhubaneswar, Odisha', 'Family · 9437000000', e.role === 'employee' ? 30 : 60, t, t);
    const demo = DEMO_ACCOUNTS.find((d) => d.email === e.email);
    run("INSERT INTO users (id, email, employee_id, role, password_hash, status, is_demo, created_at) VALUES (?,?,?,?,?,'active',?,?)", 'usr_' + e.code.toLowerCase(), e.email, id, e.role, hashPassword(demo?.password ?? tempPassword()), demo ? 1 : 0, t);
    createLifecycle(id, doj, !e.fresh);
    ensureBalances(id, year);

    // attendance history: previous month + current month up to yesterday (Mon–Sat, holidays excluded)
    const emp = get('SELECT * FROM employees WHERE id = ?', id)!;
    const prev = addDays(`${month}-01`, -1).slice(0, 7);
    for (const d of [...monthDays(prev), ...monthDays(month)]) {
      if (d >= today || d < doj || dow(d) === 0 || hol.has(d)) continue;
      const r = rnd(e.code + d);
      if (r < 0.035) continue; // unplanned absence
      const inMin = 9 * 60 + 12 + Math.floor(rnd('in' + e.code + d) * 30) + (r > 0.9 ? 22 : 0);
      const outMin = 18 * 60 + 25 + Math.floor(rnd('out' + e.code + d) * 40);
      const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const inIso = istToIso(d, hhmm(inMin)), outIso = istToIso(d, hhmm(outMin));
      const ev = evaluateAttendance(emp, d, inIso, outIso);
      run("INSERT INTO attendance (id, employee_id, date, punch_in, punch_out, status, work_minutes, late_minutes, source) VALUES (?,?,?,?,?,?,?,?, 'web')", uid('att'), id, d, inIso, outIso, ev.status, ev.work_minutes, ev.late_minutes);
    }
  }

  const rec = (c: string, data: Record<string, unknown>, o: { branch?: string | null; emp?: string | null; status?: string } = {}) =>
    insertRecord(COLLECTION_MAP[c], { branch_id: o.branch ?? null, employee_id: o.emp ?? null, status: o.status, created_by: null, data });
  rec('announcements', { title: 'Welcome to ZKC INDIA HRMS', category: 'Circular', publish_date: today, pinned: true, body: 'Attendance, leave, gate passes, payslips and helpdesk requests are now managed in this portal. Please punch in and out every working day.' });
  rec('policy-rules', { title: 'Working hours & grace period', category: 'Attendance', effective_date: `${year}-01-01`, description: 'General Day Shift is 09:30 to 18:30, Monday to Saturday. A 15 minute grace period applies; later punch-ins are marked Late. Punch-in after 13:30 or under 6 working hours is a Half Day.' });
  rec('policy-rules', { title: 'Leave entitlement', category: 'Leave', effective_date: `${year}-01-01`, description: 'Each calendar year: 12 Casual Leave (CL), 12 Sick Leave (SL) and 15 Earned Leave (EL). Leave must be applied in the HRMS and approved by the reporting manager or HR. Unapproved absence is treated as Loss of Pay.' });
  rec('policy-rules', { title: 'Staff movement during working hours', category: 'Conduct', effective_date: `${year}-01-01`, description: 'Any customer or branch visit during working hours requires an approved Gate Pass. Mark departure and return in the HRMS; the branch manager verifies the return.' });
  rec('privacy-configs', { setting: 'Location capture on punch', value: 'Enabled', description: 'Browser location is stored with web punches only when the employee grants permission.' });
  rec('privacy-configs', { setting: 'Continuous background tracking', value: 'Disabled', description: 'Live GPS is shared only while an employee explicitly turns on location sharing.' });
  rec('privacy-configs', { setting: 'Screenshot / keystroke monitoring', value: 'Disabled', description: 'The company does not capture screens or keystrokes.' });
  const a = (type: string, tag: string, model: string, serial: string, branch: string, empCode?: string) => rec('assets', { asset_type: type, tag, model, serial_no: serial, condition: 'Good',
    custody: empCode ? [{ employee: EMPLOYEES.find((x) => x.code === empCode)!.name, code: empCode, from: t, by: 'System (opening stock)' }] : [] }, { branch, emp: empCode ? ids.get(empCode) : null, status: empCode ? 'assigned' : 'available' });
  a('Laptop', 'ZKC-LT-001', 'Dell Latitude 5440', 'DL5440-7H2K9', 'br_lcjdv01', 'EMP002');
  a('Laptop', 'ZKC-LT-002', 'Lenovo ThinkPad E14', 'LN-E14-PF3X1', 'br_bbsr01', 'EMP003');
  a('Mobile Phone', 'ZKC-MB-001', 'Samsung Galaxy A35', '356938110045781', 'br_bbsr01', 'EMP005');
  a('Laptop', 'ZKC-LT-003', 'HP ProBook 440 G10', 'HP440-5CD3291', 'br_zhbn01');
  a('SIM Card', 'ZKC-SIM-004', 'Jio Postpaid', '8991860044012345678', 'br_zhbn01');
  const tool = (name: string, tool_id: string, make: string, due: string) => rec('lab-tools', { name, tool_id, make, location: 'Tools Lab — Rack A', calibration_due: due, custody: [] }, { branch: 'br_lcjdv01', status: 'available' });
  tool('Digital Insulation Tester (Megger)', 'ETL-001', 'Megger MIT525', addDays(today, 140));
  tool('Clamp Meter', 'ETL-002', 'Fluke 376 FC', addDays(today, 21));
  tool('Earth Resistance Tester', 'ETL-003', 'Kyoritsu 4105A', addDays(today, 75));
  audit(null, 'SYSTEM_INITIALISED', 'system', null, { branches: BRANCHES.length, employees: EMPLOYEES.length });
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

export function bootstrap(): void {
  if (!getSetting<boolean>('seeded', false)) tx(() => { seedOnce(); setSetting('seeded', true); });
  // Existing database about to receive new seed data: take an atomic VACUUM INTO backup first.
  if (!getSetting<boolean>('birthday_templates_seeded', false) && get('SELECT count(*) c FROM employees')!.c > 0 && getSetting<boolean>('masters_seeded', false)) {
    try { console.log(`[bootstrap] Pre-update backup created: ${createBackup('preupdate').name}`); } catch (e) { console.warn('[bootstrap] Pre-update backup skipped:', (e as Error).message); }
  }
  ensureMasters();
  ensureBirthdayTemplates();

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
    if (existing) run("UPDATE users SET role = 'super_admin', status = 'active', password_hash = ? WHERE id = ?", hashPassword(pw), existing.id);
    else run("INSERT INTO users (id, email, employee_id, role, password_hash, status, must_change, created_at) VALUES (?,?,NULL,'super_admin',?,'active',1,?)", uid('usr'), email, hashPassword(pw), now());
    console.log(`\n[bootstrap] Demo accounts are disabled. Administrator login: ${email}${process.env.ADMIN_PASSWORD ? '' : ' / one-time password: ' + pw}\n`);
  }
  // housekeeping
  run('DELETE FROM refresh_tokens WHERE expires_at < ?', new Date(Date.now() - 7 * 864e5).toISOString());
  for (const e of all("SELECT id FROM employees WHERE status != 'exited'")) ensureBalances(e.id, ist().year);
}
