// Employee mobile app (installable PWA) — a phone-first shell over the same REST APIs and RBAC as the desktop workspace.
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Bell, Camera, CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, CircleUser, ClipboardCheck, ClipboardList, DoorOpen, FileText, Home, IndianRupee,
  KeyRound, LifeBuoy, ListChecks, LogOut, MapPin, Megaphone, Monitor, Moon, PartyPopper, Plane, Plus, Receipt, Send, Smartphone, Sun, UserCheck, Wallet, History,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { COLLECTION_MAP } from '../../shared/collections.ts';
import type { CollectionDef, TransitionDef } from '../../shared/collections.ts';
import { api } from '../lib/api.ts';
import { ProfilePhotoModal } from '../components/Photo.tsx';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtMonth, fmtTime, hours, inr, titleCase, todayIST, monthEnd } from '../lib/format.ts';
import { Avatar, Badge, Button, Empty, ErrorBox, Field, Modal, Spinner } from '../components/ui.tsx';
import { FieldInput, displayValue } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';
import { ChangePassword } from '../components/Shell.tsx';
import { PunchCard } from '../pages/Attendance.tsx';
import { setDesktopPreferred } from './prefer.ts';

/** Self-service request types offered on the phone, in menu order */
const REQUESTS: { name: string; label: string; icon: LucideIcon; tone: string }[] = [
  { name: 'leave-requests', label: 'Leave', icon: CalendarDays, tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' },
  { name: 'gate-passes', label: 'Gate Pass', icon: DoorOpen, tone: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300' },
  { name: 'expenses', label: 'Expense Claim', icon: Receipt, tone: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
  { name: 'attendance-corrections', label: 'Attendance Fix', icon: UserCheck, tone: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300' },
  { name: 'tickets', label: 'Helpdesk', icon: LifeBuoy, tone: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' },
  { name: 'tasks', label: 'Tasks', icon: ListChecks, tone: 'bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300' },
  { name: 'travel-claims', label: 'Travel Claim', icon: Plane, tone: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300' },
  { name: 'loans', label: 'Loan / Advance', icon: Wallet, tone: 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300' },
  { name: 'site-visits', label: 'Site Visit', icon: MapPin, tone: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300' },
  { name: 'activity-logs', label: 'Work Log', icon: ClipboardList, tone: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200' },
  { name: 'resignations', label: 'Resignation', icon: FileText, tone: 'bg-stone-200 text-stone-700 dark:bg-stone-700 dark:text-stone-200' },
];
const ATT_TONE: Record<string, string> = { present: 'bg-emerald-500', late: 'bg-amber-500', half_day: 'bg-orange-500', missing_punch: 'bg-rose-600', absent: 'bg-rose-500', leave: 'bg-sky-500', holiday: 'bg-violet-500', weekly_off: 'bg-slate-400' };

function useRequests() {
  const { can } = useAuth();
  return useMemo(() => REQUESTS.filter((r) => COLLECTION_MAP[r.name] && can(COLLECTION_MAP[r.name].module)), [can]);
}
const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="space-y-2"><div className="flex items-center justify-between px-1"><h2 className="text-[13px] font-bold tracking-wide text-slate-500 uppercase dark:text-slate-400">{title}</h2>{action}</div>{children}</section>
);
const Row = ({ icon: I, tone, title, sub, right, to, onClick }: { icon?: LucideIcon; tone?: string; title: ReactNode; sub?: ReactNode; right?: ReactNode; to?: string; onClick?: () => void }) => {
  const inner = (
    <>
      {I && <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${tone ?? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}><I className="size-5" /></span>}
      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-900 dark:text-white">{title}</span>{sub && <span className="muted block truncate text-xs">{sub}</span>}</span>
      {right ?? <ChevronRight className="size-4 shrink-0 text-slate-400" />}
    </>
  );
  const cls = 'flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left active:bg-slate-50 dark:active:bg-slate-800/60';
  return to ? <Link to={to} className={cls}>{inner}</Link> : <button type="button" onClick={onClick} className={cls}>{inner}</button>;
};
const List = ({ children }: { children: ReactNode }) => <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">{children}</div>;

// ───────── Shell ─────────
function Shell({ children }: { children: ReactNode }) {
  const { user, can } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const notif = useApi<{ items: any[]; unread: number }>('/notifications', undefined, [loc.pathname]);
  const approver = user!.role !== 'employee';
  const root = ['/m', '/m/'].includes(loc.pathname);
  const TITLES: Record<string, string> = { attendance: 'My Attendance', requests: 'Requests', approvals: 'Approvals', payslips: 'My Payslips', notifications: 'Notifications', more: 'More', holidays: 'Holidays', notices: 'Notices' };
  const seg = loc.pathname.split('/')[2] ?? '';
  const title = seg === 'c' ? REQUESTS.find((r) => r.name === loc.pathname.split('/')[3])?.label ?? COLLECTION_MAP[loc.pathname.split('/')[3]]?.label ?? 'Requests' : TITLES[seg];
  const tabs: [string, string, LucideIcon, boolean][] = [
    ['/m', 'Home', Home, true], ['/m/attendance', 'Attendance', CalendarCheck, can('attendance')], ['/m/requests', 'Requests', ClipboardList, true],
    approver ? ['/m/approvals', 'Approvals', ClipboardCheck, true] : ['/m/payslips', 'Payslips', IndianRupee, can('payroll')], ['/m/more', 'More', CircleUser, true],
  ];
  const sub = !root && !tabs.some((t) => t[0] === loc.pathname);
  return (
    <div className="min-h-dvh bg-slate-200 dark:bg-black">
      <div className="relative mx-auto flex min-h-dvh w-full max-w-md flex-col bg-slate-50 shadow-xl dark:bg-slate-950">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 bg-emerald-700 px-3 text-white" style={{ paddingTop: 'env(safe-area-inset-top)', height: 'calc(3.5rem + env(safe-area-inset-top))' }}>
          {sub ? <button aria-label="Back" onClick={() => nav(-1)} className="grid size-9 place-items-center rounded-full active:bg-white/15"><ChevronLeft className="size-5" /></button>
            : <span className="grid size-9 place-items-center rounded-xl bg-white/15 text-sm font-extrabold">I</span>}
          <div className="min-w-0 flex-1"><p className="truncate text-[15px] leading-tight font-bold">{root ? 'INDO HRMS' : title}</p>{root && <p className="truncate text-[11px] text-emerald-100">{user!.designation ?? titleCase(user!.role)}{user!.code ? ` · ${user!.code}` : ''}</p>}</div>
          <Link to="/m/notifications" aria-label={`Notifications${notif.data?.unread ? ` (${notif.data.unread} unread)` : ''}`} className="relative grid size-10 place-items-center rounded-full active:bg-white/15">
            <Bell className="size-5" />{!!notif.data?.unread && <span className="absolute top-1 right-1 grid min-w-4.5 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold">{notif.data.unread > 9 ? '9+' : notif.data.unread}</span>}
          </Link>
        </header>
        <main className="flex-1 space-y-5 px-3 pt-4 pb-24">{children}</main>
        <nav aria-label="Primary" className="fixed bottom-0 left-1/2 z-30 flex w-full max-w-md -translate-x-1/2 border-t border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          {tabs.filter((t) => t[3]).map(([to, label, I]) => (
            <NavLink key={to} to={to} end={to === '/m'} className={({ isActive }) => `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${isActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}>
              <I className="size-5" />{label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}

// ───────── Home ─────────
function HomeScreen() {
  const { user, can } = useAuth();
  const { data, loading, error, reload } = useApi<any>('/dashboard');
  const reqs = useRequests();
  const me = data?.me;
  const hello = (() => { const h = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; })();
  const approvals: { collection: string; label: string; count: number }[] = data?.approvals ?? data?.org?.approvals ?? data?.team?.approvals ?? [];
  const pending = me ? Object.entries(me.pending as Record<string, number>).filter(([, v]) => v > 0) : [];
  const PEND: Record<string, [string, string]> = { leave: ['Leave awaiting approval', 'leave-requests'], expenses: ['Expense claims in process', 'expenses'], gate_passes: ['Active gate passes', 'gate-passes'], tickets: ['Open tickets', 'tickets'], tasks: ['Open tasks', 'tasks'] };
  return (
    <>
      <div className="flex items-center gap-3 px-1"><Avatar name={user!.name} empId={user!.employee_id} size="lg" /><div className="min-w-0"><p className="muted text-xs font-semibold">{hello}</p><p className="truncate text-lg leading-tight font-extrabold text-slate-900 dark:text-white">{user!.name}</p></div></div>
      {user!.employee_id && can('attendance', 'create') && <PunchCard onChange={reload} />}
      {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : (
        <>
          {approvals.length > 0 && (
            <Link to="/m/approvals" className="flex items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:ring-amber-500/30">
              <ClipboardCheck className="size-5 text-amber-700 dark:text-amber-300" /><span className="flex-1 text-sm font-semibold text-amber-900 dark:text-amber-200">{approvals.reduce((s, a) => s + a.count, 0)} request(s) need your action</span><ChevronRight className="size-4 text-amber-700 dark:text-amber-300" />
            </Link>
          )}
          <Section title="Quick actions">
            <div className="grid grid-cols-4 gap-2">
              {reqs.slice(0, 7).map((r) => (
                <Link key={r.name} to={`/m/c/${r.name}`} className="card flex min-h-20 flex-col items-center justify-center gap-1.5 p-2 text-center active:scale-95">
                  <span className={`grid size-9 place-items-center rounded-xl ${r.tone}`}><r.icon className="size-4.5" /></span><span className="text-[11px] leading-tight font-semibold">{r.label}</span>
                </Link>
              ))}
              <Link to="/m/requests" className="card flex min-h-20 flex-col items-center justify-center gap-1.5 p-2 text-center active:scale-95"><span className="grid size-9 place-items-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"><Plus className="size-4.5" /></span><span className="text-[11px] leading-tight font-semibold">All</span></Link>
            </div>
          </Section>
          {me && (
            <>
              <Section title="Leave balance" action={can('leave', 'create') && <Link to="/m/c/leave-requests?new=1" className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Apply</Link>}>
                <div className="grid grid-cols-3 gap-2">
                  {(me.balances as any[]).map((b) => (
                    <div key={b.type} className="card p-3 text-center"><p className="text-2xl font-extrabold text-slate-900 tabular-nums dark:text-white">{b.available}</p><p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">{b.type}</p><p className="muted text-[10px]">of {b.allotted}{b.pending ? ` · ${b.pending} pending` : ''}</p></div>
                  ))}
                </div>
              </Section>
              {pending.length > 0 && (
                <Section title="In progress"><List>{pending.map(([k, v]) => <Row key={k} icon={History} title={PEND[k]?.[0] ?? titleCase(k)} to={`/m/c/${PEND[k]?.[1] ?? ''}`} right={<span className="rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white">{v}</span>} />)}</List></Section>
              )}
              {me.last_payslip && can('payroll') && (
                <Section title="Latest payslip"><List><Row icon={IndianRupee} tone="bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" title={`${fmtMonth(me.last_payslip.month)} · ${inr(me.last_payslip.net)}`} sub={me.last_payslip.payment_status === 'paid' ? 'Paid' : 'Approved · payment pending'} to="/m/payslips" /></List></Section>
              )}
              {me.announcements?.length > 0 && (
                <Section title="Notices" action={<Link to="/m/notices" className="text-xs font-bold text-emerald-700 dark:text-emerald-400">All</Link>}>
                  <div className="space-y-2">{(me.announcements as any[]).slice(0, 2).map((a) => <Notice key={a.id} a={a} />)}</div>
                </Section>
              )}
              {me.upcoming_holidays?.length > 0 && (
                <Section title="Upcoming holidays" action={<Link to="/m/holidays" className="text-xs font-bold text-emerald-700 dark:text-emerald-400">All</Link>}>
                  <List>{(me.upcoming_holidays as any[]).slice(0, 3).map((h) => <Row key={h.date + h.name} icon={PartyPopper} tone="bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" title={h.name} sub={`${fmtDate(h.date)} · ${h.type}`} right={<span />} to="/m/holidays" />)}</List>
                </Section>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
const Notice = ({ a }: { a: any }) => (
  <article className="card p-4"><div className="mb-1 flex items-center gap-2"><Megaphone className="size-4 text-emerald-600" /><h3 className="flex-1 text-sm font-bold text-slate-900 dark:text-white">{a.title}</h3>{a.pinned && <Badge tone="warn" label="Pinned" />}</div>
    <p className="text-sm whitespace-pre-wrap text-slate-600 dark:text-slate-300">{a.body}</p><p className="muted mt-2 text-[11px]">{a.category}{a.publish_date ? ` · ${fmtDate(a.publish_date)}` : ''}</p></article>
);
function Notices() {
  const { data, loading, error } = useApi<any>('/dashboard');
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  const items: any[] = data?.me?.announcements ?? [];
  return items.length ? <div className="space-y-2">{items.map((a) => <Notice key={a.id} a={a} />)}</div> : <Empty title="No notices" hint="Circulars for your branch will appear here." />;
}
function Holidays() {
  const { data, loading, error } = useApi<any>('/dashboard');
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  const items: any[] = data?.me?.upcoming_holidays ?? [];
  return items.length ? <List>{items.map((h) => <Row key={h.date + h.name} icon={PartyPopper} tone="bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" title={h.name} sub={`${new Date(h.date + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' })}, ${fmtDate(h.date)}`} right={<Badge tone="violet" label={h.type} />} onClick={() => {}} />)}</List>
    : <Empty title="No upcoming holidays" />;
}

// ───────── Attendance ─────────
function AttendanceScreen() {
  const today = todayIST();
  const [month, setMonth] = useState(today.slice(0, 7));
  const to = month === today.slice(0, 7) ? today : monthEnd(month);
  const { data, loading, error } = useApi<any[]>('/attendance', { mine: 1, from: `${month}-01`, to }, [month]);
  const shift = (n: number) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); setMonth(d.toISOString().slice(0, 7)); };
  const counts = (data ?? []).reduce((m: Record<string, number>, r) => { m[r.status] = (m[r.status] ?? 0) + 1; return m; }, {});
  const mins = (data ?? []).reduce((s, r) => s + (r.work_minutes ?? 0), 0);
  return (
    <>
      <div className="card flex items-center justify-between p-2">
        <button aria-label="Previous month" onClick={() => shift(-1)} className="grid size-10 place-items-center rounded-xl active:bg-slate-100 dark:active:bg-slate-800"><ChevronLeft className="size-5" /></button>
        <p className="text-sm font-bold">{fmtMonth(month)}</p>
        <button aria-label="Next month" disabled={month >= today.slice(0, 7)} onClick={() => shift(1)} className="grid size-10 place-items-center rounded-xl active:bg-slate-100 disabled:opacity-30 dark:active:bg-slate-800"><ChevronRight className="size-5" /></button>
      </div>
      <div className="grid grid-cols-4 gap-2 text-center">
        {[['Present', (counts.present ?? 0) + (counts.late ?? 0)], ['Late', counts.late ?? 0], ['Half day', counts.half_day ?? 0], ['Hours', Math.round(mins / 60)]].map(([k, v]) => <div key={k} className="card p-2.5"><p className="text-xl font-extrabold tabular-nums">{v}</p><p className="muted text-[10px] font-semibold uppercase">{k}</p></div>)}
      </div>
      {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : !data?.length ? <Empty title="No attendance recorded" hint="Punches for this month will appear here." /> : (
        <List>
          {data.map((r) => (
            <div key={r.id} className="flex items-center gap-3 px-4 py-3">
              <div className="w-11 shrink-0 text-center"><p className="text-lg leading-none font-extrabold tabular-nums">{r.date.slice(8)}</p><p className="muted text-[10px] font-semibold uppercase">{new Date(r.date + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</p></div>
              <span className={`h-9 w-1 shrink-0 rounded-full ${ATT_TONE[r.status] ?? 'bg-slate-300'}`} />
              <div className="min-w-0 flex-1"><p className="text-sm font-semibold tabular-nums">{fmtTime(r.punch_in)} – {r.punch_out ? fmtTime(r.punch_out) : '…'}{r.punch_out && r.shift_end && r.shift_start && r.shift_end.slice(0, 10) !== r.shift_start.slice(0, 10) ? ' (+1 day)' : ''}</p><p className="muted text-xs">{hours(r.work_minutes)}{r.overtime_minutes ? ` · OT ${hours(r.overtime_minutes)}` : ''}{r.late_minutes ? ` · late ${r.late_minutes} min` : ''}</p></div>
              <Badge status={r.status} />
            </div>
          ))}
        </List>
      )}
      <Link to="/m/c/attendance-corrections?new=1" className="block text-center text-sm font-bold text-emerald-700 dark:text-emerald-400">Missed a punch? Request a correction</Link>
    </>
  );
}

// ───────── Generic collection (cards + sheets) ─────────
function summary(def: CollectionDef, r: Rec): { title: ReactNode; lines: ReactNode[] } {
  const cols = def.fields.filter((f) => f.table && f.type !== 'image');
  const [first, ...rest] = cols;
  return { title: first ? displayValue(first, r) : def.singular, lines: rest.slice(0, 4).map((f) => <span key={f.key}><span className="muted">{f.label.replace(/\s*\(.*\)$/, '')}:</span> {displayValue(f, r)}</span>) };
}
function CollectionScreen({ name, actionOnly }: { name: string; actionOnly?: boolean }) {
  const def = COLLECTION_MAP[name];
  const { user, can } = useAuth();
  const { employees } = useApp();
  const { toast, fail } = useToast();
  const [sp, setSp] = useSearchParams();
  const approver = user!.role !== 'employee' && !!def.owner;
  const [tab, setTab] = useState<'mine' | 'action' | 'all'>(actionOnly || sp.get('tab') === 'action' ? 'action' : 'mine');
  const { data, loading, error, reload } = useApi<Rec[]>(`/${name}`, approver ? { branch: 'all' } : { mine: 1 }, [name]);
  const [form, setForm] = useState<Record<string, any> | null>(null);
  const [editing, setEditing] = useState<Rec | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [act, setAct] = useState<{ rec: Rec; t: TransitionDef; values: Record<string, any>; employee_id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState('');
  const [refOptions, setRefOptions] = useState<Record<string, Rec[]>>({});

  const selfCreate = !def.noCreate && can(def.module, 'create') && !!user!.employee_id && def.owner === 'required' && !def.anyOwner && (!def.manageRoles || def.manageRoles.includes(user!.role));
  const editable = def.fields.filter((f) => !f.computed);
  const refs = [...new Set([...def.fields, ...(act?.t.fields ?? [])].filter((f) => f.type === 'ref').map((f) => f.ref!))].join(',');
  useEffect(() => {
    if (!(form || act) || !refs) return;
    let live = true;
    Promise.all(refs.split(',').map((r) => api.get<Rec[]>(`/${r}`, { branch: 'all' }).then((d) => [r, d] as const).catch(() => [r, []] as const))).then((p) => { if (live) setRefOptions(Object.fromEntries(p)); });
    return () => { live = false; };
  }, [!!form, !!act, refs]); // eslint-disable-line
  const blank = () => Object.fromEntries(editable.filter((f) => f.type === 'checkbox').map((f) => [f.key, false]));
  useEffect(() => { if (sp.get('new') === '1' && selfCreate) { setForm(blank()); setSp({}, { replace: true }); } }, [name]); // eslint-disable-line

  const needsMe = (r: Rec) => !r.is_mine && r._actions.length > 0;
  const rows = (data ?? []).filter((r) => tab === 'mine' ? r.is_mine : tab === 'action' ? needsMe(r) : true);
  const actionCount = (data ?? []).filter(needsMe).length;
  const detail = detailId ? (data ?? []).find((r) => r.id === detailId) ?? null : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    try {
      if (editing) await api.patch(`/${name}/${editing.id}`, { data: form });
      else await api.post(`/${name}`, { data: form, employee_id: user!.employee_id });
      toast(`${def.singular} ${editing ? 'updated' : 'submitted'}.`);
      setForm(null); setEditing(null); setTab('mine'); reload();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }
  async function run(rec: Rec, t: TransitionDef, values: Record<string, any> = {}, employee_id = '') {
    setBusy(true);
    try {
      await api.post(`/${name}/${rec.id}/transition`, { action: t.key, data: values, employee_id: employee_id || undefined });
      toast(`${t.label} — done.`);
      setAct(null); reload();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }
  // Every state change asks for confirmation in a sheet: a mis-tap on a phone must never approve or cancel anything.
  const start = (rec: Rec, key: string) => setAct({ rec, t: def.transitions!.find((x) => x.key === key)!, values: {}, employee_id: '' });
  async function remove(rec: Rec) {
    if (!window.confirm(`Delete this ${def.singular.toLowerCase()}?`)) return;
    try { await api.del(`/${name}/${rec.id}`); toast(`${def.singular} deleted.`); setDetailId(null); reload(); } catch (err) { fail(err); }
  }
  async function addComment(rec: Rec) {
    if (!comment.trim()) return;
    try { await api.post(`/${name}/${rec.id}/comments`, { text: comment }); setComment(''); reload(); } catch (err) { fail(err); }
  }
  const buttons = (rec: Rec, max?: number) => rec._actions.slice(0, max).map((k) => {
    const t = def.transitions!.find((x) => x.key === k)!;
    return <Button key={k} size="sm" className="min-h-10 flex-1" variant={t.tone === 'good' ? 'primary' : t.tone === 'bad' ? 'softDanger' : 'secondary'} onClick={(e) => { e.stopPropagation(); start(rec, k); }}>{t.label}</Button>;
  });

  return (
    <>
      {approver && !actionOnly && (
        <div className="card flex p-1 text-xs font-bold">
          {([['mine', 'Mine'], ['action', `Needs action${actionCount ? ` (${actionCount})` : ''}`], ['all', 'All']] as const).map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`min-h-10 flex-1 rounded-xl ${tab === k ? 'bg-emerald-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>{l}</button>)}
        </div>
      )}
      {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : rows.length === 0 ? (
        <Empty title={tab === 'action' ? 'Nothing waiting for you' : `No ${def.label.toLowerCase()} yet`} hint={tab === 'mine' && selfCreate ? `Tap “New ${def.singular}” to submit one.` : undefined} />
      ) : (
        <div className="space-y-2.5">
          {rows.map((r) => {
            const s = summary(def, r);
            return (
              <article key={r.id} className="card overflow-hidden">
                <button type="button" onClick={() => setDetailId(r.id)} className="block w-full px-4 pt-3.5 pb-3 text-left active:bg-slate-50 dark:active:bg-slate-800/60">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0"><p className="truncate text-[15px] font-bold text-slate-900 dark:text-white">{s.title}</p>{!r.is_mine && r.employee_name && <p className="truncate text-xs font-semibold text-emerald-700 dark:text-emerald-400">{r.employee_name} · {r.employee_code}</p>}</div>
                    {def.initial && <Badge status={r.status} />}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-700 dark:text-slate-300">{s.lines}</div>
                  <p className="muted mt-1.5 text-[11px]">Updated {fmtDate(r.updated_at)}</p>
                </button>
                {r._actions.length > 0 && <div className="flex gap-2 border-t border-slate-100 px-3 py-2.5 dark:border-slate-800">{buttons(r, 2)}</div>}
              </article>
            );
          })}
        </div>
      )}
      {selfCreate && !actionOnly && (
        <button onClick={() => { setEditing(null); setForm(blank()); }} className="fixed bottom-20 left-1/2 z-20 flex min-h-12 -translate-x-1/2 items-center gap-2 rounded-full bg-emerald-600 px-5 text-sm font-bold text-white shadow-lg shadow-emerald-900/30 active:scale-95" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
          <Plus className="size-5" />New {def.singular}
        </button>
      )}

      <Modal open={!!form} onClose={() => { setForm(null); setEditing(null); }} title={`${editing ? 'Edit' : 'New'} ${def.singular}`}
        footer={<><Button variant="secondary" className="min-h-11 flex-1" onClick={() => { setForm(null); setEditing(null); }}>Cancel</Button><Button loading={busy} className="min-h-11 flex-1" onClick={() => (document.getElementById(`mf-${name}`) as HTMLFormElement)?.requestSubmit()}>{editing ? 'Save' : 'Submit'}</Button></>}>
        {form && (
          <form id={`mf-${name}`} onSubmit={save} className="space-y-4">
            {editable.map((f) => <Field key={f.key} label={f.label} required={f.required} hint={f.hint}><FieldInput f={f} value={form[f.key]} refOptions={refOptions} onChange={(v) => setForm((p) => p && { ...p, [f.key]: v })} /></Field>)}
          </form>
        )}
      </Modal>

      <Modal open={!!detail} onClose={() => setDetailId(null)} title={detail ? `${def.singular}${detail.data.pass_no ? ` · ${detail.data.pass_no}` : detail.data.ref_no ? ` · ${detail.data.ref_no}` : ''}` : ''} subtitle={detail && `Created ${fmtDateTime(detail.created_at)}`}
        footer={detail && (detail._actions.length > 0 || detail._can.edit || detail._can.delete) ? <div className="flex w-full flex-wrap gap-2">
          {detail._can.delete && <Button size="sm" className="min-h-10" variant="softDanger" onClick={() => remove(detail)}>Delete</Button>}
          {detail._can.edit && <Button size="sm" className="min-h-10" variant="secondary" onClick={() => { setEditing(detail); setForm(Object.fromEntries(editable.map((f) => [f.key, detail.data[f.key]]))); setDetailId(null); }}>Edit</Button>}
          {buttons(detail)}
        </div> : undefined}>
        {detail && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">{def.initial && <Badge status={detail.status} />}{def.owner && <span className="text-sm font-semibold">{detail.employee_name ?? 'Unassigned'}{detail.employee_code && <span className="muted font-normal"> ({detail.employee_code})</span>}</span>}</div>
            <dl className="divide-y divide-slate-100 dark:divide-slate-800">
              {def.fields.filter((f) => detail.data[f.key] !== undefined && detail.data[f.key] !== null && detail.data[f.key] !== '').map((f) => (
                <div key={f.key} className={f.type === 'textarea' || f.type === 'image' ? 'py-2' : 'flex justify-between gap-4 py-2'}><dt className="muted text-xs font-semibold">{f.label}</dt><dd className="text-sm font-medium whitespace-pre-wrap text-slate-900 dark:text-white">{displayValue(f, detail)}</dd></div>
              ))}
              {['payment_mode', 'payment_ref', 'payment_date', 'approved_by', 'decision_remarks'].filter((k) => detail.data[k] && !def.fields.some((f) => f.key === k)).map((k) => (
                <div key={k} className="flex justify-between gap-4 py-2"><dt className="muted text-xs font-semibold">{titleCase(k)}</dt><dd className="text-sm font-medium">{k.endsWith('_date') ? fmtDate(detail.data[k]) : String(detail.data[k])}</dd></div>
              ))}
            </dl>
            {!!detail.data.history?.length && (
              <div><p className="label">Activity trail</p>
                <ol className="space-y-2 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
                  {detail.data.history.map((h: any, i: number) => (
                    <li key={i} className="relative text-sm"><span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full bg-emerald-500 ring-4 ring-white dark:ring-slate-900" /><b>{h.action}</b> <span className="muted text-xs">by {h.by} · {fmtDateTime(h.at)}</span>{h.remarks && <div className="muted text-xs italic">“{h.remarks}”</div>}</li>
                  ))}
                </ol>
              </div>
            )}
            {def.comments && (
              <div><p className="label">Conversation</p>
                <div className="space-y-2">{(detail.data.comments ?? []).map((c: any, i: number) => <div key={i} className="rounded-xl bg-slate-50 px-3 py-2 text-sm dark:bg-slate-800/60"><b>{c.by}</b> <span className="muted text-xs">· {fmtDateTime(c.at)}</span><div className="whitespace-pre-wrap">{c.text}</div></div>)}</div>
                <div className="mt-2 flex gap-2"><input aria-label="Reply" className="input" placeholder="Write a reply…" value={comment} onChange={(e) => setComment(e.target.value)} /><Button icon={Send} aria-label="Send reply" onClick={() => addComment(detail)} /></div>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!act} onClose={() => setAct(null)} size="sm" title={act?.t.label ?? ''} subtitle={act ? `${def.singular}${act.rec.employee_name ? ` · ${act.rec.employee_name}` : ''}` : ''}
        footer={<><Button variant="secondary" className="min-h-11 flex-1" onClick={() => setAct(null)}>Back</Button><Button loading={busy} className="min-h-11 flex-1" variant={act?.t.tone === 'bad' ? 'danger' : 'primary'} onClick={() => (document.getElementById(`ma-${name}`) as HTMLFormElement)?.requestSubmit()}>Confirm</Button></>}>
        {act && (
          <form id={`ma-${name}`} className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(act.rec, act.t, act.values, act.employee_id); }}>
            <p className="text-sm text-slate-600 dark:text-slate-300">{summary(def, act.rec).title} — confirm “{act.t.label.toLowerCase()}”?</p>
            {act.t.assign && (
              <Field label="Employee" required><select className="input" required value={act.employee_id} onChange={(e) => setAct({ ...act, employee_id: e.target.value })}><option value="">Select employee…</option>{employees.filter((e) => user!.role !== 'manager' || e.branch_id === user!.branch_id).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
            )}
            {(act.t.fields ?? []).map((f) => <Field key={f.key} label={f.label} required={f.required} hint={f.hint}><FieldInput f={f} value={act.values[f.key]} refOptions={refOptions} onChange={(v) => setAct((p) => p && { ...p, values: { ...p.values, [f.key]: v } })} /></Field>)}
          </form>
        )}
      </Modal>
    </>
  );
}
function CollectionRoute() {
  const { name = '' } = useParams();
  const { can } = useAuth();
  const def = COLLECTION_MAP[name];
  if (!def || !can(def.module)) return <Empty title="Not available" hint="Your role does not have access to this section." />;
  return <CollectionScreen key={name} name={name} />;
}
function RequestsScreen() {
  const reqs = useRequests();
  return <List>{reqs.map((r) => <Row key={r.name} icon={r.icon} tone={r.tone} title={r.label} sub={COLLECTION_MAP[r.name].label} to={`/m/c/${r.name}`} />)}</List>;
}
function ApprovalsScreen() {
  const { data, loading, error } = useApi<any>('/dashboard');
  const [open, setOpen] = useState<string | null>(null);
  const items: { collection: string; label: string; count: number }[] = data?.approvals ?? data?.org?.approvals ?? data?.team?.approvals ?? [];
  useEffect(() => { if (!open && items.length) setOpen(items[0].collection); }, [items.length]); // eslint-disable-line
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!items.length) return <Empty icon={ClipboardCheck} title="All caught up" hint="No requests are waiting for your decision. You can never approve your own requests — those go to another approver." />;
  return (
    <>
      <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1">
        {items.map((a) => <button key={a.collection} onClick={() => setOpen(a.collection)} className={`min-h-10 shrink-0 rounded-full px-4 text-xs font-bold ${open === a.collection ? 'bg-emerald-600 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700'}`}>{a.label} · {a.count}</button>)}
      </div>
      {open && <CollectionScreen key={open} name={open} actionOnly />}
    </>
  );
}

// ───────── Payslips ─────────
function Payslips() {
  const { data, loading, error } = useApi<any[]>('/payslips');
  const [slip, setSlip] = useState<any | null>(null);
  const { fail } = useToast();
  const open = async (s: any) => { try { setSlip(s.data?.earnings ? s : await api.get(`/payslips/${s.id}`)); } catch (e) { fail(e); } };
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!data?.length) return <Empty icon={IndianRupee} title="No payslips yet" hint="Payslips appear here once the month's payroll has been approved." />;
  const d = slip?.data;
  return (
    <>
      <List>{data.map((s) => <Row key={s.id} icon={IndianRupee} tone="bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" title={fmtMonth(s.month ?? s.data?.month)} sub={`Net ${inr(s.net ?? s.data?.net)}`} right={<Badge status={s.payment_status === 'paid' ? 'paid' : 'approved'} label={s.payment_status === 'paid' ? 'Paid' : 'Payment pending'} />} onClick={() => open(s)} />)}</List>
      <Modal open={!!slip} onClose={() => setSlip(null)} title={d ? `Payslip · ${fmtMonth(d.month)}` : ''} subtitle={d && `${d.employee.name} · ${d.employee.code}`}>
        {d && (
          <div className="space-y-4 text-sm">
            <div className="rounded-2xl bg-emerald-600 p-4 text-white"><p className="text-xs font-semibold text-emerald-100 uppercase">Net pay</p><p className="text-3xl font-extrabold tabular-nums">{inr(d.net)}</p><p className="text-xs text-emerald-100 italic">{d.net_words}</p></div>
            <div className="grid grid-cols-3 gap-2 text-center">{[['Payable days', d.attendance.payable], ['Paid leave', d.attendance.paid_leave], ['LOP days', d.attendance.lop]].map(([k, v]) => <div key={k} className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800/60"><p className="text-base font-bold tabular-nums">{v}</p><p className="muted text-[10px] font-semibold uppercase">{k}</p></div>)}</div>
            <div><p className="label">Earnings</p><dl>{d.earnings.map((e: any) => <div key={e.label} className="flex justify-between py-1"><dt>{e.label}</dt><dd className="font-semibold tabular-nums">{inr(e.earned)}</dd></div>)}<div className="flex justify-between border-t border-slate-200 py-1.5 font-bold dark:border-slate-700"><dt>Gross earned</dt><dd className="tabular-nums">{inr(d.gross_earned)}</dd></div></dl></div>
            <div><p className="label">Deductions</p><dl>{d.deductions.map((e: any) => <div key={e.label} className="flex justify-between py-1"><dt>{e.label}</dt><dd className="font-semibold tabular-nums">{inr(e.amount)}</dd></div>)}<div className="flex justify-between border-t border-slate-200 py-1.5 font-bold dark:border-slate-700"><dt>Total deductions</dt><dd className="tabular-nums">{inr(d.total_deductions)}</dd></div></dl></div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60"><p className="font-bold">Payment</p>{slip.payment_status === 'paid' ? <p>{slip.payment_mode} · Ref <b>{slip.payment_ref}</b> · {fmtDate(slip.payment_date)}</p> : <p className="muted">Payment not yet recorded by Finance.</p>}</div>
            <p className="muted text-center text-[11px]">For a printable payslip, open Payroll on the desktop site.</p>
          </div>
        )}
      </Modal>
    </>
  );
}

// ───────── Notifications ─────────
function Notifications() {
  const { data, loading, error, reload } = useApi<{ items: any[]; unread: number }>('/notifications');
  const { fail } = useToast();
  const read = async (id?: number) => { try { await api.post('/notifications/read', id ? { id } : {}); reload(); } catch (e) { fail(e); } };
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!data?.items.length) return <Empty icon={Bell} title="No notifications" hint="Approvals, payslips and reminders will show up here." />;
  return (
    <>
      {data.unread > 0 && <div className="text-right"><button onClick={() => read()} className="min-h-10 text-xs font-bold text-emerald-700 dark:text-emerald-400">Mark all as read</button></div>}
      <List>
        {data.items.map((n) => (
          <button key={n.id} type="button" onClick={() => { if (!n.read) read(n.id); }} className="flex w-full gap-3 px-4 py-3 text-left">
            <span className={`mt-1.5 size-2 shrink-0 rounded-full ${n.read ? 'bg-transparent' : 'bg-emerald-500'}`} />
            <span className="min-w-0 flex-1"><span className={`block text-sm ${n.read ? 'font-medium' : 'font-bold'} text-slate-900 dark:text-white`}>{n.title}</span>{n.body && <span className="muted block text-xs">{n.body}</span>}<span className="muted mt-0.5 block text-[11px]">{fmtDateTime(n.created_at)}</span></span>
          </button>
        ))}
      </List>
    </>
  );
}

// ───────── More / profile ─────────
function More() {
  const { user, logout, can, home } = useAuth();
  const { dark, toggleDark, company } = useApp();
  const nav = useNavigate();
  const [pw, setPw] = useState(false);
  const prof = useApi<any>(user!.employee_id ? `/employees/${user!.employee_id}` : null);
  const p = prof.data;
  const [photo, setPhoto] = useState(false);
  const { employees } = useApp();
  const myPhoto = employees.find((e) => e.id === user!.employee_id)?.photo_id ?? null;
  const standalone = typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
  return (
    <>
      {user!.employee_id && <ProfilePhotoModal open={photo} onClose={() => setPhoto(false)} employeeId={user!.employee_id} name={user!.name} currentPhoto={myPhoto} />}
      <div className="card p-4">
        <div className="flex items-center gap-3"><button type="button" aria-label="Change profile photo" onClick={() => setPhoto(true)} disabled={!user!.employee_id} className="relative shrink-0"><Avatar name={user!.name} empId={user!.employee_id} size="lg" />{user!.employee_id && <span className="absolute -right-0.5 -bottom-0.5 rounded-full bg-emerald-600 p-1 text-white"><Camera className="size-3" /></span>}</button><div className="min-w-0"><p className="truncate text-base font-extrabold text-slate-900 dark:text-white">{user!.name}</p><p className="muted truncate text-xs">{user!.designation ?? titleCase(user!.role)}{user!.code ? ` · ${user!.code}` : ''}</p><p className="muted truncate text-xs">{user!.email}</p></div></div>
        {p && (
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
            {[['Department', p.department], ['Branch', p.branch_name], ['Reporting to', p.manager_name], ['Date of joining', fmtDate(p.doj)], ['Official mobile', p.official_phone], ['Personal mobile', p.phone]].map(([k, v]) => <div key={k}><dt className="muted font-semibold">{k}</dt><dd className="truncate text-sm font-semibold text-slate-900 dark:text-white">{v || '—'}</dd></div>)}
          </dl>
        )}
      </div>
      <List>
        {can('payroll') && user!.role !== 'employee' && <Row icon={IndianRupee} title="My payslips" to="/m/payslips" />}
        <Row icon={Megaphone} title="Notices" to="/m/notices" />
        <Row icon={PartyPopper} title="Holiday calendar" to="/m/holidays" />
        {can('onboarding') && <Row icon={ClipboardCheck} title="My onboarding" sub="Joining form, documents and policies (desktop view)" onClick={() => { setDesktopPreferred(true); nav('/onboarding'); }} />}
      </List>
      <List>
        <Row icon={dark ? Sun : Moon} title={dark ? 'Light mode' : 'Dark mode'} onClick={toggleDark} right={<span />} />
        <Row icon={KeyRound} title="Change password" onClick={() => setPw(true)} />
        <Row icon={Monitor} title="Open desktop site" sub="All modules and reports" onClick={() => { setDesktopPreferred(true); nav(home); }} />
        <Row icon={LogOut} tone="bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" title="Sign out" onClick={() => { logout(); }} right={<span />} />
      </List>
      {!standalone && (
        <div className="card flex gap-3 p-4"><Smartphone className="size-5 shrink-0 text-emerald-600" /><p className="text-xs text-slate-600 dark:text-slate-300"><b>Install this app:</b> on Android Chrome open the ⋮ menu → “Add to Home screen”. On iPhone Safari tap Share → “Add to Home Screen”. It then opens full-screen like a native app.</p></div>
      )}
      <p className="muted text-center text-[11px]">INDO HRMS · Mobile</p>
      <ChangePassword open={pw} onClose={() => setPw(false)} />
    </>
  );
}

export default function MobileApp() {
  const { can } = useAuth();
  useEffect(() => { setDesktopPreferred(false); }, []);
  return (
    <Shell>
      <Routes>
        <Route index element={<HomeScreen />} />
        <Route path="attendance" element={can('attendance') ? <AttendanceScreen /> : <Navigate to="/m" replace />} />
        <Route path="requests" element={<RequestsScreen />} />
        <Route path="c/:name" element={<CollectionRoute />} />
        <Route path="approvals" element={<ApprovalsScreen />} />
        <Route path="payslips" element={can('payroll') ? <Payslips /> : <Navigate to="/m" replace />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="notices" element={<Notices />} />
        <Route path="holidays" element={<Holidays />} />
        <Route path="more" element={<More />} />
        <Route path="*" element={<Navigate to="/m" replace />} />
      </Routes>
    </Shell>
  );
}
