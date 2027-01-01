// Front Desk reports: one list of every registered report (only enabled modules), date range / branch / status / search
// filters, sortable columns, pagination, and Excel / PDF / CSV / print output built from the same server rows.
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ClipboardList, FileSpreadsheet, FileText, Play, Printer } from 'lucide-react';
import { api, downloadFile } from '../../lib/api.ts';
import { useApi, useApp, useToast } from '../../lib/ctx.tsx';
import { addDays } from '../../lib/format.ts';
import { Button, Card, Empty, ErrorBox, Field, PageHeader, Spinner } from '../../components/ui.tsx';
import { EmployeePicker, esc, printHtml, useFdMeta } from '../../components/fd.tsx';
import type { EmpOpt } from '../../components/fd.tsx';

interface ReportDef { key: string; title: string; group: string; exportable: boolean }
interface Result { key: string; title: string; subtitle: string; columns: string[]; rows: (string | number | null)[][]; total: number; page: number; page_size: number; note: string | null }

export default function FdReports() {
  const meta = useFdMeta();
  const { fail, toast } = useToast();
  const defs = useApi<ReportDef[]>('/front-desk/reports');
  const [key, setKey] = useState(() => new URLSearchParams(location.search).get('r') ?? '');
  const { today } = useApp();
  const [f, setF] = useState({ from: addDays(today, -30), to: today, branch: '', status: '', q: '' });
  useEffect(() => { setF((x) => ({ ...x, from: addDays(today, -30), to: today })); }, [today]);   // follow the server's date once it has loaded
  const [emp, setEmp] = useState<EmpOpt | null>(null);
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null);
  const [page, setPage] = useState(1);
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (!key && defs.data?.length) setKey(defs.data[0].key); }, [defs.data, key]);
  const groups = useMemo(() => { const m = new Map<string, ReportDef[]>(); for (const d of defs.data ?? []) m.set(d.group, [...(m.get(d.group) ?? []), d]); return [...m.entries()]; }, [defs.data]);
  const cur = defs.data?.find((d) => d.key === key);
  const params = (extra: Record<string, unknown> = {}) => ({ ...f, branch: f.branch || 'all', employee: emp?.id, sort: sort?.col, dir: sort?.dir, page, page_size: 50, ...extra });
  const run = async (p = page, s = sort) => {
    if (!key) return;
    setBusy('run');
    try { setRes(await api.get<Result>(`/front-desk/reports/${key}`, { ...params(), page: p, sort: s?.col, dir: s?.dir })); setPage(p); } catch (e) { setRes(null); fail(e); } finally { setBusy(null); }
  };
  useEffect(() => { setRes(null); setSort(null); setPage(1); }, [key]);
  const exp = async (format: 'xlsx' | 'pdf' | 'csv') => {
    setBusy(format);
    try { await downloadFile(`/front-desk/reports/${key}`, `${(cur?.title ?? key).replace(/[^\w\-]+/g, '_')}_${f.from}_${f.to}.${format}`, params({ format })); toast('Exported. The export is recorded in the audit trail.'); } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const print = async () => {
    setBusy('print');
    try {
      const all = await api.get<Result>(`/front-desk/reports/${key}`, { ...params(), page: 1, page_size: 200 });
      printHtml(all.title, `<h1>${esc(all.title)}</h1><p class="sub">${esc(all.subtitle)}</p>${all.total > all.rows.length ? `<p class="sub">Showing the first ${all.rows.length} of ${all.total} rows. Use Excel or PDF for the full register.</p>` : ''}
        <table><thead><tr>${all.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${all.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>${all.note ? `<p class="sub">${esc(all.note)}</p>` : ''}`,
        '@page{size:A4 landscape;margin:10mm} body{font:11px system-ui,sans-serif} h1{font-size:16px;margin:0} .sub{color:#555;margin:2px 0 8px} table{border-collapse:collapse;width:100%} th,td{border:1px solid #ccc;padding:3px 5px;text-align:left;vertical-align:top} th{background:#f1f5f9}');
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const toggleSort = (i: number) => { const s = sort?.col === i ? { col: i, dir: sort.dir === 'asc' ? 'desc' as const : 'asc' as const } : { col: i, dir: 'asc' as const }; setSort(s); if (res) run(1, s); };
  const pages = res ? Math.max(1, Math.ceil(res.total / res.page_size)) : 1;
  return (
    <>
      <PageHeader title="Front Desk Reports" icon={ClipboardList} subtitle="Registers and summaries from the front desk records, limited to your branches. Exports are audited." />
      {defs.error ? <ErrorBox message={defs.error} /> : !defs.data ? <Spinner /> : !defs.data.length ? <Card><Empty title="No reports available" hint="All front desk modules are switched off." /></Card> : (
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <Card className="max-h-[70vh] overflow-y-auto p-2">
            {groups.map(([g, list]) => (
              <div key={g} className="mb-2">
                <p className="muted px-2 py-1 text-[11px] font-bold tracking-wide uppercase">{g}</p>
                {list.map((d) => <button key={d.key} onClick={() => setKey(d.key)} className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${d.key === key ? 'bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}>{d.title}</button>)}
              </div>))}
          </Card>
          <div className="min-w-0 space-y-3">
            <Card className="p-4">
              <h2 className="mb-3 font-bold">{cur?.title}</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="From"><input type="date" className="input" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
                <Field label="To"><input type="date" className="input" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
                <Field label="Branch">
                  <select className="input" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })}>
                    <option value="">{meta?.scope.all ? 'All branches' : 'All my branches'}</option>
                    {meta?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </Field>
                <Field label="Status (optional)"><input className="input" placeholder="e.g. checked_in" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value.trim() })} /></Field>
                <Field label="Employee (optional)"><EmployeePicker label="Employee filter" value={emp} onChange={setEmp} branch={f.branch || undefined} /></Field>
                <Field label="Search in results"><input className="input" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Name, number, company…" /></Field>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button icon={Play} loading={busy === 'run'} onClick={() => run(1)}>Run report</Button>
                {cur?.exportable && <>
                  <Button variant="secondary" icon={FileSpreadsheet} loading={busy === 'xlsx'} onClick={() => exp('xlsx')}>Excel</Button>
                  <Button variant="secondary" icon={FileText} loading={busy === 'pdf'} onClick={() => exp('pdf')}>PDF</Button>
                  <Button variant="secondary" icon={FileText} loading={busy === 'csv'} onClick={() => exp('csv')}>CSV</Button>
                </>}
                <Button variant="secondary" icon={Printer} loading={busy === 'print'} onClick={print}>Print</Button>
                {!cur?.exportable && <span className="muted self-center text-xs">Exports need the Front Desk export permission (HR or administrator).</span>}
              </div>
            </Card>
            {res && (
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2 text-xs dark:border-slate-800">
                  <span className="muted">{res.subtitle}</span><strong>{res.total} row{res.total === 1 ? '' : 's'}</strong>
                </div>
                {!res.rows.length ? <Empty title="No records for these filters" /> : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="bg-slate-50 text-left text-xs dark:bg-slate-800/50">{res.columns.map((c, i) => (
                        <th key={i} className="px-3 py-2 font-semibold whitespace-nowrap"><button onClick={() => toggleSort(i)} className="inline-flex items-center gap-1">{c}{sort?.col === i && (sort.dir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}</button></th>))}</tr></thead>
                      <tbody>{res.rows.map((r, i) => <tr key={i} className="border-t border-slate-100 dark:border-slate-800">{r.map((c, j) => <td key={j} className="px-3 py-1.5 align-top">{c ?? '—'}</td>)}</tr>)}</tbody>
                    </table>
                  </div>)}
                {res.note && <p className="muted px-4 py-2 text-xs">{res.note}</p>}
                {pages > 1 && (
                  <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2 text-sm dark:border-slate-800">
                    <Button size="sm" variant="secondary" disabled={page <= 1 || !!busy} onClick={() => run(page - 1)}>Previous</Button>
                    <span>Page {page} of {pages}</span>
                    <Button size="sm" variant="secondary" disabled={page >= pages || !!busy} onClick={() => run(page + 1)}>Next</Button>
                  </div>)}
              </Card>)}
          </div>
        </div>)}
    </>
  );
}
