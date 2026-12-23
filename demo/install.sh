#!/bin/bash
set -euo pipefail
umask 077
export PATH="/opt/pos-node/bin:/usr/bin:/bin"
cd /opt/pos/store
test -f ../dependencies-ready && test -s .env || exit 1
install -o posdemo -g posdemo -m 600 ../demo/{medusa-config.ts,tsconfig.json} .
install -o posdemo -g posdemo -m 600 ../demo/{seed,catalog,drafts,cycle,sale,return,reconcile,cashier,tenders}.ts src/scripts/
asdemo() { /usr/sbin/runuser -u posdemo -- env PATH="$PATH" MEDUSA_DISABLE_TELEMETRY=true POS_DEMO_SEED=yes "$@"; }
asdemo npm run migrate >../migrate.log 2>&1
asdemo npm run seed >../seed.log 2>&1
unit() {
  cat >"/etc/systemd/system/$1.service" <<UNIT
[Unit]
Description=Isolated POS demo $1
After=$2
Wants=$2
[Service]
User=posdemo
Group=posdemo
WorkingDirectory=/opt/pos/store
Environment=MEDUSA_DISABLE_TELEMETRY=true
Environment=PATH=/opt/pos-node/bin:/usr/bin:/bin
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
IPAddressDeny=any
IPAddressAllow=localhost
Restart=on-failure
RestartSec=10
ExecStart=/opt/pos-node/bin/node $3
[Install]
WantedBy=multi-user.target
UNIT
}
unit pos-medusa postgresql.service 'node_modules/.bin/medusa start --host 127.0.0.1 --port 9000'
unit pos-lanes pos-medusa.service '--experimental-strip-types ../demo/lanes.mjs'
systemctl daemon-reload
systemctl enable pos-medusa pos-lanes
systemctl restart pos-medusa pos-lanes
for i in {1..120}; do
  if curl -fs http://127.0.0.1:9000/health >/dev/null; then
    asdemo node --no-warnings --experimental-strip-types ../demo/verify.mjs
    exit 0
  fi
  sleep 1
done
exit 1
