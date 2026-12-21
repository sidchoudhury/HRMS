// Effective-dated statutory payroll rules. Every number the payroll engine uses for PF, ESI, professional tax, income tax and gratuity
// comes from a versioned rule row with a jurisdiction, an effective period, a source and a review record. Nothing here is legal advice:
// the seeded rows are the values this software has always used, marked "unreviewed" until a named payroll reviewer confirms them.
// A month or a state with no rule is blocked, never guessed.
import { all, get, run, uid, now, tx, afterOpen, type Row } from './db.ts';
import { HttpError } from './util.ts';

export type RuleKind = 'income_tax' | 'pf' | 'esi' | 'pt' | 'gratuity';
export const RULE_KINDS: RuleKind[] = ['income_tax', 'pf', 'esi', 'pt', 'gratuity'];
/** Kinds whose jurisdiction is a state (the branch's state); the rest are national ('IN'). */
const STATE_KINDS = new Set<RuleKind>(['pt']);

export interface TaxParams { regime: string; standard_deduction: number; slabs: [number | null, number][]; rebate_limit: number; marginal_relief: boolean; cess: number }
export interface PfParams { employee_rate: number; employer_rate: number; wage_ceiling: number }
export interface EsiParams { employee_rate: number; employer_rate: number; gross_limit: number }
export interface PtParams { slabs: [number | null, number][]; special_month?: string; special_amount?: number }
export interface GratuityParams { min_service_years: number; days_factor: number; month_days: number; ceiling: number }

/** Values the engine used before rules were versioned. They are seeded as UNREVIEWED; a payroll reviewer must confirm or replace them. */
export const SEED_RULES: { kind: RuleKind; jurisdiction: string; effective_from: string; params: unknown; source: string }[] = [
  { kind: 'income_tax', jurisdiction: 'IN', effective_from: '2025-04-01',
    params: { regime: 'new (section 115BAC)', standard_deduction: 75000, slabs: [[400000, 0], [800000, 0.05], [1200000, 0.1], [1600000, 0.15], [2000000, 0.2], [2400000, 0.25], [null, 0.3]], rebate_limit: 1200000, marginal_relief: true, cess: 0.04 } satisfies TaxParams,
    source: 'Income-tax Act 1961 s.115BAC / s.87A as amended by Finance Act 2025 (FY 2025-26). Confirm applicability for later financial years before approving.' },
  { kind: 'pf', jurisdiction: 'IN', effective_from: '2014-09-01', params: { employee_rate: 0.12, employer_rate: 0.12, wage_ceiling: 15000 } satisfies PfParams,
    source: "Employees' Provident Funds & Misc. Provisions Act 1952; wage ceiling ₹15,000 (GSR 609(E), 22 Aug 2014)." },
  { kind: 'esi', jurisdiction: 'IN', effective_from: '2019-07-01', params: { employee_rate: 0.0075, employer_rate: 0.0325, gross_limit: 21000 } satisfies EsiParams,
    source: "Employees' State Insurance Act 1948; rates 0.75% / 3.25% from 1 Jul 2019; coverage limit ₹21,000." },
  { kind: 'pt', jurisdiction: 'Odisha', effective_from: '2025-04-01', params: { slabs: [[160000, 0], [300000, 125], [null, 200]], special_month: '03', special_amount: 300 } satisfies PtParams,
    source: 'Odisha State Tax on Professions, Trades, Callings and Employments Act 2000 schedule, as encoded in this software (annual income bands, ₹300 in March). Verify against the current schedule.' },
  { kind: 'gratuity', jurisdiction: 'IN', effective_from: '2018-03-29', params: { min_service_years: 4.8, days_factor: 15, month_days: 26, ceiling: 2000000 } satisfies GratuityParams,
    source: 'Payment of Gratuity Act 1972 s.4; ceiling ₹20 lakh (S.O. 1420(E), 29 Mar 2018). Eligibility threshold of 4.8 years is a policy interpretation that needs review.' },
];

afterOpen(() => seedStatutoryRules());
export function seedStatutoryRules(): void {
  if (Number(get('SELECT count(*) c FROM statutory_rules')!.c) > 0) return;
  for (const r of SEED_RULES)
    run("INSERT INTO statutory_rules (id, kind, jurisdiction, effective_from, effective_to, params, source, status, created_by, created_at) VALUES (?,?,?,?,NULL,?,?, 'unreviewed', 'system', ?)",
      uid('rule'), r.kind, r.jurisdiction, r.effective_from, JSON.stringify(r.params), r.source, now());
}

const view = (r: Row) => ({ ...r, params: JSON.parse(r.params as string) });
export const listRules = () => all('SELECT * FROM statutory_rules ORDER BY kind, jurisdiction, effective_from DESC').map(view);

/** The rule in force on a date for a kind and jurisdiction, or undefined. */
export function ruleOn(kind: RuleKind, jurisdiction: string, date: string): Row | undefined {
  const r = get("SELECT * FROM statutory_rules WHERE kind = ? AND jurisdiction = ? AND status != 'retired' AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) ORDER BY effective_from DESC LIMIT 1",
    kind, jurisdiction, date, date);
  return r && view(r);
}

export interface RuleSet { tax: TaxParams; pf: PfParams; esi: EsiParams; pt: PtParams; gratuity: GratuityParams; ids: string[]; unreviewed: string[] }

/** Rules for a payroll month (checked on its last day) and a state. Throws 422 naming every missing rule: unsupported jurisdictions stay blocked. */
export function rulesFor(date: string, state: string | null | undefined): RuleSet {
  const found: Partial<Record<RuleKind, Row>> = {};
  const missing: string[] = [];
  for (const k of RULE_KINDS) {
    const j = STATE_KINDS.has(k) ? (state || '(no state)') : 'IN';
    const r = ruleOn(k, j, date);
    if (r) found[k] = r; else missing.push(`${k.replace('_', ' ')} for ${j}`);
  }
  if (missing.length) throw new HttpError(422, `Payroll is blocked: no statutory rule covers ${date} for ${missing.join(', ')}. A payroll reviewer must add a reviewed rule version before this can be calculated.`);
  const rs = Object.values(found) as Row[];
  return { tax: found.income_tax!.params, pf: found.pf!.params, esi: found.esi!.params, pt: found.pt!.params, gratuity: found.gratuity!.params,
    ids: rs.map((r) => r.id as string), unreviewed: rs.filter((r) => r.status !== 'reviewed').map((r) => `${r.kind} (${r.jurisdiction}, from ${r.effective_from})`) };
}

// ───────── calculations (pure) ─────────
const band = (slabs: [number | null, number][], amount: number) => slabs.find(([upto]) => upto == null || amount <= upto)?.[1] ?? 0;

export function professionalTax(p: PtParams, annualGross: number, month: string): number {
  const amt = band(p.slabs, annualGross);
  return amt > 0 && p.special_month && month.endsWith(`-${p.special_month}`) && p.special_amount != null ? p.special_amount : amt;
}

/** Annual tax including cess for an annual gross salary (salary income only). */
export function annualTax(p: TaxParams, annualGross: number): number {
  const taxable = Math.max(0, annualGross - p.standard_deduction);
  if (taxable <= p.rebate_limit) return 0;
  let tax = 0, lower = 0;
  for (const [upto, rate] of p.slabs) {
    const top = upto ?? Infinity;
    if (taxable > lower) tax += (Math.min(taxable, top) - lower) * rate;
    lower = top;
    if (taxable <= top) break;
  }
  if (p.marginal_relief) tax = Math.min(tax, taxable - p.rebate_limit);
  return tax * (1 + p.cess);
}
export const monthlyTds = (p: TaxParams, annualGross: number): number => Math.round(annualTax(p, annualGross) / 12);

export function gratuity(p: GratuityParams, basic: number, serviceYears: number): { years: number; amount: number } {
  const years = serviceYears >= p.min_service_years ? Math.round(serviceYears) : 0;
  return { years, amount: Math.min(p.ceiling, Math.round((p.days_factor / p.month_days) * basic * years)) };
}

// ───────── maintenance (reviewer actions) ─────────
const ROLE_REVIEW = ['super_admin', 'finance'];
export function reviewRule(id: string, user: { id: string; role: string; name: string }, notes: string): Row {
  if (!ROLE_REVIEW.includes(user.role)) throw new HttpError(403, 'Only Finance or the Super Administrator can review statutory rules.');
  const r = get('SELECT * FROM statutory_rules WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Rule not found.');
  if (r.created_by === user.id) throw new HttpError(403, 'A rule must be reviewed by someone other than the person who entered it.');
  if (r.status === 'retired') throw new HttpError(409, 'This rule version is retired.');
  if (!notes || notes.trim().length < 5) throw new HttpError(400, 'Record what you checked the rule against (review notes).');
  run("UPDATE statutory_rules SET status = 'reviewed', reviewed_by = ?, reviewed_at = ?, review_notes = ? WHERE id = ?", user.id, now(), notes.trim().slice(0, 1000), id);
  return view(get('SELECT * FROM statutory_rules WHERE id = ?', id)!);
}

function validParams(kind: RuleKind, p: Row): unknown {
  const num = (v: unknown, lo: number, hi: number, name: string) => { const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `${name} must be between ${lo} and ${hi}.`); return n; };
  const slabs = (v: unknown, name: string, maxRate: number) => {
    if (!Array.isArray(v) || !v.length) throw new HttpError(400, `${name} must be a non-empty list.`);
    let prev = -1;
    const out = v.map((s, i) => {
      if (!Array.isArray(s) || s.length !== 2) throw new HttpError(400, `${name}[${i}] must be [upto, value].`);
      const upto = s[0] == null ? null : num(s[0], 0, 1e10, `${name}[${i}] upto`);
      if (upto != null && upto <= prev) throw new HttpError(400, `${name} must be in increasing order.`);
      if (upto == null && i !== v.length - 1) throw new HttpError(400, `Only the last ${name} entry can be open-ended.`);
      prev = upto ?? Infinity;
      return [upto, num(s[1], 0, maxRate, `${name}[${i}] value`)] as [number | null, number];
    });
    if (out[out.length - 1][0] != null) throw new HttpError(400, `The last ${name} entry must be open-ended (upto null).`);
    return out;
  };
  switch (kind) {
    case 'income_tax': return { regime: String(p.regime ?? 'new').slice(0, 60), standard_deduction: num(p.standard_deduction, 0, 1e7, 'standard_deduction'), slabs: slabs(p.slabs, 'slabs', 1),
      rebate_limit: num(p.rebate_limit, 0, 1e8, 'rebate_limit'), marginal_relief: p.marginal_relief !== false, cess: num(p.cess, 0, 0.2, 'cess') };
    case 'pf': return { employee_rate: num(p.employee_rate, 0, 0.5, 'employee_rate'), employer_rate: num(p.employer_rate, 0, 0.5, 'employer_rate'), wage_ceiling: num(p.wage_ceiling, 0, 1e7, 'wage_ceiling') };
    case 'esi': return { employee_rate: num(p.employee_rate, 0, 0.1, 'employee_rate'), employer_rate: num(p.employer_rate, 0, 0.2, 'employer_rate'), gross_limit: num(p.gross_limit, 0, 1e7, 'gross_limit') };
    case 'pt': {
      const sm = p.special_month == null || p.special_month === '' ? undefined : String(p.special_month);
      if (sm && !/^(0[1-9]|1[0-2])$/.test(sm)) throw new HttpError(400, 'special_month must be 01–12.');
      return { slabs: slabs(p.slabs, 'slabs', 100000), ...(sm ? { special_month: sm, special_amount: num(p.special_amount, 0, 100000, 'special_amount') } : {}) };
    }
    case 'gratuity': return { min_service_years: num(p.min_service_years, 0, 50, 'min_service_years'), days_factor: num(p.days_factor, 1, 60, 'days_factor'), month_days: num(p.month_days, 1, 31, 'month_days'), ceiling: num(p.ceiling, 0, 1e9, 'ceiling') };
  }
}

/** Adds a new rule version. The previous open-ended version of the same kind and jurisdiction ends the day before. Versions are never edited in place. */
export function addRuleVersion(body: Row, user: { id: string; role: string }, isDate: (v: unknown) => boolean): Row {
  if (!ROLE_REVIEW.includes(user.role)) throw new HttpError(403, 'Only Finance or the Super Administrator can add statutory rules.');
  const kind = String(body.kind) as RuleKind;
  if (!RULE_KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${RULE_KINDS.join(', ')}.`);
  const jurisdiction = STATE_KINDS.has(kind) ? String(body.jurisdiction ?? '').trim() : 'IN';
  if (!jurisdiction || jurisdiction.length > 60) throw new HttpError(400, 'Give the state this rule applies to.');
  const from = String(body.effective_from ?? '');
  if (!isDate(from)) throw new HttpError(400, 'effective_from must be a valid date.');
  const source = String(body.source ?? '').trim();
  if (source.length < 10) throw new HttpError(400, 'Cite the source (act, notification or circular) for this rule.');
  const params = validParams(kind, (body.params ?? {}) as Row);
  return tx(() => {
    if (get('SELECT id FROM statutory_rules WHERE kind = ? AND jurisdiction = ? AND effective_from = ? AND status != ?', kind, jurisdiction, from, 'retired'))
      throw new HttpError(409, 'A rule version already starts on that date. Retire it first or choose another date.');
    if (get('SELECT id FROM statutory_rules WHERE kind = ? AND jurisdiction = ? AND effective_from > ? AND status != ?', kind, jurisdiction, from, 'retired'))
      throw new HttpError(409, 'A later version already exists; add versions in date order.');
    const prevEnd = new Date(Date.parse(from) - 864e5).toISOString().slice(0, 10);
    run("UPDATE statutory_rules SET effective_to = ? WHERE kind = ? AND jurisdiction = ? AND status != 'retired' AND (effective_to IS NULL OR effective_to >= ?)", prevEnd, kind, jurisdiction, from);
    const id = uid('rule');
    run("INSERT INTO statutory_rules (id, kind, jurisdiction, effective_from, effective_to, params, source, status, created_by, created_at) VALUES (?,?,?,?,NULL,?,?, 'unreviewed', ?, ?)",
      id, kind, jurisdiction, from, JSON.stringify(params), source.slice(0, 1000), user.id, now());
    return view(get('SELECT * FROM statutory_rules WHERE id = ?', id)!);
  });
}
