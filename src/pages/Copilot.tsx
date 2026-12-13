import { useEffect, useRef, useState } from 'react';
import { Bot, Send, Sparkles, TriangleAlert, User } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useToast } from '../lib/ctx.tsx';
import { Button, Card, PageHeader } from '../components/ui.tsx';

interface Msg { role: 'user' | 'model'; text: string }
const SUGGESTIONS = ['How many leaves do I have left this year?', 'Explain how PF and ESI are deducted from my salary.', 'What is the late-coming and half-day rule?', 'How do I request a gate pass for a customer visit?', 'Which holidays are coming up?'];

export default function Copilot() {
  const status = useApi<{ configured: boolean; model: string }>('/ai/status');
  const { fail } = useToast();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs, busy]);
  const send = async (t = text) => {
    const q = t.trim();
    if (!q || busy) return;
    const next: Msg[] = [...msgs, { role: 'user', text: q }];
    setMsgs(next); setText(''); setBusy(true);
    try { const r = await api.post('/ai/copilot', { messages: next }); setMsgs([...next, { role: 'model', text: r.text }]); } catch (e) { fail(e); setMsgs(msgs); setText(q); } finally { setBusy(false); }
  };
  const off = status.data && !status.data.configured;
  return (
    <>
      <PageHeader title="INDO HR Copilot" badge="AI" icon={Sparkles} subtitle="Ask about your leave, attendance, company policies and payroll rules. Answers use only data you are allowed to see." />
      {off && <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"><TriangleAlert className="mt-0.5 size-4 shrink-0" /><span><b>AI is not configured on this server.</b> An administrator must set the <code className="rounded bg-black/10 px-1">GEMINI_API_KEY</code> environment variable and restart. The key stays on the server and is never sent to the browser.</span></div>}
      <Card className="flex h-[calc(100vh-15rem)] min-h-96 flex-col overflow-hidden">
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {!msgs.length && (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="mb-3 flex size-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"><Bot className="size-7" /></div>
              <p className="text-base font-bold">How can I help you today?</p>
              <div className="mt-4 flex max-w-2xl flex-wrap justify-center gap-2">{SUGGESTIONS.map((s) => <button key={s} disabled={!!off} onClick={() => send(s)} className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800">{s}</button>)}</div>
            </div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={`flex gap-2.5 ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <div className={`flex size-8 shrink-0 items-center justify-center rounded-full ${m.role === 'user' ? 'bg-slate-200 dark:bg-slate-700' : 'bg-emerald-600 text-white'}`}>{m.role === 'user' ? <User className="size-4" /> : <Bot className="size-4" />}</div>
              <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${m.role === 'user' ? 'bg-emerald-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}>{m.text}</div>
            </div>
          ))}
          {busy && <div className="muted flex items-center gap-2 text-sm"><Bot className="size-4 animate-pulse" />Thinking…</div>}
          <div ref={end} />
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex gap-2 border-t border-slate-100 p-3 dark:border-slate-800">
          <input aria-label="Message" className="input" placeholder={off ? 'AI is not configured' : 'Ask INDO HR Copilot…'} disabled={!!off} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" icon={Send} loading={busy} disabled={!!off || !text.trim()}>Send</Button>
        </form>
      </Card>
      <p className="muted mt-2 text-center text-[11px]">Responses are AI-generated guidance and not legal or tax advice{status.data?.configured ? ` · model ${status.data.model}` : ''}.</p>
    </>
  );
}
