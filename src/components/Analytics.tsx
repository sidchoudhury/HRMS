// Analytics cards shared by the role dashboards and Reports. All figures come from GET /api/v1/analytics (live SQLite, role + branch scoped).
import { Activity, Banknote, Briefcase, Building2, CalendarDays, Filter, Gauge, HandCoins, IndianRupee, ListChecks, PieChart, Star, UserCheck } from 'lucide-react';
import { fmtDate, fmtMonth, inr, titleCase } from '../lib/format.ts';
import { Card, CardHeader } from './ui.tsx';
import { Donut, Funnel, HBars, SplitBar, StackedColumns, TrendChart, compactInr } from './charts.tsx';

export type AnalyticsData = Record<string, any>;
const day = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const range = (a: AnalyticsData) => `${fmtDate(a.from)} – ${fmtDate(a.to)} · ${a.scope}`;
const mon = (r: Record<string, any>) => fmtMonth(r.month).replace(/^(\w{3})\w*\s(\d{2})?(\d{2})$/, '$1 ’$3');
const TASK_LABEL: Record<string, string> = { todo: 'To do', in_progress: 'In progress', review: 'In review', done: 'Done' };

export const AttendanceTrendCard = ({ a }: { a: AnalyticsData }) => a.org ? (
  <Card><CardHeader icon={UserCheck} title={`Attendance trend — ${a.org.trend.length} days`} subtitle={`Employees punched in per day, and how many were late · ${range(a)}`} />
    <TrendChart testId="chart-attendance-trend" data={a.org.trend} series={[{ key: 'present', label: 'Punched in' }, { key: 'late', label: 'Late' }]} xLabel={(r) => day(r.date)} /></Card>
) : null;
export const BranchHeadcountCard = ({ a }: { a: AnalyticsData }) => a.org ? (
  <Card><CardHeader icon={Building2} title="Headcount by branch" subtitle={`${a.org.headcount} active employee(s)`} />
    <HBars testId="chart-branch-headcount" data={a.org.by_branch.map((b: any) => ({ key: b.code, label: <>{b.name} <span className="muted text-xs">({b.code})</span></>, value: b.count }))} /></Card>
) : null;
export const DepartmentDonutCard = ({ a }: { a: AnalyticsData }) => a.org ? (
  <Card><CardHeader icon={Briefcase} title="Headcount by department" /><Donut testId="chart-department-donut" centerLabel="Employees" data={a.org.by_department.map((d: any) => ({ label: d.name, value: d.count }))} /></Card>
) : null;
export const OnboardingFunnelCard = ({ a }: { a: AnalyticsData }) => a.org ? (
  <Card><CardHeader icon={Filter} title="Onboarding funnel" subtitle="Employees who have cleared each onboarding stage" /><Funnel testId="chart-onboarding-funnel" data={a.org.funnel} /></Card>
) : null;
export const ComplianceCard = ({ a }: { a: AnalyticsData }) => a.org ? (
  <Card><CardHeader icon={Gauge} title={a.org.compliance_by === 'branch' ? 'Attendance compliance by branch' : 'Team attendance compliance'} subtitle={`Share of ${a.org.operating_days} operating day(s) attended · ${range(a)}`} />
    <HBars testId="chart-attendance-compliance" format={(n) => `${n}%`} data={a.org.compliance.map((c: any) => ({ key: c.code, label: c.label, value: c.pct, max: 100, note: `${c.attended}/${c.expected} days${c.late ? ` · ${c.late} late` : ''}` }))} /></Card>
) : null;
export const LeaveBarsCard = ({ rows, title = 'Leave used vs allotted', subtitle }: { rows: any[]; title?: string; subtitle?: string }) => (
  <Card><CardHeader icon={CalendarDays} title={title} subtitle={subtitle ?? 'Days used this year against the annual allotment'} />
    <HBars testId="chart-leave-balance" color="var(--c3)" data={rows.map((b) => ({ key: b.type, label: `${b.label} (${b.type})`, value: b.used, max: Math.max(b.allotted, 1), note: `of ${b.allotted} · ${b.available} left${b.pending ? ` · ${b.pending} pending` : ''}` }))} /></Card>
);
export const TasksCard = ({ rows, title = 'Task progress' }: { rows: any[]; title?: string }) => (
  <Card><CardHeader icon={ListChecks} title={title} subtitle="Tasks by current status" /><SplitBar testId="chart-task-progress" data={rows.map((t) => ({ label: TASK_LABEL[t.status] ?? titleCase(t.status), value: t.count }))} /></Card>
);
export const PerformanceCard = ({ a }: { a: AnalyticsData }) => a.org ? (
  <Card><CardHeader icon={Star} title="Performance rating distribution" subtitle="Manager ratings from completed quarterly reviews" />
    <HBars testId="chart-performance" color="var(--c2)" data={a.org.performance.some((p: any) => p.count) ? a.org.performance.map((p: any) => ({ key: String(p.rating), label: `${p.rating} ★`, value: p.count })) : []} /></Card>
) : null;
export const MyAttendanceCard = ({ a }: { a: AnalyticsData }) => a.me ? (
  <Card><CardHeader icon={Activity} title="My attendance mix" subtitle={`${fmtDate(a.from)} – ${fmtDate(a.to)}`} /><SplitBar testId="chart-my-attendance" data={a.me.attendance.map((x: any) => ({ label: titleCase(x.status), value: x.count }))} /></Card>
) : null;

export const PayrollBreakdownCard = ({ a }: { a: AnalyticsData }) => a.finance ? (
  <Card><CardHeader icon={IndianRupee} title="Monthly payroll breakdown" subtitle="Net pay and statutory deductions per processed month" />
    <StackedColumns testId="chart-payroll-breakdown" data={a.finance.payroll} xLabel={mon} format={compactInr} series={[{ key: 'net', label: 'Net pay' }, { key: 'pf', label: 'PF' }, { key: 'esi', label: 'ESI' }, { key: 'pt', label: 'Professional Tax' }, { key: 'tds', label: 'TDS' }]} /></Card>
) : null;
export const BranchCostCard = ({ a }: { a: AnalyticsData }) => a.finance ? (
  <Card><CardHeader icon={Building2} title="Payroll cost by branch" subtitle={a.finance.last_month ? `Gross earned · ${fmtMonth(a.finance.last_month)}` : 'No payroll processed yet'} />
    <HBars testId="chart-branch-cost" format={(n) => inr(Math.round(n))} data={a.finance.branch_cost.map((b: any) => ({ key: b.code, label: <>{b.name} <span className="muted text-xs">({b.code})</span></>, value: b.gross, note: `${b.employees} staff` }))} /></Card>
) : null;
export const SpendTrendCard = ({ a }: { a: AnalyticsData }) => a.finance ? (
  <Card><CardHeader icon={HandCoins} title="Expense & loan trend" subtitle="Approved expense claims and sanctioned loans by month raised" />
    <StackedColumns testId="chart-spend-trend" data={a.finance.spend_trend} xLabel={mon} format={compactInr} series={[{ key: 'expenses', label: 'Expense claims' }, { key: 'loans', label: 'Loans & advances' }]} /></Card>
) : null;
export const PaymentSplitCard = ({ a }: { a: AnalyticsData }) => a.finance ? (
  <Card><CardHeader icon={Banknote} title="Salary payment status" subtitle="Approved payslips — manual UTR / NEFT / RTGS / cash receipt recorded vs pending" />
    <Donut testId="chart-payment-split" centerLabel="Payslips" data={a.finance.payment_split.map((p: any) => ({ label: p.status, value: p.count }))} />
    <p className="muted px-5 pb-4 text-xs">{a.finance.payment_split.map((p: any) => `${p.status}: ${inr(Math.round(p.amount))}`).join(' · ')}</p></Card>
) : null;

/** Every chart the caller's role is entitled to, as a responsive grid (used by Reports → Analytics). */
export function AnalyticsGrid({ a }: { a: AnalyticsData }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {a.org && <><div className="lg:col-span-2"><AttendanceTrendCard a={a} /></div><BranchHeadcountCard a={a} /><DepartmentDonutCard a={a} /><ComplianceCard a={a} /><OnboardingFunnelCard a={a} />
        <LeaveBarsCard rows={a.org.leave} subtitle={`Days used this year across ${a.org.headcount} employee(s)`} /><TasksCard rows={a.org.tasks} /><PerformanceCard a={a} /></>}
      {a.finance && <><PayrollBreakdownCard a={a} /><BranchCostCard a={a} /><SpendTrendCard a={a} /><PaymentSplitCard a={a} /></>}
      {!a.org && a.me && <><LeaveBarsCard rows={a.me.leave} title="My leave — used vs allotted" /><TasksCard rows={a.me.tasks} title="My task progress" /><MyAttendanceCard a={a} /></>}
    </div>
  );
}
export const AnalyticsIcon = PieChart;
