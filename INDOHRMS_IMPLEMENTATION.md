# INDOHRMS: Enterprise Upgrade Implementation Record

Branch: `claude/owner-privacy-phase2` (from `main` @ `47cf8ab`). **Not merged and not deployed**: production stays unchanged until the owner approves.

Status words used here: **WORKING** (implemented and covered by an automated test), **PARTIAL** (some of it works; the gap is stated), **MISSING** (not built), **NOT STARTED** (planned phase, no code yet).

---

## Phase 1: Audit, gap analysis and architecture assessment

### What was reviewed
- **Server:** `server/auth.ts`, `util.ts`, `routes.ts` (about 1,350 lines), `engine.ts`, `db.ts`, `domain.ts`, `attendance.ts`, `photos.ts`, `journal.ts`, `erp.ts`, `vercel.ts`.
- **Shared:** `shared/collections.ts` (45 collections and the permission matrix).
- **Client:** `src/App.tsx`, `src/nav.ts`, `src/lib/api.ts`, `src/lib/ctx.tsx`, `src/pages/*`, `src/mobile/*`.
- **Tests:** `tests/*` and `tests/legacy/*`.
- **Earlier documents:** `FEATURE_AUDIT.md` and `REMAINING_TASKS.md`.
- **Method:** every SQL statement that reads `employees`, `payslips` or `audit_logs` was listed (`grep "FROM employees|JOIN employees"`) and checked one by one for a privacy leak.

### Architecture as found
| Area | Finding |
|---|---|
| Stack | Express 5 + `node:sqlite`, React 19 / Vite / Tailwind. On Vercel the SQLite file is stored as a versioned gzipped snapshot in Postgres (`server/vercel.ts`). |
| Data access | Raw SQL in route handlers. A generic record engine (`records` table, JSON data) serves 45 collections. |
| Authorisation | 5 base roles (`super_admin`, `hr`, `manager`, `finance`, `employee`) and a module/action matrix (`v c e d a x`). Scope is branch-based (`empScopeSql`, `inEmpScope`). Bank, PAN and salary are masked for non-HR (`redactEmployee`). |
| Sessions | Bearer access token held in memory, refreshed through an HttpOnly rotating refresh cookie, with a CSRF header. |
| Audit | Hash-chained, append-only `audit_logs`. |
| Migrations | Versioned (1–4). A `VACUUM INTO` backup is taken before migrating. |

### Gap analysis against the upgrade brief
| Brief area | Before this branch | Gap |
|---|---|---|
| Owner identity separate from technical admin | MISSING: `super_admin` was all-powerful | Phase 2: **now WORKING** |
| Configurable roles (18), several per user | MISSING: 5 fixed roles, one per user | Phase 2: catalogue plus multiple business roles **WORKING**. Branch-, department- and field-level scoping per business role: **PARTIAL** (see remaining issues). |
| Privacy levels L1–L4, vault, grants, access history | MISSING | Phase 2: **now WORKING** (server-enforced) |
| Owner re-authentication for sensitive actions | MISSING (no MFA, no step-up) | Phase 2: password step-up **WORKING**. TOTP MFA is **MISSING**. |
| Four interfaces `/owner` `/hr` `/manager` `/employee` + `/m` | `/m` and the per-role dashboards existed | `/owner` added. `/hr`, `/manager` and `/employee` added as short aliases of the existing dashboards. Separate interface shells are **NOT STARTED**. |
| 39-module navigation, permission-filtered | 39 modules, filtered by matrix | Owner Console added (40 items). Already permission-filtered. |
| Salary structure master (effective-dated components, formulas) | One `monthly_gross` figure plus a statutory engine | **NOT STARTED** (Phase 3) |
| Owner salary models A/B/C, confidential components | MISSING | L2/L4 visibility done. Component-level confidentiality is **NOT STARTED**. |
| Payroll workflow, 12 statuses | draft → approved → paid | **NOT STARTED** (Phase 4) |
| Payment management: UTR, proof, reconciliation | UTR/reference recorded per payslip. No proof upload, no reconciliation. | **NOT STARTED** (Phase 5). Transfers stay disabled. |
| Salary revision and arrears | MISSING | **NOT STARTED** |
| Field-level permission centre | MISSING (fixed masking) | **PARTIAL**: salary masking now follows privacy level. A configurable field matrix is **NOT STARTED**. |
| Document privacy / IndoDocs folders | KYC documents limited to HR | **NOT STARTED** |
| IndoAssets inside HRMS | Generic asset register | **NOT STARTED** (lifecycle, categories) |
| Exit clearance → IndoTask tasks | Exit workflow exists, no IndoTask | **NOT STARTED**. Contract only (see `INDOHRMS_INTEGRATIONS.md`). |
| Integrations (IndoOwner, Accounts, Task, Gate, ERP, CRM, Sourcing, Trade) | ERP master-data pull and a journal outbox (mock writer) | Contracts documented. No new adapters yet. **Nothing claimed live.** |
| Dynamic approval rules | Fixed transitions per collection | **NOT STARTED** |
| i18n (English/Hindi/Odia), DD/MM/YYYY, IST, April–March FY | English only. Dates shown en-IN (DD Mon YYYY). IST throughout. FY used in TDS. | Hindi/Odia **MISSING** |
| Session restoration / login redirects | See below | Two real defects found and fixed |

### Session restoration and "unexpected login redirect" check
| Finding | Cause | Fix | Test |
|---|---|---|---|
| A user with two tabs (or a reload racing a refresh) was sometimes signed out | Both tabs refresh with the same cookie. The loser received 401 **and a cleared cookie**, which deleted the new cookie the winner had just set. | Within 30 seconds of a rotation the server answers **409 without touching the cookie**. The client retries with the cookie the browser now holds. Logout, password change and theft detection now also expire the token, so they still return 401. | `privacy.test.mjs` "session restore", `security.test.mjs` |
| Signed out on a slow cold start / flaky network | The client treated any refresh failure (network error, 5xx) as "signed out" and redirected to `/login`. | Only 401/403 sign the user out. Network errors and 5xx are retried 3 times with back-off. | Not covered by an automated test yet (code change in `src/lib/api.ts`) |
| After signing in again the user lost their page | `Login` always went to the role home, ignoring `state.from`. | Returns to the page the user was on. | Not covered by an automated test yet |
| Page reload on `/owner` | — | Session restored, stayed on `/owner` (Playwright run). | Recorded in `INDOHRMS_TEST_RESULTS.md` |

### Privacy leaks found in the audit (all fixed in Phase 2)
Before this branch, every one of these surfaces showed every employee to any user whose role could open it:
- `/employees/options`: every drop-down, the org chart and Avatar lookups.
- The employee directory, search, attendance list and board, GPS, analytics, reports and CSV exports.
- Payroll registers and run totals, payslips, the finance dashboard's salary commitment, dossier payslips and F&F.
- Celebrations, the audit trail, the pending-user list, approver notifications, generic records (leave, expenses …), the kiosk lookup, profile photos and selfie review.
- Employee-code gaps.

---

## Phase 2: Owner identity, employee privacy and permissions

### Implemented
1. **Owner identity**
   - Owner authority comes from the business roles `business_owner` / `authorized_director` in the new `user_roles` table, never from `super_admin`.
   - The technical administrator keeps system configuration but loses access to L3/L4 employees, L2 salaries, the vault and owner audit entries.
   - **Bootstrap:** the hosting variable `HRMS_OWNER_EMAILS` (comma-separated). It only adds the role and never removes one. No email or password is stored in code.
2. **Business roles:** the catalogue of 18 roles in `shared/roles.ts`. Each role has a base access profile and capabilities (`owner`, `conf_salary`, `audit_read`).
   - A user can hold several roles.
   - Privileged roles (Business Owner, Authorized Director, Confidential Payroll Officer) can be assigned or revoked only by an owner after step-up, and never to oneself.
   - The last owner cannot be removed.
3. **Owner step-up:** `POST /owner/step-up` re-checks the password and opens a 10-minute window.
   - 5 failures in 15 minutes lock it.
   - Vault reads, private creation, classification changes, grants, history and privileged roles return **428** until confirmed.
4. **Privacy levels** (`employees.privacy_level`, default 1):
   - **L1 Regular:** unchanged behaviour.
   - **L2 Confidential Salary:** identity visible; amounts withheld (employee record, payroll register rows, payslips, totals, dashboards, reports, F&F, dossier) unless owner, Confidential Payroll Officer or a salary grant.
   - **L3 Restricted:** invisible unless owner or a `profile` grant. Salary needs a separate `salary` grant.
   - **L4 Owner Private:** owner only. It cannot be granted.
   - **Hidden employees look missing:** the API returns 404, not 403.
5. **One enforcement point:** `server/privacy.ts`.
   - `privacyCtx(u)` is computed once per request.
   - It is applied inside `empScopeSql` / `inEmpScope` / `scopedEmployee`, so every existing branch-scoped query inherits it.
   - Explicit filters were added where queries were unscoped: options, celebrations, pending users, payroll runs, payslips, the payroll report, dashboard aggregates, analytics payroll, the audit trail, notifications, kiosk, photos and engine records.
6. **Aggregates:**
   - Payroll run totals and counts are recomputed over the payslips the user may see, with `confidential_excluded` and a scope statement.
   - Dashboard salary commitment and unpaid totals exclude hidden salaries.
   - Every report (JSON and CSV) carries the **reporting-scope statement**.
7. **Official records kept:**
   - Payroll still computes every employee, L4 included.
   - The journal stays complete (official books).
   - Self-service always works: own record, payslips, leave and mobile punch.
8. **Classification changes:**
   - `POST /owner/privacy/preview` shows the **impact preview**: who loses or gains profile and salary visibility, by role; pending requests; direct reports; warnings.
   - `POST /owner/privacy/change` requires a reason, `confirm: true` and step-up. It updates the same row (no duplicate) and writes `privacy_changes` plus the audit entry `OWNER_PRIVACY_CHANGED`.
   - Privacy cannot be changed through the ordinary employee form.
9. **Private employee creation:** `POST /owner/employees` creates the employee at L2/L3/L4 **inside the same transaction**, so it is never briefly L1.
   - It stores app access (self-service, mobile, attendance mode, salary mode A/B/C).
   - L3/L4 use a separate `PRV###` code series.
10. **Individual grants:** `employee_access_grants` (scope `profile` / `salary` / `attendance` / `documents`), with optional expiry (end of day, IST), a reason, and revocation by an owner. Every change is audited.
11. **Access history:** `sensitive_access_log` records views of L2+ records, payslips and dossiers (allowed and denied) and owner step-ups. Shown in the Owner Console.
12. **Safety for HR edits:** a user who cannot see a salary cannot change it. A blank or masked value is ignored, never saved as 0.
13. **UI:**
    - Owner Console (`/owner`): Private Vault, Add Private Employee, Change Classification (with preview), Access Grants, Business Roles, Access History, plus a step-up password modal.
    - The Employees page shows "Confidential" and locks the salary field for L2.
    - The nav shows the Owner Console only to owners.

### Files
- **New:** `shared/roles.ts`, `server/privacy.ts`, `server/owner.ts`, `src/pages/Owner.tsx`, `scripts/migration-dryrun.ts`, `tests/privacy.test.mjs`, and the five `INDOHRMS_*.md` documents.
- **Changed:**
  - **Server:** `server/db.ts` (migration 5 with `down`), `util.ts`, `routes.ts`, `engine.ts`, `auth.ts`, `photos.ts`, `attendance.ts`, `app.ts`, `seed.ts`.
  - **Shared:** `shared/collections.ts` (role label only).
  - **Client:** `src/lib/api.ts`, `src/lib/ctx.tsx`, `src/pages/Login.tsx`, `src/pages/Employees.tsx`, `src/nav.ts`, `src/App.tsx`.
  - **Build and tests:** `package.json` (`migrate:dry-run` script), `tests/migration.test.mjs`.

### Database changes
Migration 5 is additive and reversible; see `INDOHRMS_DATABASE_MIGRATION.md`. All existing employees start at L1, so **nothing changes for anyone until the owner classifies an employee**.

### Permissions
See `INDOHRMS_PERMISSION_MATRIX.md`.

### Tests and results
See `INDOHRMS_TEST_RESULTS.md`.
- `npm test`: **56/56 pass**, including the 7 new privacy tests.
- Legacy suite: 119/126. The 7 leave failures are pre-existing and date-dependent; the same 7 fail on unmodified `main` on 28 Dec.

### Remaining issues (Phase 2)
| Issue | Impact | Plan |
|---|---|---|
| Business roles add privacy capabilities, but module access still follows the base profile matrix | e.g. an Accountant has the full Finance matrix | Per-business-role matrix and branch/department scope (Phase 2b) |
| Payroll final approval is still `super_admin` | The technical admin can approve payroll totals (amounts of L2–L4 are hidden from them) | "Pending Owner Approval" stage in Phase 4 |
| The payroll journal shows ledger totals that include confidential pay | Finance can infer the total confidential pay of a period, not any individual's | Deliberate (complete official books). The owner can decide to restrict the journal to owner + Accountant. |
| Records that *mention* a hidden employee in free text or a `ref` field (e.g. a task assigned by a private employee) | Possible name disclosure in rare records | Field-level scrubbing in the engine serialiser (Phase 2b) |
| Kiosk cannot punch L3/L4 employees unless the operator is an owner | By design | Attendance mode "mobile app" or "recorded by owner" |
| Email uniqueness check tells HR "email already exists" for a hidden employee's email | Reveals that the email is in use, nothing else | Needed to prevent duplicate employees (non-negotiable #5) |
| Grants by scope `attendance` / `documents` are stored but not yet consulted (profile + salary are) | Over-restrictive, not a leak | Wire into attendance/document endpoints with Phase 6 |
| No TOTP MFA | Step-up is password-only | Phase 9 (security) |

### Dependencies
None external. `HRMS_OWNER_EMAILS` must be set in the hosting environment by whoever controls it before the owner can use the console.

### Rollback
- **Code:** do not merge, or revert the merge commit.
- **Data:** run the `down` SQL of migration 5 (tested by `npm run migrate:dry-run`), or restore the automatic `premigrate5` backup.
- Removing migration 5 deletes classifications, grants and access history. Employee, payroll and attendance rows are untouched.

---

## Next phases (from the brief), in order
| Phase | Scope | Status |
|---|---|---|
| 2b | Per-business-role module matrix; branch/department/employee scope per role; field-level permission centre; engine field scrubbing | NOT STARTED |
| 3 | Salary structure master: effective-dated components, fixed/percentage/validated formula (safe expression parser, no code execution), exact decimal arithmetic, confidential components; salary models A/B/C | NOT STARTED |
| 4 | Payroll workflow, 12 statuses, owner approval stage, reversal without deletion; salary revision and arrears | NOT STARTED |
| 5 | Payment management: UTR/evidence, Proof Pending, independent reconciliation, no transfers, no banking credentials | NOT STARTED |
| 6 | Document privacy and IndoDocs folder contract; attendance/documents grants | NOT STARTED |
| 7 | IndoAssets lifecycle inside HRMS; disputed losses never auto-deducted | NOT STARTED |
| 8 | Exit clearance → IndoTask contract and test adapter | NOT STARTED |
| 9 | Security: TOTP MFA for owner/HR/finance, login history | NOT STARTED |
| 10 | Integration contracts and test adapters (no live claims) | Contracts drafted (`INDOHRMS_INTEGRATIONS.md`) |
| 11 | Reports, dynamic approval rules | NOT STARTED |
| 12 | ESS/mobile parity, i18n (Hindi, Odia) | NOT STARTED |

---

## Part 1 (Ultimate Enterprise Master Implementation): Talent lifecycle

Branch `claude/part1-talent-lifecycle` (from `main` @ `af7fb8e`). **Not merged and not deployed.** **No database migration**: new state lives in existing JSON columns (`lifecycle.extras`, `records.data`) and two new settings keys (`letter_templates`, `letter_template_history`). No table or row is dropped or rewritten.

| Module | Status | Where |
|---|---|---|
| Provisioning & Probation: dashboard (4 cards, filters, table) and 6-stage lifecycle (started → provisioning/assets → LMS training → attendance evaluation → feedback → final review), stage locking, reopen with reason, asset tag/ref/status/issue date, employee re-acknowledgement after changes, histories | **WORKING** | `server/probation.ts`, `src/pages/Probation.tsx`, `tests/probation.test.mjs` |
| Recruitment ATS: 5 cards, Kanban with drag and drop (and a keyboard/select alternative), stage history and permissions, table view, candidate profile, résumé upload, interviews, job openings with skills/vacancies/applications, skill match, offers with acceptance/decline, hire → one employee (idempotent) | **WORKING** | `server/recruitment.ts`, `src/pages/Recruitment.tsx`, `tests/recruitment.test.mjs` |
| AI résumé parsing | **PARTIAL**: implemented through the server-side Gemini key; without `GEMINI_API_KEY` it answers 503 and says so. Extracted fields fill the form only; HR verifies and saves. Not tested against the live model. | `POST /recruitment/parse-cv` |
| HR Letters: All / My / Needs Action, 6 standard templates + custom templates (HR and Super Administrator, versioned), token editor with chips, live letterhead preview, unique references, draft → approval (never by the author) → issue → cancel, digital seal (integrity code), A4 PDF download, print | **WORKING** | `server/letters.ts`, `server/pdf.ts`, `shared/letters.ts`, `src/pages/Letters.tsx`, `tests/letters.test.mjs` |
| 360° Dossier: 8 tabs (Overview, Employment, Bank & Statutory, Attendance Calendar, Payroll & Slips, Tasks & Projects, Performance, Training & LMS); calendar with prev/next/today, legend, CSV export, print, shift/hours/leave/corrections/gate-pass summaries; Change Role (Super Administrator only, opens User & Access where role changes are audited) | **WORKING** | `server/dossier.ts`, `src/pages/Dossier.tsx`, `tests/dossier.test.mjs` |

Notes and limits:
- Probations decided before stage tracking show their earlier stages as completed, labelled "Before stage tracking". No stage record is invented for them.
- The digital seal is a SHA-256 integrity code over the issued text, reference and date, shown on the letter and checked by `GET /letters/:id/verify`. It is not a certificate-based digital signature.
- Letters made before templates keep their original on-screen layout. Their PDF uses the standard template for that letter type.
- PDF text uses the standard Helvetica font: "₹" prints as "Rs." and characters outside Latin-1 print as "?".
- Employees have no HR Letters module access (unchanged). They see their own issued letters in the 360° Dossier.
- Earlier screens are kept: the generic candidate, job-opening and letter APIs still work, and existing letters, candidates and lifecycles still display.
