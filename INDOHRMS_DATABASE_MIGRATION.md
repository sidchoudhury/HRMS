# INDOHRMS: Database Migration Record

## Live migration record
- **Approved by the owner on 28 Dec 2026.**
- **Applied at 13:35:02 UTC** on the shared Neon database. It ran from the preview deployment of this branch (`dpl_HHzDJ5X5EBKtxUBoAdnZx8SEDBV6`).
- **Backup:** taken immediately before the migration, as `zkc_hrms_2026-12-28T13-35-02_premigrate5.sqlite` (Settings → Backups).
- **Log line:** `[migrate] Applied 5: owner identity, business roles, …`.
- **Checks afterwards:**
  - No errors or fatal entries in the project's runtime logs.
  - The production site, still on `main` code, answers normally.
  - Old code ignores the new tables. Employees it inserts get `privacy_level` 1 by default.
- **Not merged to `main` and not deployed to production yet.**

## ⚠ Preview deployments share the production database
- **Finding (28 Dec 2026):** on Vercel project `hrms-vp3j`, `DATABASE_URL` and every other Postgres variable target both **production and preview**.
- **Risk:** any pushed branch gets a preview deployment, and its first request runs pending migrations against the **live** database.
- **Decision:** the branch was held until the owner approved the live migration (option 3 below). It was then pushed and migrated.
- **Before pushing, choose one:**
  1. Give previews their own database: a Neon branch, with the preview-target variables pointing at it.
  2. Turn off automatic preview deployments for this project.
  3. Explicitly approve migration 5 on live data. It is additive, and a `premigrate5` backup is taken automatically.

## Migration 7: User & Access Management
- **Additive only:**
  - New table `user_access` (user_id, branch_ids JSON or null, front_desk flag, front_desk_branches JSON, updated_by, updated_at). It is empty after migrating.
  - `custom_roles` gains `active` (default 1, so every existing role stays active), `updated_at` and `updated_by`.
- **No access changes:** there are no rows in `user_access`, so everyone keeps their legacy access (profile, business roles, own-branch rules), and nobody is a Front Desk operator until an administrator opts them in. No user, password, role or assignment is changed.
- **Behaviour change without a data change:** accounts already marked `must_change = 1` (temporary passwords) must now change it before any other API works. Sign-in, change-password, profile and sign-out still work.
- **Rollback:** `down` drops `user_access`, drops the three new `custom_roles` columns, and removes the `schema_migrations` row for 7.
- **Backup:** runs after the automatic `premigrate7` backup.

## Migration 6: custom roles (Create New Role)
- **Additive only:** one new table, `custom_roles` (key, name, normalised unique name, description, allowed permissions as JSON, creator, time).
- **No access changes:** no existing table or row is changed, and nobody is assigned a role.
- **Rollback:** `down` drops the table and removes the `schema_migrations` row for 6.
- **Backup:** like every migration, it runs after the automatic `premigrate6` backup.

## Migration 5: owner identity, business roles, privacy levels, grants, access history
**Additive only:** no existing column changes, no rows are rewritten or deleted.

| Object | Change |
|---|---|
| `employees.privacy_level` | new INTEGER NOT NULL DEFAULT 1, CHECK 1–4. **Every existing employee becomes Level 1, so behaviour is unchanged.** |
| `employees.app_access` | new TEXT (JSON: self-service, mobile, attendance mode, salary mode) |
| `employees_privacy` | partial index on `privacy_level > 1` |
| `user_roles` | new: business roles, several per user, soft-revoked (`revoked_at`) |
| `employee_access_grants` | new: per-employee grants with scope, reason, expiry, revocation |
| `privacy_changes` | new: classification history (from, to, reason, impact summary, who, when) |
| `owner_stepups` | new: owner re-authentication window |
| `sensitive_access_log` | new: access history for privacy-classified records |

## Dry run (required before approving a live migration)
```bash
npm run migrate:dry-run -- path/to/zkc_hrms.sqlite
```
The script:
1. Copies the database to a temporary file. The source is opened read-only.
2. Applies the pending migrations to the copy.
3. Checks that every existing table keeps its row count and reports the employees by privacy level.
4. Runs the `down` SQL and checks that every table's rows and columns are restored.
5. Deletes the copy.

For the Vercel runtime, download the current snapshot first (Settings → Backups), then run the script on that file.

**Result on a synthetic version-4 database (28 Dec 2026):**
- All 23 existing tables were unchanged (employees 6 → 6, records 32 → 32, …).
- 5 new tables were created; all employees were at L1.
- Rollback restored every table's row and column count.
- The source file's checksum was identical before and after.
- Full output is in `INDOHRMS_TEST_RESULTS.md`.

## Rollback
**Option A: reverse migration 5.** This is the `down` SQL in `server/db.ts`:
```sql
DROP TABLE IF EXISTS sensitive_access_log; DROP TABLE IF EXISTS owner_stepups; DROP TABLE IF EXISTS privacy_changes;
DROP TABLE IF EXISTS employee_access_grants; DROP TABLE IF EXISTS user_roles;
DROP INDEX IF EXISTS employees_privacy;
ALTER TABLE employees DROP COLUMN app_access;
ALTER TABLE employees DROP COLUMN privacy_level;
DELETE FROM schema_migrations WHERE version = 5;
```
- Effect: removes classifications, grants, business roles and access history.
- Employee, attendance, payroll and audit rows are untouched.
- **Warning:** after a rollback every formerly private employee is visible to HR again. Decide before rolling back.

**Option B: restore the automatic backup.** Restore `…_premigrate5.sqlite` from Settings → Backups. This loses any data written after the migration.

## History preservation
- No migration or feature in this branch deletes employee or payroll history.
- A classification change updates one column on the same employee row and appends to `privacy_changes`.
- Grants and roles are revoked by timestamp, never deleted.
- The audit chain is append-only (UPDATE and DELETE are blocked by triggers).

## Part 1 (talent lifecycle): no migration
No schema change. Probation stage data is stored in `lifecycle.extras.probation`; interviews, offers and résumé references are stored in candidate `records.data`; letter workflow fields are stored in `hr-letters` `records.data`; templates go in the `settings` keys `letter_templates` and `letter_template_history`; résumé files go in the existing private file store under `resumes/`. Existing rows are read as before. Fields are only added when someone acts on a record.

## Part 2: migrations 8–11 (applied to live data, 30 Dec 2026)
Branch `claude/part2-workforce-gps-onboarding-tools`.

**Live migration record**
- **Approved by the owner** ("Approve live migration"), then the branch was pushed.
- **Applied at 03:49:53 UTC on 30 Dec 2026** on the shared Neon database, by the first request to the branch's preview deployment `dpl_ABsym1HR4LgcScD1CxZofEaYZR8Y` (commit `53f63f1`).
- **Backup first:** `zkc_hrms_2026-12-30T03-49-53_premigrate8.sqlite` (Settings → Backups).
- **Log lines:** `[migrate] Applied 8 …`, `Applied 9 …`, `Applied 10 …`, `Applied 11 …`.
- **Checks afterwards:** no error or fatal log entries besides the existing Postgres SSL-mode notice; production (still on `main` code) answers `/api/health` 200; old code ignores the new tables and the new nullable columns.
- **Merged to `main` (sidchoudhury/HRMS#10) and deployed to production on 30 Dec 2026** (`dpl_GUeMkHWXouhdYewvpJf4A65KN8aE`); no further migration ran.

All four are additive. No table is dropped, no column is removed, no row is rewritten. Each runs after an automatic `premigrateN` backup and has a `down` script.

| # | Adds | Notes |
|---|---|---|
| 8 | `tp_companies`, `tp_workers`, `tp_status_history`, `tp_attendance`, `tp_attendance_history`, `tp_payments` | Third-party workforce. Kept out of `employees`, `users`, `attendance` and `payslips`. Unique: company code / name / GSTIN, worker code, one attendance row per worker per day, one live payment per company + worker + period. |
| 9 | `gps_sessions`, `geofences`, `geofence_state`; `gps_pings.session_id` (nullable) + index | Existing pings keep `session_id` NULL and still display in history. |
| 10 | `onboarding_registrations`; `documents.archived_at`, `documents.archived_reason` (nullable) | Existing documents stay current (NULL). Re-uploads now archive the earlier version instead of deleting it. |
| 11 | `tool_custody` (one active custody per tool), `tool_audits` | Tools stay in `records` (`lab-tools`); no asset is duplicated. |

Settings keys added on first use (no migration): `onboarding_document_rules`, `onboarding_document_rules_history`, `onboarding_checklist_template`, GPS retention, tools-lab categories and depreciation rate.

**Dry run on a synthetic version-7 database (29 Dec 2026):** `npm run migrate:dry-run -- v7.sqlite`
- 8, 9, 10, 11 applied to the copy; every existing table kept its row count (employees 9, payslips 9, payroll_runs 1, records 32, lifecycle 9, …).
- Rollback reversed 11 → 8 and restored every table's rows and columns.
- Source checksum identical before and after (`ca36f33e…`).
- `tests/migration.test.mjs` also upgrades a previous-version database through 1–11 and checks payslip totals are unchanged.

**Rollback:** run the `down` scripts (drop the new tables; drop `gps_pings.session_id` and its index; drop the two `documents` columns), or restore `…_premigrate8.sqlite`. Rolling back loses third-party, GPS-session, registration-draft and custody data written after the migration; archived document versions would become current rows again only if restored from backup.


## Migration 12 — Front Desk Management (additive)

Adds `fd_sequences`, `fd_visitors`, `fd_visits`, `fd_couriers_in`, `fd_couriers_out`, `fd_materials`,
`fd_material_returns`, `fd_interview_checkins`, `fd_devices`, `fd_idempotency`, `fd_notify_log` and the nullable column
`user_access.front_desk_mode`. Nothing existing is altered or removed; the down script drops only these. Verified with
`npm run migrate:dry-run` on a copy of a version-11 database (applied, reversed, all tables restored). See
`INDOHRMS_FRONT_DESK.md`.
