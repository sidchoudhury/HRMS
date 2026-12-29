// Electrical Tools Lab rules shared by the generic records engine (old issue / return actions) and server/toolsLab.ts.
// Kept free of engine imports so engine.ts can use it without a circular import.
import { all, get, run, now, uid } from './db.ts';
import type { Row } from './db.ts';
import { bad, ist } from './util.ts';
import type { SessionUser } from './util.ts';

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const toolRows = (): Row[] => all("SELECT id, data FROM records WHERE collection = 'lab-tools'").map((r) => ({ id: r.id, data: JSON.parse(r.data) }));

/** Tool ID and serial number are unique among tools; a matching Asset Inventory record is linked, never duplicated. */
export function checkTool(rec: { id?: string; data: Row }): void {
  const d = rec.data;
  const id = norm(d.tool_id), serial = norm(d.serial_no);
  if (!id) bad('Tool ID is required.');
  for (const t of toolRows()) {
    if (t.id === rec.id) continue;
    if (norm(t.data.tool_id) === id) bad(`Tool ID ${d.tool_id} is already registered (${t.data.name}).`);
    if (serial && norm(t.data.serial_no) === serial) bad(`Serial number ${d.serial_no} is already registered as tool ${t.data.tool_id}.`);
  }
  d.asset_id = null;
  if (serial) {
    const asset = all("SELECT id, data FROM records WHERE collection = 'assets'").find((a) => norm(JSON.parse(a.data).serial_no) === serial);
    if (asset) d.asset_id = asset.id;
  }
}

/** Calibration overdue: the tool needs calibration (flagged, or carries a due date from before the flag existed) and the due date has passed. */
export function calibrationState(d: Row, today = ist().date): 'not_required' | 'overdue' | 'due_soon' | 'ok' | 'not_scheduled' {
  const required = d.calibration_required === true || (d.calibration_required == null && !!d.calibration_due);
  if (!required) return 'not_required';
  if (!d.calibration_due) return 'not_scheduled';
  if (d.calibration_due < today) return 'overdue';
  const soon = new Date(Date.parse(today) + 30 * 864e5).toISOString().slice(0, 10);
  return d.calibration_due <= soon ? 'due_soon' : 'ok';
}

/** Latest calibration result for a tool (a failed calibration blocks issue until a passing one is recorded). */
export function lastCalibration(toolId: string): Row | null {
  const rows = all("SELECT id, data, created_at FROM records WHERE collection = 'lab-calibrations'").map((r) => ({ id: r.id, created_at: r.created_at, ...JSON.parse(r.data) }))
    .filter((c) => c.tool_id === toolId).sort((a, b) => (String(a.calibrated_on) + a.created_at).localeCompare(String(b.calibrated_on) + b.created_at));
  return rows.at(-1) ?? null;
}

export function assertIssuable(tool: Row): void {
  const d = tool.data;
  const cal = calibrationState(d);
  if (cal === 'overdue') bad(`Calibration of ${d.tool_id} was due on ${d.calibration_due}. Calibrate it before issuing.`);
  if (cal === 'not_scheduled') bad(`${d.tool_id} needs calibration but has no calibration due date. Record a calibration before issuing.`);
  if (cal !== 'not_required' && lastCalibration(tool.id)?.result === 'Fail') bad(`The last calibration of ${d.tool_id} failed. Record a passing calibration before issuing.`);
}

export const activeCustody = (toolId: string): Row | undefined => get("SELECT * FROM tool_custody WHERE tool_id = ? AND status = 'active'", toolId);

export function openCustody(u: SessionUser, toolId: string, employeeId: string, o: { site?: string | null; issued_at?: string; expected_return?: string | null; remarks?: string | null } = {}): string {
  if (activeCustody(toolId)) bad('This tool is already in someone’s custody.');
  const id = uid('cus');
  run('INSERT INTO tool_custody (id, tool_id, employee_id, site, issued_at, expected_return, issued_by, status, remarks) VALUES (?,?,?,?,?,?,?,?,?)',
    id, toolId, employeeId, o.site || null, o.issued_at || ist().date, o.expected_return || null, u.name, 'active', o.remarks || null);
  return id;
}
export function closeCustody(u: SessionUser, toolId: string, status: 'returned' | 'transferred', o: { returned_at?: string; condition?: string | null; transferred_to?: string | null; remarks?: string | null } = {}): Row | undefined {
  const c = activeCustody(toolId);
  if (!c) return undefined;
  run('UPDATE tool_custody SET status = ?, returned_at = ?, return_condition = ?, received_by = ?, transferred_to = ?, remarks = COALESCE(?, remarks) WHERE id = ?',
    status, o.returned_at || ist().date, o.condition || null, u.name, o.transferred_to || null, o.remarks || null, c.id);
  return c;
}

/** Hook for the generic engine's "Issue to custodian" / "Return to store" actions, so their custody history matches the Tools Lab screens. */
export function genericToolTransition(u: SessionUser, rec: Row, key: string, payload: Row): void {
  if (key === 'issue') {
    assertIssuable(rec);
    openCustody(u, rec.id, rec.employee_id, { remarks: payload?.decision_remarks ?? null });
  }
  if (key === 'return') closeCustody(u, rec.id, 'returned', { condition: payload?.return_condition ?? null });
  rec.data.status_changed_at = now();
}
