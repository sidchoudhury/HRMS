# INDO HRMS

Enterprise HRMS for ZKC INDIA — React 19 + TypeScript + Vite + Tailwind CSS v4 front end, Express API (`server.ts`) and a persistent SQLite database (`node:sqlite`).

## Run

Requires Node.js 22.18+ (uses `node:sqlite` and native TypeScript execution).

```bash
npm install
npm run dev        # development: Express + Vite middleware on http://localhost:3000
npm run build      # production client build into dist/
npm start          # production: serves dist/ + API on port 3000
npm run typecheck  # tsc --noEmit
```

Configuration (see `.env.example`): `PORT`, `HRMS_DATA_DIR` (default `./data`), `JWT_SECRET`, `ENABLE_DEMO_ACCOUNTS`, `ADMIN_EMAIL` / `ADMIN_PASSWORD` (bootstrap admin when demo accounts are disabled), `GEMINI_API_KEY`, `GEMINI_MODEL`.

## First login and demo accounts

A new installation has **no employees and no demo logins**. On first start the server creates one administrator login, `ADMIN_EMAIL` (default `owner@zkcindia.com`) with `ADMIN_PASSWORD`, or a one-time password printed in the server log; the password must be changed at first sign-in. Add your real employees from there.

Demo mode is optional and only for throw-away demo installations. Start with `ENABLE_DEMO_ACCOUNTS=true` (on a production server — `NODE_ENV=production`, Vercel or a Postgres database — `HRMS_ISOLATED_DEMO=true` is also required, confirming the installation holds no real data) to get the five demo logins below, each with a bare demo employee profile, and the Demo Accounts panel on the sign-in page (`DISABLE_DEMO_ACCOUNTS=true` always overrides it).

| Role | Email | Password | Home |
|---|---|---|---|
| Super Administrator | admin@zkcindia.com | Admin@123 | /executive-dashboard |
| HR Manager | hr@zkcindia.com | HR@123 | /hr-dashboard |
| Manager | manager@zkcindia.com | Manager@123 | /manager-dashboard |
| Finance Manager | finance@zkcindia.com | Finance@123 | /finance-dashboard |
| Employee | employee@zkcindia.com | Employee@123 | /employee-dashboard |

Without `ENABLE_DEMO_ACCOUNTS=true` the panel is hidden and these logins are blocked.

## No sample data

A new database contains no sample business data and no demo employees: only configuration (the three branches, the default shift, public holidays, policy defaults, birthday templates) and the administrator login.

Databases created by an earlier version still hold the old sample content. Remove it either way:

- **System Settings → Backup & Restore → Remove demo data** (Super Admin only, typed confirmation), or
- `npm run purge-demo` with the server stopped.

Both take a `VACUUM INTO` backup first, then delete the demo and sample employees and every attendance, leave, payslip, document, GPS, notification and request record that belongs to a demo or sample profile, plus the sample assets, lab tools and welcome announcement. Employees you added, their records, masters, branches and the audit trail are kept, and the removal itself is audited (`DEMO_DATA_REMOVED`). The demo employees EMP001–EMP005 and their logins are removed too, unless `ENABLE_DEMO_ACCOUNTS=true` is set.

## Structure

- `shared/collections.ts` — single source of truth for workflow collections (fields, state transitions, RBAC modules, default permission matrix), used by both server and client.
- `server/` — `db.ts` (schema, WAL, `VACUUM INTO` backups), `auth.ts` (scrypt, JWT, refresh cookies, CSRF), `engine.ts` (generic per-resource REST + transition engine), `domain.ts` (attendance, leave, payroll, F&F rules), `routes.ts` (typed APIs), `seed.ts` (branches, sample staff).
- `src/` — pages, the shell (`EnterpriseSidebar`, `EnterpriseHeader`), and the generic `ResourceView`.

## Security model

- scrypt password hashing; 15-minute signed JWT access tokens kept in memory; rotating HttpOnly `SameSite=Strict` refresh cookie, stored hashed and revocable; CSRF header + Origin check on cookie refresh.
- RBAC enforced on the server for every request; the matrix is stored in SQLite and editable under Role Permissions.
- Anti-self-approval: nobody — including Super Admin — can approve their own leave, expense, loan, gate pass or payroll action. Attempts return 403 and are audited.
- Resource-level APIs under `/api/v1/*` validate ownership, branch scope, role and allowed state transition. There are no bulk-overwrite endpoints.
- Bank account, PAN, Aadhaar and salary are redacted on the server for unauthorised roles.
- Audit log is append-only (database triggers block update/delete) and hash-chained.
- Salary payment is recorded only with a Manual UTR / NEFT / RTGS / Cash Receipt reference; the system never initiates a bank transfer.

## Mobile app (for employees and approvers)

The same server also serves a phone-first app at **`/m`**. It is an installable PWA (web app manifest + service worker), not a separate code base, so it uses the same login, REST APIs, RBAC and anti-self-approval rules as the desktop workspace.

- **Screens:** Home (punch in/out, leave balance, quick actions, notices, holidays), My Attendance (month view + correction request), Requests (leave, gate pass, expense, travel claim, loan, helpdesk, tasks, site visit, work log, resignation), Approvals (manager / HR / finance / admin), Payslips, Notifications, Profile & settings.
- **Landing:** on a phone-sized screen, or when launched from the home-screen icon, sign-in opens `/m`. "Open desktop site" (More tab) switches back; on desktop the profile menu has "Mobile app".
- **Install:** needs HTTPS (or `localhost`). Android Chrome: ⋮ → *Add to Home screen*. iPhone Safari: Share → *Add to Home Screen*.
- **Offline:** only the app shell is cached. `/api` responses are never cached, so punches and requests need a connection.
- **Not included:** push notifications, and a Play Store / App Store package. The PWA can be wrapped later (e.g. Trusted Web Activity or Capacitor) once the server has a public HTTPS URL.

## Analytics, maps and Birthday Templates

- **Live charts** — `GET /api/v1/analytics?from=&to=&branch=` computes every series from SQLite for the caller's role and branch (nothing is hardcoded): headcount by branch, department split, attendance trend, onboarding funnel, attendance compliance, leave used vs allotted, task progress, performance ratings and — for Super Admin / Finance / HR — payroll breakdown (Net, PF, ESI, PT, TDS), payroll cost by branch, expense & loan trend and salary payment status. The role dashboards show the last 30 days; **Reports → Analytics Charts** adds branch / date filters, an audited CSV export and a printable data sheet.
- **Maps** (Leaflet + OpenStreetMap tiles; the browser needs internet access for tiles) — Live GPS Telemetry has a branch filter and a **Branch Geofences** tab; each gate pass shows its route map; Settings keeps the geofence editor.
- **Birthday Templates** (Celebrations) — reusable birthday messages with one active default. Available only to Super Administrator, HR Manager and Manager; the API returns 403 to Finance and Employee and this cannot be changed from the permission matrix.
- **Startup** — demo logins are re-activated with their published passwords on every start when `ENABLE_DEMO_ACCOUNTS=true`. `JWT_SECRET` falls back to a generated secret stored beside the database; set `STRICT_JWT_SECRET=true` to refuse to start without it. When an update adds seed data to an existing database, a `VACUUM INTO` backup named `…_preupdate.sqlite` is written first.

## ERP integration (Company, Branch & Bank masters)

The ERP is the system of record for the company master, the branch master and the bank master. In HRMS they are view-only (System Settings → Company Master / Branch Master / Bank Master): nothing can be created, renamed or deleted here (only the attendance geofence pin and radius, and the letter signatory, are HRMS settings).

- **Push (recommended):** set `ERP_SYNC_KEY`. Whenever a company, branch or bank is created or changed, the ERP calls `POST /api/v1/integrations/erp/sync` with header `X-ERP-Key: <ERP_SYNC_KEY>`.
- **Pull:** set `ERP_SYNC_URL` (and `ERP_API_KEY`, sent as a Bearer token). A Super Administrator clicks **Sync now** under System Settings and HRMS fetches the same JSON from that URL.

Payload (both directions). Branches are matched by `code`; unknown codes are created, known ones updated. `lat`, `lng`, `geofence_m` and `active` are optional. `"replace": true` means the list is complete, so active branches missing from it are deactivated.

```json
{
  "company": { "name": "ZKC INDIA", "legal_name": "", "address": "", "phone": "", "email": "", "website": "", "gstin": "", "pan": "", "cin": "", "pf_code": "", "esi_code": "" },
  "branches": [ { "code": "LCJDV01", "name": "Lightcircle Jaidev Vihar", "city": "Bhubaneswar", "state": "Odisha", "address": "", "active": true } ],
  "banks": [ { "code": "SBI", "name": "State Bank of India", "branch_name": "Bapuji Nagar", "ifsc": "SBIN0001083", "account_no": "30012345678", "active": true } ],
  "replace": false
}
```

Banks are matched by `code`; `branch_name`, `ifsc`, `account_no` (the company's own account, shown in full only to the Super Administrator) and `active` are optional, and a field left empty keeps its current value. Any of `company`, `branches` and `banks` may be sent alone; `"replace": true` only deactivates entries of the lists that are present. A new install has no banks until the first sync. Once the bank master has entries, an employee's bank is picked from it (Add/Edit Employee and the KYC bank upload) and other names are rejected; bank names already saved on employees are left as they are.

Every sync is written to the audit trail. Until the first sync, HRMS shows the three seeded branches.

## Statutory payroll rules (review before use)

PF, ESI, professional tax, income tax (TDS) and gratuity values are stored as **effective-dated rule versions** (Payroll → Statutory rules),
each with a jurisdiction (India, or the branch's state for professional tax), an effective period, a cited source and a review record.

- Upgrading creates the values this software has always used, marked **unreviewed**. Payroll can still be calculated, but it
  **cannot be approved** until Finance or the Super Administrator has reviewed every rule the run used and recorded what they checked it against.
- A month or state with no rule is **blocked** (for example a branch outside Odisha, or a month before April 2025). Nothing is guessed.
- A change is added as a new version from a date (`POST /api/v1/statutory-rules`); the previous version ends the day before. Approved and paid
  payslips are stored and never recalculated.
- The seeded income-tax rule is FY 2025-26 (new regime) and is open-ended: confirm it for later financial years before approving.
  Labour Welfare Fund, arrears and old-regime declarations are not modelled. These rules are not legal advice. A qualified payroll reviewer must confirm them before payroll is used for real.

## Optional integrations

- **Copilot and business-card OCR** need `GEMINI_API_KEY`; calls are proxied by the server and the key never reaches the browser. Without it the UI shows a "not configured" state.
- **Email** (password reset) needs SMTP details under System Settings. Without SMTP, HR is notified in-app to issue a temporary password.
- **Maps** load OpenStreetMap tiles, so the browser needs internet access.

## Owner hand-over / lost owner password

The supported way to make a different email the owner, or to get back in when the owner password is lost:

1. In the hosting settings (Vercel: Project → Settings → Environment Variables) add `OWNER_EMAIL` (the new owner's email) and `OWNER_PASSWORD` (a temporary password: 8+ characters with a letter and a number), then redeploy.
2. Sign in with that email and the temporary password. The login is an active Super Administrator and must choose a new password straight away; its old sessions are signed out.
3. Delete both variables and redeploy.

It is applied once per email + password pair, so a password changed afterwards is never overwritten by a later restart, and each hand-over is recorded in the Audit Trail (`OWNER_HANDOVER`). Other logins, including the previous owner, are not changed; disable them from the app if they should no longer have access.

## Running on Vercel next to the ERP (shared Postgres)

INDO HRMS can run in the same Vercel team and on the same Postgres database as the ERP, so both systems share one environment.

- `npm run build:vercel` produces a Vercel Build Output (static app + one Node 22 function, `server/vercel.ts`). `vercel.json` already points the build at it.
- Set `DATABASE_URL` (or `POSTGRES_URL`) to the ERP's database – in Vercel: **Storage → the ERP database → Connect Project → the HRMS project**. Set `ADMIN_PASSWORD` for the first administrator sign-in (it must be changed at first login).
- The HRMS keeps its own data in three tables it creates itself (`hrms_db`, `hrms_meta`, `hrms_backup`). It never writes to ERP tables.
- Company, Branch and Bank masters are read straight from the ERP's records in the shared database (`erp_kv`: `d/branches/*`, `d/banks/*`, `m/settings/companies`) – about once a minute, or immediately with **Settings → Sync now**. They stay view-only in the HRMS.
- The HRMS engine is unchanged: its SQLite database is stored as one versioned, compressed snapshot in Postgres. Every change is saved inside a database lock before the response is sent, so several function instances stay consistent. Backups (**Settings → Backup & Restore**) are kept in `hrms_backup` (latest 15).
- **Separate database (optional):** give the HRMS its own Postgres in `DATABASE_URL` and put the ERP's connection string in `ERP_DATABASE_URL`. The HRMS then stores everything in its own database and only *reads* the ERP masters through the second connection (every ERP query runs in a READ ONLY transaction; a read-only database user is recommended).
- This design suits an HR system for hundreds of employees. Very heavy simultaneous use (many writes per second) would call for a move to native Postgres tables.
