// Front Desk — Employee Attendance Kiosk.
// Default export: the operator page (/kiosk) with an attended kiosk panel, recent kiosk punches and, for HR and
// administrators, kiosk device registration. Named export KioskScreen: the full-screen kiosk (/kiosk/screen).
// Every figure on screen (shift, scheduled and actual times, late, worked, early departure) comes from the server; a
// punch is shown as successful only after the server has confirmed it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, Delete, KeyRound, LogIn, LogOut, Maximize, MonitorSmartphone, QrCode, Search, ShieldOff, Wifi, WifiOff, XCircle, ArrowLeft, Plus, Ban, Copy } from 'lucide-react';
import { api, ApiError } from '../../lib/api.ts';
import { useApi, useToast } from '../../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtTime } from '../../lib/format.ts';
import { useT, LANGS } from '../../lib/i18n.ts';
import type { Lang } from '../../lib/i18n.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, Field, Modal, PageHeader, Spinner, Table } from '../../components/ui.tsx';
import { CameraCapture } from '../../components/Photo.tsx';
import { ScanDialog, ModuleOff, newIdemKey, useFdMeta } from '../../components/fd.tsx';

// ───────── device token + config ─────────
const DEVICE_KEY = 'zkc.kiosk.device';
const deviceToken = (): string | null => { try { return localStorage.getItem(DEVICE_KEY); } catch { return null; } };
const devHeaders = (): Record<string, string> => { const d = deviceToken(); return d ? { 'X-Kiosk-Device': d } : {}; };

interface KioskConfig {
  enabled: boolean; inactivity_seconds: number; success_reset_seconds: number; sound: boolean; language: Lang;
  require_registered_device: boolean; exit_pin_set: boolean; device: { name: string; branch_id: string; branch_name: string | null } | null; device_token_rejected: boolean;
}
function useKioskConfig() {
  const [cfg, setCfg] = useState<KioskConfig | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => { api.get<KioskConfig>('/front-desk/kiosk/config', {}, devHeaders()).then(setCfg, (e) => setErr(e.message)); }, []);
  useEffect(load, [load]);
  return { cfg, err, reload: load };
}

// ───────── helpers ─────────
const istClock = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
function useClock() { const [n, set] = useState(() => new Date()); useEffect(() => { const t = setInterval(() => set(new Date()), 1000); return () => clearInterval(t); }, []); return n; }
const mins = (m: number | null | undefined) => { const v = Math.max(0, Math.round(m ?? 0)); return v >= 60 ? `${Math.floor(v / 60)}h ${v % 60}m` : `${v}m`; };
/** plain employee code, or the FD:E:<code> payload of an ID-card QR */
export const codeFromScan = (text: string): string => text.trim().replace(/^FD:E:/i, '').toUpperCase().slice(0, 20);

function beep(ok: boolean) {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC(), o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = ok ? 880 : 220; g.gain.value = 0.15;
    o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + (ok ? 0.18 : 0.45));
    o.onended = () => ctx.close();
  } catch { /* audio unavailable */ }
}

/** navigator.onLine plus a periodic /api/health ping */
function useOnline(): boolean {
  const [nav, setNav] = useState(() => navigator.onLine);
  const [ping, setPing] = useState(true);
  useEffect(() => {
    const on = () => setNav(true), off = () => setNav(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    let live = true;
    const check = async () => {
      const c = new AbortController(); const t = setTimeout(() => c.abort(), 5000);
      try { const r = await fetch('/api/health', { cache: 'no-store', signal: c.signal }); if (live) setPing(r.ok); } catch { if (live) setPing(false); } finally { clearTimeout(t); }
    };
    check();
    const iv = setInterval(check, 15000);
    return () => { live = false; clearInterval(iv); window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return nav && ping;
}

// ───────── the kiosk engine + panel (used inline and full screen) ─────────
type Outcome = { ok: true; action: 'in' | 'out'; data: any } | { ok: false; message: string };
function KioskPanel({ cfg, big = false, online = true, autoReset = false, onDone, onPunched }: { cfg: KioskConfig; big?: boolean; online?: boolean; autoReset?: boolean; onDone?: () => void; onPunched?: () => void }) {
  const { t, lang, setLang } = useT(cfg.language);
  const [code, setCodeRaw] = useState('');
  const [found, setFound] = useState<any>(null);
  const [looking, setLooking] = useState(false);
  const [sending, setSending] = useState(false);
  const [cam, setCam] = useState<'in' | 'out' | null>(null);
  const [scan, setScan] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [lookErr, setLookErr] = useState('');
  const seq = useRef(0);
  const idem = useRef<string | null>(null);
  const lastActive = useRef(Date.now());
  const inputRef = useRef<HTMLInputElement>(null);

  // any change of the ID clears the confirmed employee at once and invalidates a lookup still in flight
  const setCode = (v: string) => { seq.current++; setCodeRaw(v.toUpperCase().slice(0, 20)); setFound(null); setLooking(false); setLookErr(''); idem.current = null; };
  const reset = useCallback(() => { seq.current++; setCodeRaw(''); setFound(null); setLooking(false); setSending(false); setCam(null); setOutcome(null); setLookErr(''); idem.current = null; setTimeout(() => inputRef.current?.focus(), 0); onDone?.(); }, [onDone]);

  const lookup = async (raw = code) => {
    const c = codeFromScan(raw);
    if (!c || looking || sending) return;
    const my = ++seq.current;
    setLooking(true); setLookErr(''); setFound(null);
    try {
      const r = await api.get('/attendance/kiosk/lookup', { code: c, seq: my, branch: 'all' }, devHeaders());
      if (my !== seq.current || String(r.seq) !== String(my) || r.employee.code.toUpperCase() !== c) return;   // stale: the ID changed meanwhile
      idem.current = newIdemKey();
      setFound(r);
    } catch (e) {
      if (my !== seq.current) return;
      setLookErr((e as Error).message);
      if (cfg.sound) beep(false);
    } finally { if (my === seq.current) setLooking(false); }
  };

  const send = async (action: 'in' | 'out', extra: Record<string, unknown> = {}) => {
    if (!found || sending) return;
    if (!online) { setOutcome({ ok: false, message: t('kiosk.offline') }); return; }
    idem.current ??= newIdemKey();
    setSending(true);
    try {
      const d = await api.post('/attendance/kiosk', { code: found.employee.code, expected_employee_id: found.employee.id, action, idempotency_key: idem.current, ...extra },
        { 'Idempotency-Key': idem.current, ...devHeaders() });
      setCam(null);
      setOutcome({ ok: true, action, data: d });
      onPunched?.();
      if (cfg.sound) beep(true);
    } catch (e) {
      setCam(null);
      const msg = (e as Error).message;
      setOutcome({ ok: false, message: msg });
      if (cfg.sound) beep(false);
      // a refused punch will not succeed with the same key: the next attempt is a new request
      if (e instanceof ApiError && e.status < 500) idem.current = null;
    } finally { setSending(false); }
  };
  const mode = (action: 'in' | 'out'): string => found?.photo_policy?.[`punch_${action}`] ?? 'disabled';
  const punch = (action: 'in' | 'out') => {
    if (!online) { setOutcome({ ok: false, message: t('kiosk.offline') }); return; }
    if (mode(action) === 'disabled') send(action); else setCam(action);
  };
  const press = (k: string) => setCode(k === 'del' ? code.slice(0, -1) : (code || 'EMP') + k);

  // auto-return after a result, and after inactivity (full-screen kiosk)
  useEffect(() => {
    if (!outcome) return;
    const s = outcome.ok ? cfg.success_reset_seconds : Math.max(cfg.success_reset_seconds, 8);
    const tm = setTimeout(reset, Math.max(2, s) * 1000);
    return () => clearTimeout(tm);
  }, [outcome, cfg.success_reset_seconds, reset]);
  useEffect(() => {
    if (!autoReset) return;
    const touch = () => { lastActive.current = Date.now(); };
    const ev = ['pointerdown', 'keydown', 'input', 'touchstart'] as const;
    ev.forEach((x) => window.addEventListener(x, touch, true));
    const iv = setInterval(() => {
      if (Date.now() - lastActive.current < cfg.inactivity_seconds * 1000) return;
      lastActive.current = Date.now();
      if (sending || cam || scan) return;
      if (code || found || lookErr || outcome) reset();
    }, 1000);
    return () => { clearInterval(iv); ev.forEach((x) => window.removeEventListener(x, touch, true)); };
  }, [autoReset, cfg.inactivity_seconds, sending, cam, scan, code, found, lookErr, outcome, reset]);

  const k = found?.kiosk;
  const next: 'in' | 'out' | 'done' | undefined = k?.next_action;
  const disabled = sending || looking || !online;
  const key = big ? 'py-6 text-3xl' : 'py-3.5 text-xl';

  if (outcome) {
    const d = outcome.ok ? outcome.data : null;
    return (
      <div role={outcome.ok ? 'status' : 'alert'} data-testid={outcome.ok ? 'kiosk-success' : 'kiosk-error'}
        className={`flex flex-col items-center justify-center rounded-3xl p-8 text-center text-white ${outcome.ok ? 'bg-emerald-600' : 'bg-rose-600'} ${big ? 'min-h-[70vh]' : 'min-h-[420px]'}`}>
        {outcome.ok ? <CheckCircle2 className={big ? 'size-32' : 'size-20'} /> : <XCircle className={big ? 'size-32' : 'size-20'} />}
        {outcome.ok ? (
          <>
            <p className={`mt-4 font-extrabold ${big ? 'text-5xl' : 'text-3xl'}`}>{outcome.action === 'in' ? t('kiosk.success_in') : t('kiosk.success_out')}</p>
            <p className={`mt-2 font-bold ${big ? 'text-4xl' : 'text-2xl'}`}>{d.employee.name}</p>
            <p className={`mt-1 font-mono ${big ? 'text-3xl' : 'text-xl'}`}>{fmtTime(outcome.action === 'in' ? d.kiosk.actual_in : d.kiosk.actual_out)}</p>
            {outcome.action === 'in' && d.kiosk.late_minutes > 0 && <p className="mt-2 text-lg font-semibold">{t('kiosk.late')} {mins(d.kiosk.late_minutes)}</p>}
            {outcome.action === 'out' && <p className="mt-2 text-lg font-semibold">{t('kiosk.worked')}: {mins(d.kiosk.worked_minutes)}{d.kiosk.early_leave_minutes > 0 ? ` · ${mins(d.kiosk.early_leave_minutes)} early` : ''}</p>}
            {d.attendance?.photo_status === 'exception' && <p className="mt-2 text-sm">Recorded without a selfie: the exception goes to the manager for review.</p>}
          </>
        ) : (
          <>
            <p className={`mt-4 font-extrabold ${big ? 'text-5xl' : 'text-3xl'}`}>{t('kiosk.failed')}</p>
            <p className={`mt-3 max-w-xl font-semibold ${big ? 'text-2xl' : 'text-lg'}`}>{outcome.message}</p>
          </>
        )}
        <button onClick={reset} className={`mt-8 inline-flex items-center gap-2 rounded-2xl bg-white/20 px-6 font-bold hover:bg-white/30 ${big ? 'py-5 text-2xl' : 'py-3 text-base'}`}><ArrowLeft className="size-6" />{t('kiosk.back')}</button>
      </div>
    );
  }

  return (
    <div className={`grid gap-4 ${big ? 'lg:grid-cols-2' : 'md:grid-cols-2'}`}>
      <Card className={big ? 'p-8' : 'p-6'}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className={`font-bold text-slate-900 dark:text-white ${big ? 'text-2xl' : 'text-base'}`}>{t('kiosk.enter_id')}</p>
          <select aria-label="Language" className="input !w-auto !py-1 text-xs" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>{LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}</select>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); lookup(); }} className="flex gap-2">
          <input ref={inputRef} aria-label="Employee ID" className={`input text-center font-bold tracking-widest uppercase ${big ? '!py-4 !text-3xl' : '!text-lg'}`} placeholder="EMP001"
            value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="off" disabled={sending} />
          <Button type="submit" icon={Search} loading={looking} disabled={!code.trim() || sending} size={big ? 'lg' : 'md'}>{t('kiosk.find')}</Button>
        </form>
        <div className="mt-4 grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => <button key={n} type="button" disabled={sending} onClick={() => press(n)} className={`rounded-xl border border-slate-200 font-bold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${key}`}>{n}</button>)}
          <button type="button" disabled={sending} onClick={() => setCode('')} className={`rounded-xl border border-slate-200 font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-rose-500/10 ${big ? 'py-6 text-xl' : 'py-3.5 text-sm'}`}>{t('kiosk.clear')}</button>
          <button type="button" disabled={sending} onClick={() => press('0')} className={`rounded-xl border border-slate-200 font-bold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${key}`}>0</button>
          <button type="button" aria-label={t('kiosk.backspace')} disabled={sending} onClick={() => press('del')} className={`flex items-center justify-center rounded-xl border border-slate-200 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800 ${key}`}><Delete className="size-6" /></button>
        </div>
        <Button variant="secondary" className="mt-3 w-full" icon={QrCode} size={big ? 'lg' : 'md'} disabled={sending} onClick={() => setScan(true)}>{t('kiosk.scan')}</Button>
      </Card>

      <Card className={`flex flex-col items-center justify-center text-center ${big ? 'p-8' : 'p-6'}`}>
        {looking ? <div className="flex flex-col items-center gap-3 py-10"><Spinner /><p className="muted">{t('kiosk.looking_up')}</p></div>
          : lookErr ? <div role="alert" className="py-8"><XCircle className="mx-auto size-12 text-rose-500" /><p className={`mt-2 font-bold text-rose-700 dark:text-rose-300 ${big ? 'text-2xl' : ''}`}>{lookErr}</p></div>
          : !found ? <Empty icon={MonitorSmartphone} title={t('kiosk.enter_id')} hint="The employee's name, shift and today's punches appear here for confirmation." />
          : (
            <div className="w-full" data-testid="kiosk-employee">
              <Avatar name={found.employee.name} photo={found.employee.photo_id} size="lg" />
              <p className={`mt-3 font-extrabold text-slate-900 dark:text-white ${big ? 'text-3xl' : 'text-xl'}`}>{found.employee.name}</p>
              <p className="muted text-sm">{found.employee.code} · {found.employee.designation ?? '—'}{found.employee.department ? ` · ${found.employee.department}` : ''}</p>
              <p className="muted text-xs">{found.employee.branch_name}</p>
              <div className="mt-4 rounded-xl bg-slate-50 p-3 text-left text-sm dark:bg-slate-800/60">
                <p><span className="muted">{t('kiosk.shift')}:</span> <b>{k.shift.name}</b> ({k.shift.start_time}–{k.shift.end_time}{k.shift.overnight ? ', overnight' : ''})</p>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                  <span />
                  <span className="muted text-[11px] font-semibold uppercase">{t('kiosk.in')}</span>
                  <span className="muted text-[11px] font-semibold uppercase">{t('kiosk.out')}</span>
                  <span className="muted text-left text-[11px] font-semibold uppercase">{t('kiosk.scheduled')}</span>
                  <b>{fmtTime(k.scheduled_in)}</b><b>{fmtTime(k.scheduled_out)}</b>
                  <span className="muted text-left text-[11px] font-semibold uppercase">{t('kiosk.actual')}</span>
                  <b data-testid="kiosk-actual-in">{fmtTime(k.actual_in)}</b><b>{fmtTime(k.actual_out)}</b>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  {k.actual_in ? <span>{t('kiosk.late')}: <b>{mins(k.late_minutes)}</b></span> : k.late_minutes_if_now > 0 ? <span className="text-amber-700 dark:text-amber-300">{t('kiosk.late')}: <b>{mins(k.late_minutes_if_now)}</b></span> : null}
                  {k.actual_in && <span>{t('kiosk.worked')}: <b>{mins(k.worked_minutes)}</b></span>}
                </div>
              </div>
              {next === 'out' && k.early_departure_minutes_if_now > 0 && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-sm font-semibold text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">{t('kiosk.early_warning')} ({mins(k.early_departure_minutes_if_now)})</p>}
              <div className="mt-4">
                {next === 'in' ? <Button size="lg" className="w-full" icon={LogIn} loading={sending} disabled={disabled} onClick={() => punch('in')}>{sending ? t('kiosk.confirming') : t('kiosk.punch_in')}</Button>
                  : next === 'out' ? <Button size="lg" variant="danger" className="w-full" icon={LogOut} loading={sending} disabled={disabled} onClick={() => punch('out')}>{sending ? t('kiosk.confirming') : t('kiosk.punch_out')}</Button>
                  : <Badge status="completed" label={t('kiosk.done_today')} />}
              </div>
              {!online && <p className="mt-2 text-sm font-semibold text-rose-600">{t('kiosk.offline')}</p>}
              <button type="button" onClick={reset} className="mt-3 text-sm font-semibold text-slate-500 underline">{t('kiosk.back')}</button>
            </div>
          )}
      </Card>

      {cam && found && <CameraCapture open onClose={() => setCam(null)} purpose={cam === 'in' ? 'punch_in' : 'punch_out'} employeeId={found.employee.id} busy={sending}
        title={`Selfie: ${found.employee.name}`} subtitle="Ask the employee to face the camera."
        onCapture={(c) => send(cam, { photo: c })} onSkip={mode(cam) === 'optional' ? () => send(cam) : undefined}
        onUnavailable={mode(cam) === 'mandatory' && found.photo_policy?.allow_exception ? (reason) => send(cam, { photo_exception: reason }) : undefined} />}
      <ScanDialog open={scan} onClose={() => setScan(false)} title={t('kiosk.scan')} onResult={(text) => { setScan(false); const c = codeFromScan(text); setCode(c); lookup(c); }} />
    </div>
  );
}

// ───────── full-screen kiosk ─────────
export function KioskScreen() {
  const { cfg, err } = useKioskConfig();
  const nav = useNavigate();
  const online = useOnline();
  const now = useClock();
  const [fs, setFs] = useState(!!document.fullscreenElement);
  const [exit, setExit] = useState(false);
  useEffect(() => { const f = () => setFs(!!document.fullscreenElement); document.addEventListener('fullscreenchange', f); return () => document.removeEventListener('fullscreenchange', f); }, []);
  const goFull = () => { document.documentElement.requestFullscreen?.().catch(() => {}); };
  const { t } = useT(cfg?.language ?? 'en');

  if (err) return <div className="p-8"><Card className="p-6"><p role="alert" className="font-semibold text-rose-600">{err}</p><Button className="mt-3" onClick={() => nav('/kiosk')}>Back</Button></Card></div>;
  if (!cfg) return <div className="flex min-h-screen items-center justify-center"><Spinner /></div>;
  const blocked = !cfg.enabled ? 'off' : cfg.require_registered_device && !cfg.device ? 'device' : null;
  return (
    <div className="min-h-screen bg-slate-100 p-4 dark:bg-slate-950 md:p-6" data-testid="kiosk-screen">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-2xl font-extrabold text-slate-900 dark:text-white">{t('kiosk.title')}</p>
          <p className="muted text-sm">{cfg.device ? `${cfg.device.name} · ${cfg.device.branch_name ?? ''}` : 'Attended kiosk'}</p>
        </div>
        <div className="text-center">
          <p className="font-mono text-4xl font-extrabold tabular-nums text-slate-900 dark:text-white">{istClock(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}</p>
          <p className="muted text-sm">{istClock(now, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <div className="flex items-center gap-2">
          <span data-testid="kiosk-network" className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${online ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300'}`}>
            {online ? <Wifi className="size-3.5" /> : <WifiOff className="size-3.5" />}{online ? t('kiosk.online') : t('kiosk.offline')}</span>
          {!fs && document.fullscreenEnabled && <Button variant="secondary" size="sm" icon={Maximize} onClick={goFull}>{t('kiosk.fullscreen')}</Button>}
          <Button variant="secondary" size="sm" icon={KeyRound} onClick={() => setExit(true)}>{t('kiosk.exit')}</Button>
        </div>
      </header>
      {blocked === 'off' ? <ModuleOff name="The attendance kiosk" />
        : blocked === 'device' ? <Card className="p-10 text-center"><ShieldOff className="mx-auto size-12 text-rose-500" /><p className="mt-3 text-2xl font-bold">{t('kiosk.device_unregistered')}</p><p className="muted mt-1">An HR administrator can register this device in Front Desk → Employee Attendance Kiosk.</p></Card>
        : <KioskPanel cfg={cfg} big online={online} autoReset />}
      <ExitDialog open={exit} pin={cfg.exit_pin_set} onClose={() => setExit(false)} onOk={() => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); nav('/kiosk'); }} />
    </div>
  );
}

function ExitDialog({ open, pin, onClose, onOk }: { open: boolean; pin: boolean; onClose: () => void; onOk: () => void }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (open) { setV(''); setErr(''); } }, [open]);
  const submit = async () => {
    setBusy(true); setErr('');
    try { await api.post('/front-desk/kiosk/exit-check', pin ? { pin: v } : { password: v }); onOk(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Exit kiosk" subtitle={pin ? 'Enter the kiosk exit PIN set by the administrator.' : 'No exit PIN is set: enter the operator’s own password.'} size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!v} onClick={submit}>Exit</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); if (v) submit(); }}>
        <Field label={pin ? 'Exit PIN' : 'Password'}>
          <input aria-label={pin ? 'Exit PIN' : 'Password'} className="input" type="password" inputMode={pin ? 'numeric' : undefined} autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} autoFocus />
        </Field>
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-rose-600">{err}</p>}
      </form>
    </Modal>
  );
}

// ───────── operator page ─────────
export default function Kiosk() {
  const { cfg, err, reload } = useKioskConfig();
  const nav = useNavigate();
  const recent = useApi<any[]>('/front-desk/kiosk/recent');
  const open = () => { document.documentElement.requestFullscreen?.().catch(() => {}); nav('/kiosk/screen'); };
  return (
    <>
      <PageHeader title="Employee Attendance Kiosk" subtitle="Attended kiosk: the front desk verifies the person and records their punch by Employee ID. Selfie, shift and branch rules apply as usual." icon={MonitorSmartphone}
        actions={cfg?.enabled ? <Button icon={Maximize} onClick={open}>Open full-screen kiosk</Button> : undefined} />
      {err ? <Card className="p-6"><p role="alert" className="text-rose-600">{err}</p></Card>
        : !cfg ? <Spinner />
        : !cfg.enabled ? <ModuleOff name="The attendance kiosk" />
        : (
          <div className="space-y-4">
            {cfg.require_registered_device && !cfg.device && <Card className="border-amber-300 p-4 text-sm"><b>This device is not registered.</b> Registered kiosk devices are required, so punches from this browser are refused until HR registers it below (or on another device) and it stores the device token.</Card>}
            <KioskPanel cfg={cfg} onPunched={recent.reload} />
            <Card>
              <CardHeader title="Recent kiosk punches" subtitle="Today and yesterday, in your branches" />
              {recent.loading && !recent.data ? <div className="p-6"><Spinner /></div> : !recent.data?.length ? <Empty title="No kiosk punches yet" /> : (
                <Table head={['Employee', 'Branch', 'Date', 'In', 'Out', 'Late', 'Status']}>
                  {recent.data.map((r) => (
                    <tr key={r.id}>
                      <td><b>{r.name}</b><div className="muted text-xs">{r.code}</div></td><td>{r.branch_name}</td><td>{fmtDate(r.date)}</td>
                      <td>{fmtTime(r.punch_in)}</td><td>{fmtTime(r.punch_out)}</td><td>{r.late_minutes ? mins(r.late_minutes) : '—'}</td>
                      <td><Badge status={r.status} />{r.photo_status === 'exception' && <Badge tone="amber" label="No selfie" />}</td>
                    </tr>
                  ))}
                </Table>
              )}
            </Card>
            <ThisDevice cfg={cfg} onChange={reload} />
            <Devices cfg={cfg} onChange={reload} />
          </div>
        )}
    </>
  );
}

/** The device token stored in this browser (any operator can install a token issued by HR on the kiosk device). */
function ThisDevice({ cfg, onChange }: { cfg: KioskConfig; onChange: () => void }) {
  const { toast } = useToast();
  const [v, setV] = useState('');
  const save = () => { localStorage.setItem(DEVICE_KEY, v.trim()); setV(''); toast('Device token saved on this browser.'); onChange(); };
  const forget = () => { localStorage.removeItem(DEVICE_KEY); toast('Device token removed from this browser.'); onChange(); };
  return (
    <Card className="p-4 text-sm" data-testid="this-device">
      <p className="font-semibold">This browser as a kiosk device</p>
      {cfg.device ? <p className="mt-1">Registered as <b>{cfg.device.name}</b> ({cfg.device.branch_name}). <button className="ml-2 text-xs font-semibold text-rose-600 underline" onClick={forget}>Remove token from this browser</button></p>
        : (
          <>
            {cfg.device_token_rejected && <p className="mt-1 text-rose-600">The token stored here is revoked or unknown. <button className="ml-1 text-xs font-semibold underline" onClick={forget}>Remove it</button></p>}
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (v.trim()) save(); }}>
              <input aria-label="Device token" className="input" placeholder="Paste the device token issued by HR" value={v} onChange={(e) => setV(e.target.value)} autoComplete="off" />
              <Button type="submit" variant="secondary" disabled={!v.trim()}>Save token</Button>
            </form>
          </>
        )}
    </Card>
  );
}

function Devices({ cfg, onChange }: { cfg: KioskConfig; onChange: () => void }) {
  const meta = useFdMeta();
  const allowed = !!meta && ['admin', 'hr'].includes(meta.scope.mode) && meta.scope.edit;
  return allowed ? <DeviceAdmin cfg={cfg} branches={meta!.branches} onChange={onChange} /> : null;
}
function DeviceAdmin({ cfg, branches, onChange }: { cfg: KioskConfig; branches: { id: string; name: string }[]; onChange: () => void }) {
  const { toast, fail } = useToast();
  const list = useApi<any[]>('/front-desk/kiosk/devices');
  const [add, setAdd] = useState(false);
  const [form, setForm] = useState({ name: '', branch_id: '' });
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const [reason, setReason] = useState('');
  const register = async () => {
    setBusy(true);
    try { const r = await api.post('/front-desk/kiosk/devices', form); setIssued({ name: r.name, token: r.token }); setAdd(false); setForm({ name: '', branch_id: '' }); list.reload(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const useHere = (token: string) => { localStorage.setItem(DEVICE_KEY, token); toast('This browser is now a registered kiosk device.'); setIssued(null); onChange(); };
  const doRevoke = async () => {
    setBusy(true);
    try { await api.post(`/front-desk/kiosk/devices/${revoke.id}/revoke`, { reason }); toast('Device revoked.'); setRevoke(null); setReason(''); list.reload(); onChange(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader title="Kiosk devices" subtitle={cfg.require_registered_device ? 'Required: punches are accepted only from an active device of the employee’s branch.' : 'Optional: registration is not required by the current Front Desk settings.'}
        actions={<Button size="sm" icon={Plus} onClick={() => setAdd(true)}>Register device</Button>} />
      {list.error ? <p role="alert" className="p-5 text-sm text-rose-600">{list.error}</p>
        : list.loading && !list.data ? <div className="p-6"><Spinner /></div> : !list.data?.length ? <Empty title="No kiosk devices registered" /> : (
        <Table head={['Device', 'Branch', 'Registered', 'Last seen', 'Status', '']}>
          {list.data.map((d) => (
            <tr key={d.id}>
              <td><b>{d.name}</b></td><td>{d.branch_name}</td><td>{fmtDateTime(d.registered_at)}<div className="muted text-xs">{d.registered_by}</div></td>
              <td>{d.last_seen_at ? fmtDateTime(d.last_seen_at) : '—'}</td>
              <td>{d.active ? <Badge tone="green" label="Active" /> : <Badge tone="slate" label={`Revoked ${fmtDate(d.revoked_at)}`} />}</td>
              <td className="text-right">{!!d.active && <Button size="sm" variant="secondary" icon={Ban} onClick={() => setRevoke(d)}>Revoke</Button>}</td>
            </tr>
          ))}
        </Table>
      )}
      <Modal open={add} onClose={() => setAdd(false)} title="Register kiosk device" subtitle="A device token is issued once. Only its fingerprint is stored on the server."
        footer={<><Button variant="secondary" onClick={() => setAdd(false)}>Cancel</Button><Button loading={busy} disabled={!form.name.trim() || !form.branch_id} onClick={register}>Register</Button></>}>
        <div className="space-y-3">
          <Field label="Device name" required><input aria-label="Device name" className="input" maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Reception tablet – Ground floor" /></Field>
          <Field label="Branch" required><select aria-label="Branch" className="input" value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}><option value="">Choose…</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        </div>
      </Modal>
      <Modal open={!!issued} onClose={() => setIssued(null)} title={`Device token: ${issued?.name ?? ''}`} subtitle="Copy it now, or use it on this browser. It will not be shown again."
        footer={<><Button variant="secondary" onClick={() => setIssued(null)}>Done</Button><Button onClick={() => issued && useHere(issued.token)}>Use on this browser</Button></>}>
        <div className="flex items-center gap-2"><code data-testid="device-token" className="block flex-1 break-all rounded-lg bg-slate-100 p-3 text-xs dark:bg-slate-800">{issued?.token}</code>
          <Button size="sm" variant="secondary" icon={Copy} onClick={() => issued && navigator.clipboard?.writeText(issued.token).then(() => toast('Copied.'), () => toast('Copy failed: select the token and copy it manually.'))}>Copy</Button></div>
        <p className="muted mt-2 text-xs">On the kiosk device, sign in as the front desk operator, open Employee Attendance Kiosk and paste the token under “This browser as a kiosk device”.</p>
      </Modal>
      <Modal open={!!revoke} onClose={() => setRevoke(null)} title={`Revoke ${revoke?.name ?? ''}?`} subtitle="The device stops being accepted immediately. This is recorded in the audit log."
        footer={<><Button variant="secondary" onClick={() => setRevoke(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={doRevoke}>Revoke</Button></>}>
        <Field label="Reason (optional)"><input aria-label="Reason" className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
    </Card>
  );
}
