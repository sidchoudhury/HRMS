// Custom roles created by authorised administrators (Role Permissions → Create New Role).
// A custom role is a named set of allowed module actions, using the same module/action vocabulary as the RBAC matrix.
// It can only NARROW access: a user who holds custom roles keeps the actions allowed by their access profile (users.role)
// AND by at least one of their custom roles. It never adds an action the access profile does not already allow, so
// assigning a custom role can never escalate privileges. New roles start with no permissions.
// Shared by the server (authoritative validation) and the client (instant form feedback).
import { MODULES, ROLES, ROLE_LABEL } from './collections.ts';
import { BUSINESS_ROLES } from './roles.ts';

/** Prefix of every custom role key stored in user_roles.role; built-in business role keys never contain ':' */
export const CUSTOM_ROLE_PREFIX = 'custom:';
/** Modules a custom role never changes: they always follow the access profile (home page, lock-out protection, fixed rules) */
export const FIXED_MODULES = ['dashboard', 'permissions', 'settings', 'birthday_templates'];
export const CUSTOM_ROLE_MODULES = MODULES.filter((m) => !FIXED_MODULES.includes(m.key));
export const ROLE_NAME_MAX = 50;
export const ROLE_DESCRIPTION_MAX = 300;

export interface CustomRole { key: string; name: string; description: string; permissions: Record<string, string[]>; created_at: string; created_by_name?: string | null; active: boolean; holders: number; updated_at?: string | null }

/** Comparison form of a role name: case, spaces and punctuation are ignored ("Site  Auditor" = "site-auditor") */
export const normRoleName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export const cleanRoleName = (s: string): string => s.trim().replace(/\s+/g, ' ');

// Built-in access profiles and business roles are reserved, as are names that would pass a custom role off as one of them.
const RESERVED = new Set([
  ...ROLES, ...Object.values(ROLE_LABEL), ...BUSINESS_ROLES.flatMap((r) => [r.key, r.label]),
  'Owner', 'Admin', 'Administrator', 'Super Admin', 'Super Administrator', 'Root', 'System', 'HR', 'Finance', 'Director',
].map(normRoleName));
const RESERVED_PARTS = ['owner', 'superadmin', 'superadministrator', 'technicaladmin'];

/** null when the name is acceptable, otherwise the reason it is not (uniqueness is checked by the server) */
export function roleNameProblem(raw: unknown): string | null {
  if (typeof raw !== 'string') return 'Enter a role name.';
  const name = cleanRoleName(raw);
  if (!name) return 'Enter a role name.';
  if (name.length < 3 || name.length > ROLE_NAME_MAX) return `Role name must be 3 to ${ROLE_NAME_MAX} characters.`;
  const n = normRoleName(name);
  if (RESERVED.has(n) || RESERVED_PARTS.some((p) => n.includes(p))) return `“${name}” is reserved for a built-in role. Choose a different name.`;
  if (!/^[A-Za-z][A-Za-z0-9 &()/.-]*$/.test(name)) return 'Role name must start with a letter and use only letters, numbers, spaces and & ( ) / . -';
  return null;
}
