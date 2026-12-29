import { useEffect, useId, useState } from 'react';
import type { ReactNode, ButtonHTMLAttributes, ComponentType } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Loader2, X, Inbox, Printer, AlertTriangle } from 'lucide-react';
import { statusTone, titleCase, toneClass, initials } from '../lib/format.ts';
import { useApp } from '../lib/ctx.tsx';
import { AuthImg } from './AuthImg.tsx';

type Icon = ComponentType<{ className?: string }>;
const BTN = {
  primary: 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm',
  secondary: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
  ghost: 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
  danger: 'bg-rose-600 text-white hover:bg-rose-700 shadow-sm',
  soft: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20',
  softDanger: 'bg-rose-50 text-rose-700 hover:bg-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20',
};
export function Button({ variant = 'primary', size = 'md', icon: I, loading, children, className = '', ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BTN; size?: 'sm' | 'md' | 'lg'; icon?: Icon; loading?: boolean }) {
  const sz = size === 'sm' ? 'px-2.5 py-1.5 text-xs gap-1.5' : size === 'lg' ? 'px-5 py-3 text-sm gap-2' : 'px-3.5 py-2 text-sm gap-2';
  return (
    <button type="button" {...p} disabled={p.disabled || loading}
      className={`inline-flex items-center justify-center rounded-xl font-semibold whitespace-nowrap transition disabled:opacity-50 ${sz} ${BTN[variant]} ${className}`}>
      {loading ? <Loader2 className="size-4 animate-spin" /> : I ? <I className="size-4 shrink-0" /> : null}
      {children}
    </button>
  );
}

export const Card = ({ children, className = '', ...rest }: { children: ReactNode; className?: string; 'data-testid'?: string }) => <div {...rest} className={`card ${className}`}>{children}</div>;
export function CardHeader({ title, subtitle, actions, icon: I }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: Icon }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
      <div className="flex min-w-0 items-center gap-2.5">
        {I && <I className="size-4.5 shrink-0 text-emerald-600" />}
        <div className="min-w-0">
          <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">{title}</h3>
          {subtitle && <p className="muted truncate text-xs">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, icon: I, actions, badge }: { title: string; subtitle?: string; icon?: Icon; actions?: ReactNode; badge?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        {I && <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-sm"><I className="size-5.5" /></div>}
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            <span className="truncate">{title}</span>
            {badge && <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">{badge}</span>}
          </h1>
          {subtitle && <p className="muted text-sm">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export const Badge = ({ status, label, tone }: { status?: string | null; label?: string; tone?: string }) => (
  <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap ${tone ? toneClass(tone) : statusTone(status)}`}>{label ?? titleCase(status)}</span>
);
/** Initials, or the person's profile photo: pass `photo` (photo id) or `empId` (looked up in the employee directory). */
export function Avatar({ name, size = 'md', photo, empId }: { name?: string | null; size?: 'sm' | 'md' | 'lg' | 'xl'; photo?: string | null; empId?: string | null }) {
  const app = useApp();
  const id = photo ?? (empId ? app?.employees?.find((e) => e.id === empId)?.photo_id : null) ?? null;
  const dim = size === 'sm' ? 'size-7 text-[10px]' : size === 'lg' ? 'size-14 text-lg' : size === 'xl' ? 'size-24 text-2xl' : 'size-9 text-xs';
  const initialsEl = <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-emerald-100 font-bold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 ${dim}`}>{initials(name)}</span>;
  return id ? <AuthImg id={id} alt={name ? `${name}'s photo` : ''} className={`shrink-0 rounded-full ${dim}`} fallback={initialsEl} /> : initialsEl;
}
export const Spinner = ({ label = 'Loading…' }: { label?: string }) => (
  <div className="muted flex items-center justify-center gap-2 p-10 text-sm"><Loader2 className="size-4 animate-spin" />{label}</div>
);
export const Empty = ({ title = 'Nothing here yet', hint, icon: I = Inbox }: { title?: string; hint?: string; icon?: Icon }) => (
  <div className="flex flex-col items-center justify-center gap-1.5 px-6 py-12 text-center">
    <div className="mb-1 flex size-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800"><I className="size-6" /></div>
    <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</p>
    {hint && <p className="muted max-w-sm text-xs">{hint}</p>}
  </div>
);
export const ErrorBox = ({ message }: { message: string }) => (
  <div className="m-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200"><AlertTriangle className="size-4 shrink-0" />{message}</div>
);

export function Stat({ label, value, icon: I, tone = 'emerald', hint, onClick }: { label: string; value: ReactNode; icon: Icon; tone?: 'emerald' | 'sky' | 'amber' | 'rose' | 'violet' | 'slate'; hint?: ReactNode; onClick?: () => void }) {
  const tones = { emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300', sky: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300', amber: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
    rose: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300', violet: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300', slate: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' };
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag onClick={onClick} className={`card flex items-center gap-3.5 p-4 text-left ${onClick ? 'transition hover:border-emerald-300 hover:shadow-md dark:hover:border-emerald-700' : ''}`}>
      <div className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}><I className="size-5" /></div>
      <div className="min-w-0">
        <p className="muted truncate text-xs font-semibold">{label}</p>
        <p className="truncate text-2xl leading-tight font-extrabold text-slate-900 dark:text-white">{value}</p>
        {hint && <p className="muted truncate text-[11px]">{hint}</p>}
      </div>
    </Tag>
  );
}

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  const w = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size];
  const titleId = useId();
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[1000] flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-sm sm:items-center sm:p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          <motion.div role="dialog" aria-modal="true" aria-labelledby={titleId} initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16 }} transition={{ duration: 0.18 }}
            className={`flex max-h-[92vh] w-full ${w} flex-col rounded-t-2xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-slate-900`}>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <div className="min-w-0"><h2 id={titleId} className="text-base font-bold text-slate-900 dark:text-white">{title}</h2>{subtitle && <p className="muted text-xs">{subtitle}</p>}</div>
              <button aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="size-4.5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-5 py-3.5 dark:border-slate-800">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string; count?: number }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold whitespace-nowrap transition ${value === t.key ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
          {t.label}
          {!!t.count && <span className={`rounded-full px-1.5 text-[10px] font-bold ${value === t.key ? 'bg-white/25' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'}`}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export const Field = ({ label, children, hint, required, className = '' }: { label: string; children: ReactNode; hint?: string; required?: boolean; className?: string }) => (
  <label className={`block ${className}`}>
    <span className="label">{label}{required && <span className="text-rose-500"> *</span>}</span>
    {children}
    {hint && <span className="muted mt-1 block text-[11px]">{hint}</span>}
  </label>
);
export const Table = ({ head, children, className = '' }: { head: ReactNode[]; children: ReactNode; className?: string }) => (
  <div className={`overflow-x-auto ${className}`}>
    <table className="w-full min-w-max border-collapse">
      <thead><tr className="border-b border-slate-100 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40">{head.map((h, i) => <th key={i} className="th">{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{children}</tbody>
    </table>
  </div>
);
export const Info = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="min-w-0"><p className="muted text-[11px] font-semibold tracking-wide uppercase">{label}</p><div className="text-sm font-medium break-words text-slate-800 dark:text-slate-100">{value ?? '—'}</div></div>
);
export const Bar = ({ value, max, tone = 'bg-emerald-500' }: { value: number; max: number; tone?: string }) => (
  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className={`h-full rounded-full ${tone}`} style={{ width: `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%` }} /></div>
);

/** Renders children on screen and mirrors them into #print-root so window.print() outputs only the document. */
export function Printable({ children, active }: { children: ReactNode; active: boolean }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useEffect(() => { setRoot(document.getElementById('print-root')); }, []);
  return (
    <>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-1 text-black dark:border-slate-700">{children}</div>
      {active && root && createPortal(children, root)}
    </>
  );
}
export const PrintButton = ({ label = 'Print / Save PDF' }: { label?: string }) => <Button icon={Printer} onClick={() => window.print()}>{label}</Button>;

export function useForm<T extends Record<string, any>>(initial: T) {
  const [v, setV] = useState<T>(initial);
  return { v, setV, set: (k: keyof T, val: any) => setV((p) => ({ ...p, [k]: val })), bind: (k: keyof T) => ({ value: v[k] ?? '', onChange: (e: { target: { value: string } }) => setV((p) => ({ ...p, [k]: e.target.value })) }) };
}
