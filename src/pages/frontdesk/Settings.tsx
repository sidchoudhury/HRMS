// Front Desk Settings (Super Administrator edits; HR may view). Every value is validated again on the server.
// Resetting only resets these settings: it never touches visitor, courier, material, interview or attendance records.
import { useEffect, useState } from 'react';
import { Plus, RotateCcw, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useApi, useToast } from '../../lib/ctx.tsx';
import { Button, Card, CardHeader, ErrorBox, Field, PageHeader, Spinner } from '../../components/ui.tsx';
import { FD_SUBMODULES, FD_SUBMODULE_LABEL, FORBIDDEN_CATEGORY } from '../../../shared/frontDesk.ts';
import type { FdSettings } from '../../../shared/frontDesk.ts';

type S = FdSettings & { kiosk: FdSettings['kiosk'] & { exit_pin_set?: boolean } };
interface Resp { settings: S; defaults: S; can_edit: boolean; smtp_configured: boolean }

/** preview a numbering format the way the server will expand it */
const preview = (fmt: string, br = 'BR01') => {
  const d = new Date(Date.now() + 5.5 * 3600e3);
  return fmt.replace(/\{BR\}/g, br).replace(/\{YYYY\}/g, String(d.getUTCFullYear())).replace(/\{YY\}/g, String(d.getUTCFullYear()).slice(2))
    .replace(/\{MM\}/g, String(d.getUTCMonth() + 1).padStart(2, '0')).replace(/\{SEQ(\d)\}/g, (_m, n) => '1'.padStart(Number(n), '0'));
};

function ListEditor({ label, value, onChange, disabled, check }: { label: string; value: string[]; onChange: (v: string[]) => void; disabled: boolean; check?: (v: string) => string | null }) {
  const [add, setAdd] = useState('');
  const err = add.trim() && check ? check(add.trim()) : null;
  return (
    <Field label={label}>
      <div className="flex flex-wrap gap-1.5">
        {value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs dark:bg-slate-800">{v}
            {!disabled && <button type="button" aria-label={`Remove ${v}`} className="hover:text-rose-600" onClick={() => value.length > 1 && onChange(value.filter((x) => x !== v))}><Trash2 className="size-3" /></button>}
          </span>))}
      </div>
      {!disabled && (
        <div className="mt-2 flex gap-2">
          <input className="input !py-1.5 text-sm" value={add} placeholder="Add an entry" onChange={(e) => setAdd(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (add.trim() && !err && !value.includes(add.trim())) { onChange([...value, add.trim()]); setAdd(''); } } }} />
          <Button size="sm" variant="secondary" icon={Plus} disabled={!add.trim() || !!err || value.includes(add.trim())} onClick={() => { onChange([...value, add.trim()]); setAdd(''); }}>Add</Button>
        </div>)}
      {err && <p className="mt-1 text-xs text-rose-600">{err}</p>}
    </Field>
  );
}
const Toggle = ({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled: boolean; hint?: string }) => (
  <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-emerald-600" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}{hint && <span className="muted block text-xs">{hint}</span>}</span></label>
);
const Num = ({ label, value, onChange, disabled, min, max, suffix }: { label: string; value: number; onChange: (v: number) => void; disabled: boolean; min: number; max: number; suffix?: string }) => (
  <Field label={label}><div className="flex items-center gap-2"><input type="number" className="input" min={min} max={max} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />{suffix && <span className="muted text-xs whitespace-nowrap">{suffix}</span>}</div></Field>
);
function Sel<T extends string>({ label, value, onChange, disabled, opts }: { label: string; value: T; onChange: (v: T) => void; disabled: boolean; opts: [T, string][] }) {
  return <Field label={label}><select className="input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>;
}
const PHOTO: ['disabled' | 'optional' | 'mandatory', string][] = [['disabled', 'Not taken'], ['optional', 'Optional'], ['mandatory', 'Mandatory']];

export default function FdSettingsPage() {
  const { fail, toast } = useToast();
  const r = useApi<Resp>('/front-desk/settings');
  const [s, setS] = useState<S | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (r.data) setS(structuredClone(r.data.settings)); }, [r.data]);
  if (r.error) return <><PageHeader title="Front Desk Settings" icon={SlidersHorizontal} /><ErrorBox message={r.error} /></>;
  if (!r.data || !s) return <Spinner />;
  const ro = !r.data.can_edit;
  const set = <K extends keyof S>(k: K, patch: Partial<S[K]>) => setS({ ...s, [k]: { ...(s[k] as object), ...patch } } as S);
  const dirty = JSON.stringify(s) !== JSON.stringify(r.data.settings) || pin !== '';
  const save = async (body: unknown, msg: string) => {
    setBusy(true);
    try { const out = await api.put<{ settings: S }>('/front-desk/settings', body); setS(structuredClone(out.settings)); setPin(''); r.reload(); toast(msg); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const doSave = () => save({ ...s, kiosk: { ...s.kiosk, exit_pin: pin || undefined } }, 'Front Desk settings saved.');
  const reset = () => {
    if (!confirm('Reset every Front Desk setting to the default values? This changes settings only — no visitor, courier, material, interview, attendance or employee record is touched. The kiosk exit PIN is cleared.')) return;
    save({ ...r.data!.defaults, kiosk: { ...r.data!.defaults.kiosk, exit_pin: '' }, notifications: { ...r.data!.defaults.notifications, sms: false, whatsapp: false } }, 'Settings reset to defaults. Records were not changed.');
  };
  return (
    <>
      <PageHeader title="Front Desk Settings" icon={SlidersHorizontal} subtitle={ro ? 'View only. Only the Super Administrator can change these settings.' : 'Changes apply immediately to every branch and are recorded in the audit trail.'}
        actions={!ro && <div className="flex gap-2"><Button variant="secondary" icon={RotateCcw} onClick={reset} disabled={busy}>Reset to defaults</Button><Button icon={Save} loading={busy} disabled={!dirty} onClick={doSave}>Save settings</Button></div>} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Modules" subtitle="Switch off a sub-module to hide it and block its endpoints. Existing records are kept." />
          <div className="grid gap-2 p-4 sm:grid-cols-2">{FD_SUBMODULES.map((m) => <Toggle key={m} label={FD_SUBMODULE_LABEL[m]} checked={s.modules[m]} disabled={ro} onChange={(v) => set('modules', { [m]: v } as any)} />)}</div>
        </Card>
        <Card>
          <CardHeader title="Attendance kiosk" subtitle="Selfie, shift and geofence rules stay as configured in Attendance settings." />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Num label="Reset after inactivity" suffix="seconds" min={5} max={300} value={s.kiosk.inactivity_seconds} disabled={ro} onChange={(v) => set('kiosk', { inactivity_seconds: v })} />
            <Num label="Return to search after success" suffix="seconds" min={2} max={60} value={s.kiosk.success_reset_seconds} disabled={ro} onChange={(v) => set('kiosk', { success_reset_seconds: v })} />
            <Sel label="Default kiosk language" value={s.kiosk.language} disabled={ro} onChange={(v) => set('kiosk', { language: v })} opts={[['en', 'English'], ['hi', 'हिन्दी (Hindi)']]} />
            <Field label={`Kiosk exit PIN ${s.kiosk.exit_pin_set ? '(set)' : '(not set — the operator’s password is asked instead)'}`}>
              <div className="flex gap-2"><input className="input" type="password" inputMode="numeric" autoComplete="new-password" placeholder={ro ? '' : 'New 4–8 digit PIN'} maxLength={8} value={pin} disabled={ro} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
                {!ro && s.kiosk.exit_pin_set && <Button size="sm" variant="secondary" onClick={() => save({ kiosk: { exit_pin: '' } }, 'Kiosk exit PIN cleared.')}>Clear</Button>}</div>
            </Field>
            <Toggle label="Confirmation sound" checked={s.kiosk.sound} disabled={ro} onChange={(v) => set('kiosk', { sound: v })} />
            <Toggle label="Only registered kiosk devices" hint="Punches from unregistered browsers are refused. Register devices on the kiosk page." checked={s.kiosk.require_registered_device} disabled={ro} onChange={(v) => set('kiosk', { require_registered_device: v })} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Visitors" subtitle="Non-customer visitors only. Customer and sales visits belong in the CRM." />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Sel label="Host approval" value={s.visitors.approval_required} disabled={ro} onChange={(v) => set('visitors', { approval_required: v })} opts={[['always', 'Always required'], ['categories', 'Only for selected categories'], ['never', 'Not required']]} />
            <Sel label="Visitor photo" value={s.visitors.photo} disabled={ro} onChange={(v) => set('visitors', { photo: v })} opts={PHOTO} />
            <Num label="Pass validity" suffix="hours" min={1} max={72} value={s.visitors.pass_validity_hours} disabled={ro} onChange={(v) => set('visitors', { pass_validity_hours: v })} />
            <Num label="Overstay alert after" suffix="minutes" min={5} max={720} value={s.visitors.overstay_minutes} disabled={ro} onChange={(v) => set('visitors', { overstay_minutes: v })} />
            <Num label="Keep visitor personal data for" suffix="days" min={30} max={3650} value={s.visitors.retention_days} disabled={ro} onChange={(v) => set('visitors', { retention_days: v })} />
            <Toggle label="Record ID verification status" hint="Stores only “verified with …”. Document numbers and images are never collected." checked={s.visitors.id_verification} disabled={ro} onChange={(v) => set('visitors', { id_verification: v })} />
            <div className="sm:col-span-2"><ListEditor label="Visitor categories" value={s.visitors.categories} disabled={ro} onChange={(v) => set('visitors', { categories: v, approval_categories: s.visitors.approval_categories.filter((c) => v.includes(c)) })}
              check={(v) => (FORBIDDEN_CATEGORY.test(v) ? 'Customer, client, sales and lead visits are managed in the CRM, not in HRMS.' : null)} /></div>
            {s.visitors.approval_required === 'categories' && (
              <Field label="Categories that need host approval"><div className="grid gap-1 sm:grid-cols-2">{s.visitors.categories.map((c) => (
                <Toggle key={c} label={c} checked={s.visitors.approval_categories.includes(c)} disabled={ro} onChange={(v) => set('visitors', { approval_categories: v ? [...s.visitors.approval_categories, c] : s.visitors.approval_categories.filter((x) => x !== c) })} />))}</div></Field>)}
            <div className="sm:col-span-2"><Field label="Privacy notice shown at registration"><textarea className="input min-h-20" maxLength={1000} value={s.visitors.privacy_notice} disabled={ro} onChange={(e) => set('visitors', { privacy_notice: e.target.value })} /></Field></div>
          </div>
        </Card>
        <Card>
          <CardHeader title="Couriers" />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Sel label="Collection acknowledgement" value={s.couriers.ack_method} disabled={ro} onChange={(v) => set('couriers', { ack_method: v })} opts={[['any', 'Any method'], ['self', 'Employee confirms in HRMS'], ['otp', 'One-time code'], ['signature', 'Signature at the desk']]} />
            <Sel label="Parcel photo" value={s.couriers.photo} disabled={ro} onChange={(v) => set('couriers', { photo: v })} opts={PHOTO} />
            <Field label="Collection reminders after (hours)"><input className="input" value={s.couriers.reminder_hours.join(', ')} disabled={ro} onChange={(e) => set('couriers', { reminder_hours: e.target.value.split(/[,\s]+/).map(Number).filter((n) => n > 0) })} /></Field>
            <Num label="Delayed-delivery alert after expected date" suffix="days" min={0} max={30} value={s.couriers.delay_alert_days} disabled={ro} onChange={(v) => set('couriers', { delay_alert_days: v })} />
            <div className="sm:col-span-2"><ListEditor label="Package types" value={s.couriers.package_types} disabled={ro} onChange={(v) => set('couriers', { package_types: v })} /></div>
            <div className="sm:col-span-2">
              <Field label="Courier companies and tracking links (optional, must contain {AWB})">
                <div className="space-y-2">{s.couriers.companies.map((c, i) => (
                  <div key={i} className="flex gap-2">
                    <input aria-label="Courier company name" className="input !w-44" value={c.name} disabled={ro} onChange={(e) => set('couriers', { companies: s.couriers.companies.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                    <input aria-label="Tracking link" className="input" placeholder="https://…{AWB}" value={c.tracking_url} disabled={ro} onChange={(e) => set('couriers', { companies: s.couriers.companies.map((x, j) => (j === i ? { ...x, tracking_url: e.target.value.trim() } : x)) })} />
                    {!ro && <Button size="sm" variant="secondary" icon={Trash2} aria-label={`Remove ${c.name}`} disabled={s.couriers.companies.length < 2} onClick={() => set('couriers', { companies: s.couriers.companies.filter((_x, j) => j !== i) })} />}
                  </div>))}
                  {!ro && <Button size="sm" variant="secondary" icon={Plus} onClick={() => set('couriers', { companies: [...s.couriers.companies, { name: '', tracking_url: '' }] })}>Add courier company</Button>}
                </div>
              </Field>
            </div>
          </div>
        </Card>
        <Card>
          <CardHeader title="Materials & staff movement" />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Sel label="Outward material approval" value={s.materials.outward_approval} disabled={ro} onChange={(v) => set('materials', { outward_approval: v })} opts={[['returnable', 'Returnable items only'], ['always', 'All outward items'], ['never', 'Not required']]} />
            <Sel label="Material photo" value={s.materials.photo} disabled={ro} onChange={(v) => set('materials', { photo: v })} opts={PHOTO} />
            <Num label="Return reminder before due date" suffix="days" min={0} max={30} value={s.materials.reminder_days_before} disabled={ro} onChange={(v) => set('materials', { reminder_days_before: v })} />
            <Num label="Gate pass overdue after expected return +" suffix="minutes" min={0} max={240} value={s.movement.overdue_grace_minutes} disabled={ro} onChange={(v) => set('movement', { overdue_grace_minutes: v })} />
            <Toggle label="Notify the reporting manager of overdue returns" checked={s.movement.notify_manager} disabled={ro} onChange={(v) => set('movement', { notify_manager: v })} />
            <div className="sm:col-span-2"><ListEditor label="Material categories" value={s.materials.categories} disabled={ro} onChange={(v) => set('materials', { categories: v })} /></div>
          </div>
        </Card>
        <Card>
          <CardHeader title="Numbering" subtitle="Tokens: {BR} branch code, {YYYY} {YY} {MM}, {SEQ3}–{SEQ8} running number per format, branch and year. Numbers are never reused." />
          <div className="grid gap-3 p-4 sm:grid-cols-2">{(Object.keys(s.numbering) as (keyof S['numbering'])[]).map((k) => (
            <Field key={k} label={{ visitor: 'Visitor pass', courier_in: 'Inward courier receipt', courier_out: 'Outward dispatch', material_in: 'Material inward pass', material_out: 'Material outward pass' }[k as string] ?? String(k)}>
              <input className="input font-mono" value={s.numbering[k]} disabled={ro} onChange={(e) => set('numbering', { [k]: e.target.value } as any)} />
              <p className="muted mt-1 text-xs">Example: <span className="font-mono">{preview(s.numbering[k])}</span></p>
            </Field>))}</div>
        </Card>
        <Card>
          <CardHeader title="Passes, labels and notifications" />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Field label="Pass title"><input className="input" maxLength={40} value={s.branding.pass_title} disabled={ro} onChange={(e) => set('branding', { pass_title: e.target.value })} /></Field>
            <Sel label="Courier label size" value={s.branding.label_size} disabled={ro} onChange={(v) => set('branding', { label_size: v })} opts={[['A6', 'A6'], ['100x150', '100 × 150 mm thermal'], ['A4', 'A4']]} />
            <div className="sm:col-span-2"><Field label="Footer note on passes"><input className="input" maxLength={200} value={s.branding.footer_note} disabled={ro} onChange={(e) => set('branding', { footer_note: e.target.value })} /></Field></div>
            <Toggle label="Show company logo on passes" checked={s.branding.show_logo} disabled={ro} onChange={(v) => set('branding', { show_logo: v })} />
            <Toggle label="In-app notifications" checked={s.notifications.in_app} disabled={ro} onChange={(v) => set('notifications', { in_app: v })} />
            <Toggle label="E-mail notifications" hint={r.data.smtp_configured ? 'Sent through the company SMTP server.' : 'SMTP is not configured in Settings, so no e-mail is sent even when this is on.'} checked={s.notifications.email} disabled={ro} onChange={(v) => set('notifications', { email: v })} />
            <p className="muted text-xs sm:col-span-2">SMS and WhatsApp are not available: no provider is configured in INDO HRMS, and none is required.</p>
          </div>
        </Card>
      </div>
    </>
  );
}
