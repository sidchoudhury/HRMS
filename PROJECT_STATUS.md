# INDO HRMS — project status

_Last updated 23 Dec 2026 · branch `claude/enterprise-phase1` · this file, `FEATURE_AUDIT.md`, `IMPLEMENTATION_PLAN.md`, `TEST_RESULTS.md`,
`REMAINING_TASKS.md` and `CHANGELOG.md` are the hand-over point if a session ends._

## Where things stand

| Phase (from the brief) | State |
|---|---|
| 1 Audit, inventory, backup, baseline tests | Done: `FEATURE_AUDIT.md`; earlier audit `docs/ENGINEERING-REPORT.md`; migrations back up before running |
| 2 Defects, auth, permissions, database | Date and overnight-shift defects fixed (Dec 21); security tests in place. **Open:** 19-role model, MFA, multi-company |
| 3 Employee master, photos, camera, attendance, GPS, shifts | **Photos and attendance selfies done in this branch.** Open: break/field selfies, rosters, geofence enforcement, bulk import, ID card |
| 4 Leave, payroll, statutory | Payroll reference cases + rule review gate done. Open: leave policy engine, LWF/arrears/old regime/Form 16, payroll stage split |
| 5 Recruitment, onboarding, lifecycle, exit | Candidate→employee and exit→revocation done. Open: requisitions, offers, careers portal |
| 6 Performance, learning, assets, expenses, projects, helpdesk | Exist on the generic engine; mostly untested individually |
| 7 Workflow engine, ERP, notifications | ERP master sync + journal outbox done; ERP write BLOCKED. Open: multi-level/parallel approvals, delegation, escalation |
| 8 AI, analytics, workforce planning | Not started in this programme |
| 9 Premium UI/UX, mobile | Empty-state work done (Dec 22). Open: saved views, bulk actions, offline mobile queue |
| 10 Regression, performance, docs, deployment prep | Ongoing: every change runs the full suite |

## This branch (not merged, not deployed)

Profile photographs and live attendance selfies, end to end: server image validation, private file storage outside the SQLite snapshot,
one-time capture tokens, configurable policy, camera-unavailable exception route, manager review, retention, and the camera, crop and
review screens on desktop, kiosk and mobile. See `CHANGELOG.md` and `TEST_RESULTS.md`.

## Deployment facts

- Live: Vercel project `hrms-vp3j` (team ZKC), auto-deploys from `main`. Addresses: hrms-vp3j.vercel.app, hrms-zkc.vercel.app.
- `hrms.zkcindia.com` is attached to the project but **not verified**: two DNS records still have to be added in Cloudflare (see REMAINING_TASKS).
- Migration 4 runs automatically on the first request after deployment, after an automatic backup.
