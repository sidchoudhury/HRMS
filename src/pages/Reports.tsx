import { useState } from 'react';
import { BarChart3, Download, FileSpreadsheet, Play } from 'lucide-react';
import { api, downloadFile } from '../lib/api.ts';
import { useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { Button, Card, CardHeader, Empty, ErrorBox, Field, PageHeader, PrintButton, Printable, Spinner, Tabs } from '../components/ui.tsx';
import { useApi } from '../lib/ctx.tsx';
import { AnalyticsGrid } from '../components/Analytics.tsx';
import { addDays, fmtDate, titleCase } from '../lib/format.ts';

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
  const [tab, setTab] = useState<'reports' | 'analytics'>('reports');
  const cur = types.find((t) => t.key === type)!;
  const params = { ...(cur.range ? { from, to } : {}), ...('month' in cur ? { month } : {}) };
  const runIt = async () => { setBusy(true); try { setRep(await api.get(`/reports/${type}`, params)); } catch (e) { setRep(null); fail(e); } finally { setBusy(false); } };
  const csv = async () => { try { await downloadFile(`/reports/${type}`, `${rep?.title ?? type}.csv`.replace(/[^\w.\-]+/g, '_'), { ...params, format: 'csv' }); toast('CSV exported. The export is recorded in the audit trail.'); } catch (e) { fail(e); } };
  return (
    <>
      <PageHeader title="Reports & Export Manager" icon={BarChart3} subtitle="HR, attendance, leave and payroll reports — preview, export to CSV or print. Data is scoped to your role and branch." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'reports', label: 'Reports & Registers' }, { key: 'analytics', label: 'Analytics Charts' }]} />
      {tab === 'analytics' ? <AnalyticsPanel /> : <>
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
      </>}
    </>
  );
}

/** Live charts with branch / date filters, CSV export (audited on the server) and a printable data sheet. */
function AnalyticsPanel() {
  const { user, can, isGlobal } = useAuth();
  const { today, branches, branch, company } = useApp();
  const { fail, toast } = useToast();
  const [from, setFrom] = useState(addDays(today, -29));
  const [to, setTo] = useState(today);
  const [br, setBr] = useState(branch);
  const params = { from, to, branch: isGlobal ? br : undefined };
  const { data: a, loading, error } = useApi<any>('/analytics', params, [from, to, br]);
  const csv = async () => { try { await downloadFile('/analytics', `HRMS_Analytics_${from}_to_${to}.csv`, { ...params, format: 'csv' }); toast('CSV exported. The export is recorded in the audit trail.'); } catch (e) { fail(e); } };
  const sheets: [string, any[] | undefined, string][] = a ? [['Headcount by branch', a.org?.by_branch, 'name'], ['Headcount by department', a.org?.by_department, 'name'], ['Onboarding funnel', a.org?.funnel, 'stage'],
    ['Attendance compliance', a.org?.compliance, 'label'], ['Leave used vs allotted', a.org?.leave, 'type'], ['Tasks by status', a.org?.tasks, 'status'], ['Performance ratings', a.org?.performance, 'rating'],
    ['Payroll breakdown (₹)', a.finance?.payroll, 'month'], ['Payroll cost by branch (₹)', a.finance?.branch_cost, 'name'], ['Expense & loan trend (₹)', a.finance?.spend_trend, 'month'], ['Salary payment status', a.finance?.payment_split, 'status'],
    ['Attendance trend', a.org?.trend, 'date']] : [];
  return (
    <>
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3 p-5">
          {isGlobal ? <Field label="Branch" className="min-w-56"><select data-testid="analytics-branch-filter" className="input" value={br} onChange={(e) => setBr(e.target.value)}><option value="all">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}</select></Field>
            : <div className="muted pb-2 text-xs">Branch: <b>{branches.find((b) => b.id === user!.branch_id)?.name ?? 'My branch'}</b></div>}
          <Field label="From"><input data-testid="analytics-from" type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input data-testid="analytics-to" type="date" className="input" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} /></Field>
          <div className="flex gap-1.5 pb-0.5">{[7, 30, 90].map((n) => <Button key={n} size="sm" variant="ghost" onClick={() => { setTo(today); setFrom(addDays(today, -(n - 1))); }}>{n} days</Button>)}</div>
          <span className="flex-1" />
          {a && can('reports', 'export') && <Button variant="secondary" icon={Download} onClick={csv}>Export CSV</Button>}
          {a && <PrintButton label="Print data sheet" />}
        </div>
      </Card>
      {loading && !a ? <Spinner /> : error || !a ? <ErrorBox message={error ?? 'Could not load analytics'} /> : (
        <>
          <AnalyticsGrid a={a} />
          <Card className="mt-4 overflow-hidden">
            <CardHeader icon={FileSpreadsheet} title="Data sheet (printable)" subtitle={`The figures behind the charts · ${fmtDate(a.from)} – ${fmtDate(a.to)} · ${a.scope}`} />
            <div className="p-3">
              <Printable active>
                <div className="bg-white p-3 text-black">
                  <div className="mb-2 flex items-end justify-between border-b-2 border-emerald-700 pb-1.5"><div><p className="text-base font-extrabold text-emerald-800">{company.name || 'ZKC INDIA'}</p><p className="text-sm font-bold">HRMS Analytics — {a.scope}</p></div><p className="text-[10px] text-slate-600">{fmtDate(a.from)} – {fmtDate(a.to)} · generated {fmtDateTime(a.generated_at)} by {user!.name}</p></div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                    {sheets.filter(([, rows]) => rows?.length).map(([title, rows, key]) => {
                      const cols = Object.keys(rows![0]).filter((k) => k !== key && typeof rows![0][k] === 'number');
                      return (
                        <table key={title} className={`w-full border-collapse self-start text-[10.5px] ${title === 'Attendance trend' ? 'col-span-2' : ''}`}>
                          <caption className="pb-0.5 text-left text-[11px] font-bold">{title}</caption>
                          <thead><tr className="bg-emerald-50"><th className="border border-slate-300 px-1.5 py-1 text-left">{titleCase(key)}</th>{cols.map((c) => <th key={c} className="border border-slate-300 px-1.5 py-1 text-right">{titleCase(c)}</th>)}</tr></thead>
                          <tbody>{rows!.map((r, i) => <tr key={i}><td className="border border-slate-200 px-1.5 py-0.5">{String(r[key])}</td>{cols.map((c) => <td key={c} className="border border-slate-200 px-1.5 py-0.5 text-right tabular-nums">{Number(r[c]).toLocaleString('en-IN')}</td>)}</tr>)}</tbody>
                        </table>
                      );
                    })}
                  </div>
                </div>
              </Printable>
            </div>
          </Card>
        </>
      )}
    </>
  );
}
