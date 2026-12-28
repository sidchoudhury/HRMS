#!/bin/bash
# Legacy end-to-end regression suite (126 API checks) against a throwaway server with synthetic demo accounts.
#   bash tests/legacy/fresh-server.sh   (starts the server on :3311 with a temporary data folder, runs setup + e2e, stops it)
# The server runs on the test clock, pinned to 15 June of the current year (IST), so dates the checks build (leave, joining,
# payroll month) never cross a year boundary whatever today's date is. HRMS_LEGACY_AT=YYYY-MM-DD pins another day.
set -e
cd "$(dirname "$0")/../.."
DATA=$(mktemp -d)
HRMS_TEST_CLOCK=1 ENABLE_DEMO_ACCOUNTS=true HRMS_ISOLATED_DEMO=true NODE_ENV=production HRMS_DATA_DIR=$DATA PORT=3311 node server.ts > "$DATA/server.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; rm -rf "$DATA"' EXIT
until curl -sf localhost:3311/api/health >/dev/null; do sleep 0.2; done
export HRMS_TODAY=${HRMS_LEGACY_AT:-$(TZ=Asia/Kolkata date +%Y)-06-15}
curl -sf -X POST -H 'content-type: application/json' -d "{\"at\":\"${HRMS_TODAY}T10:00:00+05:30\"}" localhost:3311/api/test/clock >/dev/null
export BASE=http://localhost:3311/api/v1
node tests/legacy/setup.mjs >/dev/null
node tests/legacy/e2e.mjs
