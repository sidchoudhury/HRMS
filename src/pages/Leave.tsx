import { useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { useApi, useAuth } from '../lib/ctx.tsx';
import { Bar, Card, PageHeader } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';

export default function Leave() {
  const { user, can } = useAuth();
  const [key, setKey] = useState(0);
  const bal = useApi<any[]>('/leave-balances', undefined, [key]);
  const title = user!.role === 'super_admin' || user!.role === 'hr' ? 'Leave Management' : user!.role === 'manager' ? 'Leave Approvals' : 'My Leave';
  const tones = ['bg-emerald-500', 'bg-sky-500', 'bg-violet-500'];
  return (
    <>
      <PageHeader title={title} icon={CalendarDays} subtitle="Apply for CL / SL / EL or LOP. Balances are deducted on approval and restored on cancellation or rejection." />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {(bal.data ?? []).map((b, i) => (
          <Card key={b.type} className="p-4">
            <div className="flex items-baseline justify-between"><p className="text-sm font-bold">{b.label} <span className="muted font-semibold">({b.type})</span></p><p className="text-2xl font-extrabold tabular-nums">{b.available}<span className="muted text-sm font-semibold"> / {b.allotted}</span></p></div>
            <div className="mt-2"><Bar value={b.available} max={b.allotted} tone={tones[i % 3]} /></div>
            <p className="muted mt-2 text-xs">Used {b.used} · Awaiting approval {b.pending} · Available {b.available}</p>
          </Card>
        ))}
      </div>
      <ResourceView collection="leave-requests" createLabel="Apply Leave" onChanged={() => setKey((k) => k + 1)}
        subtitle={can('leave', 'approve') ? 'Approve or reject requests from your scope. Nobody can approve their own leave.' : 'Working days are computed automatically, excluding weekly offs and holidays.'} />
    </>
  );
}
