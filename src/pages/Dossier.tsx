// 360° Employee Dossier: Overview, Employment, Bank & Statutory, Attendance Calendar, Payroll & Slips, Tasks & Projects,
// Performance, Training & LMS. Sensitive values are redacted on the server for the viewer's role; this page only displays.
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Contact, EyeOff, ChevronLeft, ChevronRight, CalendarDays, Download, UserCog, Eye } from 'lucide-react';
import { openFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtMonth, fmtTime, hours, inr, titleCase } from '../lib/format.ts';
import { ROLE_LABEL } from '../../shared/collections.ts';
import { Avatar, Badge, Bar, Button, Card, CardHeader, Empty, ErrorBox, Info, PageHeader, PrintButton, Printable, Spinner, Table, Tabs } from '../components/ui.tsx';
import { SlipModal } from './Payroll.tsx';

type Tab = 'overview' | 'employment' | 'bank' | 'calendar' | 'payroll' | 'tasks' | 'performance' | 'training';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['employment', 'Employment'], ['bank', 'Bank & Statutory'], ['calendar', 'Attendance Calendar'], ['payroll', 'Payroll & Slips'], ['tasks', 'Tasks & Projects'], ['performance', 'Performance'], ['training', 'Training & LMS']];
const Restricted = ({ hint }: { hint?: string }) => <Empty icon={EyeOff} title="Restricted for your role" hint={hint ?? 'Salary and payroll data is visible only to HR, Finance, the Super Administrator and the employee.'} />;
const mask = (v?: string | null) => (!v ? v : v.length <= 4 ? '••••' : '•'.repeat(Math.min(8, v.length - 4)) + v.slice(-4));

export default function Dossier() {
  const { user } = useAuth();
  const { employees } = useApp();
  const { fail } = useToast();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const selfOnly = user!.role === 'employee';
  const id = selfOnly ? user!.employee_id : sp.get('employee') ?? user!.employee_id;
  const [tab, setTab] = useState<Tab>((sp.get('tab') as Tab) || 'overview');
  const { data: d, loading, error } = useApi<any>(id ? `/employees/${id}/dossier` : null);
  const x = useApi<any>(id ? `/dossier/${id}/extra` : null);
  const [slip, setSlip] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);
  const p = d?.profile;
  const scope = employees.filter((e) => ['super_admin', 'hr', 'finance'].includes(user!.role) || e.branch_id === user!.branch_id);
  const ex = x.data;
  return (
    <>
      <PageHeader title="360° Employee Dossier" icon={Contact} subtitle="One consolidated record: employment, statutory, attendance, payroll, work, performance and learning."
        actions={<>
          {!selfOnly && <select aria-label="Employee" className="input !w-72" value={id ?? ''} onChange={(e) => { setSp({ employee: e.target.value }); setReveal(false); }}>{scope.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select>}
          {ex?.can_change_role && p && <Button variant="secondary" icon={UserCog} onClick={() => nav(`/user-access?q=${encodeURIComponent(p.code)}`)} title="Opens User & Access Management, where every role change is audited">Change Role</Button>}
        </>} />
      {loading && !d ? <Spinner /> : error ? <ErrorBox message={error} /> : d && (
        <>
          <Card className="mb-4 flex flex-wrap items-center gap-x-8 gap-y-4 p-5">
            <div className="flex items-center gap-4"><Avatar name={p.name} photo={p.photo_id} empId={p.id} size="lg" /><div><p className="text-xl font-extrabold text-slate-900 dark:text-white">{p.name}</p><p className="muted text-sm">{p.designation} · {p.department}</p><p className="muted text-xs">{p.code} · {p.email}</p></div></div>
            <Info label="Status" value={<Badge status={p.status} />} /><Info label="Branch" value={`${p.branch_name} (${p.branch_code})`} /><Info label="Reporting to" value={p.manager_name ?? '—'} />
            <Info label="Joined" value={fmtDate(p.doj)} /><Info label="Portal role" value={p.role ? ROLE_LABEL[p.role as keyof typeof ROLE_LABEL] ?? titleCase(p.role) : '—'} />
          </Card>
          <Tabs value={tab} onChange={(t) => setTab(t)} tabs={TABS.map(([k, label]) => ({ key: k, label }))} />

          {tab === 'overview' && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Card className="p-4"><p className="label">Onboarding</p><Badge status={d.lifecycle.onboarding_status} /></Card>
                <Card className="p-4"><p className="label">Probation</p><div className="flex items-center gap-2"><Badge status={d.lifecycle.probation_status} />{ex?.probation && <span className="muted text-xs">ends {fmtDate(ex.probation.end)}</span>}</div>{ex?.probation && <div className="mt-2"><Bar value={ex.probation.progress} max={100} /><p className="muted mt-1 text-xs">{ex.probation.progress}% of the six stages</p></div>}</Card>
                <Card className="p-4"><p className="label">Leave available</p>{d.leave_balances.map((b: any) => <p key={b.type} className="flex justify-between text-sm"><span>{b.label}</span><b>{b.available}</b></p>)}</Card>
                <Card className="p-4"><p className="label">Work</p>{ex?.tasks ? <><p className="text-sm">Open tasks <b>{ex.tasks.summary.open}</b></p><p className="text-sm">Overdue <b className={ex.tasks.summary.overdue ? 'text-rose-600' : ''}>{ex.tasks.summary.overdue}</b></p><p className="text-sm">Completed <b>{ex.tasks.summary.done}</b></p></> : <p className="muted text-xs">Not visible to your role</p>}</Card>
              </div>
              <Card className="grid gap-x-8 gap-y-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
                <Info label="Personal mobile" value={p.phone} /><Info label="Official mobile" value={p.official_phone} /><Info label="Personal email" value={p.personal_email} /><Info label="Gender" value={p.gender} />
                <Info label="Date of birth" value={p.redacted ? p.dob : fmtDate(p.dob)} /><Info label="Address" value={p.address ?? (p.redacted ? 'Restricted' : '—')} /><Info label="Emergency contact" value={p.emergency_contact ?? (p.redacted ? 'Restricted' : '—')} />
              </Card>
              {d.audit === null ? (d.lifecycle.is_self ? null : <Card><Restricted hint="The audit trail is visible to HR and the Super Administrator." /></Card>) : (
                <Card className="overflow-hidden"><CardHeader title="Audit trail" subtitle="Changes and sensitive views about this employee" />{!d.audit.length ? <Empty title="No audit entries" /> : <Table head={['When', 'Actor', 'Action', 'Entity', 'Details']}>{d.audit.map((a: any, i: number) => <tr key={i}><td className="td text-xs whitespace-nowrap">{fmtDateTime(a.at)}</td><td className="td">{a.actor_name}</td><td className="td"><Badge tone="neutral" label={a.action} /></td><td className="td text-xs">{a.entity}</td><td className="td muted max-w-md truncate font-mono text-[11px]" title={a.details}>{a.details}</td></tr>)}</Table>}</Card>
              )}
            </div>
          )}

          {tab === 'employment' && (
            <div className="space-y-4">
              <Card className="grid gap-x-8 gap-y-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
                <Info label="Employee code" value={p.code} /><Info label="Designation" value={p.designation} /><Info label="Department" value={p.department} /><Info label="Branch" value={p.branch_name} />
                <Info label="Reporting manager" value={p.manager_name ?? '—'} /><Info label="Date of joining" value={fmtDate(p.doj)} /><Info label="Employment type" value={p.employment_type} /><Info label="Notice period" value={`${p.notice_days} days`} />
                <Info label="Onboarding" value={<Badge status={d.lifecycle.onboarding_status} />} /><Info label="Probation" value={<Badge status={d.lifecycle.probation_status} />} />
                {p.exit_date && <Info label="Exit date" value={fmtDate(p.exit_date)} />}
              </Card>
              {ex?.probation && (
                <Card className="p-5"><CardHeader title="Probation lifecycle" subtitle={`${ex.probation.progress}% complete · ends ${fmtDate(ex.probation.end)}`} actions={<Button size="sm" variant="ghost" icon={Eye} onClick={() => nav(`/provisioning?employee=${p.id}`)}>Open</Button>} />
                  <ol className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6">{ex.probation.stages.map((s: any, i: number) => <li key={s.key} className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800"><p className="font-bold">{i + 1}. {s.label}</p><Badge status={s.status} />{s.completed_at && <p className="muted mt-1">{fmtDate(s.completed_at)}</p>}</li>)}</ol>
                  {ex.probation.final && <p className="mt-3 text-sm">Final review: <b>{titleCase(ex.probation.final.action ?? ex.probation.status)}</b>{ex.probation.final.confirmation_date && <> · confirmed {fmtDate(ex.probation.final.confirmation_date)}</>}{ex.probation.final.by && <> · by {ex.probation.final.by}</>}</p>}
                  {(ex.probation.extensions?.length > 0 || ex.probation.reopens?.length > 0) && <ul className="mt-3 space-y-1 text-xs">
                    {ex.probation.extensions.map((e: any, i: number) => <li key={'x' + i}>Extended to <b>{fmtDate(e.to)}</b> · {e.by} · {fmtDateTime(e.at)} — {e.reason}</li>)}
                    {ex.probation.reopens.map((r: any, i: number) => <li key={'r' + i}>Reopened <b>{titleCase(r.stage)}</b> · {r.by} · {fmtDateTime(r.at)} — {r.reason}</li>)}</ul>}
                </Card>)}
              <Card className="overflow-hidden"><CardHeader title="Document vault" />{!d.lifecycle.documents.length ? <Empty title="No documents in the vault" /> : (
                <Table head={['Document', 'Number', 'File', 'Uploaded', 'Status', 'Verified by', '']}>{d.lifecycle.documents.map((doc: any) => (
                  <tr key={doc.id}><td className="td font-semibold">{doc.label}</td><td className="td font-mono text-xs">{String(doc.doc_number ?? '—').split('|')[0]}</td><td className="td">{doc.file_name}</td><td className="td">{fmtDateTime(doc.uploaded_at)}</td><td className="td"><Badge status={doc.status} /></td><td className="td">{doc.verified_by ?? '—'}</td>
                    <td className="td">{(['super_admin', 'hr', 'finance'].includes(user!.role) || d.lifecycle.is_self) && <Button size="sm" variant="ghost" onClick={() => openFile(`/documents/${doc.id}/file`).catch(fail)}>View</Button>}</td></tr>))}</Table>)}
              </Card>
              <Card className="overflow-hidden"><CardHeader title="Assets & tools in custody" />{!d.assets.length && !d.tools.length && !ex?.probation?.provisioning?.length ? <Empty title="No assets or tools in custody" /> : (
                <Table head={['Type', 'Tag / ID', 'Model / reference', 'Serial / issued', 'Status']}>
                  {d.assets.map((a: any) => <tr key={a.id}><td className="td font-semibold">{a.data.asset_type}</td><td className="td">{a.data.tag}</td><td className="td">{a.data.model}</td><td className="td font-mono text-xs">{a.data.serial_no}</td><td className="td"><Badge status={a.status} /></td></tr>)}
                  {d.tools.map((a: any) => <tr key={a.id}><td className="td font-semibold">Lab tool</td><td className="td">{a.data.tool_id}</td><td className="td">{a.data.name}</td><td className="td font-mono text-xs">{a.data.serial_no}</td><td className="td"><Badge status={a.status} /></td></tr>)}
                  {(ex?.probation?.provisioning ?? []).filter((i: any) => i.status === 'issued').map((i: any) => <tr key={i.key}><td className="td font-semibold">Provisioning</td><td className="td">{i.tag ?? '—'}</td><td className="td">{i.label}{i.ref ? ` · ${i.ref}` : ''}</td><td className="td text-xs">{fmtDate(i.issue_date)}</td><td className="td"><Badge status="issued" /></td></tr>)}
                </Table>)}
                {ex?.probation && <div className="border-t border-slate-100 p-4 text-xs dark:border-slate-800">Acknowledged by the employee: <b>{ex.probation.acknowledged_at ? fmtDateTime(ex.probation.acknowledged_at) : 'not yet'}</b> · {ex.probation.ack_history?.length ?? 0} acknowledgement(s) · {ex.probation.asset_history?.length ?? 0} asset change(s) on record</div>}
              </Card>
              {(d.letters.length > 0 || ex?.letters?.length > 0) && <Card className="p-4"><p className="label">HR letters</p><ul className="space-y-1 text-sm">{(d.letters.length ? d.letters.map((l: any) => ({ id: l.id, letter_type: l.data.letter_type, ref_no: l.data.ref_no, issue_date: l.data.issue_date, status: l.status ?? 'issued' })) : ex.letters).map((l: any) => <li key={l.id}>{l.letter_type} · <span className="font-mono text-xs">{l.ref_no}</span> · {fmtDate(l.issue_date)} · <Badge status={l.status === 'issued' ? 'completed' : l.status} label={titleCase(l.status)} /></li>)}</ul></Card>}
            </div>
          )}

          {tab === 'bank' && (
            <Card className="p-5">
              {p.redacted ? <p className="mb-4 flex items-center gap-2 rounded-xl bg-slate-100 p-3 text-xs font-semibold dark:bg-slate-800"><EyeOff className="size-4" />Salary, bank, PAN, Aadhaar and address are redacted on the server for your role.</p>
                : <div className="mb-4 flex items-center justify-between rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60"><span>Identity and bank numbers are masked on screen.</span><Button size="sm" variant="ghost" icon={Eye} onClick={() => setReveal(!reveal)}>{reveal ? 'Mask' : 'Show full numbers'}</Button></div>}
              <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
                <Info label="Monthly gross" value={p.monthly_gross == null ? 'Restricted' : inr(p.monthly_gross)} />
                <Info label="PAN" value={p.redacted || reveal ? p.pan : mask(p.pan)} /><Info label="Aadhaar" value={p.redacted || reveal ? p.aadhaar : mask(p.aadhaar)} /><Info label="UAN (PF)" value={p.uan} />
                <Info label="Bank" value={p.bank_name} /><Info label="Account number" value={p.redacted || reveal ? p.bank_account : mask(p.bank_account)} /><Info label="IFSC" value={p.ifsc} />
                <Info label="ESI number" value={p.esi_no ?? '—'} />
              </div>
            </Card>
          )}

          {tab === 'calendar' && <AttendanceCalendar id={id!} leaves={d.leaves} />}

          {tab === 'payroll' && (d.payslips === null ? <Card><Restricted /></Card> : (
            <div className="space-y-4">
              <Card className="overflow-hidden">{!d.payslips.length ? <Empty title="No payslips yet" /> : <Table head={['Month', 'Gross earned', 'Deductions', 'Net pay', 'Run', 'Payment', '']}>{d.payslips.map((s: any) => <tr key={s.id}><td className="td font-semibold">{fmtMonth(s.month)}</td><td className="td">{inr(s.gross)}</td><td className="td">{inr(s.deductions)}</td><td className="td font-bold">{inr(s.net)}</td><td className="td"><Badge status={s.run_status} /></td><td className="td"><Badge status={s.payment_status} />{s.payment_ref && <span className="muted ml-2 text-xs">{s.payment_mode} · {s.payment_ref}</span>}</td>
                <td className="td"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setSlip(s.id)}>Slip</Button></td></tr>)}</Table>}</Card>
              {!!d.loans?.length && <Card className="overflow-hidden"><CardHeader title="Loans & advances" /><Table head={['Loan / advance', 'Amount', 'EMI', 'Outstanding', 'Status']}>{d.loans.map((l: any) => <tr key={l.id}><td className="td font-semibold">{l.data.loan_type}</td><td className="td">{inr(l.data.amount)}</td><td className="td">{inr(l.data.emi)}</td><td className="td">{inr(l.data.outstanding)}</td><td className="td"><Badge status={l.status} /></td></tr>)}</Table></Card>}
              <SlipModal id={slip} onClose={() => setSlip(null)} />
            </div>
          ))}

          {tab === 'tasks' && (x.loading && !ex ? <Spinner /> : !ex?.tasks ? <Card><Restricted hint="Tasks are visible to roles with Tasks access." /></Card> : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">{[['Total', ex.tasks.summary.total], ['Open', ex.tasks.summary.open], ['Overdue', ex.tasks.summary.overdue], ['Completed', ex.tasks.summary.done]].map(([k, v]) => <Card key={k} className="p-4"><p className="label">{k}</p><p className="text-2xl font-extrabold">{v}</p></Card>)}</div>
              {ex.tasks.projects.length > 0 && <Card className="overflow-hidden"><CardHeader title="Projects" /><Table head={['Project', 'Client', 'Target end', 'Tasks', 'Status']}>{ex.tasks.projects.map((pr: any) => <tr key={pr.id}><td className="td font-semibold">{pr.name}</td><td className="td">{pr.client ?? '—'}</td><td className="td">{fmtDate(pr.end_date)}</td><td className="td">{pr.tasks}</td><td className="td"><Badge status={pr.status} /></td></tr>)}</Table></Card>}
              <Card className="overflow-hidden"><CardHeader title="Tasks" />{!ex.tasks.rows.length ? <Empty title="No tasks assigned" /> : <Table head={['Task', 'Project', 'Priority', 'Due', 'Status']}>{ex.tasks.rows.map((t: any) => <tr key={t.id}><td className="td font-semibold">{t.data.title}</td><td className="td">{t.project ?? '—'}</td><td className="td">{t.data.priority ?? '—'}</td><td className="td whitespace-nowrap">{fmtDate(t.data.due_date)}</td><td className="td"><Badge status={t.status} /></td></tr>)}</Table>}</Card>
            </div>
          ))}

          {tab === 'performance' && (x.loading && !ex ? <Spinner /> : !ex?.performance ? <Card><Restricted hint="Performance records are visible to roles with Performance access." /></Card> : (
            <div className="space-y-4">
              <Card className="overflow-hidden"><CardHeader title="Goals & OKRs" />{!ex.performance.goals.length ? <Empty title="No goals" /> : <Table head={['Objective', 'Target', 'Progress', 'Due', 'Status']}>{ex.performance.goals.map((g: any) => <tr key={g.id}><td className="td font-semibold">{g.data.title}</td><td className="td">{g.data.target ?? '—'}</td><td className="td w-40"><Bar value={Number(g.data.progress ?? 0)} max={100} /><span className="muted text-xs">{g.data.progress ?? 0}%</span></td><td className="td">{fmtDate(g.data.due_date)}</td><td className="td"><Badge status={g.status} /></td></tr>)}</Table>}</Card>
              <div className="grid gap-4 lg:grid-cols-2">
                <Card className="overflow-hidden"><CardHeader title="Quarterly reviews" />{!ex.performance.reviews.length ? <Empty title="No reviews" /> : <Table head={['Quarter', 'Self', 'Manager', 'Status']}>{ex.performance.reviews.map((r: any) => <tr key={r.id}><td className="td">{r.data.quarter}</td><td className="td">{r.data.self_rating ?? '—'}</td><td className="td">{r.data.manager_rating ?? '—'}</td><td className="td"><Badge status={r.status} /></td></tr>)}</Table>}</Card>
                <Card className="overflow-hidden"><CardHeader title="Annual appraisals" />{!ex.performance.appraisals.length ? <Empty title="No appraisals" /> : <Table head={['Created', 'Final rating', 'Increment %', 'Status']}>{ex.performance.appraisals.map((r: any) => <tr key={r.id}><td className="td">{fmtDate(r.created_at)}</td><td className="td">{r.data.final_rating ?? '—'}</td><td className="td">{r.data.increment_pct ?? '—'}</td><td className="td"><Badge status={r.status} /></td></tr>)}</Table>}</Card>
              </div>
              <Card className="p-4"><p className="label">360° feedback</p><p className="text-sm">{ex.performance.feedback_360.count} response(s){ex.performance.feedback_360.avg_rating != null && <> · average rating <b>{ex.performance.feedback_360.avg_rating}</b> / 5</>}</p>
                <ul className="mt-2 space-y-1.5 text-xs">{ex.performance.feedback_360.items.map((f: any) => <li key={f.id} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60"><b>{f.relationship ?? 'Feedback'}</b>{f.rating ? ` · ${f.rating}/5` : ''} · {fmtDate(f.at)}{f.strengths && <p>Strengths: {f.strengths}</p>}{f.improvements && <p>Improve: {f.improvements}</p>}</li>)}</ul>
                <p className="muted mt-2 text-[11px]">Names of the people who gave feedback are not shown.</p></Card>
              {(ex.performance.pips.length > 0 || ex.performance.promotions.length > 0) && <div className="grid gap-4 lg:grid-cols-2">
                <Card className="overflow-hidden"><CardHeader title="Improvement plans" />{!ex.performance.pips.length ? <Empty title="None" /> : <Table head={['Start', 'End', 'Status']}>{ex.performance.pips.map((r: any) => <tr key={r.id}><td className="td">{fmtDate(r.data.start_date)}</td><td className="td">{fmtDate(r.data.end_date)}</td><td className="td"><Badge status={r.status} /></td></tr>)}</Table>}</Card>
                <Card className="overflow-hidden"><CardHeader title="Promotions" />{!ex.performance.promotions.length ? <Empty title="None" /> : <Table head={['From', 'To', 'Effective', 'Status']}>{ex.performance.promotions.map((r: any) => <tr key={r.id}><td className="td">{r.data.current_designation}</td><td className="td">{r.data.new_designation}</td><td className="td">{fmtDate(r.data.effective_date)}</td><td className="td"><Badge status={r.status} /></td></tr>)}</Table>}</Card>
              </div>}
            </div>
          ))}

          {tab === 'training' && (x.loading && !ex ? <Spinner /> : !ex?.training ? <Card><Restricted hint="Training records are visible to roles with Training access." /></Card> : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">{[['Assigned', ex.training.summary.assigned], ['Completed', ex.training.summary.completed], ['Assessments passed', ex.training.summary.passed], ['Sessions attended', ex.training.summary.sessions]].map(([k, v]) => <Card key={k} className="p-4"><p className="label">{k}</p><p className="text-2xl font-extrabold">{v}</p></Card>)}</div>
              <Card className="overflow-hidden"><CardHeader title="Assigned training (probation LMS stage)" />{!ex.training.probation_training.length ? <Empty title="No training assigned" /> : <Table head={['Training', 'Mode', 'Status', 'Assessment', 'Score', 'Completed']}>{ex.training.probation_training.map((t: any) => <tr key={t.key}><td className="td font-semibold">{t.title}</td><td className="td">{t.mode ?? '—'}</td><td className="td"><Badge status={t.status} /></td><td className="td"><Badge status={t.assessment ?? 'pending'} /></td><td className="td">{t.score ?? '—'}</td><td className="td">{fmtDate(t.completed_at)}</td></tr>)}</Table>}</Card>
              <Card className="overflow-hidden"><CardHeader title="Training sessions" subtitle="Sessions whose attendee list names this employee" />{!ex.training.sessions.length ? <Empty title="No sessions" /> : <Table head={['Date', 'Course', 'Venue', 'Status']}>{ex.training.sessions.map((s: any) => <tr key={s.id}><td className="td">{fmtDate(s.date)}</td><td className="td">{s.course ?? '—'}</td><td className="td">{s.venue ?? '—'}</td><td className="td"><Badge status={s.status} /></td></tr>)}</Table>}</Card>
              {ex.training.mandatory_courses.length > 0 && <Card className="p-4"><p className="label">Mandatory courses in the catalogue</p><ul className="flex flex-wrap gap-2 text-xs">{ex.training.mandatory_courses.map((c: any) => <li key={c.id} className="rounded-full bg-slate-100 px-2.5 py-1 dark:bg-slate-800">{c.title}</li>)}</ul></Card>}
            </div>
          ))}
        </>
      )}
    </>
  );
}

const CELL: Record<string, string> = {
  present: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200', late: 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200',
  half_day: 'bg-yellow-100 text-yellow-900 dark:bg-yellow-500/20 dark:text-yellow-200', absent: 'bg-rose-100 text-rose-900 dark:bg-rose-500/20 dark:text-rose-200',
  leave: 'bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200', holiday: 'bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-200',
  weekly_off: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200', today: 'bg-white ring-2 ring-emerald-500 dark:bg-slate-900', none: 'bg-slate-50 text-slate-400 dark:bg-slate-900/40',
};
const LEGEND: [string, string][] = [['present', 'Present'], ['late', 'Late'], ['half_day', 'Half day'], ['absent', 'Absent'], ['leave', 'Leave'], ['holiday', 'Holiday'], ['weekly_off', 'Weekly off']];

function AttendanceCalendar({ id, leaves }: { id: string; leaves: any[] }) {
  const [month, setMonth] = useState<string | undefined>(undefined);
  const { data: c, loading, error } = useApi<any>(`/dossier/${id}/calendar`, { month }, [id, month]);
  if (error) return <ErrorBox message={error} />;
  if (!c) return loading ? <Spinner /> : null;
  const lead = new Date(c.days[0].date + 'T00:00:00Z').getUTCDay();
  const csv = () => {
    const rows = [['Date', 'Day', 'Status', 'Punch in', 'Punch out', 'Hours', 'Late minutes', 'Holiday / leave'], ...c.days.map((d: any) => [d.date, d.weekday, d.status, d.punch_in ? fmtTime(d.punch_in) : '', d.punch_out ? fmtTime(d.punch_out) : '', d.work_minutes ? (d.work_minutes / 60).toFixed(2) : '', d.late_minutes || '', d.holiday ?? (d.leave ? `${d.leave.type} (${d.leave.status})` : '')])];
    const blob = new Blob([rows.map((r) => r.map((v: any) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `attendance-${c.employee.code}-${c.month}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };
  const s = c.summary;
  const grid = (
    <div>
      <p className="mb-2 hidden text-lg font-bold print:block">{c.employee.name} ({c.employee.code}) — Attendance {fmtMonth(c.month)}</p>
      <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold text-slate-500">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => <div key={w}>{w}</div>)}</div>
      <div className="mt-1.5 grid grid-cols-7 gap-1.5">
        {Array.from({ length: lead }).map((_, i) => <div key={'b' + i} />)}
        {c.days.map((d: any) => (
          <div key={d.date} title={`${fmtDate(d.date)} · ${titleCase(d.status)}${d.holiday ? ' · ' + d.holiday : ''}${d.leave ? ` · ${d.leave.type} (${d.leave.status})` : ''}`} className={`min-h-16 rounded-lg p-1.5 text-left text-[10px] leading-tight ${CELL[d.status] ?? CELL.none}`}>
            <p className="text-xs font-extrabold">{Number(d.date.slice(8))}</p>
            {d.punch_in && <p>{fmtTime(d.punch_in)}{d.punch_out ? `–${fmtTime(d.punch_out)}` : ''}</p>}
            {d.work_minutes ? <p className="font-semibold">{hours(d.work_minutes)}</p> : null}
            {d.holiday && <p className="truncate">{d.holiday}</p>}
            {d.leave && <p className="truncate">{d.leave.type}{d.leave.status !== 'approved' ? ' (pending)' : ''}</p>}
            {d.missing_punch && <p className="font-bold text-rose-700">No punch-out</p>}
          </div>))}
      </div>
      <div className="mt-3 flex flex-wrap gap-3 text-xs">{LEGEND.map(([k, l]) => <span key={k} className="flex items-center gap-1.5"><span className={`size-3 rounded ${CELL[k]}`} />{l}</span>)}</div>
    </div>
  );
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" icon={ChevronLeft} onClick={() => setMonth(c.prev)} aria-label="Previous month">Prev</Button>
          <p className="min-w-36 text-center font-bold">{fmtMonth(c.month)}</p>
          <Button size="sm" variant="secondary" onClick={() => setMonth(c.next)} aria-label="Next month">Next <ChevronRight className="size-4" /></Button>
          <Button size="sm" variant="ghost" icon={CalendarDays} onClick={() => setMonth(undefined)}>Today</Button>
          <div className="ml-auto flex gap-2"><Button size="sm" variant="secondary" icon={Download} onClick={csv}>Export CSV</Button><PrintButton label="Print" /></div>
        </div>
        <Printable active>{grid}</Printable>
      </Card>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Card className="p-4"><p className="label">Shift</p><p className="font-bold">{c.shift.name}</p><p className="muted text-xs">{c.shift.start_time}–{c.shift.end_time} · grace {c.shift.grace_minutes ?? 0} min · weekly off {c.shift.weekly_off}</p></Card>
        <Card className="p-4"><p className="label">Hours</p><p className="text-sm">Worked <b>{hours(s.worked_minutes)}</b></p><p className="text-sm">Average per day <b>{hours(s.avg_minutes)}</b></p><p className="text-sm">Late minutes <b>{s.late_minutes}</b> · early exits <b>{s.early_departures}</b></p></Card>
        <Card className="p-4"><p className="label">Days</p><p className="text-sm">Present {s.present} · Late {s.late} · Half {s.half_day}</p><p className="text-sm">Absent <b className={s.absent ? 'text-rose-600' : ''}>{s.absent}</b> · Leave {s.leave}</p><p className="text-sm">Holidays {s.holiday} · Weekly off {s.weekly_off}</p><p className="text-sm">Missing punch-outs <b>{s.missing_punches}</b></p></Card>
        <Card className="p-4"><p className="label">Leave balances</p>{c.leave_balances ? c.leave_balances.map((b: any) => <div key={b.type} className="mb-1.5"><div className="flex justify-between text-xs font-bold"><span>{b.label}</span><span>{b.available} / {b.allotted}</span></div><Bar value={b.available} max={b.allotted} /></div>) : <p className="muted text-xs">Not visible to your role</p>}</Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden"><CardHeader title="Corrections this month" />{!c.corrections.length ? <Empty title="No correction requests" /> : <Table head={['Date', 'In', 'Out', 'Reason', 'Status']}>{c.corrections.map((r: any) => <tr key={r.id}><td className="td">{fmtDate(r.data.date)}</td><td className="td">{r.data.punch_in ?? '—'}</td><td className="td">{r.data.punch_out ?? '—'}</td><td className="td max-w-48 truncate">{r.data.reason}</td><td className="td"><Badge status={r.status} /></td></tr>)}</Table>}</Card>
        <Card className="overflow-hidden"><CardHeader title="Gate passes this month" />{c.gate_passes === null ? <Restricted hint="Gate passes are not visible to your role." /> : !c.gate_passes.length ? <Empty title="No gate passes" /> : <Table head={['Date', 'Destination', 'Out', 'Return', 'Status']}>{c.gate_passes.map((g: any) => <tr key={g.id}><td className="td">{fmtDate(g.data.date)}</td><td className="td">{g.data.destination}</td><td className="td">{g.data.expected_out}</td><td className="td">{g.data.expected_return}</td><td className="td"><Badge status={g.status} /></td></tr>)}</Table>}</Card>
      </div>
      <Card className="overflow-hidden"><CardHeader title="Leave requests" />{!leaves.length ? <Empty title="No leave requests" /> : <Table head={['Type', 'From', 'To', 'Days', 'Reason', 'Status']}>{leaves.map((l: any) => <tr key={l.id}><td className="td font-semibold">{l.data.leave_type}</td><td className="td">{fmtDate(l.data.from_date)}</td><td className="td">{fmtDate(l.data.to_date)}</td><td className="td">{l.data.days}</td><td className="td max-w-72 truncate">{l.data.reason}</td><td className="td"><Badge status={l.status} /></td></tr>)}</Table>}</Card>
    </div>
  );
}
