import { preferMobile } from '../mobile/prefer.ts';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { CheckCircle2, Eye, EyeOff, LayoutDashboard, Lock, LogIn, Mail, MousePointerClick, RefreshCw, ShieldCheck, UserRound, IdCard, ArrowLeft } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useAuth, useToast } from '../lib/ctx.tsx';
import { Logo } from '../components/Shell.tsx';
import { Button, Field } from '../components/ui.tsx';

interface Demo { role: string; label: string; email: string; password: string; home: string }
type View = 'login' | 'signup' | 'forgot' | 'reset';

export default function Login() {
  const { login } = useAuth();
  const { toast, fail } = useToast();
  const nav = useNavigate();
  const loc = useLocation();
  const [sp] = useSearchParams();
  const resetToken = sp.get('reset');
  const [view, setView] = useState<View>(resetToken ? 'reset' : 'login');
  const [demo, setDemo] = useState<Demo[]>([]);
  const [demoTitle, setDemoTitle] = useState('Demo Accounts');
  const [picked, setPicked] = useState<Demo | null>(null);
  const [f, setF] = useState({ identifier: '', password: '', remember: true });
  const [su, setSu] = useState({ name: '', employee_code: '', email: '', password: '' });
  const [fp, setFp] = useState('');
  const [np, setNp] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => { api.get('/auth/demo-accounts').then((d) => { setDemo(d.enabled ? d.accounts : []); if (d.title) setDemoTitle(d.title); }).catch(() => {}); }, []);
  const go = (v: View) => { setView(v); setError(''); setNotice(''); };
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Request failed'); } finally { setBusy(false); } };

  const submit = (e: React.FormEvent) => { e.preventDefault(); run(async () => { const home = await login(f.identifier.trim(), f.password, f.remember); const from = String(loc.state?.from ?? ''); nav(preferMobile() || from.startsWith('/m') ? '/m' : from && from !== '/' && from !== '/login' ? from : home, { replace: true }); }); };
  const signup = (e: React.FormEvent) => { e.preventDefault(); run(async () => { const r = await api.post('/auth/signup', su); setNotice(r.message); toast('Sign-up request submitted.'); }); };
  const forgot = (e: React.FormEvent) => { e.preventDefault(); run(async () => { const r = await api.post('/auth/forgot', { identifier: fp }); setNotice(r.message); }); };
  const reset = (e: React.FormEvent) => { e.preventDefault(); run(async () => { await api.post('/auth/reset', { token: resetToken, password: np }); toast('Password updated. Please sign in.'); nav('/login', { replace: true }); go('login'); }).catch(fail); };
  const pick = (d: Demo) => { setPicked(d); setF({ ...f, identifier: d.email, password: d.password }); setError(''); if (view !== 'login') go('login'); };

  const back = <button type="button" onClick={() => go('login')} className="mt-4 flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:underline dark:text-emerald-400"><ArrowLeft className="size-4" />Back to sign in</button>;
  const alert = (
    <>
      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200">{error}</div>}
      {notice && <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">{notice}</div>}
    </>
  );

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-emerald-50 via-slate-100 to-slate-200 p-4 dark:from-slate-950 dark:via-slate-950 dark:to-emerald-950/40">
      <div className={`grid w-full gap-5 ${demo.length ? 'max-w-5xl lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]' : 'max-w-md'}`}>
        <motion.section initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} className="card p-7 sm:p-9">
          <Logo />
          {view === 'login' && (
            <form onSubmit={submit} className="mt-7 space-y-4">
              <div><h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">Sign in to your account</h1><p className="muted mt-1 text-sm">Use your official email or Employee ID.</p></div>
              {picked && f.identifier === picked.email && (
                <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0" /><span>Credentials populated for <b>{picked.label}</b>. Click Login to continue.</span>
                </motion.div>
              )}
              {alert}
              <Field label="Email / Employee ID">
                <div className="relative"><Mail className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" /><input className="input !pl-9" autoComplete="username" required placeholder="you@zkcindia.com or EMP001" value={f.identifier} onChange={(e) => setF({ ...f, identifier: e.target.value })} /></div>
              </Field>
              <Field label="Password">
                <div className="relative"><Lock className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
                  <input className="input !px-9" type={show ? 'text' : 'password'} autoComplete="current-password" required placeholder="••••••••" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
                  <button type="button" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)} className="absolute top-2 right-2.5 rounded p-0.5 text-slate-400 hover:text-slate-600">{show ? <EyeOff className="size-4.5" /> : <Eye className="size-4.5" />}</button>
                </div>
              </Field>
              <div className="flex items-center justify-between text-sm">
                <label className="flex items-center gap-2 font-medium"><input type="checkbox" className="size-4 accent-emerald-600" checked={f.remember} onChange={(e) => setF({ ...f, remember: e.target.checked })} />Remember me</label>
                <button type="button" onClick={() => go('forgot')} className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400">Forgot password?</button>
              </div>
              <Button type="submit" size="lg" icon={LogIn} loading={busy} className="w-full">Login</Button>
              <p className="muted text-center text-sm">New employee? <button type="button" onClick={() => go('signup')} className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400">Sign Up</button></p>
            </form>
          )}
          {view === 'signup' && (
            <form onSubmit={signup} className="mt-7 space-y-4">
              <div><h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">Create your portal account</h1><p className="muted mt-1 text-sm">HR must have added you as an employee first. Your request is activated after HR approval.</p></div>
              {alert}
              <Field label="Full name"><div className="relative"><UserRound className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" /><input className="input !pl-9" required value={su.name} onChange={(e) => setSu({ ...su, name: e.target.value })} /></div></Field>
              <Field label="Employee ID"><div className="relative"><IdCard className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" /><input className="input !pl-9" required placeholder="EMP013" value={su.employee_code} onChange={(e) => setSu({ ...su, employee_code: e.target.value })} /></div></Field>
              <Field label="Official email"><input className="input" type="email" required value={su.email} onChange={(e) => setSu({ ...su, email: e.target.value })} /></Field>
              <Field label="Password" hint="At least 8 characters with a letter and a number."><input className="input" type="password" autoComplete="new-password" required minLength={8} value={su.password} onChange={(e) => setSu({ ...su, password: e.target.value })} /></Field>
              <Button type="submit" size="lg" loading={busy} className="w-full">Request account</Button>
              {back}
            </form>
          )}
          {view === 'forgot' && (
            <form onSubmit={forgot} className="mt-7 space-y-4">
              <div><h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">Forgot password</h1><p className="muted mt-1 text-sm">Enter your email or Employee ID. You will receive a reset link, or HR will issue a temporary password.</p></div>
              {alert}
              <Field label="Email / Employee ID"><input className="input" required value={fp} onChange={(e) => setFp(e.target.value)} /></Field>
              <Button type="submit" size="lg" loading={busy} className="w-full">Send reset instructions</Button>
              {back}
            </form>
          )}
          {view === 'reset' && (
            <form onSubmit={reset} className="mt-7 space-y-4">
              <div><h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">Set a new password</h1></div>
              {alert}
              <Field label="New password" hint="At least 8 characters with a letter and a number."><input className="input" type="password" autoComplete="new-password" required minLength={8} value={np} onChange={(e) => setNp(e.target.value)} /></Field>
              <Button type="submit" size="lg" loading={busy} className="w-full">Update password</Button>
              {back}
            </form>
          )}
          <p className="muted mt-7 flex items-center justify-center gap-1.5 text-[11px]"><ShieldCheck className="size-3.5" />Secured with scrypt hashing, signed tokens and role-based access.</p>
        </motion.section>

        {demo.length > 0 && (
          <motion.section initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.06 }} className="card flex flex-col p-7 sm:p-9">
            <div className="flex items-center gap-2"><MousePointerClick className="size-5 text-emerald-600" /><h2 className="text-lg font-extrabold text-slate-900 dark:text-white">{demoTitle}</h2></div>
            <p className="muted mt-1 text-sm">Click {demo.length > 1 ? 'a role' : 'the row'} to auto-fill the login form.</p>
            <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 dark:bg-slate-950/50"><tr><th className="th !px-3">Role</th><th className="th !px-3">Email</th><th className="th !px-3">Password</th></tr></thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {demo.map((d) => (
                    <tr key={d.email} tabIndex={0} role="button" onClick={() => pick(d)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(d); } }}
                      className={`cursor-pointer transition hover:bg-emerald-50 dark:hover:bg-emerald-500/10 ${picked?.email === d.email ? 'bg-emerald-50 dark:bg-emerald-500/10' : ''}`}>
                      <td className="px-3 py-2.5 font-bold text-slate-900 dark:text-white">{d.label}</td>
                      <td className="px-3 py-2.5 font-mono text-xs">{d.email}</td>
                      <td className="px-3 py-2.5 font-mono text-xs">{d.password}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800/50"><p className="flex items-center gap-1.5 text-sm font-bold"><LayoutDashboard className="size-4 text-emerald-600" />Role-Specific Workspaces</p><p className="muted mt-1 text-xs">Each role lands on its own dashboard — Executive, HR, Manager, Finance or Employee — with navigation and data filtered by server-side permissions and branch.</p></div>
              <div className="rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800/50"><p className="flex items-center gap-1.5 text-sm font-bold"><RefreshCw className="size-4 text-emerald-600" />Session Persistence</p><p className="muted mt-1 text-xs">Your session survives page refreshes through a secure HttpOnly cookie. Everything you save is stored in the database and survives restarts.</p></div>
            </div>
          </motion.section>
        )}
      </div>
    </div>
  );
}
