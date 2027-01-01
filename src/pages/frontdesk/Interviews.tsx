// Front Desk — Interview Candidate Check-in. Today's (or a chosen day's) interviews from Recruitment, reception status only:
// arrival, waiting, interview start / end, departure and a temporary visitor pass. No results, feedback, salary or contact details.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarClock, CheckCircle2, DoorOpen, Hourglass, IdCard, LogIn, Play, Printer, RefreshCw, UserX, Users } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useApi, useApp, useToast } from '../../lib/ctx.tsx';
import { fmtDate, fmtTime } from '../../lib/format.ts';
import { Button, Card, CardHeader, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, Stat, Table } from '../../components/ui.tsx';
import { ModuleOff, StatusBadge, esc, printHtml, qrDataUrl, useFdMeta } from '../../components/fd.tsx';
import { INTERVIEW_STATUS } from '../../../shared/frontDesk.ts';

export interface InterviewRow {
  id: string; candidate_id: string; interview_id: string; name: string; position: string | null; department: string | null; branch_id: string | null; branch_name: string | null;
  date: string; time: string | null; round: string | null; mode: string | null; location: string | null; interviewer: string | null; interviewer_employee: { id: string; name: string } | null;
  status: string; arrived_at: string | null; started_at: string | null; completed_at: string | null; departed_at: string | null; visit_id: string | null; pass_no: string | null; pass_qr: string | null; pass_status: string | null;
  notified?: { note?: string };
}
type Act = 'arrive' | 'wait' | 'start' | 'complete' | 'depart' | 'no_show' | 'pass';
const ACT: Record<Act, { label: string; icon: typeof LogIn; variant: 'primary' | 'secondary' | 'soft' | 'softDanger'; confirm: string }> = {
  arrive: { label: 'Mark arrived', icon: LogIn, variant: 'primary', confirm: 'Record the arrival now? HR (and the interviewer, if they have a login) will be notified and a visitor pass will be issued.' },
  wait: { label: 'Waiting', icon: Hourglass, variant: 'secondary', confirm: 'Mark the candidate as waiting in the lobby?' },
  start: { label: 'Interview started', icon: Play, variant: 'soft', confirm: 'Record that the interview has started?' },
  complete: { label: 'Completed', icon: CheckCircle2, variant: 'soft', confirm: 'Record that the interview is over?' },
  depart: { label: 'Departed', icon: DoorOpen, variant: 'secondary', confirm: 'Record the departure? The visitor pass will be checked out.' },
  no_show: { label: 'No-show', icon: UserX, variant: 'softDanger', confirm: 'Mark this candidate as a no-show? Recruitment will see this in the candidate history.' },
  pass: { label: 'Issue pass', icon: IdCard, variant: 'secondary', confirm: 'Issue a temporary visitor pass for this candidate?' },
};
const NEXT: Record<string, Act[]> = { expected: ['arrive', 'no_show'], arrived: ['wait', 'start', 'depart'], waiting: ['start', 'depart'], in_interview: ['complete'], completed: ['depart'], departed: [], no_show: [] };
const WAITING = ['arrived', 'waiting'];

async function printPass(r: InterviewRow, qr: string, passNo: string, title: string) {
  const img = await qrDataUrl(qr, 220);
  printHtml(`Visitor pass ${passNo}`, `<div style="width:95mm;border:2px solid #0f172a;border-radius:10px;padding:12px;margin:8mm auto">
    <p style="margin:0;font-size:11px;letter-spacing:.2em" class="muted">${esc(title)}</p><h2 style="margin:4px 0 0">${esc(r.name)}</h2>
    <p style="margin:2px 0;font-size:12px">Interview candidate${r.position ? ` · ${esc(r.position)}` : ''}</p>
    <p style="margin:2px 0;font-size:12px">Pass <b>${esc(passNo)}</b> · ${esc(fmtDate(r.date))}${r.time ? ` · ${esc(r.time)}` : ''}</p>
    <p style="margin:2px 0;font-size:12px">Meeting: ${esc(r.interviewer ?? 'HR')}${r.branch_name ? ` · ${esc(r.branch_name)}` : ''}</p>
    <img src="${img}" style="width:40mm;height:40mm;display:block;margin:8px auto 0"/></div>`, '@page { size: A6; margin: 4mm }');
}

export default function Interviews() {
  const meta = useFdMeta();
  const [sp, setSp] = useSearchParams();
  const { toast, fail } = useToast();
  const { today } = useApp();
  const [picked, setDate] = useState('');
  const date = picked || today;
  const status = sp.get('status') ?? '';
  const [q, setQ] = useState('');
  const list = useApi<{ date: string; can_no_show: boolean; rows: InterviewRow[] }>(meta?.settings.modules.interviews ? '/front-desk/interviews' : null, { date, q: q || undefined });
  const [ask, setAsk] = useState<{ r: InterviewRow; act: Act } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!meta) return <Spinner />;
  if (!meta.settings.modules.interviews) return <ModuleOff name="Interview Check-in" />;
  const all = list.data?.rows ?? [];
  const rows = status === 'waiting' ? all.filter((r) => WAITING.includes(r.status)) : status ? all.filter((r) => r.status === status) : all;
  const canAct = meta.scope.create || meta.scope.edit;
  const run = async () => {
    if (!ask) return;
    setBusy(true);
    try {
      const r = await api.post<InterviewRow>(`/front-desk/interviews/${ask.r.candidate_id}/${ask.r.interview_id}/${ask.act}`, {});
      toast(r.notified?.note ? `${ACT[ask.act].label} recorded. ${r.notified.note}` : `${ACT[ask.act].label} recorded.`);
      setAsk(null); list.reload();
      if ((ask.act === 'arrive' || ask.act === 'pass') && r.pass_qr && r.pass_no) void printPass(r, r.pass_qr, r.pass_no, meta.settings.branding.pass_title);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const setStatus = (s: string) => { const n = new URLSearchParams(sp); if (s) n.set('status', s); else n.delete('status'); setSp(n, { replace: true }); };
  return (
    <>
      <PageHeader title="Interview Check-in" icon={CalendarClock} subtitle="Candidates scheduled in Recruitment. Reception records arrival and movement only; results and feedback stay with HR."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={() => list.reload()}>Refresh</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Interviews" value={all.length} icon={Users} tone="sky" onClick={() => setStatus('')} />
        <Stat label="Expected" value={all.filter((r) => r.status === 'expected').length} icon={CalendarClock} tone="slate" onClick={() => setStatus('expected')} />
        <Stat label="Waiting" value={all.filter((r) => WAITING.includes(r.status)).length} icon={Hourglass} tone="amber" onClick={() => setStatus('waiting')} />
        <Stat label="In interview" value={all.filter((r) => r.status === 'in_interview').length} icon={Play} tone="violet" onClick={() => setStatus('in_interview')} />
      </div>
      <Card>
        <CardHeader title={`Interviews on ${fmtDate(date)}`} subtitle={status ? `Showing: ${status === 'waiting' ? 'Arrived or waiting' : INTERVIEW_STATUS[status] ?? status}` : 'All candidates'}
          actions={<div className="flex flex-wrap items-end gap-2">
            <Field label="Date"><input type="date" className="input" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
            <Field label="Status"><select className="input" aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="waiting">Arrived or waiting</option>{Object.entries(INTERVIEW_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Search"><input className="input" placeholder="Name, position, interviewer" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          </div>} />
        {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} /></div> : !rows.length ? <Empty icon={CalendarClock} title="No interviews" hint={status ? 'No candidate has this status.' : 'No interview is scheduled in Recruitment for this day in your branches.'} /> : (
          <Table head={['Time', 'Candidate', 'Round', 'Interviewer', 'Department / Branch', 'Status', 'Timings', '']}>
            {rows.map((r) => (
              <tr key={r.id} data-testid={`iv-${r.interview_id}`}>
                <td className="td font-semibold">{r.time ?? '—'}</td>
                <td className="td"><p className="font-bold text-slate-900 dark:text-white">{r.name}</p><p className="muted text-xs">{r.position ?? 'Position not set'}</p></td>
                <td className="td">{r.round ?? '—'}<p className="muted text-xs">{[r.mode, r.location].filter(Boolean).join(' · ')}</p></td>
                <td className="td">{r.interviewer ?? '—'}{r.interviewer && !r.interviewer_employee && <p className="muted text-[11px]">No matching login — HR is notified</p>}</td>
                <td className="td">{r.department ?? '—'}<p className="muted text-xs">{r.branch_name ?? 'No branch'}</p></td>
                <td className="td"><StatusBadge status={r.status} labels={INTERVIEW_STATUS} />{r.pass_no && <p className="muted mt-1 text-[11px]">Pass {r.pass_no}</p>}</td>
                <td className="td text-xs">{r.arrived_at ? <>In {fmtTime(r.arrived_at)}</> : '—'}{r.started_at && <> · Start {fmtTime(r.started_at)}</>}{r.completed_at && <> · End {fmtTime(r.completed_at)}</>}{r.departed_at && <> · Left {fmtTime(r.departed_at)}</>}</td>
                <td className="td"><div className="flex flex-wrap justify-end gap-1.5">
                  {NEXT[r.status]?.filter((a) => (a === 'no_show' ? !!list.data?.can_no_show : canAct && r.date === today)).map((a) => {
                    const A = ACT[a];
                    return <Button key={a} size="sm" variant={A.variant} icon={A.icon} onClick={() => setAsk({ r, act: a })}>{A.label}</Button>;
                  })}
                  {canAct && meta.settings.modules.visitors && r.pass_status !== 'checked_in' && ['arrived', 'waiting', 'in_interview', 'completed'].includes(r.status) && <Button size="sm" variant="secondary" icon={IdCard} onClick={() => setAsk({ r, act: 'pass' })}>Issue pass</Button>}
                  {r.pass_qr && r.pass_status === 'checked_in' && <Button size="sm" variant="ghost" icon={Printer} aria-label={`Print pass ${r.pass_no}`} onClick={() => printPass(r, r.pass_qr!, r.pass_no!, meta.settings.branding.pass_title)}>Pass</Button>}
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Modal open={!!ask} onClose={() => setAsk(null)} size="sm" title={ask ? `${ACT[ask.act].label}: ${ask.r.name}` : ''}
        footer={<><Button variant="secondary" onClick={() => setAsk(null)}>Cancel</Button><Button loading={busy} variant={ask?.act === 'no_show' ? 'danger' : 'primary'} onClick={run}>Confirm</Button></>}>
        <p className="text-sm">{ask ? ACT[ask.act].confirm : ''}</p>
      </Modal>
    </>
  );
}
