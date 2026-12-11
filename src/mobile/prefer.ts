// Decides whether a signed-in user should land in the mobile app (/m) or the desktop workspace.
const KEY = 'zkc_desktop';
export const setDesktopPreferred = (v: boolean): void => { try { if (v) sessionStorage.setItem(KEY, '1'); else sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ } };
export function preferMobile(): boolean {
  try {
    if (sessionStorage.getItem(KEY) === '1') return false;
    return matchMedia('(display-mode: standalone)').matches || matchMedia('(max-width: 640px)').matches;
  } catch { return false; }
}
