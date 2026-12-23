import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Contact, EyeOff } from 'lucide-react';
import { openFile } from '../lib/api.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { fmtDate, fmtDateTime, fmtMonth, fmtTime, hours, inr, titleCase } from '../lib/format.ts';
import { ROLE_LABEL } from '../../shared/collections.ts';
import { Avatar, Badge, Bar, Button, Card, Empty, ErrorBox, Info, PageHeader, Spinner, Table, Tabs } from '../components/ui.tsx';

type Tab = 'profile' | 'documents' | 'attendance' | 'leave' | 'payroll' | 'assets' | 'audit';
const Restricted = () => <Empty icon={EyeOff} title="Restricted for your role" hint="Salary and payroll data is visible only to HR, Finance, the Super Administrator and the employee." />;

export default function Dossier() {
  const { user } = useAuth();
  const { employees } = useApp();
  const { fail } = useToast();
  const [sp, setSp] = useSearchParams();
  const selfOnly = user!.role === 'employee';
  const id = selfOnly ? user!.employee_id : sp.get('employee') ?? user!.employee_id;
  const [tab, setTab] = useState<Tab>('profile');
  const { data: d, loading, error } = useApi<any>(id ? `/employees/${id}/dossier` : null);
  const p = d?.profile;
  const scope = employees.filter((e) => ['super_admin', 'hr', 'finance'].includes(user!.role) || e.branch_id === user!.branch_id);
  return (
    <>
      <PageHeader title="360° Employee Dossier" icon={Contact} subtitle="One consolidated record: profile, documents, attendance, leave, payroll, assets and audit history."
        actions={!selfOnly && <select aria-label="Employee" className="input !w-72" value={id ?? ''} onChange={(e) => setSp({ employee: e.target.value })}>{scope.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select>} />
      {loading && !d ? <Spinner /> : error ? <ErrorBox message={error} /> : d && (
        <>
          <Card className="mb-4 flex flex-wrap items-center gap-x-8 gap-y-4 p-5">
            <div className="flex items-center gap-4"><Avatar name={p.name} photo={p.photo_id} empId={p.id} size="lg" /><div><p className="text-xl font-extrabold text-slate-900 dark:text-white">{p.name}</p><p className="muted text-sm">{p.designation} · {p.department}</p><p className="muted text-xs">{p.code} · {p.email}</p></div></div>
            <Info label="Status" value={<Badge status={p.status} />} /><Info label="Branch" value={`${p.branch_name} (${p.branch_code})`} /><Info label="Reporting to" value={p.manager_name ?? '—'} />
            <Info label="Joined" value={fmtDate(p.doj)} /><Info label="Portal role" value={p.role ? ROLE_LABEL[p.role as keyof typeof ROLE_LABEL] : '—'} />
          </Card>
          <Tabs value={tab} onChange={setTab} tabs={(['profile', 'documents', 'attendance', 'leave', 'payroll', 'assets', 'audit'] as Tab[]).map((k) => ({ key: k, label: titleCase(k) }))} />
          {tab === 'profile' && (
            <Card className="grid gap-x-8 gap-y-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
              {p.redacted && <p className="col-span-full flex items-center gap-2 rounded-xl bg-slate-100 p-3 text-xs font-semibold dark:bg-slate-800"><EyeOff className="size-4" />Sensitive fields (salary, bank, PAN, Aadhaar, address) are redacted on the server for your role.</p>}
              <Info label="Personal mobile" value={p.phone} /><Info label="Official mobile" value={p.official_phone} /><Info label="Personal email" value={p.personal_email} /><Info label="Gender" value={p.gender} /><Info label="Date of birth" value={p.redacted ? p.dob : fmtDate(p.dob)} /><Info label="Employment type" value={p.employment_type} />
              <Info label="Monthly gross" value={p.monthly_gross == null ? 'Restricted' : inr(p.monthly_gross)} /><Info label="PAN" value={p.pan} /><Info label="Aadhaar" value={p.aadhaar} /><Info label="UAN (PF)" value={p.uan} />
              <Info label="Bank" value={p.bank_name} /><Info label="Account number" value={p.bank_account} /><Info label="IFSC" value={p.ifsc} /><Info label="Notice period" value={`${p.notice_days} days`} />
              <Info label="Address" value={p.address ?? (p.redacted ? 'Restricted' : '—')} /><Info label="Emergency contact" value={p.emergency_contact ?? (p.redacted ? 'Restricted' : '—')} />
              <Info label="Onboarding" value={<Badge status={d.lifecycle.onboarding_status} />} /><Info label="Probation" value={<Badge status={d.lifecycle.probation_status} />} />
            </Card>
          )}
          {tab === 'documents' && (
            <Card className="overflow-hidden">{!d.lifecycle.documents.length ? <Empty title="No documents in the vault" /> : (
              <Table head={['Document', 'Number', 'File', 'Uploaded', 'Status', 'Verified by', '']}>{d.lifecycle.documents.map((x: any) => (
                <tr key={x.id}><td className="td font-semibold">{x.label}</td><td className="td font-mono text-xs">{String(x.doc_number ?? '—').split('|')[0]}</td><td className="td">{x.file_name}</td><td className="td">{fmtDateTime(x.uploaded_at)}</td><td className="td"><Badge status={x.status} /></td><td className="td">{x.verified_by ?? '—'}</td>
                  <td className="td">{(['super_admin', 'hr', 'finance'].includes(user!.role) || d.lifecycle.is_self) && <Button size="sm" variant="ghost" onClick={() => openFile(`/documents/${x.id}/file`).catch(fail)}>View</Button>}</td></tr>))}</Table>)}
              {d.letters.length > 0 && <div className="border-t border-slate-100 p-4 dark:border-slate-800"><p className="label">HR letters issued</p><ul className="space-y-1 text-sm">{d.letters.map((l: any) => <li key={l.id}>{l.data.letter_type} · {l.data.ref_no} · {fmtDate(l.data.issue_date)}</li>)}</ul></div>}
            </Card>
          )}
          {tab === 'attendance' && (
            <Card className="overflow-hidden">{!d.attendance.length ? <Empty title="No attendance recorded" /> : (
              <Table head={['Date', 'Punch in', 'Punch out', 'Hours', 'Status', 'Source']}>{d.attendance.map((a: any) => <tr key={a.date}><td className="td font-semibold">{fmtDate(a.date)}</td><td className="td">{fmtTime(a.punch_in)}</td><td className="td">{fmtTime(a.punch_out)}</td><td className="td">{hours(a.work_minutes)}</td><td className="td"><Badge status={a.status} /></td><td className="td muted text-xs capitalize">{a.source}</td></tr>)}</Table>)}</Card>
          )}
          {tab === 'leave' && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">{d.leave_balances.map((b: any) => <Card key={b.type} className="p-4"><div className="flex justify-between text-sm font-bold"><span>{b.label}</span><span>{b.available} / {b.allotted}</span></div><div className="mt-2"><Bar value={b.available} max={b.allotted} /></div><p className="muted mt-1.5 text-xs">Used {b.used} · Pending {b.pending}</p></Card>)}</div>
              <Card className="overflow-hidden">{!d.leaves.length ? <Empty title="No leave requests" /> : <Table head={['Type', 'From', 'To', 'Days', 'Reason', 'Status']}>{d.leaves.map((l: any) => <tr key={l.id}><td className="td font-semibold">{l.data.leave_type}</td><td className="td">{fmtDate(l.data.from_date)}</td><td className="td">{fmtDate(l.data.to_date)}</td><td className="td">{l.data.days}</td><td className="td max-w-72 truncate">{l.data.reason}</td><td className="td"><Badge status={l.status} /></td></tr>)}</Table>}</Card>
            </div>
          )}
          {tab === 'payroll' && (d.payslips === null ? <Card><Restricted /></Card> : (
            <div className="space-y-4">
              <Card className="overflow-hidden">{!d.payslips.length ? <Empty title="No payslips yet" /> : <Table head={['Month', 'Gross earned', 'Deductions', 'Net pay', 'Run', 'Payment']}>{d.payslips.map((s: any) => <tr key={s.id}><td className="td font-semibold">{fmtMonth(s.month)}</td><td className="td">{inr(s.gross)}</td><td className="td">{inr(s.deductions)}</td><td className="td font-bold">{inr(s.net)}</td><td className="td"><Badge status={s.run_status} /></td><td className="td"><Badge status={s.payment_status} />{s.payment_ref && <span className="muted ml-2 text-xs">{s.payment_mode} · {s.payment_ref}</span>}</td></tr>)}</Table>}</Card>
              {!!d.loans?.length && <Card className="overflow-hidden"><Table head={['Loan / advance', 'Amount', 'EMI', 'Outstanding', 'Status']}>{d.loans.map((l: any) => <tr key={l.id}><td className="td font-semibold">{l.data.loan_type}</td><td className="td">{inr(l.data.amount)}</td><td className="td">{inr(l.data.emi)}</td><td className="td">{inr(l.data.outstanding)}</td><td className="td"><Badge status={l.status} /></td></tr>)}</Table></Card>}
            </div>
          ))}
          {tab === 'assets' && (
            <Card className="overflow-hidden">{!d.assets.length && !d.tools.length ? <Empty title="No assets or tools in custody" /> : (
              <Table head={['Type', 'Tag / ID', 'Model', 'Serial', 'Status']}>
                {d.assets.map((a: any) => <tr key={a.id}><td className="td font-semibold">{a.data.asset_type}</td><td className="td">{a.data.tag}</td><td className="td">{a.data.model}</td><td className="td font-mono text-xs">{a.data.serial_no}</td><td className="td"><Badge status={a.status} /></td></tr>)}
                {d.tools.map((a: any) => <tr key={a.id}><td className="td font-semibold">Lab tool</td><td className="td">{a.data.tool_id}</td><td className="td">{a.data.name}</td><td className="td font-mono text-xs">{a.data.serial_no}</td><td className="td"><Badge status={a.status} /></td></tr>)}
              </Table>)}</Card>
          )}
          {tab === 'audit' && (d.audit === null ? <Card><Empty icon={EyeOff} title="Restricted for your role" hint="The audit trail is visible to HR and the Super Administrator." /></Card> : (
            <Card className="overflow-hidden">{!d.audit.length ? <Empty title="No audit entries" /> : <Table head={['When', 'Actor', 'Action', 'Entity', 'Details']}>{d.audit.map((a: any, i: number) => <tr key={i}><td className="td text-xs whitespace-nowrap">{fmtDateTime(a.at)}</td><td className="td">{a.actor_name}</td><td className="td"><Badge tone="neutral" label={a.action} /></td><td className="td text-xs">{a.entity}</td><td className="td muted max-w-md truncate font-mono text-[11px]" title={a.details}>{a.details}</td></tr>)}</Table>}</Card>
          ))}
        </>
      )}
    </>
  );
}
