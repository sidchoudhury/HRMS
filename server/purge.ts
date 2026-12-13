// Removes the sample ("demo") content that older installs were seeded with, without touching real employee or business records.
import { all, get, run, tx, getSetting, setSetting, createBackup } from './db.ts';
import { audit, ist, HttpError } from './util.ts';
import type { SessionUser } from './util.ts';
import { DEMO_DISABLED } from './auth.ts';
import { ensureBalances } from './domain.ts';
import { COLLECTIONS } from '../shared/collections.ts';

const code = (n: number) => 'emp' + String(n).padStart(3, '0');
/** EMP001–EMP005 are the demo login profiles, EMP006–EMP012 were sample staff. Seed ids are fixed, so real records can never match. */
const DEMO_LOGIN_EMP = [1, 2, 3, 4, 5].map((n) => 'emp_' + code(n));
const SAMPLE_EMP = [6, 7, 8, 9, 10, 11, 12].map((n) => 'emp_' + code(n));
const SEED_ASSET_TAGS = ['ZKC-LT-001', 'ZKC-LT-002', 'ZKC-MB-001', 'ZKC-LT-003', 'ZKC-SIM-004'];
const SEED_TOOL_IDS = ['ETL-001', 'ETL-002', 'ETL-003'];
/** configuration a demo administrator may have set up for real use: never removed */
const CONFIG_MODULES = new Set(['masters', 'shifts_holidays', 'rules', 'birthday_templates']);
const CONFIG_COLLECTIONS = COLLECTIONS.filter((c) => CONFIG_MODULES.has(c.module) || c.name === 'privacy-configs').map((c) => c.name);

const marks = (a: unknown[]) => a.map(() => '?').join(',');

export interface PurgeResult { backup: string | null; removed: Record<string, number>; demo_logins: 'kept' | 'removed' }

export function purgeDemoData(actor: SessionUser | null, opts: { ip?: string; backup?: boolean } = {}): PurgeResult {
  // The five demo logins stay usable while demo accounts are enabled; with DISABLE_DEMO_ACCOUNTS=true their profiles go too.
  const dropLogins = DEMO_DISABLED;
  if (dropLogins && !get("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' AND is_demo = 0")) throw new HttpError(409, 'An active non-demo Super Admin is required before demo logins can be removed.');
  const backup = opts.backup === false ? null : createBackup('predemopurge').name;

  const seedEmp = [...DEMO_LOGIN_EMP, ...SAMPLE_EMP];
  const dropEmp = dropLogins ? seedEmp : SAMPLE_EMP;
  const seedUsers = all(`SELECT id FROM users WHERE employee_id IN (${marks(seedEmp)})`, ...seedEmp).map((r) => r.id as string);
  const removed: Record<string, number> = {};
  const del = (label: string, sql: string, ...p: unknown[]) => { removed[label] = (removed[label] ?? 0) + Number(run(sql, ...(p as never[]))?.changes ?? 0); };

  tx(() => {
    const E = marks(seedEmp);
    del('attendance', `DELETE FROM attendance WHERE employee_id IN (${E})`, ...seedEmp);
    del('payslips', `DELETE FROM payslips WHERE employee_id IN (${E})`, ...seedEmp);
    del('payroll_runs', 'DELETE FROM payroll_runs WHERE id NOT IN (SELECT DISTINCT run_id FROM payslips)');
    // keep remaining runs consistent with the payslips that are left
    for (const r of all('SELECT id, totals FROM payroll_runs')) {
      const s = get('SELECT count(*) n, coalesce(sum(gross),0) g, coalesce(sum(deductions),0) d, coalesce(sum(net),0) t FROM payslips WHERE run_id = ?', r.id)!;
      const old = r.totals ? JSON.parse(r.totals) : {};
      if (old.employees !== s.n) run('UPDATE payroll_runs SET totals = ? WHERE id = ?', JSON.stringify({ ...old, employees: s.n, gross: s.g, deductions: s.d, net: s.t }), r.id);
    }
    del('documents', `DELETE FROM documents WHERE employee_id IN (${E})`, ...seedEmp);
    del('gps_pings', `DELETE FROM gps_pings WHERE employee_id IN (${E})`, ...seedEmp);
    del('leave_balances', `DELETE FROM leave_balances WHERE employee_id IN (${E})`, ...seedEmp);
    if (seedUsers.length) del('notifications', `DELETE FROM notifications WHERE user_id IN (${marks(seedUsers)})`, ...seedUsers);

    del('records', `DELETE FROM records WHERE employee_id IN (${E})`, ...seedEmp);
    if (seedUsers.length) del('records', `DELETE FROM records WHERE created_by IN (${marks(seedUsers)}) AND employee_id IS NULL AND collection NOT IN (${marks(CONFIG_COLLECTIONS)})`, ...seedUsers, ...CONFIG_COLLECTIONS);
    del('records', `DELETE FROM records WHERE created_by IS NULL AND employee_id IS NULL AND collection = 'assets' AND json_extract(data, '$.tag') IN (${marks(SEED_ASSET_TAGS)})`, ...SEED_ASSET_TAGS);
    del('records', `DELETE FROM records WHERE created_by IS NULL AND employee_id IS NULL AND collection = 'lab-tools' AND json_extract(data, '$.tool_id') IN (${marks(SEED_TOOL_IDS)})`, ...SEED_TOOL_IDS);
    del('records', "DELETE FROM records WHERE created_by IS NULL AND collection = 'announcements' AND json_extract(data, '$.title') = 'Welcome to ZKC INDIA HRMS'");

    const D = marks(dropEmp);
    run(`UPDATE employees SET manager_id = NULL WHERE manager_id IN (${D})`, ...dropEmp);
    run(`DELETE FROM lifecycle WHERE employee_id IN (${D})`, ...dropEmp);
    run(`UPDATE users SET employee_id = NULL WHERE is_demo = 0 AND role = 'super_admin' AND employee_id IN (${D})`, ...dropEmp); // administrator login that took over a demo address
    del('users', `DELETE FROM users WHERE employee_id IN (${D})`, ...dropEmp);
    del('employees', `DELETE FROM employees WHERE id IN (${D})`, ...dropEmp);

    if (!dropLogins) {
      // demo login profiles stay, but without the fabricated personal / bank identifiers
      run(`UPDATE employees SET phone = NULL, dob = NULL, bank_name = NULL, bank_account = NULL, ifsc = NULL, pan = NULL, aadhaar = NULL, uan = NULL, address = NULL, emergency_contact = NULL
        WHERE id IN (${marks(DEMO_LOGIN_EMP)}) AND ifsc = 'SBIN0001083' AND bank_name = 'State Bank of India'`, ...DEMO_LOGIN_EMP);
      for (const id of DEMO_LOGIN_EMP) if (get('SELECT id FROM employees WHERE id = ?', id)) ensureBalances(id, ist().year);
    }
    const company = getSetting<Record<string, unknown>>('company', {});
    if (company.signatory_name === 'Priya Das') setSetting('company', { ...company, signatory_name: '', signatory_title: '' });
    setSetting('demo_data_removed', true);
    if (dropLogins) setSetting('demo_profiles_removed', true);
    audit(actor, 'DEMO_DATA_REMOVED', 'system', null, { backup, removed, demo_logins: dropLogins ? 'removed' : 'kept' }, { ip: opts.ip });
  });
  return { backup, removed, demo_logins: dropLogins ? 'removed' : 'kept' };
}
