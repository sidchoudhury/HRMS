// Bank name picker for an EMPLOYEE's salary account: common Indian banks plus the ERP Bank master, or any other bank typed in.
import { useState } from 'react';
import { useApp } from '../lib/ctx.tsx';
import { bankFromIfsc, bankOptions } from '../../shared/banks.ts';

const OTHER = '__other__';

export function BankNameInput({ value, onChange, ifsc = '', disabled, required, label = 'Bank name' }: { value: string; onChange: (v: string) => void; ifsc?: string; disabled?: boolean; required?: boolean; label?: string }) {
  const { banks } = useApp();
  const options = bankOptions(banks.map((b) => b.name));
  const listed = !value || options.some((o) => o.toLowerCase() === value.toLowerCase());
  const [other, setOther] = useState(!listed);
  const suggested = bankFromIfsc(ifsc);
  return (
    <div className="space-y-2">
      <select className="input" aria-label={label} disabled={disabled} required={required && !other} value={other ? OTHER : options.find((o) => o.toLowerCase() === value.toLowerCase()) ?? ''}
        onChange={(e) => { if (e.target.value === OTHER) { setOther(true); onChange(''); } else { setOther(false); onChange(e.target.value); } }}>
        <option value="">Select bank</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
        <option value={OTHER}>Other bank (type the name)…</option>
      </select>
      {other && <input className="input" aria-label={`${label} (other)`} placeholder="e.g. Odisha State Co-operative Bank" disabled={disabled} required={required} maxLength={80} value={value} onChange={(e) => onChange(e.target.value)} />}
      {suggested && value && suggested.toLowerCase() !== value.toLowerCase() && (
        <p className="text-xs text-amber-700 dark:text-amber-300">This IFSC normally belongs to {suggested}. <button type="button" className="font-semibold underline" disabled={disabled} onClick={() => { setOther(false); onChange(suggested); }}>Use {suggested}</button> (regional rural banks share their sponsor bank's IFSC, so keep yours if it is correct).</p>
      )}
    </div>
  );
}

/** IFSC change handler: upper-cases, and fills the bank name from the IFSC when none is chosen yet. */
export function onIfscChange(raw: string, bank: string, set: (ifsc: string, bank: string) => void): void {
  const ifsc = raw.toUpperCase().replace(/\s/g, '');
  set(ifsc, bank || bankFromIfsc(ifsc) || '');
}
