// Generic list / form / detail / workflow UI driven by shared collection definitions.
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Plus, Search, Pencil, Trash2, Eye, Send, ImagePlus, History } from 'lucide-react';
import { COLLECTION_MAP } from '../../shared/collections.ts';
import type { CollectionDef, FieldDef, TransitionDef } from '../../shared/collections.ts';
import { api, fileToDataUrl } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtMonth, inr, titleCase } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, Spinner, Table } from './ui.tsx';

/** Where each record type that other forms pick from is managed (page path and tab). */
const MANAGED_AT: Record<string, { path: string; tab?: string; page: string }> = {
  'perf-cycles': { path: '/performance', tab: 'cycles', page: 'Performance → Cycles' },
  'job-openings': { path: '/recruitment', tab: 'j', page: 'Recruitment → Job Openings' },
  courses: { path: '/training', tab: 'c', page: 'Training → LMS Courses' },
  trainers: { path: '/training', tab: 't', page: 'Training → Trainers' },
  projects: { path: '/tasks', tab: 'projects', page: 'Tasks → Projects' },
  'lab-tools': { path: '/tools-lab', tab: 't', page: 'Tools Lab → Tool Custody' },
};

export interface Rec {
  id: string; collection: string; status: string | null; branch_id: string | null; branch_name: string | null;
  employee_id: string | null; employee_name: string | null; employee_code: string | null; employee_designation: string | null;
  data: Record<string, any>; refs: Record<string, string | null>; created_at: string; updated_at: string; is_mine: boolean;
  _actions: string[]; _can: { edit: boolean; delete: boolean };
}

export function displayValue(f: FieldDef, rec: { data: Record<string, any>; refs?: Record<string, any> }): ReactNode {
  const v = rec.data[f.key];
  if (v === null || v === undefined || v === '') return '—';
  switch (f.type) {
    case 'date': return fmtDate(v);
    case 'month': return fmtMonth(v);
    case 'checkbox': return v ? 'Yes' : 'No';
    case 'ref': return rec.refs?.[f.key] ?? '—';
    case 'number': return f.label.includes('₹') ? inr(v) : String(v);
    case 'image': return <img src={v} alt={f.label} className="max-h-56 rounded-lg border border-slate-200 dark:border-slate-700" />;
    default: return /_at$|^at$/.test(f.key) && /^\d{4}-\d\d-\d\dT/.test(String(v)) ? fmtDateTime(v) : String(v);
  }
}

function EmptyChoice({ text, href, where, children }: { text: string; href?: string; where?: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-amber-400/60 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
      {text}{href && where && <> Add one in <a className="font-semibold underline" href={href} target="_blank" rel="noreferrer">{where}</a> (opens in a new tab), then come back.</>}
      {children}
    </div>
  );
}

/** Pick from another list. When that list is empty the form says so and, if the user may, lets them add an entry right here. */
function RefSelect({ f, value, onChange, options, reload }: { f: FieldDef; value: any; onChange: (v: any) => void; options?: Rec[]; reload?: (created?: Rec) => void }) {
  const { user, can } = useAuth();
  const { fail } = useToast();
  const def = COLLECTION_MAP[f.ref!];
  const where = MANAGED_AT[f.ref!];
  const [adding, setAdding] = useState(false);
  const [vals, setVals] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const mayCreate = !!def && !def.noCreate && can(def.module, 'create') && (!def.manageRoles || def.manageRoles.includes(user!.role));
  const quickFields = (def?.fields ?? []).filter((x) => x.required && !x.computed && !['ref', 'employee', 'image'].includes(x.type));
  const label = (def?.singular ?? f.label).toLowerCase();
  const save = async () => {
    const missing = quickFields.find((x) => vals[x.key] === undefined || vals[x.key] === '');
    if (missing) { fail(new Error(`${missing.label} is required.`)); return; }
    setBusy(true);
    try { const rec = await api.post<Rec>(`/${def.name}`, { data: vals }); reload?.(rec); onChange(rec.id); setAdding(false); setVals({}); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  if (!options) return <select className="input" disabled><option>Loading…</option></select>;
  const form = adding && (
    <div role="group" aria-label={`New ${label}`} className="mt-2 space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700" onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}>
      <p className="text-xs font-semibold">New {label}</p>
      {quickFields.map((x) => <div key={x.key}><span className="label">{x.label}<span className="text-rose-500"> *</span></span><FieldInput f={{ ...x, label: x.label }} value={vals[x.key]} onChange={(v) => setVals((p) => ({ ...p, [x.key]: v }))} ariaLabel={x.label} /></div>)}
      <div className="flex gap-2"><Button type="button" size="sm" loading={busy} aria-label={`Add ${label}`} onClick={(e) => { e.preventDefault(); save(); }}>Add {label}</Button><Button type="button" size="sm" variant="secondary" aria-label="Cancel adding" onClick={(e) => { e.preventDefault(); setAdding(false); }}>Cancel</Button></div>
    </div>
  );
  if (!options.length) return (
    <>
      <EmptyChoice text={`No ${def?.label.toLowerCase() ?? 'options'} have been added yet.`} href={mayCreate ? undefined : where && `${where.path}${where.tab ? `?tab=${where.tab}` : ''}`} where={where?.page}>
        {mayCreate && !adding && <> <button type="button" aria-label={`Add a ${label} now`} className="font-semibold underline" onClick={(e) => { e.preventDefault(); setAdding(true); }}>Add a {label} now</button>{f.required ? '.' : ', or leave this empty.'}</>}
        {!mayCreate && !where && ' Ask your HR administrator to add one.'}
      </EmptyChoice>
      {form}
    </>
  );
  return (
    <>
      <div className="flex gap-2">
        <select className="input" value={value ?? ''} required={f.required} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select…</option>{options.map((o) => <option key={o.id} value={o.id}>{o.data[f.refLabel!]}</option>)}
        </select>
        {mayCreate && !adding && <Button type="button" size="sm" variant="secondary" icon={Plus} onClick={(e) => { e.preventDefault(); setAdding(true); }} aria-label={`Add ${label}`}>New</Button>}
      </div>
      {form}
    </>
  );
}

export function FieldInput({ f, value, onChange, refOptions, onRefCreated, ariaLabel }: { f: FieldDef; value: any; onChange: (v: any) => void; refOptions?: Record<string, Rec[]>; onRefCreated?: (created?: Rec) => void; ariaLabel?: string }) {
  const { employees } = useApp();
  const { fail } = useToast();
  const common = { className: 'input', 'aria-label': ariaLabel, value: value ?? '', required: f.required, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  switch (f.type) {
    case 'textarea': return <textarea {...common} rows={3} maxLength={5000} />;
    case 'number': return <input {...common} type="number" step="any" min={f.min} max={f.max} inputMode="decimal" />;
    case 'date': return <input {...common} type="date" />;
    case 'time': return <input {...common} type="time" />;
    case 'month': return <input {...common} type="month" />;
    case 'email': return <input {...common} type="email" />;
    case 'select': return <select {...common}><option value="">Select…</option>{f.options!.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'employee': return employees.length ? <select {...common}><option value="">Select employee…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select>
      : <EmptyChoice text="No employees yet." href="/employees" where="Employees" />;
    case 'ref': return <RefSelect f={f} value={value} onChange={onChange} options={refOptions?.[f.ref!]} reload={onRefCreated} />;
    case 'checkbox': return <span className="flex items-center gap-2 py-2 text-sm"><input type="checkbox" className="size-4 accent-emerald-600" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> Yes</span>;
    case 'image': return (
      <div className="flex items-center gap-3">
        {value && <img src={value} alt="" className="h-14 rounded-lg border border-slate-200 dark:border-slate-700" />}
        <span className="relative inline-flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300">
          <ImagePlus className="size-4" />{value ? 'Replace image' : 'Upload image (max 2 MB)'}
          <input type="file" accept="image/png,image/jpeg,image/webp" className="absolute inset-0 cursor-pointer opacity-0" onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 2 * 1024 * 1024) { fail(new Error('Image must be smaller than 2 MB.')); return; }
            onChange(await fileToDataUrl(file));
          }} />
        </span>
        {value && <button type="button" className="text-xs font-semibold text-rose-600" onClick={() => onChange(null)}>Remove</button>}
      </div>
    );
    default: return <input {...common} type="text" maxLength={300} />;
  }
}

function useRefOptions(fields: FieldDef[], open: boolean) {
  const [opts, setOpts] = useState<Record<string, Rec[]>>({});
  const refs = [...new Set(fields.filter((f) => f.type === 'ref').map((f) => f.ref!))].join(',');
  useEffect(() => {
    if (!open || !refs) return;
    let live = true;
    Promise.all(refs.split(',').map((r) => api.get<Rec[]>(`/${r}`, { branch: 'all' }).then((d) => [r, d] as const).catch(() => [r, []] as const)))
      .then((pairs) => { if (live) setOpts(Object.fromEntries(pairs)); });
    return () => { live = false; };
  }, [open, refs]);
  const added = (rec?: Rec) => { if (rec) setOpts((p) => ({ ...p, [rec.collection]: [...(p[rec.collection] ?? []), rec] })); };
  return [opts, added] as const;
}

interface Props {
  collection: string;
  title?: string;
  subtitle?: string;
  mineOnly?: boolean;
  hideCreate?: boolean;
  createLabel?: string;
  filter?: (r: Rec) => boolean;
  defaults?: Record<string, any>;
  extraDetail?: (rec: Rec, reload: () => void) => ReactNode;
  headerActions?: ReactNode;
  onChanged?: () => void;
  refreshKey?: unknown;
  embedded?: boolean;
}

export function ResourceView({ collection, title, subtitle, mineOnly, hideCreate, createLabel, filter, defaults, extraDetail, headerActions, onChanged, refreshKey, embedded }: Props) {
  const def: CollectionDef = COLLECTION_MAP[collection];
  const { user, can, isGlobal } = useAuth();
  const { employees, branches } = useApp();
  const { toast, fail } = useToast();
  const { data, loading, error, reload } = useApi<Rec[]>(`/${collection}`, mineOnly ? { mine: 1 } : undefined, [refreshKey]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [scope, setScope] = useState<'all' | 'mine' | 'action'>('all');
  const [form, setForm] = useState<{ rec: Rec | null; values: Record<string, any>; employee_id: string; branch_id: string } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [act, setAct] = useState<{ rec: Rec; t: TransitionDef; values: Record<string, any>; employee_id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState('');

  const isEmployee = user?.role === 'employee';
  const roleOk = !def.manageRoles || def.manageRoles.includes(user!.role);
  const canCreate = !hideCreate && !def.noCreate && can(def.module, 'create') && roleOk;
  const pickOwner = !!def.owner && (def.anyOwner || (!isEmployee && (can(def.module, 'edit') || can(def.module, 'approve') || !!def.manageRoles)));
  const pickBranch = isGlobal && (def.branchField || def.owner === 'optional');
  const editable = def.fields.filter((f) => !f.computed);
  const [refOptions, refAdded] = useRefOptions([...def.fields, ...(act?.t.fields ?? [])], !!form || !!act);
  const statuses = useMemo(() => [...new Set((data ?? []).map((r) => r.status).filter(Boolean))] as string[], [data]);
  const actionable = (data ?? []).filter((r) => r._actions.some((k) => def.transitions?.find((t) => t.key === k)?.by.includes('approver')) && !r.is_mine).length;

  const rows = useMemo(() => (data ?? []).filter((r) => {
    if (filter && !filter(r)) return false;
    if (status && r.status !== status) return false;
    if (scope === 'mine' && !r.is_mine) return false;
    if (scope === 'action' && !(r._actions.length && !r.is_mine)) return false;
    if (!q) return true;
    const hay = [r.employee_name, r.employee_code, r.status, r.branch_name, ...Object.values(r.refs ?? {}), ...def.fields.filter((f) => f.type !== 'image').map((f) => r.data[f.key])].join(' ').toLowerCase();
    return hay.includes(q.toLowerCase());
  }), [data, q, status, scope, filter, def]);
  const detail = detailId ? (data ?? []).find((r) => r.id === detailId) ?? null : null;
  const cols = def.fields.filter((f) => f.table);
  const changed = () => { reload(); onChanged?.(); };

  const openCreate = () => setForm({ rec: null, values: { ...Object.fromEntries(editable.filter((f) => f.type === 'checkbox').map((f) => [f.key, false])), ...defaults },
    employee_id: def.owner === 'required' && !def.anyOwner && !def.manageRoles ? user?.employee_id ?? '' : '', branch_id: '' });
  const openEdit = (rec: Rec) => { setDetailId(null); setForm({ rec, values: Object.fromEntries(editable.map((f) => [f.key, rec.data[f.key]])), employee_id: rec.employee_id ?? '', branch_id: rec.branch_id ?? '' }); };

  async function submitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    try {
      const body = { data: form.values, employee_id: form.employee_id || undefined, branch_id: form.branch_id || null };
      if (form.rec) await api.patch(`/${collection}/${form.rec.id}`, body);
      else await api.post(`/${collection}`, body);
      toast(`${def.singular} ${form.rec ? 'updated' : 'saved'}.`);
      setForm(null);
      changed();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }
  async function runAction(rec: Rec, t: TransitionDef, values: Record<string, any> = {}, employee_id = '') {
    setBusy(true);
    try {
      await api.post(`/${collection}/${rec.id}/transition`, { action: t.key, data: values, employee_id: employee_id || undefined });
      toast(`${def.singular}: ${t.label.toLowerCase()} — done.`);
      setAct(null);
      changed();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }
  const startAction = (rec: Rec, key: string) => {
    const t = def.transitions!.find((x) => x.key === key)!;
    if (t.fields?.length || t.assign || t.tone === 'bad') setAct({ rec, t, values: {}, employee_id: '' });
    else runAction(rec, t);
  };
  async function remove(rec: Rec) {
    if (!window.confirm(`Delete this ${def.singular.toLowerCase()}? This is recorded in the audit trail.`)) return;
    try { await api.del(`/${collection}/${rec.id}`); toast(`${def.singular} deleted.`); setDetailId(null); changed(); } catch (err) { fail(err); }
  }
  async function addComment(rec: Rec) {
    if (!comment.trim()) return;
    try { await api.post(`/${collection}/${rec.id}/comments`, { text: comment }); setComment(''); reload(); } catch (err) { fail(err); }
  }
  const actionButtons = (rec: Rec, size: 'sm' | 'md') => rec._actions.map((k) => {
    const t = def.transitions!.find((x) => x.key === k)!;
    return <Button key={k} size={size} variant={t.tone === 'good' ? 'soft' : t.tone === 'bad' ? 'softDanger' : 'secondary'} onClick={(e) => { e.stopPropagation(); startAction(rec, k); }}>{t.label}</Button>;
  });

  const body = (
    <>
      <CardHeader title={title ?? def.label} subtitle={subtitle ?? `${rows.length} record${rows.length === 1 ? '' : 's'}`}
        actions={<>
          {!!def.owner && !isEmployee && !mineOnly && (
            <div className="flex rounded-xl border border-slate-200 p-0.5 text-xs font-semibold dark:border-slate-700">
              {([['all', 'All'], ['mine', 'Mine'], ['action', `Needs action${actionable ? ` (${actionable})` : ''}`]] as const).map(([k, l]) => (
                <button key={k} onClick={() => setScope(k)} className={`rounded-lg px-2.5 py-1 ${scope === k ? 'bg-emerald-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>{l}</button>
              ))}
            </div>
          )}
          {statuses.length > 1 && <select aria-label="Filter by status" className="input !w-auto !py-1.5 text-xs" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{statuses.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>}
          <div className="relative"><Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-slate-400" /><input aria-label="Search" className="input !w-40 !py-1.5 !pl-8 text-xs" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {headerActions}
          {canCreate && <Button size="sm" icon={Plus} onClick={openCreate}>{createLabel ?? `New ${def.singular}`}</Button>}
        </>} />
      {loading && !data ? <Spinner /> : error ? <ErrorBox message={error} /> : rows.length === 0 ? (
        <Empty title={`No ${def.label.toLowerCase()} found`} hint={canCreate ? `Use “${createLabel ?? `New ${def.singular}`}” to add the first one.` : 'Records you are authorised to see will appear here.'} />
      ) : (
        <Table head={[...(def.owner ? [def.ownerLabel ?? 'Employee'] : []), ...cols.map((c) => c.label), ...(pickBranch && !def.owner ? ['Branch'] : []), ...(def.initial ? ['Status'] : []), 'Updated', '']}>
          {rows.map((r) => (
            <tr key={r.id} onClick={() => setDetailId(r.id)} className="cursor-pointer transition hover:bg-slate-50 dark:hover:bg-slate-800/50">
              {def.owner && <td className="td"><div className="font-semibold text-slate-900 dark:text-white">{r.employee_name ?? <span className="muted font-normal">Unassigned</span>}</div>{r.employee_code && <div className="muted text-xs">{r.employee_code}</div>}</td>}
              {cols.map((c, i) => <td key={c.key} className={`td max-w-64 truncate ${i === 0 && !def.owner ? 'font-semibold text-slate-900 dark:text-white' : ''}`}>{displayValue(c, r)}</td>)}
              {pickBranch && !def.owner && <td className="td">{r.branch_name ?? 'All branches'}</td>}
              {def.initial && <td className="td"><Badge status={r.status} /></td>}
              <td className="td muted text-xs whitespace-nowrap">{fmtDate(r.updated_at)}</td>
              <td className="td"><div className="flex items-center justify-end gap-1.5">{actionButtons(r, 'sm').slice(0, 2)}<Button size="sm" variant="ghost" icon={Eye} aria-label="View" onClick={(e) => { e.stopPropagation(); setDetailId(r.id); }} /></div></td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );

  return (
    <>
      {embedded ? body : <Card className="overflow-hidden">{body}</Card>}

      <Modal open={!!form} onClose={() => setForm(null)} title={`${form?.rec ? 'Edit' : 'New'} ${def.singular}`} size="lg"
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>Cancel</Button><Button loading={busy} onClick={() => (document.getElementById(`f-${collection}`) as HTMLFormElement)?.requestSubmit()}>Save</Button></>}>
        {form && (
          <form id={`f-${collection}`} onSubmit={submitForm} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {pickOwner && !form.rec && (
              <Field label={def.ownerLabel ?? 'Employee'} required={def.owner === 'required'} className="sm:col-span-2">
                <select className="input" required={def.owner === 'required'} value={form.employee_id} onChange={(e) => setForm({ ...form, employee_id: e.target.value })}>
                  <option value="">{def.owner === 'optional' ? 'Unassigned (in store)' : 'Select employee…'}</option>
                  {employees.filter((e) => def.anyOwner ? e.id !== user?.employee_id : user?.role !== 'manager' || e.branch_id === user.branch_id).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code}){e.id === user?.employee_id ? ' — me' : ''}</option>)}
                </select>
              </Field>
            )}
            {pickBranch && !(def.owner && form.employee_id) && (
              <Field label="Branch" className="sm:col-span-2">
                <select className="input" value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}>
                  <option value="">All branches (company-wide)</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
            )}
            {editable.map((f) => (
              <Field key={f.key} label={f.label} required={f.required} hint={f.hint} className={f.type === 'textarea' || f.type === 'image' ? 'sm:col-span-2' : ''}>
                <FieldInput f={f} value={form.values[f.key]} refOptions={refOptions} onRefCreated={refAdded} onChange={(v) => setForm((p) => p && { ...p, values: { ...p.values, [f.key]: v } })} />
              </Field>
            ))}
          </form>
        )}
      </Modal>

      <Modal open={!!detail} onClose={() => setDetailId(null)} size="lg" title={detail ? `${def.singular}${detail.data.pass_no ? ` · ${detail.data.pass_no}` : detail.data.ref_no ? ` · ${detail.data.ref_no}` : ''}` : ''}
        subtitle={detail && <>Created {fmtDateTime(detail.created_at)}{detail.branch_name ? ` · ${detail.branch_name}` : ''}</>}
        footer={detail && <>
          {detail._can.delete && <Button variant="softDanger" icon={Trash2} onClick={() => remove(detail)}>Delete</Button>}
          {detail._can.edit && <Button variant="secondary" icon={Pencil} onClick={() => openEdit(detail)}>Edit</Button>}
          <span className="flex-1" />
          {actionButtons(detail, 'md')}
        </>}>
        {detail && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-3">
              {def.initial && <Badge status={detail.status} />}
              {def.owner && <span className="text-sm font-semibold">{def.ownerLabel ?? 'Employee'}: {detail.employee_name ?? 'Unassigned'} {detail.employee_code && <span className="muted font-normal">({detail.employee_code}{detail.employee_designation ? ` · ${detail.employee_designation}` : ''})</span>}</span>}
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
              {def.fields.map((f) => <div key={f.key} className={f.type === 'textarea' || f.type === 'image' ? 'sm:col-span-2' : ''}><Info label={f.label} value={<span className="whitespace-pre-wrap">{displayValue(f, detail)}</span>} /></div>)}
              {['payment_mode', 'payment_ref', 'payment_date', 'paid_by', 'approved_by', 'reviewer', 'issued_by', 'prepared_by', 'return_condition', 'minutes'].filter((k) => detail.data[k] && !def.fields.some((f) => f.key === k)).map((k) => <Info key={k} label={titleCase(k)} value={k.endsWith('_date') ? fmtDate(detail.data[k]) : String(detail.data[k])} />)}
            </div>
            {extraDetail?.(detail, changed)}
            {!!detail.data.custody?.length && (
              <div><p className="label">Custody history</p><ul className="space-y-1.5 text-sm">{detail.data.custody.map((c: any, i: number) => (
                <li key={i} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/60"><b>{c.employee}</b> ({c.code}) · from {fmtDateTime(c.from)}{c.to ? ` → returned ${fmtDateTime(c.to)}${c.condition ? ` · ${c.condition}` : ''}` : ' · currently held'}</li>))}</ul></div>
            )}
            {!!detail.data.history?.length && (
              <div>
                <p className="label flex items-center gap-1.5"><History className="size-3.5" />Activity trail</p>
                <ol className="space-y-2 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
                  {detail.data.history.map((hh: any, i: number) => (
                    <li key={i} className="relative text-sm"><span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full bg-emerald-500 ring-4 ring-white dark:ring-slate-900" />
                      <b>{hh.action}</b>{hh.to && hh.from ? <> <span className="muted">({titleCase(hh.from)} → {titleCase(hh.to)})</span></> : null} <span className="muted">by {hh.by} · {fmtDateTime(hh.at)}</span>
                      {hh.remarks && <div className="muted text-xs italic">“{hh.remarks}”</div>}</li>
                  ))}
                </ol>
              </div>
            )}
            {def.comments && (
              <div>
                <p className="label">Conversation</p>
                <div className="space-y-2">{(detail.data.comments ?? []).map((c: any, i: number) => <div key={i} className="rounded-xl bg-slate-50 px-3 py-2 text-sm dark:bg-slate-800/60"><b>{c.by}</b> <span className="muted text-xs">· {fmtDateTime(c.at)}</span><div className="whitespace-pre-wrap">{c.text}</div></div>)}</div>
                <div className="mt-2 flex gap-2"><input className="input" placeholder="Write a reply…" value={comment} onChange={(e) => setComment(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addComment(detail); }} /><Button icon={Send} onClick={() => addComment(detail)}>Send</Button></div>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!act} onClose={() => setAct(null)} size="sm" title={act ? `${act.t.label}` : ''} subtitle={act ? `${def.singular}${act.rec.employee_name ? ` · ${act.rec.employee_name}` : ''}` : ''}
        footer={<><Button variant="secondary" onClick={() => setAct(null)}>Cancel</Button><Button loading={busy} variant={act?.t.tone === 'bad' ? 'danger' : 'primary'} onClick={() => (document.getElementById(`a-${collection}`) as HTMLFormElement)?.requestSubmit()}>Confirm</Button></>}>
        {act && (
          <form id={`a-${collection}`} className="space-y-4" onSubmit={(e) => { e.preventDefault(); runAction(act.rec, act.t, act.values, act.employee_id); }}>
            {act.t.assign && (
              <Field label="Employee" required>
                <select className="input" required value={act.employee_id} onChange={(e) => setAct({ ...act, employee_id: e.target.value })}>
                  <option value="">Select employee…</option>{employees.filter((e) => user?.role !== 'manager' || e.branch_id === user.branch_id).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}
                </select>
              </Field>
            )}
            {(act.t.fields ?? []).map((f) => <Field key={f.key} label={f.label} required={f.required}><FieldInput f={f} value={act.values[f.key]} refOptions={refOptions} onRefCreated={refAdded} onChange={(v) => setAct((p) => p && { ...p, values: { ...p.values, [f.key]: v } })} /></Field>)}
            {!act.t.fields?.length && !act.t.assign && <p className="text-sm">Are you sure you want to <b>{act.t.label.toLowerCase()}</b>? This action is recorded in the audit trail.</p>}
            {act.t.fields?.some((f) => f.key === 'payment_ref') && <p className="muted rounded-lg bg-amber-50 p-2.5 text-xs dark:bg-amber-500/10">Record the payment you have already made through the bank or in cash. The HRMS never initiates bank transfers.</p>}
          </form>
        )}
      </Modal>
    </>
  );
}
