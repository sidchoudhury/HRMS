import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, GitFork, ListTree, Search, Users } from 'lucide-react';
import { useApp, useAuth } from '../lib/ctx.tsx';
import type { EmpOption } from '../lib/ctx.tsx';
import { Avatar, Card, CardHeader, Empty, PageHeader, Tabs } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';

interface Node { e: EmpOption; kids: Node[]; total: number }

function build(list: EmpOption[]): Node[] {
  const ids = new Set(list.map((e) => e.id));
  const by = new Map<string, EmpOption[]>();
  for (const e of list) { const k = e.manager_id && ids.has(e.manager_id) && e.manager_id !== e.id ? e.manager_id : ''; by.set(k, [...(by.get(k) ?? []), e]); }
  const seen = new Set<string>();
  const mk = (e: EmpOption): Node => {
    seen.add(e.id);
    const kids = (by.get(e.id) ?? []).filter((k) => !seen.has(k.id)).map(mk);
    return { e, kids, total: kids.reduce((n, k) => n + 1 + k.total, 0) };
  };
  const roots = (by.get('') ?? []).map(mk);
  // anyone left is part of a reporting loop: show them at the top rather than hide them
  for (const e of list) if (!seen.has(e.id)) roots.push(mk(e));
  return roots.sort((a, b) => b.total - a.total);
}

function Box({ n, hit, open, toggle, branchCode }: { n: Node; hit: boolean; open: boolean; toggle: () => void; branchCode: string }) {
  return (
    <div className={`w-44 rounded-xl border bg-white p-3 text-center shadow-sm dark:bg-slate-900 ${hit ? 'border-emerald-500 ring-2 ring-emerald-500/30' : 'border-slate-200 dark:border-slate-700'}`}>
      <div className="flex justify-center"><Avatar name={n.e.name} empId={n.e.id} /></div>
      <p className="mt-1.5 truncate text-sm font-bold text-slate-900 dark:text-white" title={n.e.name}>{n.e.name}</p>
      <p className="truncate text-xs font-semibold text-emerald-700 dark:text-emerald-400" title={n.e.designation ?? ''}>{n.e.designation ?? '—'}</p>
      <p className="muted truncate text-[11px]">{n.e.department ?? 'No department'} · {branchCode}</p>
      {n.kids.length > 0 && (
        <button onClick={toggle} aria-expanded={open} className="mt-2 inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300">
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}{n.kids.length} direct · {n.total} total
        </button>
      )}
    </div>
  );
}

export function OrgChart() {
  const { employees, branches, branch } = useApp();
  const [q, setQ] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<'tree' | 'dept'>('tree');
  const code = (id: string) => branches.find((b) => b.id === id)?.code ?? '';
  const scoped = useMemo(() => (branch === 'all' ? employees : employees.filter((e) => e.branch_id === branch)), [employees, branch]);
  const roots = useMemo(() => build(scoped), [scoped]);
  const term = q.trim().toLowerCase();
  const hit = (e: EmpOption) => !!term && [e.name, e.code, e.designation, e.department].join(' ').toLowerCase().includes(term);
  const toggle = (id: string) => setClosed((p) => { const s = new Set(p); if (s.has(id)) s.delete(id); else s.add(id); return s; });
  const render = (n: Node) => {
    const open = !closed.has(n.e.id);
    return <li key={n.e.id}><Box n={n} hit={hit(n.e)} open={open} toggle={() => toggle(n.e.id)} branchCode={code(n.e.branch_id)} />{open && n.kids.length > 0 && <ul className={n.kids.length > 2 && n.kids.every((k) => !k.kids.length) ? 'org-stack' : undefined}>{n.kids.map(render)}</ul>}</li>;
  };
  const depts = useMemo(() => {
    const m = new Map<string, EmpOption[]>();
    for (const e of scoped) m.set(e.department || 'No department', [...(m.get(e.department || 'No department') ?? []), e]);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [scoped]);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = scroller.current; if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2; }, [roots, view]);
  const matches = term ? scoped.filter(hit).length : 0;
  return (
    <>
      <PageHeader title="Organization Chart" icon={GitFork} subtitle="Reporting structure built live from each employee's reporting manager. Change a reporting line in Employee Mapping and it updates here." />
      <Tabs value={view} onChange={setView} tabs={[{ key: 'tree', label: 'Reporting hierarchy' }, { key: 'dept', label: 'By department' }]} />
      <Card className="overflow-hidden">
        <CardHeader icon={Users} title={view === 'tree' ? 'Reporting hierarchy' : 'Departments'} subtitle={`${scoped.length} employees${term ? ` · ${matches} match(es) highlighted` : ''}`} actions={<>
          {view === 'tree' && <button className="text-xs font-bold text-emerald-700 hover:underline dark:text-emerald-400" onClick={() => setClosed(closed.size ? new Set() : new Set(scoped.map((e) => e.id)))}>{closed.size ? 'Expand all' : 'Collapse all'}</button>}
          <div className="relative"><Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-slate-400" /><input aria-label="Find employee" className="input !w-56 !py-1.5 !pl-8 text-xs" placeholder="Find name, ID, designation…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </>} />
        {!scoped.length ? <Empty icon={GitFork} title="No employees in this branch" /> : view === 'tree' ? (
          <div ref={scroller} className="overflow-x-auto p-6"><ul className="org-tree w-max min-w-full gap-6">{roots.map(render)}</ul></div>
        ) : (
          <div className="grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-3">{depts.map(([name, list]) => (
            <div key={name} className="rounded-xl border border-slate-200 dark:border-slate-800">
              <p className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm font-bold dark:border-slate-800">{name}<span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">{list.length}</span></p>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">{list.map((e) => (
                <li key={e.id} className={`flex items-center gap-3 px-4 py-2 ${hit(e) ? 'bg-emerald-50 dark:bg-emerald-500/10' : ''}`}><Avatar name={e.name} empId={e.id} size="sm" /><div className="min-w-0"><p className="truncate text-sm font-semibold">{e.name}</p><p className="muted truncate text-xs">{e.designation ?? '—'} · {code(e.branch_id)}</p></div></li>
              ))}</ul>
            </div>
          ))}</div>
        )}
      </Card>
    </>
  );
}

export function Masters() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'departments' | 'designations'>('departments');
  return (
    <>
      <PageHeader title="Department & Designation Master" icon={ListTree} subtitle={can('masters', 'create') ? 'The lists offered in Add / Edit Employee. New employees can only be given a department and designation that exist here.' : 'Read-only for your role.'} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'departments', label: 'Department Master' }, { key: 'designations', label: 'Designation Master' }]} />
      {tab === 'departments' && <ResourceView collection="departments" createLabel="Add Department" />}
      {tab === 'designations' && <ResourceView collection="designations" createLabel="Add Designation" />}
    </>
  );
}
