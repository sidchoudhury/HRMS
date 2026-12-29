import { useEffect, useRef, useState } from 'react';
import { Activity, CircleDot, Footprints, LocateFixed, LogIn, LogOut, MapPin, Navigation, Pencil, Plus, Radio, Route, Satellite, ShieldCheck, Square, Users } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDateTime, fmtTime } from '../lib/format.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Tabs } from '../components/ui.tsx';
import { LeafletMap } from '../components/LeafletMap.tsx';
import type { MapCircle, MapMarker } from '../components/LeafletMap.tsx';

type Tab = 'live' | 'routes' | 'visits' | 'geofences' | 'events';
const initials = (n: string) => n.split(' ').map((x) => x[0]).slice(0, 2).join('');
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m} m`);
const REASONS: Record<string, string> = {
  gate_pass_returned: 'Returned from gate pass', gate_pass_verified: 'Gate pass return verified', gate_pass_cancelled: 'Gate pass cancelled', day_ended: 'Day ended',
  site_visit_completed: 'Site visit completed', site_visit_cancelled: 'Site visit cancelled', punched_out: 'Punched out', stopped_by_employee: 'Stopped by employee',
};
const reasonText = (r?: string | null) => (r ? REASONS[r] ?? r : '—');

/** the signed-in employee's own consent-based tracking: start, stop, and send this device's location while the page is open */
function MyTracking({ onChange }: { onChange: () => void }) {
  const { toast, fail } = useToast();
  const cur = useApi<any>('/gps/sessions/current');
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [last, setLast] = useState<any>(null);
  const watch = useRef<number | null>(null);
  const lastSent = useRef(0);
  const s = cur.data?.session;

  const stopWatch = () => { if (watch.current != null) navigator.geolocation.clearWatch(watch.current); watch.current = null; setSending(false); };
  useEffect(() => () => stopWatch(), []);
  useEffect(() => { if (!s) stopWatch(); }, [s?.id]); // eslint-disable-line
  const send = () => {
    if (!navigator.geolocation) { fail(new Error('This browser does not support location sharing.')); return; }
    setSending(true);
    watch.current = navigator.geolocation.watchPosition(async (p) => {
      if (Date.now() - lastSent.current < 15000) return; // one ping per 15 s at most
      lastSent.current = Date.now();
      try {
        const r = await api.post('/gps/pings', { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
        setLast({ ...r, at: new Date().toISOString(), accuracy: p.coords.accuracy });
        for (const e of r.events ?? []) toast(`Geofence ${e.event}: ${e.branch_name}`);
        onChange();
      } catch (e: any) { if (e?.status === 409) { stopWatch(); cur.reload(); toast('Tracking session ended — location is no longer being sent.'); } else fail(e); }
    }, () => { fail(new Error('Location permission was denied or is unavailable on this device.')); stopWatch(); }, { enableHighAccuracy: true, maximumAge: 10000 });
  };
  const start = async () => {
    setBusy(true);
    try {
      const o = cur.data.options.find((x: any) => `${x.source}:${x.source_id}` === pick);
      await api.post('/gps/sessions', { consent: true, ...(o ? { source: o.source, source_id: o.source_id } : {}), device: 'browser' });
      toast('Tracking started. Keep this page open to send your location.'); setOpen(false); setConsent(false); cur.reload(); onChange(); send();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const stop = async () => {
    setBusy(true);
    try { await api.post(`/gps/sessions/${s.id}/stop`, {}); stopWatch(); toast('Tracking stopped.'); cur.reload(); onChange(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  if (!cur.data?.linked) return null;
  const ready = (cur.data.options ?? []).filter((o: any) => o.ready);
  return (
    <>
      {s ? (
        <div data-testid="tracking-banner" className="mb-4 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-2 font-bold"><Radio className="size-4 animate-pulse" />Tracking ON since {fmtTime(s.started_at)} · {s.source_label}</p>
            <div className="flex gap-2">
              {!sending && <Button size="sm" variant="secondary" icon={Navigation} onClick={send}>Send location from this device</Button>}
              <Button size="sm" variant="danger" icon={Square} loading={busy} onClick={stop}>Stop tracking</Button>
            </div>
          </div>
          <p className="mt-1 text-xs">{sending ? 'This device is sending its location every 15 seconds' : 'This device is not sending location right now'}
            {last ? ` · last sent ${fmtTime(last.at)}, accuracy ±${Math.round(last.accuracy)} m${last.low_accuracy ? ' (low accuracy — excluded from distance)' : ''}` : ''}.
            {' '}Browser location works only while this page stays open in the foreground; locking the phone or switching apps pauses it. Tracking stops automatically on your return, when you punch out, or at the end of the day.</p>
        </div>
      ) : (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="flex items-center gap-2"><ShieldCheck className="size-4 text-slate-500" /><span><b>Tracking OFF.</b> <span className="muted">Your location is recorded only during an authorised field movement, after you consent.</span></span></p>
          <Button size="sm" icon={LocateFixed} onClick={() => { setPick(ready[0] ? `${ready[0].source}:${ready[0].source_id}` : ''); setOpen(true); }}>Start tracking</Button>
        </div>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Start location tracking" subtitle="Consent-based tracking for one field movement"
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button icon={LocateFixed} loading={busy} disabled={!consent || !pick} onClick={start}>Start tracking</Button></>}>
        <div className="space-y-4 text-sm">
          <div>
            <p className="label">Authorised movement</p>
            {!cur.data.options.length ? <p className="muted">No gate pass or site visit for today. Request a gate pass (and mark departure) or plan a site visit first.</p> : (
              <ul className="space-y-2">{cur.data.options.map((o: any) => {
                const k = `${o.source}:${o.source_id}`;
                return (
                  <li key={k}><label className={`flex items-start gap-3 rounded-xl border px-3 py-2 ${o.ready ? 'cursor-pointer border-slate-200 dark:border-slate-700' : 'border-dashed border-slate-200 opacity-60 dark:border-slate-800'}`}>
                    <input type="radio" name="gps-src" disabled={!o.ready} checked={pick === k} onChange={() => setPick(k)} className="mt-1" />
                    <span><span className="block font-semibold">{o.label}</span><span className="muted text-xs">{o.hint}</span></span>
                  </label></li>
                );
              })}</ul>
            )}
          </div>
          <label className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" data-testid="gps-consent" />
            <span>I consent to ZKC INDIA recording this device's location for this movement only. It is visible to me, my branch manager, HR and the Super Administrator, kept for {cur.data.retention_days} days, and tracking stops automatically on my return, punch-out or at the end of the day. I can stop it at any time.</span>
          </label>
          <p className="muted text-xs">This web app uses the browser's location, which pauses when the page is closed or in the background. Continuous background tracking needs the native mobile app integration, which is not part of this system yet.</p>
        </div>
      </Modal>
    </>
  );
}

function LivePanel({ bf, tick, siteCircles, branchCircles }: { bf: string; tick: number; siteCircles: MapCircle[]; branchCircles: MapCircle[] }) {
  const dash = useApi<any>('/gps/dashboard', { branch: bf === 'all' ? undefined : bf }, [tick, bf]);
  const latest = useApi<any[]>('/gps/latest', { branch: bf === 'all' ? undefined : bf }, [tick, bf]);
  const [sel, setSel] = useState<string>('');
  const rows = latest.data ?? [];
  const pick = rows.find((r) => r.employee_id === sel);
  const d = dash.data;
  const color = (r: any) => (r.tracking === 'stale' ? '#64748b' : r.inside_any ? '#2563eb' : '#d97706');
  const markers: MapMarker[] = [
    ...branchCircles.map((c) => ({ lat: c.lat, lng: c.lng, label: c.label ?? 'Branch', text: 'B', color: '#0f766e' })),
    ...rows.filter((r) => r.lat != null).map((r) => ({ lat: r.lat, lng: r.lng, label: r.name, text: initials(r.name), color: color(r), onClick: () => setSel(r.employee_id),
      popup: `${r.code} · ${r.tracking === 'stale' ? 'no update for 5+ min' : 'live'} · ${fmtTime(r.at)}${r.accuracy != null ? ` · ±${Math.round(r.accuracy)} m` : ''}` })),
  ];
  return (
    <>
      {dash.error ? <ErrorBox message={dash.error} /> : !d ? <Spinner /> : (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6" data-testid="gps-stats">
          <Stat label="Active tracking" value={d.active_tracking} icon={Radio} tone="emerald" hint={`${d.stale} stale · ${d.no_fix} awaiting fix`} />
          <Stat label="Field employees today" value={d.total_field_employees} icon={Users} tone="sky" hint={d.definitions.total_field_employees} />
          <Stat label="Inside geofence" value={d.inside_geofence} icon={CircleDot} tone="violet" hint="Branch or site geofence" />
          <Stat label="Outside geofence" value={d.outside_geofence} icon={MapPin} tone="amber" />
          <Stat label="Active field visits" value={d.active_field_visits} icon={Footprints} tone="rose" hint={d.definitions.active_field_visits} />
          <Stat label="Tracking sessions today" value={d.tracking_sessions_today} icon={Activity} tone="slate" />
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="p-3" data-testid="live-map">
          <LeafletMap height={520} fitKey={'live' + bf} circles={[...branchCircles, ...siteCircles]} markers={markers} />
          <p className="muted mt-2 px-1 text-xs">Only employees in an active, consented tracking session appear. Blue: inside a geofence · Amber: outside · Grey: no update for 5+ minutes (page closed or signal lost). Green circles: branch geofences · Violet: site geofences. Refreshes every 20 seconds.</p>
        </Card>
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHeader title="Being tracked now" subtitle={`${rows.length} active session(s)`} />
            {latest.error ? <ErrorBox message={latest.error} /> : !rows.length ? <Empty title="Nobody is being tracked" hint="Tracking starts only when an employee consents after departing on a gate pass or during a planned site visit." /> : (
              <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">{rows.map((r) => (
                <li key={r.session_id}><button onClick={() => setSel(r.employee_id)} className={`flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 ${sel === r.employee_id ? 'bg-violet-50 dark:bg-violet-950/40' : ''}`}>
                  <Avatar name={r.name} empId={r.employee_id} size="sm" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{r.name}</span><span className="muted block text-xs">{r.at ? fmtDateTime(r.at) : 'Awaiting first location fix'}</span></span>
                  <Badge status={r.tracking === 'live' ? (r.inside_any ? 'inside' : 'outside') : 'offline'} label={r.tracking === 'no_fix' ? 'No fix' : r.tracking === 'stale' ? 'Stale' : r.inside_any ? 'Inside' : 'Outside'} />
                </button></li>
              ))}</ul>
            )}
          </Card>
          {pick && (
            <Card className="overflow-hidden" data-testid="employee-panel">
              <CardHeader title={pick.name} subtitle={`${pick.code} · ${pick.designation ?? ''}`} actions={<Button size="sm" variant="ghost" onClick={() => setSel('')}>Close</Button>} />
              <div className="grid grid-cols-2 gap-3 p-4">
                <Info label="Branch" value={pick.branch_name} />
                <Info label="Tracking" value={<Badge status={pick.tracking === 'live' ? 'active' : 'offline'} label={pick.tracking === 'live' ? 'Live' : pick.tracking === 'stale' ? 'Stale (5+ min)' : 'No location yet'} />} />
                <Info label="Authorised by" value={pick.source_label} />
                <Info label="Session started" value={fmtDateTime(pick.started_at)} />
                <Info label="Last update" value={pick.at ? fmtDateTime(pick.at) : 'Unavailable'} />
                <Info label="Accuracy" value={pick.accuracy != null ? `±${Math.round(pick.accuracy)} m` : 'Not reported'} />
                <Info label="Position" value={pick.lat != null ? <span className="font-mono text-xs">{pick.lat.toFixed(5)}, {pick.lng.toFixed(5)}</span> : 'Unavailable'} />
                <Info label="Geofence" value={pick.at == null ? '—' : [pick.inside ? 'Inside branch' : 'Outside branch', ...pick.inside_sites].join(' · ')} />
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function RoutesPanel({ isSelfOnly, siteCircles }: { isSelfOnly: boolean; siteCircles: MapCircle[] }) {
  const { user } = useAuth();
  const { today, employees } = useApp();
  const [emp, setEmp] = useState(isSelfOnly ? user!.employee_id ?? '' : '');
  const [date, setDate] = useState(today);
  const [sid, setSid] = useState('');
  const sessions = useApi<any[]>(emp ? '/gps/sessions' : null, { employee_id: emp, date }, [emp, date]);
  const route = useApi<any>(sid ? `/gps/sessions/${sid}/route` : null, undefined, [sid]);
  useEffect(() => { setSid(''); }, [emp, date]);
  useEffect(() => { if (!sid && sessions.data?.length) setSid(sessions.data[sessions.data.length - 1].id); }, [sessions.data]); // eslint-disable-line
  const r = route.data;
  const st = r?.stats;
  const good = (r?.points ?? []).filter((p: any) => p.accuracy == null || p.accuracy <= st.low_accuracy_threshold_m).map((p: any) => [p.lat, p.lng] as [number, number]);
  const markers: MapMarker[] = !st ? [] : [
    ...(st.start ? [{ lat: st.start.lat, lng: st.start.lng, label: 'Start', text: 'S', color: '#059669', popup: fmtDateTime(st.start.at) }] : []),
    ...(st.end && good.length > 1 ? [{ lat: st.end.lat, lng: st.end.lng, label: 'End', text: 'E', color: '#dc2626', popup: fmtDateTime(st.end.at) }] : []),
    ...st.stops.map((s: any, i: number) => ({ lat: s.lat, lng: s.lng, label: `Stop ${i + 1}`, text: String(i + 1), color: '#7c3aed', popup: `${fmtTime(s.from)}–${fmtTime(s.to)} · ${s.minutes} min` })),
    ...r.points.filter((p: any) => p.accuracy != null && p.accuracy > st.low_accuracy_threshold_m).map((p: any) => ({ lat: p.lat, lng: p.lng, label: 'Low-accuracy point', text: '?', color: '#94a3b8', popup: `±${Math.round(p.accuracy)} m · ${fmtTime(p.at)} · not used for distance` })),
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <Card className="space-y-3 p-4">
        {!isSelfOnly && (
          <Field label="Employee"><select aria-label="Employee" className="input" value={emp} onChange={(e) => setEmp(e.target.value)}>
            <option value="">Select employee…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}
          </select></Field>
        )}
        <Field label="Date"><input aria-label="Date" type="date" className="input" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <div>
          <p className="label">Tracking sessions</p>
          {!emp ? <p className="muted text-xs">Pick an employee.</p> : sessions.error ? <ErrorBox message={sessions.error} /> : !sessions.data ? <Spinner /> : !sessions.data.length ? <p className="muted text-xs">No tracking session on this date.</p> : (
            <ul className="space-y-1.5">{sessions.data.map((s) => (
              <li key={s.id}><button onClick={() => setSid(s.id)} className={`w-full rounded-xl border px-3 py-2 text-left text-xs ${sid === s.id ? 'border-violet-400 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/40' : 'border-slate-200 dark:border-slate-800'}`}>
                <span className="flex items-center justify-between gap-2"><b>{fmtTime(s.started_at)} – {s.stopped_at ? fmtTime(s.stopped_at) : 'now'}</b><Badge status={s.status} /></span>
                <span className="muted block">{s.source_label} · {s.points} point(s){s.stop_reason ? ` · ${reasonText(s.stop_reason)}` : ''}</span>
              </button></li>
            ))}</ul>
          )}
        </div>
      </Card>
      <div className="space-y-4">
        <Card className="p-3">
          <LeafletMap height={460} fitKey={sid} circles={siteCircles} markers={markers} lines={good.length > 1 ? [{ points: good, color: '#7c3aed' }] : []} />
          {r?.note && <p className="mt-2 px-1 text-xs font-semibold text-amber-700 dark:text-amber-300">{r.note}</p>}
        </Card>
        {st && (
          <Card data-testid="route-stats">
            <CardHeader icon={Route} title="Route summary" subtitle={`${r.employee.name} · ${r.session.source_label}`} />
            <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
              <Info label="Distance" value={km(st.distance_m)} />
              <Info label="Duration (first to last point)" value={`${st.duration_minutes} min`} />
              <Info label="Points" value={`${st.used_points} used of ${st.total_points}`} />
              <Info label="Low-accuracy points" value={`${st.low_accuracy_points} (worse than ±${st.low_accuracy_threshold_m} m, excluded)`} />
              <Info label="Start" value={st.start ? `${fmtTime(st.start.at)} · ${st.start.lat.toFixed(5)}, ${st.start.lng.toFixed(5)}` : '—'} />
              <Info label="End" value={st.end ? `${fmtTime(st.end.at)} · ${st.end.lat.toFixed(5)}, ${st.end.lng.toFixed(5)}` : '—'} />
              <Info label="Stops (≥5 min within 50 m)" value={st.stops.length ? st.stops.map((s: any) => `${fmtTime(s.from)} (${s.minutes} min)`).join(', ') : 'None detected'} />
              <Info label="Session ended" value={r.session.stopped_at ? `${fmtTime(r.session.stopped_at)} · ${reasonText(r.session.stop_reason)}` : 'Still active'} />
            </div>
            <p className="muted px-5 pb-3 text-xs">Distance is the straight-line sum between consecutive recorded points; it is shorter than the road distance when points are sparse. Nothing is interpolated.</p>
            {r.events.length > 0 && (
              <div className="border-t border-slate-100 px-5 py-3 dark:border-slate-800">
                <p className="label">Geofence events on this route</p>
                <ul className="space-y-1 text-xs">{r.events.map((e: any, i: number) => (
                  <li key={i} className="flex items-center gap-2">{e.event === 'ENTER' ? <LogIn className="size-3.5 text-emerald-600" /> : <LogOut className="size-3.5 text-amber-600" />}<b>{fmtTime(e.at)}</b> {e.event} {e.branch_name} <span className="muted">({e.kind ?? 'branch'})</span></li>
                ))}</ul>
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}

function VisitsPanel({ bf }: { bf: string }) {
  const { today } = useApp();
  const [date, setDate] = useState(today);
  const v = useApi<any[]>('/gps/field-visits', { date, branch: bf === 'all' ? undefined : bf }, [date, bf]);
  return (
    <Card className="overflow-hidden">
      <CardHeader icon={Footprints} title="Site visits and GPS sessions" subtitle="Visit start / end come from the linked tracking sessions. Visits are created in Site Visits & Card OCR."
        actions={<input aria-label="Visit date" type="date" className="input !w-auto" max={today} value={date} onChange={(e) => setDate(e.target.value)} />} />
      {v.error ? <ErrorBox message={v.error} /> : !v.data ? <Spinner /> : !v.data.length ? <Empty title="No site visits on this date" /> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr>{['Employee', 'Site', 'Visit start', 'Visit end', 'Location', 'Status', 'GPS sessions'].map((x) => <th key={x} className="th">{x}</th>)}</tr></thead>
          <tbody>{v.data.map((r) => (
            <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
              <td className="td font-semibold">{r.name} <span className="muted text-xs">{r.code}</span></td><td className="td">{r.site}{r.address ? <span className="muted block text-xs">{r.address}</span> : null}</td>
              <td className="td">{r.visit_start ? fmtTime(r.visit_start) : '—'}</td><td className="td">{r.visit_end ? fmtTime(r.visit_end) : r.visit_start ? 'In progress' : '—'}</td>
              <td className="td font-mono text-xs">{r.lat != null ? `${Number(r.lat).toFixed(5)}, ${Number(r.lng).toFixed(5)}` : 'Not recorded'}</td>
              <td className="td"><Badge status={r.status} /></td>
              <td className="td text-xs">{r.sessions.length ? r.sessions.map((s: any) => `${fmtTime(s.started_at)}–${s.stopped_at ? fmtTime(s.stopped_at) : 'now'} (${s.points} pts)`).join(', ') : 'Not tracked'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  );
}

const blank = { name: '', site: '', branch_id: '', lat: '', lng: '', radius_m: 150, active: true };
function GeofencesPanel({ list, reload, scopeBranches }: { list: any; reload: () => void; scopeBranches: any[] }) {
  const { branches, employees } = useApp();
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const settings = useApi<any>('/gps/settings');
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...edit, lat: Number(edit.lat), lng: Number(edit.lng), radius_m: Number(edit.radius_m), branch_id: edit.branch_id || null };
      if (edit.id) await api.put(`/gps/geofences/${edit.id}`, body); else await api.post('/gps/geofences', body);
      toast(edit.id ? 'Geofence updated.' : 'Geofence added.'); setEdit(null); reload();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const toggle = async (g: any) => { try { await api.put(`/gps/geofences/${g.id}`, { active: !g.active }); toast(g.active ? 'Geofence deactivated.' : 'Geofence activated.'); reload(); } catch (e) { fail(e); } };
  const manage = !!list.data?.can_manage;
  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <CardHeader icon={CircleDot} title="Site geofences" subtitle="Customer and project sites. ENTER / EXIT events are recorded from real pings during tracking sessions."
          actions={manage && <Button size="sm" icon={Plus} onClick={() => setEdit({ ...blank })}>Add geofence</Button>} />
        {list.error ? <ErrorBox message={list.error} /> : !list.data ? <Spinner /> : !list.data.geofences.length ? <Empty title="No site geofences yet" hint={manage ? 'Add one for each customer or project site.' : undefined} /> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr>{['Name', 'Site', 'Branch', 'Centre', 'Radius', 'Status', ''].map((x) => <th key={x} className="th">{x}</th>)}</tr></thead>
            <tbody>{list.data.geofences.map((g: any) => (
              <tr key={g.id} className="border-t border-slate-100 dark:border-slate-800">
                <td className="td font-semibold">{g.name}</td><td className="td">{g.site ?? '—'}</td><td className="td">{g.branch_name ?? 'All branches'}</td>
                <td className="td font-mono text-xs">{g.lat.toFixed(5)}, {g.lng.toFixed(5)}</td><td className="td">{g.radius_m} m</td>
                <td className="td"><Badge status={g.active ? 'active' : 'inactive'} /></td>
                <td className="td whitespace-nowrap text-right">{manage && <><Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEdit({ ...g, active: !!g.active, branch_id: g.branch_id ?? '' })}>Edit</Button>
                  <Button size="sm" variant="secondary" onClick={() => toggle(g)}>{g.active ? 'Deactivate' : 'Activate'}</Button></>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <Card className="overflow-hidden">
        <CardHeader icon={MapPin} title="Branch geofences" subtitle="Attendance and GPS geofence of each branch. The radius is maintained in Settings → Branches; branch master data comes from the ERP." />
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">{scopeBranches.map((b) => (
          <li key={b.id} className="px-4 py-3 text-sm"><b>{b.name}</b> <span className="muted text-xs">({b.code})</span><span className="muted block text-xs">{b.address} · radius {b.geofence_m} m · <span className="font-mono">{b.lat.toFixed(5)}, {b.lng.toFixed(5)}</span> · {employees.filter((e) => e.branch_id === b.id).length} staff</span></li>
        ))}</ul>
      </Card>
      {settings.data && (
        <Card className="p-4 text-sm" data-testid="gps-retention">
          <p><b>Location retention:</b> {settings.data.retention_days} days. Points worse than ±{settings.data.low_accuracy_m} m are kept but not used for distance.</p>
          {settings.data.can_manage && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <Field label="Retention (days)"><input className="input !w-32" type="number" min={7} max={1095} value={days} placeholder={String(settings.data.retention_days)} onChange={(e) => setDays(e.target.value)} /></Field>
              <Button size="sm" variant="secondary" disabled={!days} onClick={async () => { try { await api.put('/gps/settings', { retention_days: Number(days) }); toast('Retention updated.'); setDays(''); settings.reload(); } catch (e) { fail(e); } }}>Save</Button>
              <Button size="sm" variant="danger" disabled={!settings.data.points_past_retention} onClick={async () => {
                if (window.prompt(`Delete ${settings.data.points_past_retention} location point(s) older than ${settings.data.retention_days} days? Type PURGE to confirm.`) !== 'PURGE') return;
                try { const r = await api.post('/gps/purge-expired', { confirm: 'PURGE' }); toast(`${r.deleted} expired point(s) deleted.`); settings.reload(); } catch (e) { fail(e); }
              }}>Delete {settings.data.points_past_retention} expired point(s)</Button>
            </div>
          )}
        </Card>
      )}
      <Modal open={!!edit} onClose={() => setEdit(null)} size="xl" title={edit?.id ? 'Edit geofence' : 'Add geofence'} subtitle="Click the map to set the centre"
        footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button><Button loading={busy} onClick={save}>Save geofence</Button></>}>
        {edit && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="grid content-start gap-3 sm:grid-cols-2">
              <Field label="Geofence name" required className="sm:col-span-2"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
              <Field label="Site"><input className="input" value={edit.site ?? ''} onChange={(e) => setEdit({ ...edit, site: e.target.value })} /></Field>
              <Field label="Branch"><select className="input" value={edit.branch_id} onChange={(e) => setEdit({ ...edit, branch_id: e.target.value })}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
              <Field label="Latitude" required><input className="input" inputMode="decimal" value={edit.lat} onChange={(e) => setEdit({ ...edit, lat: e.target.value })} /></Field>
              <Field label="Longitude" required><input className="input" inputMode="decimal" value={edit.lng} onChange={(e) => setEdit({ ...edit, lng: e.target.value })} /></Field>
              <Field label="Radius (metres)" required hint="25 – 5,000 m"><input className="input" type="number" min={25} max={5000} value={edit.radius_m} onChange={(e) => setEdit({ ...edit, radius_m: e.target.value })} /></Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />Active</label>
            </div>
            <LeafletMap height={340} onPick={(lat, lng) => setEdit({ ...edit, lat: lat.toFixed(6), lng: lng.toFixed(6) })}
              center={edit.lat && edit.lng ? [Number(edit.lat), Number(edit.lng)] : undefined}
              circles={edit.lat && edit.lng ? [{ lat: Number(edit.lat), lng: Number(edit.lng), radius: Number(edit.radius_m) || 0, color: '#7c3aed' }] : []} />
          </div>
        )}
      </Modal>
      {user!.role === 'manager' && <p className="muted text-xs">Managers can view geofences for their branch; HR or the Super Administrator configure them.</p>}
    </div>
  );
}

function EventsPanel({ bf }: { bf: string }) {
  const { today } = useApp();
  const [date, setDate] = useState(today);
  const ev = useApi<any[]>('/gps/events', { date, branch: bf === 'all' ? undefined : bf }, [date, bf]);
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Geofence entry / exit events" subtitle="Recorded only from real pings during tracking sessions." actions={<input aria-label="Event date" type="date" className="input !w-auto" max={today} value={date} onChange={(e) => setDate(e.target.value)} />} />
      {ev.error ? <ErrorBox message={ev.error} /> : !ev.data ? <Spinner /> : !ev.data.length ? <Empty title="No geofence events on this date" /> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr>{['Time', 'Employee', 'Event', 'Geofence', 'Type', 'Distance from centre'].map((x) => <th key={x} className="th">{x}</th>)}</tr></thead>
          <tbody>{ev.data.map((e) => (
            <tr key={e.id} className="border-t border-slate-100 dark:border-slate-800">
              <td className="td">{fmtTime(e.at)}</td><td className="td font-semibold">{e.name} <span className="muted text-xs">{e.code}</span></td>
              <td className="td"><Badge tone={e.event === 'ENTER' ? 'good' : 'warn'} label={e.event} /></td><td className="td">{e.branch_name}</td><td className="td">{e.kind === 'site' ? 'Site' : 'Branch'}</td><td className="td">{e.distance_m} m</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  );
}

export default function Gps() {
  const { user, can } = useAuth();
  const { branches } = useApp();
  const role = user!.role;
  const selfOnly = !['super_admin', 'hr', 'manager'].includes(role);
  const [tab, setTab] = useState<Tab>('live');
  const [bf, setBf] = useState('all');
  const [tick, setTick] = useState(0);
  const fences = useApi<any>(selfOnly ? null : '/gps/geofences', undefined, [tick]);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 20000); return () => clearInterval(t); }, []);
  const myBranches = role === 'super_admin' || role === 'hr' ? branches : branches.filter((b) => b.id === user!.branch_id);
  const scopeBranches = bf === 'all' ? myBranches : myBranches.filter((b) => b.id === bf);
  const branchCircles: MapCircle[] = scopeBranches.map((b) => ({ lat: b.lat, lng: b.lng, radius: b.geofence_m, label: `${b.name} · ${b.geofence_m} m branch geofence` }));
  const siteCircles: MapCircle[] = (fences.data?.geofences ?? []).filter((g: any) => g.active && (bf === 'all' || !g.branch_id || g.branch_id === bf))
    .map((g: any) => ({ lat: g.lat, lng: g.lng, radius: g.radius_m, color: '#7c3aed', label: `${g.name} · ${g.radius_m} m site geofence` }));
  const tabs: { key: Tab; label: string }[] = [{ key: 'live', label: selfOnly ? 'My Tracking' : 'Dashboard & Live Map' }, { key: 'routes', label: 'Route History' }, { key: 'visits', label: 'Site Visits' },
    ...(selfOnly ? [] : [{ key: 'geofences' as Tab, label: 'Geofences' }]), { key: 'events', label: 'Geofence Events' }];

  return (
    <>
      <PageHeader title="Live GPS Telemetry" icon={Satellite}
        subtitle={selfOnly ? 'Your location is recorded only during an authorised field movement you consent to, and only you, your branch manager, HR and the Super Administrator can see it.'
          : 'Consent-based tracking during authorised field movements (gate pass departure or planned site visit), with route history and branch / site geofences.'} />
      {can('gps', 'create') && <MyTracking onChange={() => setTick((x) => x + 1)} />}
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {!selfOnly && tab !== 'routes' && myBranches.length > 1 && (
        <div className="mb-3 flex items-center gap-2"><label className="label !mb-0" htmlFor="gps-branch">Branch</label>
          <select id="gps-branch" data-testid="gps-branch-filter" className="input !w-auto" value={bf} onChange={(e) => setBf(e.target.value)}><option value="all">All branches</option>{myBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        </div>
      )}
      {tab === 'live' && <LivePanel bf={bf} tick={tick} siteCircles={siteCircles} branchCircles={branchCircles} />}
      {tab === 'routes' && <RoutesPanel isSelfOnly={selfOnly} siteCircles={siteCircles} />}
      {tab === 'visits' && <VisitsPanel bf={bf} />}
      {tab === 'geofences' && <GeofencesPanel list={fences} reload={() => setTick((x) => x + 1)} scopeBranches={scopeBranches} />}
      {tab === 'events' && <EventsPanel bf={bf} />}
      <p className="muted mt-4 text-xs">This web app reads the browser's location, which pauses when the page is closed or in the background. Reliable background tracking needs a native mobile app with background-location permission; until then, tracking covers only the time the employee keeps this page open.</p>
    </>
  );
}
