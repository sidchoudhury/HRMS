// Business roles and employee privacy levels.
// A user keeps exactly one base access profile (users.role: super_admin | hr | manager | finance | employee), which drives the
// module/action matrix. Business roles are held in user_roles (a user may hold several) and add privacy capabilities on top.
// Business Owner is a business role, NOT the technical super administrator: super_admin alone never unlocks private employees,
// confidential salaries or the owner vault.
import type { Role } from './collections.ts';

export type Capability =
  | 'owner'          // full owner authority: private vault, privacy classification, grants, confidential salaries
  | 'conf_salary'    // may see Level 2 (confidential salary) amounts; never Level 3/4 without an individual grant
  | 'audit_read';    // read-only audit trail access

export interface BusinessRole { key: string; label: string; base: Role; caps: Capability[]; privileged?: boolean; note?: string }

export const BUSINESS_ROLES: BusinessRole[] = [
  { key: 'business_owner', label: 'Business Owner', base: 'super_admin', caps: ['owner'], privileged: true },
  { key: 'authorized_director', label: 'Authorized Director', base: 'super_admin', caps: ['owner'], privileged: true },
  { key: 'technical_admin', label: 'Technical Administrator', base: 'super_admin', caps: [], note: 'System configuration only; no private-employee or confidential-salary access' },
  { key: 'group_hr_head', label: 'Group HR Head', base: 'hr', caps: [] },
  { key: 'company_hr_manager', label: 'Company HR Manager', base: 'hr', caps: [] },
  { key: 'branch_hr_executive', label: 'Branch HR Executive', base: 'hr', caps: [] },
  { key: 'department_head', label: 'Department Head', base: 'manager', caps: [] },
  { key: 'reporting_manager', label: 'Reporting Manager', base: 'manager', caps: [] },
  { key: 'payroll_officer', label: 'Payroll Officer', base: 'finance', caps: [] },
  { key: 'confidential_payroll_officer', label: 'Confidential Payroll Officer', base: 'finance', caps: ['conf_salary'], privileged: true },
  { key: 'accountant', label: 'Accountant', base: 'finance', caps: [] },
  { key: 'payment_executor', label: 'Payment Executor', base: 'finance', caps: [] },
  { key: 'asset_administrator', label: 'Asset Administrator', base: 'hr', caps: [] },
  { key: 'recruitment_executive', label: 'Recruitment Executive', base: 'hr', caps: [] },
  { key: 'attendance_operator', label: 'Attendance Operator', base: 'hr', caps: [] },
  { key: 'compliance_officer', label: 'Compliance Officer', base: 'hr', caps: [] },
  { key: 'auditor', label: 'Auditor', base: 'finance', caps: ['audit_read'] },
  { key: 'employee', label: 'Employee', base: 'employee', caps: [] },
];
export const BUSINESS_ROLE = new Map(BUSINESS_ROLES.map((r) => [r.key, r]));
export const capsOf = (roles: string[]): Set<Capability> => new Set(roles.flatMap((r) => BUSINESS_ROLE.get(r)?.caps ?? []));

export type PrivacyLevel = 1 | 2 | 3 | 4;
export const PRIVACY_LEVELS: { level: PrivacyLevel; label: string; summary: string }[] = [
  { level: 1, label: 'Regular', summary: 'Normal HR visibility within branch scope.' },
  { level: 2, label: 'Confidential Salary', summary: 'Identity visible to HR; salary amounts visible only to the owner, Confidential Payroll Officers and individually granted users.' },
  { level: 3, label: 'Restricted', summary: 'Visible only to the owner and to users holding an individual grant.' },
  { level: 4, label: 'Owner Private', summary: 'Owner Private Employee Vault: excluded from HR directories, drop-downs, dashboards, attendance lists, payroll registers, reports, exports, general notifications and the org chart.' },
];
export const PRIVACY_LABEL: Record<number, string> = Object.fromEntries(PRIVACY_LEVELS.map((p) => [p.level, p.label]));
export const GRANT_SCOPES = ['profile', 'salary', 'attendance', 'documents'] as const;
export type GrantScope = typeof GRANT_SCOPES[number];
/** Statement printed on every general report/dashboard so readers know restricted records may be excluded */
export const SCOPE_STATEMENT = 'Reporting scope: employees visible to your access. Restricted and owner-private records are excluded unless you are authorised for them; confidential salary amounts are excluded from totals you are not authorised to see.';
