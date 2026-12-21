# INDO HRMS — audit, repair and test report

Branch `claude/hrms-audit-fixes-20261221` (from `main` 9682401). All evidence below is **local**: it comes from throwaway servers with synthetic data
in a cloud container. **No staging or production evidence exists.** Nothing was deployed, no production data, credentials, payments, messages
or filings were touched, and bank transfers remain disabled. A passing build or test suite is **not** a claim of statutory compliance or production readiness.

## 1. Before / after feature matrix

Status: **working** = exercised by an automated test here · **partial** = works with known gaps · **missing** · **blocked** (needs an external decision or access) · **untested** (exists, no automated evidence).

| Area | Before | After | Evidence (test file › case) |
|---|---|---|---|
| Date validation (2025-02-30, NEFT date) | **defect**: impossible dates stored (reproduced: employee 201, NEFT payment 200) | working: 400 on server and in client | `dates.test.mjs` (2) |
| Night shift 22:00–06:00 | **defect**: punch-in marked half day; punch-out next morning 400 (reproduced) | working: scheduled window in branch time zone, prior-day open shift closes at checkout | `shifts.test.mjs` (7) |
| Duplicate / stray / missing punches, late after midnight, OT, month boundary | partial | working: duplicates refused, stale punches flagged `missing_punch` (never auto-closed), payroll approval needs explicit acknowledgement | `shifts.test.mjs` |
| Attendance corrections across midnight | defect (rejected out < in) | working | `shifts.test.mjs` › missing punch + correction |
| Schema migrations | ad-hoc `ALTER` on start | versioned `schema_migrations`, `VACUUM INTO` backup before migrating, restore drill | `migration.test.mjs` |
| Demo accounts / admin autofill | risk: demo logins possible on a production server; preview autofill in all builds | demo needs `ENABLE_DEMO_ACCOUNTS` **and** `HRMS_ISOLATED_DEMO` on production servers; autofill only in the browser-preview build | `security.test.mjs`, `browser.test.mjs` |
| Branch / employee scope, salary masking | untested | working | `security.test.mjs` |
| Session revocation, CSRF, logout | untested | working | `security.test.mjs` |
| Password recovery | untested; expiry ignored the app clock | working: no account enumeration, single use, 60 min expiry | `security.test.mjs` |
| Approval separation (leave, expense, payroll, salary payment) | untested | working | `security.test.mjs`, `load.test.mjs` |
| Audit history / tamper detection, backups restricted | untested | working | `security.test.mjs` |
| Payroll statutory values | hard-coded; no source, period or reviewer | effective-dated rules with jurisdiction, source and review record; unsupported state or month → **blocked (422)**; approval requires reviewed rules | `payroll.test.mjs` (I, J, API) |
| Payroll arithmetic (structure, PF, ESI, Odisha PT, FY25-26 TDS, marginal relief, proration, LOP, joiner, loan EMI) | untested | working against 10 hand-computed reference cases | `payroll.test.mjs` A–G |
| Gratuity | no ₹20 lakh ceiling | ceiling applied (rule value) | `payroll.test.mjs` H |
| F&F vs monthly payroll | **defect**: exit-month salary could be paid by both F&F and payroll | employee with an F&F that pays the month is left out of that payroll run | `payroll.test.mjs` › API |
| Locked payroll | locked against reprocess | also proven unchanged after a back-dated rule version | `payroll.test.mjs` › API |
| Payroll approval vs payment | separated | proven separated (approval leaves slips unpaid) | `workflow.test.mjs` |
| Candidate → employee | **missing** (hire was a status only) | working: idempotent conversion (retry/double click → one employee) | `workflow.test.mjs` |
| Payroll → accounting journal / ERP posting | **missing** | journal from stored payslips, must balance; idempotent posting outbox; ERP write adapter **blocked** (no authorised ERP write API) – mock only | `workflow.test.mjs` |
| Exit → access revocation | untested | working: clearance by owning departments, sessions revoked, sign-in refused | `workflow.test.mjs` |
| ERP master sync failure | untested | working: failure reported, masters unchanged | `load.test.mjs` |
| Concurrent approvals | untested | working: one approval wins, balance deducted once | `load.test.mjs` |
| Volume | untested | 1,500 employees × 31 days: payroll ≈1.0 s, employee list ≈22 ms, month attendance ≈55 ms (local) | `load.test.mjs` |
| Desktop + phone UI | untested | Chromium desktop (payroll/rules) and Pixel 7 (mobile app, no horizontal overflow) | `browser.test.mjs` |
| Onboarding, KYC, provisioning, probation, assets, gate pass, loans, expenses, F&F, helpdesk, tasks, leave | covered by the legacy API suite | unchanged, still passing | `tests/legacy` (126 checks) |
| Performance (goals, KPI templates, 360, appraisals, PIPs, promotions), training/courses, field/site visits, projects, contractors, vendor payments, tools lab, letters, announcements, celebrations, GPS | generic record engine (create/transition/approval) | unchanged | **untested** individually beyond engine-level checks |
| AI copilot / card OCR | optional (Gemini key) | unchanged; not called in tests | untested (no key used) |
| Device / biometric import | **missing** (kiosk punch only; kiosk duplicates are refused by the punch rules) | missing | — |
| LWF, arrears, old tax regime, investment declarations, Form 16 / ECR / challans | missing | missing (explicitly listed in README) | — |
| Background jobs | start-up housekeeping only (stale punches, demo reset); no scheduler | stale punches also flagged before every payroll | `shifts.test.mjs` |

Routes: 80+ REST endpoints in `server/routes.ts`, plus generic CRUD/transition endpoints for 45 record types (`shared/collections.ts`) and auth in `server/auth.ts`.
Roles: super_admin, hr, manager, finance, employee (permission matrix editable in Settings).

## 2. Changed files

Server: `server/attendance.ts` (new), `server/statutory.ts` (new), `server/journal.ts` (new), `server/clock.ts` (new), `shared/dates.ts` (new),
`server/db.ts`, `server/domain.ts`, `server/routes.ts`, `server/engine.ts`, `server/auth.ts`, `server/seed.ts`, `server/app.ts`, `server/util.ts`.
Client: `src/lib/api.ts`, `src/lib/format.ts`, `src/pages/Attendance.tsx`, `src/pages/Payroll.tsx`, `src/pages/Simple.tsx`, `src/mobile/MobileApp.tsx`.
Build/docs: `vite.artifact.config.ts`, `package.json`, `README.md`, this report.
Tests: `tests/*.test.mjs` (dates, shifts, migration, security, payroll, workflow, load, browser), `tests/helpers.mjs`, `tests/smtp-sink.mjs`, `tests/legacy/*`.

## 3. Test commands and results (local, 21 Dec 2026)

```
npm run typecheck                  # clean
npm test                           # build + 35 tests: 35 pass, 0 fail
bash tests/legacy/fresh-server.sh  # 126 passed, 0 failed
npm run build:vercel               # Vercel output ready (≈4.07 MB function)
```

## 4. Migration and rollback

Migrations run automatically at start, in order, each in a transaction, recorded in `schema_migrations`:
1 — attendance shift window / overtime columns, branch time zone · 2 — `statutory_rules` (seeded **unreviewed**) · 3 — `erp_postings`.

Before the first pending migration on a database that has employees, the server writes `backups/zkc_hrms_<time>_premigrate<N>.sqlite` (`VACUUM INTO`).
On Vercel the same happens inside the SQLite snapshot stored in Postgres (`hrms_backup` keeps backups).

**Before deploying:** take a manual backup (Settings → Backups), and restore it once on a disposable copy (the migration test does this drill).
**After deploying:** Finance or the Super Administrator must review the five statutory rules (Payroll → Statutory rules) before any payroll can be approved;
runs processed before the upgrade must be reprocessed.
**Rollback:** redeploy commit 9682401 and restore the `premigrate1` backup (Settings → Backups → Restore). The older code ignores the new tables and columns,
but restoring the pre-migration backup is the clean path. Data entered after the upgrade is lost by a restore, so export it first.

## 5. Remaining risks

- Statutory values are **unreviewed**. FY 2026-27 income tax applicability, Odisha PT schedule, ESI/PF ceilings and the 4.8-year gratuity threshold need a qualified reviewer.
- TDS is a simple annualised estimate on contractual gross (no YTD, declarations, perquisites, arrears, old regime, mid-year joiners' actual income).
- F&F final salary has no statutory deductions; LWF, arrears and incentives (other than approved allowances) are not modelled.
- Only professional tax for **Odisha** exists; branches in other states are blocked from payroll until a reviewed rule is added.
- No live ERP journal posting. The outbox stores journals as "ready"; connecting an ERP write API needs authorisation, credentials and a reconciliation design.
- Vercel runtime stores the whole SQLite file in Postgres under an advisory lock: fine at current scale, a write-throughput ceiling later.
- No scheduler: stale-punch flagging happens at start-up and before payroll, not nightly.
- Production evidence: none. Live site behaviour after this branch is unverified because nothing was deployed.

## 6. Prioritised backlog

1. Payroll reviewer signs off the five rules (or adds corrected versions with sources). Then run one parallel payroll against the current manual process for a month.
2. TDS: YTD-based projection, declarations/old regime, Form 16/24Q data; arrears with PF/ESI effect; LWF where applicable.
3. Statutory outputs: PF ECR, ESI return, PT challan files (export only; filing stays manual).
4. ERP journal posting adapter (once the ERP exposes an authorised write API): reuse the outbox key, add reconciliation and reversal journals.
5. Biometric/device import with event de-duplication (device id + timestamp unique key).
6. Scheduled jobs (nightly stale punches, probation/document reminders) with a run log.
7. Benchmark parity items (Keka / Darwinbox / Workday / SuccessFactors / ERPNext / Horilla): employee self-service investment proofs, salary revision workflow with
   effective dates, offer letter generation from the candidate, multi-state PT/LWF, compensation bands, workflow builder. Each item needs an acceptance test like the ones above.
8. Move the cloud runtime from whole-file snapshots to row-level Postgres storage when concurrency grows (structure change, needs evidence first).
