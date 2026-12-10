import { useEffect, useRef, useState } from 'react';
import { Navigation, Radio, Satellite, Square } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime, fmtTime } from '../lib/format.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, PageHeader, Tabs } from '../components/ui.tsx';
import { LeafletMap } from '../components/LeafletMap.tsx';
import { ResourceView } from '../components/ResourceView.tsx';

export default function Gps() {
  const { user, can } = useAuth();
  const { branches, today, employees } = useApp();
  const { toast, fail } = useToast();
  const [tab, setTab] = useState<'map' | 'events'>('map');
  const [tick, setTick] = useState(0);
  const [sel, setSel] = useState<string>(user!.role === 'employee' ? user!.employee_id ?? '' : '');
  const [date, setDate] = useState(today);
  const latest = useApi<any[]>('/gps/latest', undefined, [tick]);
  const history = useApi<any[]>(sel ? '/gps/history' : null, { employee_id: sel, date }, [tick]);
  const [live, setLive] = useState(false);
  const watch = useRef<number | null>(null);
  const lastSent = useRef(0);

  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 20000); return () => clearInterval(t); }, []);
  useEffect(() => () => { if (watch.current != null) navigator.geolocation.clearWatch(watch.current); }, []);
  const stop = () => { if (watch.current != null) navigator.geolocation.clearWatch(watch.current); watch.current = null; setLive(false); };
  const start = () => {
    if (!navigator.geolocation) { fail(new Error('This browser does not support location sharing.')); return; }
    setLive(true);
    watch.current = navigator.geolocation.watchPosition(async (p) => {
      if (Date.now() - lastSent.current < 15000) return; // throttle: one ping per 15 s
      lastSent.current = Date.now();
      try { const r = await api.post('/gps/pings', { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }); if (r.event) toast(`Geofence ${r.event}: ${r.branch}`); setTick((x) => x + 1); } catch (e) { fail(e); stop(); }
    }, () => { fail(new Error('Location permission was denied or is unavailable.')); stop(); }, { enableHighAccuracy: true, maximumAge: 10000 });
  };
  const scopeBranches = ['super_admin', 'hr', 'finance'].includes(user!.role) ? branches : branches.filter((b) => b.id === user!.branch_id);
  const trail = (history.data ?? []).map((p) => [p.lat, p.lng] as [number, number]);

  return (
    <>
      <PageHeader title="Live GPS Telemetry" icon={Satellite} subtitle="Locations appear only while an employee is actively sharing. Branch geofences generate ENTER / EXIT events."
        actions={can('gps', 'create') && (live ? <Button variant="danger" icon={Square} onClick={stop}>Stop sharing</Button> : <Button icon={Navigation} onClick={start}>Share my live location</Button>)} />
      {live && <div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"><Radio className="size-4 animate-pulse" />Sharing your live location every 15 seconds while this page is open.</div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'map', label: 'Live Map & Route History' }, { key: 'events', label: 'Geofence Events' }]} />
      {tab === 'events' ? <ResourceView collection="geofence-events" /> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Card className="p-3">
            <LeafletMap height={540} fitKey={sel + date}
              circles={scopeBranches.map((b) => ({ lat: b.lat, lng: b.lng, radius: b.geofence_m, label: `${b.name} · ${b.geofence_m} m geofence` }))}
              markers={[...scopeBranches.map((b) => ({ lat: b.lat, lng: b.lng, label: b.name, text: 'B', color: '#0f766e', popup: `${b.code} · branch` })),
                ...(latest.data ?? []).map((p) => ({ lat: p.lat, lng: p.lng, label: p.name, text: p.name.split(' ').map((x: string) => x[0]).slice(0, 2).join(''), color: p.inside ? '#2563eb' : '#d97706', popup: `${p.designation ?? ''} · ${p.inside ? 'inside' : 'outside'} geofence · ${fmtDateTime(p.at)}` }))]}
              lines={trail.length > 1 ? [{ points: trail, color: '#7c3aed' }] : []} />
            <p className="muted mt-2 px-1 text-xs">Blue: inside branch geofence · Amber: outside · Purple line: selected employee's route for {date}. Refreshes every 20 seconds.</p>
          </Card>
          <div className="space-y-4">
            <Card className="overflow-hidden">
              <CardHeader title="Last known positions" subtitle={`${latest.data?.length ?? 0} employee(s) have shared`} />
              {!latest.data?.length ? <Empty title="No location shared yet" hint="Employees share from this page or while out on a gate pass." /> : (
                <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">{latest.data.map((p) => (
                  <li key={p.employee_id}><button onClick={() => setSel(p.employee_id)} className={`flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 ${sel === p.employee_id ? 'bg-violet-50 dark:bg-violet-500/10' : ''}`}>
                    <Avatar name={p.name} size="sm" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{p.name}</span><span className="muted block text-xs">{fmtDateTime(p.at)}</span></span><Badge tone={p.inside ? 'info' : 'warn'} label={p.inside ? 'In geofence' : 'Outside'} /></button></li>
                ))}</ul>
              )}
            </Card>
            <Card className="overflow-hidden">
              <CardHeader title="Route history" />
              <div className="space-y-3 p-4">
                {user!.role !== 'employee' && <select aria-label="Employee" className="input" value={sel} onChange={(e) => setSel(e.target.value)}><option value="">Select employee…</option>{employees.filter((e) => ['super_admin', 'hr', 'finance'].includes(user!.role) || e.branch_id === user!.branch_id).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select>}
                <input aria-label="Date" type="date" className="input" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
                {!sel ? <p className="muted text-xs">Pick an employee to draw their route.</p> : !history.data?.length ? <p className="muted text-xs">No GPS points recorded on this date.</p> : (
                  <ol className="max-h-56 space-y-1 overflow-y-auto text-xs">{history.data.map((p, i) => <li key={i} className="flex justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-slate-800/60"><span className="font-semibold">{fmtTime(p.at)}</span><span className="muted font-mono">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</span><span>{p.inside ? 'in' : 'out'}</span></li>)}</ol>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
