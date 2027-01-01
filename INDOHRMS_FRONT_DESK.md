# INDO HRMS — Front Desk Management

Administrative front desk operations inside INDO HRMS: employee attendance kiosk, non-customer visitors, inward and
outward couriers, interview candidate check-in, gate pass / employee movement, and the material register.
**There is no customer, walk-in sales, enquiry, lead or CRM functionality** — the server refuses visitor categories such as
customer, client, sales, enquiry, lead, prospect or buyer. Customer management stays in the separate CRM.

## Navigation (Front Desk section)

| Page | Path | Who |
|---|---|---|
| Front Desk Dashboard | `/front-desk` | Admin, HR, manager (view), Reception, Security |
| Employee Attendance Kiosk | `/kiosk` (operator) · `/kiosk/screen` (full-screen kiosk) | Admin, HR, Reception |
| Visitor Management | `/front-desk/visitors` | as dashboard |
| Courier Management | `/front-desk/couriers` | as dashboard |
| Interview Check-in | `/front-desk/interviews` | as dashboard |
| Gate Pass & Movement | `/front-desk/movement` | as dashboard |
| Material Register | `/front-desk/materials` | as dashboard |
| Front Desk Reports | `/front-desk/reports` | as dashboard; export needs HR / admin |
| Front Desk Settings | `/front-desk/settings` | Super Administrator edits, HR views |
| My Visitors & Couriers | `/my-front-desk` | every employee (own records only) |

## Roles

No new base role was created. Receptionist and Security are **modes of the existing Front Desk opt-in** in
User & Access Management, always limited to the branches chosen there.

| | Kiosk | Front desk | Approve | Export | Settings |
|---|---|---|---|---|---|
| Super Administrator | view, create | all | yes | yes | edit |
| HR | view, create | view, create, edit | yes | yes | view |
| Manager (own branch) | — | view | yes (materials, visitors for own team) | — | — |
| Reception (opt-in) | view, create | view, create, edit | — | — | — |
| Security (opt-in) | — | view, edit (verify, entry / exit only) | — | — | — |
| Employee | — | own records via self-service | own visitors | — | — |

Reception and Security never gain payroll, salary, bank, identity documents, performance, confidential recruitment or
employee directory access (asserted in `tests/fd-hub.test.mjs` and `tests/user-access.test.mjs`).
Security sees masked mobile numbers and no remarks. Reception sees only name, position, time, round, interviewer,
department and branch for candidates — never salary, feedback, results, scores, résumé or contact details.

## Reports (24)

Visitors: Visitor Register, Category, Employee-wise, Duration, Currently Inside, Overstay, Emergency Occupancy,
Receptionist Activity (Visitors). Couriers: Inward Register, Outward Register, Uncollected, Expense, Provider Performance,
Department-wise Expenses, Monthly Cost. Kiosk: Kiosk Attendance Register. Interviews: Interview Arrival. Movement:
Employee Movement, Overdue Gate Pass. Materials: Inward Register, Outward Register, Pending Returns. Cross-module: Daily
Front Desk Summary, Receptionist Activity. All share date range / branch / status / employee / search filters, sortable
columns and pagination; Excel (.xlsx), PDF, CSV and print come from the same server rows. Exports need the export
permission and are recorded in the audit trail (`FD_REPORT_EXPORTED`).

## Database (migration 12, additive)

New tables: `fd_sequences`, `fd_visitors`, `fd_visits`, `fd_couriers_in`, `fd_couriers_out`, `fd_materials`,
`fd_material_returns`, `fd_interview_checkins`, `fd_devices`, `fd_idempotency`, `fd_notify_log`. One new nullable column:
`user_access.front_desk_mode`. No existing table, column or row is changed or removed. Gate passes stay in the existing
`gate-passes` records (one optional field `movement_category` added to the form). Interview check-in status is also
written onto the candidate's interview (`interview.reception`) with a candidate history entry.
Dry run on a copy of a version-11 database: applied, reversed, every table restored.

Safety: unique numbers from atomic sequences plus UNIQUE indexes; one active visit per visitor (partial unique index);
duplicate AWB per courier company refused; `returned_qty <= quantity` enforced by a CHECK and in the transaction;
completed records change only through an administrator correction with a mandatory reason (before / after kept in the
history and audit log); retention purges visitor photo and mobile number but never deletes rows.

## Integrations

- Attendance: the kiosk reuses the existing punch logic, selfie policy, shift and branch rules; the server calculates
  shift, scheduled / actual times, late, early departure and worked time. Movement never changes attendance or payroll.
- Recruitment: interviews are read from candidate records; no separate candidate database.
- Gate passes: existing approval workflow untouched; the desk records actual exit and return.
- Assets / Tools Lab: a material pass may reference an asset record (id only; custody unchanged).
- Notifications: in-app always; e-mail only when enabled and SMTP is configured; SMS / WhatsApp are not offered (no
  provider). Reminders are de-duplicated (`fd_notify_log`) and run in a throttled sweep (at most every 5 minutes, on
  dashboard load) — no paid external service.

## Configuration

Front Desk Settings: module switches, kiosk timers / exit PIN / device registration / language, visitor approval rule,
categories, photo rule, pass validity, overstay, retention, privacy notice, courier companies and tracking links
(`{AWB}`), package types, reminder intervals, acknowledgement method, material categories and approval rule, movement
grace, numbering formats (`{BR}` `{YYYY}` `{YY}` `{MM}` `{SEQ3..8}`, e.g. `VIS-{BR}-{YYYY}-{SEQ5}` → `VIS-BR01-2027-00001`),
pass / label branding and notification channels. Reset to defaults changes settings only — no record is touched.
No new environment variable is required.

## Known limitations

- Full-screen kiosk exit is controlled inside the app (PIN or operator password); a browser can still leave full screen
  with Esc — use the operating system's kiosk / single-app mode for a locked device.
- No company logo is stored in HRMS; passes show the company name (and the app icon when "show logo" is on).
- Courier tracking is manual status updates plus an optional tracking link; no live carrier API.
- Barcode scanning uses the browser BarcodeDetector where available, otherwise the bundled jsQR (QR only) or a USB
  scanner typing into the field.
- The interviewer is notified only when the free-text interviewer name exactly matches one employee in scope;
  otherwise HR is notified and the response says so.

## API endpoints (all under `/api/v1`)

```
POST /attendance/kiosk'
GET /attendance/kiosk/lookup'
GET /front-desk/couriers/expenses'
GET /front-desk/couriers/in'
GET /front-desk/couriers/in/:id'
POST /front-desk/couriers/in/:id/action'
POST /front-desk/couriers/in/:id/collect'
POST /front-desk/couriers/in/:id/correct'
POST /front-desk/couriers/in/:id/otp'
GET /front-desk/couriers/out'
GET /front-desk/couriers/out/:id'
POST /front-desk/couriers/out/:id/correct'
POST /front-desk/couriers/out/:id/deliver'
POST /front-desk/couriers/out/:id/dispatch'
POST /front-desk/couriers/out/:id/update'
GET /front-desk/dashboard'
GET /front-desk/employees'
GET /front-desk/files/:kind/:id/:field'
GET /front-desk/interviews'
POST /front-desk/interviews/:cid/:iid/:action'
GET /front-desk/kiosk/config'
GET /front-desk/kiosk/devices'
POST /front-desk/kiosk/devices/:id/revoke'
POST /front-desk/kiosk/exit-check'
GET /front-desk/kiosk/recent'
GET /front-desk/materials'
GET /front-desk/materials/:id'
POST /front-desk/materials/:id/cancel'
POST /front-desk/materials/:id/close'
POST /front-desk/materials/:id/decision'
POST /front-desk/materials/:id/returns'
POST /front-desk/materials/:id/verify-exit'
GET /front-desk/materials/assets'
GET /front-desk/meta'
GET /front-desk/movement'
GET /front-desk/movement/:id'
POST /front-desk/movement/:id/exit'
POST /front-desk/movement/:id/return'
GET /front-desk/my/couriers'
POST /front-desk/my/couriers/in/:id/acknowledge'
POST /front-desk/my/couriers/in/:id/authorise'
POST /front-desk/my/couriers/out'
POST /front-desk/my/couriers/out/:id/cancel'
GET /front-desk/my/materials'
GET /front-desk/my/movement'
GET /front-desk/reports'
GET /front-desk/reports/:key'
GET /front-desk/settings'
POST /front-desk/sweep'
GET /front-desk/verify'
GET  /attendance/kiosk/lookup        (upgraded)
POST /attendance/kiosk               (upgraded)
```
