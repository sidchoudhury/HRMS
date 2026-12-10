import { useState } from 'react';
import { DoorOpen, MapPin, Navigation, Plus, Route } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, Field, Info, Modal, PageHeader } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';
import { LeafletMap, haversineKm } from '../components/LeafletMap.tsx';
import type { MapMarker } from '../components/LeafletMap.tsx';

const STEPS = ['pending', 'approved', 'out', 'returned', 'verified'];
const STEP_LABEL: Record<string, string> = { pending: 'Requested', approved: 'Approved', out: 'Out', returned: 'Returned', verified: 'Return verified' };

/** Live route: origin branch → destination, plus the employee's shared GPS trail while out */
function RouteMap({ rec }: { rec: Rec }) {
  const { branches, employees } = useApp();
  const emp = employees.find((e) => e.id === rec.employee_id);
  const origin = branches.find((b) => b.id === (rec.branch_id ?? emp?.branch_id));
  const trail = useApi<any[]>(rec.data.out_at ? '/gps/history' : null, { employee_id: rec.employee_id, date: rec.data.date });
  const d = rec.data;
  const hasDest = d.dest_lat != null && d.dest_lng != null;
  const pings = (trail.data ?? []).filter((p) => p.at >= d.out_at && (!d.returned_at || p.at <= d.returned_at));
  const markers: MapMarker[] = [];
  if (origin) markers.push({ lat: origin.lat, lng: origin.lng, label: origin.name, text: 'A', color: '#059669', popup: 'Origin branch' });
  if (hasDest) markers.push({ lat: d.dest_lat, lng: d.dest_lng, label: d.destination, text: 'B', color: '#dc2626', popup: d.address ?? d.visit_type });
  const last = pings.at(-1);
  if (last) markers.push({ lat: last.lat, lng: last.lng, label: rec.employee_name ?? 'Employee', text: '●', color: '#2563eb', popup: `Last shared location · ${fmtDateTime(last.at)}` });
  const km = origin && hasDest ? haversineKm([origin.lat, origin.lng], [d.dest_lat, d.dest_lng]) : null;
  const idx = STEPS.indexOf(rec.status ?? '');
  return (
    <div className="space-y-3">
      {idx >= 0 && (
        <ol className="flex items-center">
          {STEPS.map((s, i) => (
            <li key={s} className="flex flex-1 items-center last:flex-none">
              <span className={`flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${i <= idx ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-500 dark:bg-slate-700'}`}>{i + 1}</span>
              <span className={`ml-1.5 hidden text-[11px] font-semibold sm:block ${i <= idx ? '' : 'muted'}`}>{STEP_LABEL[s]}</span>
              {i < STEPS.length - 1 && <span className={`mx-2 h-0.5 flex-1 rounded ${i < idx ? 'bg-emerald-500' : 'bg-slate-200 dark:bg-slate-700'}`} />}
            </li>
          ))}
        </ol>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Info label="Approved by" value={d.approved_by ?? '—'} /><Info label="Out at" value={fmtDateTime(d.out_at)} /><Info label="Returned at" value={fmtDateTime(d.returned_at)} />
        <Info label="Straight-line distance" value={km != null ? `${km.toFixed(2)} km` : 'Destination not pinned'} />
      </div>
      {origin && (hasDest || pings.length > 0) ? (
        <>
          <LeafletMap height={300} markers={markers} circles={[{ lat: origin.lat, lng: origin.lng, radius: origin.geofence_m, label: `${origin.name} geofence` }]}
            lines={[...(hasDest ? [{ points: [[origin.lat, origin.lng], [d.dest_lat, d.dest_lng]] as [number, number][], dashed: true, color: '#64748b' }] : []), { points: pings.map((p) => [p.lat, p.lng] as [number, number]), color: '#2563eb' }]} />
          <p className="muted flex items-center gap-1.5 text-xs"><Route className="size-3.5" />Dashed line: planned route (A → B). Blue line: GPS trail shared by the employee while out ({pings.length} point{pings.length === 1 ? '' : 's'}).</p>
        </>
      ) : <p className="muted rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/50">No destination coordinates were pinned for this pass, so the route map is unavailable.</p>}
    </div>
  );
}

export default function GatePass() {
  const { user, can } = useAuth();
  const { branches, today } = useApp();
  const { toast, fail } = useToast();
  const [key, setKey] = useState(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const blank = { visit_type: 'Customer Visit', destination: '', address: '', dest_lat: null as number | null, dest_lng: null as number | null, date: today, expected_out: '', expected_return: '', purpose: '' };
  const [f, setF] = useState(blank);
  const origin = branches.find((b) => b.id === user?.branch_id);
  const mine = useApi<Rec[]>('/gate-passes', { mine: 1 }, [key]);
  const active = (mine.data ?? []).find((r) => r.status === 'out');
  const [sharing, setSharing] = useState(false);

  const pickBranch = (id: string) => { const b = branches.find((x) => x.id === id); if (b) setF({ ...f, destination: b.name, address: b.address, dest_lat: b.lat, dest_lng: b.lng }); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try { await api.post('/gate-passes', { data: f }); toast('Gate pass requested. Your branch manager has been notified.'); setOpen(false); setF({ ...blank, date: today }); setKey((k) => k + 1); } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const share = () => {
    if (!navigator.geolocation) { fail(new Error('This browser does not support location sharing.')); return; }
    setSharing(true);
    navigator.geolocation.getCurrentPosition(async (p) => {
      try { const r = await api.post('/gps/pings', { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }); toast(`Location shared — ${r.inside ? 'inside' : `${(r.distance_m / 1000).toFixed(2)} km from`} ${r.branch}.`); setKey((k) => k + 1); } catch (err) { fail(err); } finally { setSharing(false); }
    }, () => { setSharing(false); fail(new Error('Location permission was denied.')); }, { enableHighAccuracy: true, timeout: 10000 });
  };

  return (
    <>
      <PageHeader title="Staff Movement & Pass" icon={DoorOpen} subtitle="Gate pass workflow: request → Manager / Super Admin approval → departure → return → return verification."
        actions={can('gate_pass', 'create') && <Button icon={Plus} onClick={() => setOpen(true)}>Request Gate Pass</Button>} />
      {active && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-violet-300 p-4 dark:border-violet-700">
          <div><p className="text-sm font-bold">You are currently out on gate pass {active.data.pass_no}</p><p className="muted text-xs">{active.data.destination} · out since {fmtDateTime(active.data.out_at)}. Share your location so your manager can follow the route.</p></div>
          <Button variant="secondary" icon={Navigation} loading={sharing} onClick={share}>Share my live location</Button>
        </Card>
      )}
      <ResourceView collection="gate-passes" hideCreate refreshKey={key} onChanged={() => setKey((k) => k + 1)} extraDetail={(rec) => <RouteMap rec={rec} />}
        subtitle={can('gate_pass', 'approve') ? 'Approve requests and verify returns for your scope. You cannot approve your own pass.' : 'Mark departure and return from the pass once it is approved.'} />

      <Modal open={open} onClose={() => setOpen(false)} size="xl" title="Request Gate Pass" subtitle={origin ? `From ${origin.name} (${origin.code})` : undefined}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} onClick={() => (document.getElementById('gp-form') as HTMLFormElement).requestSubmit()}>Submit for approval</Button></>}>
        <form id="gp-form" onSubmit={submit} className="grid gap-5 lg:grid-cols-2">
          <div className="grid content-start gap-4 sm:grid-cols-2">
            <Field label="Visit type" required><select className="input" value={f.visit_type} onChange={(e) => setF({ ...f, visit_type: e.target.value, destination: '', address: '', dest_lat: null, dest_lng: null })}><option>Customer Visit</option><option>Branch Visit</option></select></Field>
            {f.visit_type === 'Branch Visit'
              ? <Field label="Destination branch" required><select className="input" required value={branches.find((b) => b.name === f.destination)?.id ?? ''} onChange={(e) => pickBranch(e.target.value)}><option value="">Select branch…</option>{branches.filter((b) => b.id !== user?.branch_id).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
              : <Field label="Customer / site name" required><input className="input" required value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} /></Field>}
            <Field label="Destination address" className="sm:col-span-2"><input className="input" value={f.address ?? ''} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
            <Field label="Date" required><input type="date" className="input" required min={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-2"><Field label="Out" required><input type="time" className="input" required value={f.expected_out} onChange={(e) => setF({ ...f, expected_out: e.target.value })} /></Field><Field label="Return" required><input type="time" className="input" required value={f.expected_return} onChange={(e) => setF({ ...f, expected_return: e.target.value })} /></Field></div>
            <Field label="Purpose of visit" required className="sm:col-span-2"><textarea className="input" rows={3} required value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
          </div>
          <div>
            <p className="label flex items-center gap-1.5"><MapPin className="size-3.5" />Pin the destination — click on the map</p>
            <LeafletMap height={320} onPick={(lat, lng) => setF((p) => ({ ...p, dest_lat: +lat.toFixed(6), dest_lng: +lng.toFixed(6) }))}
              markers={[...(origin ? [{ lat: origin.lat, lng: origin.lng, label: origin.name, text: 'A' }] : []), ...(f.dest_lat != null && f.dest_lng != null ? [{ lat: f.dest_lat, lng: f.dest_lng, label: f.destination || 'Destination', text: 'B', color: '#dc2626' }] : [])]}
              lines={origin && f.dest_lat != null && f.dest_lng != null ? [{ points: [[origin.lat, origin.lng], [f.dest_lat, f.dest_lng]], dashed: true, color: '#64748b' }] : []} />
            <p className="muted mt-2 text-xs">{f.dest_lat != null ? <>Pinned at {f.dest_lat}, {f.dest_lng}{origin && f.dest_lng != null ? ` · ${haversineKm([origin.lat, origin.lng], [f.dest_lat, f.dest_lng]).toFixed(2)} km from branch` : ''} <Badge tone="good" label="Route ready" /></> : 'Optional, but needed for the live route map.'}</p>
          </div>
        </form>
      </Modal>
    </>
  );
}
