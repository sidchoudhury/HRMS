// Fetch wrapper: bearer access token kept in memory, silent refresh through the HttpOnly cookie.
import { impossibleDates } from '../../shared/dates.ts';
const BASE = '/api/v1';
let token: string | null = null;
let branch = 'all';
let onExpire: () => void = () => {};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
export const setToken = (t: string | null) => { token = t; };
export const setBranchParam = (b: string) => { branch = b; };
export const onSessionExpired = (fn: () => void) => { onExpire = fn; };

let refreshing: Promise<any> | null = null;
/** single-flight: concurrent callers (and React StrictMode double effects) share one rotation */
export function refreshSession(): Promise<any> {
  refreshing ??= fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin', headers: { 'X-ZKC-CSRF': '1' } })
    .then(async (r) => {
      if (!r.ok) { token = null; return null; }
      const j = await r.json();
      token = j.accessToken;
      return j;
    })
    .catch(() => null)
    .finally(() => { setTimeout(() => { refreshing = null; }, 0); });
  return refreshing;
}

async function raw(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(BASE + path, {
    method,
    credentials: 'same-origin',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'X-ZKC-CSRF': '1' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const badDates = body === undefined ? [] : impossibleDates(body);
  if (badDates.length) throw new ApiError(`That date does not exist on the calendar (${badDates.join(', ')}). Please pick a real date.`, 400);
  let res = await raw(method, path, body);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    const s = await refreshSession();
    if (s) res = await raw(method, path, body);
    else { onExpire(); throw new ApiError('Session expired. Please sign in again.', 401); }
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { msg = (await res.json()).error ?? msg; } catch { /* non-JSON error */ }
    throw new ApiError(msg, res.status);
  }
  return res;
}
function withParams(path: string, params?: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  if (branch !== 'all' && !q.has('branch')) q.set('branch', branch);
  const s = q.toString();
  return s ? `${path}${path.includes('?') ? '&' : '?'}${s}` : path;
}

export const api = {
  get: async <T = any>(path: string, params?: Record<string, unknown>): Promise<T> => (await request('GET', withParams(path, params))).json(),
  post: async <T = any>(path: string, body: unknown = {}): Promise<T> => (await request('POST', path, body)).json(),
  patch: async <T = any>(path: string, body: unknown = {}): Promise<T> => (await request('PATCH', path, body)).json(),
  put: async <T = any>(path: string, body: unknown = {}): Promise<T> => (await request('PUT', path, body)).json(),
  del: async <T = any>(path: string): Promise<T> => (await request('DELETE', path)).json(),
  blob: async (path: string, params?: Record<string, unknown>): Promise<Blob> => (await request('GET', withParams(path, params))).blob(),
};

export async function downloadFile(path: string, filename: string, params?: Record<string, unknown>): Promise<void> {
  const url = URL.createObjectURL(await api.blob(path, params));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
export async function openFile(path: string): Promise<void> {
  const url = URL.createObjectURL(await api.blob(path));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export const fileToDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(new Error('Could not read file'));
  r.readAsDataURL(file);
});
