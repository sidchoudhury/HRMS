// Minimal Express-compatible router that runs in the page.
type Fn = (...a: any[]) => any;
interface Layer { method: string | null; path: string; end: boolean; fn: Fn }

const match = (pattern: string, path: string, end: boolean): { params: Record<string, string>; rest: string } | null => {
  if (pattern === '' || pattern === '/') return end ? (path === '/' || path === '' ? { params: {}, rest: '/' } : null) : { params: {}, rest: path };
  const ps = pattern.split('/').filter(Boolean), xs = path.split('/').filter(Boolean);
  if (xs.length < ps.length || (end && xs.length !== ps.length)) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < ps.length; i++) {
    if (ps[i].startsWith(':')) params[ps[i].slice(1)] = decodeURIComponent(xs[i]);
    else if (ps[i] !== xs[i]) return null;
  }
  return { params, rest: '/' + xs.slice(ps.length).join('/') };
};

export function Router(): any {
  const stack: Layer[] = [];
  const router: any = (req: any, res: any, out: Fn) => {
    let i = 0;
    const saved = { path: req.path, params: req.params };
    const next = (err?: unknown): void => {
      req.path = saved.path; req.params = saved.params;
      const l = stack[i++];
      if (!l) return out(err);
      if (l.method && l.method !== req.method) return next(err);
      const m = match(l.path, saved.path, l.end);
      if (!m) return next(err);
      const isErr = l.fn.length === 4;
      if (!!err !== isErr) return next(err);
      req.params = { ...saved.params, ...m.params };
      if (!l.end) req.path = m.rest;
      try {
        const r = isErr ? l.fn(err, req, res, next) : l.fn(req, res, next);
        if (r && typeof r.then === 'function') r.catch(next);
      } catch (e) { next(e); }
    };
    next();
  };
  router.use = (...a: any[]) => { const path = typeof a[0] === 'string' ? a.shift() : ''; for (const fn of a) stack.push({ method: null, path, end: false, fn }); return router; };
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) router[m] = (path: string, ...fns: Fn[]) => { for (const fn of fns) stack.push({ method: m.toUpperCase(), path, end: true, fn }); return router; };
  return router;
}
const express: any = () => Router();
express.Router = Router;
express.json = () => (_q: unknown, _s: unknown, next: Fn) => next();
export default express;
export type Request = any; export type Response = any; export type NextFunction = any;
