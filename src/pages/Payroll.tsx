import { useState } from 'react';
import { BadgeCheck, Banknote, Calculator, CheckCircle2, Eye, IndianRupee, Lock, RotateCcw, Scale, Undo2 } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtMonth, inr } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Modal, PageHeader, PrintButton, Printable, Spinner, Stat, Table, Tabs } from '../components/ui.tsx';

const num = (n: number) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const maskAcc = (s?: string | null) => (s ? 'XXXX' + String(s).slice(-4) : '—');

/** Official, print-optimised salary slip (fixed light colours so it prints identically in dark mode) */
export function PayslipDoc({ slip }: { slip: any }) {
  const d = slip.data, c = slip.company ?? {}, e = d.employee, a = d.attendance;
  const rows = Math.max(d.earnings.length, d.deductions.length);
  const cell = 'border border-slate-300 px-2.5 py-1.5';
  const meta: [string, string][] = [['Employee ID', e.code], ['Name', e.name], ['Designation', e.designation ?? '—'], ['Department', e.department ?? '—'], ['Branch', `${e.branch ?? '—'} (${e.branch_code ?? ''})`], ['Date of joining', fmtDate(e.doj)],
    ['PAN', e.pan ?? '—'], ['UAN (PF)', e.uan ?? '—'], ['Bank', e.bank_name ?? '—'], ['Account no.', maskAcc(e.bank_account)], ['ESI no.', e.esi_no ?? '—'], ['Pay period', fmtMonth(d.month)]];
  return (
    <div className="mx-auto w-full max-w-[190mm] bg-white p-6 font-sans text-[12px] leading-snug text-black">
      <div className="flex items-start justify-between border-b-2 border-emerald-700 pb-3">
        <div><p className="text-xl font-extrabold tracking-tight text-emerald-800">{c.name || 'ZKC INDIA'}</p><p className="text-[11px] text-slate-600">{c.legal_name}</p><p className="text-[11px] text-slate-600">{c.address}</p>
          <p className="text-[10px] text-slate-500">{[c.pf_code && `PF Code: ${c.pf_code}`, c.esi_code && `ESI Code: ${c.esi_code}`, c.pan && `PAN: ${c.pan}`].filter(Boolean).join(' · ')}</p></div>
        <div className="text-right"><p className="text-sm font-extrabold tracking-wide uppercase">Salary Slip</p><p className="font-semibold">{fmtMonth(d.month)}</p><p className="text-[10px] text-slate-500">Slip no. {String(slip.id).slice(-8).toUpperCase()}</p></div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-8 gap-y-1">{meta.map(([k, v]) => <div key={k} className="flex justify-between gap-3 border-b border-dotted border-slate-300 py-0.5"><span className="text-slate-600">{k}</span><span className="text-right font-semibold">{v}</span></div>)}</div>
      <div className="mt-3 grid grid-cols-6 gap-1 text-center">
        {[['Month days', a.month_days], ['Present', a.present + a.half_days * 0.5], ['Paid leave', a.paid_leave], ['Holidays + offs', a.holidays + a.weekly_offs], ['LOP days', a.lop], ['Payable days', a.payable]].map(([k, v]) => <div key={k} className="rounded border border-slate-300 py-1"><p className="text-[9px] text-slate-500 uppercase">{k}</p><p className="font-bold">{v}</p></div>)}
      </div>
      <table className="mt-3 w-full border-collapse">
        <thead><tr className="bg-emerald-50"><th className={`${cell} text-left`}>Earnings</th><th className={`${cell} text-right`}>Monthly rate (₹)</th><th className={`${cell} text-right`}>Earned (₹)</th><th className={`${cell} text-left`}>Deductions</th><th className={`${cell} text-right`}>Amount (₹)</th></tr></thead>
        <tbody>
          {Array.from({ length: rows }, (_, i) => (
            <tr key={i}><td className={cell}>{d.earnings[i]?.label ?? ''}</td><td className={`${cell} text-right tabular-nums`}>{d.earnings[i] ? num(d.earnings[i].full) : ''}</td><td className={`${cell} text-right tabular-nums`}>{d.earnings[i] ? num(d.earnings[i].earned) : ''}</td>
              <td className={cell}>{d.deductions[i]?.label ?? ''}</td><td className={`${cell} text-right tabular-nums`}>{d.deductions[i] ? num(d.deductions[i].amount) : ''}</td></tr>
          ))}
          <tr className="bg-slate-50 font-bold"><td className={cell}>Gross earnings</td><td className={`${cell} text-right tabular-nums`}>{num(d.monthly_gross)}</td><td className={`${cell} text-right tabular-nums`}>{num(d.gross_earned)}</td><td className={cell}>Total deductions</td><td className={`${cell} text-right tabular-nums`}>{num(d.total_deductions)}</td></tr>
        </tbody>
      </table>
      {d.lop_amount > 0 && <p className="mt-1 text-[10px] text-slate-600">Loss of pay for {a.lop} day(s): ₹{num(d.lop_amount)} (already reflected in earned amounts).</p>}
      <div className="mt-3 flex items-center justify-between rounded border-2 border-emerald-700 bg-emerald-50 px-3 py-2"><div><p className="text-[10px] font-semibold text-slate-600 uppercase">Net payable</p><p className="text-[11px] font-semibold italic">{d.net_words}</p></div><p className="text-2xl font-extrabold tabular-nums">₹{num(d.net)}</p></div>
      <div className="mt-3 grid grid-cols-2 gap-6 text-[11px]">
        <div><p className="font-bold">Payment details</p>{slip.payment_status === 'paid' ? <p>{slip.payment_mode} · Ref: <b>{slip.payment_ref}</b> · {fmtDate(slip.payment_date)}</p> : <p className="text-slate-600">Payment not yet recorded.</p>}</div>
        <div><p className="font-bold">Employer contributions (not deducted)</p><p>PF: ₹{num(d.employer.pf)} · ESI (3.25%): ₹{num(d.employer.esi)}</p></div>
      </div>
      <div className="mt-8 flex items-end justify-between text-[11px]"><p className="text-slate-500">This is a system-generated payslip from INDO HRMS.</p><div className="text-center"><div className="mb-1 w-44 border-b border-slate-500" /><p className="font-semibold">{c.signatory_name || 'Authorised Signatory'}</p><p className="text-slate-600">{c.signatory_title}</p></div></div>
    </div>
  );
}

export function SlipModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const slip = useApi<any>(id ? `/payslips/${id}` : null);
  return (
    <Modal open={!!id} onClose={onClose} size="xl" title="Payslip" footer={<><Button variant="secondary" onClick={onClose}>Close</Button><PrintButton label="Download / Print payslip" /></>}>
      {slip.loading && !slip.data ? <Spinner /> : slip.error ? <ErrorBox message={slip.error} /> : slip.data && <Printable active={!!id}><PayslipDoc slip={slip.data} /></Printable>}
    </Modal>
  );
}

function MyPayslips({ onView }: { onView: (id: string) => void }) {
  const { data, loading } = useApi<any[]>('/payslips');
  return (
    <Card className="overflow-hidden">
      <CardHeader title="My payslips" subtitle="Published after the Super Administrator approves the monthly payroll" />
      {loading && !data ? <Spinner /> : !data?.length ? <Empty icon={IndianRupee} title="No payslips published yet" hint="Your payslip appears here once the month's payroll is approved." /> : (
        <Table head={['Month', 'Payable days', 'Gross earned', 'Deductions', 'Net pay', 'Payment', '']}>
          {data.map((p) => (
            <tr key={p.id}><td className="td font-bold text-slate-900 dark:text-white">{fmtMonth(p.month)}</td><td className="td">{p.payable}{p.lop > 0 && <span className="muted text-xs"> · {p.lop} LOP</span>}</td><td className="td tabular-nums">{inr(p.gross)}</td><td className="td tabular-nums">{inr(p.deductions)}</td><td className="td font-bold tabular-nums">{inr(p.net)}</td>
              <td className="td"><Badge status={p.payment_status} />{p.payment_ref && <p className="muted mt-0.5 text-[11px]">{p.payment_mode} · {p.payment_ref}</p>}</td>
              <td className="td"><Button size="sm" variant="soft" icon={Eye} onClick={() => onView(p.id)}>View / Print</Button></td></tr>
          ))}
        </Table>
      )}
    </Card>
  );
}


const KIND_LABEL: Record<string, string> = { income_tax: 'Income tax (TDS)', pf: 'Provident Fund', esi: 'ESI', pt: 'Professional tax', gratuity: 'Gratuity' };
/** Effective-dated statutory rules. Payroll cannot be approved until every rule it used is reviewed by Finance or the Super Administrator. */
function StatutoryRules() {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const rules = useApi<any[]>('/statutory-rules');
  const [review, setReview] = useState<any>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const canReview = ['super_admin', 'finance'].includes(user!.role);
  const save = async () => { setBusy(true); try { await api.post(`/statutory-rules/${review.id}/review`, { notes }); toast('Rule marked as reviewed.'); setReview(null); rules.reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Card className="overflow-hidden">
      <CardHeader icon={Scale} title="Statutory rules" subtitle="Each rule has a jurisdiction, an effective period and a source. Payroll that uses an unreviewed rule cannot be approved; months and states with no rule are blocked." />
      {rules.error ? <ErrorBox message={rules.error} /> : !rules.data ? <Spinner /> : (
        <Table head={['Rule', 'Jurisdiction', 'Effective', 'Values', 'Source', 'Review', '']}>
          {rules.data.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="td font-semibold">{KIND_LABEL[r.kind] ?? r.kind}</td>
              <td className="td">{r.jurisdiction === 'IN' ? 'India' : r.jurisdiction}</td>
              <td className="td whitespace-nowrap text-xs">{fmtDate(r.effective_from)} → {r.effective_to ? fmtDate(r.effective_to) : 'open'}</td>
              <td className="td"><code className="block max-w-xs whitespace-pre-wrap break-words text-[11px]">{JSON.stringify(r.params)}</code></td>
              <td className="td max-w-xs text-xs">{r.source}</td>
              <td className="td text-xs">{r.status === 'reviewed' ? <><Badge status="approved" /><p className="muted mt-1">{fmtDateTime(r.reviewed_at)}</p><p className="muted">{r.review_notes}</p></> : <Badge status={r.status === 'retired' ? 'cancelled' : 'pending'} />}</td>
              <td className="td">{canReview && r.status === 'unreviewed' && <Button size="sm" variant="soft" icon={CheckCircle2} onClick={() => { setReview(r); setNotes(''); }}>Review</Button>}</td>
            </tr>
          ))}
        </Table>
      )}
      <Modal open={!!review} onClose={() => setReview(null)} size="sm" title={`Review ${review ? KIND_LABEL[review.kind] : ''} rule`}
        footer={<><Button variant="secondary" onClick={() => setReview(null)}>Cancel</Button><Button loading={busy} onClick={save}>Mark reviewed</Button></>}>
        <p className="muted mb-3 text-xs">Confirm the values against the current act, notification or circular for this period. Your name and notes are kept in the audit trail.</p>
        <Field label="What did you check this rule against?"><textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </Modal>
    </Card>
  );
}

export default function Payroll() {
  const { user, can } = useAuth();
  const { today } = useApp();
  const { toast, fail } = useToast();
  const wide = ['super_admin', 'finance', 'hr'].includes(user!.role);
  const [tab, setTab] = useState<'runs' | 'mine' | 'rules'>(wide ? 'runs' : 'mine');
  const [month, setMonth] = useState(() => { const d = new Date(today.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); });
  const runs = useApi<any[]>(wide ? '/payroll-runs' : null);
  const [runId, setRunId] = useState<string | null>(null);
  const activeId = runId ?? runs.data?.[0]?.id ?? null;
  const reg = useApi<any>(wide && activeId ? `/payroll-runs/${activeId}` : null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<string | null>(null);
  const [pay, setPay] = useState<any>(null);
  const [payForm, setPayForm] = useState({ payment_mode: 'NEFT', payment_ref: '', payment_date: today });
  const [reject, setReject] = useState<string | null>(null);
  const run = reg.data?.run;
  const act = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { await fn(); toast(ok); runs.reload(); reg.reload(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };
  const process = () => act(async () => { const r = await api.post('/payroll-runs', { month }); setRunId(r.id); }, `Payroll for ${fmtMonth(month)} processed. Send it to the Super Administrator for approval.`);

  return (
    <>
      <PageHeader title={wide ? 'Payroll & Payments' : 'My Payslips'} icon={IndianRupee} subtitle="Finance processes → Super Administrator approves → Finance records manual payment (UTR / NEFT / RTGS / Cash) → employee payslip." />
      {wide && <Tabs value={tab} onChange={setTab} tabs={[{ key: 'runs', label: 'Payroll Runs' }, { key: 'rules', label: 'Statutory rules' }, { key: 'mine', label: 'My Payslips' }]} />}
      {tab === 'rules' && wide && <StatutoryRules />}
      {tab === 'mine' && <MyPayslips onView={setView} />}
      {tab === 'runs' && wide && (
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHeader icon={Calculator} title="Monthly payroll" subtitle="Server-side Indian statutory engine: Basic, HRA, Conveyance, Medical, Special · LOP from attendance & unpaid leave · PF, ESI, Professional Tax and TDS from reviewed, effective-dated statutory rules"
              actions={can('payroll', 'create') && user!.role !== 'hr' && <><input aria-label="Payroll month" type="month" className="input !w-auto !py-1.5 text-xs" max={today.slice(0, 7)} value={month} onChange={(e) => setMonth(e.target.value)} /><Button size="sm" icon={Calculator} loading={busy} onClick={process}>Process payroll</Button></>} />
            {runs.loading && !runs.data ? <Spinner /> : !runs.data?.length ? <Empty icon={IndianRupee} title="No payroll has been processed" hint="Finance selects a month and clicks “Process payroll”." /> : (
              <div className="flex gap-2 overflow-x-auto p-4">
                {runs.data.map((r) => (
                  <button key={r.id} onClick={() => setRunId(r.id)} className={`min-w-44 rounded-xl border p-3 text-left transition ${activeId === r.id ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-500/10' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>
                    <p className="text-sm font-bold">{fmtMonth(r.month)}</p><p className="muted text-xs">{r.totals?.employees} employees · {inr(r.totals?.net)}</p><div className="mt-1.5 flex items-center gap-1.5"><Badge status={r.status} /><span className="muted text-[11px]">{r.paid_count}/{r.slip_count} paid</span></div>
                  </button>
                ))}
              </div>
            )}
          </Card>
          {run && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Stat label="Gross earnings" value={inr(run.totals.gross)} icon={IndianRupee} hint={`${run.totals.employees} employees · ${run.totals.lop_days} LOP days`} />
                <Stat label="Total deductions" value={inr(run.totals.deductions)} icon={Calculator} tone="rose" />
                <Stat label="Net payable" value={inr(run.totals.net)} icon={Banknote} tone="sky" />
                <Stat label="Employer PF + ESI" value={inr(run.totals.employer_pf + run.totals.employer_esi)} icon={BadgeCheck} tone="violet" hint={`PF ${inr(run.totals.employer_pf)} · ESI ${inr(run.totals.employer_esi)}`} />
              </div>
              <Card className="overflow-hidden">
                <CardHeader title={`Payroll register — ${fmtMonth(run.month)}`}
                  subtitle={<>Processed by {run.processed_by_name ?? '—'} on {fmtDateTime(run.processed_at)}{run.approved_by_name ? ` · ${run.status === 'rejected' ? 'Sent back' : 'Approved'} by ${run.approved_by_name}` : ''}{run.remarks ? ` · “${run.remarks}”` : ''}</>}
                  actions={<>
                    <Badge status={run.status} />
                    {['processed', 'rejected'].includes(run.status) && can('payroll', 'create') && user!.role !== 'hr' && <Button size="sm" variant="secondary" icon={RotateCcw} loading={busy} onClick={() => act(() => api.post('/payroll-runs', { month: run.month }), 'Payroll recomputed from current attendance and leave.')}>Reprocess</Button>}
                    {run.status === 'processed' && user!.role === 'super_admin' && can('payroll', 'approve') && <>
                      <Button size="sm" variant="softDanger" icon={Undo2} onClick={() => setReject('')}>Send back</Button>
                      <Button size="sm" icon={CheckCircle2} loading={busy} onClick={() => { const mp = Number(run.totals?.missing_punches) || 0; if (mp && !window.confirm(`${mp} attendance day(s) have a missing punch-out and are paid as loss of pay. Approve anyway?`)) return; act(() => api.post(`/payroll-runs/${run.id}/decision`, { action: 'approve', acknowledge_missing_punches: mp > 0 }), 'Payroll approved. Finance can now record salary payments.'); }}>Approve payroll</Button></>}
                    {['approved', 'paid'].includes(run.status) && <span className="muted flex items-center gap-1 text-xs"><Lock className="size-3.5" />Locked</span>}
                    {Number(run.totals?.missing_punches) > 0 && <Badge status="missing_punch" label={`${run.totals.missing_punches} missing punch-out(s)`} />}
                  </>} />
                {run.status === 'processed' && user!.role !== 'super_admin' && <p className="border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs font-semibold text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">Awaiting approval by the Super Administrator. The user who processed payroll cannot approve it.</p>}
                {reg.loading && !reg.data ? <Spinner /> : (
                  <Table head={['Employee', 'Branch', 'Payable / LOP', 'Gross earned', 'Deductions', 'Net pay', 'Payment', '']}>
                    {reg.data.payslips.map((p: any) => (
                      <tr key={p.id}>
                        <td className="td"><span className="font-bold text-slate-900 dark:text-white">{p.employee_name}</span><p className="muted text-xs">{p.employee_code}</p></td><td className="td">{p.branch_name}</td>
                        <td className="td tabular-nums">{p.payable}{p.lop > 0 && <span className="text-xs text-rose-600"> · {p.lop} LOP</span>}</td><td className="td tabular-nums">{inr(p.gross)}</td><td className="td tabular-nums">{inr(p.deductions)}</td><td className="td font-bold tabular-nums">{inr(p.net)}</td>
                        <td className="td"><Badge status={p.payment_status} />{p.payment_ref && <p className="muted mt-0.5 text-[11px]">{p.payment_mode} · {p.payment_ref} · {fmtDate(p.payment_date)}</p>}</td>
                        <td className="td"><div className="flex justify-end gap-1.5">
                          <Button size="sm" variant="ghost" icon={Eye} onClick={() => setView(p.id)}>Slip</Button>
                          {run.status === 'approved' && p.payment_status === 'unpaid' && can('payroll', 'edit') && (p.employee_id === user!.employee_id
                            ? <span className="muted self-center text-[11px]" title="You cannot record your own salary payment">Own salary — other payroll user</span>
                            : <Button size="sm" variant="soft" icon={Banknote} onClick={() => { setPay(p); setPayForm({ payment_mode: 'NEFT', payment_ref: '', payment_date: today }); }}>Record payment</Button>)}
                        </div></td>
                      </tr>
                    ))}
                  </Table>
                )}
              </Card>
            </>
          )}
        </div>
      )}
      <SlipModal id={view} onClose={() => setView(null)} />
      <Modal open={!!pay} onClose={() => setPay(null)} size="sm" title="Record salary payment" subtitle={pay ? `${pay.employee_name} · ${fmtMonth(pay.month)} · Net ${inr(pay.net)}` : ''}
        footer={<><Button variant="secondary" onClick={() => setPay(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await act(() => api.post(`/payslips/${pay.id}/pay`, payForm), 'Salary payment recorded.')) setPay(null); }}>Save payment record</Button></>}>
        <div className="space-y-3">
          <p className="rounded-lg bg-amber-50 p-2.5 text-xs font-medium text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">Make the transfer in your bank portal (or pay cash) first, then record the evidence here. The HRMS never initiates a bank transfer.</p>
          <Field label="Payment mode" required><select className="input" value={payForm.payment_mode} onChange={(e) => setPayForm({ ...payForm, payment_mode: e.target.value })}>{['Manual UTR', 'NEFT', 'RTGS', 'Cash Receipt'].map((m) => <option key={m}>{m}</option>)}</select></Field>
          <Field label={payForm.payment_mode === 'Cash Receipt' ? 'Cash receipt / voucher no.' : 'Bank UTR / transaction reference'} required hint={payForm.payment_mode === 'Cash Receipt' ? '3–30 characters' : '10–22 letters and digits, exactly as on the bank advice'}><input className="input font-mono uppercase" value={payForm.payment_ref} onChange={(e) => setPayForm({ ...payForm, payment_ref: e.target.value.toUpperCase() })} /></Field>
          <Field label="Payment date" required><input type="date" className="input" max={today} value={payForm.payment_date} onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })} /></Field>
        </div>
      </Modal>
      <Modal open={reject !== null} onClose={() => setReject(null)} size="sm" title="Send payroll back to Finance" footer={<><Button variant="secondary" onClick={() => setReject(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={async () => { if (await act(() => api.post(`/payroll-runs/${run.id}/decision`, { action: 'reject', remarks: reject }), 'Payroll sent back for correction.')) setReject(null); }}>Send back</Button></>}>
        <Field label="Reason" required><textarea className="input" rows={3} value={reject ?? ''} onChange={(e) => setReject(e.target.value)} /></Field>
      </Modal>
    </>
  );
}
