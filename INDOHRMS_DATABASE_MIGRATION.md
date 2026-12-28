# INDOHRMS: Database Migration Record

**Live data has NOT been migrated.** Migration 5 runs automatically only when this branch is deployed, which needs the owner's explicit approval. On deploy, the existing "backup before migration" step takes a `premigrate5` copy first.

## ⚠ Preview deployments share the production database
- **Finding (28 Dec 2026):** on Vercel project `hrms-vp3j`, `DATABASE_URL` and every other Postgres variable target both **production and preview**.
- **Risk:** any pushed branch gets a preview deployment, and its first request runs pending migrations against the **live** database.
- **Decision:** this branch has therefore **not been pushed**.
- **Before pushing, choose one:**
  1. Give previews their own database: a Neon branch, with the preview-target variables pointing at it.
  2. Turn off automatic preview deployments for this project.
  3. Explicitly approve migration 5 on live data. It is additive, and a `premigrate5` backup is taken automatically.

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
