import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, DependencyList } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { api, setToken, setBranchParam, refreshSession, onSessionExpired, ApiError } from './api.ts';
import type { Action, Role } from '../../shared/collections.ts';

export interface User { id: string; email: string; role: Role; employee_id: string | null; name: string; code: string | null; branch_id: string | null; designation: string | null; must_change: boolean; roles?: string[]; owner?: boolean }
export interface Branch { id: string; code: string; name: string; city: string; state: string; address: string; lat: number; lng: number; geofence_m: number }
export interface EmpOption { id: string; code: string; name: string; designation: string | null; department: string | null; branch_id: string; manager_id: string | null; status: string; photo_id?: string | null }
type Perms = Record<string, Action[]>;

interface AuthCtx {
  user: User | null; ready: boolean; permissions: Perms; home: string;
  login: (identifier: string, password: string, remember: boolean) => Promise<string>;
  logout: () => Promise<void>;
  can: (module: string, action?: Action) => boolean;
  isGlobal: boolean;
  applySession: (s: any) => void;
}
interface AppCtx {
  branches: Branch[]; company: Record<string, string>; banks: { code: string; name: string }[]; employees: EmpOption[]; today: string;
  branch: string; setBranch: (b: string) => void; dark: boolean; toggleDark: () => void;
  reloadMeta: () => Promise<void>; empName: (id?: string | null) => string; branchName: (id?: string | null) => string;
}
interface ToastCtx { toast: (msg: string, type?: 'ok' | 'err') => void; fail: (e: unknown) => void }

const Auth = createContext<AuthCtx>(null as never);
const App = createContext<AppCtx>(null as never);
const Toast = createContext<ToastCtx>(null as never);
export const useAuth = () => useContext(Auth);
export const useApp = () => useContext(App);
export const useToast = () => useContext(Toast);

export function Providers({ children }: { children: ReactNode }) {
  const nav = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<Perms>({});
  const [home, setHome] = useState('/');
  const [ready, setReady] = useState(false);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [company, setCompany] = useState<Record<string, string>>({});
  const [banks, setBanks] = useState<{ code: string; name: string }[]>([]);
  const [employees, setEmployees] = useState<EmpOption[]>([]);
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10));
  const [branch, setBranchState] = useState(() => sessionStorage.getItem('zkc_branch') ?? 'all');
  const [dark, setDark] = useState(() => (localStorage.getItem('zkc_theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark');
  const [toasts, setToasts] = useState<{ id: number; msg: string; type: 'ok' | 'err' }[]>([]);

  useEffect(() => { document.documentElement.classList.toggle('dark', dark); localStorage.setItem('zkc_theme', dark ? 'dark' : 'light'); }, [dark]);
  setBranchParam(branch);

  const toast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), type === 'err' ? 6500 : 3500);
  }, []);
  const fail = useCallback((e: unknown) => toast(e instanceof Error ? e.message : 'Something went wrong', 'err'), [toast]);

  const applySession = useCallback((s: any) => {
    setToken(s?.accessToken ?? null);
    setUser(s?.user ?? null);
    setPermissions(s?.permissions ?? {});
    setHome(s?.home ?? '/');
  }, []);
  const reloadMeta = useCallback(async () => {
    const [meta, emps] = await Promise.all([api.get('/meta', { branch: 'all' }), api.get('/employees/options', { branch: 'all' })]);
    setBranches(meta.branches); setCompany(meta.company); setBanks(meta.banks ?? []); setPermissions(meta.permissions); setToday(meta.today); setEmployees(emps);
  }, []);

  // The session is restored ONCE, when the app starts. `nav` is a new function after every page change, so it is read through
  // a ref: with it in the dependency list this effect ran again on every navigation and rotated the refresh token each time.
  const navRef = useRef(nav); navRef.current = nav;
  const restored = useRef(false);
  useEffect(() => { onSessionExpired(() => { applySession(null); navRef.current('/login', { replace: true }); }); }, [applySession]);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    refreshSession().then((s) => { if (s) applySession(s); }).finally(() => setReady(true));
  }, [applySession]);
  useEffect(() => { if (user && !user.must_change) reloadMeta().catch(() => {}); }, [user?.id, user?.must_change, reloadMeta]); // eslint-disable-line

  const login = useCallback(async (identifier: string, password: string, remember: boolean) => {
    const s = await api.post('/auth/login', { identifier, password, remember });
    applySession(s);
    return s.home as string;
  }, [applySession]);
  const logout = useCallback(async () => {
    try { await api.post('/auth/logout'); } catch { /* already signed out */ }
    applySession(null);
    sessionStorage.removeItem('zkc_branch');
    setBranchState('all');
    nav('/login', { replace: true });
  }, [applySession, nav]);

  const auth = useMemo<AuthCtx>(() => ({
    user, ready, permissions, home, login, logout, applySession,
    // 'owner' is not a matrix module: it follows the Business Owner / Authorized Director role (the server enforces it again)
    // 'user_admin' (User & Access Management) belongs to Technical Super Administrators, independent of the Owner Console
    can: (m, a = 'view') => (m === 'owner' ? !!user?.owner : m === 'user_admin' ? user?.role === 'super_admin' : permissions[m]?.includes(a) ?? false),
    isGlobal: !!user && ['super_admin', 'hr', 'finance'].includes(user.role),
  }), [user, ready, permissions, home, login, logout, applySession]);
  const app = useMemo<AppCtx>(() => ({
    branches, company, banks, employees, today, branch, dark, reloadMeta,
    setBranch: (b) => { sessionStorage.setItem('zkc_branch', b); setBranchState(b); },
    toggleDark: () => setDark((d) => !d),
    empName: (id) => employees.find((e) => e.id === id)?.name ?? '—',
    branchName: (id) => branches.find((b) => b.id === id)?.name ?? 'All branches',
  }), [branches, company, banks, employees, today, branch, dark, reloadMeta]);

  return (
    <Auth.Provider value={auth}>
      <App.Provider value={app}>
        <Toast.Provider value={useMemo(() => ({ toast, fail }), [toast, fail])}>
          {children}
          <div className="pointer-events-none fixed top-4 right-4 z-[2000] sm:top-auto sm:bottom-4 flex w-[min(92vw,380px)] flex-col gap-2">
            <AnimatePresence>
              {toasts.map((t) => (
                <motion.div key={t.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 40 }} role="status"
                  className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border p-3 text-sm font-medium shadow-lg ${t.type === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100' : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-100'}`}>
                  {t.type === 'ok' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" />}
                  <span className="flex-1">{t.msg}</span>
                  <button aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}><X className="size-4 opacity-60" /></button>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </Toast.Provider>
      </App.Provider>
    </Auth.Provider>
  );
}

/** Data hook: refetches when deps or the global branch filter change */
export function useApi<T = any>(path: string | null, params?: Record<string, unknown>, deps: DependencyList = []) {
  const { branch } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const key = path ? path + JSON.stringify(params ?? {}) : null;
  const load = useCallback(async () => {
    if (!path) { setData(null); setLoading(false); return; }
    const mine = ++seq.current;
    setLoading(true);
    try {
      const d = await api.get<T>(path, params);
      if (mine === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof ApiError ? e.message : 'Failed to load');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [key, branch, ...deps]); // eslint-disable-line
  useEffect(() => { load(); }, [load]);
  return { data, loading, error, reload: load, setData };
}
