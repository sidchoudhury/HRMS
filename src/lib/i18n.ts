// Lightweight localisation for the public kiosk and Front Desk screens. English is the source language; Hindi is
// provided; another regional language is added by adding one more dictionary with the same keys (missing keys fall
// back to English). The chosen language is remembered on the device.
import { useCallback, useEffect, useState } from 'react';

export type Lang = 'en' | 'hi';
export const LANGS: { code: Lang; label: string }[] = [{ code: 'en', label: 'English' }, { code: 'hi', label: 'हिन्दी' }];

const en = {
  'kiosk.title': 'Employee Attendance', 'kiosk.enter_id': 'Enter your Employee ID', 'kiosk.scan': 'Scan ID card', 'kiosk.find': 'Find', 'kiosk.clear': 'Clear',
  'kiosk.backspace': 'Backspace', 'kiosk.punch_in': 'Confirm Punch In', 'kiosk.punch_out': 'Confirm Punch Out', 'kiosk.done_today': 'Attendance complete for today',
  'kiosk.back': 'Back to employee search', 'kiosk.shift': 'Shift', 'kiosk.scheduled': 'Scheduled', 'kiosk.actual': 'Actual', 'kiosk.in': 'In', 'kiosk.out': 'Out',
  'kiosk.worked': 'Worked', 'kiosk.late': 'Late by', 'kiosk.early_warning': 'This is before the end of your shift (early departure).', 'kiosk.online': 'Online',
  'kiosk.offline': 'Offline — punches are not possible until the connection returns', 'kiosk.success_in': 'Punched in', 'kiosk.success_out': 'Punched out',
  'kiosk.failed': 'Not recorded', 'kiosk.confirming': 'Confirming with the server…', 'kiosk.exit': 'Exit kiosk', 'kiosk.fullscreen': 'Full screen',
  'kiosk.looking_up': 'Looking up…', 'kiosk.minutes': 'min', 'kiosk.not_found': 'No active employee with this Employee ID.', 'kiosk.device_unregistered': 'This device is not registered as a kiosk.',
  'fd.visitor_pass': 'Visitor Pass', 'fd.host': 'Host', 'fd.valid_until': 'Valid until', 'fd.privacy': 'Privacy notice',
};
type Dict = Record<keyof typeof en, string>;
const hi: Partial<Dict> = {
  'kiosk.title': 'कर्मचारी उपस्थिति', 'kiosk.enter_id': 'अपना कर्मचारी आईडी दर्ज करें', 'kiosk.scan': 'आईडी कार्ड स्कैन करें', 'kiosk.find': 'खोजें', 'kiosk.clear': 'साफ़ करें',
  'kiosk.backspace': 'मिटाएँ', 'kiosk.punch_in': 'पंच इन की पुष्टि करें', 'kiosk.punch_out': 'पंच आउट की पुष्टि करें', 'kiosk.done_today': 'आज की उपस्थिति पूरी हो गई',
  'kiosk.back': 'कर्मचारी खोज पर वापस', 'kiosk.shift': 'शिफ्ट', 'kiosk.scheduled': 'निर्धारित', 'kiosk.actual': 'वास्तविक', 'kiosk.in': 'इन', 'kiosk.out': 'आउट',
  'kiosk.worked': 'कार्य समय', 'kiosk.late': 'देरी', 'kiosk.early_warning': 'यह आपकी शिफ्ट खत्म होने से पहले है (जल्दी प्रस्थान)।', 'kiosk.online': 'ऑनलाइन',
  'kiosk.offline': 'ऑफ़लाइन — कनेक्शन लौटने तक पंच संभव नहीं', 'kiosk.success_in': 'पंच इन हो गया', 'kiosk.success_out': 'पंच आउट हो गया',
  'kiosk.failed': 'दर्ज नहीं हुआ', 'kiosk.confirming': 'सर्वर से पुष्टि हो रही है…', 'kiosk.exit': 'कियोस्क से बाहर निकलें', 'kiosk.fullscreen': 'पूर्ण स्क्रीन',
  'kiosk.looking_up': 'खोज रहे हैं…', 'kiosk.minutes': 'मिनट', 'kiosk.not_found': 'इस कर्मचारी आईडी का कोई सक्रिय कर्मचारी नहीं है।', 'kiosk.device_unregistered': 'यह डिवाइस कियोस्क के रूप में पंजीकृत नहीं है।',
  'fd.visitor_pass': 'आगंतुक पास', 'fd.host': 'मिलने वाले', 'fd.valid_until': 'मान्य तक', 'fd.privacy': 'गोपनीयता सूचना',
};
const DICTS: Record<Lang, Partial<Dict>> = { en, hi };
export type TKey = keyof typeof en;

const KEY = 'indo-hrms-lang';
export function getLang(): Lang { const v = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null; return v === 'hi' ? 'hi' : 'en'; }
export const translate = (lang: Lang, k: TKey): string => DICTS[lang][k] ?? en[k];
/** `const { t, lang, setLang } = useT(defaultLang)` */
export function useT(fallback: Lang = 'en') {
  const [lang, set] = useState<Lang>(() => (typeof localStorage !== 'undefined' && localStorage.getItem(KEY) ? getLang() : fallback));
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const setLang = useCallback((l: Lang) => { localStorage.setItem(KEY, l); set(l); }, []);
  const t = useCallback((k: TKey) => translate(lang, k), [lang]);
  return { t, lang, setLang };
}
