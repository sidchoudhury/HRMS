import { useState } from 'react';
import { BadgeCheck, CheckCircle2, Circle, FileCheck2, FileUp, FolderLock, PackageCheck, ShieldCheck, UserPlus, XCircle, Eye, Hourglass, PenLine } from 'lucide-react';
import { api, fileToDataUrl, openFile } from '../lib/api.ts';
import { useApi, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime } from '../lib/format.ts';
import { Avatar, Badge, Bar, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Table } from '../components/ui.tsx';

function useLifecycle(kind: 'onboarding' | 'provisioning') {
  const { user, can } = useAuth();
  const list = useApi<any[]>('/lifecycle');
  // employees (and anyone opening their own record) go straight to their own lifecycle
  const selfOnly = user!.role === 'employee' || !can(kind, kind === 'onboarding' ? 'edit' : 'approve') && !can(kind, 'approve') && user!.role !== 'manager';
  const [sel, setSel] = useState<string | null>(null);
  const id = sel ?? (selfOnly ? user!.employee_id : null);
  const detail = useApi<any>(id ? `/lifecycle/${id}` : null);
  return { list, sel, setSel, id, detail, selfOnly };
}

const TickList = ({ items, onToggle, disabled }: { items: any[]; onToggle: (key: string, done: boolean) => void; disabled: boolean }) => (
  <ul className="space-y-1.5 p-4">
    {items.map((m) => (
      <li key={m.key}>
        <button disabled={disabled} onClick={() => onToggle(m.key, !m.done)} className="flex w-full items-center gap-2.5 rounded-xl border border-slate-200 px-3 py-2.5 text-left text-sm transition enabled:hover:bg-slate-50 disabled:cursor-default dark:border-slate-800 dark:enabled:hover:bg-slate-800">
          {m.done ? <CheckCircle2 className="size-5 shrink-0 text-emerald-600" /> : <Circle className="size-5 shrink-0 text-slate-300 dark:text-slate-600" />}
          <span className={`flex-1 font-medium ${m.done ? 'text-slate-500 line-through' : ''}`}>{m.label}</span>
          {m.done && m.by && <span className="muted hidden text-[11px] sm:block">{m.by} · {fmtDate(m.at)}</span>}
        </button>
      </li>
    ))}
  </ul>
);

export function Onboarding() {
  const { can } = useAuth();
  const { toast, fail } = useToast();
  const { list, setSel, id, detail, selfOnly } = useLifecycle('onboarding');
  const d = detail.data;
  const [up, setUp] = useState<{ type: string; doc_number: string; ifsc: string; bank_name: string; file: File | null } | null>(null);
  const [rej, setRej] = useState<{ id: string; remarks: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = can('onboarding', 'edit') && d && !d.is_self;
  const canVerify = can('onboarding', 'approve') && d && !d.is_self;
  const canUpload = can('onboarding', 'create') && d && (d.is_self || can('onboarding', 'edit'));
  const call = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { detail.setData(await fn()); toast(ok); list.reload(); } catch (e) { fail(e); } finally { setBusy(false); } };

  const upload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!up?.file) { fail(new Error('Choose a PDF, PNG or JPEG file.')); return; }
    if (up.file.size > 3 * 1024 * 1024) { fail(new Error('File must be smaller than 3 MB.')); return; }
    const data_url = await fileToDataUrl(up.file);
    await call(() => api.post(`/lifecycle/${id}/documents`, { ...up, file: undefined, file_name: up.file!.name, data_url }), 'Document uploaded to the vault.');
    setUp(null);
  };

  if (!id) return (
    <>
      <PageHeader title="Onboarding" icon={UserPlus} subtitle="Document vault with mandatory Aadhaar / PAN / Bank KYC, induction milestones and the final HR checklist." />
      <Card className="overflow-hidden">
        <CardHeader title="Onboarding tracker" subtitle="Select an employee to open their onboarding file" />
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : !list.data?.length ? <Empty title="No employees in scope" /> : (
          <Table head={['Employee', 'Branch', 'Joined', 'Mandatory KYC', 'Induction', 'HR checklist', 'Status', '']}>
            {[...list.data].sort((a, b) => Number(a.onboarding_status === 'completed') - Number(b.onboarding_status === 'completed')).map((r) => (
              <tr key={r.employee.id} onClick={() => setSel(r.employee.id)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <td className="td"><div className="flex items-center gap-3"><Avatar name={r.employee.name} size="sm" /><div><p className="font-bold text-slate-900 dark:text-white">{r.employee.name}</p><p className="muted text-xs">{r.employee.code} · {r.employee.designation}</p></div></div></td>
                <td className="td">{r.employee.branch_name}</td><td className="td whitespace-nowrap">{fmtDate(r.employee.doj)}</td>
                <td className="td"><div className="flex gap-1">{r.kyc.map((k: any) => <Badge key={k.type} status={k.status} label={k.type === 'bank' ? 'Bank' : k.type === 'pan' ? 'PAN' : 'Aadhaar'} />)}</div></td>
                <td className="td w-32"><div className="mb-1 text-xs font-semibold">{r.milestones_done}/{r.milestones_total}</div><Bar value={r.milestones_done} max={r.milestones_total} /></td>
                <td className="td w-32"><div className="mb-1 text-xs font-semibold">{r.checklist_done}/{r.checklist_total}</div><Bar value={r.checklist_done} max={r.checklist_total} /></td>
                <td className="td"><Badge status={r.onboarding_status} /></td><td className="td"><Button size="sm" variant="ghost" icon={Eye}>Open</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );

  return (
    <>
      <PageHeader title="Onboarding" icon={UserPlus} subtitle={d ? `${d.employee.name} · ${d.employee.code} · joined ${fmtDate(d.employee.doj)}` : 'Loading…'}
        actions={<>{!selfOnly && <Button variant="secondary" onClick={() => setSel(null)}>← All employees</Button>}
          {canVerify && d.onboarding_status !== 'completed' && <Button icon={BadgeCheck} loading={busy} onClick={() => call(() => api.post(`/lifecycle/${id}/complete-onboarding`), 'Onboarding completed and signed off.')}>Complete onboarding</Button>}</>} />
      {detail.loading && !d ? <Spinner /> : detail.error ? <ErrorBox message={detail.error} /> : d && (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center gap-x-8 gap-y-3 p-5">
            <div className="flex items-center gap-3"><Avatar name={d.employee.name} size="lg" /><div><p className="text-lg font-extrabold">{d.employee.name}</p><p className="muted text-sm">{d.employee.designation} · {d.employee.branch_name}</p></div></div>
            <Info label="Onboarding" value={<Badge status={d.onboarding_status} />} />
            <Info label="Mandatory KYC" value={d.kyc_verified ? <Badge status="verified" label="Aadhaar · PAN · Bank verified" /> : <Badge status="pending" label="Verification pending" />} />
            {d.onboarding_completed_at && <Info label="Signed off" value={`${d.onboarding_completed_by ?? 'HR'} · ${fmtDate(d.onboarding_completed_at)}`} />}
          </Card>
          <Card className="overflow-hidden">
            <CardHeader icon={FolderLock} title="Document vault" subtitle="Aadhaar, PAN and Bank proof are mandatory and must be verified by HR before onboarding can complete"
              actions={canUpload && <Button size="sm" icon={FileUp} onClick={() => setUp({ type: 'aadhaar', doc_number: '', ifsc: '', bank_name: '', file: null })}>Upload document</Button>} />
            <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
              {Object.entries(d.doc_types as Record<string, { label: string; mandatory: boolean }>).map(([type, t]) => {
                const doc = d.documents.find((x: any) => x.type === type);
                return (
                  <div key={type} className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                    <div className="flex items-start justify-between gap-2"><p className="text-sm font-bold">{t.label}</p>{t.mandatory && <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">MANDATORY</span>}</div>
                    {doc ? (
                      <>
                        <p className="muted mt-1 truncate font-mono text-xs">{String(doc.doc_number ?? '').split('|').join(' · ') || '—'}</p>
                        <p className="muted truncate text-xs">{doc.file_name} · {fmtDateTime(doc.uploaded_at)}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5"><Badge status={doc.status} />{doc.verified_by && <span className="muted text-[11px]">by {doc.verified_by}</span>}</div>
                        {doc.remarks && <p className="mt-1 text-xs text-rose-600 italic">“{doc.remarks}”</p>}
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          <Button size="sm" variant="secondary" icon={Eye} onClick={() => openFile(`/documents/${doc.id}/file`).catch(fail)}>View</Button>
                          {canVerify && doc.status !== 'verified' && <Button size="sm" variant="soft" icon={ShieldCheck} loading={busy} onClick={() => call(() => api.post(`/documents/${doc.id}/verify`, { status: 'verified' }), `${t.label} verified.`)}>Verify</Button>}
                          {canVerify && doc.status !== 'rejected' && <Button size="sm" variant="softDanger" icon={XCircle} onClick={() => setRej({ id: doc.id, remarks: '' })}>Reject</Button>}
                        </div>
                      </>
                    ) : <p className="muted mt-2 text-xs">Not uploaded yet.</p>}
                  </div>
                );
              })}
            </div>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><CardHeader icon={FileCheck2} title="Induction milestones" subtitle={`${d.milestones.filter((m: any) => m.done).length} of ${d.milestones.length} completed`} />
              <TickList items={d.milestones} disabled={!canEdit || d.onboarding_status === 'completed' || busy} onToggle={(key, done) => call(() => api.patch(`/lifecycle/${id}/milestones`, { key, done }), 'Milestone updated.')} /></Card>
            <Card><CardHeader icon={BadgeCheck} title="Final HR checklist" subtitle={`${d.checklist.filter((m: any) => m.done).length} of ${d.checklist.length} completed`} />
              <TickList items={d.checklist} disabled={!canEdit || d.onboarding_status === 'completed' || busy} onToggle={(key, done) => call(() => api.patch(`/lifecycle/${id}/checklist`, { key, done }), 'Checklist updated.')} /></Card>
          </div>
        </div>
      )}
      <Modal open={!!up} onClose={() => setUp(null)} size="sm" title="Upload to document vault" footer={<><Button variant="secondary" onClick={() => setUp(null)}>Cancel</Button><Button loading={busy} icon={FileUp} onClick={() => (document.getElementById('doc-form') as HTMLFormElement).requestSubmit()}>Upload</Button></>}>
        {up && d && (
          <form id="doc-form" onSubmit={upload} className="space-y-3">
            <Field label="Document type" required><select className="input" value={up.type} onChange={(e) => setUp({ ...up, type: e.target.value, doc_number: '' })}>{Object.entries(d.doc_types as Record<string, { label: string }>).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
            {up.type === 'aadhaar' && <Field label="Aadhaar number" required hint="12 digits"><input className="input" required inputMode="numeric" maxLength={12} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value })} /></Field>}
            {up.type === 'pan' && <Field label="PAN" required hint="Format ABCDE1234F"><input className="input uppercase" required maxLength={10} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value.toUpperCase() })} /></Field>}
            {up.type === 'bank' && <>
              <Field label="Bank name" required><input className="input" required value={up.bank_name} onChange={(e) => setUp({ ...up, bank_name: e.target.value })} /></Field>
              <Field label="Account number" required><input className="input" required inputMode="numeric" maxLength={18} value={up.doc_number} onChange={(e) => setUp({ ...up, doc_number: e.target.value })} /></Field>
              <Field label="IFSC" required><input className="input uppercase" required maxLength={11} value={up.ifsc} onChange={(e) => setUp({ ...up, ifsc: e.target.value.toUpperCase() })} /></Field>
            </>}
            <Field label="File (PDF / PNG / JPEG, max 3 MB)" required><input type="file" required accept="application/pdf,image/png,image/jpeg" className="input" onChange={(e) => setUp({ ...up, file: e.target.files?.[0] ?? null })} /></Field>
          </form>
        )}
      </Modal>
      <Modal open={!!rej} onClose={() => setRej(null)} size="sm" title="Reject document" footer={<><Button variant="secondary" onClick={() => setRej(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={async () => { await call(() => api.post(`/documents/${rej!.id}/verify`, { status: 'rejected', remarks: rej!.remarks }), 'Document rejected.'); setRej(null); }}>Reject</Button></>}>
        <Field label="Reason (shown to the employee)" required><textarea className="input" rows={3} value={rej?.remarks ?? ''} onChange={(e) => setRej({ ...rej!, remarks: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

export function Provisioning() {
  const { can, user } = useAuth();
  const { toast, fail } = useToast();
  const { list, setSel, id, detail, selfOnly } = useLifecycle('provisioning');
  const d = detail.data;
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState<{ name: string; agree: boolean } | null>(null);
  const [prob, setProb] = useState<{ action: 'confirm' | 'extend'; extend_to: string; remarks: string } | null>(null);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const canEdit = can('provisioning', 'edit') && d && !d.is_self;
  const canProb = can('provisioning', 'approve') && d && !d.is_self && d.probation_status !== 'confirmed';
  const call = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { detail.setData(await fn()); toast(ok); list.reload(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };

  if (!id) return (
    <>
      <PageHeader title="Provisioning / Probation Tracking" icon={PackageCheck} subtitle="IT & asset provisioning checklist, employee acknowledgement, and probation confirmation or extension." />
      <Card className="overflow-hidden">
        <CardHeader title="Provisioning & probation tracker" />
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorBox message={list.error} /> : !list.data?.length ? <Empty title="No employees in scope" /> : (
          <Table head={['Employee', 'Branch', 'Provisioned', 'Acknowledged', 'Probation ends', 'Probation', '']}>
            {[...list.data].sort((a, b) => Number(a.probation_status === 'confirmed') - Number(b.probation_status === 'confirmed')).map((r) => (
              <tr key={r.employee.id} onClick={() => setSel(r.employee.id)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <td className="td"><div className="flex items-center gap-3"><Avatar name={r.employee.name} size="sm" /><div><p className="font-bold text-slate-900 dark:text-white">{r.employee.name}</p><p className="muted text-xs">{r.employee.code} · {r.employee.designation}</p></div></div></td>
                <td className="td">{r.employee.branch_name}</td>
                <td className="td w-36"><div className="mb-1 text-xs font-semibold">{r.provisioned}/{r.provisioning_total} issued</div><Bar value={r.provisioned} max={r.provisioning_total} /></td>
                <td className="td">{r.acknowledged_at ? <Badge status="acknowledged" /> : <Badge status="pending" />}</td>
                <td className="td whitespace-nowrap">{r.probation_status === 'confirmed' ? '—' : fmtDate(r.probation_end)}</td>
                <td className="td"><Badge status={r.probation_status} /></td><td className="td"><Button size="sm" variant="ghost" icon={Eye}>Open</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );

  return (
    <>
      <PageHeader title="Provisioning / Probation Tracking" icon={PackageCheck} subtitle={d ? `${d.employee.name} · ${d.employee.code}` : 'Loading…'} actions={!selfOnly && <Button variant="secondary" onClick={() => setSel(null)}>← All employees</Button>} />
      {detail.loading && !d ? <Spinner /> : detail.error ? <ErrorBox message={detail.error} /> : d && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <Card className="overflow-hidden">
            <CardHeader icon={PackageCheck} title="IT & asset provisioning checklist" subtitle="Any change after acknowledgement asks the employee to acknowledge again" />
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.provisioning.map((p: any) => (
                <li key={p.key} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{p.label}</p><p className="muted text-xs">{p.ref ? `Ref: ${p.ref}` : 'No reference'}{p.by ? ` · ${p.by}, ${fmtDate(p.at)}` : ''}</p></div>
                  <Badge status={p.status} />
                  {canEdit && (
                    <div className="flex items-center gap-1.5">
                      <input aria-label="Reference" className="input !w-32 !py-1.5 text-xs" placeholder="Asset tag / ID" value={refs[p.key] ?? p.ref ?? ''} onChange={(e) => setRefs({ ...refs, [p.key]: e.target.value })} />
                      <select aria-label="Status" className="input !w-auto !py-1.5 text-xs" disabled={busy} value={p.status} onChange={(e) => call(() => api.patch(`/lifecycle/${id}/provisioning`, { key: p.key, status: e.target.value, ref: refs[p.key] ?? p.ref }), 'Provisioning updated.')}>
                        <option value="pending">Pending</option><option value="issued">Issued</option><option value="not_required">Not required</option>
                      </select>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          <div className="space-y-4">
            <Card><CardHeader icon={PenLine} title="Employee acknowledgement" />
              <div className="space-y-3 p-5 text-sm">
                {d.acknowledged_at ? <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-500/10"><p className="font-bold text-emerald-800 dark:text-emerald-300">Acknowledged</p><p className="muted text-xs">Signed as “{d.ack_name}” on {fmtDateTime(d.acknowledged_at)}</p></div>
                  : <p className="muted">Not yet acknowledged by the employee.</p>}
                {d.is_self && !d.acknowledged_at && <Button icon={PenLine} onClick={() => setAck({ name: '', agree: false })}>Acknowledge receipt</Button>}
                {!d.is_self && !d.acknowledged_at && <p className="muted text-xs">Only {d.employee.name} can acknowledge, from their own login.</p>}
              </div>
            </Card>
            <Card><CardHeader icon={Hourglass} title="Probation" />
              <div className="space-y-3 p-5">
                <div className="grid grid-cols-2 gap-3"><Info label="Status" value={<Badge status={d.probation_status} />} /><Info label={d.probation_status === 'confirmed' ? 'Confirmed by' : 'Probation ends'} value={d.probation_status === 'confirmed' ? d.probation_by ?? 'HR' : fmtDate(d.probation_end)} /></div>
                {d.probation_remarks && <p className="muted text-xs italic">“{d.probation_remarks}”</p>}
                {canProb && <div className="flex flex-wrap gap-2">
                  {user!.role !== 'manager' && <Button icon={BadgeCheck} onClick={() => setProb({ action: 'confirm', extend_to: '', remarks: '' })}>Confirm employment</Button>}
                  <Button variant="secondary" onClick={() => setProb({ action: 'extend', extend_to: '', remarks: '' })}>Extend probation</Button></div>}
                {d.is_self && d.probation_status !== 'confirmed' && <p className="muted text-xs">Your probation is reviewed by HR.</p>}
              </div>
            </Card>
          </div>
        </div>
      )}
      <Modal open={!!ack} onClose={() => setAck(null)} size="sm" title="Acknowledge provisioned items" footer={<><Button variant="secondary" onClick={() => setAck(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/lifecycle/${id}/acknowledge`, ack), 'Acknowledgement recorded.')) setAck(null); }}>Sign & acknowledge</Button></>}>
        {ack && d && (
          <div className="space-y-3 text-sm">
            <p>I confirm that I have received the following from ZKC INDIA in working condition and will return them on request or on separation:</p>
            <ul className="list-disc space-y-0.5 pl-5">{d.provisioning.filter((p: any) => p.status === 'issued').map((p: any) => <li key={p.key}>{p.label}{p.ref ? ` (${p.ref})` : ''}</li>)}</ul>
            <label className="flex items-start gap-2 font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-600" checked={ack.agree} onChange={(e) => setAck({ ...ack, agree: e.target.checked })} />I agree to the company asset usage and return policy.</label>
            <Field label={`Type your full name to sign (${d.employee.name})`} required><input className="input" value={ack.name} onChange={(e) => setAck({ ...ack, name: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
      <Modal open={!!prob} onClose={() => setProb(null)} size="sm" title={prob?.action === 'confirm' ? 'Confirm employment' : 'Extend probation'} footer={<><Button variant="secondary" onClick={() => setProb(null)}>Cancel</Button><Button loading={busy} onClick={async () => { if (await call(() => api.post(`/lifecycle/${id}/probation`, prob), prob!.action === 'confirm' ? 'Probation confirmed.' : 'Probation extended.')) setProb(null); }}>Submit</Button></>}>
        {prob && <div className="space-y-3">
          {prob.action === 'extend' && <Field label="New probation end date" required><input type="date" className="input" min={d?.probation_end} value={prob.extend_to} onChange={(e) => setProb({ ...prob, extend_to: e.target.value })} /></Field>}
          <Field label="Remarks" required={prob.action === 'extend'}><textarea className="input" rows={3} value={prob.remarks} onChange={(e) => setProb({ ...prob, remarks: e.target.value })} /></Field>
        </div>}
      </Modal>
    </>
  );
}
