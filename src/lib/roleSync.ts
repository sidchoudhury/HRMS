// Keeps role lists and role-assignment drop-downs in step across sessions without a page reload:
// other tabs of this browser are told at once (BroadcastChannel); every open page also re-reads the list from the server
// when its window regains focus and every 15 seconds while it is visible (other devices and users).
import { useEffect } from 'react';

const CHANNEL = 'zkc-hrms-roles';
export function announceRolesChanged(): void {
  try { const bc = new BroadcastChannel(CHANNEL); bc.postMessage('changed'); bc.close(); } catch { /* older browsers: polling still applies */ }
}
export function useRolesSync(reload: () => unknown, everyMs = 15000): void {
  useEffect(() => {
    let bc: BroadcastChannel | null = null;
    try { bc = new BroadcastChannel(CHANNEL); bc.onmessage = () => { reload(); }; } catch { bc = null; }
    const tick = () => { if (document.visibilityState === 'visible') reload(); };
    const t = setInterval(tick, everyMs);
    window.addEventListener('focus', tick);
    return () => { clearInterval(t); window.removeEventListener('focus', tick); bc?.close(); };
  }, [reload, everyMs]);
}
