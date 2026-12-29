# INDOHRMS: Permission Matrix

Access is decided in three layers. All three are enforced on the server; the client only hides what the server would refuse anyway.

1. **Base access profile** (`users.role`, one per user): `super_admin` (Technical Administrator), `hr`, `manager`, `finance`, `employee`.
   - It drives the module/action matrix (view, create, edit, delete, approve, export), which can be edited in Settings → Role Permissions.
   - It also sets the branch scope: `super_admin` / `hr` / `finance` are company-wide; `manager` covers their own branch; `employee` covers self.
2. **Business roles** (`user_roles`, several per user; `shared/roles.ts`) add privacy capabilities.
3. **Employee privacy level** (`employees.privacy_level`) plus **individual grants** (`employee_access_grants`). These narrow every list and aggregate.

## Business roles
| Business role | Base profile required | Capabilities | Who may assign |
|---|---|---|---|
| Business Owner | super_admin | `owner` | Owner (after step-up). Bootstrap: `HRMS_OWNER_EMAILS`. |
| Authorized Director | super_admin | `owner` | Owner (after step-up) |
| Technical Administrator | super_admin | none (no private data) | Owner or Technical Administrator |
| Group HR Head / Company HR Manager / Branch HR Executive | hr | none | Owner or Technical Administrator |
| Department Head / Reporting Manager | manager | none | Owner or Technical Administrator |
| Payroll Officer / Accountant / Payment Executor | finance | none | Owner or Technical Administrator |
| Confidential Payroll Officer | finance | `conf_salary` | Owner (after step-up) |
| Asset Administrator / Recruitment Executive / Attendance Operator / Compliance Officer | hr | none | Owner or Technical Administrator |
| Auditor | finance | `audit_read` (reserved; not consulted yet) | Owner or Technical Administrator |
| Employee | employee | none | Owner or Technical Administrator |

**Rules for business roles:**
- Nobody can grant themselves a privileged role.
- The last Business Owner or Authorized Director cannot be removed.
- A business role must match the user's base profile.

## Privacy levels: who sees what
✔ = visible · Ø = absent (the API answers 404 / the row is not listed) · ▣ = row visible, amounts withheld

| Viewer | L1 profile | L1 salary | L2 profile | L2 salary | L3 profile | L3 salary | L4 profile | L4 salary |
|---|---|---|---|---|---|---|---|---|
| Business Owner / Authorized Director | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Technical Administrator (super_admin) | ✔ | ✔ | ✔ | ▣ | Ø | Ø | Ø | Ø |
| HR Manager | ✔ | ✔ | ✔ | ▣ | Ø (✔ with `profile` grant) | Ø (✔ with `salary` grant) | Ø | Ø |
| Finance / Payroll Officer / Accountant | ✔ | ✔ | ✔ | ▣ | Ø (grant) | Ø (grant) | Ø | Ø |
| Confidential Payroll Officer | ✔ | ✔ | ✔ | ✔ | Ø (grant) | Ø (grant) | Ø | Ø |
| Manager (own branch) | ✔ | masked* | ✔ | masked* | Ø (grant) | Ø | Ø | Ø |
| Employee (others) | directory names only | – | names only | – | Ø | Ø | Ø | Ø |
| The employee themself | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |

\* Managers never saw salaries (existing `redactEmployee` masking). That is unchanged.

**Grant rules:**
- Grants apply only to Level 2 (salary) and Level 3 (profile, salary, attendance, documents).
- Level 4 cannot be granted: change the level instead.
- Grants have an optional expiry (end of day, IST) and can be revoked.
- `attendance` and `documents` grants are stored but not consulted yet (see Remaining issues).

## Surfaces covered by the privacy filter
| Surface | Endpoint(s) | Enforcement |
|---|---|---|
| Directory, profile | `GET /employees`, `GET /employees/:id`, `PATCH /employees/:id` | `empScopeSql`, `canSeeEmployee` (404), `redactEmployee` salary mask; salary edit ignored when hidden |
| Drop-downs, org chart, avatars | `GET /employees/options` | `privacySql`; hidden managers blanked |
| Search | `GET /search` | `empScopeSql` |
| Attendance list/board, selfie review, kiosk | `/attendance`, `/attendance/board`, `/attendance/photo-review`, `/attendance/kiosk*` | `empScopeSql`; kiosk lookup 404 |
| Photos | `GET /photos/:id` | profile photo of a hidden employee is refused |
| GPS, lifecycle, analytics | `/gps/*`, `/lifecycle`, `/analytics` | `empScopeSql`; payroll analytics excludes hidden salaries |
| Payroll runs and register | `GET /payroll-runs`, `GET /payroll-runs/:id` | hidden rows dropped; L2 rows ▣; totals and counts recomputed |
| Payslips, payments | `GET /payslips/:id`, `POST /payslips/:id/pay` | 404 unless salary visible (own payslip always) |
| Reports and CSV exports | `GET /reports/:type` | filtered rows; L2 amounts shown as "Confidential"; scope statement on every report |
| Dashboards | `GET /dashboard` | counts via scope; salary commitment and unpaid totals exclude hidden salaries; scope statement |
| Dossier | `GET /employees/:id/dossier` | 404 if hidden; payslips only if salary visible |
| F&F | `POST /fnf/calculate` | refused if salary hidden |
| Celebrations | `GET /celebrations` | `privacySql` |
| Generic records (leave, expenses, loans, tickets …) | engine `GET/POST /<collection>` | records about hidden employees invisible; cannot be created for them |
| Notifications | `notifyApprovers` | recipients who cannot see the employee are skipped |
| Audit trail | `GET /audit-logs`, audit report, dossier audit | rows about hidden employees and all `OWNER_*` actions withheld from non-owners |
| Pending sign-ups | `GET /users/pending` | `privacySql` |

## Owner-only endpoints (`server/owner.ts`)
| Endpoint | Requires |
|---|---|
| `GET /owner/status` | any signed-in user (returns `owner: false` for others) |
| `POST /owner/step-up`, `POST /owner/step-down` | owner |
| `POST /owner/privacy/preview` | owner |
| `GET/POST /owner/employees`, `POST /owner/privacy/change`, `GET /owner/privacy/history`, `GET/POST /owner/grants`, `POST /owner/grants/:id/revoke`, `GET /owner/access-log` | owner + step-up (10 min) |
| `GET /owner/roles` | owner or Technical Administrator (hidden employees' accounts excluded) |
| `POST /owner/roles`, `POST /owner/roles/:id/revoke` | ordinary role: owner or Technical Administrator. Privileged role: owner + step-up. |

## Part 1 endpoints (talent lifecycle)
| Action | Super Admin | HR | Manager | Finance | Employee |
|---|---|---|---|---|---|
| Probation: view dashboard / lifecycle | ✔ | ✔ | own branch | — | self |
| Probation: assets, training, attendance evaluation | ✔ | ✔ | own branch (provisioning edit) | — | — |
| Probation: confirm / not confirm | ✔ | ✔ | — (recommend only) | — | — |
| Probation: extend | ✔ | ✔ | own branch | — | — |
| Probation: reopen a stage (reason required) | ✔ | ✔ | — | — | — |
| Probation: feedback | manager/HR form | HR form | manager form (reporting manager) | — | self form only; cannot see manager/HR feedback |
| Recruitment: view, move, interviews | ✔ | ✔ | own branch | — | — |
| Recruitment: offers, acceptance, hire | ✔ | ✔ | — | — | — |
| Recruitment: AI résumé parse | ✔ | ✔ | ✔ | — | — |
| Letters: create / edit drafts | ✔ | ✔ | — | — | — |
| Letters: approve (never own), issue, cancel; manage templates | ✔ | ✔ | — | — | — |
| Letters: salary token | only where salary is visible to the viewer (owner privacy honoured) |||||
| Dossier calendar and extra sections | ✔ | ✔ | own branch | ✔ (per module view) | self |
| Dossier Change Role | ✔ (opens User & Access) | — | — | — | — |

## Part 2 endpoints
| Action | Super Admin | HR | Manager | Finance | Employee |
|---|---|---|---|---|---|
| Third-party: companies, workers, attendance entry/correction | ✔ | ✔ | view, own branch | view | — |
| Third-party: approve attendance (never own entry/correction) | ✔ | ✔ | — | — | — |
| Third-party: payments create / submit / mark paid | ✔ | counts only, no amounts | — | ✔ | — |
| Third-party: approve payment (never own) | ✔ | — | — | ✔ | — |
| GPS: start/stop own session (consent + gate pass OUT or site visit) | ✔ | ✔ | ✔ | ✔ | ✔ |
| GPS: live map, routes, events of others | all | all | own branch / team | — (self only) | — (self only) |
| GPS: stop another person's session (reason required) | ✔ | ✔ | own branch | — | — |
| GPS: site geofences | ✔ | ✔ | own branch | — | — |
| GPS: retention settings, purge expired points | ✔ | — | — | — | — |
| Onboarding: overview, workflow, documents | ✔ | ✔ | view, own branch | — | self |
| Onboarding: registration (create employee) | ✔ | ✔ | — | — | — |
| Onboarding: verify documents, final review approve / return / reject | ✔ | ✔ (never self) | — | — | — |
| Onboarding: reopen a rejected onboarding | ✔ | — | — | — | — |
| Onboarding Document Rules: view | ✔ | ✔ | ✔ (read-only) | — | ✔ (read-only, what to upload) |
| Onboarding Document Rules: change / reset; checklist template | ✔ | ✔ | — | — | — |
| Joiner awaiting activation | — | — | — | — | own onboarding only (`onboarding` view/create, `provisioning` view); full access after approval |
| Tools Lab: inventory, custody, calibration, maintenance, audits | ✔ | view | lab in-charge, own branch | view (+ depreciation rate) | own tools, acknowledge handover, tool gate pass |
| Tools Lab: valuation | ✔ | ✔ | ✔ | ✔ | — |
