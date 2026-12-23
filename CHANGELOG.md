# Changelog

## Unreleased — branch `claude/enterprise-phase1`
### Added
- Profile photographs: upload (JPEG/PNG/WebP), camera capture with front/rear switch, live preview, retake, crop by dragging, zoom, rotate,
  compression, automatic orientation correction, thumbnails, replace and remove. Shown in the header, directory, employee form, org chart,
  attendance board, kiosk, selfie review, tasks, celebrations, dossier and mobile app.
- Attendance selfies for punch-in and punch-out (desktop, mobile app and front-desk kiosk), stored separately with server time, permitted GPS,
  accuracy, branch and shift; one-time capture tokens; gallery photos refused; duplicate submissions recorded once.
- Attendance photo policy (Attendance → Selfie Review, HR only): disabled / optional / mandatory, per action, per branch, per employment category;
  allow or forbid the camera-unavailable exception; retention period.
- Manager selfie review queue with verify / reject (reason required), scoped by branch, no self-review, employee notified.
- Server-side image validation (`server/images.ts`) and a private file store (`server/files.ts`: disk locally, `hrms_files` table on Vercel).
- Migration 4 (photos, capture tokens, attendance photo columns).
- Tests: `tests/photos.test.mjs` (8), `tests/camera.test.mjs` (5, simulated camera).
- Project tracking documents: PROJECT_STATUS, FEATURE_AUDIT, IMPLEMENTATION_PLAN, TEST_RESULTS, REMAINING_TASKS.

## 2026-12-22 — PR #3 (merged, deployed)
- Empty reference drop-downs explain what is missing and let authorised users add the entry inside the form.

## 2026-12-21 — PR #2 (merged, deployed)
- Impossible dates refused; overnight shifts fixed; effective-dated statutory rules with review gate; payroll reference cases; F&F double-pay
  fix; gratuity ceiling; idempotent candidate → employee; balanced payroll journal and ERP posting outbox; security, workflow, load and browser tests.
