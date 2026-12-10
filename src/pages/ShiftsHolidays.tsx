import { useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight } from 'lucide-react';
import { useApi, useApp, useAuth } from '../lib/ctx.tsx';
import { Button, Card, CardHeader, PageHeader, Tabs } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';
import { fmtMonth } from '../lib/format.ts';

function CompanyCalendar() {
  const { today } = useApp();
  const { user } = useAuth();
  const [month, setMonth] = useState(today.slice(0, 7));
  const hol = useApi<any[]>('/holidays');
  const shifts = useApi<any[]>('/shifts');
  const off = (shifts.data ?? []).find((s) => s.data.is_default)?.data.weekly_off ?? 'Sunday';
  const offIdx = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].indexOf(off);
  const cells = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return [...Array(first).fill(null), ...Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)] as (string | null)[];
  }, [month]);
  const shift = (d: number) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + d, 1)).toISOString().slice(0, 7); };
  const byDate = new Map((hol.data ?? []).filter((h) => !h.branch_id || user!.branch_id === h.branch_id || ['super_admin', 'hr', 'finance'].includes(user!.role)).map((h) => [h.data.date, h]));
  const working = cells.filter((d) => d && new Date(d + 'T00:00:00Z').getUTCDay() !== offIdx && !byDate.has(d)).length;
  return (
    <Card className="overflow-hidden">
      <CardHeader title={`Company calendar — ${fmtMonth(month)}`} subtitle={`${working} working days · weekly off: ${off}`}
        actions={<><Button size="sm" variant="secondary" icon={ChevronLeft} aria-label="Previous month" onClick={() => setMonth(shift(-1))} /><Button size="sm" variant="secondary" onClick={() => setMonth(today.slice(0, 7))}>Today</Button><Button size="sm" variant="secondary" icon={ChevronRight} aria-label="Next month" onClick={() => setMonth(shift(1))} /></>} />
      <div className="grid grid-cols-7 gap-1.5 p-4">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="muted pb-1 text-center text-[11px] font-bold uppercase">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} />;
          const h = byDate.get(d);
          const isOff = new Date(d + 'T00:00:00Z').getUTCDay() === offIdx;
          return (
            <div key={d} className={`min-h-20 rounded-xl border p-2 text-xs ${d === today ? 'border-emerald-500 ring-2 ring-emerald-500/30' : 'border-slate-200 dark:border-slate-800'} ${h ? 'bg-rose-50 dark:bg-rose-500/10' : isOff ? 'bg-slate-50 dark:bg-slate-800/40' : ''}`}>
              <div className={`font-bold ${isOff || h ? 'text-rose-600 dark:text-rose-400' : ''}`}>{Number(d.slice(8))}</div>
              {h && <div className="mt-1 leading-tight font-semibold text-rose-700 dark:text-rose-300">{h.data.name}<div className="text-[10px] font-medium opacity-70">{h.branch_name ?? 'All branches'}</div></div>}
              {!h && isOff && <div className="muted mt-1 text-[10px]">Weekly off</div>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export default function ShiftsHolidays() {
  const [tab, setTab] = useState<'cal' | 'shifts' | 'holidays'>('cal');
  return (
    <>
      <PageHeader title="Shifts & Holidays" icon={CalendarClock} subtitle="Shift master, branch holidays and the company calendar. These drive late marking, leave day counts and payroll." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'cal', label: 'Company Calendar' }, { key: 'shifts', label: 'Shift Master' }, { key: 'holidays', label: 'Holidays' }]} />
      {tab === 'cal' && <CompanyCalendar />}
      {tab === 'shifts' && <ResourceView collection="shifts" />}
      {tab === 'holidays' && <ResourceView collection="holidays" />}
    </>
  );
}
