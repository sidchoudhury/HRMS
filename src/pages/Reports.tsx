import { useState } from 'react';
import { BarChart3, Download, FileSpreadsheet, Play } from 'lucide-react';
import { api, downloadFile } from '../lib/api.ts';
import { useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { Button, Card, CardHeader, Empty, Field, PageHeader, PrintButton, Printable } from '../components/ui.tsx';

const TYPES = [
  { key: 'employees', label: 'Employee Master (HR)', range: false, roles: null },
  { key: 'attendance', label: 'Attendance Register', range: true, roles: null },
  { key: 'leave', label: 'Leave Register', range: true, roles: null },
  { key: 'leave-balance', label: 'Leave Balances', range: false, roles: null },
  { key: 'payroll', label: 'Payroll Register', range: false, month: true, roles: ['super_admin', 'finance', 'hr'] },
  { key: 'audit', label: 'Audit Trail', range: true, roles: ['super_admin', 'hr'] },
] as const;

export default function Reports() {
  const { user, can } = useAuth();
  const { today, company, branch, branchName } = useApp();
  const { fail, toast } = useToast();
  const types = TYPES.filter((t) => !t.roles || (t.roles as readonly string[]).includes(user!.role));
  const [type, setType] = useState<string>(types[0].key);
  const [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [to, setTo] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [rep, setRep] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const cur = types.find((t) => t.key === type)!;
  const params = { ...(cur.range ? { from, to } : {}), ...('month' in cur ? { month } : {}) };
  const runIt = async () => { setBusy(true); try { setRep(await api.get(`/reports/${type}`, params)); } catch (e) { setRep(null); fail(e); } finally { setBusy(false); } };
  const csv = async () => { try { await downloadFile(`/reports/${type}`, `${rep?.title ?? type}.csv`.replace(/[^\w.\-]+/g, '_'), { ...params, format: 'csv' }); toast('CSV exported. The export is recorded in the audit trail.'); } catch (e) { fail(e); } };
  return (
    <>
      <PageHeader title="Reports & Export Manager" icon={BarChart3} subtitle="HR, attendance, leave and payroll reports — preview, export to CSV or print. Data is scoped to your role and branch." />
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3 p-5">
          <Field label="Report" className="min-w-56"><select className="input" value={type} onChange={(e) => { setType(e.target.value); setRep(null); }}>{types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></Field>
          {cur.range && <><Field label="From"><input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field></>}
          {'month' in cur && <Field label="Payroll month"><input type="month" className="input" value={month} max={today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} /></Field>}
          <div className="muted pb-2 text-xs">Branch: <b>{branch === 'all' ? (['super_admin', 'hr', 'finance'].includes(user!.role) ? 'All branches' : branchName(user!.branch_id)) : branchName(branch)}</b></div>
          <span className="flex-1" />
          <Button icon={Play} loading={busy} onClick={runIt}>Run report</Button>
          {rep && can('reports', 'export') && <Button variant="secondary" icon={Download} onClick={csv}>Export CSV</Button>}
          {rep && <PrintButton label="Print" />}
        </div>
      </Card>
      <Card className="overflow-hidden">
        <CardHeader icon={FileSpreadsheet} title={rep?.title ?? 'Report preview'} subtitle={rep ? `${rep.rows.length} row(s) · generated ${fmtDateTime(rep.generated_at)} by ${rep.generated_by}` : 'Choose a report and click “Run report”'} />
        {!rep ? <Empty icon={BarChart3} title="No report generated yet" /> : !rep.rows.length ? <Empty title="No rows for the selected filters" /> : (
          <div className="p-3">
            <Printable active>
              <div className="bg-white p-3 text-black">
                <div className="mb-2 flex items-end justify-between border-b-2 border-emerald-700 pb-1.5"><div><p className="text-base font-extrabold text-emerald-800">{company.name || 'ZKC INDIA'}</p><p className="text-sm font-bold">{rep.title}</p></div><p className="text-[10px] text-slate-600">Generated {fmtDateTime(rep.generated_at)} · {rep.generated_by}</p></div>
                <table className="w-full border-collapse text-[10.5px]">
                  <thead><tr className="bg-emerald-50">{rep.columns.map((c: string) => <th key={c} className="border border-slate-300 px-1.5 py-1 text-left font-bold whitespace-nowrap">{c}</th>)}</tr></thead>
                  <tbody>{rep.rows.map((r: any[], i: number) => <tr key={i} className="odd:bg-white even:bg-slate-50">{r.map((v, j) => <td key={j} className="max-w-72 truncate border border-slate-200 px-1.5 py-1" title={String(v ?? '')}>{v ?? ''}</td>)}</tr>)}</tbody>
                </table>
              </div>
            </Printable>
          </div>
        )}
      </Card>
    </>
  );
}
