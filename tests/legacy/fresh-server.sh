#!/bin/bash
# Legacy end-to-end regression suite (126 API checks) against a throwaway server with synthetic demo accounts.
#   bash tests/legacy/fresh-server.sh   (starts the server on :3311 with a temporary data folder, runs setup + e2e, stops it)
set -e
cd "$(dirname "$0")/../.."
DATA=$(mktemp -d)
ENABLE_DEMO_ACCOUNTS=true HRMS_ISOLATED_DEMO=true NODE_ENV=production HRMS_DATA_DIR=$DATA PORT=3311 node server.ts > "$DATA/server.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; rm -rf "$DATA"' EXIT
until curl -sf localhost:3311/api/health >/dev/null; do sleep 0.2; done
export BASE=http://localhost:3311/api/v1
node tests/legacy/setup.mjs >/dev/null
node tests/legacy/e2e.mjs
