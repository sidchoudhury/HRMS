import { useEffect, useState } from 'react';
import { Clock, LogIn, LogOut, MapPin, MonitorSmartphone, Search, Timer, CalendarX2, Delete } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtTime, hours, todayIST, monthEnd } from '../lib/format.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, PageHeader, Spinner, Stat, Table, Tabs } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';
import { CameraCapture } from '../components/Photo.tsx';
import { AuthImg } from '../components/AuthImg.tsx';

/** location is read only at the moment of punching, and only if the person has allowed it */
const getPosition = (): Promise<{ lat?: number; lng?: number; accuracy?: number }> => new Promise((resolve) => {
  if (!navigator.geolocation) return resolve({});
  navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }), () => resolve({}), { timeout: 4000, maximumAge: 60000 });
});
const PHOTO_LABEL: Record<string, string> = { pending: 'Selfie awaiting review', exception: 'No selfie: exception for review', verified: 'Selfie verified', rejected: 'Selfie rejected' };
function useClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return now;
}
const ist = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });

/** Live punch widget — the server stamps the time; the browser only sends optional GPS. */
export function PunchCard({ onChange }: { onChange?: () => void }) {
  const { data, setData, loading } = useApi<any>('/attendance/today');
  const { toast, fail } = useToast();
  const [busy, setBusy] = useState(false);
  const now = useClock();
  const a = data?.attendance;
  const [cam, setCam] = useState<'in' | 'out' | null>(null);
  const send = async (dir: 'in' | 'out', extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const pos = await getPosition();
      const d = await api.post(`/attendance/punch-${dir}`, { ...pos, ...extra });
      setData(d); setCam(null);
      toast(dir === 'in' ? `Punched in at ${fmtTime(d.attendance.punch_in)}${d.attendance.status === 'late' ? ` — marked late by ${d.attendance.late_minutes} min` : ''}.` : `Punched out at ${fmtTime(d.attendance.punch_out)} · ${hours(d.attendance.work_minutes)} worked.`);
      onChange?.();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const mode = (dir: 'in' | 'out'): string => data?.photo_policy?.[`punch_${dir}`] ?? 'disabled';
  const punch = (dir: 'in' | 'out') => (mode(dir) === 'disabled' ? send(dir) : setCam(dir));
  const live = a?.punch_in && !a.punch_out ? Math.max(0, Math.round((now.getTime() - Date.parse(a.punch_in)) / 60000)) : a?.work_minutes;
  return (
    <Card className="overflow-hidden">
      <div className="bg-gradient-to-br from-emerald-600 to-emerald-700 p-5 text-white">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-emerald-100">{ist(now, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
            <p className="mt-1 font-mono text-3xl font-extrabold tabular-nums">{ist(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}</p>
            {data && <p className="mt-1 text-xs text-emerald-100">{data.shift.name} · {data.shift.start_time}–{data.shift.end_time} IST</p>}
          </div>
          <Clock className="size-9 opacity-40" />
        </div>
      </div>
      {loading && !data ? <Spinner /> : data && (
        <div className="space-y-4 p-5">
          {data.holiday && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 dark:bg-sky-500/10 dark:text-sky-300">Today is a holiday: {data.holiday}</p>}
          {data.leave && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 dark:bg-sky-500/10 dark:text-sky-300">You are on approved {data.leave.leave_type} leave today.</p>}
          <div className="grid grid-cols-3 gap-3 text-center">
            <div><p className="muted text-[11px] font-semibold uppercase">Punch in</p><p className="text-base font-bold">{fmtTime(a?.punch_in)}</p></div>
            <div><p className="muted text-[11px] font-semibold uppercase">Punch out</p><p className="text-base font-bold">{fmtTime(a?.punch_out)}</p></div>
            <div><p className="muted text-[11px] font-semibold uppercase">Working hours</p><p className="text-base font-bold tabular-nums">{hours(live)}</p></div>
          </div>
          <div className="flex items-center justify-between gap-3">
            {a ? <Badge status={a.status} label={a.status === 'late' ? `Late · ${a.late_minutes} min` : undefined} /> : <Badge status="not_in" label="Not punched in" />}
            {!a ? <Button icon={LogIn} loading={busy} onClick={() => punch('in')}>Punch In</Button>
              : !a.punch_out && a.status !== 'missing_punch' ? <Button variant="danger" icon={LogOut} loading={busy} onClick={() => punch('out')}>Punch Out</Button>
              : <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Day complete ✓</span>}
          </div>
          {a?.status === 'missing_punch' && <p className="text-xs font-semibold text-rose-700 dark:text-rose-400">This punch-in has no punch-out. Please request an attendance correction.</p>}
          {(a?.in_photo_id || a?.out_photo_id || a?.photo_status) && (
            <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
              {a.in_photo_id && <AuthImg id={a.in_photo_id} alt="Punch-in selfie" className="size-11 rounded-lg" />}
              {a.out_photo_id && <AuthImg id={a.out_photo_id} alt="Punch-out selfie" className="size-11 rounded-lg" />}
              <div className="min-w-0 text-xs"><p className="font-semibold">{PHOTO_LABEL[a.photo_status] ?? 'Selfie recorded'}</p>{a.photo_exception && <p className="muted truncate">{a.photo_exception}</p>}</div>
            </div>
          )}
          <p className="muted flex items-center gap-1 text-[11px]"><MapPin className="size-3" />Shift {data.shift.start_time}–{data.shift.end_time}{data.shift_window?.overnight ? ` (overnight, shift of ${data.shift_date})` : ''} · Late after {data.shift.grace_minutes ?? data.rules.grace_minutes} min grace · Half day if under {data.rules.min_hours_full_day} h worked</p>
        </div>
      )}
      {cam && <CameraCapture open onClose={() => setCam(null)} purpose={cam === 'in' ? 'punch_in' : 'punch_out'} busy={busy}
        title={cam === 'in' ? 'Selfie to punch in' : 'Selfie to punch out'}
        subtitle={mode(cam) === 'mandatory' ? 'A live selfie is required by your company for this punch.' : 'A selfie is optional for this punch.'}
        onCapture={(c) => send(cam, { photo: c })}
        onSkip={mode(cam) === 'optional' ? () => send(cam) : undefined}
        onUnavailable={mode(cam) === 'mandatory' && data?.photo_policy?.allow_exception ? (reason) => send(cam, { photo_exception: reason }) : undefined} />}
    </Card>
  );
}

export function Attendance() {
  const { user, can } = useAuth();
  const team = user!.role !== 'employee';
  const [tab, setTab] = useState<'me' | 'board' | 'register' | 'corrections' | 'selfies'>(() => (new URLSearchParams(window.location.search).get('tab') === 'selfies' ? 'selfies' : 'me'));
  const [month, setMonth] = useState(todayIST().slice(0, 7));
  const [key, setKey] = useState(0);
  const from = `${month}-01`, to = monthEnd(month);
  const mine = useApi<any[]>('/attendance', { mine: 1, from, to }, [key]);
  const board = useApi<any[]>(team && tab === 'board' ? '/attendance/board' : null, undefined, [key]);
  const reg = useApi<any[]>(team && tab === 'register' ? '/attendance' : null, { from, to });
  const count = (s: string) => (mine.data ?? []).filter((r) => r.status === s).length;
  const monthPicker = <input type="month" aria-label="Month" className="input !w-auto !py-1.5 text-xs" value={month} max={todayIST().slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />;
  const rowsTable = (rows: any[], withEmp: boolean) => (
    <Table head={[...(withEmp ? ['Employee', 'Branch'] : []), 'Date', 'Punch in', 'Punch out', 'Hours', 'Status', 'Source']}>
      {rows.map((r) => (
        <tr key={r.id}>
          {withEmp && <><td className="td"><span className="font-semibold text-slate-900 dark:text-white">{r.employee_name}</span> <span className="muted text-xs">{r.employee_code}</span></td><td className="td">{r.branch_name}</td></>}
          <td className="td font-medium">{fmtDate(r.date)}</td><td className="td">{fmtTime(r.punch_in)}</td><td className="td">{fmtTime(r.punch_out)}</td><td className="td tabular-nums">{hours(r.work_minutes)}</td>
          <td className="td"><Badge status={r.status} label={r.status === 'late' ? `Late · ${r.late_minutes}m` : undefined} /></td><td className="td muted text-xs capitalize">{r.source}</td>
        </tr>
      ))}
    </Table>
  );
  return (
    <>
      <PageHeader title={team ? 'Attendance & Punches' : 'My Attendance'} subtitle="Live punch in / out, working hours, late and half-day rules, and correction requests." icon={Clock} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'me', label: 'My Attendance' }, ...(team ? [{ key: 'board' as const, label: "Today's Board" }, { key: 'register' as const, label: 'Attendance Register' }] : []), { key: 'corrections', label: 'Correction Requests' }, ...(can('attendance', 'approve') ? [{ key: 'selfies' as const, label: 'Selfie Review' }] : [])]} />
      {tab === 'me' && (
        <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
          <div className="space-y-4">
            <PunchCard onChange={() => setKey((k) => k + 1)} />
            <div className="grid grid-cols-3 gap-3">
              <Stat label="Present" value={count('present') + count('late')} icon={Timer} />
              <Stat label="Late" value={count('late')} icon={Clock} tone="amber" />
              <Stat label="Half day" value={count('half_day')} icon={CalendarX2} tone="rose" />
            </div>
          </div>
          <Card className="overflow-hidden">
            <CardHeader title="My attendance log" subtitle={`${mine.data?.length ?? 0} day(s) recorded`} actions={monthPicker} />
            {mine.loading && !mine.data ? <Spinner /> : !mine.data?.length ? <Empty title="No attendance this month" hint="Punch in to start your day." /> : rowsTable(mine.data, false)}
          </Card>
        </div>
      )}
      {tab === 'board' && (
        <Card className="overflow-hidden">
          <CardHeader title="Today's attendance board" subtitle={`${fmtDate(todayIST())} · ${(board.data ?? []).filter((r) => r.punch_in).length} of ${board.data?.length ?? 0} punched in`} />
          {board.loading && !board.data ? <Spinner /> : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
              {(board.data ?? []).map((r) => (
                <div key={r.id} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <Avatar name={r.name} photo={r.photo_id} />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{r.name}</p><p className="muted truncate text-xs">{r.designation} · {r.branch_name}</p>
                    <p className="muted text-xs">{r.punch_in ? `In ${fmtTime(r.punch_in)}${r.punch_out ? ` · Out ${fmtTime(r.punch_out)}` : ''}` : '—'}</p></div>
                  <Badge status={r.state} />
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
      {tab === 'register' && (
        <Card className="overflow-hidden">
          <CardHeader title="Attendance register" subtitle={`${reg.data?.length ?? 0} punch record(s)`} actions={monthPicker} />
          {reg.loading && !reg.data ? <Spinner /> : !reg.data?.length ? <Empty title="No records for this month" /> : rowsTable(reg.data, true)}
        </Card>
      )}
      {tab === 'selfies' && <SelfieReview />}
      {tab === 'corrections' && <ResourceView collection="attendance-corrections" createLabel="Request Correction" onChanged={() => setKey((k) => k + 1)} subtitle={can('attendance', 'approve') ? 'Approving a request rewrites that day’s punches. You cannot approve your own.' : 'Missed a punch? Request a correction for approval.'} />}
    </>
  );
}

export function Kiosk() {
  const { toast, fail } = useToast();
  const [code, setCode] = useState('');
  const [found, setFound] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const now = useClock();
  const lookup = async (c = code) => {
    if (!c.trim()) return;
    setBusy(true);
    try { setFound(await api.get('/attendance/kiosk/lookup', { code: c.trim(), branch: 'all' })); } catch (e) { setFound(null); fail(e); } finally { setBusy(false); }
  };
  const [cam, setCam] = useState<'in' | 'out' | null>(null);
  const send = async (action: 'in' | 'out', extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const d = await api.post('/attendance/kiosk', { code: found.employee.code, action, ...extra });
      toast(`${d.employee.name}: punched ${action} at ${fmtTime(action === 'in' ? d.attendance.punch_in : d.attendance.punch_out)}.`);
      setFound(null); setCode(''); setCam(null);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const kmode = (action: 'in' | 'out'): string => found?.photo_policy?.[`punch_${action}`] ?? 'disabled';
  const punch = (action: 'in' | 'out') => (kmode(action) === 'disabled' ? send(action) : setCam(action));
  const press = (k: string) => setCode((c) => (k === 'del' ? c.slice(0, -1) : (c || 'EMP') + k).slice(0, 8));
  const a = found?.attendance;
  return (
    <>
      <PageHeader title="Front Desk Kiosk" subtitle="Attended kiosk: the front desk verifies the person and records their punch by Employee ID." icon={MonitorSmartphone} />
      <div className="mx-auto grid max-w-4xl gap-4 md:grid-cols-2">
        <Card className="p-6">
          <p className="text-center font-mono text-4xl font-extrabold tabular-nums text-slate-900 dark:text-white">{ist(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}</p>
          <p className="muted mb-5 text-center text-sm">{ist(now, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <form onSubmit={(e) => { e.preventDefault(); lookup(); }} className="flex gap-2">
            <input aria-label="Employee ID" className="input text-center !text-lg font-bold tracking-widest uppercase" placeholder="EMP001" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoFocus />
            <Button type="submit" icon={Search} loading={busy}>Find</Button>
          </form>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => <button key={k} onClick={() => press(k)} className="rounded-xl border border-slate-200 py-3.5 text-xl font-bold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">{k}</button>)}
            <button onClick={() => { setCode(''); setFound(null); }} className="rounded-xl border border-slate-200 py-3.5 text-sm font-bold text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-500/10">Clear</button>
            <button onClick={() => press('0')} className="rounded-xl border border-slate-200 py-3.5 text-xl font-bold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">0</button>
            <button aria-label="Backspace" onClick={() => press('del')} className="flex items-center justify-center rounded-xl border border-slate-200 py-3.5 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"><Delete className="size-5" /></button>
          </div>
        </Card>
        <Card className="flex flex-col items-center justify-center p-6 text-center">
          {!found ? <Empty icon={MonitorSmartphone} title="Enter an Employee ID" hint="The employee's name and today's punches appear here for confirmation." /> : (
            <>
              <Avatar name={found.employee.name} photo={found.employee.photo_id} size="lg" />
              <p className="mt-3 text-xl font-extrabold text-slate-900 dark:text-white">{found.employee.name}</p>
              <p className="muted text-sm">{found.employee.code} · {found.employee.designation}</p>
              <p className="muted text-xs">{found.employee.branch_name}</p>
              <div className="my-5 grid w-full grid-cols-2 gap-3">
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60"><p className="muted text-[11px] font-semibold uppercase">In</p><p className="text-lg font-bold">{fmtTime(a?.punch_in)}</p></div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60"><p className="muted text-[11px] font-semibold uppercase">Out</p><p className="text-lg font-bold">{fmtTime(a?.punch_out)}</p></div>
              </div>
              {!a ? <Button size="lg" className="w-full" icon={LogIn} loading={busy} onClick={() => punch('in')}>Confirm Punch In</Button>
                : !a.punch_out ? <Button size="lg" variant="danger" className="w-full" icon={LogOut} loading={busy} onClick={() => punch('out')}>Confirm Punch Out</Button>
                : <Badge status="completed" label="Attendance complete for today" />}
            </>
          )}
        </Card>
      </div>
      {cam && found && <CameraCapture open onClose={() => setCam(null)} purpose={cam === 'in' ? 'punch_in' : 'punch_out'} employeeId={found.employee.id} busy={busy}
        title={`Selfie: ${found.employee.name}`} subtitle="Ask the employee to face the camera."
        onCapture={(c) => send(cam, { photo: c })} onSkip={kmode(cam) === 'optional' ? () => send(cam) : undefined}
        onUnavailable={kmode(cam) === 'mandatory' && found.photo_policy?.allow_exception ? (reason) => send(cam, { photo_exception: reason }) : undefined} />}
    </>
  );
}

/** Managers review attendance selfies and camera exceptions in their scope. Nobody reviews their own. */
function SelfieReview() {
  const { user } = useAuth();
  const { toast, fail } = useToast();
  const [status, setStatus] = useState('pending');
  const [k, setK] = useState(0);
  const list = useApi<any[]>('/attendance/photo-review', { status }, [status, k]);
  const [big, setBig] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (r: any, decision: 'verified' | 'rejected') => {
    const note = decision === 'rejected' ? prompt('Reason for rejecting this attendance photo?') : '';
    if (decision === 'rejected' && !note?.trim()) return;
    setBusy(r.id);
    try { await api.post(`/attendance/${r.id}/photo-review`, { decision, note }); toast(decision === 'verified' ? 'Marked verified.' : 'Marked rejected.'); setK((x) => x + 1); } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const gps = (lat: number | null, lng: number | null, acc: number | null) => lat == null ? <span className="muted">No location</span>
    : <a className="text-emerald-700 underline dark:text-emerald-400" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${lat},${lng}`}>{lat.toFixed(5)}, {lng!.toFixed(5)}{acc ? ` (±${Math.round(acc)} m)` : ''}</a>;
  return (
    <>
      {(user!.role === 'super_admin' || user!.role === 'hr') && <PhotoPolicyCard />}
      <Card className="overflow-hidden">
        <CardHeader title="Attendance selfie review" subtitle="Selfies are a deterrent, not proof of identity. No facial recognition is used. Check that the photo is a live photo of the employee."
          actions={<select aria-label="Review status" className="input !w-auto !py-1.5 text-xs" value={status} onChange={(e) => setStatus(e.target.value)}>
            {[['pending', 'Awaiting review'], ['exception', 'Exceptions (no selfie)'], ['verified', 'Verified'], ['rejected', 'Rejected'], ['all', 'All']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>} />
        {list.loading && !list.data ? <Spinner /> : !list.data?.length ? <Empty title="Nothing to review" hint="Selfies and camera exceptions in your branches appear here." /> : (
          <Table head={['Employee', 'Date', 'Punch in', 'Punch out', 'Status', '']}>
            {list.data.map((r) => (
              <tr key={r.id}>
                <td className="td"><div className="flex items-center gap-2"><Avatar name={r.employee_name} photo={r.employee_photo_id} size="sm" /><div><p className="font-semibold">{r.employee_name}</p><p className="muted text-xs">{r.employee_code} · {r.branch_name}</p></div></div></td>
                <td className="td">{fmtDate(r.date)}</td>
                <td className="td"><div className="flex items-center gap-2">{r.in_photo_id && <button type="button" aria-label="Open punch-in selfie" onClick={() => setBig(r.in_photo_id)}><AuthImg id={r.in_photo_id} className="size-12 rounded-lg" alt="Punch-in selfie" /></button>}<div className="text-xs"><p className="font-semibold">{fmtTime(r.punch_in)}</p>{gps(r.in_lat, r.in_lng, r.in_accuracy)}</div></div></td>
                <td className="td"><div className="flex items-center gap-2">{r.out_photo_id && <button type="button" aria-label="Open punch-out selfie" onClick={() => setBig(r.out_photo_id)}><AuthImg id={r.out_photo_id} className="size-12 rounded-lg" alt="Punch-out selfie" /></button>}<div className="text-xs"><p className="font-semibold">{fmtTime(r.punch_out)}</p>{r.punch_out && gps(r.out_lat, r.out_lng, r.out_accuracy)}</div></div></td>
                <td className="td"><Badge status={r.photo_status} label={PHOTO_LABEL[r.photo_status]} />{r.photo_exception && <p className="muted mt-1 max-w-56 text-xs">{r.photo_exception}</p>}</td>
                <td className="td whitespace-nowrap text-right">{r.mine ? <span className="muted text-xs">Your own record</span> : <>
                  <Button size="sm" variant="secondary" loading={busy === r.id} onClick={() => decide(r, 'verified')}>Verify</Button>{' '}
                  <Button size="sm" variant="danger" loading={busy === r.id} onClick={() => decide(r, 'rejected')}>Reject</Button></>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {big && <div role="dialog" aria-label="Selfie" className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/80 p-6" onClick={() => setBig(null)}><AuthImg id={big} size="full" className="max-h-[85vh] max-w-full rounded-2xl" alt="Attendance selfie" /></div>}
    </>
  );
}

function PhotoPolicyCard() {
  const { branches } = useApp();
  const { toast, fail } = useToast();
  const cfg = useApi<any>('/settings/attendance-photo');
  const [p, setP] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (cfg.data) setP(cfg.data.policy); }, [cfg.data]);
  if (!p) return null;
  const MODES = [['disabled', 'No photo'], ['optional', 'Optional'], ['mandatory', 'Mandatory']];
  const ruleSel = (val: string | undefined, onSel: (v: string) => void, label: string) => (
    <select aria-label={label} className="input !w-auto !py-1 text-xs" value={val ?? ''} onChange={(e) => onSel(e.target.value)}>
      <option value="">Company rule</option>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>);
  const setMap = (key: 'branches' | 'categories', k: string, v: string) => { const m = { ...p[key] }; if (v) m[k] = v; else delete m[k]; setP({ ...p, [key]: m }); };
  const save = async () => { setBusy(true); try { const r = await api.put('/settings/attendance-photo', { policy: p }); setP(r.policy); toast('Attendance photo policy saved.'); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <Card className="mb-4">
      <CardHeader title="Attendance photo policy" subtitle="When a live selfie is needed to punch. The most specific rule applies: employment category, then branch, then the company rule."
        actions={<Button size="sm" loading={busy} onClick={save}>Save policy</Button>} />
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="space-y-3 text-sm">
          <label className="block"><span className="label">Company rule</span>
            <select aria-label="Company rule" className="input" value={p.mode} onChange={(e) => setP({ ...p, mode: e.target.value })}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-emerald-600" checked={p.punch_in} onChange={(e) => setP({ ...p, punch_in: e.target.checked })} />Applies to punch-in</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-emerald-600" checked={p.punch_out} onChange={(e) => setP({ ...p, punch_out: e.target.checked })} />Applies to punch-out</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-emerald-600" checked={p.allow_exception} onChange={(e) => setP({ ...p, allow_exception: e.target.checked })} />Allow punching with a reason when the camera cannot be used (flagged for review)</label>
          <label className="block"><span className="label">Keep attendance photos for (days)</span><input type="number" min={30} max={3650} className="input" value={p.retention_days} onChange={(e) => setP({ ...p, retention_days: Number(e.target.value) })} /></label>
        </div>
        <div className="space-y-3 text-sm">
          <p className="label">Branch rules</p>
          {branches.map((b) => <div key={b.id} className="flex items-center justify-between gap-2"><span>{b.name}</span>{ruleSel(p.branches[b.id], (v) => setMap('branches', b.id, v), `Rule for ${b.name}`)}</div>)}
          <p className="label pt-2">Employment category rules (e.g. field staff)</p>
          {(cfg.data?.categories ?? []).map((c: string) => <div key={c} className="flex items-center justify-between gap-2"><span>{c}</span>{ruleSel(p.categories[c], (v) => setMap('categories', c, v), `Rule for ${c}`)}</div>)}
        </div>
      </div>
    </Card>
  );
}
