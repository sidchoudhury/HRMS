import { useEffect, useState } from 'react';
import { Building2, DatabaseBackup, Landmark, Download, History, Mail, MapPin, RefreshCw, RotateCcw, Save, Send, Settings as Cog, ShieldCheck, ShieldAlert } from 'lucide-react';
import { api, downloadFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { DocRulesPanel } from '../components/DocRules.tsx';
import { Badge, Button, Card, CardHeader, Empty, Field, Modal, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';
import { LeafletMap } from '../components/LeafletMap.tsx';

type Tab = 'company' | 'branches' | 'banks' | 'smtp' | 'backup' | 'audit' | 'docrules';

function ErpCard({ onSynced }: { onSynced: () => void }) {
  const { toast, fail } = useToast();
  const { data, setData } = useApi<any>('/erp/status');
  const [busy, setBusy] = useState(false);
  const sync = async () => { setBusy(true); try { const r = await api.post('/erp/sync-now'); setData(r.status); toast(`Synced from ERP: ${r.result.created.length} new, ${r.result.updated.length} updated branch(es); ${r.result.banks_created?.length ?? 0} new, ${r.result.banks_updated?.length ?? 0} updated bank(s).`); onSynced(); } catch (e) { fail(e); api.get('/erp/status').then(setData).catch(() => {}); } finally { setBusy(false); } };
  const last = data?.last;
  return (
    <Card className="mb-4"><CardHeader icon={RefreshCw} title="ERP connection" subtitle="The Company, Branch and Bank masters are created and maintained in the ERP. HRMS only shows them."
      actions={<Button size="sm" variant="secondary" icon={RefreshCw} loading={busy} disabled={!data?.pull_enabled} title={data?.pull_enabled ? 'Fetch the latest masters from the ERP' : 'Set ERP_SYNC_URL on the server to enable pull'} onClick={sync}>Sync now</Button>} />
      {!data ? <Spinner /> : (
        <div className="flex flex-wrap gap-x-10 gap-y-3 p-5 text-sm">
          <div><p className="label !mb-0.5">ERP push (webhook)</p><Badge tone={data.push_enabled ? 'good' : 'warn'} label={data.push_enabled ? 'Enabled' : 'Not configured'} /></div>
          <div><p className="label !mb-0.5">ERP pull (Sync now)</p><Badge tone={data.pull_enabled ? 'good' : 'warn'} label={data.pull_enabled ? 'Enabled' : 'Not configured'} /></div>
          <div><p className="label !mb-0.5">Last sync</p>{last ? <p><Badge tone={last.status === 'ok' ? 'good' : 'bad'} label={last.status === 'ok' ? 'Successful' : 'Failed'} /> <span className="muted text-xs">{fmtDateTime(last.at)} · {last.source}</span></p> : <p className="muted">Never synced — showing the initial data</p>}</div>
          {last?.status === 'ok' && <div><p className="label !mb-0.5">Last result</p><p className="text-xs">{last.branches_received} branch(es) received · {last.created.length} new · {last.updated.length} updated · {last.deactivated.length} deactivated{last.company_updated ? ' · company updated' : ''}{last.banks_received !== undefined ? ` · ${last.banks_received} bank(s) received, ${last.banks_created.length} new, ${last.banks_updated.length} updated, ${last.banks_deactivated.length} deactivated` : ''}</p></div>}
          {last?.status === 'failed' && <p className="w-full text-xs text-rose-600">{last.error}</p>}
          {!data.push_enabled && !data.pull_enabled && <p className="muted w-full text-xs">To connect: set <code>ERP_SYNC_KEY</code> so the ERP can push to <code>POST /api/v1/integrations/erp/sync</code>, or set <code>ERP_SYNC_URL</code> / <code>ERP_API_KEY</code> so HRMS can pull. See the README.</p>}
        </div>
      )}
    </Card>
  );
}

function Company() {
  const { reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const { data, reload } = useApi<any>('/settings/company');
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setF(data); }, [data]);
  if (!f) return <Spinner />;
  const save = async () => { setBusy(true); try { await api.put('/settings/company', f); await reloadMeta(); toast('Signatory saved.'); } catch (e) { fail(e); } finally { setBusy(false); } };
  const ro = (label: string, k: string, cls = '') => <Field label={label} className={cls}><input className="input" readOnly disabled value={f[k] ?? ''} /></Field>;
  return (
    <>
      <ErpCard onSynced={() => { reload(); reloadMeta(); }} />
      <Card><CardHeader icon={Building2} title="Company profile" subtitle="Synced from the ERP — view only. Printed on payslips, HR letters and reports." actions={<Badge tone="neutral" label="Managed in ERP" />} />
        <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
          {ro('Company name', 'name')}{ro('Legal name', 'legal_name')}{ro('Website', 'website')}
          {ro('Registered address', 'address', 'sm:col-span-2 lg:col-span-3')}
          {ro('Phone', 'phone')}{ro('HR email', 'email')}{ro('CIN', 'cin')}{ro('GSTIN', 'gstin')}{ro('Company PAN', 'pan')}{ro('PF establishment code', 'pf_code')}{ro('ESI employer code', 'esi_code')}
        </div></Card>
      <Card className="mt-4"><CardHeader title="Letter signatory" subtitle="HRMS-only setting: the name printed as authorised signatory on payslips and HR letters" actions={<Button size="sm" icon={Save} loading={busy} onClick={save}>Save</Button>} />
        <div className="grid gap-4 p-5 sm:grid-cols-2"><Field label="Authorised signatory"><input className="input" value={f.signatory_name ?? ''} onChange={(e) => setF({ ...f, signatory_name: e.target.value })} /></Field>
          <Field label="Signatory title"><input className="input" value={f.signatory_title ?? ''} onChange={(e) => setF({ ...f, signatory_title: e.target.value })} /></Field></div></Card>
    </>
  );
}

function Branches() {
  const { reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const { data, reload } = useApi<any[]>('/branches');
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await api.patch(`/branches/${edit.id}`, { lat: edit.lat, lng: edit.lng, geofence_m: edit.geofence_m }); toast('Attendance geofence updated.'); setEdit(null); reload(); reloadMeta(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <>
      <ErpCard onSynced={() => { reload(); reloadMeta(); }} />
      <Card className="overflow-hidden"><CardHeader icon={MapPin} title="Branch master" subtitle="Synced from the ERP — view only. Branches cannot be created, renamed or deleted here; only the HRMS attendance geofence can be positioned." actions={<Badge tone="neutral" label="Managed in ERP" />} />
        {!data ? <Spinner /> : <div className="space-y-4 p-4">
          <Table head={['Branch', 'Code', 'Location', 'Status', 'Geofence', '']}>{data.map((b) => (
            <tr key={b.id}><td className="td"><p className="font-bold text-slate-900 dark:text-white">{b.name}</p><p className="muted text-xs">{b.address}</p></td><td className="td font-mono text-xs">{b.code}</td><td className="td">{[b.city, b.state].filter(Boolean).join(', ')}</td>
              <td className="td"><Badge tone={b.active ? 'good' : 'neutral'} label={b.active ? 'Active' : 'Inactive'} /></td><td className="td">{b.geofence_m} m</td><td className="td"><Button size="sm" variant="secondary" onClick={() => setEdit({ ...b })}>Geofence</Button></td></tr>))}</Table>
          <LeafletMap height={300} markers={data.filter((b) => b.active).map((b) => ({ lat: b.lat, lng: b.lng, label: b.name, text: 'B', popup: b.code }))} circles={data.filter((b) => b.active).map((b) => ({ lat: b.lat, lng: b.lng, radius: b.geofence_m }))} />
        </div>}
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} size="lg" title={edit ? `Attendance geofence — ${edit.name}` : ''} subtitle="Click the map to move the pin. Branch name, code and address come from the ERP." footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button><Button loading={busy} onClick={save}>Save geofence</Button></>}>
        {edit && <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3"><Field label="Latitude"><input type="number" step="any" className="input" value={edit.lat} onChange={(e) => setEdit({ ...edit, lat: e.target.value })} /></Field><Field label="Longitude"><input type="number" step="any" className="input" value={edit.lng} onChange={(e) => setEdit({ ...edit, lng: e.target.value })} /></Field><Field label="Geofence radius (m)"><input type="number" min={50} max={5000} className="input" value={edit.geofence_m} onChange={(e) => setEdit({ ...edit, geofence_m: e.target.value })} /></Field></div>
          <LeafletMap height={280} onPick={(lat, lng) => setEdit((p: any) => ({ ...p, lat: +lat.toFixed(6), lng: +lng.toFixed(6) }))} markers={[{ lat: Number(edit.lat), lng: Number(edit.lng), label: edit.name, text: 'B' }]} circles={[{ lat: Number(edit.lat), lng: Number(edit.lng), radius: Number(edit.geofence_m) || 200 }]} />
        </div>}
      </Modal>
    </>
  );
}

function Smtp() {
  const { toast, fail } = useToast();
  const { data } = useApi<any>('/settings/smtp');
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState('');
  useEffect(() => { if (data) setF({ ...data, pass: '' }); }, [data]);
  if (!f) return <Spinner />;
  const b = (k: string) => ({ value: f[k] ?? '', onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const save = async () => { setBusy('save'); try { const r = await api.put('/settings/smtp', f); setF({ ...r, pass: '' }); toast('SMTP configuration saved.'); } catch (e) { fail(e); } finally { setBusy(''); } };
  const test = async () => { setBusy('test'); try { const r = await api.post('/settings/smtp/test'); toast(r.message); } catch (e) { fail(e); } finally { setBusy(''); } };
  return (
    <Card><CardHeader icon={Mail} title="SMTP email configuration" subtitle="Used for password-reset emails. Without SMTP, HR is notified in-app to issue a temporary password."
      actions={<><Button size="sm" variant="secondary" icon={Send} loading={busy === 'test'} onClick={test}>Send test email</Button><Button size="sm" icon={Save} loading={busy === 'save'} onClick={save}>Save</Button></>} />
      <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="SMTP host"><input className="input" placeholder="smtp.example.com" {...b('host')} /></Field><Field label="Port" hint="465 uses TLS; 587 uses STARTTLS"><input type="number" className="input" {...b('port')} /></Field><Field label="From address"><input className="input" placeholder="hr@zkcindia.com" {...b('from')} /></Field>
        <Field label="Username"><input className="input" autoComplete="off" {...b('user')} /></Field>
        <Field label="Password" hint={f.has_password ? 'A password is stored. Leave blank to keep it.' : 'Stored on the server; never returned to the browser.'}><input type="password" className="input" autoComplete="new-password" placeholder={f.has_password ? '••••••••' : ''} {...b('pass')} /></Field>
      </div></Card>
  );
}

function CompanyList() {
  const { data } = useApi<any[]>('/companies');
  if (!data?.length) return null;
  return (
    <Card className="mt-4 overflow-hidden" data-testid="company-list"><CardHeader icon={Landmark} title="Companies in the ERP" subtitle="Synced from the ERP — view only." actions={<Badge tone="neutral" label="Managed in ERP" />} />
      <Table head={['Code', 'Company', 'Active branches', 'Status']}>{data.map((c) => (
        <tr key={c.id}><td className="td font-mono text-xs">{c.code}</td><td className="td font-semibold">{c.name}</td><td className="td">{c.branches}</td>
          <td className="td"><Badge tone={c.active ? 'good' : 'neutral'} label={c.active ? 'Active' : 'Inactive'} /></td></tr>))}</Table>
    </Card>
  );
}

function Banks() {
  const { reloadMeta } = useApp();
  const { data, reload } = useApi<any[]>('/banks');
  return (
    <>
      <ErpCard onSynced={() => { reload(); reloadMeta(); }} />
      <Card className="overflow-hidden" data-testid="bank-master"><CardHeader icon={Landmark} title="Bank master" subtitle="The company's own bank accounts, synced from the ERP — view only. Used for salary payments. Employees can bank with any bank; these names are also offered when entering employee bank details." actions={<Badge tone="neutral" label="Managed in ERP" />} />
        {!data ? <Spinner /> : !data.length ? <Empty icon={Landmark} title="No banks received yet" hint="Banks are created in the ERP. They appear here after the next ERP sync." /> : (
          <Table head={['Code', 'Bank', 'Bank branch', 'IFSC', 'Company account', 'Status']}>{data.map((b) => (
            <tr key={b.id}><td className="td font-mono text-xs">{b.code}</td><td className="td font-semibold">{b.name}</td><td className="td">{b.branch_name || '—'}</td><td className="td font-mono text-xs">{b.ifsc || '—'}</td><td className="td font-mono text-xs">{b.account_no || '—'}</td>
              <td className="td"><Badge tone={b.active ? 'good' : 'neutral'} label={b.active ? 'Active' : 'Inactive'} /></td></tr>))}</Table>)}
      </Card>
    </>
  );
}

function Backups() {
  const { toast, fail } = useToast();
  const { data, reload } = useApi<any[]>('/backups');
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<{ name: string; confirm: string } | null>(null);
  const { user } = useAuth();
  const demo = useApi<{ removed: boolean; sample_employees: number; demo_logins: number }>('/system/demo-data');
  const [purge, setPurge] = useState<string | null>(null);
  const doPurge = async () => { setBusy(true); try { const r = await api.post('/system/purge-demo-data', { confirm: purge }); const n = Object.values(r.removed as Record<string, number>).reduce((a, b) => a + b, 0); toast(`Demo data removed (${n} rows). Backup: ${r.backup}`); setPurge(null); reload(); demo.reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const create = async () => { setBusy(true); try { const r = await api.post('/backups'); toast(`Backup created: ${r.name}`); reload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const doRestore = async () => { setBusy(true); try { await api.post(`/backups/${restore!.name}/restore`, { confirm: restore!.confirm }); toast('Database restored. Reloading…'); setTimeout(() => window.location.reload(), 1200); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <>
      <Card className="overflow-hidden"><CardHeader icon={DatabaseBackup} title="Backup & restore" subtitle="Atomic SQLite snapshots (VACUUM INTO) stored in the server data directory" actions={<Button size="sm" icon={DatabaseBackup} loading={busy} onClick={create}>Create backup now</Button>} />
        {!data ? <Spinner /> : !data.length ? <Empty icon={DatabaseBackup} title="No backups yet" hint="Create a backup before major changes. A pre-restore backup is always taken automatically." /> : (
          <Table head={['Backup file', 'Created', 'Size', '']}>{data.map((b) => (
            <tr key={b.name}><td className="td font-mono text-xs">{b.name}</td><td className="td">{fmtDateTime(b.created_at)}</td><td className="td">{(b.size / 1024).toFixed(0)} KB</td>
              <td className="td"><div className="flex justify-end gap-1.5"><Button size="sm" variant="secondary" icon={Download} onClick={() => downloadFile(`/backups/${b.name}/download`, b.name).catch(fail)}>Download</Button><Button size="sm" variant="softDanger" icon={RotateCcw} onClick={() => setRestore({ name: b.name, confirm: '' })}>Restore</Button></div></td></tr>))}</Table>)}
      </Card>
      {user?.role === 'super_admin' && demo.data && (
        <Card className="mt-4 overflow-hidden" data-testid="demo-data-card"><CardHeader icon={ShieldAlert} title="Demo data" subtitle={demo.data.removed && !demo.data.sample_employees ? 'No sample data is present in this database.' : `${demo.data.sample_employees} demo employee profile(s) and their records are present.`}
          actions={<Button size="sm" variant="softDanger" data-testid="purge-demo-btn" onClick={() => setPurge('')}>Remove demo data</Button>} />
          <p className="muted px-5 pt-3 pb-4 text-sm">Removes the demo and sample employees (EMP001–EMP012 from the original demo set) with every attendance, leave, payslip, document, GPS and request record belonging to them, and the sample assets, lab tools and welcome announcement. Employees you added, masters, branches and the audit trail are not touched. A backup is taken first.{demo.data.demo_logins ? ' The five demo logins are kept because ENABLE_DEMO_ACCOUNTS=true is set.' : ''}</p>
        </Card>)}
      <Modal open={purge !== null} onClose={() => setPurge(null)} size="sm" title="Remove demo data" footer={<><Button variant="secondary" onClick={() => setPurge(null)}>Cancel</Button><Button variant="danger" loading={busy} disabled={purge !== 'REMOVE DEMO DATA'} onClick={doPurge}>Remove now</Button></>}>
        <div className="space-y-3 text-sm"><p>All records belonging to the demo and sample profiles will be <b>permanently deleted</b>. A safety backup of the current database is taken first, so this can be undone with Restore.</p>
          <Field label="Type REMOVE DEMO DATA to confirm"><input className="input font-mono" data-testid="purge-demo-confirm" value={purge ?? ''} onChange={(e) => setPurge(e.target.value)} /></Field></div>
      </Modal>
      <Modal open={!!restore} onClose={() => setRestore(null)} size="sm" title="Restore database" footer={<><Button variant="secondary" onClick={() => setRestore(null)}>Cancel</Button><Button variant="danger" loading={busy} disabled={restore?.confirm !== 'RESTORE'} onClick={doRestore}>Restore now</Button></>}>
        {restore && <div className="space-y-3 text-sm"><p>This replaces <b>all current data</b> with the contents of <span className="font-mono text-xs">{restore.name}</span>. Changes made after that backup will be lost. A safety backup of the current database is taken first.</p>
          <Field label="Type RESTORE to confirm"><input className="input font-mono" value={restore.confirm} onChange={(e) => setRestore({ ...restore, confirm: e.target.value })} /></Field></div>}
      </Modal>
    </>
  );
}

function Audit() {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const { data, loading } = useApi<{ rows: any[]; chain: { ok: boolean; count: number; brokenAt?: number } | null }>('/audit-logs', { q: term });
  return (
    <Card className="overflow-hidden"><CardHeader icon={History} title="Immutable audit trail" subtitle="Append-only: database triggers block UPDATE / DELETE and every entry is hash-chained to the previous one"
      actions={<>{data?.chain && (data.chain.ok ? <Badge tone="good" label={`Chain verified · ${data.chain.count} entries`} /> : <Badge tone="bad" label={`Chain broken at #${data.chain.brokenAt}`} />)}
        <form onSubmit={(e) => { e.preventDefault(); setTerm(q); }}><input aria-label="Search audit" className="input !w-52 !py-1.5 text-xs" placeholder="Search action / actor… ⏎" value={q} onChange={(e) => setQ(e.target.value)} /></form></>} />
      {loading && !data ? <Spinner /> : !data?.rows.length ? <Empty title="No audit entries match" /> : (
        <Table head={['#', 'Time', 'Actor', 'Action', 'Entity', 'Details', 'Hash']}>{data.rows.map((a) => (
          <tr key={a.id}><td className="td muted text-xs">{a.id}</td><td className="td text-xs whitespace-nowrap">{fmtDateTime(a.at)}</td><td className="td"><p className="font-semibold">{a.actor_name}</p><p className="muted text-[11px]">{a.actor_role}</p></td>
            <td className="td"><Badge tone={a.action.includes('BLOCKED') || a.action.includes('FAILED') ? 'bad' : 'neutral'} label={a.action} /></td><td className="td text-xs">{a.entity}{a.entity_id && <p className="muted font-mono text-[10px]">{a.entity_id}</p>}</td>
            <td className="td muted max-w-sm truncate font-mono text-[11px]" title={a.details}>{a.details}</td><td className="td muted font-mono text-[10px]">{String(a.hash).slice(0, 10)}…</td></tr>))}</Table>)}
    </Card>
  );
}

export default function Settings() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('company');
  if (!can('settings', 'edit')) return <Card><Empty icon={ShieldAlert} title="Read-only access" hint="Only roles with edit permission can change system settings." /></Card>;
  return (
    <>
      <PageHeader title="System Settings" icon={Cog} subtitle="Company, branch and bank masters (synced from the ERP), SMTP email, backups and the audit trail." actions={<span className="muted flex items-center gap-1.5 text-xs"><ShieldCheck className="size-4 text-emerald-600" />Every change here is audited</span>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'company', label: 'Company Master' }, { key: 'branches', label: 'Branch Master' }, { key: 'banks', label: 'Bank Master' }, { key: 'smtp', label: 'SMTP Email' }, { key: 'docrules', label: 'Onboarding Document Rules' }, { key: 'backup', label: 'Backup & Restore' }, { key: 'audit', label: 'Audit Trail' }]} />
      {tab === 'company' && <><Company /><CompanyList /></>}{tab === 'branches' && <Branches />}{tab === 'banks' && <Banks />}{tab === 'smtp' && <Smtp />}{tab === 'docrules' && <DocRulesPanel />}{tab === 'backup' && <Backups />}{tab === 'audit' && <Audit />}
    </>
  );
}
