// Onboarding Document Rules: which onboarding documents are mandatory or optional before Stage 03 (Documents)
// and Stage 06 (Final Review) can be completed. Rendered in System Settings and inside Onboarding. Always read from and
// saved to the server; nothing here is kept only in the browser.
import { useEffect, useMemo, useState } from 'react';
import { FileCheck2, History, RotateCcw, Save } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApi, useToast } from '../lib/ctx.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { Badge, Button, Card, CardHeader, ErrorBox, Modal, Spinner } from './ui.tsx';

interface Rule { key: string; label: string; description: string; required: boolean; enabled: boolean }
interface RulesView { rules: Rule[]; counts: { mandatory: number; optional: number; disabled: number }; can_edit: boolean; updated_at: string | null; updated_by: string | null; history: any[] }

const Switch = ({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ${on ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'}`}>
    <span className={`inline-block size-5 rounded-full bg-white shadow transition ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
  </button>
);

export function DocRulesPanel({ onChanged }: { onChanged?: () => void }) {
  const { toast, fail } = useToast();
  const { data, error, loading, setData } = useApi<RulesView>('/onboarding/document-rules');
  const [draft, setDraft] = useState<Rule[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [hist, setHist] = useState(false);
  useEffect(() => { if (data) setDraft(data.rules.map((r) => ({ ...r }))); }, [data]);
  const dirty = useMemo(() => !!data && !!draft && draft.some((r, i) => r.required !== data.rules[i].required || r.enabled !== data.rules[i].enabled), [data, draft]);
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!data || !draft) return null;
  const counts = { mandatory: draft.filter((r) => r.enabled && r.required).length, optional: draft.filter((r) => r.enabled && !r.required).length, disabled: draft.filter((r) => !r.enabled).length };
  const edit = data.can_edit;
  const set = (key: string, patch: Partial<Rule>) => setDraft(draft.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const save = async () => {
    setBusy(true);
    try { const v = await api.put<RulesView>('/onboarding/document-rules', { rules: draft.map(({ key, required, enabled }) => ({ key, required, enabled })) }); setData(v); toast(`Saved: ${v.counts.mandatory} mandatory, ${v.counts.optional} optional.`); onChanged?.(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const reset = async () => {
    setBusy(true);
    try { const v = await api.post<RulesView>('/onboarding/document-rules/reset', { confirm: true }); setData(v); setConfirm(false); toast('Default document requirements restored.'); onChanged?.(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card className="overflow-hidden" data-testid="doc-rules">
      <CardHeader icon={FileCheck2} title="Onboarding Document Rules"
        subtitle="Choose which onboarding documents are mandatory or optional before Stage 03 (Documents) and the Final Review can be completed. Mandatory documents must be uploaded to finish Stage 03 and verified before final approval; optional ones never block. Changing these rules never deletes uploaded documents or verification history."
        actions={<div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={History} onClick={() => setHist(true)}>History</Button>
          {edit && <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => setConfirm(true)}>Reset Defaults</Button>}
          {edit && <Button size="sm" icon={Save} loading={busy} disabled={!dirty} onClick={save}>Save changes</Button>}
        </div>} />
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-3 text-sm dark:border-slate-800">
        <span data-testid="rules-mandatory" className="rounded-full bg-rose-100 px-3 py-1 font-bold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">{counts.mandatory} Mandatory</span>
        <span data-testid="rules-optional" className="rounded-full bg-sky-100 px-3 py-1 font-bold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">{counts.optional} Optional</span>
        {counts.disabled > 0 && <span className="rounded-full bg-slate-100 px-3 py-1 font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{counts.disabled} Disabled</span>}
        {dirty && <span className="text-xs font-semibold text-amber-600">Unsaved changes</span>}
        <span className="muted ml-auto text-xs">{data.updated_at ? `Last changed by ${data.updated_by} · ${fmtDateTime(data.updated_at)}` : 'Default settings (never changed)'}</span>
        {!edit && <span className="muted w-full text-xs">View only: the Super Administrator or HR can change these rules.</span>}
      </div>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {draft.map((r) => (
          <li key={r.key} data-rule={r.key} className={`flex flex-wrap items-center gap-4 px-5 py-3.5 ${r.enabled ? '' : 'opacity-60'}`}>
            <div className="min-w-48 flex-1">
              <p className="text-sm font-bold text-slate-900 dark:text-white">{r.label}</p>
              <p className="muted text-xs">{r.description}</p>
            </div>
            <Badge tone={!r.enabled ? 'neutral' : r.required ? 'bad' : 'info'} label={!r.enabled ? 'Disabled' : r.required ? 'Mandatory' : 'Optional'} />
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 text-xs font-semibold dark:border-slate-700" role="group" aria-label={`${r.label} requirement`}>
              {([['Mandatory', true], ['Optional', false]] as const).map(([lbl, v]) => (
                <button key={lbl} type="button" disabled={!edit || !r.enabled} onClick={() => set(r.key, { required: v })}
                  className={`px-3 py-1.5 transition disabled:cursor-not-allowed ${r.required === v ? 'bg-emerald-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300'}`}>{lbl}</button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold"><Switch on={r.enabled} disabled={!edit} label={`${r.label} enabled`} onChange={(v) => set(r.key, { enabled: v })} />{r.enabled ? 'Enabled' : 'Disabled'}</label>
          </li>
        ))}
      </ul>
      <Modal open={confirm} onClose={() => setConfirm(false)} size="sm" title="Reset to default rules?"
        footer={<><Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={reset}>Reset Defaults</Button></>}>
        <p className="text-sm">Aadhaar Card, PAN Card and Bank Account Proof become mandatory; the other four documents become optional and enabled (3 mandatory, 4 optional).</p>
        <p className="muted mt-2 text-xs">Uploaded documents, employee records and verification history are not affected. Stage 03 and Final Review checks use the restored rules straight away.</p>
      </Modal>
      <Modal open={hist} onClose={() => setHist(false)} size="lg" title="Rule change history" subtitle="Who changed what, with the previous and new setting">
        {!data.history.length ? <p className="muted text-sm">No changes yet — the default rules apply.</p> : (
          <ul className="space-y-2 text-sm">{data.history.map((h, i) => (
            <li key={i} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <p className="font-semibold">{h.action === 'reset' ? 'Reset to defaults' : 'Rules updated'} · {h.by} · {fmtDateTime(h.at)}</p>
              {h.changes.length ? <ul className="muted mt-1 text-xs">{h.changes.map((c: any) => <li key={c.key}>{c.label}: {c.from} → {c.to}</li>)}</ul> : <p className="muted text-xs">No effective change.</p>}
            </li>))}</ul>
        )}
      </Modal>
    </Card>
  );
}
