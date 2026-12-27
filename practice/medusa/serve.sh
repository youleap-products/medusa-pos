#!/bin/bash
set -eu
umask 077
export HOME="$PWD/home"
test -e seed.json && test -e pickup.json
export MEDUSA_DISABLE_TELEMETRY=true MEDUSA_TELEMETRY_DISABLED=true NODE_ENV=development NO_COLOR=1 CI=true
export NODE_OPTIONS="--max-old-space-size=2500 --require=$PWD/offline.cjs"
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
export POS_SYNTHETIC_ONLY=1
bash pg-local.sh start
trap 'bash pg-local.sh stop' EXIT
node node_modules/@medusajs/cli/cli.js start --host 127.0.0.1 --port 19321 &
pid=$!
echo "$pid" > service.pid
wait "$pid"
