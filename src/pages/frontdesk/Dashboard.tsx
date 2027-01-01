// Front Desk receptionist dashboard: live counts from real records (assembled server-side from every enabled module),
// quick actions, pending actions, alerts and a recent activity timeline, with branch and date filters.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, BadgeCheck, Bell, Boxes, CalendarClock, ClipboardCheck, ConciergeBell, DoorClosed, DoorOpen, Hourglass, LogIn, LogOut, MonitorSmartphone,
  Package, PackageCheck, PackageOpen, RefreshCw, Send, Timer, UserCheck, Users, Wifi, WifiOff } from 'lucide-react';
import { useApi, useApp, useAuth } from '../../lib/ctx.tsx';
import { fmtDate, fmtDateTime } from '../../lib/format.ts';
import { Button, Card, CardHeader, Empty, ErrorBox, PageHeader, Spinner, Stat } from '../../components/ui.tsx';
import { useFdMeta } from '../../components/fd.tsx';

type Tone = 'emerald' | 'sky' | 'amber' | 'rose' | 'violet' | 'slate';
interface CardDef { key: string; label: string; icon: typeof Users; tone: Tone; link: string; sub: string; hint?: string }
const CARDS: CardDef[] = [
  { key: 'employees_inside', label: 'Employees inside', icon: Users, tone: 'emerald', link: '/attendance', sub: 'kiosk', hint: 'Punched in, not out, not on a gate pass' },
  { key: 'employees_on_gate_pass', label: 'On gate pass', icon: DoorOpen, tone: 'violet', link: '/front-desk/movement?tab=outside', sub: 'movement' },
  { key: 'employees_on_break', label: 'On break', icon: Timer, tone: 'slate', link: '/front-desk/movement?tab=outside', sub: 'movement', hint: 'Gate passes marked “Lunch or break”' },
  { key: 'visitors_today', label: "Today's visitors", icon: BadgeCheck, tone: 'sky', link: '/front-desk/visitors?tab=register', sub: 'visitors' },
  { key: 'visitors_inside', label: 'Visitors inside', icon: Users, tone: 'emerald', link: '/front-desk/visitors?tab=inside', sub: 'visitors' },
  { key: 'expected_visitors', label: 'Expected visitors', icon: CalendarClock, tone: 'sky', link: '/front-desk/visitors?tab=expected', sub: 'visitors' },
  { key: 'pending_visitor_approvals', label: 'Pending approvals', icon: Hourglass, tone: 'amber', link: '/front-desk/visitors?tab=register&status=awaiting_approval', sub: 'visitors' },
  { key: 'inward_today', label: "Today's inward couriers", icon: PackageOpen, tone: 'sky', link: '/front-desk/couriers?tab=inward', sub: 'couriers' },
  { key: 'outward_today', label: "Today's outward couriers", icon: Send, tone: 'sky', link: '/front-desk/couriers?tab=outward', sub: 'couriers' },
  { key: 'awaiting_collection', label: 'Parcels awaiting collection', icon: Package, tone: 'amber', link: '/front-desk/couriers?tab=pending', sub: 'couriers' },
  { key: 'interviews_today', label: "Today's interviews", icon: UserCheck, tone: 'violet', link: '/front-desk/interviews', sub: 'interviews' },
  { key: 'candidates_waiting', label: 'Candidates waiting', icon: Hourglass, tone: 'amber', link: '/front-desk/interviews?status=waiting', sub: 'interviews' },
  { key: 'materials_pending_return', label: 'Materials pending return', icon: Boxes, tone: 'amber', link: '/front-desk/materials?tab=pending', sub: 'materials' },
];
const OVERDUE_KEYS: [string, string, string][] = [
  ['overdue_visitors', 'visitors overstaying', '/front-desk/visitors?tab=inside'], ['overdue_returns', 'gate pass returns overdue', '/front-desk/movement?tab=overdue'],
  ['materials_overdue', 'material returns overdue', '/front-desk/materials?tab=pending&status=overdue'], ['couriers_delayed', 'deliveries delayed', '/front-desk/couriers?tab=outward&status=delayed'],
];

function useClock(): Date { const [n, setN] = useState(() => new Date()); useEffect(() => { const t = setInterval(() => setN(new Date()), 1000); return () => clearInterval(t); }, []); return n; }
function useOnline(): boolean { const [o, setO] = useState(navigator.onLine); useEffect(() => { const a = () => setO(true), b = () => setO(false); addEventListener('online', a); addEventListener('offline', b); return () => { removeEventListener('online', a); removeEventListener('offline', b); }; }, []); return o; }

export default function FrontDeskDashboard() {
  const { user, can } = useAuth();
  const { today } = useApp();   // the server's calendar date (IST)
  const meta = useFdMeta();
  const nav = useNavigate();
  const now = useClock();
  const online = useOnline();
  const [branch, setBranch] = useState('');
  const [date, setDate] = useState(today);
  useEffect(() => { setDate(today); }, [today]);   // follow the server's date once it has loaded
  const [tick, setTick] = useState(0);
  const d = useApi<any>('/front-desk/dashboard', { branch: branch || 'all', date }, [branch, date, tick]);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 60_000); return () => clearInterval(t); }, []);   // live refresh every minute
  useEffect(() => { if (meta && !meta.scope.all && meta.branches.length === 1) setBranch(meta.branches[0].id); }, [meta]);
  const mods = d.data?.modules ?? meta?.settings.modules ?? {};
  const cards = CARDS.filter((c) => mods[c.sub] && d.data?.cards?.[c.key] !== undefined);
  const overdue = OVERDUE_KEYS.filter(([k]) => Number(d.data?.cards?.[k] ?? 0) > 0);
  const branchName = meta?.branches.find((b) => b.id === branch)?.name ?? (meta?.scope.all ? 'All branches' : meta?.branches.map((b) => b.name).join(', '));
  const sec = meta?.scope.mode === 'security';
  const actions: { label: string; icon: typeof Users; to: string; show: boolean }[] = [
    { label: 'Employee Attendance', icon: MonitorSmartphone, to: '/kiosk', show: !!mods.kiosk && can('kiosk', 'create') },
    { label: 'Register Visitor', icon: LogIn, to: '/front-desk/visitors?tab=new', show: !!mods.visitors && !sec },
    { label: 'Visitor Check-out', icon: LogOut, to: '/front-desk/visitors?tab=checkout', show: !!mods.visitors },
    { label: 'Receive Courier', icon: PackageCheck, to: '/front-desk/couriers?tab=inward', show: !!mods.couriers && !sec },
    { label: 'Dispatch Courier', icon: Send, to: '/front-desk/couriers?tab=outward', show: !!mods.couriers && !sec },
    { label: 'Interview Check-in', icon: UserCheck, to: '/front-desk/interviews', show: !!mods.interviews },
    { label: 'Verify Gate Pass', icon: DoorClosed, to: '/front-desk/movement?tab=verify', show: !!mods.movement },
    { label: 'Material Entry', icon: Boxes, to: '/front-desk/materials?tab=inward', show: !!mods.materials },
  ];
  return (
    <>
      <PageHeader title="Front Desk" icon={ConciergeBell} subtitle="Administrative operations only: attendance, non-customer visitors, couriers, interviews, staff movement and material passes. Customer walk-ins are handled in the CRM."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={() => setTick((x) => x + 1)} loading={d.loading}>Refresh</Button>} />
      <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
          <span><span className="muted">Branch</span> <strong>{branchName ?? '—'}</strong></span>
          <span className="font-mono tabular-nums"><strong>{now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}</strong> · {now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })}</span>
          <span><span className="muted">On duty</span> <strong>{user?.name}</strong>{meta && <span className="muted"> ({meta.scope.mode === 'security' ? 'Security' : meta.scope.mode === 'reception' ? 'Reception' : meta.scope.mode === 'hr' ? 'HR' : meta.scope.mode === 'admin' ? 'Administrator' : 'Manager'})</span>}</span>
          <span className={`inline-flex items-center gap-1 text-xs font-semibold ${online ? 'text-emerald-600' : 'text-rose-600'}`}>{online ? <Wifi className="size-3.5" /> : <WifiOff className="size-3.5" />}{online ? 'Online' : 'Offline'}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {meta && (meta.scope.all || meta.branches.length > 1) && (
            <select aria-label="Branch filter" className="input !w-auto !py-1.5 text-sm" value={branch} onChange={(e) => setBranch(e.target.value)}>
              {meta.scope.all && <option value="">All branches</option>}{!meta.scope.all && <option value="">All my branches</option>}
              {meta.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>)}
          <input aria-label="Date filter" type="date" className="input !w-auto !py-1.5 text-sm" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} />
        </div>
      </Card>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {actions.filter((a) => a.show).map((a) => (
          <button key={a.label} onClick={() => nav(a.to)} className="card flex flex-col items-center gap-1.5 p-3 text-center text-xs font-semibold transition hover:border-emerald-400 hover:shadow-md focus-visible:ring-2 focus-visible:ring-emerald-500">
            <a.icon className="size-6 text-emerald-600" />{a.label}
          </button>))}
      </div>

      {d.error ? <ErrorBox message={d.error} /> : !d.data ? <Spinner /> : (
        <>
          {overdue.length > 0 && (
            <Card className="mb-4 flex flex-wrap items-center gap-3 border-rose-300 p-3 dark:border-rose-800">
              <AlertTriangle className="size-5 text-rose-600" /><strong className="text-sm">Overdue</strong>
              {overdue.map(([k, label, link]) => <button key={k} onClick={() => nav(link)} className="rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/10 dark:text-rose-300">{d.data.cards[k]} {label}</button>)}
            </Card>)}
          {date !== today && <p className="muted mb-2 text-xs">Showing counts for {fmtDate(date)}. “Inside now” figures always reflect the current moment.</p>}
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {cards.map((c) => <Stat key={c.key} label={c.label} value={d.data.cards[c.key]} icon={c.icon} tone={c.tone} hint={c.key === 'visitors_inside' && d.data.cards.visitors_inside_headcount != null ? `${d.data.cards.visitors_inside_headcount} people incl. accompanying` : c.hint} onClick={() => nav(c.link)} />)}
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader title="Pending actions" icon={ClipboardCheck} subtitle="Approvals, collections and dispatches waiting on someone" />
              <List items={d.data.pending} empty="Nothing pending." onOpen={(l) => nav(l)} />
            </Card>
            <Card>
              <CardHeader title="Alerts & reminders" icon={Bell} subtitle="Overstays, overdue returns, uncollected parcels, delays" />
              <List items={d.data.alerts} empty="No alerts right now." tone="rose" onOpen={(l) => nav(l)} />
            </Card>
            <Card>
              <CardHeader title="Recent activity" icon={Timer} subtitle="Latest front desk events" />
              {!d.data.activity.length ? <Empty title="No activity yet" hint="Check-ins, receipts and punches appear here." /> : (
                <ol className="max-h-96 space-y-2 overflow-y-auto p-4">
                  {d.data.activity.map((a: any, i: number) => (
                    <li key={i} className="flex gap-3 text-sm"><span className="mt-1.5 size-2 shrink-0 rounded-full bg-emerald-500" /><span className="min-w-0"><span className="block">{a.text}</span><span className="muted text-xs">{fmtDateTime(a.at)}</span></span></li>))}
                </ol>)}
            </Card>
          </div>
        </>
      )}
    </>
  );
}

function List({ items, empty, onOpen, tone = 'amber' }: { items: any[]; empty: string; onOpen: (link: string) => void; tone?: 'amber' | 'rose' }) {
  if (!items?.length) return <Empty title={empty} />;
  return (
    <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
      {items.map((p, i) => (
        <li key={i}>
          <button disabled={!p.link} onClick={() => p.link && onOpen(p.link)} className="flex w-full items-start gap-2 px-4 py-2.5 text-left text-sm hover:bg-slate-50 disabled:cursor-default dark:hover:bg-slate-800/50">
            <span className={`mt-1.5 size-2 shrink-0 rounded-full ${tone === 'rose' ? 'bg-rose-500' : 'bg-amber-500'}`} />
            <span className="min-w-0"><span className="block">{p.text}</span>{p.at && <span className="muted text-xs">{fmtDateTime(p.at)}</span>}</span>
          </button>
        </li>))}
    </ul>
  );
}
