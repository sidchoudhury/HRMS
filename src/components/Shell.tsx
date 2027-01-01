import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Smartphone, Bell, Building2, ChevronsLeft, ChevronsRight, KeyRound, LogOut, Camera, Menu, Moon, Search, Sun, X, CheckCheck } from 'lucide-react';
import { buildNav } from '../nav.ts';
import type { NavItem } from '../nav.ts';
import { ROLE_LABEL } from '../../shared/collections.ts';
import { useApi, useApp, useAuth, useToast } from '../lib/ctx.tsx';
import { api } from '../lib/api.ts';
import { fmtDateTime } from '../lib/format.ts';
import { Avatar, Button, Field, Modal } from './ui.tsx';
import { ProfilePhotoModal } from './Photo.tsx';

export const Logo = ({ compact }: { compact?: boolean }) => (
  <div className="flex items-center gap-2.5">
    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-[11px] font-black tracking-tight text-white shadow-sm">INDO</div>
    {!compact && (
      <div className="leading-tight">
        <div className="flex items-center gap-1.5 text-[15px] font-extrabold tracking-tight text-slate-900 dark:text-white">INDO <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">HRMS</span></div>
        <div className="muted text-[10px] font-medium">Enterprise Human Resources</div>
      </div>
    )}
  </div>
);

export function EnterpriseSidebar({ collapsed, setCollapsed, mobileOpen, closeMobile }: { collapsed: boolean; setCollapsed: (c: boolean) => void; mobileOpen: boolean; closeMobile: () => void }) {
  const { user, can } = useAuth();
  const sections = useMemo(() => buildNav(user!.role).map((s) => ({ ...s, items: s.items.filter((i) => can(i.module)) })).filter((s) => s.items.length), [user, can]);
  const body = (mini: boolean) => (
    <div className="flex h-full flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className={`flex h-16 shrink-0 items-center border-b border-slate-100 dark:border-slate-800 ${mini ? 'justify-center' : 'justify-between px-4'}`}>
        <Logo compact={mini} />
        {!mini && <button aria-label="Close menu" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 lg:hidden dark:hover:bg-slate-800" onClick={closeMobile}><X className="size-5" /></button>}
      </div>
      <nav className="flex-1 space-y-4 overflow-y-auto px-2.5 py-4" aria-label="Main navigation">
        {sections.map((s) => {
          let lastGroup: string | undefined;
          return (
            <div key={s.title}>
              {mini ? <div className="mx-2 mb-2 border-t border-slate-100 dark:border-slate-800" /> : <p className="mb-1.5 px-2.5 text-[10px] font-extrabold tracking-[0.14em] text-slate-400 uppercase">{s.title}</p>}
              <ul className="space-y-0.5">
                {s.items.map((i: NavItem) => {
                  const head = !mini && i.group && i.group !== lastGroup ? i.group : null;
                  lastGroup = i.group;
                  return (
                    <li key={i.path}>
                      {head && <p className="mt-2 mb-0.5 px-2.5 text-[10px] font-semibold text-slate-400 italic">{head}</p>}
                      <NavLink to={i.path} end={i.path === "/front-desk"} title={mini ? i.label : undefined} onClick={closeMobile}
                        className={({ isActive }) => `group flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] font-semibold transition ${mini ? 'justify-center' : ''} ${isActive ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
                        <i.icon className="size-[18px] shrink-0" />
                        {!mini && <span className="flex-1 truncate">{i.label}</span>}
                        {!mini && i.badge && <span className="rounded-md bg-amber-400 px-1.5 py-0.5 text-[9px] font-black text-amber-950">{i.badge}</span>}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <button onClick={() => setCollapsed(!collapsed)} className="hidden h-11 shrink-0 items-center justify-center gap-2 border-t border-slate-100 text-xs font-semibold text-slate-500 hover:bg-slate-50 lg:flex dark:border-slate-800 dark:hover:bg-slate-800">
        {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse sidebar</>}
      </button>
    </div>
  );
  return (
    <>
      <aside className={`fixed inset-y-0 left-0 z-30 hidden transition-[width] duration-200 lg:block ${collapsed ? 'w-[72px]' : 'w-[268px]'}`}>{body(collapsed)}</aside>
      <AnimatePresence>
        {mobileOpen && (
          <motion.div className="fixed inset-0 z-[900] bg-slate-950/50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={closeMobile}>
            <motion.aside className="h-full w-[280px]" initial={{ x: -280 }} animate={{ x: 0 }} exit={{ x: -280 }} transition={{ type: 'tween', duration: 0.2 }} onClick={(e) => e.stopPropagation()}>{body(false)}</motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

export function ChangePassword({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { applySession } = useAuth();
  const { toast, fail } = useToast();
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (f.password !== f.confirm) { fail(new Error('New passwords do not match.')); return; }
    setBusy(true);
    try { applySession(await api.post('/auth/change-password', f)); toast('Password changed. Other sessions were signed out.'); setF({ current: '', password: '', confirm: '' }); onClose(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Change password" size="sm" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit}>Update password</Button></>}>
      <div className="space-y-3">
        <Field label="Current password"><input type="password" autoComplete="current-password" className="input" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password" hint="At least 8 characters with a letter and a number."><input type="password" autoComplete="new-password" className="input" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Confirm new password"><input type="password" autoComplete="new-password" className="input" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function EnterpriseHeader({ onMenu }: { onMenu: () => void }) {
  const { user, logout, isGlobal, can } = useAuth();
  const { branches, branch, setBranch, dark, toggleDark, branchName, employees } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState('');
  const [people, setPeople] = useState<any[]>([]);
  const [focus, setFocus] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [pw, setPw] = useState(false);
  const [photo, setPhoto] = useState(false);
  const myPhoto = employees.find((e) => e.id === user?.employee_id)?.photo_id ?? null;
  const notif = useApi<{ items: any[]; unread: number }>('/notifications', undefined, [loc.pathname]);
  const box = useRef<HTMLDivElement>(null);

  const pages = useMemo(() => buildNav(user!.role).flatMap((s) => s.items).filter((i) => can(i.module)), [user, can]);
  const pageHits = q.length > 1 ? pages.filter((p) => p.label.toLowerCase().includes(q.toLowerCase())).slice(0, 6) : [];
  useEffect(() => {
    if (q.length < 2) { setPeople([]); return; }
    const t = setTimeout(() => api.get('/search', { q, branch: 'all' }).then(setPeople).catch(() => setPeople([])), 220);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setFocus(false); setMenu(false); } };
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); document.getElementById('global-search')?.focus(); } };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, []);
  const go = (path: string) => { setQ(''); setFocus(false); nav(path); };
  const markRead = async (id?: number) => { await api.post('/notifications/read', id ? { id } : {}).catch(() => {}); notif.reload(); };

  return (
    <header ref={box} className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
      <button aria-label="Open menu" className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 lg:hidden dark:hover:bg-slate-800" onClick={onMenu}><Menu className="size-5" /></button>
      <div className="relative max-w-md flex-1">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
        <input id="global-search" className="input !rounded-full !pl-9" placeholder="Search employees, modules…  (Ctrl K)" value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setFocus(true)} autoComplete="off" />
        {focus && q.length > 1 && (
          <div className="card absolute top-11 right-0 left-0 z-50 max-h-96 overflow-y-auto p-1.5 shadow-xl">
            {pageHits.length === 0 && people.length === 0 && <p className="muted p-3 text-sm">No matches for “{q}”.</p>}
            {pageHits.length > 0 && <p className="muted px-2.5 pt-1.5 pb-1 text-[10px] font-bold tracking-wider uppercase">Modules</p>}
            {pageHits.map((p) => <button key={p.path} onClick={() => go(p.path)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"><p.icon className="size-4 text-emerald-600" />{p.label}</button>)}
            {people.length > 0 && <p className="muted px-2.5 pt-2 pb-1 text-[10px] font-bold tracking-wider uppercase">Employees</p>}
            {people.map((p) => <button key={p.id} onClick={() => go(can('dossier') ? `/dossier?employee=${p.id}` : '/employees')} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"><Avatar name={p.name} size="sm" /><span className="min-w-0"><span className="block truncate text-sm font-semibold">{p.name} <span className="muted font-normal">· {p.code}</span></span><span className="muted block truncate text-xs">{p.designation} · {p.branch_name}</span></span></button>)}
          </div>
        )}
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        {isGlobal ? (
          <label className="hidden items-center gap-1.5 rounded-full border border-slate-200 py-1 pr-1 pl-3 text-xs font-semibold sm:flex dark:border-slate-700">
            <Building2 className="size-4 text-emerald-600" /><span className="sr-only">Branch filter</span>
            <select value={branch} onChange={(e) => setBranch(e.target.value)} className="max-w-48 truncate rounded-full bg-transparent py-1 pr-1 text-xs font-semibold outline-none dark:bg-slate-900">
              <option value="all">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
            </select>
          </label>
        ) : (
          <span className="hidden items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold sm:flex dark:border-slate-700"><Building2 className="size-4 text-emerald-600" />{branchName(user?.branch_id)}</span>
        )}
        <button aria-label="Toggle dark mode" onClick={toggleDark} className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">{dark ? <Sun className="size-5" /> : <Moon className="size-5" />}</button>
        <button aria-label="Notifications" onClick={() => setDrawer(true)} className="relative rounded-xl p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">
          <Bell className="size-5" />
          {!!notif.data?.unread && <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-bold text-white">{notif.data.unread > 9 ? '9+' : notif.data.unread}</span>}
        </button>
        <div className="relative">
          <button onClick={() => setMenu(!menu)} className="flex items-center gap-2 rounded-full py-1 pr-2 pl-1 hover:bg-slate-100 dark:hover:bg-slate-800" aria-haspopup="menu" aria-expanded={menu}>
            <Avatar name={user?.name} empId={user?.employee_id} />
            <span className="hidden text-left leading-tight md:block"><span className="block max-w-36 truncate text-xs font-bold text-slate-900 dark:text-white">{user?.name}</span><span className="muted block text-[10px] font-semibold">{ROLE_LABEL[user!.role]}</span></span>
          </button>
          {menu && (
            <div role="menu" className="card absolute top-12 right-0 z-50 w-60 p-1.5 shadow-xl">
              <div className="border-b border-slate-100 px-3 py-2 dark:border-slate-800"><p className="truncate text-sm font-bold">{user?.name}</p><p className="muted truncate text-xs">{user?.email}</p><p className="muted text-[11px]">{user?.code} · {user?.designation}</p></div>
              <button role="menuitem" onClick={() => { setMenu(false); nav('/m'); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"><Smartphone className="size-4" />Mobile app</button>
              {user?.employee_id && <button role="menuitem" onClick={() => { setMenu(false); setPhoto(true); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"><Camera className="size-4" />Profile photo</button>}
              <button role="menuitem" onClick={() => { setMenu(false); setPw(true); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"><KeyRound className="size-4" />Change password</button>
              <button role="menuitem" onClick={logout} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"><LogOut className="size-4" />Sign out</button>
            </div>
          )}
        </div>
      </div>
      <AnimatePresence>
        {drawer && (
          <motion.div className="fixed inset-0 z-[950] bg-slate-950/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setDrawer(false)}>
            <motion.aside initial={{ x: 380 }} animate={{ x: 0 }} exit={{ x: 380 }} transition={{ type: 'tween', duration: 0.2 }} onClick={(e) => e.stopPropagation()}
              className="absolute top-0 right-0 flex h-full w-[min(92vw,380px)] flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
              <div className="flex h-16 items-center justify-between border-b border-slate-100 px-4 dark:border-slate-800">
                <h2 className="text-base font-bold">Notifications</h2>
                <div className="flex items-center gap-1"><Button size="sm" variant="ghost" icon={CheckCheck} onClick={() => markRead()}>Mark all read</Button><button aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => setDrawer(false)}><X className="size-5" /></button></div>
              </div>
              <div className="flex-1 overflow-y-auto p-2">
                {!notif.data?.items.length && <p className="muted p-6 text-center text-sm">You're all caught up.</p>}
                {notif.data?.items.map((n) => (
                  <button key={n.id} onClick={() => { markRead(n.id); setDrawer(false); if (n.link) nav(n.link); }} className={`mb-1 block w-full rounded-xl px-3 py-2.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800 ${n.read ? 'opacity-60' : 'bg-emerald-50/60 dark:bg-emerald-500/5'}`}>
                    <p className="flex items-center gap-2 text-sm font-semibold">{!n.read && <span className="size-2 rounded-full bg-emerald-500" />}{n.title}</p>
                    {n.body && <p className="muted line-clamp-2 text-xs">{n.body}</p>}<p className="muted mt-0.5 text-[10px]">{fmtDateTime(n.created_at)}</p>
                  </button>
                ))}
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
      <ChangePassword open={pw} onClose={() => setPw(false)} />
      {user?.employee_id && <ProfilePhotoModal open={photo} onClose={() => setPhoto(false)} employeeId={user.employee_id} name={user.name} currentPhoto={myPhoto} />}
    </header>
  );
}

export function Layout() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('zkc_sidebar') === '1');
  const [mobile, setMobile] = useState(false);
  const { user } = useAuth();
  const loc = useLocation();
  useEffect(() => { localStorage.setItem('zkc_sidebar', collapsed ? '1' : '0'); }, [collapsed]);
  return (
    <div className="min-h-screen">
      <EnterpriseSidebar collapsed={collapsed} setCollapsed={setCollapsed} mobileOpen={mobile} closeMobile={() => setMobile(false)} />
      <div className={`transition-[padding] duration-200 ${collapsed ? 'lg:pl-[72px]' : 'lg:pl-[268px]'}`}>
        <EnterpriseHeader onMenu={() => setMobile(true)} />
        {user?.must_change && <div className="border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs font-semibold text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">You are using a temporary password. Open the profile menu → Change password.</div>}
        <motion.main key={loc.pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className="mx-auto max-w-[1500px] p-4 md:p-6">
          <Outlet />
        </motion.main>
      </div>
    </div>
  );
}
