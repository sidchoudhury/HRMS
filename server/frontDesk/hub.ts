// Front Desk hub: meta (settings masters + caller scope), administrator settings, the live receptionist dashboard
// assembled from every sub-module's real records, and the report / export endpoint (same builder and the same
// permission checks for the on-screen view, Excel, PDF and CSV).
import crypto from 'node:crypto';
import { all, get, now } from '../db.ts';
import type { Row } from '../db.ts';
import { bad, forbid, notFound, audit, str, ist, isDate, addDays } from '../util.ts';
import { fdRouter, h, fdScope, needFd, fdSettings, saveFdSettings, summaries, reports, runSweeps, validNumberFormat, fdBranchAllowed, fdBranchSql, branchRow, registerReport } from './core.ts';
import type { SummaryCtx, ReportQuery } from './core.ts';
import { DEFAULT_FD_SETTINGS, FD_SUBMODULES, FORBIDDEN_CATEGORY, MOVEMENT_CATEGORIES, PACKAGE_CONDITIONS } from '../../shared/frontDesk.ts';
import type { FdSettings } from '../../shared/frontDesk.ts';
import { xlsx } from '../xlsx.ts';
import { tablePdf } from '../pdf.ts';

const scrypt = (pin: string, salt = crypto.randomBytes(12).toString('hex')): string => `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`;
export const checkPin = (pin: string, hash: string | null): boolean => {
  if (!hash) return false;
  const [salt, want] = hash.split(':');
  const got = crypto.scryptSync(pin, salt, 32).toString('hex');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
};

/** settings as sent to the browser: the kiosk exit PIN hash never leaves the server */
const publicSettings = (s: FdSettings) => ({ ...s, kiosk: { ...s.kiosk, exit_pin_hash: null, exit_pin_set: !!s.kiosk.exit_pin_hash } });

fdRouter.get('/front-desk/meta', h((req, res) => {
  const u = req.user;
  const s = fdScope(u);
  const branches = all('SELECT id, code, name FROM branches WHERE active = 1 ORDER BY name').filter((b) => s.all || s.branches.includes(b.id));
  res.json({ settings: publicSettings(fdSettings()), scope: s, branches, me: { name: u.name, employee_id: u.employee_id }, is_employee: !!u.employee_id, movement_categories: MOVEMENT_CATEGORIES, package_conditions: PACKAGE_CONDITIONS });
}));

// ───────── settings ─────────
const list = (v: unknown, label: string, max = 60): string[] => {
  if (!Array.isArray(v)) bad(`${label}: provide a list.`);
  const out = [...new Set((v as unknown[]).map((x) => str(x, max)).filter(Boolean))];
  if (!out.length) bad(`${label}: keep at least one entry.`);
  if (out.length > 60) bad(`${label}: at most 60 entries.`);
  return out;
};
const int = (v: unknown, lo: number, hi: number, label: string): number => { const n = Math.round(Number(v)); if (!(n >= lo && n <= hi)) bad(`${label} must be between ${lo} and ${hi}.`); return n; };
const pick = <T extends string>(v: unknown, opts: readonly T[], label: string): T => (opts.includes(v as T) ? (v as T) : bad(`Choose a valid ${label}.`));

export function validateSettings(b: Row, cur: FdSettings): FdSettings {
  const out: FdSettings = JSON.parse(JSON.stringify(cur));
  if (b.modules) for (const m of FD_SUBMODULES) if (m in b.modules) out.modules[m] = !!b.modules[m];
  if (b.kiosk) {
    const k = b.kiosk;
    if ('inactivity_seconds' in k) out.kiosk.inactivity_seconds = int(k.inactivity_seconds, 5, 300, 'Kiosk inactivity timeout (seconds)');
    if ('success_reset_seconds' in k) out.kiosk.success_reset_seconds = int(k.success_reset_seconds, 2, 60, 'Reset after success (seconds)');
    if ('sound' in k) out.kiosk.sound = !!k.sound;
    if ('require_registered_device' in k) out.kiosk.require_registered_device = !!k.require_registered_device;
    if ('language' in k) out.kiosk.language = pick(k.language, ['en', 'hi'] as const, 'kiosk language');
    if (k.exit_pin === '') out.kiosk.exit_pin_hash = null;
    else if (k.exit_pin != null) { if (!/^\d{4,8}$/.test(String(k.exit_pin))) bad('The kiosk exit PIN must be 4 to 8 digits.'); out.kiosk.exit_pin_hash = scrypt(String(k.exit_pin)); }
  }
  if (b.visitors) {
    const v = b.visitors;
    if ('approval_required' in v) out.visitors.approval_required = pick(v.approval_required, ['always', 'never', 'categories'] as const, 'visitor approval rule');
    if ('categories' in v) { out.visitors.categories = list(v.categories, 'Visitor categories'); for (const c of out.visitors.categories) if (FORBIDDEN_CATEGORY.test(c)) bad(`“${c}”: customer and sales visits are managed in the CRM, not in HRMS.`); }
    if ('approval_categories' in v) out.visitors.approval_categories = (Array.isArray(v.approval_categories) ? v.approval_categories : []).map((x: unknown) => str(x, 60)).filter((x: string) => out.visitors.categories.includes(x));
    if ('photo' in v) out.visitors.photo = pick(v.photo, ['disabled', 'optional', 'mandatory'] as const, 'visitor photo rule');
    if ('pass_validity_hours' in v) out.visitors.pass_validity_hours = int(v.pass_validity_hours, 1, 72, 'Visitor pass validity (hours)');
    if ('overstay_minutes' in v) out.visitors.overstay_minutes = int(v.overstay_minutes, 5, 720, 'Overstay alert after (minutes)');
    if ('id_verification' in v) out.visitors.id_verification = !!v.id_verification;
    if ('privacy_notice' in v) out.visitors.privacy_notice = str(v.privacy_notice, 1000);
    if ('retention_days' in v) out.visitors.retention_days = int(v.retention_days, 30, 3650, 'Visitor data retention (days)');
  }
  if (b.couriers) {
    const c = b.couriers;
    if ('companies' in c) {
      if (!Array.isArray(c.companies) || !c.companies.length) bad('Keep at least one courier company.');
      const seen = new Set<string>();
      out.couriers.companies = c.companies.slice(0, 60).map((x: Row) => {
        const name = str(x?.name, 60); if (!name) bad('Each courier company needs a name.');
        if (seen.has(name.toLowerCase())) bad(`Courier company “${name}” is listed twice.`); seen.add(name.toLowerCase());
        const url = str(x?.tracking_url, 300);
        if (url && (!/^https:\/\/[^\s]+$/.test(url) || !url.includes('{AWB}'))) bad(`Tracking link for ${name} must start with https:// and contain {AWB}.`);
        return { name, tracking_url: url };
      });
    }
    if ('package_types' in c) out.couriers.package_types = list(c.package_types, 'Package types');
    if ('reminder_hours' in c) {
      const hrs = (Array.isArray(c.reminder_hours) ? c.reminder_hours : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 720);
      if (!hrs.length) bad('Give at least one reminder interval in hours (1–720).');
      out.couriers.reminder_hours = [...new Set<number>(hrs)].sort((a, z) => a - z).slice(0, 5);
    }
    if ('ack_method' in c) out.couriers.ack_method = pick(c.ack_method, ['self', 'otp', 'signature', 'any'] as const, 'collection acknowledgement method');
    if ('photo' in c) out.couriers.photo = pick(c.photo, ['disabled', 'optional', 'mandatory'] as const, 'parcel photo rule');
    if ('delay_alert_days' in c) out.couriers.delay_alert_days = int(c.delay_alert_days, 0, 30, 'Delayed delivery alert (days after expected date)');
  }
  if (b.materials) {
    const m = b.materials;
    if ('categories' in m) out.materials.categories = list(m.categories, 'Material categories');
    if ('outward_approval' in m) out.materials.outward_approval = pick(m.outward_approval, ['always', 'returnable', 'never'] as const, 'material outward approval rule');
    if ('reminder_days_before' in m) out.materials.reminder_days_before = int(m.reminder_days_before, 0, 30, 'Return reminder (days before due)');
    if ('photo' in m) out.materials.photo = pick(m.photo, ['disabled', 'optional', 'mandatory'] as const, 'material photo rule');
  }
  if (b.movement) {
    if ('overdue_grace_minutes' in b.movement) out.movement.overdue_grace_minutes = int(b.movement.overdue_grace_minutes, 0, 240, 'Overdue return grace (minutes)');
    if ('notify_manager' in b.movement) out.movement.notify_manager = !!b.movement.notify_manager;
  }
  if (b.numbering) for (const k of Object.keys(DEFAULT_FD_SETTINGS.numbering) as (keyof FdSettings['numbering'])[]) if (k in b.numbering) out.numbering[k] = validNumberFormat(b.numbering[k]);
  if (b.branding) {
    const g = b.branding;
    if ('pass_title' in g) out.branding.pass_title = str(g.pass_title, 40) || DEFAULT_FD_SETTINGS.branding.pass_title;
    if ('show_logo' in g) out.branding.show_logo = !!g.show_logo;
    if ('footer_note' in g) out.branding.footer_note = str(g.footer_note, 200);
    if ('label_size' in g) out.branding.label_size = pick(g.label_size, ['A6', '100x150', 'A4'] as const, 'label size');
  }
  if (b.notifications) {
    const n = b.notifications;
    for (const k of ['in_app', 'email'] as const) if (k in n) out.notifications[k] = !!n[k];
    // no SMS / WhatsApp provider is configured in INDO HRMS; these stay off rather than pretending to send
    if (n.sms || n.whatsapp) bad('No SMS or WhatsApp provider is configured in INDO HRMS. In-app and e-mail (SMTP) are available.');
  }
  return out;
}
fdRouter.get('/front-desk/settings', h((req, res) => {
  const s = fdScope(req.user);
  if (!s.configure && s.mode !== 'hr') forbid('Only administrators can open Front Desk Settings.');
  res.json({ settings: publicSettings(fdSettings()), defaults: publicSettings(DEFAULT_FD_SETTINGS), can_edit: s.configure, smtp_configured: !!get("SELECT 1 x FROM settings WHERE key = 'smtp' AND json_extract(value, '$.host') != ''") });
}));
fdRouter.put('/front-desk/settings', h((req, res) => {
  const s = fdScope(req.user);
  if (!s.configure) forbid('Only the Super Administrator can change Front Desk Settings.');
  const cur = fdSettings();
  const next = validateSettings(req.body ?? {}, cur);
  saveFdSettings(next);
  const diff = Object.fromEntries(Object.keys(next).filter((k) => JSON.stringify((next as Row)[k]) !== JSON.stringify((cur as Row)[k])).map((k) => [k, k === 'kiosk' ? { ...next.kiosk, exit_pin_hash: next.kiosk.exit_pin_hash ? '[set]' : null } : (next as Row)[k]]));
  audit(req.user, 'FD_SETTINGS_UPDATED', 'settings', 'front_desk_settings', diff, { ip: req.ip });
  res.json({ settings: publicSettings(next) });
}));

// ───────── dashboard ─────────
fdRouter.get('/front-desk/dashboard', h((req, res) => {
  const u = req.user;
  const s = needFd(u);
  runSweeps();
  const branch = typeof req.query.branch === 'string' && req.query.branch && req.query.branch !== 'all' ? req.query.branch : null;
  if (branch && !fdBranchAllowed(s, branch)) forbid('This branch is outside your front desk assignment.');
  const date = isDate(req.query.date) ? req.query.date : ist().date;
  const settings = fdSettings();
  const ctx: SummaryCtx = { u, s, branch, date, settings };
  const cards: Row = {}, pending: Row[] = [], alerts: Row[] = [], activity: Row[] = [];
  for (const { sub, fn } of summaries) {
    if (!settings.modules[sub]) continue;
    const r = fn(ctx);
    Object.assign(cards, r.cards ?? {});
    pending.push(...(r.pending ?? [])); alerts.push(...(r.alerts ?? [])); activity.push(...(r.activity ?? []));
  }
  activity.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  res.json({ date, branch: branch ? branchRow(branch) : null, operator: u.name, mode: s.mode, modules: settings.modules, cards, pending: pending.slice(0, 40), alerts: alerts.slice(0, 40), activity: activity.slice(0, 30), generated_at: now() });
}));

// ───────── reports ─────────
export function reportQuery(q: Row): ReportQuery {
  const today = ist().date;
  const from = isDate(q.from) ? q.from : addDays(today, -30), to = isDate(q.to) ? q.to : today;
  if (to < from) bad('The end date is before the start date.');
  const opt = (v: unknown) => (typeof v === 'string' && v && v !== 'all' ? str(v, 80) : null);
  return { from, to, branch: opt(q.branch), department: opt(q.department), employee: opt(q.employee), status: opt(q.status), q: str(q.q, 80).toLowerCase() };
}
fdRouter.get('/front-desk/reports', h((req, res) => {
  const s = needFd(req.user);
  const settings = fdSettings();
  res.json([...reports.values()].filter((r) => r.sub === 'all' || settings.modules[r.sub]).map((r) => ({ key: r.key, title: r.title, group: r.group, exportable: s.export })));
}));
fdRouter.get('/front-desk/reports/:key', h((req, res) => {
  const u = req.user;
  const s = needFd(u);
  const def = reports.get(String(req.params.key));
  if (!def) notFound('Unknown report.');
  if (def!.sub !== 'all' && !fdSettings().modules[def!.sub]) forbid('This front desk module is switched off.');
  const q = reportQuery(req.query as Row);
  if (q.branch && !fdBranchAllowed(s, q.branch)) forbid('This branch is outside your front desk assignment.');
  const rep = def!.build(u, s, q);
  let rows = rep.rows;
  if (q.q) rows = rows.filter((r) => r.some((c) => String(c ?? '').toLowerCase().includes(q.q)));
  const sortCol = Number(req.query.sort);
  if (Number.isInteger(sortCol) && sortCol >= 0 && sortCol < rep.columns.length) {
    const dir = req.query.dir === 'desc' ? -1 : 1;
    rows = [...rows].sort((a, b) => { const x = a[sortCol], y = b[sortCol]; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'en-IN', { numeric: true })) * dir; });
  }
  const format = String(req.query.format ?? '');
  const scope = s.all ? 'All branches' : `Branches: ${all('SELECT code FROM branches WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(q.branch ? [q.branch] : s.branches)).map((b) => b.code).join(', ')}`;
  const sub = `${q.from} to ${q.to} · ${scope}${q.status ? ` · Status: ${q.status}` : ''} · Generated by ${u.name} on ${ist().date} ${ist().time} IST`;
  if (format) {
    if (!s.export) forbid('Your role cannot export front desk reports.');
    audit(u, 'FD_REPORT_EXPORTED', 'report', def!.key, { format, rows: rows.length, from: q.from, to: q.to, branch: q.branch }, { ip: req.ip });
    const base = `${def!.title.replace(/[^\w\-]+/g, '_')}_${q.from}_${q.to}`;
    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
      res.send(xlsx(def!.title, rep.columns, rows, [def!.title, sub]));
      return;
    }
    if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
      res.send(tablePdf(def!.title, sub, rep.columns, rows, 'INDO HRMS Front Desk · Confidential'));
      return;
    }
    if (format === 'csv') {
      const cell = (v: unknown) => { let x = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
      res.send('\ufeff' + [[def!.title], [sub], [], rep.columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
      return;
    }
    bad('Export format must be xlsx, pdf or csv.');
  }
  const page = Math.max(1, Math.round(Number(req.query.page) || 1)), size = Math.min(200, Math.max(10, Math.round(Number(req.query.page_size) || 50)));
  res.json({ key: def!.key, title: def!.title, subtitle: sub, columns: rep.columns, rows: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size, note: rep.note ?? null });
}));

// ───────── cross-module reports (read every register directly, same scope rules) ─────────
const dayRange = (q: ReportQuery) => { const out: string[] = []; for (let d = q.from; d <= q.to && out.length < 400; d = addDays(d, 1)) out.push(d); return out; };
/** IST calendar date of a stored UTC timestamp, as SQL */
const istDay = (col: string) => `date(${col}, '+330 minutes')`;
registerReport({
  key: 'daily-summary', title: 'Daily Front Desk Summary', group: 'Front Desk', sub: 'all',
  build: (_u, s, q) => {
    const cnt = (table: string, col: string, extra = '') => {
      const b = fdBranchSql(s, 'branch_id', q.branch);
      return new Map(all(`SELECT ${istDay(col)} d, count(*) n FROM ${table} WHERE ${b.sql} AND ${istDay(col)} BETWEEN ? AND ? ${extra} GROUP BY d`, ...b.params, q.from, q.to).map((r) => [r.d, Number(r.n)]));
    };
    const visits = cnt('fd_visits', 'checked_in_at'), cin = cnt('fd_couriers_in', 'received_at'), cout = cnt('fd_couriers_out', 'dispatched_at');
    const matIn = cnt('fd_materials', 'txn_at', "AND direction = 'in'"), matOut = cnt('fd_materials', 'txn_at', "AND direction = 'out'");
    const intv = cnt('fd_interview_checkins', 'arrived_at');
    const eb = fdBranchSql(s, 'e.branch_id', q.branch);
    const kiosk = new Map(all(`SELECT a.date d, count(*) n FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE ${eb.sql} AND a.source = 'kiosk' AND a.date BETWEEN ? AND ? GROUP BY a.date`, ...eb.params, q.from, q.to).map((r) => [r.d, Number(r.n)]));
    return { title: 'Daily Front Desk Summary', columns: ['Date', 'Kiosk punches', 'Visitors checked in', 'Inward couriers', 'Outward dispatched', 'Candidates arrived', 'Material inward', 'Material outward'],
      rows: dayRange(q).map((d) => [d, kiosk.get(d) ?? 0, visits.get(d) ?? 0, cin.get(d) ?? 0, cout.get(d) ?? 0, intv.get(d) ?? 0, matIn.get(d) ?? 0, matOut.get(d) ?? 0]) };
  },
});
registerReport({
  key: 'receptionist-activity', title: 'Receptionist Activity', group: 'Front Desk', sub: 'all',
  build: (_u, s, q) => {
    const tally = new Map<string, number[]>();
    const add = (name: string | null, i: number, n: number) => { const k = name || 'Unknown'; const r = tally.get(k) ?? [0, 0, 0, 0, 0]; r[i] += n; tally.set(k, r); };
    const by = (table: string, who: string, col: string, i: number) => {
      const b = fdBranchSql(s, 'branch_id', q.branch);
      for (const r of all(`SELECT ${who} w, count(*) n FROM ${table} WHERE ${b.sql} AND ${istDay(col)} BETWEEN ? AND ? GROUP BY w`, ...b.params, q.from, q.to)) add(r.w, i, Number(r.n));
    };
    by('fd_visits', 'receptionist_name', 'created_at', 0);
    by('fd_couriers_in', 'received_by_name', 'received_at', 1);
    by('fd_couriers_out', 'dispatched_by', 'dispatched_at', 2);
    by('fd_materials', 'receptionist_name', 'txn_at', 3);
    const eb = fdBranchSql(s, 'branch_id', q.branch);
    for (const r of all(`SELECT actor_name w, count(*) n FROM audit_logs WHERE action IN ('KIOSK_PUNCH_IN','KIOSK_PUNCH_OUT') AND ${eb.sql} AND ${istDay('at')} BETWEEN ? AND ? GROUP BY w`, ...eb.params, q.from, q.to)) add(r.w, 4, Number(r.n));
    return { title: 'Receptionist Activity', columns: ['Operator', 'Visitors registered', 'Couriers received', 'Couriers dispatched', 'Material entries', 'Kiosk punches recorded', 'Total'],
      rows: [...tally.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([n, r]) => [n, ...r, r.reduce((x, y) => x + y, 0)]) };
  },
});
