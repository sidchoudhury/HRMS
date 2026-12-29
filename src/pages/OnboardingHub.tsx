// Employee Onboarding (Part 2): seven tabs — 01 New Joiners · 02 Employee Onboarding · 03 Documents · 04 Induction ·
// 05 Checklist · 06 Final Review · 07 Completed — plus the four-step registration. Every screen reads and writes the real
// API; the server enforces the document rules, final review checks and permissions. The original onboarding file
// (joining form, vault, policies, background verification) is kept as tab 02 and as the employee's own view.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BadgeCheck, Camera, CheckCircle2, Circle, ClipboardList, Download, Eye, FileCheck2, FileUp, GraduationCap, History, ListChecks, Plus, RotateCcw, Save, Send, Settings2, ShieldCheck, Undo2, Upload, UserPlus, Users, XCircle, AlertTriangle, ChevronLeft, ChevronRight, Ban, Lock } from 'lucide-react';
import { api, downloadFile, fileToDataUrl, openFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr as fmtMoney } from '../lib/format.ts';
import { Avatar, Badge, Bar, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';
import { BankNameInput, onIfscChange } from '../components/BankField.tsx';
import { DocRulesPanel } from '../components/DocRules.tsx';
import { OnboardingClassic } from './Lifecycle.tsx';

type HTab = 'joiners' | 'onboarding' | 'documents' | 'induction' | 'checklist' | 'review' | 'completed';
const TABS: { key: HTab; label: string }[] = [{ key: 'joiners', label: '01 New Joiners' }, { key: 'onboarding', label: '02 Employee Onboarding' }, { key: 'documents', label: '03 Documents' },
  { key: 'induction', label: '04 Induction' }, { key: 'checklist', label: '05 Checklist' }, { key: 'review', label: '06 Final Review' }, { key: 'completed', label: '07 Completed' }];
const DOC_LABEL: Record<string, string> = { not_uploaded: 'Not Uploaded', pending_verification: 'Uploaded · Pending Verification', verified: 'Verified', rejected: 'Rejected' };
const DOC_TONE: Record<string, string> = { not_uploaded: 'neutral', pending_verification: 'warn', verified: 'good', rejected: 'bad' };
const STATE_LABEL: Record<string, string> = { documents_pending: 'Documents pending', induction_pending: 'Induction pending', final_review_pending: 'Ready for final review', in_progress: 'In progress', completed: 'Completed', rejected: 'Rejected' };
const STAGE_TONE: Record<string, string> = { completed: 'good', in_progress: 'info', pending: 'neutral', attention: 'warn', returned: 'warn', rejected: 'bad' };
const qs = () => new URLSearchParams(window.location.search);

export function Onboarding() {
  const { user, can } = useAuth();
  const selfOnly = user!.role === 'employee' || (!can('onboarding', 'edit') && !can('onboarding', 'approve') && user!.role !== 'manager');
  return selfOnly ? <SelfOnboarding /> : <Hub />;
}

/** The joiner's own view: the ten-stage tracker and the original onboarding file. */
function SelfOnboarding() {
  const { user } = useAuth();
  const w = useApi<any>(user!.employee_id ? `/onboarding/${user!.employee_id}/workflow` : null);
  const ob = w.data?.onboarding;
  return (
    <>
      {ob && ob.login_status === 'pre_activation' && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
          <Lock className="mt-0.5 size-4 shrink-0" /><span>Welcome! Your HRMS login currently opens your onboarding only. Complete your joining form, documents and policy acknowledgements; full access starts when HR approves your final review.</span>
        </div>)}
      {ob && <StageTracker stages={ob.stages} progress={ob.progress} />}
      <OnboardingClassic />
    </>
  );
}

function StageTracker({ stages, progress }: { stages: any[]; progress: number }) {
  return (
    <Card className="mb-4 p-4" data-testid="stage-tracker">
      <div className="mb-3 flex items-center justify-between text-xs font-bold"><span>Onboarding workflow · 10 stages</span><span>{progress}%</span></div>
      <ol className="grid gap-2 sm:grid-cols-5 xl:grid-cols-10">
        {stages.map((s) => (
          <li key={s.key} title={[s.note, s.completed_at ? `Completed ${fmtDateTime(s.completed_at)}${s.by ? ` by ${s.by}` : ''}` : null, `Responsible: ${s.responsible}`].filter(Boolean).join(' · ')}
            className="rounded-xl border border-slate-200 p-2 text-xs dark:border-slate-800">
            <div className="flex items-center gap-1.5">{s.status === 'completed' ? <CheckCircle2 className="size-4 text-emerald-600" /> : s.status === 'attention' || s.status === 'returned' ? <AlertTriangle className="size-4 text-amber-500" /> : s.status === 'rejected' ? <XCircle className="size-4 text-rose-600" /> : <Circle className="size-4 text-slate-300 dark:text-slate-600" />}<span className="font-bold">{String(s.no).padStart(2, '0')}</span></div>
            <p className="mt-1 font-semibold leading-tight">{s.label}</p>
            <Badge tone={STAGE_TONE[s.status] ?? 'neutral'} label={s.untracked ? 'Before tracking' : s.status.replace('_', ' ')} />
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Hub() {
  const { can, user } = useAuth();
  const { branches } = useApp();
  const initial = qs();
  const [tab, setTab] = useState<HTab>((TABS.find((t) => t.key === initial.get('tab'))?.key) ?? 'joiners');
  const [sel, setSel] = useState<string | null>(initial.get('employee'));
  const [tick, setTick] = useState(0);
  const [f, setF] = useState({ search: '', department: '', branch: '', from: '', to: '', status: '' });
  const [wizard, setWizard] = useState<string | null>(null);
  const [rules, setRules] = useState(false);
  const [cand, setCand] = useState(false);
  const reload = () => setTick((x) => x + 1);
  const params = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
  const ov = useApi<any>('/onboarding/overview', params, [tick, JSON.stringify(params)]);
  const pick = useApi<any>('/onboarding/overview', undefined, [tick]);
  const canRegister = can('onboarding', 'create') && can('employees', 'create');
  const open = (id: string, t: HTab = 'review') => { setSel(id); setTab(t); };
  const departments = useMemo(() => [...new Set((pick.data?.rows ?? []).map((r: any) => r.employee.department).filter(Boolean))] as string[], [pick.data]);
  const needsSel = ['documents', 'induction', 'checklist', 'review'].includes(tab);

  return (
    <>
      <PageHeader title="Employee Onboarding" icon={UserPlus} subtitle="Registration, documents, induction, checklist, final review and activation for every new joiner."
        actions={<>
          <Button variant="secondary" icon={Settings2} onClick={() => setRules(true)}>Document Rules</Button>
          {canRegister && <Button variant="secondary" icon={Users} onClick={() => setCand(true)}>From hired candidate</Button>}
          {canRegister && <Button icon={UserPlus} onClick={() => setWizard('new')}>Register new joiner</Button>}
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={TABS.map((t) => ({ ...t, count: t.key === 'joiners' ? ov.data?.cards.total_new_joiners || undefined : t.key === 'review' ? pick.data?.cards.final_review_pending || undefined : undefined }))} />

      {needsSel && <JoinerPicker rows={pick.data?.rows ?? []} sel={sel} setSel={setSel} />}

      {tab === 'joiners' && (
        <div className="space-y-4">
          {ov.error ? <ErrorBox message={ov.error} /> : (
            <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="joiner-cards">
              {([['Total New Joiners', 'total_new_joiners', 'text-slate-900 dark:text-white', 'Joiners still onboarding, joiners of the last 90 days and draft registrations'], ['Registration Pending', 'registration_pending', 'text-violet-600', 'Draft registrations not yet submitted'],
                ['Documents Pending', 'documents_pending', 'text-amber-600', 'A mandatory document is missing or not verified'], ['Induction Pending', 'induction_pending', 'text-sky-600', 'Documents verified; induction topics open'],
                ['Final Review Pending', 'final_review_pending', 'text-emerald-600', 'Every check passed; waiting for HR approval'], ['Completed Onboarding', 'completed', 'text-emerald-700', 'Approved and activated (joiners of the last 90 days)']] as const).map(([l, k, c, hint]) => (
                <Card key={k} className="p-4"><p className="muted text-xs font-semibold" title={hint}>{l}</p><p className={`text-2xl font-extrabold ${c}`}>{ov.data ? ov.data.cards[k] : '…'}</p></Card>))}
            </div>)}
          <Card className="p-3">
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <input className="input" placeholder="Search name or code" aria-label="Employee search" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} />
              <select className="input" aria-label="Department filter" value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })}><option value="">All departments</option>{departments.map((d) => <option key={d}>{d}</option>)}</select>
              <select className="input" aria-label="Branch filter" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })}><option value="">All branches</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
              <input type="date" className="input" aria-label="Joined from" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
              <input type="date" className="input" aria-label="Joined to" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
              <select className="input" aria-label="Status filter" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All statuses</option><option value="registration_pending">Registration pending</option>{Object.entries(STATE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </div>
          </Card>
          {(ov.data?.drafts ?? []).length > 0 && (
            <Card className="overflow-hidden"><CardHeader icon={Save} title="Draft registrations" subtitle="Saved but not yet submitted — resume to continue where you left off" />
              <Table head={['Name', 'Department', 'Joining date', 'Step', 'Started by', 'Last saved', '']}>
                {ov.data.drafts.map((r: any) => (
                  <tr key={r.id}><td className="td font-semibold">{r.name ?? <span className="muted">Unnamed draft</span>}</td><td className="td">{r.department ?? '—'}</td><td className="td">{fmtDate(r.doj)}</td>
                    <td className="td"><Badge tone="info" label={`Step ${r.step} of 4`} /></td><td className="td text-xs">{r.created_by}</td><td className="td text-xs">{fmtDateTime(r.updated_at)}</td>
                    <td className="td text-right">{canRegister && <Button size="sm" variant="secondary" onClick={() => setWizard(r.id)}>Resume</Button>}</td></tr>))}
              </Table>
            </Card>)}
          <Card className="overflow-hidden"><CardHeader icon={Users} title="New joiners" subtitle="Click a joiner to open the final review; use the tabs for documents, induction and checklist" />
            {ov.loading && !ov.data ? <Spinner /> : !(ov.data?.rows ?? []).length ? <Empty title="No joiners match" hint="Register a new joiner or clear the filters." /> : (
              <Table head={['Employee', 'Joined', 'Department / branch', 'Current stage', 'Progress', 'Mandatory docs', 'Induction', 'Status', '']}>
                {ov.data.rows.map((r: any) => (
                  <tr key={r.employee.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40" onClick={() => open(r.employee.id)}>
                    <td className="td"><div className="flex items-center gap-2.5"><Avatar name={r.employee.name} empId={r.employee.id} size="sm" /><div><p className="font-bold">{r.employee.name}</p><p className="muted text-xs">{r.employee.code} · {r.employee.designation}</p></div></div></td>
                    <td className="td whitespace-nowrap">{fmtDate(r.employee.doj)}</td><td className="td text-xs">{r.employee.department ?? '—'}<br /><span className="muted">{r.employee.branch_name}</span></td>
                    <td className="td text-xs">{r.current_stage ? `${String(r.current_stage.no).padStart(2, '0')} ${r.current_stage.label}` : '—'}</td>
                    <td className="td w-28"><div className="mb-1 text-xs font-semibold">{r.progress}%</div><Bar value={r.progress} max={100} /></td>
                    <td className="td text-xs font-semibold">{r.documents.verified}/{r.documents.mandatory} verified{r.documents.missing > 0 && <span className="block text-rose-600">{r.documents.missing} missing</span>}</td>
                    <td className="td text-xs font-semibold">{r.induction.done}/{r.induction.total}</td>
                    <td className="td"><Badge tone={r.state === 'completed' ? 'good' : r.state === 'rejected' ? 'bad' : r.state === 'final_review_pending' ? 'info' : 'warn'} label={STATE_LABEL[r.state]} />{r.login_status === 'pre_activation' && <span className="muted block text-[10px]">Awaiting activation</span>}</td>
                    <td className="td text-right"><Button size="sm" variant="ghost" icon={Eye}>Open</Button></td>
                  </tr>))}
              </Table>)}
          </Card>
        </div>
      )}

      {tab === 'onboarding' && (
        <>
          {sel && <WorkflowStrip id={sel} tick={tick} />}
          <OnboardingClassic embedded sel={sel} setSel={setSel} onChanged={reload} />
        </>
      )}
      {needsSel && sel && <JoinerTab key={sel + tab} id={sel} tab={tab} tick={tick} onChanged={reload} openRules={() => setRules(true)} />}
      {needsSel && !sel && <Empty title="Select a joiner" hint="Choose a new joiner above, or open one from 01 New Joiners." />}
      {tab === 'completed' && <CompletedTab tick={tick} onOpen={(id) => open(id, 'onboarding')} />}

      <Modal open={rules} onClose={() => setRules(false)} size="xl" title="Onboarding Document Rules" subtitle="Also available in Admin & Intelligence → System Settings">
        {rules && <DocRulesPanel onChanged={reload} />}
      </Modal>
      {wizard && <RegistrationWizard id={wizard} onClose={() => { setWizard(null); reload(); }} onCreated={(id) => { setWizard(null); reload(); open(id, 'documents'); }} />}
      <CandidatePicker open={cand} onClose={() => setCand(false)} onStart={(id) => { setCand(false); setWizard(id); }} userRole={user!.role} />
    </>
  );
}

function JoinerPicker({ rows, sel, setSel }: { rows: any[]; sel: string | null; setSel: (id: string | null) => void }) {
  const known = rows.some((r) => r.employee.id === sel);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <label className="label !mb-0" htmlFor="joiner-pick">Joiner</label>
      <select id="joiner-pick" data-testid="joiner-pick" className="input !w-auto min-w-72" value={sel ?? ''} onChange={(e) => setSel(e.target.value || null)}>
        <option value="">Select a new joiner…</option>
        {!known && sel && <option value={sel}>Selected employee</option>}
        {rows.map((r) => <option key={r.employee.id} value={r.employee.id}>{r.employee.name} · {r.employee.code} · {STATE_LABEL[r.state]}</option>)}
      </select>
    </div>
  );
}

function WorkflowStrip({ id, tick }: { id: string; tick: number }) {
  const w = useApi<any>(`/onboarding/${id}/workflow`, undefined, [tick]);
  return w.data ? <StageTracker stages={w.data.onboarding.stages} progress={w.data.onboarding.progress} /> : null;
}

function JoinerTab({ id, tab, tick, onChanged, openRules }: { id: string; tab: HTab; tick: number; onChanged: () => void; openRules: () => void }) {
  const w = useApi<any>(`/onboarding/${id}/workflow`, undefined, [tick]);
  if (w.loading && !w.data) return <Spinner />;
  if (w.error) return <ErrorBox message={w.error} />;
  if (!w.data) return null;
  const props = { w: w.data, id, set: (v: any) => { w.setData(v); onChanged(); }, reload: () => { w.reload(); onChanged(); } };
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-x-8 gap-y-2 p-4">
        <div className="flex items-center gap-3"><Avatar name={w.data.employee.name} empId={w.data.employee.id} /><div><p className="font-extrabold">{w.data.employee.name}</p><p className="muted text-xs">{w.data.employee.code} · {w.data.employee.designation} · {w.data.employee.branch_name}</p></div></div>
        <Info label="Joined" value={fmtDate(w.data.employee.doj)} /><Info label="Onboarding" value={<Badge status={w.data.onboarding_status} />} />
        <Info label="Access" value={w.data.onboarding.login_status === 'pre_activation' ? <Badge tone="warn" label="Onboarding only (awaiting activation)" /> : <Badge tone="good" label="Active" />} />
        <div className="min-w-40 flex-1"><div className="mb-1 flex justify-between text-xs font-bold"><span>Workflow</span><span>{w.data.onboarding.progress}%</span></div><Bar value={w.data.onboarding.progress} max={100} /></div>
      </Card>
      {tab === 'documents' && <DocumentsTab {...props} openRules={openRules} />}
      {tab === 'induction' && <InductionTab {...props} />}
      {tab === 'checklist' && <ChecklistTab {...props} />}
      {tab === 'review' && <ReviewTab {...props} />}
    </div>
  );
}
type TabProps = { w: any; id: string; set: (v: any) => void; reload: () => void };

// ───────── 03 Documents (Stage 03) ─────────
function DocumentsTab({ w, id, set, reload, openRules }: TabProps & { openRules: () => void }) {
  const { can } = useAuth();
  const { toast, fail } = useToast();
  const ds = w.onboarding.documents, s03 = w.onboarding.stage03;
  const done = w.onboarding_status === 'completed';
  const canUpload = can('onboarding', 'create') && (w.is_self || can('onboarding', 'edit')) && !done;
  const canVerify = can('onboarding', 'approve') && !w.is_self;
  const canStage = can('onboarding', 'edit') && !w.is_self && !done;
  const [up, setUp] = useState<{ type: string; label: string; doc_number: string; ifsc: string; bank_name: string; file: File | null } | null>(null);
  const [rej, setRej] = useState<{ id: string; label: string; remarks: string } | null>(null);
  const [hist, setHist] = useState<{ type: string; label: string; rows: any[] | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, ok: string, after?: () => void) => { setBusy(true); try { await fn(); toast(ok); after?.(); reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const upload = async () => {
    if (!up?.file) { fail(new Error('Choose a PDF, PNG or JPEG file.')); return; }
    if (up.file.size > 3 * 1024 * 1024) { fail(new Error('File must be smaller than 3 MB.')); return; }
    const data_url = await fileToDataUrl(up.file);
    await act(() => api.post(`/lifecycle/${id}/documents`, { type: up.type, doc_number: up.doc_number, ifsc: up.ifsc, bank_name: up.bank_name, file_name: up.file!.name, data_url }), `${up.label} uploaded.`, () => setUp(null));
  };
  const showHist = async (type: string, label: string) => { setHist({ type, label, rows: null }); try { const rows = await api.get<any[]>(`/onboarding/${id}/documents/history`); setHist({ type, label, rows: rows.filter((r) => r.type === type) }); } catch (e) { fail(e); setHist(null); } };
  const row = (r: any) => {
    const doc = r.document;
    return (
      <tr key={r.key} data-doc={r.key} className={r.enabled ? '' : 'opacity-60'}>
        <td className="td"><p className="font-semibold">{r.label}</p><p className="muted text-xs">{r.description}</p></td>
        <td className="td"><Badge tone={!r.enabled ? 'neutral' : r.required ? 'bad' : 'info'} label={!r.enabled ? 'Disabled' : r.required ? 'Mandatory' : 'Optional'} /></td>
        <td className="td"><Badge tone={DOC_TONE[r.status]} label={DOC_LABEL[r.status]} />{doc?.remarks && r.status === 'rejected' && <p className="mt-1 text-xs text-rose-600 italic">Reason: {doc.remarks}</p>}</td>
        <td className="td text-xs">{doc ? <>{doc.file_name}<br /><span className="muted">{fmtDateTime(doc.uploaded_at)}</span></> : '—'}</td>
        <td className="td text-xs">{doc?.verified_by ? <>{doc.verified_by}<br /><span className="muted">{fmtDateTime(doc.verified_at)}</span></> : '—'}</td>
        <td className="td"><div className="flex flex-wrap justify-end gap-1.5">
          {doc && <Button size="sm" variant="ghost" icon={Eye} title="Preview" onClick={() => openFile(`/documents/${doc.id}/file`).catch(fail)}>View</Button>}
          {doc && <Button size="sm" variant="ghost" icon={Download} title="Download" onClick={() => downloadFile(`/documents/${doc.id}/file`, doc.file_name).catch(fail)} />}
          {canVerify && doc && doc.status !== 'verified' && <Button size="sm" variant="soft" icon={ShieldCheck} loading={busy} onClick={() => act(() => api.post(`/documents/${doc.id}/verify`, { status: 'verified' }), `${r.label} verified.`)}>Verify</Button>}
          {canVerify && doc && doc.status !== 'rejected' && <Button size="sm" variant="softDanger" icon={XCircle} onClick={() => setRej({ id: doc.id, label: r.label, remarks: '' })}>Reject</Button>}
          {canUpload && (!doc || doc.status === 'rejected' || doc.status === 'submitted') && <Button size="sm" variant="secondary" icon={doc ? RotateCcw : FileUp} onClick={() => setUp({ type: r.key, label: r.label, doc_number: '', ifsc: '', bank_name: '', file: null })}>{doc ? 'Re-upload' : 'Upload'}</Button>}
          <Button size="sm" variant="ghost" icon={History} title="Document history" onClick={() => showHist(r.key, r.label)} />
        </div></td>
      </tr>
    );
  };
  return (
    <>
      <Card className="overflow-hidden" data-testid="stage03">
        <CardHeader icon={FileCheck2} title="Stage 03 – Onboarding Documents"
          subtitle="Requirements come from the Onboarding Document Rules. Every enabled mandatory document must be uploaded to complete this stage; optional and disabled documents never block it."
          actions={<div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" icon={Settings2} onClick={openRules}>Document Rules</Button>
            {canStage && <Button size="sm" icon={BadgeCheck} loading={busy} disabled={!s03.can_complete} title={s03.can_complete ? 'Record Stage 03 as complete' : `${s03.missing.length} mandatory document(s) missing`}
              onClick={() => act(async () => set(await api.post(`/onboarding/${id}/documents/complete`)), 'Stage 03 completed.')}>{s03.completed ? 'Stage 03 completed' : 'Complete Stage 03'}</Button>}</div>} />
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-3 text-sm dark:border-slate-800">
          <Badge tone="bad" label={`${ds.counts.mandatory} Mandatory`} /><Badge tone="info" label={`${ds.counts.optional} Optional`} />{ds.counts.disabled > 0 && <Badge tone="neutral" label={`${ds.counts.disabled} Disabled`} />}
          <span className="font-semibold">{ds.uploaded}/{ds.mandatory_total} mandatory uploaded · {ds.verified}/{ds.mandatory_total} verified</span>
          {s03.recorded && <span className="muted text-xs">Stage 03 recorded by {s03.recorded.by} · {fmtDateTime(s03.recorded.at)}</span>}
        </div>
        {ds.missing.length > 0 ? (
          <div className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="missing-docs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /><span><b>{ds.missing.length} mandatory document(s) missing:</b> {ds.missing.map((m: any) => `${m.label}${m.status === 'rejected' ? ' (rejected — upload again)' : ''}`).join(', ')}. Stage 03 cannot be completed until they are uploaded.</span>
          </div>
        ) : <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-5 py-2.5 text-sm font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle2 className="size-4" />Every mandatory document is uploaded.{ds.unverified.length > 0 && ` ${ds.unverified.length} still awaiting verification (needed for the final review).`}</div>}
        <Table head={['Document', 'Requirement', 'Status', 'File', 'Verified by', '']}>{ds.rules.map(row)}</Table>
        {ds.other.length > 0 && <div className="border-t border-slate-100 p-4 text-xs dark:border-slate-800"><p className="mb-1 font-bold">Other documents in the vault</p>{ds.other.map((d: any) => <p key={d.id}>{d.label}: <Badge status={d.status} /> <button className="text-emerald-700 underline" onClick={() => openFile(`/documents/${d.id}/file`).catch(fail)}>view</button></p>)}</div>}
      </Card>
      <Modal open={!!up} onClose={() => setUp(null)} size="sm" title={`Upload ${up?.label ?? ''}`} footer={<><Button variant="secondary" onClick={() => setUp(null)}>Cancel</Button><Button loading={busy} icon={Upload} onClick={upload}>Upload</Button></>}>
        {up && <div className="space-y-3">
          {up.type === 'aadhaar' && <Field label="Aadhaar number" required hint="12 digits"><input className="input" inputMode="numeric" maxLength={12} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value.replace(/\D/g, '') })} /></Field>}
          {up.type === 'pan' && <Field label="PAN" required hint="Format ABCDE1234F"><input className="input uppercase" maxLength={10} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value.toUpperCase() })} /></Field>}
          {up.type === 'bank' && <>
            <Field label="IFSC" required><input className="input uppercase" maxLength={11} value={up.ifsc} onChange={(e) => onIfscChange(e.target.value, up.bank_name, (ifsc, bank_name) => setUp({ ...up, ifsc, bank_name }))} /></Field>
            <Field label="Bank name" required><BankNameInput required value={up.bank_name} ifsc={up.ifsc} onChange={(v) => setUp({ ...up, bank_name: v })} /></Field>
            <Field label="Account number" required hint="9 to 18 digits"><input className="input" inputMode="numeric" value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value.replace(/\D/g, '') })} /></Field>
          </>}
          <Field label="File (PDF / PNG / JPEG, max 3 MB)" required><input type="file" accept="application/pdf,image/png,image/jpeg" className="input" onChange={(e) => setUp({ ...up, file: e.target.files?.[0] ?? null })} /></Field>
          <p className="muted text-xs">A re-upload keeps the earlier version and its verification record in the document history.</p>
        </div>}
      </Modal>
      <Modal open={!!rej} onClose={() => setRej(null)} size="sm" title={`Reject ${rej?.label ?? ''}`} footer={<><Button variant="secondary" onClick={() => setRej(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => act(() => api.post(`/documents/${rej!.id}/verify`, { status: 'rejected', remarks: rej!.remarks }), 'Document rejected.', () => setRej(null))}>Reject</Button></>}>
        <Field label="Rejection reason (shown to the employee)" required><textarea className="input" rows={3} value={rej?.remarks ?? ''} onChange={(e) => setRej({ ...rej!, remarks: e.target.value })} /></Field>
      </Modal>
      <Modal open={!!hist} onClose={() => setHist(null)} size="lg" title={`Document history · ${hist?.label ?? ''}`} subtitle="Every upload is kept, including replaced and rejected versions">
        {!hist?.rows ? <Spinner /> : !hist.rows.length ? <p className="muted text-sm">Nothing uploaded yet.</p> : (
          <Table head={['Uploaded', 'File', 'Status', 'Verified / rejected by', 'Remarks', 'Version', '']}>
            {hist.rows.map((d) => <tr key={d.id}><td className="td text-xs">{fmtDateTime(d.uploaded_at)}{d.uploaded_by_name && <span className="muted block">{d.uploaded_by_name}</span>}</td><td className="td text-xs">{d.file_name}</td><td className="td"><Badge status={d.status} /></td>
              <td className="td text-xs">{d.verified_by ? `${d.verified_by} · ${fmtDateTime(d.verified_at)}` : '—'}</td><td className="td text-xs">{d.remarks ?? '—'}</td>
              <td className="td text-xs">{d.archived_at ? <span className="muted">Replaced {fmtDate(d.archived_at)}{d.archived_reason ? ` · ${d.archived_reason}` : ''}</span> : <Badge tone="good" label="Current" />}</td>
              <td className="td"><Button size="sm" variant="ghost" icon={Eye} onClick={() => openFile(`/documents/${d.id}/file`).catch(fail)} /></td></tr>)}
          </Table>)}
      </Modal>
    </>
  );
}

// ───────── 04 Induction ─────────
function InductionTab({ w, id, set }: TabProps) {
  const { can } = useAuth();
  const { employees } = useApp();
  const { toast, fail } = useToast();
  const done = w.onboarding_status === 'completed';
  const canEdit = can('onboarding', 'edit') && !w.is_self && !done;
  const opts = useApi<any>(canEdit ? '/onboarding/options' : null);
  const [add, setAdd] = useState<{ label: string; course_id: string; schedule_date: string; trainer_id: string } | null>(null);
  const [fb, setFb] = useState<{ key: string; label: string; feedback: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = async (key: string, body: any, ok: string) => { setBusy(true); try { set(await api.patch(`/onboarding/${id}/induction/${key}`, body)); toast(ok); } catch (e) { fail(e); } finally { setBusy(false); } };
  const ms: any[] = w.milestones;
  const trainerOpts = [...(opts.data?.trainers ?? []).map((t: any) => ({ id: t.id, name: `${t.name} (LMS trainer)` })), ...employees.filter((e: any) => e.id !== w.employee.id).map((e: any) => ({ id: e.id, name: `${e.name} (${e.code})` }))];
  return (
    <>
      <Card className="overflow-hidden" data-testid="induction">
        <CardHeader icon={GraduationCap} title="Induction" subtitle={`${ms.filter((m) => m.done).length} of ${ms.length} topics completed. Trainers come from the LMS trainer list or the employee directory; LMS courses are assigned in Provisioning & Probation → LMS Training.`}
          actions={canEdit && <Button size="sm" icon={Plus} onClick={() => setAdd({ label: '', course_id: '', schedule_date: '', trainer_id: '' })}>Add topic</Button>} />
        <Table head={['Topic', 'Scheduled', 'Trainer', 'Status', 'Completed', 'Feedback']}>
          {ms.map((m) => (
            <tr key={m.key} data-topic={m.key}>
              <td className="td font-semibold">{m.label}</td>
              <td className="td">{canEdit ? <input type="date" className="input !w-40 !py-1" aria-label={`${m.label} schedule`} value={m.schedule_date ?? ''} onChange={(e) => patch(m.key, { schedule_date: e.target.value }, 'Schedule saved.')} /> : fmtDate(m.schedule_date)}</td>
              <td className="td">{canEdit ? <select className="input !w-52 !py-1" aria-label={`${m.label} trainer`} value={m.trainer_id ?? ''} onChange={(e) => patch(m.key, { trainer_id: e.target.value }, 'Trainer assigned.')}><option value="">Not assigned</option>{!trainerOpts.some((t) => t.id === m.trainer_id) && m.trainer_id && <option value={m.trainer_id}>{m.trainer_name}</option>}{trainerOpts.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select> : m.trainer_name ?? '—'}</td>
              <td className="td">{canEdit ? <label className="flex items-center gap-2 text-xs font-semibold"><input type="checkbox" className="size-4 accent-emerald-600" disabled={busy} checked={!!m.done} onChange={(e) => patch(m.key, { done: e.target.checked }, e.target.checked ? 'Topic completed.' : 'Marked not done.')} />{m.done ? 'Completed' : 'Pending'}</label> : <Badge status={m.done ? 'completed' : 'pending'} />}</td>
              <td className="td text-xs">{m.done ? `${fmtDate(m.at)}${m.by ? ` · ${m.by}` : ''}` : '—'}</td>
              <td className="td text-xs">{m.feedback ? <span title={m.feedback_by ? `${m.feedback_by} · ${fmtDateTime(m.feedback_at)}` : undefined}>“{m.feedback}”</span> : <span className="muted">—</span>}
                {(canEdit || (w.is_self && !done)) && <button className="ml-1 text-emerald-700 underline" onClick={() => setFb({ key: m.key, label: m.label, feedback: m.feedback ?? '' })}>{m.feedback ? 'edit' : 'add'}</button>}</td>
            </tr>))}
        </Table>
      </Card>
      <Modal open={!!add} onClose={() => setAdd(null)} size="sm" title="Add induction topic" footer={<><Button variant="secondary" onClick={() => setAdd(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { set(await api.post(`/onboarding/${id}/induction`, add)); toast('Topic added.'); setAdd(null); } catch (e) { fail(e); } finally { setBusy(false); } }}>Add</Button></>}>
        {add && <div className="space-y-3">
          <Field label="LMS course (optional)"><select className="input" value={add.course_id} onChange={(e) => setAdd({ ...add, course_id: e.target.value })}><option value="">— none —</option>{(opts.data?.courses ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></Field>
          <Field label="Topic" hint="Leave empty to use the course title"><input className="input" value={add.label} onChange={(e) => setAdd({ ...add, label: e.target.value })} placeholder="e.g. Site safety walk-through" /></Field>
          <Field label="Schedule date"><input type="date" className="input" value={add.schedule_date} onChange={(e) => setAdd({ ...add, schedule_date: e.target.value })} /></Field>
          <Field label="Trainer"><select className="input" value={add.trainer_id} onChange={(e) => setAdd({ ...add, trainer_id: e.target.value })}><option value="">Not assigned</option>{trainerOpts.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        </div>}
      </Modal>
      <Modal open={!!fb} onClose={() => setFb(null)} size="sm" title="Induction feedback" subtitle={fb?.label} footer={<><Button variant="secondary" onClick={() => setFb(null)}>Cancel</Button><Button loading={busy} onClick={async () => { await patch(fb!.key, { feedback: fb!.feedback }, 'Feedback saved.'); setFb(null); }}>Save</Button></>}>
        <textarea className="input" rows={4} value={fb?.feedback ?? ''} onChange={(e) => setFb({ ...fb!, feedback: e.target.value })} />
      </Modal>
    </>
  );
}

// ───────── 05 Checklist ─────────
function ChecklistTab({ w, id, set }: TabProps) {
  const { can, user } = useAuth();
  const { employees } = useApp();
  const { toast, fail } = useToast();
  const done = w.onboarding_status === 'completed';
  const canEdit = can('onboarding', 'edit') && !w.is_self && !done;
  const canTemplate = user!.role === 'super_admin' || user!.role === 'hr';
  const [add, setAdd] = useState<{ label: string; responsible_id: string; due_date: string; required: boolean } | null>(null);
  const [tpl, setTpl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items: any[] = w.checklist;
  const req = items.filter((c) => c.required !== false);
  const pct = req.length ? Math.round((req.filter((c) => c.done).length / req.length) * 100) : 100;
  const patch = async (key: string, body: any, ok: string) => { setBusy(true); try { set(await api.patch(`/onboarding/${id}/checklist/${key}`, body)); toast(ok); } catch (e) { fail(e); } finally { setBusy(false); } };
  const openTpl = async () => { try { const t = await api.get<any>('/onboarding/checklist-template'); setTpl(t.items.join('\n')); } catch (e) { fail(e); } };
  return (
    <>
      <Card className="overflow-hidden" data-testid="checklist">
        <CardHeader icon={ListChecks} title="Onboarding checklist" subtitle={`${items.filter((c) => c.done).length} completed · ${items.filter((c) => !c.done).length} pending · required items ${pct}% complete`}
          actions={<div className="flex gap-2">{canTemplate && <Button size="sm" variant="secondary" icon={Settings2} onClick={openTpl}>Manage template</Button>}{canEdit && <Button size="sm" icon={Plus} onClick={() => setAdd({ label: '', responsible_id: '', due_date: '', required: true })}>Add item</Button>}</div>} />
        <div className="px-5 py-3"><Bar value={pct} max={100} /></div>
        <Table head={['', 'Item', 'Required', 'Responsible person', 'Due date', 'Completed']}>
          {items.map((c) => (
            <tr key={c.key} data-item={c.key}>
              <td className="td w-10"><input type="checkbox" aria-label={c.label} className="size-4 accent-emerald-600" disabled={!canEdit || busy} checked={!!c.done} onChange={(e) => patch(c.key, { done: e.target.checked }, e.target.checked ? 'Item completed.' : 'Item reopened.')} /></td>
              <td className={`td font-semibold ${c.done ? 'text-slate-500 line-through' : ''}`}>{c.label}{c.due_date && !c.done && c.due_date < new Date().toISOString().slice(0, 10) && <Badge tone="bad" label="Overdue" />}</td>
              <td className="td">{canEdit ? <select className="input !w-28 !py-1" aria-label={`${c.label} required`} value={c.required === false ? 'no' : 'yes'} onChange={(e) => patch(c.key, { required: e.target.value === 'yes' }, 'Saved.')}><option value="yes">Required</option><option value="no">Optional</option></select> : c.required === false ? 'Optional' : 'Required'}</td>
              <td className="td">{canEdit ? <select className="input !w-52 !py-1" aria-label={`${c.label} responsible`} value={c.responsible_id ?? ''} onChange={(e) => patch(c.key, { responsible_id: e.target.value }, 'Responsible person saved.')}><option value="">Not assigned</option>{employees.map((e: any) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select> : c.responsible ?? '—'}</td>
              <td className="td">{canEdit ? <input type="date" className="input !w-40 !py-1" aria-label={`${c.label} due date`} value={c.due_date ?? ''} onChange={(e) => patch(c.key, { due_date: e.target.value }, 'Due date saved.')} /> : fmtDate(c.due_date)}</td>
              <td className="td text-xs">{c.done ? `${fmtDate(c.at)}${c.by ? ` · ${c.by}` : ''}` : '—'}</td>
            </tr>))}
        </Table>
      </Card>
      <Modal open={!!add} onClose={() => setAdd(null)} size="sm" title="Add checklist item" footer={<><Button variant="secondary" onClick={() => setAdd(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { set(await api.post(`/onboarding/${id}/checklist`, add)); toast('Item added.'); setAdd(null); } catch (e) { fail(e); } finally { setBusy(false); } }}>Add</Button></>}>
        {add && <div className="space-y-3">
          <Field label="Item" required><input className="input" value={add.label} onChange={(e) => setAdd({ ...add, label: e.target.value })} /></Field>
          <Field label="Responsible person"><select className="input" value={add.responsible_id} onChange={(e) => setAdd({ ...add, responsible_id: e.target.value })}><option value="">Not assigned</option>{employees.map((e: any) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
          <Field label="Due date"><input type="date" className="input" value={add.due_date} onChange={(e) => setAdd({ ...add, due_date: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-emerald-600" checked={add.required} onChange={(e) => setAdd({ ...add, required: e.target.checked })} />Required for the final review</label>
        </div>}
      </Modal>
      <Modal open={tpl !== null} onClose={() => setTpl(null)} title="Checklist template for new joiners" subtitle="One item per line. Applies to joiners created from now on; existing checklists are not changed."
        footer={<><Button variant="secondary" onClick={() => setTpl(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { await api.put('/onboarding/checklist-template', { items: (tpl ?? '').split('\n') }); toast('Template saved.'); setTpl(null); } catch (e) { fail(e); } finally { setBusy(false); } }}>Save template</Button></>}>
        <textarea className="input font-mono text-xs" rows={14} value={tpl ?? ''} onChange={(e) => setTpl(e.target.value)} />
      </Modal>
    </>
  );
}

// ───────── 06 Final Review (Stage 06) ─────────
function ReviewTab({ w, id, set }: TabProps) {
  const { can, user } = useAuth();
  const { toast, fail } = useToast();
  const fr = w.onboarding.final_review;
  const done = w.onboarding_status === 'completed';
  const canApprove = can('onboarding', 'approve') && !w.is_self && !done;
  const [dlg, setDlg] = useState<{ action: 'approve' | 'return' | 'reject' | 'reopen'; remarks: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const passed = fr.checks.filter((c: any) => c.ok).length;
  const submit = async () => { setBusy(true); try { set(await api.post(`/onboarding/${id}/final-review`, dlg)); toast(dlg!.action === 'approve' ? 'Onboarding approved and employee activated.' : dlg!.action === 'return' ? 'Returned for correction.' : dlg!.action === 'reject' ? 'Onboarding rejected.' : 'Onboarding reopened.'); setDlg(null); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="overflow-hidden" data-testid="final-review">
          <CardHeader icon={ClipboardList} title="Stage 06 – Final Review" subtitle={`${passed} of ${fr.checks.length} checks passed · ${fr.pending.length} pending. Mandatory documents are re-checked against the current document rules every time.`} />
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {fr.checks.map((c: any) => (
              <li key={c.key} data-check={c.key} className="flex items-start gap-3 px-5 py-3">
                {c.ok ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 size-5 shrink-0 text-rose-500" />}
                <div><p className="text-sm font-bold">{c.label}</p><p className={`text-xs ${c.ok ? 'muted' : 'text-rose-600'}`}>{c.detail}</p></div>
              </li>))}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card className="space-y-3 p-5">
            <Info label="Review status" value={<Badge tone={fr.status === 'approved' ? 'good' : fr.status === 'rejected' ? 'bad' : fr.status === 'returned' ? 'warn' : 'neutral'} label={fr.status === 'pending' ? (fr.ready ? 'Ready for approval' : 'Pending requirements') : fr.status} />} />
            <Info label="Approving HR" value={fr.status === 'approved' ? fr.by : '—'} />
            <Info label="Review date" value={fr.at ? fmtDateTime(fr.at) : '—'} />
            <Info label="Remarks" value={fr.remarks ?? '—'} />
            {canApprove && fr.status !== 'rejected' && <div className="flex flex-wrap gap-2 pt-2">
              <Button icon={BadgeCheck} disabled={!fr.ready} title={fr.ready ? 'Approve onboarding and activate the employee' : `Blocked: ${fr.pending.map((c: any) => c.label).join(', ')}`} onClick={() => setDlg({ action: 'approve', remarks: '' })}>Approve Onboarding</Button>
              <Button variant="secondary" icon={Undo2} onClick={() => setDlg({ action: 'return', remarks: '' })}>Return for Correction</Button>
              <Button variant="softDanger" icon={Ban} onClick={() => setDlg({ action: 'reject', remarks: '' })}>Reject</Button>
            </div>}
            {canApprove && fr.status === 'rejected' && user!.role === 'super_admin' && <Button variant="secondary" icon={RotateCcw} onClick={() => setDlg({ action: 'reopen', remarks: '' })}>Reopen</Button>}
            {!fr.ready && canApprove && <p className="text-xs text-rose-600">Approval is blocked until every check passes.</p>}
            {w.onboarding.activation_required && !done && <p className="muted text-xs">Approval activates the employee: full HRMS access and payroll start then.</p>}
          </Card>
          <Card className="p-5"><p className="mb-2 text-xs font-bold">Review history</p>
            {!(fr.history ?? []).length ? <p className="muted text-xs">No review actions yet.</p> : <ul className="space-y-2 text-xs">{[...fr.history].reverse().map((h: any, i: number) => <li key={i}><b className="capitalize">{h.action}</b> · {h.by} · {fmtDateTime(h.at)}{h.remarks && <p className="muted">“{h.remarks}”</p>}</li>)}</ul>}
          </Card>
        </div>
      </div>
      <Modal open={!!dlg} onClose={() => setDlg(null)} size="sm" title={dlg?.action === 'approve' ? 'Approve onboarding' : dlg?.action === 'return' ? 'Return for correction' : dlg?.action === 'reject' ? 'Reject onboarding' : 'Reopen onboarding'}
        footer={<><Button variant="secondary" onClick={() => setDlg(null)}>Cancel</Button><Button variant={dlg?.action === 'reject' ? 'danger' : 'primary'} loading={busy} onClick={submit}>Confirm</Button></>}>
        {dlg && <Field label="Remarks" required={dlg.action !== 'approve'} hint={dlg.action === 'approve' ? 'Optional' : 'Required; shown to the employee'}><textarea className="input" rows={3} value={dlg.remarks} onChange={(e) => setDlg({ ...dlg, remarks: e.target.value })} /></Field>}
      </Modal>
    </>
  );
}

function CompletedTab({ tick, onOpen }: { tick: number; onOpen: (id: string) => void }) {
  const c = useApi<any>('/onboarding/overview', { scope: 'completed' }, [tick]);
  return (
    <Card className="overflow-hidden"><CardHeader icon={CheckCircle2} title="Completed onboarding" subtitle="Approved and activated employees, most recent first" />
      {c.loading && !c.data ? <Spinner /> : c.error ? <ErrorBox message={c.error} /> : !c.data.rows.length ? <Empty title="No completed onboarding yet" /> : (
        <Table head={['Employee', 'Joined', 'Department', 'Completed on', 'Approved by', '']}>
          {c.data.rows.map((r: any) => <tr key={r.employee.id}><td className="td"><p className="font-bold">{r.employee.name}</p><p className="muted text-xs">{r.employee.code} · {r.employee.designation}</p></td>
            <td className="td">{fmtDate(r.employee.doj)}</td><td className="td">{r.employee.department ?? '—'}</td><td className="td">{fmtDateTime(r.completed_at)}</td><td className="td">{r.approved_by ?? r.completed_by ?? '—'}</td>
            <td className="td text-right"><Button size="sm" variant="ghost" icon={Eye} onClick={() => onOpen(r.employee.id)}>Open</Button></td></tr>)}
        </Table>)}
    </Card>
  );
}

function CandidatePicker({ open, onClose, onStart }: { open: boolean; onClose: () => void; onStart: (registrationId: string) => void; userRole: string }) {
  const { fail } = useToast();
  const [list, setList] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!open) return; setList(null); api.get<any>('/candidates').then((r) => { const rows = Array.isArray(r) ? r : r.rows ?? r.items ?? []; setList(rows.filter((c: any) => c.status === 'hired' && !c.data?.employee_id)); }, (e) => { fail(e); onClose(); }); }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Register a hired candidate" subtitle="Only what the candidate record holds is copied; you complete the rest in the four steps">
      {!list ? <Spinner /> : !list.length ? <Empty title="No hired candidates waiting" hint="A candidate appears here once hired in Recruitment & ATS and not yet an employee." /> : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">{list.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-3 py-2.5"><div><p className="font-semibold">{c.data.name}</p><p className="muted text-xs">{c.data.offer?.joining_date ? `Joining ${fmtDate(c.data.offer.joining_date)}` : 'No joining date in the offer'}</p></div>
            <Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { const r = await api.post<any>('/onboarding/registrations', { candidate_id: c.id }); onStart(r.id); } catch (e) { fail(e); } finally { setBusy(false); } }}>Start registration</Button></li>))}</ul>)}
    </Modal>
  );
}

// ───────── Four-step registration ─────────
const STEPS = ['Personal & Contact', 'Role & Department', 'Bank & Statutory', 'Compensation'];
function RegistrationWizard({ id, onClose, onCreated }: { id: string; onClose: () => void; onCreated: (employeeId: string) => void }) {
  const { branches, employees } = useApp();
  const { toast, fail } = useToast();
  const [reg, setReg] = useState<any>(null);
  const [d, setD] = useState<any>(null);
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [showErr, setShowErr] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<any>(null);
  const [cam, setCam] = useState(false);
  const opts = useApi<any>('/onboarding/options');
  const load = (r: any) => { setReg(r); setD(JSON.parse(JSON.stringify(r.data))); };
  useEffect(() => {
    (async () => { try { const r = id === 'new' ? await api.post('/onboarding/registrations', {}) : await api.get(`/onboarding/registrations/${id}`); load(r); setStep(Math.min(4, r.step || 1)); } catch (e) { fail(e); onClose(); } })();
  }, [id]);
  if (!reg || !d) return <Modal open onClose={onClose} title="Register new joiner"><Spinner /></Modal>;
  const sec = ['personal', 'role', 'bank', 'compensation'][step - 1];
  const v = (k: string) => d[sec]?.[k] ?? '';
  const setV = (k: string, val: any) => setD((cur: any) => ({ ...cur, [sec]: { ...cur[sec], [k]: val } }));
  const bind = (k: string) => ({ value: v(k), onChange: (e: any) => setV(k, e.target.value) });
  const save = async (nextStep = step) => { const r = await api.put(`/onboarding/registrations/${reg.id}`, { step: nextStep, data: d }); load(r); return r; };
  const go = async (to: number) => {
    setBusy(true);
    try {
      const r = await save(Math.max(to, reg.step));
      if (to > step && r.errors[step].length) { setShowErr(true); toast(`Step ${step} has ${r.errors[step].length} problem(s) to fix.`, 'err'); return; }
      setShowErr(false); setStep(to);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const submit = async () => {
    setBusy(true);
    try {
      const r = await save(4);
      const bad = [1, 2, 3, 4].filter((s) => r.errors[s].length);
      if (bad.length) { setStep(bad[0]); setShowErr(true); setConfirm(false); toast(`Fix step ${bad[0]} before submitting.`, 'err'); return; }
      const out = await api.post<any>(`/onboarding/registrations/${reg.id}/submit`);
      if (out.photo) { try { await api.put(`/employees/${out.employee_id}/photo`, { data: out.photo, source: 'upload' }); } catch (e) { toast('Employee created, but the photograph could not be saved: ' + (e as Error).message, 'err'); } }
      setConfirm(false); setDone(out);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const errs: string[] = reg.errors?.[step] ?? [];
  const salary = reg.salary;
  if (done) return (
    <Modal open onClose={() => onCreated(done.employee_id)} title="Employee created" footer={<Button onClick={() => onCreated(done.employee_id)}>Continue to documents</Button>}>
      <div className="space-y-3 text-sm" data-testid="registration-done">
        <p className="flex items-center gap-2 font-semibold text-emerald-700"><CheckCircle2 className="size-5" />{done.already_created ? 'This registration had already created the employee — no second record was made.' : 'Employee record created.'}</p>
        <Info label="Employee ID" value={<span className="font-mono text-lg font-extrabold">{done.employee_code}</span>} />
        {done.temp_password && <Info label="Temporary password (shown once)" value={<span className="font-mono">{done.temp_password}</span>} />}
        <p className="muted text-xs">{done.message} Next: collect documents (Stage 03), induction, checklist and the final review.</p>
      </div>
    </Modal>
  );
  return (
    <Modal open onClose={onClose} size="xl" title="Register new joiner" subtitle={`Draft saved ${fmtDateTime(reg.updated_at)} · resume any time from 01 New Joiners`}
      footer={<div className="flex w-full flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" icon={XCircle} onClick={async () => { if (!window.confirm('Discard this draft? It will not create an employee.')) return; try { await api.post(`/onboarding/registrations/${reg.id}/discard`); toast('Draft discarded.'); onClose(); } catch (e) { fail(e); } }}>Discard draft</Button>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon={Save} loading={busy} onClick={async () => { setBusy(true); try { await save(); toast('Draft saved.'); } catch (e) { fail(e); } finally { setBusy(false); } }}>Save draft</Button>
          {step > 1 && <Button variant="secondary" icon={ChevronLeft} disabled={busy} onClick={() => go(step - 1)}>Previous</Button>}
          {step < 4 ? <Button icon={ChevronRight} loading={busy} onClick={() => go(step + 1)}>Next</Button> : <Button icon={Send} loading={busy} onClick={async () => { setBusy(true); try { const r = await save(4); const bad = [1, 2, 3, 4].filter((s) => r.errors[s].length); if (bad.length) { setStep(bad[0]); setShowErr(true); toast(`Fix step ${bad[0]} before submitting.`, 'err'); } else setConfirm(true); } catch (e) { fail(e); } finally { setBusy(false); } }}>Validate & submit</Button>}
        </div>
      </div>}>
      <ol className="mb-4 grid grid-cols-4 gap-2" data-testid="wizard-steps">{STEPS.map((s, i) => (
        <li key={s} className={`rounded-xl border px-3 py-2 text-xs font-semibold ${step === i + 1 ? 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'border-slate-200 dark:border-slate-800'}`}>
          <span className="flex items-center gap-1.5">{reg.errors[i + 1]?.length === 0 ? <CheckCircle2 className="size-4 text-emerald-600" /> : <Circle className="size-4 text-slate-300" />}Step {i + 1}</span>{s}</li>))}</ol>
      {showErr && errs.length > 0 && <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200" data-testid="step-errors"><p className="font-bold">Fix these to continue:</p><ul className="ml-4 list-disc">{errs.map((e) => <li key={e}>{e}</li>)}</ul></div>}

      {step === 1 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center gap-4 sm:col-span-2">
            {d.personal.photo ? <img src={d.personal.photo} alt="Joiner" className="size-20 rounded-2xl object-cover" /> : <div className="grid size-20 place-items-center rounded-2xl bg-slate-100 text-xs text-slate-500 dark:bg-slate-800">No photo</div>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" icon={Camera} onClick={() => setCam(true)}>Camera</Button>
              <label className="btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold dark:border-slate-700"><Upload className="size-3.5" />Upload image<input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={async (e) => { const file = e.target.files?.[0]; if (file) setD({ ...d, personal: { ...d.personal, photo: await shrink(await fileToDataUrl(file)), photo_source: 'upload' } }); }} /></label>
              {d.personal.photo && <Button size="sm" variant="ghost" onClick={() => setD({ ...d, personal: { ...d.personal, photo: null, photo_source: null } })}>Remove</Button>}
            </div>
            <p className="muted max-w-xs text-[11px]">Saved as the profile photo when the employee is created. Face registration is not available in this HRMS (no face-recognition service is configured).</p>
          </div>
          <Field label="Employee full name" required><input className="input" {...bind('name')} /></Field>
          <Field label="Date of birth" required><input type="date" className="input" {...bind('dob')} /></Field>
          <Field label="Gender"><select className="input" {...bind('gender')}><option value="">Prefer not to say</option>{['Female', 'Male', 'Other'].map((g) => <option key={g}>{g}</option>)}</select></Field>
          <Field label="Personal email" required><input type="email" className="input" {...bind('personal_email')} /></Field>
          <Field label="Phone number" required hint="10-digit mobile"><input className="input" inputMode="numeric" maxLength={10} {...bind('phone')} /></Field>
          <Field label="Emergency contact name" required><input className="input" {...bind('emergency_name')} /></Field>
          <Field label="Relationship"><input className="input" {...bind('emergency_relation')} /></Field>
          <Field label="Emergency contact phone" required><input className="input" inputMode="numeric" maxLength={10} {...bind('emergency_phone')} /></Field>
          <Field label="Current address" required className="sm:col-span-2"><textarea className="input" rows={2} {...bind('current_address')} /></Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" className="size-4 accent-emerald-600" checked={!!d.personal.same_address} onChange={(e) => setV('same_address', e.target.checked)} />Permanent address is the same as the current address</label>
          {!d.personal.same_address && <Field label="Permanent address" required className="sm:col-span-2"><textarea className="input" rows={2} {...bind('permanent_address')} /></Field>}
          <Field label="Identity document (optional)" hint="Aadhaar and PAN are entered in step 3"><select className="input" {...bind('id_type')}><option value="">— none —</option>{(opts.data?.id_types ?? []).map((t: string) => <option key={t}>{t}</option>)}</select></Field>
          {d.personal.id_type && <Field label="Identity document number" required><input className="input" {...bind('id_number')} /></Field>}
        </div>
      )}
      {step === 2 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Employee ID" hint="Generated on submit using the existing EMP series"><input className="input" readOnly disabled value={opts.data ? `${opts.data.next_code} (next available)` : '…'} /></Field>
          <Field label="Official email (HRMS login)" required><input type="email" className="input" {...bind('email')} /></Field>
          <Field label="Department" required><select className="input" {...bind('department')}><option value="">Select…</option>{(opts.data?.departments ?? []).map((x: string) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Designation" required><select className="input" {...bind('designation')}><option value="">Select…</option>{(opts.data?.designations ?? []).map((x: string) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Branch" required><select className="input" {...bind('branch_id')}><option value="">Select…</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          <Field label="Reporting manager" required><select className="input" {...bind('manager_id')}><option value="">Select…</option>{employees.map((e: any) => <option key={e.id} value={e.id}>{e.name} ({e.code}){e.designation ? ` · ${e.designation}` : ''}</option>)}</select></Field>
          <Field label="Employment type" required><select className="input" {...bind('employment_type')}>{(opts.data?.employment_types ?? ['Full-time']).map((x: string) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Employment category" required><select className="input" {...bind('employment_category')}><option value="">Select…</option>{(opts.data?.employment_categories ?? []).map((x: string) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Joining date" required><input type="date" className="input" {...bind('doj')} /></Field>
          <Field label="Probation duration (months)" required hint="0–12"><input type="number" min={0} max={12} className="input" value={v('probation_months')} onChange={(e) => setV('probation_months', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Shift"><select className="input" {...bind('shift_id')}><option value="">Branch default</option>{(opts.data?.shifts ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.name} ({s.start_time}–{s.end_time})</option>)}</select></Field>
        </div>
      )}
      {step === 3 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <p className="muted text-xs sm:col-span-2"><Lock className="mr-1 inline size-3" />Bank and statutory details are visible only to HR, Finance and the Super Administrator.</p>
          <Field label="IFSC" required><input className="input uppercase" maxLength={11} value={v('ifsc')} onChange={(e) => onIfscChange(e.target.value, v('bank_name'), (ifsc, bank_name) => setD({ ...d, bank: { ...d.bank, ifsc, bank_name } }))} /></Field>
          <Field label="Bank name" required><BankNameInput required value={v('bank_name')} ifsc={v('ifsc')} onChange={(x) => setV('bank_name', x)} /></Field>
          <Field label="Account holder name" required><input className="input" {...bind('account_holder')} /></Field>
          <Field label="Account number" required hint="9–18 digits"><input className="input" inputMode="numeric" {...bind('bank_account')} /></Field>
          <Field label="PAN" required><input className="input uppercase" maxLength={10} value={v('pan')} onChange={(e) => setV('pan', e.target.value.toUpperCase())} /></Field>
          <Field label="Aadhaar" required><input className="input" inputMode="numeric" maxLength={12} {...bind('aadhaar')} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-emerald-600" checked={!!d.bank.pf_applicable} onChange={(e) => setV('pf_applicable', e.target.checked)} />PF applicable</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-emerald-600" checked={!!d.bank.esi_applicable} onChange={(e) => setV('esi_applicable', e.target.checked)} />ESIC applicable</label>
          <Field label="UAN" hint="12 digits"><input className="input" inputMode="numeric" maxLength={12} {...bind('uan')} /></Field>
          <Field label="PF number"><input className="input" {...bind('pf_number')} /></Field>
          <Field label="ESIC number" hint="10 or 17 digits"><input className="input" inputMode="numeric" maxLength={17} {...bind('esi_no')} /></Field>
          <Field label="Other statutory information"><input className="input" placeholder="e.g. professional tax state, LWF" {...bind('other')} /></Field>
        </div>
      )}
      {step === 4 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Annual CTC (₹)" required><input type="number" min={0} className="input" value={v('ctc_annual')} onChange={(e) => setV('ctc_annual', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Monthly gross (₹)" required><input type="number" min={0} className="input" value={v('monthly_gross')} onChange={(e) => setV('monthly_gross', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Salary structure" required><select className="input" value={v('structure') || 'standard'} onChange={(e) => setV('structure', e.target.value)}><option value="standard">Standard (system payroll rules)</option><option value="custom">Custom components</option></select></Field>
          <Field label="Effective date" required><input type="date" className="input" {...bind('effective_date')} /></Field>
          {v('structure') === 'custom' && <div className="grid gap-3 sm:col-span-2 sm:grid-cols-5">{['basic', 'hra', 'conveyance', 'medical', 'special'].map((k) => (
            <Field key={k} label={k === 'hra' ? 'HRA' : k[0].toUpperCase() + k.slice(1)}><input type="number" min={0} className="input" value={d.compensation.components?.[k] ?? ''} onChange={(e) => setD({ ...d, compensation: { ...d.compensation, components: { ...(d.compensation.components ?? {}), [k]: e.target.value === '' ? null : Number(e.target.value) } } })} /></Field>))}</div>}
          <AmountRows label="Other salary components" rows={d.compensation.other_components ?? []} onChange={(rows) => setV('other_components', rows)} disabled={v('structure') !== 'custom'} hint={v('structure') !== 'custom' ? 'Available with a custom structure' : undefined} />
          <AmountRows label="Applicable deductions" rows={d.compensation.deductions ?? []} onChange={(rows) => setV('deductions', rows)} hint="e.g. canteen, uniform. Statutory deductions are computed by payroll." />
          <Card className="p-4 sm:col-span-2">
            <div className="mb-2 flex items-center justify-between"><p className="text-sm font-bold">Monthly structure</p><Button size="sm" variant="secondary" loading={busy} onClick={async () => { setBusy(true); try { await save(4); } catch (e) { fail(e); } finally { setBusy(false); } }}>Recalculate</Button></div>
            {salary && Number(d.compensation.monthly_gross) === Number(reg.data.compensation?.monthly_gross) ? (
              <div className="grid gap-2 text-xs sm:grid-cols-3">
                {Object.entries(salary.components ?? {}).map(([k, val]) => <Info key={k} label={k === 'hra' ? 'HRA' : k} value={fmtMoney(Number(val) || 0)} />)}
                <Info label="Total earnings" value={<b>{fmtMoney(salary.total_earnings)}</b>} /><Info label="Entered deductions" value={fmtMoney(salary.total_deductions)} />
                <p className="muted sm:col-span-3">{salary.note}</p>
              </div>) : <p className="muted text-xs">Click Recalculate to compute the structure with the configured payroll rules.</p>}
          </Card>
        </div>
      )}
      <Modal open={confirm} onClose={() => setConfirm(false)} size="sm" title="Create the employee?" footer={<><Button variant="secondary" onClick={() => setConfirm(false)}>Back</Button><Button icon={UserPlus} loading={busy} onClick={submit}>Create employee</Button></>}>
        <p className="text-sm">All four steps are valid. This creates <b>{d.personal.name}</b> as an employee with the next EMP code. Submitting twice never creates a second record.</p>
        <p className="muted mt-2 text-xs">Until HR approves the final review, the login opens only the joiner’s own onboarding and payroll leaves them out.</p>
      </Modal>
      {cam && <InlineCamera onClose={() => setCam(false)} onShot={(data) => { setD({ ...d, personal: { ...d.personal, photo: data, photo_source: 'camera' } }); setCam(false); }} />}
    </Modal>
  );
}

function AmountRows({ label, rows, onChange, disabled, hint }: { label: string; rows: any[]; onChange: (r: any[]) => void; disabled?: boolean; hint?: string }) {
  return (
    <div className="sm:col-span-1"><p className="label">{label}</p>{hint && <p className="muted mb-1 text-[11px]">{hint}</p>}
      {rows.map((r, i) => <div key={i} className="mb-1 flex gap-1"><input className="input" disabled={disabled} placeholder="Name" value={r.name ?? ''} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
        <input type="number" min={0} className="input !w-28" disabled={disabled} placeholder="₹" value={r.amount ?? ''} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value === '' ? '' : Number(e.target.value) } : x)))} />
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(rows.filter((_, j) => j !== i))}>×</Button></div>)}
      <Button size="sm" variant="ghost" icon={Plus} disabled={disabled || rows.length >= 10} onClick={() => onChange([...rows, { name: '', amount: '' }])}>Add</Button>
    </div>
  );
}

/** Resize an image data URL so the longest side is at most 720 px (keeps drafts small). */
async function shrink(dataUrl: string, max = 720): Promise<string> {
  const img = new Image(); img.src = dataUrl; await img.decode().catch(() => {});
  const k = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max));
  const c = document.createElement('canvas'); c.width = Math.round((img.naturalWidth || max) * k); c.height = Math.round((img.naturalHeight || max) * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
function InlineCamera({ onClose, onShot }: { onClose: () => void; onShot: (data: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    (async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('The camera needs a secure (https) page and a browser with camera support. Use “Upload image” instead.');
        stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
        if (video.current) { video.current.srcObject = stream.current; await video.current.play().catch(() => {}); }
      } catch (e) { setErr((e as Error).message || 'Camera permission was denied or no camera is available. Use “Upload image” instead.'); }
    })();
    return () => stream.current?.getTracks().forEach((t) => t.stop());
  }, []);
  const shoot = async () => {
    const vd = video.current!; const c = document.createElement('canvas'); c.width = vd.videoWidth; c.height = vd.videoHeight; c.getContext('2d')!.drawImage(vd, 0, 0);
    onShot(await shrink(c.toDataURL('image/jpeg', 0.9)));
  };
  return (
    <Modal open onClose={onClose} size="sm" title="Take photograph" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Camera} disabled={!!err} onClick={shoot}>Capture</Button></>}>
      {err ? <p className="text-sm text-rose-600">{err}</p> : <video ref={video} playsInline muted className="w-full rounded-xl bg-black" />}
    </Modal>
  );
}
