// Calendar-date validation shared by the server and the browser.
// A YYYY-MM-DD string is accepted only when that day exists: 2025-02-30, 2025-04-31 and 2023-02-29 are rejected,
// leap days such as 2024-02-29 and 2000-02-29 are kept. JavaScript's Date would silently roll 2025-02-30 into March.

const SHAPE = /^(19|20|21)\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isCalendarDate(v: unknown): v is string {
  if (typeof v !== 'string' || !SHAPE.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** fields in a request body that look like dates (YYYY-MM-DD shape, any day number) but are not real days */
export function impossibleDates(body: unknown, path = ''): string[] {
  const out: string[] = [];
  if (typeof body === 'string') { if (/^\d{4}-\d{2}-\d{2}$/.test(body) && !isCalendarDate(body)) out.push(path || body); }
  else if (Array.isArray(body)) body.forEach((x, i) => out.push(...impossibleDates(x, `${path}[${i}]`)));
  else if (body && typeof body === 'object') for (const [k, v] of Object.entries(body)) out.push(...impossibleDates(v, path ? `${path}.${k}` : k));
  return out;
}
