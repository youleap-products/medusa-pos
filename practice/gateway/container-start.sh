#!/usr/bin/bash
set -Eeuo pipefail
umask 077
export PATH="/usr/local/bin:/usr/bin:/bin"
cd /lab
cp -a /template/. .
node -e "require('node:fs').writeFileSync('/transfer/catalog-bridge-key', require('node:crypto').randomUUID(), {mode:0o600})"
ln -s /opt/pos/node_modules node_modules
ln -s /pg pg
sed -i -e 's/19322/19884/g' -e 's/59321/59883/g' medusa-config.js pg-local.sh
export HOME=/lab/home POS_SYNTHETIC_ONLY=1
export MEDUSA_DISABLE_TELEMETRY=true MEDUSA_TELEMETRY_DISABLED=true NODE_ENV=development NO_COLOR=1 CI=true
export POS_DEMO_LANES=1 POS_DEMO_SITE=1 POS_DEMO_MANAGER=1 POS_DEMO_BOOKS=1 POS_DEMO_RETURNS=1 POS_DEMO_CAPTURE=1 POS_LAB_TERMINAL=1
if ! bash init.sh; then
  for log in init.log migrate.log seed.log prepare-local.log links.log; do
    if test -f "$log"; then tail -28 "$log"; fi
  done
  exit 1
fi
test -s pickup.json && test -s seed.json
cp seed.json /transfer/seed.json
cp private-test-pass /transfer/private-test-pass
bash pg-local.sh start
export NODE_OPTIONS="--max-old-space-size=1800 --require=$PWD/offline.cjs"
exec node node_modules/@medusajs/cli/cli.js start --host 0.0.0.0 --port 19883
