// The application clock. Production always uses real time.
// Automated tests (HRMS_TEST_CLOCK=1 only) can move it to a fixed moment, e.g. to exercise a 22:00–06:00 shift.
export const TEST_CLOCK = process.env.HRMS_TEST_CLOCK === '1';
let offsetMs = 0;
export const clockNow = (): Date => new Date(Date.now() + offsetMs);
export function setTestClock(iso: string): void {
  if (!TEST_CLOCK) throw new Error('The test clock is disabled.');
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error('Invalid clock time.');
  offsetMs = t - Date.now();
}
