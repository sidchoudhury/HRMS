# INDO HRMS — test results

Run on 23 Dec 2026 in a cloud container, branch `claude/enterprise-phase1`, against throwaway servers with synthetic data only.
**No staging, production or physical-device evidence.**

| Command | Result |
|---|---|
| `npx tsc --noEmit` | clean |
| `npm test` (production build + 49 tests, 4 in parallel) | **49 pass, 0 fail** |
| `bash tests/legacy/fresh-server.sh` | **126 passed, 0 failed** |

## By file

| File | Tests | Kind | Covers |
|---|---|---|---|
| `photos.test.mjs` (new) | 8 | API / integration | mandatory selfie refused without photo (reproduced issue), gallery/forged/undersized/foreign-token photos refused, double submission records once, separate in/out selfies with GPS + accuracy, private file store, unauthenticated 401, scoped manager review, no self-review, exception route, exceptions switchable off, per-branch/category/action policy, HR-only policy edits, profile photo upload/camera/replace/remove/permissions/oversize, restart persistence, retention purge |
| `camera.test.mjs` (new) | 5 | browser, **simulated camera** (Chromium fake device) | desktop selfie punch-in, simulated permission denial → exception, manager verifies in UI, profile photo via camera with zoom/rotate and via file upload, Pixel 7 mobile punch-out selfie |
| `browser.test.mjs` | 4 | browser | finance payroll screen, no demo credentials in production build, mobile attendance card, empty pick-list inline add |
| `migration.test.mjs` | 1 | database | previous-version DB upgrades through migrations 1–4 with backup; restore |
| `payroll.test.mjs` | 11 | unit + API | 10 hand-computed reference cases, rule review gate, F&F double-pay fix, gratuity ceiling |
| `shifts.test.mjs` | 7 | API | overnight shifts, midnight/month-end, missing punch, corrections |
| `security.test.mjs` | 7 | API | demo isolation, scope, masking, sessions, recovery, approvals, audit chain, backups |
| `load.test.mjs` | 3 | performance / concurrency | 1,500 employees, concurrent approvals, ERP sync failure |
| `workflow.test.mjs` | 1 | end to end | candidate → employee → payroll → journal → exit |
| `dates.test.mjs` | 2 | API | impossible calendar dates refused |

## Not done (be explicit)
- **Physical devices:** no Android phone, iPhone, iPad or Safari test has been run. Camera behaviour on real devices (permissions prompts, rear camera, orientation) is untested.
- **Live site:** this branch has not been deployed; nothing here was run against hrms-vp3j.vercel.app or its Postgres file table.
- The Postgres file store (`hrms_files`) is exercised only by code review, not by an automated test (tests use the disk store).
