# INDO HRMS — implementation plan

Order follows the brief's ten phases, highest risk first. Each item ships on its own branch with tests, then a pull request.

## Next (P0–P1)
1. **Attendance selfies, phase 2:** break start/end and field-visit check-in/out selfies (reuse `CameraCapture` + `photos.ts`, add `action` values and a `breaks` table).
2. **Geofence enforcement at punch:** branch geofence already stored; refuse or flag punches outside it per policy (same exception route as selfies).
3. **Role model:** expand to the brief's roles as configurable roles on top of the module matrix; add page-level permissions, delegation with dates, substitute approvers, approval limits.
4. **Workflow engine v2:** multi-level, parallel, amount- and branch-based routing; send back, withdraw, escalation and reminders (needs a scheduler: a Vercel cron route that runs housekeeping jobs).
5. **Leave policy engine:** configurable leave types (maternity, paternity, comp-off, custom), accrual, carry-forward, sandwich, probation rules, hourly/half day.
6. **Bulk employee import** with preview, duplicate detection and row-level errors.
7. **MFA (TOTP)** for super_admin, HR and finance.

## Then (P2)
- QR ID card with photo; structured dossier sections (family, education, previous employment, disciplinary).
- Payroll stage split (attendance verification → leave verification → calculation → exceptions → HR → finance → final), LWF and arrears, old regime and declarations (each with verified, reviewed rules).
- Performance: weighted scoring, calibration, nine-box, increment → salary revision link. Learning: lessons, quizzes, certificates with expiry.
- Reports: Excel/PDF exports, scheduled reports, per-role dashboards.
- Move documents (KYC files) to the private file store; consider native Postgres tables instead of the SQLite snapshot for write concurrency.

## Needs your decision or credentials (BLOCKED)
- ERP write API (journal posting), biometric device model/API, WhatsApp Business, Google/Microsoft workspace, document signing.
- Professional validation of statutory payroll rules before production use.
