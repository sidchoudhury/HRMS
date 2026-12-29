// Mandatory first sign-in password change. Shown instead of the whole app (desktop and /m) while the account still has a
// temporary, administrator-issued password; the server refuses every other API call until it is changed.
import { useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useAuth, useToast } from '../lib/ctx.tsx';
import { Button, Field } from '../components/ui.tsx';

export default function ForcePasswordChange() {
  const { user, applySession, logout } = useAuth();
  const { toast } = useToast();
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (f.password !== f.confirm) { setErr('New passwords do not match.'); return; }
    if (f.password === f.current) { setErr('Choose a new password that is different from the temporary one.'); return; }
    setBusy(true);
    try { applySession(await api.post('/auth/change-password', f)); toast('Password changed. You can now use INDO HRMS.'); }
    catch (x) { setErr(x instanceof Error ? x.message : 'Could not change the password.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
      <form onSubmit={submit} className="card w-full max-w-md space-y-4 p-6" aria-labelledby="fpc-title">
        <div className="flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300"><KeyRound className="size-5" /></span>
          <div><h1 id="fpc-title" className="text-lg font-extrabold">Change your temporary password</h1><p className="muted text-sm">{user?.name} · {user?.email}</p></div>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-300">You signed in with a temporary password issued by an administrator. Set your own password to continue. Other sessions will be signed out.</p>
        <Field label="Temporary password"><input type="password" required autoComplete="current-password" className="input" aria-label="Temporary password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password" hint="At least 8 characters with a letter and a number."><input type="password" required autoComplete="new-password" className="input" aria-label="New password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Confirm new password"><input type="password" required autoComplete="new-password" className="input" aria-label="Confirm new password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        {err && <p role="alert" className="text-sm font-semibold text-rose-600">{err}</p>}
        <div className="flex items-center justify-between gap-3">
          <Button type="button" variant="secondary" icon={LogOut} onClick={() => logout()}>Sign out</Button>
          <Button type="submit" icon={KeyRound} loading={busy}>Change password</Button>
        </div>
      </form>
    </div>
  );
}
