// Employee self-service for the front desk: my visitors (pre-register, approve / reject), my couriers (collect,
// request dispatch), my gate passes and materials assigned to me. Each tab only shows the caller's own records.
import { useState } from 'react';
import { Inbox } from 'lucide-react';
import { Card, Empty, PageHeader, Spinner, Tabs } from '../../components/ui.tsx';
import { useFdMeta } from '../../components/fd.tsx';
import { MyVisitors } from './Visitors.tsx';
import { MyCouriers } from './Couriers.tsx';
import { MyMovement } from './Movement.tsx';
import { MyMaterials } from './Materials.tsx';

const TABS = [
  { key: 'visitors', label: 'My visitors', C: MyVisitors },
  { key: 'couriers', label: 'My couriers', C: MyCouriers },
  { key: 'movement', label: 'My gate passes', C: MyMovement },
  { key: 'materials', label: 'Materials with me', C: MyMaterials },
] as const;

export default function MyFrontDesk() {
  const meta = useFdMeta();
  const tabs = TABS.filter((t) => meta?.settings.modules[t.key]);
  const [tab, setTab] = useState<string>(() => new URLSearchParams(location.search).get('tab') ?? 'visitors');
  if (!meta) return <Spinner />;
  const cur = tabs.find((t) => t.key === tab) ?? tabs[0];
  return (
    <>
      <PageHeader title="My Visitors & Couriers" icon={Inbox} subtitle="Your own visitors, parcels, gate passes and materials handed to you. Nobody else's records are shown here." />
      {!meta.is_employee ? <Card><Empty title="No employee profile" hint="This login is not linked to an employee record." /></Card>
        : !tabs.length ? <Card><Empty title="Front desk services are switched off" /></Card> : (
          <>
            <Tabs value={cur.key} onChange={setTab} tabs={tabs.map((t) => ({ key: t.key, label: t.label }))} />
            <cur.C />
          </>)}
    </>
  );
}
