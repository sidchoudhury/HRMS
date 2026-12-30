// HR Letters: All / My / Needs Action, a token editor with quick-insert chips and a live letterhead preview, templates managed by
// HR and the Super Administrator, draft → approval → issue with unique reference numbers, digital seal, A4 PDF download and print.
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Plus, Download, Send, CheckCircle2, Undo2, Stamp, Ban, Pencil, ShieldCheck, Eye, Trash2 } from 'lucide-react';
import { api, downloadFile } from '../lib/api.ts';
import { useApi, useApp, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, inr, titleCase, todayIST } from '../lib/format.ts';
import { LETTER_TOKENS, LETTER_TYPES, renderTokens } from '../../shared/letters.ts';
import type { LetterTemplate } from '../../shared/letters.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Modal, PageHeader, PrintButton, Printable, Spinner, Table, Tabs } from '../components/ui.tsx';
import type { Rec } from '../components/ResourceView.tsx';

// ───────── the letters made before templates keep their original layout ─────────
function body(rec: Rec, company: string): { subject: string; paras: string[] } {
  const d = rec.data, name = rec.employee_name ?? 'Employee', desig = d.designation || rec.employee_designation || 'the stated position';
  const ctc = d.monthly_ctc ? ` on a monthly gross salary of ${inr(d.monthly_ctc)}` : '';
  switch (d.letter_type) {
    case 'Offer': return { subject: 'Offer of Employment', paras: [
      `We are pleased to offer you the position of ${desig} with ${company}${ctc}.`,
      `Your proposed date of joining is ${fmtDate(d.effective_date)}. This offer is subject to verification of your documents (Aadhaar, PAN, bank proof and educational / experience certificates) and satisfactory reference checks.`,
      'You will be on probation for a period of six months from your date of joining. Detailed terms and conditions will be set out in your appointment letter.',
      ...(d.details ? [d.details] : []), 'Please sign and return a copy of this letter as a token of your acceptance.'] };
    case 'Appointment': return { subject: 'Letter of Appointment', paras: [
      `With reference to your application and subsequent discussions, we are pleased to appoint you as ${desig} with ${company} with effect from ${fmtDate(d.effective_date)}${ctc}.`,
      'You will be on probation for six months, which may be extended at the discretion of the management. On satisfactory completion you will be confirmed in writing.',
      'Your working hours, leave entitlement, statutory deductions (PF, ESI, Professional Tax and TDS as applicable) and code of conduct will be governed by the company policies in force from time to time.',
      'During your employment you will not disclose any confidential information of the company. Either party may terminate this appointment by giving the notice period specified in the company policy.',
      ...(d.details ? [d.details] : [])] };
    case 'Promotion': return { subject: 'Letter of Promotion', paras: [
      `In recognition of your performance and contribution, we are delighted to inform you that you have been promoted to the position of ${desig} with effect from ${fmtDate(d.effective_date)}.`,
      ...(d.monthly_ctc ? [`Your revised monthly gross salary will be ${inr(d.monthly_ctc)}.`] : []),
      'All other terms and conditions of your employment remain unchanged.', ...(d.details ? [d.details] : []), 'We congratulate you and look forward to your continued contribution.'] };
    case 'Warning': return { subject: 'Warning Letter', paras: [
      `This letter is issued to formally bring to your notice the following concern: ${d.details || 'conduct / performance not meeting company standards'}.`,
      'Such conduct is a violation of the company\'s rules and regulations. You are hereby advised to take corrective action immediately.',
      'Please treat this as a formal warning. Any recurrence may lead to disciplinary action in accordance with company policy.'] };
    case 'Experience': return { subject: 'Experience Certificate', paras: [
      `This is to certify that ${name} (Employee ID ${rec.employee_code}) was employed with ${company} as ${desig}${d.effective_date ? ` from ${fmtDate(d.effective_date)}` : ''}${d.last_working_day ? ` to ${fmtDate(d.last_working_day)}` : ''}.`,
      'During the tenure, we found the employee to be sincere, hardworking and of good conduct.', ...(d.details ? [d.details] : []), 'We wish them all the best in their future endeavours.'] };
    default: return { subject: 'Relieving Letter', paras: [
      `This has reference to your resignation from the position of ${desig}. We confirm that your resignation has been accepted and you are relieved from the services of ${company} at the close of working hours on ${fmtDate(d.last_working_day)}.`,
      'We confirm that you have handed over all company property and that your dues will be settled as per the Full & Final settlement statement.', ...(d.details ? [d.details] : []), 'We thank you for your contribution and wish you success in your future career.'] };
  }
}

export function LetterDoc({ rec }: { rec: Rec }) {
  const { company } = useApp();
  const co = company.legal_name || company.name || 'ZKC INDIA';
  const { subject, paras } = body(rec, co);
  const cert = rec.data.letter_type === 'Experience';
  return (
    <div className="mx-auto flex min-h-[250mm] w-full max-w-[190mm] flex-col bg-white p-10 font-serif text-[13px] leading-relaxed text-black">
      <div className="border-b-2 border-emerald-700 pb-3 font-sans"><p className="text-2xl font-extrabold tracking-tight text-emerald-800">{company.name || 'ZKC INDIA'}</p><p className="text-[11px] text-slate-600">{co} · {company.address}</p><p className="text-[11px] text-slate-600">{[company.phone, company.email, company.website].filter(Boolean).join(' · ')}</p></div>
      <div className="mt-6 flex justify-between"><p>Ref: <b>{rec.data.ref_no}</b></p><p>Date: <b>{fmtDate(rec.data.issue_date)}</b></p></div>
      {!cert && <div className="mt-5"><p>To,</p><p className="font-bold">{rec.employee_name}</p><p>Employee ID: {rec.employee_code}</p></div>}
      <p className="mt-6 text-center text-[15px] font-bold tracking-wide uppercase underline">{cert ? 'To whomsoever it may concern' : subject}</p>
      {cert && <p className="mt-2 text-center font-bold">{subject}</p>}
      {!cert && <p className="mt-5">Dear {rec.employee_name?.split(' ')[0]},</p>}
      {paras.map((p, i) => <p key={i} className="mt-3 whitespace-pre-wrap text-justify">{p}</p>)}
      <div className="mt-auto pt-14"><p>For <b>{co}</b></p><div className="mt-12 w-48 border-b border-slate-600" /><p className="mt-1 font-bold">{company.signatory_name || 'Authorised Signatory'}</p><p>{company.signatory_title}</p></div>
      {['Offer', 'Appointment'].includes(rec.data.letter_type) && <p className="mt-8 border-t border-slate-300 pt-3 text-[12px]">I accept the above terms. &nbsp; Signature: ____________________ &nbsp; Date: ______________</p>}
    </div>
  );
}

// ───────── a template-based letter on the letterhead ─────────
function Letterhead({ refNo, issueDate, to, subject, text, type, signedBy, seal, note }: { refNo: string; issueDate: string; to?: { name: string; code?: string } | null; subject: string; text: string; type: string; signedBy?: string | null; seal?: { code: string; at: string } | null; note?: string | null }) {
  const { company } = useApp();
  const co = company.legal_name || company.name || '';
  const cert = type === 'Experience';
  const paras = (cert ? text.replace(/^TO WHOMSOEVER IT MAY CONCERN\s*/i, '') : text).split(/\n\s*\n/);
  const mark = (s: string) => s.split(/(\[[A-Z_]+\])/g).map((p, i) => /^\[[A-Z_]+\]$/.test(p) ? <mark key={i} className="rounded bg-amber-200 px-0.5 font-sans text-[11px] font-bold">{p}</mark> : p);
  return (
    <div className="relative mx-auto flex min-h-[270mm] w-full max-w-[200mm] flex-col bg-white p-10 font-serif text-[13px] leading-relaxed text-black">
      <div className="border-b-2 border-emerald-700 pb-3 font-sans">
        <p className="text-2xl font-extrabold tracking-tight text-emerald-800">{company.name || company.legal_name || <span className="text-amber-700">[COMPANY_NAME]</span>}</p>
        <p className="text-[11px] text-slate-600">{[co !== company.name ? co : '', company.address].filter(Boolean).join(' · ')}</p>
        <p className="text-[11px] text-slate-600">{[company.phone, company.email, company.website].filter(Boolean).join(' · ')}</p>
      </div>
      {note && <p className="mt-3 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-center font-sans text-[11px] font-bold tracking-wide text-rose-700 uppercase">{note}</p>}
      <div className="mt-6 flex justify-between"><p>Ref: <b>{refNo}</b></p><p>Date: <b>{issueDate}</b></p></div>
      {!cert && to && <div className="mt-5"><p>To,</p><p className="font-bold">{to.name}</p>{to.code && <p>Employee ID: {to.code}</p>}</div>}
      <p className="mt-6 text-center text-[15px] font-bold tracking-wide uppercase underline">{cert ? 'To whomsoever it may concern' : subject}</p>
      {cert && <p className="mt-2 text-center font-bold">{subject}</p>}
      {paras.map((p, i) => <p key={i} className="mt-3 text-justify whitespace-pre-wrap">{mark(p.trim())}</p>)}
      <div className="mt-auto flex items-end justify-between pt-12">
        <div><p>For <b>{co}</b></p><div className="mt-12 w-48 border-b border-slate-600" /><p className="mt-1 font-bold">{company.signatory_name || 'Authorised Signatory'}</p><p>{company.signatory_title}</p>
          {signedBy && <p className="mt-1 font-sans text-[10px] text-slate-500">Digitally approved by {signedBy}</p>}</div>
        {seal && <div className="flex size-28 flex-col items-center justify-center rounded-full border-[3px] border-double border-emerald-800 text-center font-sans text-emerald-800" aria-label="Digital seal">
          <p className="max-w-24 truncate text-[9px] font-extrabold uppercase">{company.name}</p><p className="text-[8px] font-bold">DIGITAL SEAL</p><p className="text-[8px]">{seal.code}</p><p className="text-[7px]">{fmtDate(seal.at)}</p></div>}
      </div>
      {['Offer', 'Appointment'].includes(type) && <p className="mt-8 border-t border-slate-300 pt-3 text-[12px]">I accept the above terms. &nbsp; Signature: ____________________ &nbsp; Date: ______________</p>}
    </div>
  );
}

const TONE: Record<string, string> = { draft: 'draft', pending_approval: 'pending_approval', approved: 'approved', issued: 'completed', cancelled: 'cancelled' };
const OV_FIELDS: [string, string, string][] = [['DESIGNATION', 'Designation (if different)', 'text'], ['SALARY', 'Monthly salary (₹, if different)', 'number'], ['JOINING_DATE', 'Joining date (if different)', 'date'], ['EFFECTIVE_DATE', 'Effective date', 'date'], ['LAST_WORKING_DAY', 'Last working day', 'date']];

export default function Letters() {
  const { toast, fail } = useToast();
  const [tab, setTab] = useState<'all' | 'mine' | 'action' | 'templates'>('all');
  const list = useApi<any>(tab === 'templates' ? null : '/letters', { tab }, [tab]);
  const tpls = useApi<{ templates: LetterTemplate[]; can_manage: boolean }>('/letters/templates');
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ id?: string } | null>(null);
  const [tplEdit, setTplEdit] = useState<LetterTemplate | null>(null);
  const [q, setQ] = useState('');
  const staff = list.data?.staff ?? true;
  useEffect(() => { if (list.data && !list.data.staff && tab === 'all') setTab('mine'); }, [list.data, tab]);
  const rows = (list.data?.rows ?? []).filter((r: any) => !q || `${r.employee.name} ${r.employee.code} ${r.ref_no} ${r.letter_type}`.toLowerCase().includes(q.toLowerCase()));
  const c = list.data?.counts;

  return (
    <>
      <PageHeader title="HR Letters Generator" icon={FileText} subtitle="Letters from administrator-managed templates. Drafts are approved by someone other than the author, then issued with a unique reference number and digital seal."
        actions={staff && <Button icon={Plus} onClick={() => setEdit({})}>Create Letter</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={[...(staff ? [{ key: 'all' as const, label: 'All Letters', count: c?.all }] : []), { key: 'mine' as const, label: 'My Letters', count: c?.mine },
        ...(staff ? [{ key: 'action' as const, label: 'Needs Action', count: c?.action }] : []), ...(tpls.data?.can_manage ? [{ key: 'templates' as const, label: 'Templates' }] : [])]} />
      {tab === 'templates' ? (
        <Card className="overflow-hidden">
          <CardHeader title="Letter templates" subtitle="Use tokens such as {{EMPLOYEE_NAME}}; values are filled from the employee record when the letter is created. Edits keep version history."
            actions={<Button size="sm" icon={Plus} onClick={() => setTplEdit({ key: '', name: '', letter_type: 'General', subject: '', body: '', active: true })}>New template</Button>} />
          {!tpls.data ? <Spinner /> : (
            <Table head={['Template', 'Type', 'Subject', 'Version', 'Last changed', 'Status', '']}>
              {tpls.data.templates.map((t) => <tr key={t.key}><td className="td font-bold">{t.name}{t.builtin && <span className="muted ml-1 text-xs">(standard)</span>}</td><td className="td">{t.letter_type}</td><td className="td">{t.subject}</td><td className="td">v{t.version ?? 1}</td>
                <td className="td text-xs">{t.updated_at ? `${fmtDateTime(t.updated_at)} · ${t.updated_by}` : 'Standard text'}</td><td className="td"><Badge status={t.active ? 'active' : 'inactive'} /></td>
                <td className="td"><Button size="sm" variant="ghost" icon={Pencil} onClick={() => setTplEdit(t)}>Edit</Button></td></tr>)}
            </Table>)}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="border-b border-slate-200 p-3 dark:border-slate-800"><input aria-label="Search letters" className="input max-w-sm" placeholder="Search employee, code, reference or type" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {list.error ? <ErrorBox message={list.error} /> : !list.data ? <Spinner /> : !rows.length ? <Empty title={tab === 'action' ? 'Nothing needs your action' : 'No letters'} /> : (
            <Table head={['Reference', 'Employee', 'Type', 'Issue date', 'Created by', 'Status', '']}>
              {rows.map((r: any) => <tr key={r.id}><td className="td font-mono text-xs font-bold">{r.ref_no}</td><td className="td"><p className="font-semibold">{r.employee.name}</p><p className="muted text-xs">{r.employee.code}</p></td>
                <td className="td">{r.letter_type}</td><td className="td whitespace-nowrap">{fmtDate(r.issue_date)}</td><td className="td text-xs">{r.created_by_name ?? '—'}</td>
                <td className="td"><Badge status={TONE[r.status]} label={titleCase(r.status)} /></td>
                <td className="td"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setOpen(r.id)}>View</Button></td></tr>)}
            </Table>)}
        </Card>
      )}
      {open && <LetterModal id={open} onClose={() => setOpen(null)} onChanged={list.reload} onEdit={(id) => { setOpen(null); setEdit({ id }); }} />}
      {edit && <LetterEditor id={edit.id} templates={(tpls.data?.templates ?? []).filter((t) => t.active)} onClose={() => setEdit(null)} onSaved={(id) => { setEdit(null); list.reload(); setOpen(id); }} />}
      {tplEdit && <TemplateEditor tpl={tplEdit} onClose={() => setTplEdit(null)} onSaved={() => { setTplEdit(null); tpls.reload(); toast('Template saved'); }} fail={fail} />}
    </>
  );
}

/** a textarea with token chips that insert at the cursor */
function TokenArea({ value, onChange, rows = 14, label }: { value: string; onChange: (v: string) => void; rows?: number; label: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (k: string) => {
    const el = ref.current, tok = `{{${k}}}`;
    if (!el) return onChange(value + tok);
    const s = el.selectionStart ?? value.length, e = el.selectionEnd ?? value.length;
    onChange(value.slice(0, s) + tok + value.slice(e));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + tok.length, s + tok.length); });
  };
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap gap-1" aria-label="Insert token">{LETTER_TOKENS.map((t) => <button type="button" key={t.key} title={t.label} onClick={() => insert(t.key)} className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300">{`{{${t.key}}}`}</button>)}</div>
      <textarea ref={ref} aria-label={label} className="input font-mono text-xs leading-relaxed" rows={rows} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function LetterEditor({ id, templates, onClose, onSaved }: { id?: string; templates: LetterTemplate[]; onClose: () => void; onSaved: (id: string) => void }) {
  const { employees } = useApp();
  const { toast, fail } = useToast();
  const existing = useApi<any>(id ? `/letters/${id}` : null);
  const [f, setF] = useState<{ employee_id: string; template_key: string; issue_date: string; subject: string; body: string; overrides: Record<string, any> } | null>(id ? null : { employee_id: '', template_key: '', issue_date: todayIST(), subject: '', body: '', overrides: {} });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (id && existing.data && !f) { const d = existing.data; setF({ employee_id: d.employee.id, template_key: d.template_key, issue_date: d.issue_date, subject: d.subject_template, body: d.body_template, overrides: d.overrides ?? {} }); } }, [id, existing.data, f]);
  const tok = useApi<{ values: Record<string, string>; salary_hidden: boolean }>(f?.employee_id ? '/letters/tokens' : null, { employee_id: f?.employee_id, issue_date: f?.issue_date }, [f?.employee_id, f?.issue_date]);
  const values = useMemo(() => {
    if (!tok.data) return null;
    const v = { ...tok.data.values }, o = f?.overrides ?? {};
    if (o.DESIGNATION) v.DESIGNATION = o.DESIGNATION;
    if (o.SALARY && !tok.data.salary_hidden) v.SALARY = inr(Number(o.SALARY));
    for (const k of ['JOINING_DATE', 'EFFECTIVE_DATE', 'LAST_WORKING_DAY']) if (o[k]) v[k] = fmtDate(o[k]);
    v.DETAILS = o.DETAILS ?? '';
    v.REF_NO = existing.data?.ref_no ?? '(assigned on save)';
    return v;
  }, [tok.data, f?.overrides, existing.data]);
  if (!f) return <Modal open onClose={onClose} title="Edit letter"><Spinner /></Modal>;
  const pickTpl = (key: string) => { const t = templates.find((x) => x.key === key); setF({ ...f, template_key: key, subject: t?.subject ?? '', body: t?.body ?? '' }); };
  const tpl = templates.find((t) => t.key === f.template_key);
  const emp = employees.find((e) => e.id === f.employee_id);
  const save = async () => {
    setBusy(true);
    try {
      const payload = { subject: f.subject, body: f.body, issue_date: f.issue_date, overrides: f.overrides };
      const r = id ? await api.put(`/letters/${id}`, payload) : await api.post('/letters', { ...payload, employee_id: f.employee_id, template_key: f.template_key });
      toast(id ? 'Letter updated' : `Draft ${r.ref_no} created`); onSaved(r.id);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} size="xl" title={id ? `Edit ${existing.data?.ref_no ?? 'letter'}` : 'Create letter'} subtitle="Values come from the employee record. Highlighted [TOKENS] still need a value."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.employee_id || !f.template_key} onClick={save}>{id ? 'Save changes' : 'Save draft'}</Button></>}>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Employee" required><select className="input" disabled={!!id} value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">Select…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
            <Field label="Template" required><select className="input" disabled={!!id} value={f.template_key} onChange={(e) => pickTpl(e.target.value)}><option value="">Select…</option>{templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}</select></Field>
            <Field label="Issue date" required><input type="date" className="input" value={f.issue_date} onChange={(e) => setF({ ...f, issue_date: e.target.value })} /></Field>
            {OV_FIELDS.filter(([k]) => k !== 'SALARY' || !tok.data?.salary_hidden).map(([k, label, type]) => <Field key={k} label={label}><input type={type} className="input" value={f.overrides[k] ?? ''} onChange={(e) => setF({ ...f, overrides: { ...f.overrides, [k]: e.target.value } })} /></Field>)}
          </div>
          <Field label="Additional details / reason ({{DETAILS}})"><textarea className="input" rows={2} value={f.overrides.DETAILS ?? ''} onChange={(e) => setF({ ...f, overrides: { ...f.overrides, DETAILS: e.target.value } })} /></Field>
          <Field label="Subject" required><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="Letter body" required><TokenArea label="Letter body" value={f.body} onChange={(v) => setF({ ...f, body: v })} /></Field>
        </div>
        <div className="min-w-0">
          <p className="label">Live preview</p>
          {!values ? <div className="muted rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm dark:border-slate-700">Choose an employee and a template to preview the letter.</div>
            : <div className="max-h-[70vh] overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-2 dark:border-slate-700"><Letterhead refNo={values.REF_NO} issueDate={values.ISSUE_DATE} to={emp ? { name: emp.name, code: emp.code } : null} subject={renderTokens(f.subject, values)} text={renderTokens(f.body, values)} type={tpl?.letter_type ?? existing.data?.letter_type ?? 'General'} note="Preview — not issued" /></div>}
          {tok.data?.salary_hidden && <p className="mt-2 text-xs text-amber-700">This employee's salary is confidential to you; the salary shows as [confidential].</p>}
        </div>
      </div>
    </Modal>
  );
}

function LetterModal({ id, onClose, onChanged, onEdit }: { id: string; onClose: () => void; onChanged: () => void; onEdit: (id: string) => void }) {
  const { toast, fail } = useToast();
  const { data: L, error, reload } = useApi<any>(`/letters/${id}`);
  const [reason, setReason] = useState<{ action: 'return' | 'cancel'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState<any>(null);
  const act = async (action: string, body: object = {}) => {
    setBusy(true);
    try { await api.post(`/letters/${id}/${action}`, body); toast(({ submit: 'Submitted for approval', approve: 'Approved', return: 'Returned to draft', issue: 'Letter issued', cancel: 'Letter cancelled' } as Record<string, string>)[action]); setReason(null); reload(); onChanged(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const legacyRec = L?.legacy ? { id: L.id, data: { ...L.legacy_data, letter_type: L.letter_type, ref_no: L.ref_no, issue_date: L.issue_date }, employee_name: L.employee.name, employee_code: L.employee.code, employee_designation: L.employee.designation } as unknown as Rec : null;
  return (
    <Modal open onClose={onClose} size="xl" title={L ? `${L.letter_type} letter · ${L.ref_no}` : 'Letter'} subtitle={L ? `${L.employee.name} (${L.employee.code}) · ${titleCase(L.status)}` : ''}
      footer={L && <div className="flex w-full flex-wrap items-center justify-end gap-2">
        {L.can.delete && <Button variant="softDanger" icon={Trash2} onClick={async () => { if (!confirm('Delete this draft? Issued letters can never be deleted.')) return; try { await api.del(`/hr-letters/${id}`); toast('Draft deleted'); onChanged(); onClose(); } catch (e) { fail(e); } }}>Delete draft</Button>}
        {L.can.cancel && <Button variant="softDanger" icon={Ban} onClick={() => setReason({ action: 'cancel', text: '' })}>Cancel letter</Button>}
        {L.can.return && <Button variant="secondary" icon={Undo2} onClick={() => setReason({ action: 'return', text: '' })}>Return</Button>}
        {L.can.edit && <Button variant="secondary" icon={Pencil} onClick={() => onEdit(id)}>Edit</Button>}
        {L.can.submit && <Button icon={Send} loading={busy} disabled={L.missing?.length > 0} onClick={() => act('submit')}>Submit for approval</Button>}
        {L.can.approve && <Button icon={CheckCircle2} loading={busy} onClick={() => act('approve')}>Approve</Button>}
        {L.can.issue && <Button icon={Stamp} loading={busy} onClick={() => act('issue')}>Issue letter</Button>}
        {L.seal && <Button variant="ghost" icon={ShieldCheck} onClick={async () => { try { setVerified(await api.get(`/letters/${id}/verify`)); } catch (e) { fail(e); } }}>Verify seal</Button>}
        <Button variant="secondary" icon={Download} onClick={() => downloadFile(`/letters/${id}/pdf`, `${String(L.ref_no).replace(/[^\w-]/g, '_')}.pdf`).catch(fail)}>Download PDF</Button>
        <PrintButton />
      </div>}>
      {error ? <ErrorBox message={error} /> : !L ? <Spinner /> : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
          <Printable active>{legacyRec ? <LetterDoc rec={legacyRec} /> : <Letterhead refNo={L.ref_no} issueDate={fmtDate(L.issue_date)} to={{ name: L.employee.name, code: L.employee.code }} subject={L.rendered.subject} text={L.rendered.body} type={L.letter_type} signedBy={L.signed_by} seal={L.seal}
            note={L.status === 'issued' ? null : L.status === 'cancelled' ? `Cancelled — ${L.cancel_reason}` : `${titleCase(L.status)} — not issued`} />}</Printable>
          <div className="space-y-3 text-sm">
            {L.missing?.length > 0 && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Missing values: <b>{L.missing.join(', ')}</b>. Edit the letter to fill them before submitting.</p>}
            {L.legacy && <p className="rounded-xl bg-slate-100 p-3 text-xs dark:bg-slate-800">Issued before the template workflow; shown in its original layout.</p>}
            {verified && <p className={`rounded-xl p-3 text-xs ${verified.valid ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'}`}>{verified.valid ? `Seal ${verified.code} matches the issued text.` : 'The letter text no longer matches its seal.'}</p>}
            {L.seal && <p className="muted text-xs">Digital seal: an integrity code computed from the issued text, reference and date. It changes if the letter is altered.</p>}
            <Card className="p-3"><p className="label">History</p><ul className="space-y-1.5 text-xs">{(L.history ?? []).slice().reverse().map((h: any, i: number) => <li key={i}><b>{h.action}</b> · {h.by}<br /><span className="muted">{fmtDateTime(h.at)}</span>{h.remarks && <> — {h.remarks}</>}{h.fields && <span className="muted"> ({h.fields.join(', ')})</span>}</li>)}</ul></Card>
          </div>
        </div>
      )}
      <Modal open={!!reason} onClose={() => setReason(null)} size="sm" title={reason?.action === 'cancel' ? 'Cancel issued letter' : 'Return to author'} footer={<><Button variant="secondary" onClick={() => setReason(null)}>Back</Button><Button variant={reason?.action === 'cancel' ? 'danger' : 'primary'} loading={busy} onClick={() => act(reason!.action, { reason: reason!.text })}>{reason?.action === 'cancel' ? 'Cancel letter' : 'Return'}</Button></>}>
        {reason && <Field label="Reason" required><textarea className="input" rows={3} value={reason.text} onChange={(e) => setReason({ ...reason, text: e.target.value })} /></Field>}
        {reason?.action === 'cancel' && <p className="muted mt-2 text-xs">The letter stays on record, marked cancelled.</p>}
      </Modal>
    </Modal>
  );
}

function TemplateEditor({ tpl, onClose, onSaved, fail }: { tpl: LetterTemplate; onClose: () => void; onSaved: () => void; fail: (e: unknown) => void }) {
  const [t, setT] = useState(tpl);
  const [busy, setBusy] = useState(false);
  const sample: Record<string, string> = { COMPANY_NAME: 'Company name', EMPLOYEE_NAME: 'Employee Name', EMPLOYEE_CODE: 'EMP-0000', DESIGNATION: 'Designation', DEPARTMENT: 'Department', BRANCH_NAME: 'Branch', JOINING_DATE: '01 Jan 2026', REPORTING_MANAGER: 'Manager Name', SALARY: '₹00,000', ISSUE_DATE: fmtDate(todayIST()), EFFECTIVE_DATE: '01 Jan 2026', LAST_WORKING_DAY: '31 Jan 2026', DETAILS: 'Additional details appear here.', REF_NO: 'ZKC/HR/XXX/0000/0000' };
  const save = async () => {
    setBusy(true);
    try { const p = { name: t.name, letter_type: t.letter_type, subject: t.subject, body: t.body, active: t.active }; if (tpl.key) await api.put(`/letters/templates/${tpl.key}`, p); else await api.post('/letters/templates', p); onSaved(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} size="xl" title={tpl.key ? `Edit template — ${tpl.name}` : 'New letter template'} subtitle="Sample values are shown in the preview; real values come from the employee when a letter is created."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save template</Button></>}>
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name" required className="sm:col-span-2"><input className="input" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} /></Field>
            <Field label="Type"><select className="input" disabled={!!tpl.builtin} value={t.letter_type} onChange={(e) => setT({ ...t, letter_type: e.target.value })}>{LETTER_TYPES.map((x) => <option key={x}>{x}</option>)}</select></Field>
          </div>
          <Field label="Subject" required><input className="input" value={t.subject} onChange={(e) => setT({ ...t, subject: e.target.value })} /></Field>
          <Field label="Body" required><TokenArea label="Template body" value={t.body} onChange={(v) => setT({ ...t, body: v })} rows={16} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={t.active} onChange={(e) => setT({ ...t, active: e.target.checked })} /> Active (available when creating letters)</label>
        </div>
        <div className="max-h-[70vh] overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-2 dark:border-slate-700"><Letterhead refNo={sample.REF_NO} issueDate={sample.ISSUE_DATE} to={{ name: sample.EMPLOYEE_NAME, code: sample.EMPLOYEE_CODE }} subject={renderTokens(t.subject, sample)} text={renderTokens(t.body, sample)} type={t.letter_type} note="Template preview with sample values" /></div>
      </div>
    </Modal>
  );
}
