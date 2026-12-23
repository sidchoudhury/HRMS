// Photos are private: they are fetched with the signed-in user's token and shown from a local object URL.
// An <img src="/api/..."> would not carry the bearer token, and the file must never be on a public URL.
import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';

const cache = new Map<string, Promise<string>>();
export const photoUrl = (id: string, size: 'thumb' | 'full' = 'thumb'): Promise<string> => {
  const k = `${id}:${size}`;
  if (!cache.has(k)) {
    const p = api.blob(`/photos/${id}`, size === 'thumb' ? { size: 'thumb' } : undefined).then((b) => URL.createObjectURL(b));
    p.catch(() => cache.delete(k));
    cache.set(k, p);
  }
  return cache.get(k)!;
};

export function AuthImg({ id, size = 'thumb', alt = '', className = '', fallback = null }: { id?: string | null; size?: 'thumb' | 'full'; alt?: string; className?: string; fallback?: React.ReactNode }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setSrc(null); setFailed(false);
    if (!id) return;
    let live = true;
    photoUrl(id, size).then((u) => { if (live) setSrc(u); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, size]);
  if (!id || failed) return <>{fallback}</>;
  if (!src) return <span className={`inline-block animate-pulse bg-slate-200 dark:bg-slate-700 ${className}`} aria-label="Loading photo" />;
  return <img src={src} alt={alt} className={`object-cover ${className}`} draggable={false} />;
}
