// Front Desk — Gate Pass & Employee Movement. Verifies passes approved in Staff Movement & Pass and records the actual exit
// and return. Requests and approvals stay in that module; attendance and payroll are never changed here.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlarmClock, ArrowRightLeft, Coffee, DoorOpen, History, LogIn, LogOut, RefreshCw, ShieldCheck, Ticket } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useApi, useApp, useToast } from '../../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtTime, addDays } from '../../lib/format.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Info, Modal, PageHeader, Spinner, Stat, Table, Tabs } from '../../components/ui.tsx';
import { ModuleOff, QrCode, ScanInput, useFdMeta } from '../../components/fd.tsx';
import { fdQr } from '../../../shared/frontDesk.ts';

export interface PassRow {
  id: string; pass_no: string | null; status: string; branch_name: string | null; category: string; destination: string | null; purpose: string | null; date: string;
  expected_out: string; expected_return: string; approved_by: string | null; out_at: string | null; returned_at: string | null; exit_recorded_by: string | null; return_recorded_by: string | null;
  valid_today: boolean; overdue_minutes: number; employee: { id: string; code: string; name: string; designation: string | null; department: string | null; photo_id: string | null };
}
type TabKey = 'verify' | 'outside' | 'overdue' | 'history';
const STATUS_LABEL: Record<string, string> = { pending: 'Awaiting approval', approved: 'Approved', out: 'Out', returned: 'Returned', verified: 'Return verified', rejected: 'Rejected', cancelled: 'Cancelled' };
const isBreak = (c: string) => /lunch|break/i.test(c);

function PassCard({ p, onAct, canEdit }: { p: PassRow; onAct: (p: PassRow, a: 'exit' | 'return') => void; canEdit: boolean }) {
  const problem = p.status === 'pending' ? 'Not approved yet — the employee cannot leave on this pass.'
    : p.status === 'approved' && !p.valid_today ? `Valid only on ${fmtDate(p.date)}.`
    : ['rejected', 'cancelled'].includes(p.status) ? `This pass was ${p.status}.` : null;
  return (
    <Card className={`p-4 ${problem ? 'border-rose-300 dark:border-rose-800' : p.overdue_minutes ? 'border-amber-300 dark:border-amber-700' : 'border-emerald-300 dark:border-emerald-800'}`} data-testid="pass-card">
      <div className="flex flex-wrap items-start gap-4">
        <Avatar name={p.employee.name} empId={p.employee.id} photo={p.employee.photo_id} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="text-lg font-extrabold text-slate-900 dark:text-white">{p.employee.name} <span className="muted text-sm font-semibold">· {p.employee.code}</span></p>
          <p className="muted text-sm">{[p.employee.designation, p.employee.department, p.branch_name].filter(Boolean).join(' · ')}</p>
          <div className="mt-2 flex flex-wrap gap-2"><Badge status={p.status} label={STATUS_LABEL[p.status] ?? p.status} /><Badge tone="info" label={p.category} />{p.overdue_minutes > 0 && <Badge tone="bad" label={`Overdue ${p.overdue_minutes} min`} />}</div>
        </div>
        <div className="text-right text-sm"><p className="font-mono font-bold">{p.pass_no}</p><p className="muted">{fmtDate(p.date)}</p></div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Info label="Destination" value={p.destination ?? '—'} /><Info label="Expected" value={`${p.expected_out} → ${p.expected_return}`} />
        <Info label="Actual out" value={p.out_at ? fmtTime(p.out_at) : '—'} /><Info label="Actual return" value={p.returned_at ? fmtTime(p.returned_at) : '—'} />
        <Info label="Approved by" value={p.approved_by ?? '—'} /><Info label="Purpose" value={p.purpose ?? '—'} />
      </div>
      {problem && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-2 text-sm font-semibold text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{problem}</p>}
      {canEdit && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {p.status === 'approved' && p.valid_today && <Button icon={LogOut} onClick={() => onAct(p, 'exit')}>Record exit</Button>}
          {p.status === 'out' && <Button icon={LogIn} onClick={() => onAct(p, 'return')}>Record return</Button>}
        </div>
      )}
    </Card>
  );
}

export default function Movement() {
  const meta = useFdMeta();
  const [sp, setSp] = useSearchParams();
  const { toast, fail } = useToast();
  const tab = (['verify', 'outside', 'overdue', 'history'].includes(sp.get('tab') ?? '') ? sp.get('tab') : 'verify') as TabKey;
  const [q, setQ] = useState('');
  const { today } = useApp();
  const [fromPick, setFrom] = useState('');
  const [toPick, setTo] = useState('');
  const from = fromPick || addDays(today, -7), to = toPick || today;
  const [found, setFound] = useState<PassRow | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [ask, setAsk] = useState<{ p: PassRow; a: 'exit' | 'return' } | null>(null);
  const [busy, setBusy] = useState(false);
  const on = !!meta?.settings.modules.movement;
  const list = useApi<PassRow[]>(on ? '/front-desk/movement' : null, { tab, q: q || undefined, ...(tab === 'history' ? { from, to } : {}) }, [tab]);
  const outside = useApi<PassRow[]>(on ? '/front-desk/movement' : null, { tab: 'outside' });
  if (!meta) return <Spinner />;
  if (!on) return <ModuleOff name="Gate Pass & Employee Movement" />;
  const setTab = (t: TabKey) => { const n = new URLSearchParams(sp); n.set('tab', t); setSp(n, { replace: true }); };
  const out = outside.data ?? [];
  const verify = async (code: string) => {
    setVerifying(true); setFound(null);
    try { const r = await api.get<PassRow & { kind: string }>('/front-desk/verify', { code }); if (r.kind !== 'gate_pass') throw new Error('This code is not a gate pass. Use the matching register.'); setFound(r); } catch (e) { fail(e); } finally { setVerifying(false); }
  };
  const act = async () => {
    if (!ask) return;
    setBusy(true);
    try {
      const r = await api.post<PassRow>(`/front-desk/movement/${ask.p.id}/${ask.a}`, {});
      toast(ask.a === 'exit' ? `Exit recorded for ${r.employee.name}.` : `Return recorded for ${r.employee.name}.`);
      if (found?.id === r.id) setFound(r);
      setAsk(null); list.reload(); outside.reload();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const rows = list.data ?? [];
  return (
    <>
      <PageHeader title="Gate Pass & Employee Movement" icon={ArrowRightLeft} subtitle="Verify approved gate passes and record actual exit and return. Requests and approvals stay in Staff Movement & Pass. Attendance is not changed."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={() => { list.reload(); outside.reload(); }}>Refresh</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Outside on gate pass" value={out.filter((p) => !isBreak(p.category)).length} icon={DoorOpen} tone="sky" onClick={() => setTab('outside')} />
        <Stat label="On break" value={out.filter((p) => isBreak(p.category)).length} icon={Coffee} tone="violet" onClick={() => setTab('outside')} />
        <Stat label="Overdue returns" value={out.filter((p) => p.overdue_minutes > 0).length} icon={AlarmClock} tone="rose" onClick={() => setTab('overdue')} />
        <Stat label="Today's passes" value={tab === 'verify' ? rows.length : '—'} icon={Ticket} tone="emerald" onClick={() => setTab('verify')} />
      </div>
      <Tabs<TabKey> value={tab} onChange={setTab} tabs={[{ key: 'verify', label: 'Verify & record' }, { key: 'outside', label: 'Currently outside', count: out.length }, { key: 'overdue', label: 'Overdue', count: out.filter((p) => p.overdue_minutes > 0).length }, { key: 'history', label: 'Movement history' }]} />
      {tab === 'verify' && (
        <Card className="mb-4 p-4">
          <p className="label mb-2 flex items-center gap-1.5"><ShieldCheck className="size-4" />Scan the pass QR or type the gate pass number (GP-…)</p>
          <ScanInput onSubmit={verify} busy={verifying} placeholder="GP-20270101-0001 or scan QR" label="Gate pass number" autoFocus />
          {found && <div className="mt-4"><PassCard p={found} canEdit={meta.scope.edit} onAct={(p, a) => setAsk({ p, a })} /></div>}
        </Card>
      )}
      <Card>
        <CardHeader title={{ verify: "Today's approved passes", outside: 'Employees currently outside', overdue: 'Overdue returns', history: 'Movement history' }[tab]}
          subtitle={tab === 'overdue' ? `Expected return plus ${meta.settings.movement.overdue_grace_minutes} minutes' grace has passed.` : undefined}
          actions={<div className="flex flex-wrap items-end gap-2">
            {tab === 'history' && <><Field label="From"><input type="date" className="input" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></Field><Field label="To"><input type="date" className="input" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></Field></>}
            <Field label="Search"><input className="input" placeholder="Employee ID, name or pass no." value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          </div>} />
        {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} /></div> : !rows.length ? <Empty icon={History} title="No gate passes" hint={tab === 'verify' ? 'No approved gate pass for today in your branches.' : tab === 'outside' ? 'Nobody is outside on a gate pass.' : tab === 'overdue' ? 'No overdue returns.' : 'No movement in this period.'} /> : (
          <Table head={['Pass', 'Employee', 'Category', 'Destination', 'Expected', 'Out', 'Return', 'Status', '']}>
            {rows.map((p) => (
              <tr key={p.id}>
                <td className="td"><p className="font-mono text-xs font-bold">{p.pass_no}</p><p className="muted text-xs">{fmtDate(p.date)}</p></td>
                <td className="td"><p className="font-semibold">{p.employee.name}</p><p className="muted text-xs">{p.employee.code} · {p.employee.department ?? '—'}</p></td>
                <td className="td">{p.category}</td>
                <td className="td">{p.destination ?? '—'}</td>
                <td className="td text-xs">{p.expected_out} → {p.expected_return}</td>
                <td className="td text-xs">{p.out_at ? fmtTime(p.out_at) : '—'}<p className="muted">{p.exit_recorded_by ?? ''}</p></td>
                <td className="td text-xs">{p.returned_at ? fmtTime(p.returned_at) : '—'}<p className="muted">{p.return_recorded_by ?? ''}</p></td>
                <td className="td"><Badge status={p.status} label={STATUS_LABEL[p.status] ?? p.status} />{p.overdue_minutes > 0 && <p className="mt-1 text-[11px] font-semibold text-rose-600">Overdue {p.overdue_minutes} min</p>}</td>
                <td className="td text-right">
                  {meta.scope.edit && p.status === 'approved' && p.valid_today && <Button size="sm" icon={LogOut} onClick={() => setAsk({ p, a: 'exit' })}>Exit</Button>}
                  {meta.scope.edit && p.status === 'out' && <Button size="sm" icon={LogIn} onClick={() => setAsk({ p, a: 'return' })}>Return</Button>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Modal open={!!ask} onClose={() => setAsk(null)} size="sm" title={ask ? (ask.a === 'exit' ? 'Record exit' : 'Record return') : ''}
        footer={<><Button variant="secondary" onClick={() => setAsk(null)}>Cancel</Button><Button loading={busy} onClick={act}>Confirm</Button></>}>
        {ask && <p className="text-sm">{ask.a === 'exit' ? `Record that ${ask.p.employee.name} (${ask.p.employee.code}) is leaving now on gate pass ${ask.p.pass_no}?` : `Record that ${ask.p.employee.name} (${ask.p.employee.code}) has returned now?`} The time is taken from the server clock. Attendance is not changed.</p>}
      </Modal>
    </>
  );
}

interface GpRec { id: string; status: string; data: { pass_no?: string; date: string; expected_out: string; expected_return: string; destination: string; movement_category?: string; visit_type: string; out_at?: string; returned_at?: string } }
/** Employee self-service: my gate passes (requests are made in Staff Movement & Pass) with the QR to show at the desk */
export function MyMovement() {
  const mine = useApi<GpRec[]>('/gate-passes', { mine: 1 });
  const [show, setShow] = useState<GpRec | null>(null);
  const rows = (mine.data ?? []).slice(0, 20);
  return (
    <Card>
      <CardHeader title="My gate passes" icon={Ticket} subtitle="Show the QR at the front desk when you leave and return." actions={<Link to="/gate-pass" className="text-sm font-semibold text-emerald-700 hover:underline dark:text-emerald-400">Request a gate pass →</Link>} />
      {mine.loading && !mine.data ? <Spinner /> : mine.error ? <div className="p-4"><ErrorBox message={mine.error} /></div> : !rows.length ? <Empty icon={Ticket} title="No gate passes" hint="Request one from Staff Movement & Pass." /> : (
        <Table head={['Pass', 'Date', 'Category', 'Expected', 'Out / Return', 'Status', '']}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="td font-mono text-xs font-bold">{r.data.pass_no ?? '—'}</td>
              <td className="td">{fmtDate(r.data.date)}</td>
              <td className="td">{r.data.movement_category ?? r.data.visit_type}</td>
              <td className="td text-xs">{r.data.expected_out} → {r.data.expected_return}</td>
              <td className="td text-xs">{r.data.out_at ? fmtDateTime(r.data.out_at) : '—'}{r.data.returned_at ? ` / ${fmtTime(r.data.returned_at)}` : ''}</td>
              <td className="td"><Badge status={r.status} label={STATUS_LABEL[r.status] ?? r.status} /></td>
              <td className="td text-right">{['approved', 'out'].includes(r.status) && <Button size="sm" variant="secondary" onClick={() => setShow(r)}>Show QR</Button>}</td>
            </tr>
          ))}
        </Table>
      )}
      <Modal open={!!show} onClose={() => setShow(null)} size="sm" title={`Gate pass ${show?.data.pass_no ?? ''}`} subtitle={show ? fmtDate(show.data.date) : undefined}>
        {show && <div className="flex flex-col items-center gap-2"><QrCode value={fdQr('G', show.id)} size={200} label="Gate pass QR" /><p className="muted text-center text-xs">{show.data.destination} · {show.data.expected_out} → {show.data.expected_return}</p></div>}
      </Modal>
    </Card>
  );
}
