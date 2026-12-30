// Recruitment & Applicant Tracking: dashboard, Kanban pipeline (drag and drop), candidate table, candidate profile with interviews,
// offers and résumé, job openings, AI résumé parsing (HR verifies every field) and hand-over to onboarding.
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Briefcase, Users, UserPlus, CalendarClock, FileSignature, Trophy, Plus, Sparkles, Eye, XCircle, Upload, FileText, CheckCircle2, Search, Pencil, LayoutGrid, Table2 } from 'lucide-react';
import { api, openFile, fileToDataUrl } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr, titleCase, todayIST } from '../lib/format.ts';
import { COLLECTION_MAP } from '../../shared/collections.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table, Tabs } from '../components/ui.tsx';
import { FieldInput } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';

const STAGES: [string, string][] = [['applied', 'Applied'], ['screening', 'Screening'], ['technical', 'Technical Round'], ['hr_interview', 'HR Interview'], ['offered', 'Offered'], ['hired', 'Hired']];
const stageOf = (s: string | null) => (s === 'interview' ? 'technical' : s ?? 'applied');
const ROUND_LABEL: Record<string, string> = { screening: 'Screening', technical: 'Technical Round', hr: 'HR Interview' };
const norm = (s?: string) => [...new Set(String(s ?? '').toLowerCase().split(/[,;\n/]+/).map((x) => x.trim()).filter(Boolean))];
export function skillMatch(cand?: string, job?: string): number | null {
  const need = norm(job); if (!need.length) return null; const have = norm(cand);
  return Math.round((need.filter((n) => have.some((h) => h === n || h.includes(n) || n.includes(h))).length / need.length) * 100);
}
const CAND_FIELDS = COLLECTION_MAP['candidates'].fields;
const JOB_FIELDS = COLLECTION_MAP['job-openings'].fields;

export default function Recruitment() {
  const { can, user } = useAuth();
  const { branches, branch } = useApp();
  const { toast, fail } = useToast();
  const summary = useApi<any>('/recruitment/summary');
  const cands = useApi<Rec[]>('/candidates');
  const jobs = useApi<Rec[]>('/job-openings');
  const [tab, setTab] = useState<'pipeline' | 'table' | 'jobs'>('pipeline');
  const [q, setQ] = useState(''); const [jobF, setJobF] = useState(''); const [stF, setStF] = useState('');
  const [view, setView] = useState<string | null>(null);
  const [form, setForm] = useState<{ id?: string; data: Record<string, any>; branch_id: string; parsed?: boolean } | null>(null);
  const [jobForm, setJobForm] = useState<{ id?: string; data: Record<string, any>; branch_id: string } | null>(null);
  const [offer, setOffer] = useState<{ rec: Rec; salary: string; offer_date: string; joining_date: string; remarks: string; thenStage?: boolean } | null>(null);
  const [reject, setReject] = useState<{ rec: Rec; remarks: string } | null>(null);
  const [parse, setParse] = useState<{ text: string; file: string; name: string; busy: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const drag = useRef<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const edit = can('recruitment', 'edit'), hrLike = user!.role === 'super_admin' || user!.role === 'hr';
  const reload = () => { cands.reload(); summary.reload(); jobs.reload(); };
  const jobOf = (id?: string) => jobs.data?.find((j) => j.id === id);
  const list = useMemo(() => (cands.data ?? []).filter((c) => {
    if (q && !`${c.data.name} ${c.data.email ?? ''} ${c.data.phone ?? ''} ${c.data.skills ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (jobF && c.data.job_id !== jobF) return false;
    if (stF && stageOf(c.status) !== stF) return false;
    return true;
  }), [cands.data, q, jobF, stF]);

  const move = async (rec: Rec, to: string) => {
    if (stageOf(rec.status) === to) return;
    if (to === 'offered' && !rec.data.offer) { setOffer({ rec, salary: String(rec.data.expected_ctc ?? ''), offer_date: todayIST(), joining_date: '', remarks: '' }); return; }
    try { await api.post(`/recruitment/candidates/${rec.id}/move`, { to }); toast(`${rec.data.name} moved to ${STAGES.find((s) => s[0] === to)![1]}`); reload(); } catch (e) { fail(e); }
  };
  const saveCand = async () => {
    setBusy(true);
    try {
      const data = Object.fromEntries(Object.entries(form!.data).filter(([, v]) => v !== '' && v !== undefined));
      if (form!.id) await api.patch(`/candidates/${form!.id}`, { data }); else await api.post('/candidates', { data, branch_id: form!.branch_id || undefined });
      toast(form!.id ? 'Candidate updated' : 'Candidate added'); setForm(null); reload();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const saveJob = async () => {
    setBusy(true);
    try {
      const data = Object.fromEntries(Object.entries(jobForm!.data).filter(([, v]) => v !== '' && v !== undefined));
      if (jobForm!.id) await api.patch(`/job-openings/${jobForm!.id}`, { data, branch_id: jobForm!.branch_id || null }); else await api.post('/job-openings', { data, branch_id: jobForm!.branch_id || undefined });
      toast(jobForm!.id ? 'Job opening updated' : 'Job opening created'); setJobForm(null); reload();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const runParse = async () => {
    setParse({ ...parse!, busy: true });
    try {
      const r = await api.post('/recruitment/parse-cv', parse!.text ? { text: parse!.text } : { file: parse!.file });
      const data: Record<string, any> = {};
      for (const k of ['name', 'email', 'phone', 'skills', 'education', 'work_experience', 'previous_companies', 'current_designation', 'qualifications']) if (r[k]) data[k] = r[k];
      if (r.experience_years !== null && r.experience_years !== undefined) data.experience_years = r.experience_years;
      setParse(null); setForm({ data: { source: 'Job Portal', ...data }, branch_id: branch !== 'all' ? branch : '', parsed: true });
      toast('Résumé read. Check every field before saving.');
    } catch (e) { fail(e); setParse({ ...parse!, busy: false }); }
  };
  const transition = async (rec: Rec, action: string, remarks?: string) => {
    try { await api.post(`/candidates/${rec.id}/transition`, { action, remarks, data: { remarks } }); toast('Updated'); reload(); return true; } catch (e) { fail(e); return false; }
  };
  const s = summary.data;

  return (
    <>
      <PageHeader title="Recruitment & ATS" icon={Briefcase} subtitle="Job openings, candidate pipeline, interviews, offers and hand-over to onboarding."
        actions={can('recruitment', 'create') && <>
          <Button variant="secondary" icon={Sparkles} onClick={() => setParse({ text: '', file: '', name: '', busy: false })}>Parse CV with AI</Button>
          <Button icon={Plus} onClick={() => setForm({ data: { source: 'Walk-in' }, branch_id: branch !== 'all' ? branch : '' })}>Add Candidate</Button></>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-3 xl:grid-cols-5">
        <Stat label="Total Candidates" value={s?.total ?? '—'} icon={Users} tone="sky" />
        <Stat label="New Applications" value={s?.new_applications ?? '—'} icon={UserPlus} tone="violet" onClick={() => { setTab('table'); setStF('applied'); }} />
        <Stat label="Interviews Today" value={s?.interviews_today ?? '—'} icon={CalendarClock} tone="amber" hint={s?.today?.slice(0, 2).map((i: any) => i.name).join(', ') || 'None scheduled'} />
        <Stat label="Offers Pending" value={s?.offers_pending ?? '—'} icon={FileSignature} tone="rose" onClick={() => { setTab('table'); setStF('offered'); }} />
        <Stat label="Hired This Month" value={s?.hired_this_month ?? '—'} icon={Trophy} tone="emerald" />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'pipeline', label: 'Candidate Pipeline' }, { key: 'table', label: 'Candidates Table', count: cands.data?.length }, { key: 'jobs', label: 'Job Openings', count: jobs.data?.length }]} />
      {tab !== 'jobs' && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" /><input aria-label="Search candidates" className="input !pl-9" placeholder="Search name, email, phone or skill" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <select aria-label="Job opening" className="input !w-auto" value={jobF} onChange={(e) => setJobF(e.target.value)}><option value="">All job openings</option>{(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.data.title}</option>)}</select>
          {tab === 'table' && <select aria-label="Stage" className="input !w-auto" value={stF} onChange={(e) => setStF(e.target.value)}><option value="">All stages</option>{[...STAGES, ['rejected', 'Rejected']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
          <Button variant="ghost" size="sm" icon={tab === 'pipeline' ? Table2 : LayoutGrid} onClick={() => setTab(tab === 'pipeline' ? 'table' : 'pipeline')}>{tab === 'pipeline' ? 'Table view' : 'Kanban view'}</Button>
        </div>
      )}
      {cands.error ? <ErrorBox message={cands.error} /> : !cands.data && tab !== 'jobs' ? <Spinner /> : tab === 'pipeline' ? (
        <div className="grid gap-3 overflow-x-auto pb-2 md:grid-cols-3 xl:grid-cols-6" aria-label="Candidate pipeline">
          {STAGES.map(([k, label]) => {
            const items = list.filter((c) => stageOf(c.status) === k);
            return (
              <section key={k} aria-label={label} data-stage={k} onDragOver={(e) => { if (edit) { e.preventDefault(); setOver(k); } }} onDragLeave={() => setOver(null)}
                onDrop={(e) => { e.preventDefault(); setOver(null); const rec = cands.data?.find((c) => c.id === drag.current); drag.current = null; if (rec) move(rec, k); }}
                className={`flex min-h-64 min-w-56 flex-col rounded-2xl border bg-slate-50 p-2 transition dark:bg-slate-900/60 ${over === k ? 'border-emerald-500 ring-2 ring-emerald-500/30' : 'border-slate-200 dark:border-slate-800'}`}>
                <header className="mb-2 flex items-center justify-between px-1.5 pt-1"><h3 className="text-sm font-bold">{label}</h3><span className="rounded-full bg-white px-2 text-xs font-bold shadow-sm dark:bg-slate-800">{items.length}</span></header>
                <div className="flex flex-1 flex-col gap-2">
                  {items.map((c) => { const j = jobOf(c.data.job_id); const m = skillMatch(c.data.skills, j?.data.skills); return (
                    <article key={c.id} draggable={edit && c.status !== 'hired'} onDragStart={() => { drag.current = c.id; }} data-candidate={c.data.name}
                      className="cursor-grab rounded-xl border border-slate-200 bg-white p-3 text-sm shadow-sm active:cursor-grabbing dark:border-slate-700 dark:bg-slate-900">
                      <button className="w-full text-left" onClick={() => setView(c.id)}><p className="font-bold text-slate-900 dark:text-white">{c.data.name}</p><p className="muted truncate text-xs">{j?.data.title ?? c.refs?.job_id ?? '—'}</p></button>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        {c.branch_name && <span className="muted">{c.branch_name}</span>}
                        {c.data.interview_date && ['screening', 'technical', 'hr_interview'].includes(stageOf(c.status)) && <Badge label={`Interview ${fmtDate(c.data.interview_date)}`} tone="info" />}
                        {m !== null && <Badge label={`${m}% match`} tone={m >= 70 ? 'good' : m >= 40 ? 'warn' : 'neutral'} />}
                        {c.data.offer && <Badge label={`Offer ${c.data.offer.response}`} tone={c.data.offer.response === 'accepted' ? 'good' : 'violet'} />}
                      </div>
                      {edit && c.status !== 'hired' && <select aria-label={`Move ${c.data.name}`} className="input mt-2 !py-1 text-xs" value={stageOf(c.status)} onChange={(e) => move(c, e.target.value)}>{STAGES.map(([sk, sl]) => <option key={sk} value={sk}>{sk === stageOf(c.status) ? `Stage: ${sl}` : `Move to ${sl}`}</option>)}</select>}
                    </article>); })}
                  {!items.length && <p className="muted px-2 py-6 text-center text-xs">{edit ? 'Drop a candidate here' : 'No candidates'}</p>}
                </div>
              </section>);
          })}
        </div>
      ) : tab === 'table' ? (
        <Card className="overflow-hidden">{!list.length ? <Empty title="No candidates" /> : (
          <Table head={['Candidate', 'Applied for', 'Phone', 'Email', 'Interview', 'Branch', 'Status', 'Updated', '']}>
            {list.map((c) => (
              <tr key={c.id}>
                <td className="td font-bold">{c.data.name}</td><td className="td">{jobOf(c.data.job_id)?.data.title ?? c.refs?.job_id ?? '—'}</td><td className="td">{c.data.phone ?? '—'}</td><td className="td text-xs">{c.data.email ?? '—'}</td>
                <td className="td whitespace-nowrap">{fmtDate(c.data.interview_date)}</td><td className="td">{c.branch_name ?? 'All'}</td><td className="td"><Badge status={stageOf(c.status)} label={c.status === 'rejected' ? 'Rejected' : STAGES.find((x) => x[0] === stageOf(c.status))?.[1]} /></td>
                <td className="td text-xs whitespace-nowrap">{fmtDate(c.updated_at)}</td>
                <td className="td"><div className="flex gap-1">
                  <Button size="sm" variant="ghost" icon={Eye} onClick={() => setView(c.id)}>View</Button>
                  {hrLike && ['technical', 'interview', 'hr_interview'].includes(c.status!) && <Button size="sm" variant="soft" icon={FileSignature} onClick={() => setOffer({ rec: c, salary: String(c.data.expected_ctc ?? ''), offer_date: todayIST(), joining_date: '', remarks: '' })}>Make Offer</Button>}
                  {edit && !['hired', 'rejected'].includes(c.status!) && <Button size="sm" variant="softDanger" icon={XCircle} onClick={() => setReject({ rec: c, remarks: '' })}>Reject</Button>}
                </div></td>
              </tr>))}
          </Table>)}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <CardHeader title="Job openings" subtitle="Applications are counted from the candidate pipeline." actions={can('recruitment', 'create') && <Button size="sm" icon={Plus} onClick={() => setJobForm({ data: { employment_type: 'Full-time', openings: 1 }, branch_id: branch !== 'all' ? branch : '' })}>Create job opening</Button>} />
          {jobs.loading && !jobs.data ? <Spinner /> : !jobs.data?.length ? <Empty title="No job openings" /> : (
            <Table head={['Job title', 'Department', 'Branch / location', 'Experience', 'Vacancies', 'Applications', 'Status', '']}>
              {jobs.data.map((j) => (
                <tr key={j.id}>
                  <td className="td"><p className="font-bold">{j.data.title}</p>{j.data.skills && <p className="muted max-w-xs truncate text-xs">{j.data.skills}</p>}</td><td className="td">{j.data.department ?? '—'}</td><td className="td">{j.branch_name ?? 'All branches'}</td>
                  <td className="td">{j.data.experience ?? '—'}</td><td className="td">{j.data.openings ?? '—'}</td><td className="td font-bold">{s?.applications_by_job?.[j.id] ?? 0}</td><td className="td"><Badge status={j.status} /></td>
                  <td className="td"><div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="ghost" icon={Eye} onClick={() => { setJobF(j.id); setStF(''); setTab('table'); }}>Candidates</Button>
                    {j._can?.edit && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setJobForm({ id: j.id, data: { ...j.data }, branch_id: j.branch_id ?? '' })}>Edit</Button>}
                    {j._actions?.includes('close') && <Button size="sm" variant="softDanger" onClick={async () => { try { await api.post(`/job-openings/${j.id}/transition`, { action: 'close' }); toast('Job closed'); reload(); } catch (e) { fail(e); } }}>Close</Button>}
                    {j._actions?.includes('reopen') && <Button size="sm" variant="soft" onClick={async () => { try { await api.post(`/job-openings/${j.id}/transition`, { action: 'reopen' }); toast('Job reopened'); reload(); } catch (e) { fail(e); } }}>Reopen</Button>}
                  </div></td>
                </tr>))}
            </Table>)}
        </Card>
      )}

      {view && <CandidateModal id={view} jobs={jobs.data ?? []} onClose={() => setView(null)} onChanged={reload} onEdit={(c) => { setView(null); setForm({ id: c.id, data: { ...c.data }, branch_id: c.branch_id ?? '' }); }}
        onOffer={(c) => setOffer({ rec: c, salary: String(c.data.offer?.salary ?? c.data.expected_ctc ?? ''), offer_date: todayIST(), joining_date: c.data.offer?.joining_date ?? '', remarks: '' })} onReject={(c) => setReject({ rec: c, remarks: '' })} />}

      <Modal open={!!form} onClose={() => setForm(null)} size="lg" title={form?.id ? 'Edit candidate' : 'Add candidate'} subtitle={form?.parsed ? 'Filled from the résumé by AI — verify and correct every field before saving. Nothing is saved until you press Save.' : undefined}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>Cancel</Button><Button loading={busy} onClick={saveCand}>Save candidate</Button></>}>
        {form && <div className="grid gap-3 sm:grid-cols-2">
          {!form.id && <Field label="Branch"><select className="input" value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}><option value="">All branches / head office</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
          {CAND_FIELDS.filter((f) => !f.computed).map((f) => (
            <Field key={f.key} label={f.label} required={f.required} className={f.type === 'textarea' ? 'sm:col-span-2' : ''}>
              <FieldInput f={f} value={form.data[f.key]} onChange={(v) => setForm({ ...form, data: { ...form.data, [f.key]: v } })} refOptions={{ 'job-openings': (jobs.data ?? []).filter((j) => j.status === 'open' || j.id === form.data.job_id) }} />
            </Field>))}
          {form.data.job_id && <p className="muted sm:col-span-2 text-xs">Skill match with the job: {skillMatch(form.data.skills, jobOf(form.data.job_id)?.data.skills) ?? '—'}{skillMatch(form.data.skills, jobOf(form.data.job_id)?.data.skills) !== null ? '%' : ' (the job lists no skills)'}</p>}
        </div>}
      </Modal>
      <Modal open={!!jobForm} onClose={() => setJobForm(null)} size="lg" title={jobForm?.id ? 'Edit job opening' : 'Create job opening'} footer={<><Button variant="secondary" onClick={() => setJobForm(null)}>Cancel</Button><Button loading={busy} onClick={saveJob}>Save</Button></>}>
        {jobForm && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Branch / location"><select className="input" value={jobForm.branch_id} onChange={(e) => setJobForm({ ...jobForm, branch_id: e.target.value })}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          {JOB_FIELDS.filter((f) => !f.computed).map((f) => <Field key={f.key} label={f.key === 'openings' ? 'Number of vacancies' : f.label} required={f.required} className={f.type === 'textarea' ? 'sm:col-span-2' : ''}><FieldInput f={f} value={jobForm.data[f.key]} onChange={(v) => setJobForm({ ...jobForm, data: { ...jobForm.data, [f.key]: v } })} /></Field>)}
        </div>}
      </Modal>
      <Modal open={!!offer} onClose={() => setOffer(null)} size="sm" title={offer ? `Make offer — ${offer.rec.data.name}` : ''} footer={<><Button variant="secondary" onClick={() => setOffer(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { await api.post(`/recruitment/candidates/${offer!.rec.id}/offer`, { ...offer, rec: undefined, salary: Number(offer!.salary) }); toast('Offer recorded'); setOffer(null); reload(); } catch (e) { fail(e); } finally { setBusy(false); } }}>Record offer</Button></>}>
        {offer && <div className="space-y-3">
          {!hrLike && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Offers are recorded by HR.</p>}
          <Field label="Offered monthly salary (₹)" required><input type="number" min={1} className="input" value={offer.salary} onChange={(e) => setOffer({ ...offer, salary: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3"><Field label="Offer date" required><input type="date" className="input" max={todayIST()} value={offer.offer_date} onChange={(e) => setOffer({ ...offer, offer_date: e.target.value })} /></Field><Field label="Joining date" required><input type="date" className="input" min={offer.offer_date} value={offer.joining_date} onChange={(e) => setOffer({ ...offer, joining_date: e.target.value })} /></Field></div>
          <Field label="Remarks"><textarea className="input" rows={2} value={offer.remarks} onChange={(e) => setOffer({ ...offer, remarks: e.target.value })} /></Field>
          <p className="muted text-xs">Generate the formal offer letter from HR Letters Generator once the employee record exists, or print it from there.</p>
        </div>}
      </Modal>
      <Modal open={!!reject} onClose={() => setReject(null)} size="sm" title={reject ? `Reject ${reject.rec.data.name}` : ''} footer={<><Button variant="secondary" onClick={() => setReject(null)}>Cancel</Button><Button variant="danger" onClick={async () => { if (await transition(reject!.rec, 'reject', reject!.remarks)) { setReject(null); setView(null); } }}>Reject candidate</Button></>}>
        {reject && <Field label="Reason"><textarea className="input" rows={3} value={reject.remarks} onChange={(e) => setReject({ ...reject, remarks: e.target.value })} /></Field>}
      </Modal>
      <Modal open={!!parse} onClose={() => setParse(null)} size="md" title="Parse CV with AI" subtitle="The résumé is read on the server. You review every extracted field before anything is saved." footer={<><Button variant="secondary" onClick={() => setParse(null)}>Cancel</Button><Button icon={Sparkles} loading={parse?.busy} disabled={!parse?.text && !parse?.file} onClick={runParse}>Read résumé</Button></>}>
        {parse && <div className="space-y-3">
          <Field label="Résumé file (PDF, image or text, under 2 MB)"><input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.txt" className="input" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setParse({ ...parse, file: await fileToDataUrl(f), name: f.name, text: '' }); }} /></Field>
          <p className="muted text-center text-xs">— or —</p>
          <Field label="Paste the résumé text"><textarea className="input" rows={6} value={parse.text} onChange={(e) => setParse({ ...parse, text: e.target.value, file: '' })} /></Field>
        </div>}
      </Modal>
    </>
  );
}

function CandidateModal({ id, jobs, onClose, onChanged, onEdit, onOffer, onReject }: { id: string; jobs: Rec[]; onClose: () => void; onChanged: () => void; onEdit: (c: Rec) => void; onOffer: (c: Rec) => void; onReject: (c: Rec) => void }) {
  const { can, user } = useAuth();
  const { toast, fail } = useToast();
  const nav = useNavigate();
  const { data: c, loading, error, reload } = useApi<Rec>(`/candidates/${id}`);
  const [iv, setIv] = useState<any>(null);
  const [ivRes, setIvRes] = useState<any>(null);
  const [resp, setResp] = useState<{ response: string; remarks: string } | null>(null);
  const [conv, setConv] = useState<{ email: string; doj: string } | null>(null);
  const [temp, setTemp] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const edit = can('recruitment', 'edit'), hrLike = user!.role === 'super_admin' || user!.role === 'hr';
  const act = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { await fn(); toast(ok); reload(); onChanged(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };
  const job = jobs.find((j) => j.id === c?.data.job_id);
  const open = c && !['hired', 'rejected'].includes(c.status!);
  return (
    <Modal open onClose={onClose} size="xl" title={c ? c.data.name : 'Candidate'} subtitle={c ? `${job?.data.title ?? '—'} · ${c.branch_name ?? 'All branches'}` : ''}
      footer={c && <>
        {edit && open && <Button variant="softDanger" icon={XCircle} onClick={() => onReject(c)}>Reject</Button>}
        {hrLike && ['technical', 'interview', 'hr_interview', 'offered'].includes(c.status!) && c.data.offer?.response !== 'accepted' && <Button variant="soft" icon={FileSignature} onClick={() => onOffer(c)}>{c.data.offer ? 'Revise offer' : 'Make Offer'}</Button>}
        {edit && <Button variant="secondary" icon={Pencil} onClick={() => onEdit(c)}>Edit</Button>}
        <Button variant="secondary" onClick={onClose}>Close</Button></>}>
      {loading && !c ? <Spinner /> : error ? <ErrorBox message={error} /> : c && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <Info label="Stage" value={<Badge status={stageOf(c.status)} label={c.status === 'rejected' ? 'Rejected' : STAGES.find((x) => x[0] === stageOf(c.status))?.[1]} />} />
            <Info label="Skill match" value={skillMatch(c.data.skills, job?.data.skills) === null ? '—' : `${skillMatch(c.data.skills, job?.data.skills)}%`} />
            <Info label="Phone" value={c.data.phone ?? '—'} /><Info label="Email" value={c.data.email ?? '—'} /><Info label="Source" value={c.data.source ?? '—'} />
            <Info label="Experience" value={c.data.experience_years != null ? `${c.data.experience_years} years` : '—'} /><Info label="Expected CTC" value={inr(c.data.expected_ctc)} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-4"><p className="label">Profile</p>
              <dl className="space-y-1.5 text-sm">{[['Current designation', c.data.current_designation], ['Previous companies', c.data.previous_companies], ['Qualifications', c.data.qualifications], ['Skills', c.data.skills], ['Education', c.data.education], ['Work experience', c.data.work_experience], ['Notes', c.data.notes]].map(([k, v]) => <div key={k}><dt className="muted text-xs">{k}</dt><dd className="whitespace-pre-wrap">{v || '—'}</dd></div>)}</dl>
            </Card>
            <div className="space-y-4">
              <Card className="p-4"><div className="mb-2 flex items-center justify-between"><p className="label !mb-0">Résumé</p>
                {edit && <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-emerald-700"><Upload className="size-3.5" />{c.data.resume ? 'Replace' : 'Upload'}<input type="file" className="hidden" accept=".pdf,.doc,.docx,.txt" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; await act(async () => api.post(`/recruitment/candidates/${c.id}/resume`, { file: await fileToDataUrl(f), name: f.name }), 'Résumé uploaded'); }} /></label>}</div>
                {c.data.resume ? <Button size="sm" variant="ghost" icon={FileText} onClick={() => openFile(`/recruitment/candidates/${c.id}/resume`).catch(fail)}>{c.data.resume.name}</Button> : <p className="muted text-xs">No résumé uploaded.</p>}
              </Card>
              <Card className="p-4"><p className="label">Offer</p>
                {c.data.offer ? <div className="space-y-1 text-sm"><p><b>{inr(c.data.offer.salary)}</b> / month · offered {fmtDate(c.data.offer.offer_date)} · joining {fmtDate(c.data.offer.joining_date)}</p><p>Response: <Badge status={c.data.offer.response === 'accepted' ? 'approved' : c.data.offer.response === 'declined' ? 'rejected' : 'pending'} label={titleCase(c.data.offer.response)} /></p>
                  {hrLike && c.status === 'offered' && c.data.offer.response === 'pending' && <div className="flex gap-2 pt-1"><Button size="sm" icon={CheckCircle2} onClick={() => setResp({ response: 'accepted', remarks: '' })}>Offer accepted</Button><Button size="sm" variant="softDanger" onClick={() => setResp({ response: 'declined', remarks: '' })}>Offer declined</Button></div>}
                  {hrLike && c.status === 'offered' && c.data.offer.response === 'accepted' && <Button size="sm" icon={CheckCircle2} loading={busy} onClick={() => act(() => api.post(`/recruitment/candidates/${c.id}/move`, { to: 'hired' }), 'Marked hired')}>Mark hired</Button>}
                  {(c.data.offers ?? []).length > 0 && <p className="muted text-xs">{c.data.offers.length} earlier offer(s) in history.</p>}
                </div> : <p className="muted text-xs">No offer yet.</p>}
              </Card>
              {c.status === 'hired' && <Card className="p-4"><p className="label">Onboarding</p>
                {c.data.employee_code ? <><p className="text-sm">Employee <b>{c.data.employee_code}</b> created from this candidate.{temp && <> One-time password: <code>{temp}</code> (shown once — give it to the employee privately)</>}</p><Button size="sm" className="mt-2" variant="soft" onClick={() => nav('/onboarding')}>Open onboarding</Button></>
                  : can('employees', 'create') ? <Button size="sm" icon={UserPlus} onClick={() => setConv({ email: '', doj: c.data.offer?.joining_date ?? '' })}>Start onboarding (create employee)</Button> : <p className="muted text-xs">HR creates the employee record.</p>}
              </Card>}
            </div>
          </div>
          <Card className="overflow-hidden"><CardHeader title="Interviews" actions={edit && open && <Button size="sm" variant="secondary" icon={Plus} onClick={() => setIv({ round: stageOf(c.status) === 'hr_interview' ? 'hr' : stageOf(c.status) === 'technical' ? 'technical' : 'screening', date: '', time: '', interviewer: '', mode: 'In person' })}>Schedule interview</Button>} />
            {!(c.data.interviews ?? []).length ? <Empty title="No interviews scheduled" /> : (
              <Table head={['Round', 'Date & time', 'Interviewer', 'Mode', 'Result', 'Feedback', '']}>
                {c.data.interviews.map((i: any) => <tr key={i.id}><td className="td font-semibold">{ROUND_LABEL[i.round]}</td><td className="td whitespace-nowrap">{fmtDate(i.date)}{i.time ? ` ${i.time}` : ''}</td><td className="td">{i.interviewer}</td><td className="td">{i.mode}</td><td className="td"><Badge status={i.result === 'pass' ? 'approved' : i.result === 'fail' ? 'rejected' : i.result === 'hold' ? 'on_hold' : 'pending'} label={titleCase(i.result)} /></td><td className="td max-w-xs text-xs">{i.feedback ?? '—'}{i.next ? <p className="muted">Next: {i.next}</p> : null}</td>
                  <td className="td">{edit && <Button size="sm" variant="ghost" onClick={() => setIvRes({ ...i, feedback: i.feedback ?? '', next: i.next ?? '' })}>Feedback</Button>}</td></tr>)}
              </Table>)}
          </Card>
          <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"><summary className="cursor-pointer text-xs font-bold">History ({(c.data.history ?? []).length})</summary>
            <ul className="mt-2 space-y-1 text-xs">{(c.data.history ?? []).slice().reverse().map((h: any, k: number) => <li key={k}><span className="muted">{fmtDateTime(h.at)}</span> · {h.action}{h.from && h.to ? ` (${titleCase(stageOf(h.from))} → ${titleCase(stageOf(h.to))})` : ''} · {h.by}{h.remarks ? ` — ${h.remarks}` : h.details ? ` — ${h.details}` : ''}</li>)}</ul>
          </details>
        </div>
      )}
      <Modal open={!!iv} onClose={() => setIv(null)} size="sm" title="Schedule interview" footer={<><Button variant="secondary" onClick={() => setIv(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await act(() => api.post(`/recruitment/candidates/${id}/interviews`, iv), 'Interview scheduled')) setIv(null); }}>Schedule</Button></>}>
        {iv && <div className="grid grid-cols-2 gap-3">
          <Field label="Round" required><select className="input" value={iv.round} onChange={(e) => setIv({ ...iv, round: e.target.value })}>{Object.entries(ROUND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Mode"><select className="input" value={iv.mode} onChange={(e) => setIv({ ...iv, mode: e.target.value })}>{['In person', 'Video call', 'Phone'].map((m) => <option key={m}>{m}</option>)}</select></Field>
          <Field label="Date" required><input type="date" className="input" value={iv.date} onChange={(e) => setIv({ ...iv, date: e.target.value })} /></Field>
          <Field label="Time"><input type="time" className="input" value={iv.time} onChange={(e) => setIv({ ...iv, time: e.target.value })} /></Field>
          <Field label="Interviewer" required className="col-span-2"><input className="input" value={iv.interviewer} onChange={(e) => setIv({ ...iv, interviewer: e.target.value })} /></Field>
        </div>}
      </Modal>
      <Modal open={!!ivRes} onClose={() => setIvRes(null)} size="sm" title={ivRes ? `${ROUND_LABEL[ivRes.round]} feedback` : ''} footer={<><Button variant="secondary" onClick={() => setIvRes(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await act(() => api.put(`/recruitment/candidates/${id}/interviews/${ivRes.id}`, { result: ivRes.result, feedback: ivRes.feedback, next: ivRes.next }), 'Interview updated')) setIvRes(null); }}>Save</Button></>}>
        {ivRes && <div className="space-y-3">
          <Field label="Result"><select className="input" value={ivRes.result} onChange={(e) => setIvRes({ ...ivRes, result: e.target.value })}>{['pending', 'pass', 'fail', 'hold'].map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}</select></Field>
          <Field label="Feedback"><textarea className="input" rows={3} value={ivRes.feedback} onChange={(e) => setIvRes({ ...ivRes, feedback: e.target.value })} /></Field>
          <Field label="Next interview / step"><input className="input" value={ivRes.next} onChange={(e) => setIvRes({ ...ivRes, next: e.target.value })} /></Field>
        </div>}
      </Modal>
      <Modal open={!!resp} onClose={() => setResp(null)} size="sm" title={resp?.response === 'accepted' ? 'Offer accepted' : 'Offer declined'} footer={<><Button variant="secondary" onClick={() => setResp(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await act(() => api.post(`/recruitment/candidates/${id}/offer/response`, resp), 'Response recorded')) setResp(null); }}>Save</Button></>}>
        {resp && <Field label={resp.response === 'declined' ? 'Reason' : 'Remarks'} required={resp.response === 'declined'}><textarea className="input" rows={3} value={resp.remarks} onChange={(e) => setResp({ ...resp, remarks: e.target.value })} /></Field>}
      </Modal>
      <Modal open={!!conv} onClose={() => setConv(null)} size="sm" title="Start onboarding" subtitle="Creates one employee record from this candidate (a retry returns the same record)." footer={<><Button variant="secondary" onClick={() => setConv(null)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { const r = await api.post(`/candidates/${id}/convert`, conv); setTemp(r.temp_password ?? null); toast(r.already_converted ? `Already converted: ${r.code}` : `Employee ${r.code} created — continue in Onboarding`); setConv(null); reload(); onChanged(); } catch (e) { fail(e); } finally { setBusy(false); } }}>Create employee</Button></>}>
        {conv && <div className="space-y-3">
          <Field label="Official email" required><input type="email" className="input" value={conv.email} onChange={(e) => setConv({ ...conv, email: e.target.value })} /></Field>
          <Field label="Date of joining" required><input type="date" className="input" value={conv.doj} onChange={(e) => setConv({ ...conv, doj: e.target.value })} /></Field>
        </div>}
      </Modal>
    </Modal>
  );
}
