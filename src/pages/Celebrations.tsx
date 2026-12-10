import { useState } from 'react';
import { Cake, Award, PartyPopper, Send, Trash2, ImagePlus } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate } from '../lib/format.ts';
import { Avatar, Badge, Button, Card, CardHeader, Empty, Field, Modal, PageHeader, PrintButton, Printable, Spinner, Tabs } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';

const TEMPLATES = [
  { key: 'emerald', label: 'Emerald', bg: 'linear-gradient(135deg,#065f46,#10b981)', fg: '#ffffff' },
  { key: 'sunrise', label: 'Sunrise', bg: 'linear-gradient(135deg,#f59e0b,#ef4444)', fg: '#ffffff' },
  { key: 'royal', label: 'Royal', bg: 'linear-gradient(135deg,#312e81,#7c3aed)', fg: '#ffffff' },
  { key: 'classic', label: 'Classic', bg: '#fffbeb', fg: '#78350f' },
];
const ordinal = (n: number) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] ?? ['th', 'st', 'nd', 'rd'][n % 100] ?? 'th');

function GreetingCard({ c, tpl, message }: { c: any; tpl: (typeof TEMPLATES)[number]; message: string }) {
  const bday = c.type === 'birthday';
  return (
    <div style={{ background: tpl.bg, color: tpl.fg }} className="mx-auto flex aspect-[16/10] w-full max-w-xl flex-col items-center justify-center rounded-2xl p-8 text-center shadow-lg">
      <p className="text-xs font-bold tracking-[0.3em] uppercase opacity-80">ZKC INDIA</p>
      <p className="mt-3 text-5xl">{bday ? '🎂' : '🏆'}</p>
      <p className="mt-3 text-3xl font-extrabold tracking-tight">{bday ? 'Happy Birthday' : `Happy ${ordinal(c.years)} Work Anniversary`}</p>
      <p className="mt-1 text-2xl font-bold">{c.name}</p>
      <p className="text-sm opacity-80">{c.designation} · {c.branch_name}</p>
      <p className="mt-4 max-w-md text-sm leading-relaxed whitespace-pre-wrap">{message}</p>
      <p className="mt-4 text-xs font-semibold opacity-80">{fmtDate(c.date)}</p>
    </div>
  );
}

export default function Celebrations() {
  const { can } = useAuth();
  const { toast, fail } = useToast();
  const [tab, setTab] = useState<'up' | 'gallery'>('up');
  const { data, loading } = useApi<any[]>('/celebrations');
  const gallery = useApi<Rec[]>(tab === 'gallery' ? '/gallery' : null);
  const [card, setCard] = useState<any>(null);
  const [tpl, setTpl] = useState(TEMPLATES[0]);
  const [msg, setMsg] = useState('');
  const [manage, setManage] = useState(false);
  const open = (c: any) => { setCard(c); setMsg(c.type === 'birthday' ? 'Wishing you a wonderful year ahead filled with good health, happiness and success!' : 'Thank you for your dedication and the difference you make every day. Here’s to many more years together!'); };
  const wish = async () => { try { await api.post('/celebrations/wish', { employee_id: card.employee_id, message: msg }); toast(`Wish sent to ${card.name}.`); } catch (e) { fail(e); } };
  const when = (n: number) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`);
  return (
    <>
      <PageHeader title="Celebrations & Gallery" icon={PartyPopper} subtitle="Birthdays and work anniversaries from the employee master, greeting-card previews and the event gallery." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'up', label: 'Birthdays & Anniversaries' }, { key: 'gallery', label: 'Gallery' }]} />
      {tab === 'up' && (
        <Card className="overflow-hidden">
          <CardHeader title="Next 60 days" subtitle={`${data?.length ?? 0} celebration(s)`} />
          {loading && !data ? <Spinner /> : !data?.length ? <Empty icon={Cake} title="No celebrations in the next 60 days" /> : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
              {data.map((c) => (
                <button key={c.employee_id + c.type} onClick={() => open(c)} className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition hover:shadow-md ${c.in_days === 0 ? 'border-amber-400 bg-amber-50 dark:bg-amber-500/10' : 'border-slate-200 dark:border-slate-800'}`}>
                  <Avatar name={c.name} />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{c.name}</p><p className="muted truncate text-xs">{c.designation} · {c.branch_name}</p>
                    <p className="mt-1 flex items-center gap-1.5 text-xs font-semibold">{c.type === 'birthday' ? <Cake className="size-3.5 text-rose-500" /> : <Award className="size-3.5 text-violet-500" />}{c.type === 'birthday' ? 'Birthday' : `${ordinal(c.years)} work anniversary`} · {fmtDate(c.date).slice(0, 6)}</p></div>
                  <Badge tone={c.in_days === 0 ? 'warn' : 'neutral'} label={when(c.in_days)} />
                </button>
              ))}
            </div>
          )}
        </Card>
      )}
      {tab === 'gallery' && (
        <Card className="overflow-hidden">
          <CardHeader title="Event gallery" actions={can('celebrations', 'create') && <Button size="sm" variant="secondary" icon={ImagePlus} onClick={() => setManage(!manage)}>{manage ? 'Back to gallery' : 'Manage photos'}</Button>} />
          {manage ? <ResourceView embedded collection="gallery" createLabel="Add Photo" onChanged={gallery.reload} /> : gallery.loading && !gallery.data ? <Spinner /> : !gallery.data?.length ? <Empty icon={ImagePlus} title="No photos yet" hint="HR can add event photos with “Manage photos”." /> : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {gallery.data.map((g) => <figure key={g.id} className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800"><img src={g.data.image} alt={g.data.title} className="aspect-[4/3] w-full object-cover" /><figcaption className="p-2.5"><p className="truncate text-sm font-bold">{g.data.title}</p><p className="muted truncate text-xs">{g.data.caption} {g.data.event_date && `· ${fmtDate(g.data.event_date)}`}</p></figcaption></figure>)}
            </div>
          )}
        </Card>
      )}
      <Modal open={!!card} onClose={() => setCard(null)} size="lg" title="Greeting card preview" footer={<><Button variant="secondary" onClick={() => setCard(null)}>Close</Button><PrintButton label="Print card" /><Button icon={Send} onClick={wish}>Send wish</Button></>}>
        {card && (
          <div className="space-y-4">
            <Printable active><div className="p-3"><GreetingCard c={card} tpl={tpl} message={msg} /></div></Printable>
            <div className="flex flex-wrap items-center gap-2"><span className="label !mb-0">Template</span>{TEMPLATES.map((t) => <button key={t.key} onClick={() => setTpl(t)} style={{ background: t.bg, color: t.fg }} className={`rounded-lg px-3 py-1.5 text-xs font-bold ${tpl.key === t.key ? 'ring-2 ring-emerald-500 ring-offset-2 dark:ring-offset-slate-900' : 'border border-slate-200'}`}>{t.label}</button>)}</div>
            <Field label="Message"><textarea className="input" rows={3} maxLength={280} value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}
