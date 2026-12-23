# INDO HRMS — feature audit against the benchmark products

Audited 23 Dec 2026 on branch `claude/enterprise-phase1` (from `main` 8919342). Statuses come from reading the code and from
the automated tests in `tests/`. Nothing below is a claim of statutory compliance or production readiness.

**Benchmarks** (functional reference only; no code or assets copied): K = Keka, D = Darwinbox, W = Workday, S = SAP SuccessFactors,
E = ERPNext + Frappe HR, H = Horilla. A letter means that product is a strong reference for the feature.

**Status**: WORKING (does its business job and has automated evidence) · PARTIALLY WORKING · MISSING · BROKEN · DISCONNECTED (exists but does
not feed the module it should) · DUPLICATED · UNTESTED (exists, no automated evidence) · BLOCKED (needs an outside decision, credential or service).

**Priority**: P0 urgent defect or legal/security risk · P1 core HR operation · P2 important · P3 later.

## Platform, security and roles

| Feature | Status (before → now) | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| Password hashing, sessions, refresh rotation, revocation, CSRF | WORKING | all | `server/auth.ts` | — | — | `security.test.mjs` |
| Password recovery | WORKING | all | `server/auth.ts` | — | — | `security.test.mjs` |
| Multi-factor authentication | MISSING | W S D | — | TOTP as an option for admins/HR/finance | P1 | — |
| Login history | PARTIALLY WORKING | all | `users.last_login`, audit log | full history screen per user | P2 | — |
| Roles | PARTIALLY WORKING | all | `shared/collections.ts` ROLES | 5 roles (super_admin, hr, manager, finance, employee); the 19 roles in the brief, custom roles, field-level permissions, delegation, substitutes, approval limits are missing | P1 | `security.test.mjs` |
| Module permission matrix (view/create/edit/delete/approve/export) | WORKING | all | `util.ts` loadMatrix, Settings → Permissions | page/field level missing | P2 | `security.test.mjs` |
| Branch / employee scope, salary masking | WORKING | all | `util.ts` empScopeSql, redactEmployee | — | — | `security.test.mjs` |
| Self-approval prevention | WORKING | all | engine `noSelf`, payroll, photo review | — | — | `security.test.mjs`, `photos.test.mjs` |
| Multi-company / tenant isolation | MISSING | W S E | branches carry a company name only | company entity, per-company data isolation | P2 | — |
| Audit trail (hash chained, tamper evident) | WORKING | all | `util.ts` audit | — | — | `security.test.mjs` |
| Versioned migrations + backup before migrate + restore | WORKING | E | `server/db.ts` (now 4 migrations) | — | — | `migration.test.mjs` |
| Demo access isolated from production | WORKING | — | `server/auth.ts` | — | — | `security.test.mjs`, `browser.test.mjs` |
| Persistence on Vercel | WORKING (single-writer) | — | `server/vercel.ts` SQLite snapshot in Postgres | every write rewrites the snapshot; a move to native Postgres tables is the long-term fix for concurrency | P2 | `load.test.mjs` (local) |
| Private file store for photos | MISSING → WORKING | — | `server/files.ts` (disk locally, `hrms_files` table on Vercel) | documents (KYC etc.) still stored the old way | P2 | `photos.test.mjs` |
| Workflow engine (transitions, roles, no-self, history) | PARTIALLY WORKING | D W E H | `server/engine.ts` | multi-level/parallel/amount-based routing, delegation, escalation, reminders, send-back | P1 | engine checks in legacy suite |
| Notifications (in-app) | WORKING | all | `notifyUser/notifyApprovers` | — | — | `photos.test.mjs` and others |
| Email (SMTP) | PARTIALLY WORKING | all | Settings → SMTP | used for password reset only | P2 | `security.test.mjs` |
| WhatsApp / push | MISSING / BLOCKED | K D | — | needs a WhatsApp Business account and approval | P3 | — |

## Employee master and photos (brief §5–6)

| Feature | Status (before → now) | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| Employee master, branch, department, designation, manager | WORKING | all | `Employees.tsx`, `/employees` | — | — | legacy suite |
| Digital dossier (lifecycle, documents, history) | PARTIALLY WORKING | D K | `Dossier.tsx`, `Lifecycle.tsx` | family/dependents, education, previous employment structured tables, disciplinary records | P2 | legacy suite |
| Bulk import with preview / duplicate detection | MISSING | K D E | — | CSV import with validation and preview | P1 | — |
| **Profile photo** (upload, camera front/rear, switch, preview, retake, crop, zoom, rotate, compress, replace, remove, orientation fix, thumbnail) | **MISSING → WORKING** | K D H | `src/components/Photo.tsx`, `server/photos.ts` | — | — | `photos.test.mjs`, `camera.test.mjs` (simulated camera) |
| Server validation of real image content, dimensions and size | MISSING → WORKING | — | `server/images.ts` | — | — | `photos.test.mjs` |
| Photo shown in header, directory, profile, org chart, attendance board, kiosk, review, mobile | MISSING → WORKING | — | `ui.tsx` Avatar + usages | ID card page does not exist yet | P2 | `camera.test.mjs` |
| QR ID card | MISSING | K D | — | printable ID card with photo and QR | P2 | — |
| KYC photos kept separate from directory photo | WORKING | — | lifecycle documents vs `photos` | — | — | — |

## Attendance and shifts (brief §7)

| Feature | Status (before → now) | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| Web / mobile punch, server time authoritative | WORKING | all | `server/attendance.ts` | — | — | `shifts.test.mjs` |
| GPS capture at punch, with accuracy | PARTIALLY → WORKING | K D H | PunchCard, `photos.ts` | geofence enforcement at punch is not applied (geofence exists for GPS tracking) | P1 | `photos.test.mjs` |
| **Attendance selfie** (punch in / out, live only, one-time capture token, separate in/out photos, server time, GPS, accuracy, branch, shift, review) | **MISSING → WORKING** | K D H | `server/photos.ts`, `CameraCapture` | break and field-visit selfies not yet | P0 | `photos.test.mjs`, `camera.test.mjs` |
| Selfie policy: disabled/optional/mandatory, per action, branch, employment category | MISSING → WORKING | K D | Attendance → Selfie Review (HR) | — | — | `photos.test.mjs` |
| Camera unavailable / permission denied → exception for review | MISSING → WORKING | — | `CameraCapture` onUnavailable | — | — | `photos.test.mjs`, `camera.test.mjs` (simulated denial) |
| Gallery uploads refused as live selfie; duplicate submission | MISSING → WORKING | — | `photos.ts` | — | — | `photos.test.mjs` |
| Manager selfie review (verify / reject with reason, scope, no self-review) | MISSING → WORKING | D | Attendance → Selfie Review | rejected selfie has no payroll effect yet (HR decides via correction) | P2 | both |
| Photo retention policy | MISSING → WORKING | — | `photoHousekeeping` | — | — | `photos.test.mjs` |
| Overnight shifts across midnight / month end | BROKEN (before Dec 21) → WORKING | K H | `server/attendance.ts` | — | — | `shifts.test.mjs` |
| Grace, late, half day, overtime, early leave | WORKING | all | `attendance.ts` | — | — | `shifts.test.mjs` |
| Missing punch + correction workflow | WORKING | all | attendance-corrections | — | — | `shifts.test.mjs` |
| Kiosk (front desk) | WORKING, now with selfie | H | `Attendance.tsx` Kiosk | — | — | legacy suite |
| Breaks, split / flexible / rotational shifts, rosters, shift swap | MISSING | K D H | — | break punches, roster planner, swap requests | P1 | — |
| Biometric device integration, QR attendance | MISSING / BLOCKED | K E H | — | needs device model and API access | P2 | — |
| Attendance locking per month | PARTIALLY WORKING | K | payroll lock | explicit attendance lock | P2 | — |
| Regularisation / WFH requests | PARTIALLY WORKING | K H | corrections | WFH / on-duty request types | P2 | — |

## Leave (brief §8)

| Feature | Status | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| CL / SL / EL / LOP, balances, approval, overlap check | WORKING | all | `domain.ts`, leave-requests | — | — | `load.test.mjs`, legacy |
| Leave ↔ attendance ↔ payroll (LOP) | WORKING | K E | `domain.ts` processPayroll | — | — | `payroll.test.mjs` |
| Maternity, paternity, comp-off, custom types, hourly/half-day leave | MISSING | K D H | fixed type list | configurable leave types | P1 | — |
| Accrual, carry-forward, sandwich rule, probation restriction, negative balance | MISSING | K D E | annual quota only | leave policy engine | P1 | — |
| Encashment | PARTIALLY WORKING | K E | F&F only | annual encashment | P2 | `payroll.test.mjs` |
| Team calendar | UNTESTED | H | Leave page | — | P3 | — |

## Payroll and finance (brief §9, §13)

| Feature | Status | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| Salary structure, PF, ESI, Odisha PT, TDS new regime, LOP, proration | WORKING (10 reference cases) | K E | `domain.ts`, `statutory.ts` | professional sign-off still required | P0 | `payroll.test.mjs` |
| Effective-dated statutory rules with source + review gate | WORKING | K | `statutory.ts` | — | — | `payroll.test.mjs` |
| Payroll stages | PARTIALLY WORKING | K | draft → approved → locked → paid | separate attendance/leave verification, exception review, HR/finance/final approval stages | P1 | `workflow.test.mjs` |
| Payslips, payment reference, journal, ERP posting outbox | WORKING (ERP write mock only) | E | `journal.ts` | real ERP write API (BLOCKED) | P2 | `workflow.test.mjs` |
| LWF, arrears, old regime, investment declarations, Form 16, ECR/challans | MISSING | K | — | each needs verified rules | P1 | — |
| Bank payment export | UNTESTED | K E | Payroll | bank-specific formats; transfers stay disabled | P2 | — |
| Expenses, loans/EMI, allowances, travel claims | WORKING | E | generic engine + payroll | expense policies/limits, cost centres, budgets, OCR receipts | P2 | legacy, `payroll.test.mjs` |
| F&F with gratuity ceiling, no double pay | WORKING | K E | `domain.ts` computeFnf | — | — | `payroll.test.mjs` |

## Talent, learning, operations (brief §10–17)

| Feature | Status | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| Job openings, candidate pipeline, candidate → employee (idempotent) | WORKING | D H | candidates, `/candidates/:id/convert` | requisitions with budget approval, careers portal, scorecards, offer letters | P2 | `workflow.test.mjs` |
| Onboarding (documents, BGV status, checklist, provisioning, probation) | WORKING | D H | `Lifecycle.tsx` | — | — | legacy suite |
| Empty pick-lists explain themselves, inline add | MISSING → WORKING (Dec 22) | — | `ResourceView.tsx` | — | — | `browser.test.mjs` |
| Goals, KPI templates, reviews, appraisals, 360, PIPs, promotions | UNTESTED | S D | generic engine | weighted scoring, calibration, nine-box, succession, increment → salary revision link (DISCONNECTED) | P2 | — |
| Courses, sessions, trainers | UNTESTED | S E | generic engine | lessons, quizzes, certificates, expiry, assignments | P2 | — |
| Assets, lab tools, calibration, maintenance | WORKING | E H | generic engine | warranty, QR labels, licences | P3 | legacy suite |
| Site visits, business cards, GPS tracking, tasks, projects, gate passes, contractors | UNTESTED / legacy | H | generic engine | visit selfies, timesheets | P2 | legacy suite (partial) |
| Announcements, celebrations, helpdesk tickets | WORKING (legacy) | D H | generic engine | surveys, policy acknowledgement tracking, SLA escalation | P3 | legacy suite |
| Exit: resignation → clearance → F&F → access revoked | WORKING | D K | resignations, F&F | experience/relieving letter automation check | P2 | `workflow.test.mjs` |

## AI, reporting, UI, mobile (brief §21–23, §25)

| Feature | Status | Bench | Location | Missing / required | Pri | Test |
|---|---|---|---|---|---|---|
| AI copilot, card OCR | UNTESTED / BLOCKED | D | `/ai/*` (Gemini key optional) | permission-aware answers need a review before enabling | P3 | — |
| Dashboards from database values | WORKING | all | `/dashboard`, `/analytics` | per-role dashboards for CEO/director | P2 | legacy |
| Reports + CSV export | PARTIALLY WORKING | all | `/reports/:type` | Excel/PDF, scheduled and custom reports | P2 | legacy |
| Global search, notifications, dark mode, responsive | WORKING | — | `Shell.tsx` | saved views, column customisation, bulk actions | P3 | `browser.test.mjs` |
| Mobile app (PWA) incl. selfie punch and photo | WORKING (simulated) | K D | `src/mobile` | offline queue; physical-device testing not done | P1 | `browser.test.mjs`, `camera.test.mjs` |
