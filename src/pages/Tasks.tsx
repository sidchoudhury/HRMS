import { useState } from 'react';
import { CalendarDays, KanbanSquare, List, Plus } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate } from '../lib/format.ts';
import { Avatar, Badge, Button, Card, Empty, PageHeader, Spinner, Tabs } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';

const COLS = [['todo', 'To do', 'border-t-slate-400'], ['in_progress', 'In progress', 'border-t-sky-500'], ['review', 'In review', 'border-t-violet-500'], ['done', 'Done', 'border-t-emerald-500']] as const;
const PRIO: Record<string, string> = { Urgent: 'bad', High: 'warn', Medium: 'info', Low: 'neutral' };

function Board({ refresh, onChanged }: { refresh: number; onChanged: () => void }) {
  const { today } = useApp();
  const { fail } = useToast();
  const { data, loading, setData } = useApi<Rec[]>('/tasks', undefined, [refresh]);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const move = async (id: string, to: string) => {
    const t = data?.find((x) => x.id === id);
    if (!t || t.status === to) return;
    if (!t._actions.includes(to)) { fail(new Error('You can only move tasks assigned to you or within your team.')); return; }
    setData((d) => d && d.map((x) => (x.id === id ? { ...x, status: to } : x))); // optimistic
    try { await api.post(`/tasks/${id}/transition`, { action: to }); onChanged(); } catch (e) { fail(e); onChanged(); }
  };
  if (loading && !data) return <Spinner />;
  if (!data?.length) return <Card><Empty title="No tasks yet" hint="Create a task to start the board." /></Card>;
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {COLS.map(([key, label, border]) => {
        const items = data.filter((t) => t.status === key);
        return (
          <div key={key} onDragOver={(e) => { e.preventDefault(); setOver(key); }} onDragLeave={() => setOver(null)} onDrop={() => { if (drag) move(drag, key); setDrag(null); setOver(null); }}
            className={`card min-h-72 border-t-4 ${border} p-3 transition ${over === key ? 'ring-2 ring-emerald-500/50' : ''}`}>
            <div className="mb-3 flex items-center justify-between px-1"><h3 className="text-sm font-bold">{label}</h3><span className="rounded-full bg-slate-100 px-2 text-xs font-bold dark:bg-slate-800">{items.length}</span></div>
            <div className="space-y-2">
              {items.map((t) => (
                <article key={t.id} draggable={t._actions.length > 0} onDragStart={() => setDrag(t.id)} onDragEnd={() => setDrag(null)}
                  className={`rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-800 ${t._actions.length ? 'cursor-grab active:cursor-grabbing' : 'opacity-80'} ${drag === t.id ? 'opacity-40' : ''}`}>
                  <div className="mb-1.5 flex items-start justify-between gap-2"><p className="text-sm leading-snug font-semibold">{t.data.title}</p><Badge tone={PRIO[t.data.priority]} label={t.data.priority} /></div>
                  {t.refs.project_id && <p className="muted mb-1.5 text-xs">{t.refs.project_id}</p>}
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5"><Avatar name={t.employee_name} empId={t.employee_id} size="sm" /><span className="muted truncate text-xs">{t.employee_name}</span></span>
                    {t.data.due_date && <span className={`flex shrink-0 items-center gap-1 text-[11px] font-semibold ${t.data.due_date < today && key !== 'done' ? 'text-rose-600' : 'muted'}`}><CalendarDays className="size-3" />{fmtDate(t.data.due_date)}</span>}
                  </div>
                  <select aria-label="Move task" className="mt-2 w-full rounded-lg border border-slate-200 bg-transparent px-2 py-1 text-xs md:hidden dark:border-slate-600" value={t.status ?? ''} disabled={!t._actions.length} onChange={(e) => move(t.id, e.target.value)}>
                    {COLS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </article>
              ))}
              {!items.length && <p className="muted rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs dark:border-slate-700">Drop tasks here</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function Tasks() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'board' | 'list' | 'projects'>(() => (new URLSearchParams(window.location.search).get('tab') === 'projects' ? 'projects' : 'board'));
  const [n, setN] = useState(0);
  return (
    <>
      <PageHeader title="Tasks & Projects" icon={KanbanSquare} subtitle="Kanban board and list view. Drag a card between columns to update its status."
        actions={tab === 'board' && can('tasks', 'create') && <Button icon={Plus} onClick={() => setTab('list')}>New task (list view)</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'board', label: 'Kanban Board' }, { key: 'list', label: 'Task List' }, { key: 'projects', label: 'Projects' }]} />
      {tab === 'board' && <Board refresh={n} onChanged={() => setN((x) => x + 1)} />}
      {tab === 'list' && <ResourceView collection="tasks" onChanged={() => setN((x) => x + 1)} headerActions={<List className="hidden" />} />}
      {tab === 'projects' && <ResourceView collection="projects" />}
    </>
  );
}
