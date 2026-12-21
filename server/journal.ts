// Payroll → accounting journal, and an idempotent posting outbox for the ERP.
// No live ERP write adapter exists: the ERP is only read (masters). A posting is kept as "ready" for export unless a test-only
// mock adapter is enabled (HRMS_TEST_CLOCK=1 and HRMS_ERP_POSTING_ADAPTER=mock). Bank transfers are never made from here.
import crypto from 'node:crypto';
import { all, get, run, uid, now, tx, type Row } from './db.ts';
import { HttpError, round2 } from './util.ts';
import { TEST_CLOCK } from './clock.ts';

export interface JournalLine { account: string; debit: number; credit: number }
export interface Journal { key: string; month: string; run_id: string; date: string; lines: JournalLine[]; total_debit: number; total_credit: number }

/** Builds the salary journal for an approved or paid payroll run from its stored payslips (never recalculated). */
export function payrollJournal(runId: string): Journal {
  const r = get('SELECT * FROM payroll_runs WHERE id = ?', runId);
  if (!r) throw new HttpError(404, 'Payroll run not found');
  if (!['approved', 'paid'].includes(r.status as string)) throw new HttpError(409, 'A journal is produced only for an approved payroll.');
  const sum = { gross: 0, net: 0, pf: 0, esi: 0, pt: 0, tds: 0, loans: 0, other: 0, epf: 0, eesi: 0 };
  for (const p of all('SELECT data FROM payslips WHERE run_id = ?', runId)) {
    const d = JSON.parse(p.data as string);
    sum.gross += d.gross_earned; sum.net += d.net; sum.epf += d.employer.pf; sum.eesi += d.employer.esi;
    for (const x of d.deductions as { label: string; amount: number }[]) {
      if (x.label.startsWith('Provident')) sum.pf += x.amount; else if (x.label.startsWith('ESI')) sum.esi += x.amount;
      else if (x.label.startsWith('Professional')) sum.pt += x.amount; else if (x.label.startsWith('TDS')) sum.tds += x.amount;
      else if (x.label.endsWith('EMI')) sum.loans += x.amount; else sum.other += x.amount;
    }
    // a deduction larger than pay is never paid out: anything beyond gross is not recovered this month
    const over = d.total_deductions - (d.gross_earned - d.net); if (over > 0) sum.other -= over;
  }
  const lines: JournalLine[] = [
    { account: 'Salaries & wages (expense)', debit: sum.gross, credit: 0 },
    { account: "Employer PF contribution (expense)", debit: sum.epf, credit: 0 },
    { account: 'Employer ESI contribution (expense)', debit: sum.eesi, credit: 0 },
    { account: 'Net salary payable', debit: 0, credit: sum.net },
    { account: 'PF payable', debit: 0, credit: sum.pf + sum.epf },
    { account: 'ESI payable', debit: 0, credit: sum.esi + sum.eesi },
    { account: 'Professional tax payable', debit: 0, credit: sum.pt },
    { account: 'TDS payable', debit: 0, credit: sum.tds },
    { account: 'Employee loans & advances (recovery)', debit: 0, credit: sum.loans },
    { account: 'Other recoveries', debit: 0, credit: sum.other },
  ].filter((l) => l.debit || l.credit).map((l) => ({ ...l, debit: round2(l.debit), credit: round2(l.credit) }));
  const total_debit = round2(lines.reduce((t, l) => t + l.debit, 0)), total_credit = round2(lines.reduce((t, l) => t + l.credit, 0));
  if (total_debit !== total_credit) throw new HttpError(500, `Payroll journal does not balance (Dr ${total_debit} / Cr ${total_credit}). Nothing was posted.`);
  return { key: `payroll:${runId}:${r.approved_at}`, month: r.month as string, run_id: runId, date: String(r.approved_at).slice(0, 10), lines, total_debit, total_credit };
}

const adapter = (): 'none' | 'mock' => (TEST_CLOCK && process.env.HRMS_ERP_POSTING_ADAPTER === 'mock' ? 'mock' : 'none');
let mockFailuresLeft = Number(process.env.HRMS_MOCK_ERP_FAILURES || 0);
const mockLedger = new Map<string, string>();   // the fake ERP: idempotency key → voucher number
/** Mock ERP: rejects the first N calls (simulating an outage) and de-duplicates by idempotency key, as a real adapter must. */
function mockPost(j: Journal): string {
  if (mockFailuresLeft > 0) { mockFailuresLeft--; throw new Error('Mock ERP unavailable (simulated)'); }
  if (!mockLedger.has(j.key)) mockLedger.set(j.key, 'MOCK-JV-' + crypto.createHash('sha256').update(j.key).digest('hex').slice(0, 8).toUpperCase());
  return mockLedger.get(j.key)!;
}
export const mockLedgerSize = () => mockLedger.size;

/** Queues (once per approved run) and, if an adapter is configured, sends the journal. Retrying never creates a second journal. */
export function postPayrollJournal(runId: string): Row {
  const j = payrollJournal(runId);
  const existing = tx(() => {
    const row = get('SELECT * FROM erp_postings WHERE idem_key = ?', j.key);
    if (row) return row;
    run("INSERT INTO erp_postings (id, idem_key, run_id, journal, status, attempts, created_at, updated_at) VALUES (?,?,?,?, 'ready', 0, ?, ?)", uid('jv'), j.key, runId, JSON.stringify(j), now(), now());
    return get('SELECT * FROM erp_postings WHERE idem_key = ?', j.key)!;
  });
  if (existing.status === 'posted' || adapter() === 'none') return view(existing);
  try {
    const ref = mockPost(JSON.parse(existing.journal as string));
    run("UPDATE erp_postings SET status = 'posted', external_ref = ?, attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE id = ?", ref, now(), existing.id);
  } catch (e) {
    run("UPDATE erp_postings SET status = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?", (e as Error).message.slice(0, 300), now(), existing.id);
  }
  return view(get('SELECT * FROM erp_postings WHERE id = ?', existing.id)!);
}
const view = (r: Row) => ({ ...r, journal: JSON.parse(r.journal as string), adapter: adapter() });
export const postingsFor = (runId: string) => all('SELECT * FROM erp_postings WHERE run_id = ? ORDER BY created_at', runId).map(view);
