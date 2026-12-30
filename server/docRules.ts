// Onboarding Document Rules (System Settings → Onboarding Document Rules).
// Which onboarding documents are mandatory or optional before the Documents stage (03) and the Final Review (06) can be completed.
// Stored in the settings table; never in the browser. Changing or resetting the rules never touches uploaded documents.
import { getSetting, setSetting, now } from './db.ts';
import type { Row } from './db.ts';
import { bad } from './util.ts';
import type { SessionUser } from './util.ts';

export interface DocRule { key: string; label: string; description: string; required: boolean; enabled: boolean }

export const DEFAULT_DOC_RULES: DocRule[] = [
  { key: 'aadhaar', label: 'Aadhaar Card', description: 'Government identity and address proof (12-digit Aadhaar).', required: true, enabled: true },
  { key: 'pan', label: 'PAN Card', description: 'Income-tax PAN, needed for TDS on salary.', required: true, enabled: true },
  { key: 'bank', label: 'Bank Account Proof', description: 'Cancelled cheque or passbook page for salary credit.', required: true, enabled: true },
  { key: 'education', label: 'Educational Certificates', description: 'Highest qualification mark sheets and certificates.', required: false, enabled: true },
  { key: 'experience', label: 'Previous Employment & Relieving Letters', description: 'Experience, relieving or service certificates from earlier employers.', required: false, enabled: true },
  { key: 'offer_signed', label: 'Signed Offer / Appointment Letter', description: 'Countersigned offer or appointment letter.', required: false, enabled: true },
  { key: 'safety_trade', label: 'Safety & Trade Certifications', description: 'Electrical safety, trade licence or site-safety certificates.', required: false, enabled: true },
];
const KEY = 'onboarding_document_rules', HISTORY = 'onboarding_document_rules_history';

/** Current rules: stored values over the defaults, always in the default order and always all seven documents. */
export function docRules(): DocRule[] {
  const stored = getSetting<Partial<DocRule>[]>(KEY, []);
  return DEFAULT_DOC_RULES.map((d) => {
    const s = stored.find((x) => x?.key === d.key);
    return { ...d, required: typeof s?.required === 'boolean' ? s.required : d.required, enabled: typeof s?.enabled === 'boolean' ? s.enabled : d.enabled };
  });
}
export const ruleCounts = (rules = docRules()) => ({
  mandatory: rules.filter((r) => r.enabled && r.required).length,
  optional: rules.filter((r) => r.enabled && !r.required).length,
  disabled: rules.filter((r) => !r.enabled).length,
});
/** Documents that must be uploaded (Stage 03) and verified (Stage 06): enabled and mandatory. */
export const mandatoryDocs = (): DocRule[] => docRules().filter((r) => r.enabled && r.required);
export const docRuleHistory = (): Row[] => getSetting<Row[]>(HISTORY, []);

/** Super Administrator or HR. Managers and employees can read the rules but never change them. */
export const mayEditDocRules = (u: SessionUser): boolean => [u.role, ...(u.roles ?? [])].some((r) => r === 'super_admin' || r === 'hr');

const view = (r: DocRule) => `${r.enabled ? (r.required ? 'Mandatory' : 'Optional') : 'Disabled'}`;
function record(u: SessionUser, previous: DocRule[], next: DocRule[], action: 'updated' | 'reset'): Row[] {
  const changes = next.map((n) => ({ key: n.key, label: n.label, from: view(previous.find((p) => p.key === n.key)!), to: view(n) })).filter((c) => c.from !== c.to);
  const entry = { at: now(), by: u.name, by_id: u.id, action, changes,
    previous: previous.map(({ key, required, enabled }) => ({ key, required, enabled })), next: next.map(({ key, required, enabled }) => ({ key, required, enabled })) };
  setSetting(KEY, entry.next);
  setSetting(HISTORY, [entry, ...docRuleHistory()].slice(0, 200));
  return changes;
}

/** Saves a full set of seven rules. Unknown or missing documents are refused, so a partial request cannot silently drop a rule. */
export function saveDocRules(u: SessionUser, input: unknown): Row[] {
  if (!Array.isArray(input)) bad('Send the list of document rules.');
  const list = input as Row[];
  const keys = new Set(list.map((r) => r?.key));
  if (keys.size !== DEFAULT_DOC_RULES.length || DEFAULT_DOC_RULES.some((d) => !keys.has(d.key)) || list.length !== DEFAULT_DOC_RULES.length) bad('Send all seven onboarding documents exactly once.');
  for (const r of list) if (typeof r.required !== 'boolean' || typeof r.enabled !== 'boolean') bad('Each document needs a Mandatory/Optional choice and an Enabled/Disabled choice.');
  const previous = docRules();
  const next = DEFAULT_DOC_RULES.map((d) => { const r = list.find((x) => x.key === d.key)!; return { ...d, required: r.required as boolean, enabled: r.enabled as boolean }; });
  return record(u, previous, next, 'updated');
}
export function resetDocRules(u: SessionUser): Row[] {
  return record(u, docRules(), DEFAULT_DOC_RULES.map((d) => ({ ...d })), 'reset');
}
