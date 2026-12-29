# INDOHRMS: Test Results

- **Branch:** `claude/owner-privacy-phase2`
- **Environment:** isolated test servers with throw-away SQLite databases, the test clock and synthetic accounts.
- **Not touched:** no production data, credentials, payments, emails or deployments.
- **Run on:** 28 Dec 2026.

## Summary
| Check | Result |
|---|---|
| `npx tsc --noEmit` | clean |
| `npm test` (build + 15 test files) | **56 / 56 pass**: 49 existing tests plus 7 new privacy tests |
| `tests/privacy.test.mjs` | **7 / 7 pass** |
| Legacy suite `tests/legacy/fresh-server.sh` | 119 / 126. The 7 failures are leave tests that use the real date; on 28 Dec a "few days ahead" leave crosses the year boundary. **The same 7 fail on unmodified `main`**, so they predate this branch. |
| `npm run build:vercel` | OK (function 4128 KB) |
| `npm run migrate:dry-run` on a synthetic v4 database | passed; source checksum unchanged |
| Browser run (Playwright, Chromium) | Owner Console vault, step-up modal and classification preview render. A reload on `/owner` keeps the session. The HR directory does not show the L4 employee and shows "Confidential" for the L2 salary. |

## Synthetic accounts used (`tests/privacy.test.mjs`)
| Account | How it is made |
|---|---|
| Business Owner | super_admin profile + `business_owner` via `HRMS_OWNER_EMAILS` (synthetic `@example.test` address) |
| Technical Administrator | demo `admin` (super_admin, no business role) |
| HR Manager | demo `hr` |
| Branch Manager | demo `manager` |
| Accountant | new finance user + `accountant` + `payment_executor` roles (multiple roles) |
| Confidential Payroll Officer | new finance user + `confidential_payroll_officer` (assigned by the owner after step-up) |
| Regular Employee | demo `employee` |
| Confidential Salary Employee | created by HR, reclassified to L2 by the owner |
| Restricted Employee | created by HR, reclassified to L3, profile grant to HR, later revoked |
| Owner Private Employee | created in the vault at L4, with a self-service login |

## Privacy assertions (all pass)
1. **Owner identity**
   - Owner identity comes from the business role. The technical administrator gets 403 on step-up and on the vault.
   - The vault returns 428 until step-up; a wrong password gets 400.
   - The technical administrator cannot grant `business_owner` or `confidential_payroll_officer`; the owner can.
   - Roles must match the base profile, and a user can hold several roles.
2. **Classification**
   - The L4 employee is created directly in the vault, with code `PRV001` (separate series).
   - L2 and L3 are reached by reclassification. The preview lists salary-visibility losses; confirmation and a reason are required; HR is refused.
   - **Exactly 3 new employee rows; no duplicate emails.**
   - The classification history has 2 entries.
   - The ordinary employee form cannot change the privacy level.
3. **Visibility for the Technical Administrator, HR, Manager, Finance, Accountant and Employee**
   - The L4 employee is absent from the directory, drop-downs, search and celebrations; `GET /employees/:L4` returns 404 (403 for employees, who cannot open any other record).
   - L3 is visible only to HR while the grant is active, and vanishes after revocation.
   - L2 identity is visible with the salary withheld (`salary_restricted`).
   - The Confidential Payroll Officer sees the L2 salary but never L4; the owner sees everything.
   - HR saving the L2 form with salary 0 leaves the salary unchanged.
   - Reports and the CSV export exclude L4 and carry the reporting-scope statement.
4. **L4 self-service**
   - The L4 employee can open their own record, see today's attendance, punch in on mobile and apply for leave.
   - HR, the manager and the technical administrator see no L4 entry in the attendance board or list, the leave list, notifications or the dashboard; the owner sees the leave request.
   - The technical administrator's audit trail contains no `OWNER_*` actions and no L4 references; the owner's does.
5. **Payroll**
   - The run includes the L4 payslip (owner view).
   - The finance register excludes L3/L4 and shows the L2 row with amounts withheld.
   - Run totals equal the sum of the visible payslips; the owner's totals are larger.
   - The Confidential Payroll Officer sees L2 amounts but not L4.
   - Finance gets 404 on the L4 and L2 payslips.
   - The payroll report shows "Confidential" and no L4.
   - **The finance dashboard's salary commitment is exactly 91,000 + 77,000 + 55,000 lower than the owner's (L4 + L2 + L3).**
   - The access log records the denied attempts.
6. **Reclassification back to L1:** returns the employee to HR visibility with 2 history entries; the owner cannot reclassify themself.
7. **Session restore**
   - A parallel refresh with a just-rotated cookie gets **409 with no Set-Cookie** (the new cookie survives).
   - A retry with the current cookie gets 200; after logout the cookie gets 401.

## Migration dry run (synthetic v4 database)
```
Applied versions: [1, 2, 3, 4]  Pending: [5]
  ✔ 5: owner identity, business roles, employee privacy levels, individual access grants and access history
  ✔ all 23 existing tables unchanged (employees 6 → 6, records 32 → 32, users 6 → 6, …)
  + new tables: employee_access_grants, owner_stepups, privacy_changes, sensitive_access_log, user_roles
  Employees by privacy level after migration: L1=6
  ✔ 5 reversed; every table's rows and columns restored
Dry run passed. The source database was not modified.   (md5 identical before/after)
```

## Not yet tested
- **Physical phones:** Android/iOS mobile punch for an L4 employee. Simulated in Chromium only.
- **Postgres snapshot runtime:** migration 5 on the Vercel runtime. The SQLite path is tested, the Postgres snapshot path is not.
- **Client refresh retry:** the client-side retry on 409 / 5xx / network error (`src/lib/api.ts`). The server side is tested.
- **Login return-to-page:** returning to the original page after re-login.
- **Load test** with many privacy-classified employees. `privacyCtx` reads all L2+ employees once per request, which is fine for hundreds but is not measured.

## Part 1: talent lifecycle (branch `claude/part1-talent-lifecycle`)
- `npx tsc --noEmit`: clean.
- `npm test`: **89 / 89 pass** (85 earlier + 4 new: `probation`, `recruitment`, `letters`, `dossier`). The earlier `workflow` candidate → hire → convert test is unchanged and passes.
- `npm run build:vercel`: builds.
- Browser (Chromium, local server, synthetic demo data): probation dashboard and lifecycle; Kanban drag from Applied to Screening (saved and toasted); candidate profile; job openings; letter editor live preview, draft, templates; all 8 dossier tabs and calendar month navigation; the employee's own dossier and probation. No page errors. The only console errors were the 401 from the session probe on the login page.
- Issued letter PDF rendered with `pdftoppm`: A4, letterhead, reference, seal and acceptance line.
- Not tested: the AI résumé parser against the live Gemini model (no key in tests); the Postgres snapshot runtime with these routes; physical phones.

## Part 2: third-party workforce, GPS, onboarding, tools lab (branch `claude/part2-workforce-gps-onboarding-tools`)
- `npx tsc --noEmit`: clean.
- `npm test`: **96 / 96 pass** (89 from Part 1 + 7 new: `third-party`, `gps`, `tools-lab`, 3 in `onboarding`, 1 onboarding browser test). `tests/migration.test.mjs` now upgrades a previous-version database through migrations 1–11 with payslip totals unchanged.
- `npm run build:vercel`: builds.
- Migration dry run on a synthetic version-7 database: passed (see `INDOHRMS_DATABASE_MIGRATION.md`).
- What the new tests prove (synthetic data only):
  - **Third-party:** company/worker uniqueness; workers never become employees or users and never appear in a processed payroll run; attendance correction keeps before/after history and needs re-approval; nobody approves their own entry or payment; Paid needs date, method and reference; duplicate live payment refused; HR sees no amounts; managers read-only in their branch; employees 403.
  - **GPS:** no consent or no OUT gate pass → refused (pending and approved passes too); ping without a session refused; distance only from recorded points; ENTER/EXIT across two site geofences; auto-stop on return and punch-out; owner and manager stop; finance, another branch's manager and another employee cannot see a route; retention.
  - **Onboarding:** rules default 3/4, change, survive restart, reset, audit, HR/admin only; Stage 03 blocked until mandatory documents are uploaded and unblocked when a rule is made optional; final review blocked until all 13 checks pass; self-approval refused; submit twice → one employee; duplicate PAN/phone refused; joiner restricted to onboarding before approval; **payroll run returns 201 and lists the joiner as awaiting onboarding**; approval activates; re-upload archives the earlier version; reject needs remarks; only the Super Admin reopens; the legacy complete-onboarding endpoint runs the same checks.
  - **Tools lab:** no duplicate tool ID/serial; an existing asset is linked, not duplicated; issue refused for overdue/failed calibration; only the custodian acknowledges; single active custody; gate pass only for tools in the requester's custody and on one open pass; certificate stored privately and downloads audited; depreciation only after a rate is set; employee sees own tools only.
  - **Onboarding browser test (Chromium):** seven tabs, rules modal 3/4, wizard blocks an empty step, four steps filled, draft saved, salary recalculated, employee created with an EMP code, Stage 03 shows the missing mandatory documents and keeps the button disabled, Aadhaar uploaded through the UI, induction/checklist/final review render with approval disabled, Settings → Onboarding Document Rules saves 4 mandatory and resets to 3. No page errors.
- Browser smoke (merged build) as Super Admin, HR, Manager and Employee: Third-Party (8 tabs), GPS (5), Tools Lab (5), Onboarding (7), Settings (7), Gate Pass, Provisioning, Payroll; every tab clicked; no page errors and no 5xx responses. Map tiles are blocked by this sandbox's network (expected).
- Not tested: background GPS (not possible in a browser); camera capture on a physical phone; the Postgres snapshot runtime with migrations 8–11 (needs approval); live data.
