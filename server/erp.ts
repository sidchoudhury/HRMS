// ERP integration: the ERP is the system of record for the Company, Branch and Bank masters.
// HRMS never creates or edits them; it only receives them (push from the ERP, or pull from an ERP endpoint).
import express from 'express';
import crypto from 'node:crypto';
import { all, get, run, tx, getSetting, setSetting, now } from './db.ts';
import type { Row } from './db.ts';
import { HttpError, bad, audit } from './util.ts';
import type { SessionUser } from './util.ts';

const COMPANY_KEYS = ['name', 'legal_name', 'address', 'phone', 'email', 'website', 'gstin', 'pan', 'cin', 'pf_code', 'esi_code'];
const s = (v: unknown, max = 300) => (v === null || v === undefined ? '' : String(v).trim().slice(0, max));

export const erpConfig = () => ({ push_enabled: !!process.env.ERP_SYNC_KEY, pull_url: process.env.ERP_SYNC_URL || '' });
export const erpStatus = (): Row => ({ ...erpConfig(), pull_enabled: !!process.env.ERP_SYNC_URL, last: getSetting<Row | null>('erp_sync', null) });

/** Upserts the company profile and branches (matched by branch code). Returns a summary; throws 400 on a malformed payload. */
export function applyErpSync(payload: Row, source: string, actor: SessionUser | null): Row {
  if (!payload || typeof payload !== 'object') bad('ERP payload must be a JSON object with "company" and/or "branches".');
  const list: Row[] | null = Array.isArray(payload.branches) ? payload.branches : null;
  const bankList: Row[] | null = Array.isArray(payload.banks) ? payload.banks : null;
  if (!payload.company && !list && !bankList) bad('ERP payload must contain "company", "branches" and/or "banks".');
  const banks = (bankList ?? []).map((b, i) => {
    const code = s(b.code, 20).toUpperCase(), name = s(b.name, 120), ifsc = s(b.ifsc, 11).toUpperCase(), account_no = s(b.account_no, 20).replace(/\s/g, '');
    if (!/^[A-Z0-9_-]{2,20}$/.test(code)) bad(`banks[${i}]: "code" must be 2–20 letters, digits, - or _.`);
    if (!name) bad(`banks[${i}] (${code}): "name" is required.`);
    if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) bad(`banks[${i}] (${code}): "ifsc" must be in the format ABCD0123456.`);
    if (account_no && !/^\d{9,18}$/.test(account_no)) bad(`banks[${i}] (${code}): "account_no" must be 9–18 digits.`);
    return { code, name, branch_name: s(b.branch_name ?? b.branch, 120), ifsc, account_no, active: b.active === false || b.active === 0 ? 0 : 1 };
  });
  if (new Set(banks.map((r) => r.code)).size !== banks.length) bad('Duplicate bank codes in the ERP payload.');
  const rows = (list ?? []).map((b, i) => {
    const code = s(b.code, 20).toUpperCase(), name = s(b.name, 120);
    if (!/^[A-Z0-9_-]{2,20}$/.test(code)) bad(`branches[${i}]: "code" must be 2–20 letters, digits, - or _.`);
    if (!name) bad(`branches[${i}] (${code}): "name" is required.`);
    const num = (k: string, lo: number, hi: number) => { if (b[k] === undefined || b[k] === null || b[k] === '') return null; const n = Number(b[k]); if (!(n >= lo && n <= hi)) bad(`branches[${i}] (${code}): "${k}" is out of range.`); return n; };
    return { code, name, city: s(b.city, 80), state: s(b.state, 80), address: s(b.address), lat: num('lat', -90, 90), lng: num('lng', -180, 180), geofence_m: num('geofence_m', 50, 5000), active: b.active === false || b.active === 0 ? 0 : 1 };
  });
  if (new Set(rows.map((r) => r.code)).size !== rows.length) bad('Duplicate branch codes in the ERP payload.');
  const sum: Row = { at: now(), source, status: 'ok', company_updated: false, branches_received: rows.length, created: [] as string[], updated: [] as string[], deactivated: [] as string[],
    banks_received: banks.length, banks_created: [] as string[], banks_updated: [] as string[], banks_deactivated: [] as string[] };
  tx(() => {
    if (payload.company && typeof payload.company === 'object') {
      const cur = getSetting<Row>('company', {});
      const next: Row = { ...cur };
      for (const k of COMPANY_KEYS) if (k in payload.company) next[k] = s(payload.company[k]);
      if (!next.name) bad('company.name is required.');
      if (JSON.stringify(next) !== JSON.stringify(cur)) { setSetting('company', next); sum.company_updated = true; }
    }
    for (const r of rows) {
      const cur = get('SELECT * FROM branches WHERE code = ?', r.code);
      if (!cur) {
        // no coordinates from the ERP: start at the head-office pin so HR can place the geofence later
        const ref = get('SELECT lat, lng FROM branches ORDER BY code LIMIT 1');
        run('INSERT INTO branches (id, code, name, city, state, address, lat, lng, geofence_m, active) VALUES (?,?,?,?,?,?,?,?,?,?)', 'br_' + r.code.toLowerCase(), r.code, r.name, r.city, r.state, r.address,
          r.lat ?? ref?.lat ?? 20.2961, r.lng ?? ref?.lng ?? 85.8245, r.geofence_m ?? 200, r.active);
        sum.created.push(r.code);
      } else {
        const next = { name: r.name, city: r.city || cur.city, state: r.state || cur.state, address: r.address || cur.address, lat: r.lat ?? cur.lat, lng: r.lng ?? cur.lng, geofence_m: r.geofence_m ?? cur.geofence_m, active: r.active };
        if ((Object.keys(next) as (keyof typeof next)[]).some((k) => String(next[k] ?? '') !== String(cur[k] ?? ''))) {
          run('UPDATE branches SET name=?, city=?, state=?, address=?, lat=?, lng=?, geofence_m=?, active=? WHERE id=?', next.name, next.city, next.state, next.address, next.lat, next.lng, next.geofence_m, next.active, cur.id);
          sum.updated.push(r.code);
        }
      }
    }
    // "replace": true means the ERP sent its complete branch list, so anything else is closed in the ERP
    if (list && payload.replace === true) {
      for (const b of all('SELECT id, code FROM branches WHERE active = 1')) if (!rows.some((r) => r.code === b.code)) { run('UPDATE branches SET active = 0 WHERE id = ?', b.id); sum.deactivated.push(b.code); }
    }
    for (const r of banks) {
      const cur = get('SELECT * FROM banks WHERE code = ?', r.code);
      if (!cur) { run('INSERT INTO banks (id, code, name, branch_name, ifsc, account_no, active, updated_at) VALUES (?,?,?,?,?,?,?,?)', 'bank_' + r.code.toLowerCase(), r.code, r.name, r.branch_name, r.ifsc, r.account_no, r.active, now()); sum.banks_created.push(r.code); }
      else {
        // like branches: a field the ERP leaves empty keeps its current value
        const next = { name: r.name, branch_name: r.branch_name || cur.branch_name, ifsc: r.ifsc || cur.ifsc, account_no: r.account_no || cur.account_no, active: r.active };
        if ((Object.keys(next) as (keyof typeof next)[]).some((k) => String(next[k] ?? '') !== String(cur[k] ?? ''))) {
          run('UPDATE banks SET name=?, branch_name=?, ifsc=?, account_no=?, active=?, updated_at=? WHERE id=?', next.name, next.branch_name, next.ifsc, next.account_no, next.active, now(), cur.id); sum.banks_updated.push(r.code);
        }
      }
    }
    if (bankList && payload.replace === true) {
      for (const b of all('SELECT id, code FROM banks WHERE active = 1')) if (!banks.some((r) => r.code === b.code)) { run('UPDATE banks SET active = 0, updated_at = ? WHERE id = ?', now(), b.id); sum.banks_deactivated.push(b.code); }
    }
    if (!get('SELECT id FROM branches WHERE active = 1')) bad('The sync would leave no active branch; rejected.');
    setSetting('erp_sync', sum);
    audit(actor, 'ERP_MASTER_SYNC', 'erp', null, sum);
  });
  return sum;
}

/** Pull: fetch the masters from the ERP endpoint configured in ERP_SYNC_URL */
export async function pullFromErp(actor: SessionUser | null): Promise<Row> {
  const url = process.env.ERP_SYNC_URL;
  if (!url) throw new HttpError(503, 'ERP pull is not configured. Set ERP_SYNC_URL (and ERP_API_KEY) on the server.');
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json', ...(process.env.ERP_API_KEY ? { Authorization: `Bearer ${process.env.ERP_API_KEY}` } : {}) }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`ERP responded with HTTP ${r.status}`);
    return applyErpSync(await r.json() as Row, 'pull', actor);
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) { setSetting('erp_sync', { at: now(), source: 'pull', status: 'failed', error: e.message }); throw new HttpError(502, `ERP data was rejected: ${e.message}`); }
    const msg = e instanceof Error ? e.message : String(e);
    setSetting('erp_sync', { at: now(), source: 'pull', status: 'failed', error: msg });
    throw new HttpError(502, `Could not sync from the ERP: ${msg}`);
  }
}

/** Push: the ERP calls POST /api/v1/integrations/erp/sync with header X-ERP-Key whenever a company, branch or bank is created or changed */
export const erpRouter = express.Router();
erpRouter.post('/sync', (req, res) => {
  const key = process.env.ERP_SYNC_KEY;
  if (!key) throw new HttpError(503, 'ERP sync is not enabled on this server (ERP_SYNC_KEY is not set).');
  const given = String(req.headers['x-erp-key'] ?? '');
  const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(key).digest();
  if (!crypto.timingSafeEqual(a, b)) { audit(null, 'ERP_SYNC_REJECTED', 'erp', null, { reason: 'invalid key' }, { ip: req.ip }); throw new HttpError(401, 'Invalid ERP key.'); }
  res.json(applyErpSync(req.body ?? {}, 'push', null));
});
