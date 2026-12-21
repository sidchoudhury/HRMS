#!/bin/bash
S=/tmp/claude-0/s/261280005210/scratchpad; cd /home/user/zkc-india-hrms
pkill -f "^node server.ts" 2>/dev/null; rm -rf $S/mdata
ENABLE_DEMO_ACCOUNTS=true HRMS_ISOLATED_DEMO=true NODE_ENV=production HRMS_DATA_DIR=$S/mdata PORT=3311 nohup node server.ts > $S/m.log 2>&1 &
until curl -sf localhost:3311/api/v1/auth/demo-accounts >/dev/null; do :; done
