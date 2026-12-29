// Provisioning & Probation: dashboard and the six-stage employee lifecycle.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PackageCheck, Hourglass, ClipboardCheck, BadgeCheck, Eye, Plus, PenLine, Lock, CheckCircle2, Circle, Loader, RotateCcw, GraduationCap, CalendarCheck, MessageSquare, Gavel, Users, Search } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, titleCase } from '../lib/format.ts';
import { Avatar, Badge, Bar, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table } from '../components/ui.tsx';

const RATINGS: [string, string][] = [['performance', 'Performance'], ['work_quality', 'Work quality'], ['discipline', 'Discipline'], ['attendance', 'Attendance'], ['communication', 'Communication'], ['teamwork', 'Teamwork']];
const REC_LABEL: Record<string, string> = { confirm: 'Confirm employment', extend: 'Extend probation', not_confirm: 'Do not confirm' };
const KIND_LABEL: Record<string, string> = { manager: 'Reporting Manager', hr: 'HR', self: 'Employee self-feedback' };
const STAGE_ICON: Record<string, any> = { started: Hourglass, provisioning: PackageCheck, training: GraduationCap, attendance: CalendarCheck, feedback: MessageSquare, final: Gavel };

function StageDot({ status }: { status: string }) {
  if (status === 'completed') return <CheckCircle2 className="size-5 text-emerald-600" />;
  if (status === 'locked') return <Lock className="size-4.5 text-slate-400" />;
  if (status === 'in_progress') return <Loader className="size-5 text-sky-600" />;
  return <Circle className="size-5 text-amber-500" />;
}

export default function Probation() {
  const { user, can } = useAuth();
  const selfOnly = user!.role === 'employee' || (!can('provisioning', 'edit') && !can('provisioning', 'approve') && user!.role !== 'manager');
  const [sel, setSel] = useState<string | null>(() => new URLSearchParams(window.location.search).get('employee'));   // deep link from the 360° Dossier
  const id = sel ?? (selfOnly ? user!.employee_id : null);
  return id ? <Lifecycle id={id} onBack={selfOnly ? null : () => setSel(null)} /> : <Dashboard onOpen={setSel} />;
}

function Dashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const { branches } = useApp();
  const { data, loading, error } = useApi<any>('/probation');
  const [q, setQ] = useState(''); const [dept, setDept] = useState(''); const [br, setBr] = useState(''); const [st, setSt] = useState(''); const [card, setCard] = useState('');
  const rows: any[] = data?.rows ?? [];
  const depts = [...new Set(rows.map((r) => r.employee.department).filter(Boolean))].sort();
  const soon = new Date(Date.now() + 15 * 864e5 + 5.5 * 3600e3).toISOString().slice(0, 10);
  const open = (r: any) => !['confirmed', 'not_confirmed'].includes(r.probation_status);
  const shown = rows.filter((r) => {
    const e = r.employee;
    if (q && !`${e.name} ${e.code} ${e.designation ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (dept && e.department !== dept) return false;
    if (br && e.branch_id !== br) return false;
    if (st && r.probation_status !== st) return false;
    if (card === 'pending_provisioning' && !(open(r) && !r.provisioning_done)) return false;
    if (card === 'active' && !open(r)) return false;
    if (card === 'review_due' && !(open(r) && (r.probation_end <= soon || r.stages.slice(0, 5).every((s: any) => s.status === 'completed')))) return false;
    if (card === 'confirmed' && r.probation_status !== 'confirmed') return false;
    return true;
  });
  const c = data?.counts ?? {};
  const cardBtn = (k: string) => () => setCard(card === k ? '' : k);
  return (
    <>
      <PageHeader title="Provisioning & Probation" icon={PackageCheck} subtitle="Six-stage probation lifecycle: provisioning, LMS training, attendance evaluation, feedback and final review."
        actions={<Link to="/employees"><Button variant="secondary" icon={Users}>Employee Directory</Button></Link>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Pending Provisioning" value={c.pending_provisioning ?? '—'} icon={PackageCheck} tone="amber" onClick={cardBtn('pending_provisioning')} hint={card === 'pending_provisioning' ? 'Filter on — click to clear' : 'Assets or accounts still to issue'} />
        <Stat label="Active Probation" value={c.active ?? '—'} icon={Hourglass} tone="sky" onClick={cardBtn('active')} hint={card === 'active' ? 'Filter on — click to clear' : 'On probation or extended'} />
        <Stat label="Review Due" value={c.review_due ?? '—'} icon={ClipboardCheck} tone="violet" onClick={cardBtn('review_due')} hint={card === 'review_due' ? 'Filter on — click to clear' : 'Ends within 15 days or ready for review'} />
        <Stat label="Confirmed" value={c.confirmed ?? '—'} icon={BadgeCheck} tone="emerald" onClick={cardBtn('confirmed')} hint={card === 'confirmed' ? 'Filter on — click to clear' : 'Employment confirmed'} />
      </div>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3 dark:border-slate-800">
          <div className="relative min-w-52 flex-1"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" /><input aria-label="Search employees" className="input !pl-9" placeholder="Search name, ID or designation" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <select aria-label="Department" className="input !w-auto" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">All departments</option>{depts.map((d) => <option key={d}>{d}</option>)}</select>
          <select aria-label="Branch" className="input !w-auto" value={br} onChange={(e) => setBr(e.target.value)}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <select aria-label="Status" className="input !w-auto" value={st} onChange={(e) => setSt(e.target.value)}><option value="">All statuses</option>{['on_probation', 'extended', 'confirmed', 'not_confirmed'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
        </div>
        {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : !shown.length ? <Empty title="No employees match" hint="Change the filters or search." /> : (
          <Table head={['Employee', 'Department', 'Designation', 'Joined', 'Probation start', 'Probation end', 'Progress', 'Status', '']}>
            {shown.map((r) => (
              <tr key={r.employee.id} onClick={() => onOpen(r.employee.id)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <td className="td"><div className="flex items-center gap-3"><Avatar name={r.employee.name} empId={r.employee.id} size="sm" /><div><p className="font-bold text-slate-900 dark:text-white">{r.employee.name}</p><p className="muted text-xs">{r.employee.code}</p></div></div></td>
                <td className="td">{r.employee.department ?? '—'}</td><td className="td">{r.employee.designation ?? '—'}</td>
                <td className="td whitespace-nowrap">{fmtDate(r.employee.doj)}</td><td className="td whitespace-nowrap">{fmtDate(r.probation_start)}</td><td className="td whitespace-nowrap">{fmtDate(r.probation_end)}</td>
                <td className="td w-40"><div className="mb-1 flex justify-between text-xs font-semibold"><span>{r.progress}%</span><span className="muted truncate pl-2">{r.stage}</span></div><Bar value={r.progress} max={100} /></td>
                <td className="td"><Badge status={r.probation_status} /></td>
                <td className="td"><Button size="sm" variant="ghost" icon={Eye}>View</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

function Lifecycle({ id, onBack }: { id: string; onBack: (() => void) | null }) {
  const { toast, fail } = useToast();
  const { data: d, loading, error, setData } = useApi<any>(`/probation/${id}`);
  const courses = useApi<any[]>(d?.can?.edit ? '/courses' : null);
  const [stage, setStage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asset, setAsset] = useState<any>(null);
  const [ack, setAck] = useState<{ name: string; agree: boolean } | null>(null);
  const [train, setTrain] = useState<any>(null);
  const [remarks, setRemarks] = useState<{ stage: string; text: string } | null>(null);
  const [fb, setFb] = useState<any>(null);
  const [fin, setFin] = useState<any>(null);
  const [reopen, setReopen] = useState<{ stage: string; reason: string } | null>(null);
  const call = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { setData(await fn()); toast(ok); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };
  const cur = useMemo(() => stage ?? d?.stages?.find((s: any) => s.status !== 'completed' && s.status !== 'locked')?.key ?? 'final', [stage, d]);
  if (loading && !d) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!d) return null;
  const e = d.employee, cn = d.can, S = d.stages.find((s: any) => s.key === cur);
  const finalised = ['confirmed', 'not_confirmed'].includes(d.probation_status);
  const reopenBtn = (k: string) => cn.reopen && S.status === 'completed' && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setReopen({ stage: k, reason: '' })}>Reopen stage</Button>;
  const locked = S.status === 'locked' && <p className="flex items-center gap-2 rounded-xl bg-slate-100 p-3 text-sm dark:bg-slate-800"><Lock className="size-4" />This stage unlocks when the previous stage is completed.</p>;
  return (
    <>
      <PageHeader title="Probation lifecycle" icon={PackageCheck} subtitle={`${e.name} · ${e.code} · ${e.designation ?? ''}`} actions={onBack && <Button variant="secondary" onClick={onBack}>← All employees</Button>} />
      <Card className="mb-4 flex flex-wrap items-center gap-x-8 gap-y-3 p-5">
        <div className="flex items-center gap-3"><Avatar name={e.name} empId={e.id} size="lg" /><div><p className="text-lg font-extrabold text-slate-900 dark:text-white">{e.name}</p><p className="muted text-sm">{e.department ?? '—'} · {e.branch_name ?? '—'}</p></div></div>
        <Info label="Status" value={<Badge status={d.probation_status} />} /><Info label="Probation ends" value={fmtDate(d.probation_end)} />
        <div className="min-w-48 flex-1"><div className="mb-1 flex justify-between text-xs font-semibold"><span>Progress</span><span>{d.completed_stages}/6 stages · {d.progress}%</span></div><Bar value={d.progress} max={100} /></div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <Card className="h-fit p-2">
          <ol aria-label="Lifecycle stages">
            {d.stages.map((s: any, i: number) => { const I = STAGE_ICON[s.key]; return (
              <li key={s.key}><button onClick={() => setStage(s.key)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition ${cur === s.key ? 'bg-emerald-50 dark:bg-emerald-500/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}>
                <StageDot status={s.status} /><div className="min-w-0 flex-1"><p className="truncate font-semibold"><I className="mr-1 inline size-3.5 opacity-60" />{i + 1}. {s.label}</p><p className="muted text-[11px]">{s.untracked ? 'Before stage tracking' : titleCase(s.status)}{s.completed_at ? ` · ${fmtDate(s.completed_at)}` : ''}</p></div>
              </button></li>); })}
          </ol>
        </Card>
        <div className="min-w-0 space-y-4">
          {cur === 'started' && (
            <Card><CardHeader icon={Hourglass} title="1. Probation started" />
              <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
                <Info label="Employee" value={e.name} /><Info label="Employee ID" value={e.code} /><Info label="Designation" value={e.designation ?? '—'} />
                <Info label="Department" value={e.department ?? '—'} /><Info label="Branch" value={e.branch_name ?? '—'} /><Info label="Reporting manager" value={e.manager_name ?? '—'} />
                <Info label="Joining date" value={fmtDate(e.doj)} /><Info label="Probation start" value={fmtDate(d.probation_start)} /><Info label="Probation end" value={fmtDate(d.probation_end)} />
                <Info label="Probation duration" value={`${d.duration_days} days (≈ ${d.duration_months} months)`} /><Info label="Employment type" value={e.employment_type ?? '—'} /><Info label="Shift" value={e.shift} />
              </div>
            </Card>
          )}
          {cur === 'provisioning' && (
            <>
              <Card className="overflow-hidden">
                <CardHeader icon={PackageCheck} title="2. Provisioning / asset allocation" subtitle={`Branch: ${e.branch_name ?? '—'}${e.branch_city ? `, ${e.branch_city}` : ''} · ${d.provisioning.filter((p: any) => p.status !== 'pending').length}/${d.provisioning.length} done`}
                  actions={<>{reopenBtn('provisioning')}{cn.assets && <Button size="sm" variant="secondary" icon={Plus} onClick={() => setAsset({ label: '', tag: '', ref: '', status: 'pending', issue_date: '' })}>Add asset</Button>}</>} />
                <div className="px-5 pt-3"><Bar value={d.provisioning.filter((p: any) => p.status !== 'pending').length} max={d.provisioning.length} /></div>
                {d.provisioning_pending.length > 0 && <p className="mx-5 mt-3 rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">Pending: {d.provisioning_pending.join(', ')}</p>}
                <Table head={['Asset', 'Asset tag / ID', 'Reference', 'Required', 'Status', 'Issue date', '']}>
                  {d.provisioning.map((p: any) => (
                    <tr key={p.key}>
                      <td className="td font-semibold">{p.label}</td><td className="td font-mono text-xs">{p.tag ?? '—'}</td><td className="td text-xs">{p.ref ?? '—'}</td>
                      <td className="td">{p.status === 'not_required' ? 'Not required' : 'Required'}</td><td className="td"><Badge status={p.status} /></td><td className="td whitespace-nowrap">{fmtDate(p.issue_date)}</td>
                      <td className="td">{cn.assets && <Button size="sm" variant="ghost" onClick={() => setAsset({ ...p, tag: p.tag ?? '', ref: p.ref ?? '', issue_date: p.issue_date ?? '' })}>Update</Button>}</td>
                    </tr>))}
                </Table>
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 p-4 dark:border-slate-800">
                  {S.status === 'completed' ? <p className="muted mr-auto text-xs">{S.untracked ? 'Completed before stage tracking began; no stage record exists.' : `Completed by ${S.completed_by} on ${fmtDateTime(S.completed_at)}`}</p> : null}
                  {cn.edit && S.status !== 'completed' && <Button icon={CheckCircle2} disabled={busy || d.provisioning_pending.length > 0} loading={busy} onClick={() => call(() => api.post(`/probation/${id}/stages/provisioning/complete`), 'Provisioning completed')}>Complete provisioning</Button>}
                </div>
              </Card>
              <Card><CardHeader icon={PenLine} title="Employee asset acknowledgement" />
                <div className="space-y-3 p-5 text-sm">
                  {d.acknowledged_at ? <p className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-500/10"><b className="text-emerald-800 dark:text-emerald-300">Acknowledged</b> — signed as “{d.ack_name}” on {fmtDateTime(d.acknowledged_at)}</p> : <p className="muted">Not acknowledged{d.ack_history.length ? ' since the last change' : ' yet'}.</p>}
                  {cn.acknowledge && <Button icon={PenLine} onClick={() => setAck({ name: '', agree: false })}>Acknowledge my assets</Button>}
                  {!d.is_self && !d.acknowledged_at && <p className="muted text-xs">Only {e.name} can acknowledge, from their own login.</p>}
                  {d.ack_history.length > 0 && <History title="Acknowledgement history" rows={d.ack_history.map((a: any) => [fmtDateTime(a.at), `${a.name} acknowledged ${a.items.length} item(s)`, a.items.join(', ')])} />}
                  {d.asset_history.length > 0 && <History title="Asset allocation history" rows={d.asset_history.slice().reverse().map((a: any) => [fmtDateTime(a.at), `${a.action} ${a.item} — ${titleCase(a.to.status)}${a.to.tag ? ` · ${a.to.tag}` : ''}`, a.by])} />}
                </div>
              </Card>
            </>
          )}
          {cur === 'training' && (
            <Card className="overflow-hidden">
              <CardHeader icon={GraduationCap} title="3. LMS training" subtitle="Trainings come from the LMS course catalogue (Training & Development)." actions={<>{reopenBtn('training')}{cn.edit && S.status !== 'locked' && S.status !== 'completed' && <Button size="sm" variant="secondary" icon={Plus} onClick={() => setTrain({ course_id: '', title: '', description: '', assessment_required: true })}>Assign training</Button>}</>} />
              <div className="p-5">{locked}</div>
              {d.training.items.length ? (
                <Table head={['Training', 'Status', 'Assessment', 'Score', 'Updated', '']}>
                  {d.training.items.map((t: any) => (
                    <tr key={t.key}>
                      <td className="td"><p className="font-semibold">{t.title}</p>{t.description && <p className="muted max-w-md truncate text-xs">{t.description}</p>}</td>
                      <td className="td">{cn.edit && S.status === 'in_progress' ? <select aria-label={`Status of ${t.title}`} className="input !w-auto !py-1 text-xs" value={t.status} disabled={busy} onChange={(ev) => call(() => api.put(`/probation/${id}/training/${t.key}`, { status: ev.target.value }), 'Training updated')}>{['assigned', 'in_progress', 'completed'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select> : <Badge status={t.status} />}</td>
                      <td className="td"><Badge status={t.assessment} /></td><td className="td">{t.score ?? '—'}</td><td className="td text-xs whitespace-nowrap">{fmtDateTime(t.updated_at ?? t.assigned_at)}</td>
                      <td className="td">{cn.edit && S.status === 'in_progress' && t.assessment !== 'not_required' && <Button size="sm" variant="ghost" onClick={() => setTrain({ ...t, mode: 'assess', score: t.score ?? '' })}>Assessment</Button>}</td>
                    </tr>))}
                </Table>) : S.status !== 'locked' && <Empty title="No training assigned" hint="Assign LMS courses, or complete the stage with a remark if none is needed." />}
              <StageFoot S={S} done={d.training.remarks ? `Remarks: ${d.training.remarks}` : null} canDo={cn.edit} busy={busy} label="Complete training stage" onDo={() => setRemarks({ stage: 'training', text: '' })} />
            </Card>
          )}
          {cur === 'attendance' && (
            <Card>
              <CardHeader icon={CalendarCheck} title="4. Attendance evaluation" subtitle={`From Attendance & Punches · ${fmtDate(d.attendance.live.from)} to ${fmtDate(d.attendance.live.to)}`} actions={reopenBtn('attendance')} />
              <div className="space-y-4 p-5">
                {locked}
                {(() => { const a = S.status === 'completed' && d.attendance.snapshot ? d.attendance.snapshot : d.attendance.live; return (
                  <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                    {[['Working days', a.working_days], ['Present', a.present], ['Absent', a.absent], ['Late arrivals', a.late], ['Early departures', a.early], ['Attendance', `${a.percent}%`]].map(([k, v]) => <div key={k as string} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><p className="muted text-xs">{k}</p><p className="text-xl font-extrabold">{v}</p></div>)}
                  </div>); })()}
                <p className="muted text-xs">Approved leave days: {d.attendance.live.leave_days} · Half days: {d.attendance.live.half_days} · Missing punches: {d.attendance.live.missing_punch}. Weekly offs and holidays are excluded from working days.{S.status === 'completed' ? ' Figures above are as evaluated.' : ' Figures are live.'}</p>
                {d.attendance.remarks && <p className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/60"><b>Remarks:</b> {d.attendance.remarks}</p>}
              </div>
              <StageFoot S={S} canDo={cn.edit} busy={busy} label="Record evaluation" onDo={() => setRemarks({ stage: 'attendance', text: '' })} />
            </Card>
          )}
          {cur === 'feedback' && (
            <Card>
              <CardHeader icon={MessageSquare} title="5. Probation feedback" subtitle="Reporting manager and HR feedback complete this stage; employee self-feedback is optional." actions={<>{reopenBtn('feedback')}{S.status !== 'locked' && S.status !== 'completed' && cn.feedback_kinds.map((k: string) => <Button key={k} size="sm" variant="secondary" icon={PenLine} onClick={() => setFb({ kind: k, ratings: {}, strengths: '', improvements: '', remarks: '', recommendation: '' })}>{k === 'self' ? 'Give self-feedback' : `Give ${KIND_LABEL[k]} feedback`}</Button>)}</>} />
              <div className="space-y-3 p-5">
                {locked}
                {!d.feedback.entries.length && S.status !== 'locked' && <Empty title="No feedback yet" />}
                {d.feedback.hidden > 0 && <p className="muted text-xs">{d.feedback.hidden} manager / HR feedback entr{d.feedback.hidden > 1 ? 'ies are' : 'y is'} visible to HR only.</p>}
                {d.feedback.entries.slice().reverse().map((f: any) => (
                  <div key={f.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                    <div className="mb-2 flex flex-wrap items-center gap-2"><Badge label={KIND_LABEL[f.kind]} tone="info" /><span className="text-sm font-semibold">{f.by}</span><span className="muted text-xs">{fmtDateTime(f.at)}</span><span className="ml-auto text-sm font-bold">Average {f.average}/5</span></div>
                    <div className="grid gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">{RATINGS.map(([k, l]) => <p key={k}><span className="muted">{l}</span> <b>{f.ratings[k]}/5</b></p>)}</div>
                    {f.strengths && <p className="mt-2 text-sm"><b>Strengths:</b> {f.strengths}</p>}{f.improvements && <p className="text-sm"><b>Improvement areas:</b> {f.improvements}</p>}{f.remarks && <p className="text-sm"><b>Remarks:</b> {f.remarks}</p>}
                    {f.recommendation && <p className="mt-1 text-sm"><b>Recommendation:</b> {REC_LABEL[f.recommendation]}</p>}
                  </div>))}
              </div>
              <StageFoot S={S} canDo={false} busy={busy} label="" onDo={() => {}} />
            </Card>
          )}
          {cur === 'final' && (
            <Card>
              <CardHeader icon={Gavel} title="6. Final review" subtitle="The decision is taken by an authorised HR approver; it is never automatic." />
              <div className="space-y-4 p-5">
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{d.stages.slice(0, 5).map((s: any) => <p key={s.key} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-800"><StageDot status={s.status} />{s.label}</p>)}</div>
                {d.final && <div className={`rounded-xl p-4 text-sm ${d.final.decision === 'confirmed' ? 'bg-emerald-50 dark:bg-emerald-500/10' : 'bg-rose-50 dark:bg-rose-500/10'}`}><p className="font-bold">{d.final.decision === 'confirmed' ? `Employment confirmed with effect from ${fmtDate(d.final.confirmation_date)}` : 'Employment not confirmed'}</p><p className="muted text-xs">Approved by {d.final.by} ({titleCase(d.final.by_role)}) on {fmtDateTime(d.final.at)} · Employment status: {titleCase(e.status)}</p>{d.final.remarks && <p className="mt-1">“{d.final.remarks}”</p>}</div>}
                {!d.final && d.probation_status === 'confirmed' && <p className="rounded-xl bg-emerald-50 p-3 text-sm dark:bg-emerald-500/10">Confirmed by {d.probation_by ?? 'HR'} (recorded before the six-stage lifecycle).</p>}
                {!finalised && (cn.decide || cn.confirm) && <div className="flex flex-wrap gap-2">
                  {cn.confirm && <Button icon={BadgeCheck} disabled={S.status === 'locked'} onClick={() => setFin({ action: 'confirm', confirmation_date: '', remarks: '' })}>Confirm employment</Button>}
                  {cn.decide && <Button variant="secondary" onClick={() => setFin({ action: 'extend', extend_months: 1, extend_days: 0, remarks: '' })}>Extend probation</Button>}
                  {cn.confirm && <Button variant="danger" disabled={S.status === 'locked'} onClick={() => setFin({ action: 'not_confirm', remarks: '' })}>Do not confirm</Button>}
                </div>}
                {!finalised && S.status === 'locked' && <p className="muted text-xs">Confirm / do not confirm unlock after stages 2–5 are completed. Probation can be extended at any time.</p>}
                {d.extensions.length > 0 && <History title="Probation extension history" rows={d.extensions.map((x: any) => [fmtDateTime(x.at), `${fmtDate(x.from)} → ${fmtDate(x.to)} (+${x.duration_days} days)`, `${x.reason} — ${x.by}`])} />}
                {d.reopens.length > 0 && <History title="Reopened stages" rows={d.reopens.map((x: any) => [fmtDateTime(x.at), x.stage, `${x.reason} — ${x.by}`])} />}
              </div>
            </Card>
          )}
        </div>
      </div>

      <Modal open={!!asset} onClose={() => setAsset(null)} size="sm" title={asset?.key ? `Update ${asset.label}` : 'Add asset'} footer={<><Button variant="secondary" onClick={() => setAsset(null)}>Cancel</Button><Button loading={busy} onClick={async () => { const b = { label: asset.label, tag: asset.tag, ref: asset.ref, status: asset.status, issue_date: asset.issue_date }; if (await call(() => asset.key ? api.put(`/probation/${id}/assets/${asset.key}`, b) : api.post(`/probation/${id}/assets`, b), asset.key ? 'Asset updated' : 'Asset added')) setAsset(null); }}>Save</Button></>}>
        {asset && <div className="space-y-3">
          <Field label="Asset name" required><input className="input" value={asset.label} onChange={(ev) => setAsset({ ...asset, label: ev.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3"><Field label="Asset tag / ID"><input className="input" value={asset.tag} onChange={(ev) => setAsset({ ...asset, tag: ev.target.value })} /></Field><Field label="Reference"><input className="input" placeholder="e.g. phone no., email" value={asset.ref} onChange={(ev) => setAsset({ ...asset, ref: ev.target.value })} /></Field></div>
          <div className="grid grid-cols-2 gap-3"><Field label="Status"><select className="input" value={asset.status} onChange={(ev) => setAsset({ ...asset, status: ev.target.value })}><option value="pending">Pending (required)</option><option value="issued">Issued</option><option value="not_required">Not required</option></select></Field>
            <Field label="Issue date"><input type="date" className="input" disabled={asset.status !== 'issued'} value={asset.issue_date} onChange={(ev) => setAsset({ ...asset, issue_date: ev.target.value })} /></Field></div>
          <p className="muted text-xs">A change after acknowledgement asks the employee to acknowledge again.</p>
        </div>}
      </Modal>
      <Modal open={!!ack} onClose={() => setAck(null)} size="sm" title="Acknowledge assigned assets" footer={<><Button variant="secondary" onClick={() => setAck(null)}>Cancel</Button><Button loading={busy} disabled={!ack?.agree || !ack?.name} onClick={async () => { if (await call(() => api.post(`/lifecycle/${id}/acknowledge`, ack), 'Acknowledged')) setAck(null); }}>Acknowledge</Button></>}>
        {ack && <div className="space-y-3 text-sm">
          <p>I confirm I have received the following in working condition and will return them on request or on separation:</p>
          <ul className="list-disc space-y-0.5 pl-5">{d.provisioning.filter((p: any) => p.status === 'issued').map((p: any) => <li key={p.key}>{p.label}{p.tag ? ` (${p.tag})` : ''}</li>)}</ul>
          <label className="flex items-start gap-2 font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-600" checked={ack.agree} onChange={(ev) => setAck({ ...ack, agree: ev.target.checked })} />I agree to the company asset usage and return policy.</label>
          <Field label={`Type your full name to sign (${e.name})`} required><input className="input" value={ack.name} onChange={(ev) => setAck({ ...ack, name: ev.target.value })} /></Field>
        </div>}
      </Modal>
      <Modal open={!!train} onClose={() => setTrain(null)} size="sm" title={train?.mode === 'assess' ? `Assessment — ${train.title}` : 'Assign training'} footer={<><Button variant="secondary" onClick={() => setTrain(null)}>Cancel</Button><Button loading={busy} onClick={async () => { const ok = train.mode === 'assess' ? await call(() => api.put(`/probation/${id}/training/${train.key}`, { assessment: train.assessment, score: train.score === '' ? null : Number(train.score) }), 'Assessment saved') : await call(() => api.post(`/probation/${id}/training`, train), 'Training assigned'); if (ok) setTrain(null); }}>Save</Button></>}>
        {train && (train.mode === 'assess' ? <div className="grid grid-cols-2 gap-3">
          <Field label="Assessment"><select className="input" value={train.assessment} onChange={(ev) => setTrain({ ...train, assessment: ev.target.value })}>{['pending', 'passed', 'failed', 'not_required'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select></Field>
          <Field label="Score (0–100)"><input type="number" min={0} max={100} className="input" value={train.score} onChange={(ev) => setTrain({ ...train, score: ev.target.value })} /></Field>
        </div> : <div className="space-y-3">
          <Field label="LMS course"><select className="input" value={train.course_id} onChange={(ev) => setTrain({ ...train, course_id: ev.target.value })}><option value="">— Other training (type a name) —</option>{(courses.data ?? []).filter((c: any) => c.status === 'active').map((c: any) => <option key={c.id} value={c.id}>{c.data.title}</option>)}</select></Field>
          {!train.course_id && <Field label="Training name" required><input className="input" value={train.title} onChange={(ev) => setTrain({ ...train, title: ev.target.value })} /></Field>}
          <Field label="Description"><textarea className="input" rows={2} value={train.description} onChange={(ev) => setTrain({ ...train, description: ev.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-emerald-600" checked={train.assessment_required} onChange={(ev) => setTrain({ ...train, assessment_required: ev.target.checked })} />Assessment required</label>
        </div>)}
      </Modal>
      <Modal open={!!remarks} onClose={() => setRemarks(null)} size="sm" title={remarks?.stage === 'attendance' ? 'Record attendance evaluation' : 'Complete training stage'} footer={<><Button variant="secondary" onClick={() => setRemarks(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/probation/${id}/stages/${remarks!.stage}/complete`, { remarks: remarks!.text }), 'Stage completed')) setRemarks(null); }}>Complete stage</Button></>}>
        {remarks && <Field label={remarks.stage === 'attendance' ? 'Manager / HR remarks' : 'Remarks (required if no training is assigned)'} required={remarks.stage === 'attendance'}><textarea className="input" rows={4} value={remarks.text} onChange={(ev) => setRemarks({ ...remarks, text: ev.target.value })} /></Field>}
      </Modal>
      <Modal open={!!fb} onClose={() => setFb(null)} size="lg" title={fb ? `${KIND_LABEL[fb.kind]}${fb.kind === 'self' ? '' : ' feedback'}` : ''} footer={<><Button variant="secondary" onClick={() => setFb(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/probation/${id}/feedback`, fb), 'Feedback submitted')) setFb(null); }}>Submit feedback</Button></>}>
        {fb && <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{RATINGS.map(([k, l]) => <Field key={k} label={`${l} (1–5)`} required><select aria-label={l} className="input" value={fb.ratings[k] ?? ''} onChange={(ev) => setFb({ ...fb, ratings: { ...fb.ratings, [k]: Number(ev.target.value) } })}><option value="">—</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>)}</div>
          <Field label="Strengths"><textarea className="input" rows={2} value={fb.strengths} onChange={(ev) => setFb({ ...fb, strengths: ev.target.value })} /></Field>
          <Field label="Improvement areas"><textarea className="input" rows={2} value={fb.improvements} onChange={(ev) => setFb({ ...fb, improvements: ev.target.value })} /></Field>
          <Field label="Additional remarks"><textarea className="input" rows={2} value={fb.remarks} onChange={(ev) => setFb({ ...fb, remarks: ev.target.value })} /></Field>
          {fb.kind !== 'self' && <Field label="Employment confirmation recommendation" required><select className="input" value={fb.recommendation} onChange={(ev) => setFb({ ...fb, recommendation: ev.target.value })}><option value="">— Choose —</option>{Object.entries(REC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>}
        </div>}
      </Modal>
      <Modal open={!!fin} onClose={() => setFin(null)} size="sm" title={fin ? REC_LABEL[fin.action] : ''} footer={<><Button variant="secondary" onClick={() => setFin(null)}>Cancel</Button><Button variant={fin?.action === 'not_confirm' ? 'danger' : 'primary'} loading={busy} onClick={async () => { if (await call(() => api.post(`/probation/${id}/final`, fin), 'Decision recorded')) setFin(null); }}>Record decision</Button></>}>
        {fin && <div className="space-y-3">
          {fin.action === 'confirm' && <Field label="Confirmation date" hint="Defaults to today"><input type="date" className="input" min={e.doj} value={fin.confirmation_date} onChange={(ev) => setFin({ ...fin, confirmation_date: ev.target.value })} /></Field>}
          {fin.action === 'extend' && <><div className="grid grid-cols-2 gap-3"><Field label="Extend by (months)"><input type="number" min={0} max={12} className="input" value={fin.extend_months} onChange={(ev) => setFin({ ...fin, extend_months: Number(ev.target.value) })} /></Field><Field label="and days"><input type="number" min={0} max={90} className="input" value={fin.extend_days} onChange={(ev) => setFin({ ...fin, extend_days: Number(ev.target.value) })} /></Field></div>
            <p className="muted text-xs">Current end date: {fmtDate(d.probation_end)}. The revised end date is calculated from it.</p></>}
          <Field label={fin.action === 'confirm' ? 'Remarks' : fin.action === 'extend' ? 'Extension reason' : 'Reason for not confirming'} required={fin.action !== 'confirm'}><textarea className="input" rows={3} value={fin.remarks} onChange={(ev) => setFin({ ...fin, remarks: ev.target.value })} /></Field>
          {fin.action === 'not_confirm' && <p className="muted text-xs">The employee record is not closed automatically; separation, if any, follows the Resignation & Exit process.</p>}
        </div>}
      </Modal>
      <Modal open={!!reopen} onClose={() => setReopen(null)} size="sm" title="Reopen stage" footer={<><Button variant="secondary" onClick={() => setReopen(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/probation/${id}/reopen`, reopen), 'Stage reopened')) setReopen(null); }}>Reopen</Button></>}>
        {reopen && <><p className="mb-3 text-sm">Reopening a stage also reopens every later stage. The reason is kept in the audit trail.</p><Field label="Reason" required><textarea className="input" rows={3} value={reopen.reason} onChange={(ev) => setReopen({ ...reopen, reason: ev.target.value })} /></Field></>}
      </Modal>
    </>
  );
}

function StageFoot({ S, canDo, busy, label, onDo, done }: { S: any; canDo: boolean; busy: boolean; label: string; onDo: () => void; done?: string | null }) {
  if (S.status === 'locked') return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 p-4 dark:border-slate-800">
      {S.status === 'completed' && <p className="muted mr-auto text-xs">{S.untracked ? 'Completed before stage tracking began; no stage record exists.' : <>Completed by {S.completed_by} on {fmtDateTime(S.completed_at)}{done ? ` · ${done}` : ''}</>}</p>}
      {canDo && S.status !== 'completed' && <Button icon={CheckCircle2} loading={busy} onClick={onDo}>{label}</Button>}
    </div>
  );
}
function History({ title, rows }: { title: string; rows: string[][] }) {
  return (
    <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><summary className="cursor-pointer text-xs font-bold">{title} ({rows.length})</summary>
      <ul className="mt-2 space-y-1 text-xs">{rows.map((r, i) => <li key={i}><span className="muted">{r[0]}</span> · {r[1]}{r[2] ? <span className="muted"> · {r[2]}</span> : null}</li>)}</ul>
    </details>
  );
}
