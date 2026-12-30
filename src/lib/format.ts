const TZ = 'Asia/Kolkata';
export const fmtDate = (d?: string | null): string => {
  if (!d) return '—';
  const dt = new Date(d.length === 10 ? d + 'T00:00:00Z' : d);
  return Number.isNaN(dt.getTime()) ? d : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: d.length === 10 ? 'UTC' : TZ });
};
export const fmtTime = (iso?: string | null): string => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: TZ }) : '—');
export const fmtDateTime = (iso?: string | null): string => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : '—');
export const fmtMonth = (m?: string | null): string => (m ? new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '—');
export const inr = (n?: number | null, dash = '—'): string => (n === null || n === undefined || Number.isNaN(Number(n)) ? dash : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
export const hours = (min?: number | null): string => (!min ? '—' : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`);
export const titleCase = (s?: string | null): string => (s ? s.replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');
export const initials = (name?: string | null): string => (name ?? '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
export const todayIST = (): string => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const addDays = (d: string, n: number): string => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

const TONES: Record<string, string> = {
  good: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
  warn: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  bad: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  info: 'bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300',
  neutral: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  violet: 'bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300',
};
const STATUS_TONE: Record<string, keyof typeof TONES> = {
  approved: 'good', active: 'good', present: 'good', paid: 'good', verified: 'good', completed: 'good', confirmed: 'good', achieved: 'good', hired: 'good', done: 'good', resolved: 'good', issued: 'good', available: 'good', acknowledged: 'good', closed: 'neutral', open: 'info',
  pending: 'warn', submitted: 'warn', late: 'warn', half_day: 'warn', missing_punch: 'bad', processed: 'warn', probation: 'warn', on_probation: 'warn', in_progress: 'info', review: 'violet', reviewed: 'violet', unpaid: 'warn', on_hold: 'warn', extended: 'warn', notice: 'warn', returned: 'violet', under_calibration: 'warn', accepted: 'info', screening: 'info', interview: 'violet', offered: 'violet', scheduled: 'info', planned: 'info', draft: 'neutral', todo: 'neutral', logged: 'neutral', captured: 'neutral', applied: 'neutral', assigned: 'info', out: 'violet', disbursed: 'info', on_leave: 'info', not_in: 'neutral', missing: 'neutral', not_required: 'neutral',
  locked: 'neutral', technical: 'info', hr_interview: 'violet', pending_approval: 'warn', passed: 'good', not_confirmed: 'bad',
  stopped: 'neutral', auto_stopped: 'neutral', due_soon: 'warn', overdue: 'bad', damaged: 'bad', under_maintenance: 'warn', not_uploaded: 'neutral', uploaded: 'info', pending_verification: 'warn', lost: 'bad', transferred: 'info', inside: 'good', outside: 'warn', offline: 'neutral',
  rejected: 'bad', cancelled: 'bad', absent: 'bad', failed: 'bad', missed: 'bad', exited: 'bad', withdrawn: 'bad', retired: 'bad', inactive: 'neutral', archived: 'neutral', disabled: 'bad',
};
export const toneClass = (tone: string): string => TONES[tone] ?? TONES.neutral;
export const statusTone = (status?: string | null): string => TONES[STATUS_TONE[status ?? ''] ?? 'neutral'];
export const monthEnd = (m: string): string => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
