// Small dependency-free chart kit (SVG + HTML). Every chart takes live rows from the API; nothing is hardcoded.
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';

export const SERIES = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)'];
export interface SeriesDef { key: string; label: string }
const num = (v: unknown) => Number(v) || 0;
const plain = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1 });
export const compactInr = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)} L` : n >= 1e3 ? `₹${(n / 1e3).toFixed(1)}k` : `₹${Math.round(n)}`);
const niceMax = (v: number) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };

export const NoData = ({ hint = 'No data for the selected filters yet.', testId }: { hint?: string; testId?: string }) => <p data-testid={testId} data-empty="true" className="muted px-5 py-8 text-center text-sm">{hint}</p>;
export const Legend = ({ items }: { items: { label: string; color: string }[] }) => (
  <ul className="flex flex-wrap gap-x-4 gap-y-1 px-5 pt-3 text-xs text-slate-600 dark:text-slate-300">{items.map((i) => <li key={i.label} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: i.color }} />{i.label}</li>)}</ul>
);

/** Horizontal bars: one measure across categories. `max` per row turns it into "value of total" (e.g. leave used of allotted). */
export function HBars({ data, format = plain, color = SERIES[0], testId }: { data: { label: ReactNode; value: number; max?: number; note?: string; key?: string }[]; format?: (n: number) => string; color?: string; testId?: string }) {
  if (!data.length) return <NoData testId={testId} />;
  const top = Math.max(1, ...data.map((d) => d.max ?? d.value));
  return (
    <div data-testid={testId} className="space-y-3 p-5">
      {data.map((d, i) => (
        <div key={d.key ?? i} title={`${typeof d.label === 'string' ? d.label : ''} ${format(d.value)}${d.note ? ` · ${d.note}` : ''}`}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm"><span className="min-w-0 truncate font-medium">{d.label}</span><span className="shrink-0 font-bold tabular-nums">{format(d.value)}{d.note && <span className="muted ml-1.5 text-xs font-medium">{d.note}</span>}</span></div>
          <div className="h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--c-track)' }}><div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, (d.value / top) * 100)}%`, background: color, minWidth: d.value > 0 ? 4 : 0 }} /></div>
        </div>
      ))}
    </div>
  );
}

/** Donut: share of a whole, at most five slices (the rest fold into "Other"). */
export function Donut({ data, centerLabel, format = plain, testId }: { data: { label: string; value: number }[]; centerLabel?: string; format?: (n: number) => string; testId?: string }) {
  // Order is the caller's (stable per entity), so a slice keeps its colour when the numbers change.
  const rows = data.filter((d) => d.value > 0);
  const shown = rows.length > 5 ? [...rows.slice(0, 4), { label: 'Other', value: rows.slice(4).reduce((t, d) => t + d.value, 0) }] : rows;
  const total = shown.reduce((t, d) => t + d.value, 0);
  const [hover, setHover] = useState<number | null>(null);
  if (!total) return <NoData testId={testId} />;
  const R = 54, C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-5 p-5">
      <svg viewBox="0 0 140 140" className="size-36 shrink-0" role="img" aria-label={`Donut chart: ${shown.map((d) => `${d.label} ${format(d.value)}`).join(', ')}`}>
        <g transform="rotate(-90 70 70)">
          {shown.map((d, i) => {
            const len = (d.value / total) * C, gap = shown.length > 1 ? 2 : 0;
            const el = <circle key={d.label} cx="70" cy="70" r={R} fill="none" stroke={SERIES[i]} strokeWidth={hover === i ? 22 : 18} strokeDasharray={`${Math.max(0.5, len - gap)} ${C}`} strokeDashoffset={-acc} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}><title>{`${d.label}: ${format(d.value)} (${Math.round((d.value / total) * 100)}%)`}</title></circle>;
            acc += len;
            return el;
          })}
        </g>
        <text x="70" y="68" textAnchor="middle" className="fill-slate-900 text-[20px] font-extrabold dark:fill-white">{hover === null ? format(total) : format(shown[hover].value)}</text>
        <text x="70" y="84" textAnchor="middle" className="fill-slate-500 text-[9px] font-semibold dark:fill-slate-400">{hover === null ? centerLabel ?? 'Total' : shown[hover].label.slice(0, 18)}</text>
      </svg>
      <ul className="min-w-40 flex-1 space-y-1.5 text-sm">
        {shown.map((d, i) => (
          <li key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} className={`flex items-center gap-2 rounded-lg px-1.5 py-0.5 ${hover === i ? 'bg-slate-100 dark:bg-slate-800' : ''}`}>
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: SERIES[i] }} /><span className="min-w-0 flex-1 truncate">{d.label}</span><span className="font-bold tabular-nums">{format(d.value)}</span><span className="muted w-9 text-right text-xs tabular-nums">{Math.round((d.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Line chart over time with a crosshair tooltip. All series share one y-axis. */
export function TrendChart({ data, series, xLabel, format = plain, testId }: { data: Record<string, any>[]; series: SeriesDef[]; xLabel: (row: Record<string, any>) => string; format?: (n: number) => string; testId?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length || !data.some((d) => series.some((s) => num(d[s.key]) > 0))) return <NoData testId={testId} />;
  const W = 640, H = 220, L = 34, Rt = 12, T = 12, B = 26;
  const max = niceMax(Math.max(...data.flatMap((d) => series.map((s) => num(d[s.key])))));
  const x = (i: number) => L + (data.length === 1 ? (W - L - Rt) / 2 : (i / (data.length - 1)) * (W - L - Rt));
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const step = Math.max(1, Math.ceil(data.length / 7));
  const move = (e: React.MouseEvent | React.TouchEvent) => {
    const r = box.current!.getBoundingClientRect();
    const cx = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const px = ((cx - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(data.length - 1, Math.round(((px - L) / (W - L - Rt)) * (data.length - 1)))));
  };
  return (
    <div data-testid={testId}>
      {series.length > 1 && <Legend items={series.map((s, i) => ({ label: s.label, color: SERIES[i] }))} />}
      <div ref={box} className="relative px-3 pt-2 pb-3" onMouseMove={move} onMouseLeave={() => setHover(null)} onTouchStart={move} onTouchMove={move}>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Trend of ${series.map((s) => s.label).join(' and ')} from ${xLabel(data[0])} to ${xLabel(data.at(-1)!)}`}>
          {ticks.map((t) => <g key={t}><line x1={L} x2={W - Rt} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--c-axis)' : 'var(--c-grid)'} strokeWidth="1" /><text x={L - 6} y={y(t) + 3} textAnchor="end" className="fill-slate-500 text-[10px] dark:fill-slate-400">{format(t)}</text></g>)}
          {data.map((d, i) => (i % step === 0 || i === data.length - 1) && (i === data.length - 1 || data.length - 1 - i >= step * 0.6) ? <text key={i} x={x(i)} y={H - 8} textAnchor={i === data.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'} className="fill-slate-500 text-[10px] dark:fill-slate-400">{xLabel(d)}</text> : null)}
          {series.map((s, si) => <polyline key={s.key} fill="none" stroke={SERIES[si]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={data.map((d, i) => `${x(i)},${y(num(d[s.key]))}`).join(' ')} />)}
          {hover !== null && <>
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--c-axis)" strokeWidth="1" strokeDasharray="3 3" />
            {series.map((s, si) => <circle key={s.key} cx={x(hover)} cy={y(num(data[hover][s.key]))} r="4.5" fill={SERIES[si]} stroke="var(--c-surface)" strokeWidth="2" />)}
          </>}
        </svg>
        {hover !== null && (
          <div className="pointer-events-none absolute top-2 z-10 min-w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-800" style={x(hover) / W > 0.6 ? { right: `${(1 - x(hover) / W) * 100 + 2}%` } : { left: `${(x(hover) / W) * 100 + 2}%` }}>
            <p className="mb-0.5 font-bold">{xLabel(data[hover])}</p>
            {series.map((s, si) => <p key={s.key} className="flex items-center justify-between gap-3"><span className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: SERIES[si] }} />{s.label}</span><b className="tabular-nums">{format(num(data[hover][s.key]))}</b></p>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Stacked columns: parts of a total per period, with a per-column tooltip. */
export function StackedColumns({ data, series, xLabel, format = plain, testId }: { data: Record<string, any>[]; series: SeriesDef[]; xLabel: (row: Record<string, any>) => string; format?: (n: number) => string; testId?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = data.map((d) => series.reduce((t, s) => t + num(d[s.key]), 0));
  if (!data.length || !totals.some((t) => t > 0)) return <NoData testId={testId} />;
  const max = niceMax(Math.max(...totals)), PH = 150;
  return (
    <div data-testid={testId}>
      <Legend items={series.map((s, i) => ({ label: s.label, color: SERIES[i] }))} />
      <div className="relative px-5 pt-3 pb-4">
        <div className="flex items-end gap-3 border-b" style={{ height: PH + 18, borderColor: 'var(--c-axis)' }}>
          {data.map((d, i) => (
            <div key={i} className="flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end gap-1" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => setHover(hover === i ? null : i)}>
              <span className="text-[10px] font-bold tabular-nums">{format(totals[i])}</span>
              <div className={`flex w-full max-w-14 flex-col-reverse gap-[2px] overflow-hidden rounded-t-md ${hover !== null && hover !== i ? 'opacity-50' : ''}`} style={{ height: Math.max(totals[i] > 0 ? 4 : 0, (totals[i] / max) * PH) }}>
                {series.map((s, si) => num(d[s.key]) > 0 && <div key={s.key} style={{ flexGrow: num(d[s.key]), flexBasis: 0, minHeight: 2, background: SERIES[si] }} />)}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-3">{data.map((d, i) => <span key={i} className="muted min-w-0 flex-1 truncate text-center text-[10px] font-semibold">{xLabel(d)}</span>)}</div>
        {hover !== null && (
          <div className="pointer-events-none absolute top-1 z-10 min-w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-800" style={hover / data.length > 0.5 ? { right: `${(1 - (hover + 0.2) / data.length) * 100}%` } : { left: `${((hover + 0.9) / data.length) * 100}%` }}>
            <p className="mb-0.5 font-bold">{xLabel(data[hover])} · {format(totals[hover])}</p>
            {series.map((s, si) => <p key={s.key} className="flex items-center justify-between gap-3"><span className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: SERIES[si] }} />{s.label}</span><b className="tabular-nums">{format(num(data[hover][s.key]))}</b></p>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** One segmented bar: how a single total splits (e.g. tasks by status). */
export function SplitBar({ data, format = plain, testId }: { data: { label: string; value: number }[]; format?: (n: number) => string; testId?: string }) {
  const total = data.reduce((t, d) => t + d.value, 0);
  if (!total) return <NoData testId={testId} />;
  return (
    <div data-testid={testId} className="space-y-3 p-5">
      <div className="flex h-4 gap-[2px] overflow-hidden rounded-full">{data.map((d, i) => d.value > 0 && <div key={d.label} title={`${d.label}: ${format(d.value)}`} style={{ flexGrow: d.value, flexBasis: 0, background: SERIES[i], minWidth: 4 }} />)}</div>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">{data.map((d, i) => <li key={d.label} className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: SERIES[i] }} /><span className="min-w-0 flex-1 truncate">{d.label}</span><b className="tabular-nums">{format(d.value)}</b><span className="muted w-9 text-right text-xs tabular-nums">{Math.round((d.value / total) * 100)}%</span></li>)}</ul>
    </div>
  );
}

/** Funnel: how many reach each stage, as a share of the first. */
export function Funnel({ data, testId }: { data: { stage: string; count: number }[]; testId?: string }) {
  const first = data[0]?.count ?? 0;
  if (!first) return <NoData testId={testId} hint="No onboarding records in this scope yet." />;
  return <HBars testId={testId} data={data.map((d) => ({ key: d.stage, label: d.stage, value: d.count, max: first, note: `${Math.round((d.count / first) * 100)}%` }))} />;
}
