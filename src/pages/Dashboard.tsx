import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlarmClock, BadgeCheck, Banknote, Briefcase, Building2, CalendarDays, CalendarHeart, ClipboardCheck, Clock, DoorOpen, HandCoins, IndianRupee, LayoutDashboard, LifeBuoy, ListChecks, Megaphone, Receipt, UserCheck, UserMinus, UserPlus, Users, UserX, Wallet, Hourglass } from 'lucide-react';
import { useApi, useAuth } from '../lib/ctx.tsx';
import { fmtDate, fmtMonth, inr } from '../lib/format.ts';
import { ROLE_LABEL } from '../../shared/collections.ts';
import { Badge, Bar, Button, Card, CardHeader, Empty, ErrorBox, PageHeader, Spinner, Stat } from '../components/ui.tsx';
import { PunchCard } from './Attendance.tsx';
import { AttendanceTrendCard, BranchCostCard, BranchHeadcountCard, ComplianceCard, DepartmentDonutCard, LeaveBarsCard, MyAttendanceCard, OnboardingFunnelCard, PaymentSplitCard, PayrollBreakdownCard, PerformanceCard, SpendTrendCard, TasksCard } from '../components/Analytics.tsx';

const TITLES = { super_admin: 'Executive Dashboard', hr: 'HR Dashboard', manager: 'Manager Dashboard', finance: 'Finance Dashboard', employee: 'Employee Dashboard' } as const;

function Columns({ data, valueKey, labelKey, format = String, tone = 'bg-emerald-500' }: { data: any[]; valueKey: string; labelKey: string; format?: (n: number) => string; tone?: string }) {
  const max = Math.max(1, ...data.map((d) => Number(d[valueKey]) || 0));
  return (
    <div className="flex h-44 items-end gap-2 px-5 pt-4 pb-3">
      {data.map((d, i) => (
        <div key={i} className="flex min-w-0 flex-1 flex-col items-center gap-1.5" title={`${d[labelKey]}: ${format(d[valueKey])}`}>
          <span className="text-[11px] font-bold tabular-nums">{format(d[valueKey])}</span>
          <div className={`w-full max-w-12 rounded-t-lg ${tone}`} style={{ height: `${Math.max(3, (Number(d[valueKey]) / max) * 110)}px` }} />
          <span className="muted w-full truncate text-center text-[10px] font-semibold">{d[labelKey]}</span>
        </div>
      ))}
    </div>
  );
}
const Rows = ({ items }: { items: { label: ReactNode; value: ReactNode; max?: number; n?: number }[] }) => (
  <div className="space-y-3 p-5">{items.map((it, i) => <div key={i}><div className="mb-1 flex justify-between gap-3 text-sm"><span className="truncate font-medium">{it.label}</span><span className="font-bold tabular-nums">{it.value}</span></div>{it.max !== undefined && <Bar value={it.n ?? 0} max={it.max} />}</div>)}</div>
);

export default function Dashboard() {
  const { user } = useAuth();
  const nav = useNavigate();
  const { data, loading, error, reload } = useApi<any>('/dashboard');
  const an = useApi<any>('/analytics');
  const a = an.data;
  const role = user!.role;
  if (loading && !data) return <Spinner />;
  if (error || !data) return <ErrorBox message={error ?? 'Could not load dashboard'} />;
  const { org, me, finance: fin } = data;
  const approvalsTotal = (org?.approvals ?? []).reduce((s: number, a: any) => s + a.count, 0);
  const dayLabel = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });

  const approvals = org && (
    <Card className="overflow-hidden">
      <CardHeader icon={ClipboardCheck} title="Awaiting your action" subtitle="Requests you are authorised to approve (never your own)" />
      {!org.approvals.length ? <Empty title="No pending approvals" hint="New requests from your team will appear here." /> : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">{org.approvals.map((a: any) => (
          <li key={a.collection}><button onClick={() => nav(a.link)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50"><span className="font-semibold">{a.label}</span><Badge tone="warn" label={`${a.count} pending`} /></button></li>
        ))}</ul>
      )}
    </Card>
  );
  // Live charts (30-day window, role + branch scoped). Until they load, the cards simply do not render.
  const trend = a && <AttendanceTrendCard a={a} />;
  const branchCard = a && <BranchHeadcountCard a={a} />;
  const deptCard = a && <DepartmentDonutCard a={a} />;
  const payrollCard = fin && (
    <Card className="overflow-hidden">
      <CardHeader icon={IndianRupee} title="Payroll runs" subtitle="Net payable per processed month" actions={<Button size="sm" variant="secondary" onClick={() => nav('/payroll')}>Open payroll</Button>} />
      {!fin.runs.length ? <Empty title="No payroll processed yet" hint="Finance processes the monthly payroll from Payroll & Payments." /> : (
        <>
          <Columns data={fin.runs.map((r: any) => ({ m: fmtMonth(r.month).slice(0, 3), net: r.totals?.net ?? 0 }))} valueKey="net" labelKey="m" format={(n) => '₹' + (n / 100000).toFixed(1) + 'L'} tone="bg-sky-500" />
          <ul className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">{[...fin.runs].reverse().slice(0, 3).map((r: any) => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm"><span className="font-semibold">{fmtMonth(r.month)}</span><span className="muted text-xs">{r.paid_count}/{r.slip_count} paid</span><Badge status={r.status} /></li>
          ))}</ul>
        </>
      )}
    </Card>
  );
  const myDay = me && (
    <div className="space-y-4">
      <PunchCard onChange={reload} />
      <Card><CardHeader icon={CalendarDays} title="My leave balance" actions={<Button size="sm" variant="secondary" onClick={() => nav('/leave')}>Apply</Button>} />
        <Rows items={me.balances.map((b: any) => ({ label: `${b.label} (${b.type})`, value: `${b.available} / ${b.allotted}`, n: b.available, max: b.allotted }))} /></Card>
    </div>
  );
  const holidays = me && (
    <Card><CardHeader icon={CalendarHeart} title="Upcoming holidays" />
      {!me.upcoming_holidays.length ? <Empty title="No upcoming holidays" /> : <ul className="divide-y divide-slate-100 dark:divide-slate-800">{me.upcoming_holidays.map((hd: any) => <li key={hd.date + hd.name} className="flex justify-between gap-3 px-5 py-2.5 text-sm"><span className="font-semibold">{hd.name}</span><span className="muted">{fmtDate(hd.date)}</span></li>)}</ul>}
    </Card>
  );
  const notices = me && (
    <Card><CardHeader icon={Megaphone} title="Circulars & notices" actions={<Button size="sm" variant="ghost" onClick={() => nav('/announcements')}>View all</Button>} />
      {!me.announcements.length ? <Empty title="No announcements" /> : <ul className="divide-y divide-slate-100 dark:divide-slate-800">{me.announcements.map((a: any) => <li key={a.id} className="px-5 py-3"><p className="flex items-center gap-2 text-sm font-bold">{a.pinned && <Badge tone="warn" label="Pinned" />}{a.title}</p><p className="muted line-clamp-2 text-xs">{a.body}</p><p className="muted mt-0.5 text-[10px]">{a.category} · {fmtDate(a.publish_date)}</p></li>)}</ul>}
    </Card>
  );

  return (
    <>
      <PageHeader icon={LayoutDashboard} title={TITLES[role]} subtitle={`Welcome back, ${user!.name.split(' ')[0]} · ${ROLE_LABEL[role]} · ${fmtDate(data.today)} · live figures from the HRMS database`} />

      {role === 'super_admin' && (<>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Total headcount" value={org.headcount} icon={Users} hint={`${org.new_joiners_30d} joined in 30 days`} onClick={() => nav('/employees')} />
          <Stat label="Present today" value={org.present_today} icon={UserCheck} tone="sky" hint={`${org.late_today} late · ${org.on_leave_today} on leave · ${org.not_in_today} not in`} onClick={() => nav('/attendance')} />
          <Stat label="Pending approvals" value={approvalsTotal} icon={ClipboardCheck} tone="amber" hint="Across all workflows" />
          <Stat label="Monthly salary commitment" value={inr(fin?.monthly_gross_commitment)} icon={IndianRupee} tone="violet" hint="Sum of active gross salaries" onClick={() => nav('/payroll')} />
          <Stat label="Onboarding in progress" value={org.onboarding_in_progress} icon={UserPlus} onClick={() => nav('/onboarding')} />
          <Stat label="Open positions" value={org.open_positions} icon={Briefcase} tone="sky" onClick={() => nav('/recruitment')} />
          <Stat label="Open helpdesk tickets" value={org.open_tickets} icon={LifeBuoy} tone="rose" onClick={() => nav('/helpdesk')} />
          <Stat label="Staff out on gate pass" value={org.active_gate_passes} icon={DoorOpen} tone="slate" onClick={() => nav('/gate-pass')} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3"><div className="space-y-4 lg:col-span-2">{trend}<div className="grid gap-4 md:grid-cols-2">{branchCard}{deptCard}</div>{a && <div className="grid gap-4 md:grid-cols-2"><OnboardingFunnelCard a={a} /><ComplianceCard a={a} /></div>}{a?.finance && <PayrollBreakdownCard a={a} />}{payrollCard}</div><div className="space-y-4">{approvals}{myDay}{notices}</div></div>
      </>)}

      {role === 'hr' && (<>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Total headcount" value={org.headcount} icon={Users} hint={`${org.on_probation} on probation · ${org.on_notice} on notice`} onClick={() => nav('/employees')} />
          <Stat label="New joiners (30 days)" value={org.new_joiners_30d} icon={UserPlus} tone="sky" />
          <Stat label="Onboarding in progress" value={org.onboarding_in_progress} icon={ListChecks} tone="amber" onClick={() => nav('/onboarding')} />
          <Stat label="Probation due (30 days)" value={org.probation_due_30d} icon={Hourglass} tone="violet" onClick={() => nav('/provisioning')} />
          <Stat label="Present today" value={org.present_today} icon={UserCheck} hint={`${org.late_today} late · ${org.not_in_today} not in`} onClick={() => nav('/attendance')} />
          <Stat label="On leave today" value={org.on_leave_today} icon={UserMinus} tone="sky" />
          <Stat label="Leave requests pending" value={org.leave_pending} icon={CalendarDays} tone="amber" onClick={() => nav('/leave')} />
          <Stat label="Open positions" value={org.open_positions} icon={Briefcase} tone="slate" onClick={() => nav('/recruitment')} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3"><div className="space-y-4 lg:col-span-2">{trend}<div className="grid gap-4 md:grid-cols-2">{branchCard}{deptCard}</div>{a && <div className="grid gap-4 md:grid-cols-2"><OnboardingFunnelCard a={a} /><ComplianceCard a={a} /></div>}{a?.org && <div className="grid gap-4 md:grid-cols-2"><LeaveBarsCard rows={a.org.leave} subtitle="Days used this year, all employees in scope" /><PerformanceCard a={a} /></div>}{payrollCard}</div><div className="space-y-4">{approvals}{myDay}{holidays}</div></div>
      </>)}

      {role === 'manager' && (<>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Stat label="Team size" value={org.headcount} icon={Users} onClick={() => nav('/employees')} />
          <Stat label="Present today" value={org.present_today} icon={UserCheck} tone="sky" onClick={() => nav('/attendance')} />
          <Stat label="Late today" value={org.late_today} icon={AlarmClock} tone="amber" />
          <Stat label="On leave" value={org.on_leave_today} icon={UserMinus} tone="violet" />
          <Stat label="Not punched in" value={org.not_in_today} icon={UserX} tone="rose" />
        </div>
        <div className="grid gap-4 lg:grid-cols-3"><div className="space-y-4 lg:col-span-2">{approvals}{trend}{a && <ComplianceCard a={a} />}{a?.org && <div className="grid gap-4 md:grid-cols-2"><LeaveBarsCard rows={a.org.leave} title="Team leave — used vs allotted" /><TasksCard rows={a.org.tasks} title="Team task progress" /></div>}{a && <div className="grid gap-4 md:grid-cols-2">{deptCard}<PerformanceCard a={a} /></div>}</div><div className="space-y-4">{myDay}{holidays}{notices}</div></div>
      </>)}

      {role === 'finance' && fin && (<>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label={`Payroll · ${fmtMonth(fin.current_month)}`} value={fin.current_run ? <Badge status={fin.current_run.status} /> : 'Not processed'} icon={IndianRupee} onClick={() => nav('/payroll')} />
          <Stat label="Salary payments to record" value={fin.unpaid_payslips.c} icon={Banknote} tone="amber" hint={inr(fin.unpaid_payslips.s) + ' approved & unpaid'} onClick={() => nav('/payroll')} />
          <Stat label="Monthly salary commitment" value={inr(fin.monthly_gross_commitment)} icon={Wallet} tone="violet" />
          <Stat label="Loans outstanding" value={inr(fin.loans_outstanding)} icon={HandCoins} tone="sky" onClick={() => nav('/expenses-loans')} />
          <Stat label="Expenses awaiting approval" value={inr(fin.expenses_pending)} icon={Receipt} tone="amber" onClick={() => nav('/expenses-loans')} />
          <Stat label="Expenses to reimburse" value={inr(fin.expenses_to_reimburse)} icon={BadgeCheck} onClick={() => nav('/expenses-loans')} />
          <Stat label="Travel claims open" value={inr(fin.travel_claims_open)} icon={Receipt} tone="slate" onClick={() => nav('/travel-claims')} />
          <Stat label="Vendor payments open" value={inr(fin.vendor_payments_open)} icon={Building2} tone="rose" onClick={() => nav('/third-party')} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3"><div className="space-y-4 lg:col-span-2">{a && <PayrollBreakdownCard a={a} />}{a && <div className="grid gap-4 md:grid-cols-2"><BranchCostCard a={a} /><PaymentSplitCard a={a} /></div>}{a && <SpendTrendCard a={a} />}{payrollCard}{branchCard}</div><div className="space-y-4">{approvals}{myDay}</div></div>
      </>)}

      {role === 'employee' && me && (<>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Days present this month" value={(me.month_attendance.present ?? 0) + (me.month_attendance.late ?? 0)} icon={UserCheck} hint={`${me.month_attendance.late ?? 0} late · ${me.month_attendance.half_day ?? 0} half day`} onClick={() => nav('/attendance')} />
          <Stat label="Leave requests pending" value={me.pending.leave} icon={CalendarDays} tone="amber" onClick={() => nav('/leave')} />
          <Stat label="My open tasks" value={me.pending.tasks} icon={ListChecks} tone="sky" onClick={() => nav('/tasks')} />
          <Stat label="Last payslip" value={me.last_payslip ? inr(me.last_payslip.net) : '—'} icon={IndianRupee} tone="violet" hint={me.last_payslip ? `${fmtMonth(me.last_payslip.month)} · ${me.last_payslip.payment_status}` : 'No payslip published yet'} onClick={() => nav('/payroll')} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          {myDay}
          <div className="space-y-4">
            <Card><CardHeader icon={Clock} title="My open requests" />
              <Rows items={[{ label: 'Expense claims in progress', value: me.pending.expenses }, { label: 'Active gate passes', value: me.pending.gate_passes }, { label: 'Open helpdesk tickets', value: me.pending.tickets }]} />
              <div className="flex flex-wrap gap-2 px-5 pb-5"><Button size="sm" variant="soft" onClick={() => nav('/gate-pass')}>Request gate pass</Button><Button size="sm" variant="soft" onClick={() => nav('/expenses-loans')}>Claim expense</Button><Button size="sm" variant="soft" onClick={() => nav('/helpdesk')}>Raise ticket</Button></div>
            </Card>
            {holidays}
          </div>
          {notices}
        </div>
        {a?.me && <div className="mt-4 grid gap-4 lg:grid-cols-3"><LeaveBarsCard rows={a.me.leave} title="My leave — used vs allotted" /><TasksCard rows={a.me.tasks} title="My task progress" /><MyAttendanceCard a={a} /></div>}
      </>)}
    </>
  );
}
