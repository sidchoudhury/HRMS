import { useState } from 'react';
import { Calculator, Save, TriangleAlert } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, inr } from '../lib/format.ts';
import { Button, Card, CardHeader, Empty, Field, PageHeader, PrintButton, Printable } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';

export function FnfStatement({ calc, name, company }: { calc: any; name: string; company: Record<string, string> }) {
  const cell = 'border border-slate-300 px-2.5 py-1.5';
  const rows = Math.max(calc.earnings.length, calc.deductions.length);
  return (
    <div className="mx-auto w-full max-w-[190mm] bg-white p-6 text-[12px] text-black">
      <div className="flex justify-between border-b-2 border-emerald-700 pb-2"><div><p className="text-lg font-extrabold text-emerald-800">{company.name || 'ZKC INDIA'}</p><p className="text-[11px] text-slate-600">{company.address}</p></div><p className="text-sm font-extrabold uppercase">Full &amp; Final Settlement</p></div>
      <p className="mt-3"><b>{name}</b> · Last working day: <b>{fmtDate(calc.last_working_day)}</b> · Service: <b>{calc.service_years} years</b></p>
      <table className="mt-3 w-full border-collapse">
        <thead><tr className="bg-emerald-50"><th className={`${cell} text-left`}>Payable</th><th className={`${cell} text-right`}>₹</th><th className={`${cell} text-left`}>Recoverable</th><th className={`${cell} text-right`}>₹</th></tr></thead>
        <tbody>
          {Array.from({ length: rows }, (_, i) => <tr key={i}><td className={cell}>{calc.earnings[i]?.label ?? ''}</td><td className={`${cell} text-right tabular-nums`}>{calc.earnings[i] ? inr(calc.earnings[i].amount, '0').slice(1) : ''}</td><td className={cell}>{calc.deductions[i]?.label ?? ''}</td><td className={`${cell} text-right tabular-nums`}>{calc.deductions[i] ? inr(calc.deductions[i].amount, '0').slice(1) : ''}</td></tr>)}
          <tr className="bg-slate-50 font-bold"><td className={cell}>Total payable</td><td className={`${cell} text-right`}>{inr(calc.total_earnings).slice(1)}</td><td className={cell}>Total recoverable</td><td className={`${cell} text-right`}>{inr(calc.total_deductions).slice(1)}</td></tr>
        </tbody>
      </table>
      <div className="mt-3 flex items-center justify-between rounded border-2 border-emerald-700 bg-emerald-50 px-3 py-2"><div><p className="text-[10px] font-semibold text-slate-600 uppercase">{calc.net_payable >= 0 ? 'Net payable to employee' : 'Net recoverable from employee'}</p><p className="text-[11px] italic">{calc.net_words}</p></div><p className="text-2xl font-extrabold">{inr(Math.abs(calc.net_payable))}</p></div>
      <div className="mt-10 flex justify-between text-[11px]"><span>Employee signature</span><span>{company.signatory_name || 'Authorised Signatory'}</span></div>
    </div>
  );
}

export default function Fnf() {
  const { can, user } = useAuth();
  const { employees, company, empName } = useApp();
  const { toast, fail } = useToast();
  const [f, setF] = useState({ employee_id: '', last_working_day: '', notice_shortfall_days: '', other_earnings: '', other_deductions: '', remarks: '' });
  const [calc, setCalc] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(0);
  const body = () => ({ ...f, notice_shortfall_days: f.notice_shortfall_days === '' ? undefined : Number(f.notice_shortfall_days) });
  const calculate = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); try { setCalc(await api.post('/fnf/calculate', body())); } catch (err) { fail(err); } finally { setBusy(false); } };
  const save = async () => { setBusy(true); try { await api.post('/fnf', body()); toast('Settlement saved and sent to the Super Administrator for approval.'); setCalc(null); setKey((k) => k + 1); } catch (err) { fail(err); } finally { setBusy(false); } };
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setCalc(null); } });
  return (
    <>
      <PageHeader title="Full & Final (F&F) Settlement" icon={Calculator} subtitle="Computes final salary, leave encashment, gratuity, notice recovery and loan dues. Prepared by Finance / HR, approved by the Super Administrator." />
      {can('fnf', 'create') && (
        <div className="mb-4 grid gap-4 lg:grid-cols-[380px_minmax(0,1fr)]">
          <Card><CardHeader title="Settlement calculator" />
            <form onSubmit={calculate} className="space-y-3 p-5">
              <Field label="Employee" required><select className="input" required {...bind('employee_id')}><option value="">Select employee…</option>{employees.filter((e) => e.id !== user?.employee_id).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code}){e.status === 'notice' ? ' — on notice' : ''}</option>)}</select></Field>
              <Field label="Last working day" required><input type="date" className="input" required {...bind('last_working_day')} /></Field>
              <Field label="Notice shortfall (days)" hint="Leave blank to derive from the accepted resignation."><input type="number" min={0} max={365} className="input" {...bind('notice_shortfall_days')} /></Field>
              <div className="grid grid-cols-2 gap-3"><Field label="Bonus / other earnings (₹)"><input type="number" min={0} className="input" {...bind('other_earnings')} /></Field><Field label="Other recoveries (₹)"><input type="number" min={0} className="input" {...bind('other_deductions')} /></Field></div>
              <Field label="Remarks"><input className="input" {...bind('remarks')} /></Field>
              <Button type="submit" icon={Calculator} loading={busy} className="w-full">Calculate settlement</Button>
            </form>
          </Card>
          <Card className="overflow-hidden"><CardHeader title="Settlement statement" actions={calc && <><PrintButton label="Print" /><Button icon={Save} loading={busy} onClick={save}>Save & send for approval</Button></>} />
            {!calc ? <Empty icon={Calculator} title="Run the calculator" hint="The statement is computed on the server from payroll, leave balances, loans and claims." /> : (
              <div className="p-4">
                {calc.unreturned_assets > 0 && <p className="mb-3 flex items-center gap-2 rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"><TriangleAlert className="size-4" />{calc.unreturned_assets} company asset(s) are still assigned to this employee. Record their return in Asset Inventory before paying.</p>}
                <Printable active><FnfStatement calc={calc} name={empName(calc.employee_id)} company={company} /></Printable>
              </div>
            )}
          </Card>
        </div>
      )}
      <ResourceView collection="fnf-settlements" refreshKey={key} hideCreate
        extraDetail={(rec) => <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white text-black dark:border-slate-700"><FnfStatement calc={rec.data} name={rec.employee_name ?? ''} company={company} /></div>} />
    </>
  );
}
