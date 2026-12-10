import { useEffect, useState } from 'react';
import { Building2, DatabaseBackup, Download, History, Mail, MapPin, RotateCcw, Save, Send, Settings as Cog, ShieldCheck, ShieldAlert } from 'lucide-react';
import { api, downloadFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Empty, Field, Modal, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';
import { LeafletMap } from '../components/LeafletMap.tsx';

type Tab = 'company' | 'branches' | 'smtp' | 'backup' | 'audit';

function Company() {
  const { reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const { data } = useApi<any>('/settings/company');
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setF(data); }, [data]);
  if (!f) return <Spinner />;
  const b = (k: string) => ({ value: f[k] ?? '', onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const save = async () => { setBusy(true); try { await api.put('/settings/company', f); await reloadMeta(); toast('Company profile saved. It appears on payslips, letters and reports.'); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Card><CardHeader icon={Building2} title="Company profile" subtitle="Printed on payslips, HR letters and reports" actions={<Button size="sm" icon={Save} loading={busy} onClick={save}>Save</Button>} />
      <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Company name" required><input className="input" {...b('name')} /></Field><Field label="Legal name"><input className="input" {...b('legal_name')} /></Field><Field label="Website"><input className="input" {...b('website')} /></Field>
        <Field label="Registered address" className="sm:col-span-2 lg:col-span-3"><input className="input" {...b('address')} /></Field>
        <Field label="Phone"><input className="input" {...b('phone')} /></Field><Field label="HR email"><input className="input" {...b('email')} /></Field><Field label="CIN"><input className="input" {...b('cin')} /></Field>
        <Field label="GSTIN"><input className="input" {...b('gstin')} /></Field><Field label="Company PAN"><input className="input" {...b('pan')} /></Field><Field label="PF establishment code"><input className="input" {...b('pf_code')} /></Field>
        <Field label="ESI employer code"><input className="input" {...b('esi_code')} /></Field><Field label="Authorised signatory"><input className="input" {...b('signatory_name')} /></Field><Field label="Signatory title"><input className="input" {...b('signatory_title')} /></Field>
      </div></Card>
  );
}

function Branches() {
  const { reloadMeta } = useApp();
  const { toast, fail } = useToast();
  const { data, reload } = useApi<any[]>('/branches');
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { await api.patch(`/branches/${edit.id}`, edit); toast('Branch updated.'); setEdit(null); reload(); reloadMeta(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <>
      <Card className="overflow-hidden"><CardHeader icon={MapPin} title="Branch master" subtitle="Canonical master — exactly three active branches. Address, coordinates and geofence radius are editable." />
        {!data ? <Spinner /> : <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Table head={['Branch', 'Code', 'Location', 'Geofence', '']}>{data.map((b) => (
            <tr key={b.id}><td className="td"><p className="font-bold text-slate-900 dark:text-white">{b.name}</p><p className="muted text-xs">{b.address}</p></td><td className="td font-mono text-xs">{b.code}</td><td className="td">{b.city}, {b.state}</td><td className="td">{b.geofence_m} m</td><td className="td"><Button size="sm" variant="secondary" onClick={() => setEdit({ ...b })}>Edit</Button></td></tr>))}</Table>
          <LeafletMap height={300} markers={data.map((b) => ({ lat: b.lat, lng: b.lng, label: b.name, text: 'B', popup: b.code }))} circles={data.map((b) => ({ lat: b.lat, lng: b.lng, radius: b.geofence_m }))} />
        </div>}
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} size="lg" title={edit ? `Edit ${edit.name}` : ''} subtitle="Click the map to move the branch pin" footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button><Button loading={busy} onClick={save}>Save branch</Button></>}>
        {edit && <div className="space-y-3">
          <Field label="Address"><input className="input" value={edit.address ?? ''} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></Field>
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

function Backups() {
  const { toast, fail } = useToast();
  const { data, reload } = useApi<any[]>('/backups');
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<{ name: string; confirm: string } | null>(null);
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
      <PageHeader title="System Settings" icon={Cog} subtitle="Company profile, branch master, SMTP email, backups and the audit trail." actions={<span className="muted flex items-center gap-1.5 text-xs"><ShieldCheck className="size-4 text-emerald-600" />Every change here is audited</span>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'company', label: 'Company Profile' }, { key: 'branches', label: 'Branch Master' }, { key: 'smtp', label: 'SMTP Email' }, { key: 'backup', label: 'Backup & Restore' }, { key: 'audit', label: 'Audit Trail' }]} />
      {tab === 'company' && <Company />}{tab === 'branches' && <Branches />}{tab === 'smtp' && <Smtp />}{tab === 'backup' && <Backups />}{tab === 'audit' && <Audit />}
    </>
  );
}
