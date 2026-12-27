#!/bin/bash
set -eu
umask 077
export MEDUSA_DISABLE_TELEMETRY=true MEDUSA_TELEMETRY_DISABLED=true NODE_ENV=development NO_COLOR=1 CI=true
export NODE_OPTIONS="--max-old-space-size=2500 --require=$PWD/offline.cjs"
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
bash pg-local.sh start
trap 'bash pg-local.sh stop' EXIT
node node_modules/@medusajs/cli/cli.js "$@"
