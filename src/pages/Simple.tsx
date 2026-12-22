// Module pages composed from the generic ResourceView (each tab is a real, individually-authorised REST resource).
import { useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { Activity, Briefcase, GraduationCap, HardHat, Handshake, Laptop, LifeBuoy, LocateFixed, LogOut, MapPinned, Megaphone, Plane, Scale, ScanLine, Target, Wallet, Zap, Save, CheckCircle2, Circle } from 'lucide-react';
import { ResourceView } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';
import { Button, Card, CardHeader, Field, PageHeader, Tabs } from '../components/ui.tsx';
import { api, fileToDataUrl } from '../lib/api.ts';
import { useApi, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';

interface TabDef { key: string; label: string; collection: string; props?: Partial<Parameters<typeof ResourceView>[0]> }
function TabbedPage({ title, subtitle, icon, badge, tabs, top }: { title: string; subtitle: string; icon: ComponentType<{ className?: string }>; badge?: string; tabs: TabDef[]; top?: ReactNode }) {
  const [tab, setTab] = useState(() => { const q = new URLSearchParams(window.location.search).get('tab'); return tabs.some((t) => t.key === q) ? q! : tabs[0].key; });
  const cur = tabs.find((t) => t.key === tab)!;
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} icon={icon} badge={badge} />
      {top}
      {tabs.length > 1 && <Tabs tabs={tabs.map((t) => ({ key: t.key, label: t.label }))} value={tab} onChange={setTab} />}
      <ResourceView key={cur.key} collection={cur.collection} {...cur.props} />
    </>
  );
}

/** Hired candidate → employee record (idempotent on the server: a retry returns the same employee). */
function ConvertCandidate({ rec, reload }: { rec: Rec; reload: () => void }) {
  const { can } = useAuth();
  const { toast, fail } = useToast();
  const [form, setForm] = useState({ email: '', doj: '' });
  const [busy, setBusy] = useState(false);
  const [temp, setTemp] = useState<string | null>(null);
  if (rec.status !== 'hired') return null;
  if (rec.data.employee_code) return <p className="muted text-sm">Employee record <b>{rec.data.employee_code}</b> created from this candidate.{temp && <> One-time password: <code>{temp}</code> (shown once)</>}</p>;
  if (!can('employees', 'create')) return null;
  const go = async () => {
    setBusy(true);
    try { const r = await api.post(`/candidates/${rec.id}/convert`, form); setTemp(r.temp_password ?? null); toast(r.already_converted ? `Already converted: ${r.code}` : `Employee ${r.code} created.`); reload(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card className="p-4">
      <CardHeader title="Create employee record" subtitle="Uses the candidate's details. Complete the rest in Employees and Onboarding." />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Official email" required><input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <Field label="Date of joining" required><input className="input" type="date" value={form.doj} onChange={(e) => setForm({ ...form, doj: e.target.value })} /></Field>
      </div>
      <Button className="mt-3" icon={CheckCircle2} loading={busy} onClick={go}>Create employee</Button>
    </Card>
  );
}

export const Recruitment = () => <TabbedPage title="Recruitment & ATS" subtitle="Job openings and the candidate pipeline from application to hire." icon={Briefcase}
  tabs={[{ key: 'c', label: 'Candidate Pipeline', collection: 'candidates', props: { extraDetail: (rec, reload) => <ConvertCandidate rec={rec} reload={reload} /> } }, { key: 'j', label: 'Job Openings', collection: 'job-openings' }]} />;

export const Performance = () => <TabbedPage title="Performance & OKRs" subtitle="Cycles, KPI templates, goals, reviews, appraisals, 360° feedback, PIPs and promotions." icon={Target}
  tabs={[{ key: 'goals', label: 'Goals & OKRs', collection: 'goals' }, { key: 'reviews', label: 'Quarterly Reviews', collection: 'reviews' }, { key: 'appraisals', label: 'Annual Appraisals', collection: 'appraisals' },
    { key: 'f360', label: '360° Feedback', collection: 'feedback-360', props: { createLabel: 'Give Feedback' } }, { key: 'pips', label: 'PIPs', collection: 'pips' }, { key: 'promo', label: 'Promotions', collection: 'promotions' },
    { key: 'cycles', label: 'Cycles', collection: 'perf-cycles' }, { key: 'kpi', label: 'KPI Templates', collection: 'kpi-templates' }]} />;

export const Training = () => <TabbedPage title="Training & Development" subtitle="LMS course catalogue, scheduled sessions and trainers." icon={GraduationCap}
  tabs={[{ key: 'c', label: 'LMS Courses', collection: 'courses' }, { key: 's', label: 'Sessions', collection: 'training-sessions' }, { key: 't', label: 'Trainers', collection: 'trainers' }]} />;

export const ThirdParty = () => <TabbedPage title="Third-Party Workforce" subtitle="Contractor roster and vendor payments (maker-checker approval, manual payment reference)." icon={HardHat}
  tabs={[{ key: 'r', label: 'Contractor Roster', collection: 'contractors' }, { key: 'p', label: 'Vendor Payments', collection: 'vendor-payments' }]} />;

export const ToolsLab = () => <TabbedPage title="Electrical Tools Lab" badge="NABL" subtitle="Instrument custody, calibration certificates and maintenance logs." icon={Zap}
  tabs={[{ key: 't', label: 'Tool Custody', collection: 'lab-tools' }, { key: 'c', label: 'Calibration Certificates', collection: 'lab-calibrations' }, { key: 'm', label: 'Maintenance Logs', collection: 'lab-maintenance' }]} />;

export const Assets = () => <TabbedPage title="Asset Inventory" subtitle="Laptops, phones, SIMs and ID cards — assignment and return lifecycle with custody history." icon={Laptop} tabs={[{ key: 'a', label: 'Assets', collection: 'assets' }]} />;

export const ExpensesLoans = () => <TabbedPage title="Staff Allowances, Expenses & Loans" subtitle="Reimbursement claims, payroll allowances and salary advances with EMI recovery through payroll." icon={Wallet}
  tabs={[{ key: 'e', label: 'Expense Claims', collection: 'expenses' }, { key: 'l', label: 'Loans & Advances', collection: 'loans' }, { key: 'a', label: 'Staff Allowances', collection: 'allowances' }]} />;

export const TravelClaims = () => <TabbedPage title="Tour Travel Claims" subtitle="Claim fare, lodging and daily allowance for official tours." icon={Plane} tabs={[{ key: 't', label: 'Claims', collection: 'travel-claims' }]} />;
export const Announcements = () => <TabbedPage title="Circulars & Notices" subtitle="Company-wide and branch announcements." icon={Megaphone} tabs={[{ key: 'a', label: 'Announcements', collection: 'announcements', props: { createLabel: 'Publish Notice' } }]} />;
export const TravelMeetings = () => <TabbedPage title="Travel & Meetings" subtitle="Schedule meetings, reviews and business travel." icon={Handshake} tabs={[{ key: 'm', label: 'Schedule', collection: 'meetings' }]} />;
export const Helpdesk = () => <TabbedPage title="Helpdesk & Grievance" subtitle="Raise IT, HR, payroll or admin tickets. Grievances stay confidential between you, HR and the Super Administrator." icon={LifeBuoy}
  tabs={[{ key: 't', label: 'Tickets', collection: 'tickets', props: { createLabel: 'Raise Ticket' } }]} />;

export function ActivityMonitoring() {
  return <TabbedPage title="Activity Monitoring" subtitle="Self-reported work activity logs and the company's monitoring privacy configuration." icon={Activity}
    tabs={[{ key: 'l', label: 'Work Activity Logs', collection: 'activity-logs', props: { createLabel: 'Log Activity' } }, { key: 'p', label: 'Privacy Configuration', collection: 'privacy-configs' }]} />;
}

export function SiteVisits() {
  const { toast, fail } = useToast();
  const { can } = useAuth();
  const [tab, setTab] = useState('v');
  const [loc, setLoc] = useState<{ lat: number; lng: number } | null>(null);
  const [key, setKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const ai = useApi<{ configured: boolean }>('/ai/status');
  const locate = () => navigator.geolocation?.getCurrentPosition(
    (p) => { setLoc({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) }); toast('Location captured — it will be pre-filled in the next visit you log.'); },
    () => fail(new Error('Location permission was denied. You can type coordinates manually.')), { enableHighAccuracy: true, timeout: 10000 });
  const scan = async (f?: File) => {
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { fail(new Error('Card image must be smaller than 2 MB.')); return; }
    setBusy(true);
    try {
      const image = await fileToDataUrl(f);
      const out = await api.post('/ai/card-ocr', { image });
      await api.post('/business-cards', { data: { ...Object.fromEntries(Object.entries(out).filter(([, v]) => v)), name: out.name || 'Unreadable — please edit', image } });
      toast('Card scanned and saved. Review the extracted details.');
      setKey((k) => k + 1);
    } catch (e) { fail(e); } finally { setBusy(false); if (file.current) file.current.value = ''; }
  };
  return (
    <>
      <PageHeader title="Site Visits & Card OCR" subtitle="Log client visits with GPS check-in and capture business cards." icon={MapPinned} />
      <Tabs tabs={[{ key: 'v', label: 'Client Visit Logs' }, { key: 'c', label: 'Business Cards' }]} value={tab} onChange={setTab} />
      {tab === 'v' ? (
        <ResourceView collection="site-visits" createLabel="Log Visit" defaults={loc ?? undefined}
          headerActions={can('site_visits', 'create') && <Button size="sm" variant="secondary" icon={LocateFixed} onClick={locate}>{loc ? `GPS ${loc.lat}, ${loc.lng}` : 'Capture GPS check-in'}</Button>} />
      ) : (
        <ResourceView collection="business-cards" refreshKey={key} createLabel="Add Card Manually"
          headerActions={can('site_visits', 'create') && <>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" capture="environment" hidden onChange={(e) => scan(e.target.files?.[0])} />
            <Button size="sm" variant="secondary" icon={ScanLine} loading={busy} disabled={!ai.data?.configured} title={ai.data?.configured ? 'Extract details with AI OCR' : 'AI OCR needs GEMINI_API_KEY on the server — add cards manually with a photo instead'} onClick={() => file.current?.click()}>
              {ai.data?.configured ? 'Scan Card (AI OCR)' : 'AI OCR not configured'}
            </Button>
          </>} />
      )}
    </>
  );
}

export function Rules() {
  const { can } = useAuth();
  const { toast, fail } = useToast();
  const { data, setData } = useApi<any>('/settings/attendance-rules');
  const [busy, setBusy] = useState(false);
  const edit = can('rules', 'edit');
  const save = async () => { setBusy(true); try { setData(await api.put('/settings/attendance-rules', data)); toast('Attendance rules saved. They apply to all future punches.'); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <>
      <PageHeader title="Rules & Regulations" subtitle="Attendance policy engine and the company rule book." icon={Scale} />
      <Card className="mb-4">
        <CardHeader title="Attendance policy engine" subtitle="Used by the server to mark Late and Half Day on every punch" actions={edit && <Button size="sm" icon={Save} loading={busy} onClick={save}>Save rules</Button>} />
        {data && (
          <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Default grace period (minutes)" hint="A shift's own grace period overrides this."><input type="number" min={0} max={120} className="input" disabled={!edit} value={data.grace_minutes} onChange={(e) => setData({ ...data, grace_minutes: e.target.value })} /></Field>
            <Field label="Half-day cut-off (punch-in after)"><input type="time" className="input" disabled={!edit} value={data.half_day_cutoff} onChange={(e) => setData({ ...data, half_day_cutoff: e.target.value })} /></Field>
            <Field label="Minimum hours for a full day"><input type="number" min={1} max={12} step={0.5} className="input" disabled={!edit} value={data.min_hours_full_day} onChange={(e) => setData({ ...data, min_hours_full_day: e.target.value })} /></Field>
            <Field label="Late marking"><div className="input bg-slate-50 dark:bg-slate-800">Shift start + grace</div></Field>
          </div>
        )}
      </Card>
      <ResourceView collection="policy-rules" title="Company rule book" />
    </>
  );
}

function Clearance({ rec, reload }: { rec: Rec; reload: () => void }) {
  const { fail } = useToast();
  const { user } = useAuth();
  if (!rec.data.clearance) return null;
  const toggle = async (key: string, done: boolean) => { try { await api.post(`/resignations/${rec.id}/clearance`, { key, done }); reload(); } catch (e) { fail(e); } };
  return (
    <div>
      <p className="label">Exit clearance ({rec.data.clearance.filter((c: any) => c.done).length}/{rec.data.clearance.length})</p>
      <ul className="space-y-1.5">
        {rec.data.clearance.map((c: any) => (
          <li key={c.key}>
            <button disabled={rec.status !== 'accepted' || rec.employee_id === user?.employee_id} onClick={() => toggle(c.key, !c.done)} className="flex w-full items-center gap-2.5 rounded-xl border border-slate-200 px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:cursor-default disabled:hover:bg-transparent dark:border-slate-700 dark:hover:bg-slate-800">
              {c.done ? <CheckCircle2 className="size-4.5 shrink-0 text-emerald-600" /> : <Circle className="size-4.5 shrink-0 text-slate-300" />}
              <span className="flex-1 font-medium">{c.label}</span>
              {c.done && <span className="muted text-xs">{c.by} · {fmtDateTime(c.at)}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
export function Exit() {
  return (
    <>
      <PageHeader title="Resignation & Exit" subtitle="Resignation request → acceptance & notice period → department clearance → exit completion." icon={LogOut} />
      <ResourceView collection="resignations" createLabel="Submit Resignation" extraDetail={(rec, reload) => <Clearance rec={rec} reload={reload} />} />
    </>
  );
}
