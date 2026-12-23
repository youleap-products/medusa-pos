#!/bin/bash
set -euo pipefail
umask 027
export DEBIAN_FRONTEND=noninteractive
# The shutdown also applies after a manual start. An EBS-backed stop retains test data.
cat >/etc/systemd/system/pos-stop.timer <<'TIMER'
[Unit]
Description=Stop isolated demo after four hours
[Timer]
OnBootSec=4h
Unit=pos-stop.service
[Install]
WantedBy=timers.target
TIMER
cat >/etc/systemd/system/pos-stop.service <<'SERVICE'
[Unit]
Description=Power off the demo instance
[Service]
Type=oneshot
ExecStart=/usr/bin/systemctl poweroff
SERVICE
systemctl daemon-reload
systemctl enable --now pos-stop.timer
fallocate -l 3G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >>/etc/fstab
apt-get -o Acquire::Retries=4 update -qq
apt-get -o Acquire::Retries=4 install -y --no-install-recommends postgresql-16 curl ca-certificates xz-utils
install -d /opt/pos-node
curl -fSL --retry 3 https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz -o /opt/pos-node/node.tar.xz
echo 'd97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2  /opt/pos-node/node.tar.xz' | sha256sum -c -
tar -xJf /opt/pos-node/node.tar.xz --strip-components=1 -C /opt/pos-node
chmod -R a+rX /opt/pos-node
useradd --system --create-home --home-dir /opt/pos --shell /usr/sbin/nologin posdemo
install -d -o posdemo -g posdemo -m 750 /opt/pos/store/src/scripts
chown -R posdemo:posdemo /opt/pos/store; chmod 750 /opt/pos/store /opt/pos/store/src
cd /opt/pos/store
systemctl enable --now postgresql
runuser -u postgres -- createuser --no-createdb --no-superuser --no-createrole posdemo
runuser -u postgres -- createdb -O posdemo posdemo
umask 077
DBPASS=$(openssl rand -hex 32)
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d posdemo >/dev/null <<SQL
ALTER ROLE posdemo PASSWORD '$DBPASS';
SQL
cat > /opt/pos/store/.env <<ENV
DATABASE_URL=postgres://posdemo:$DBPASS@127.0.0.1:5432/posdemo
JWT_SECRET=$(openssl rand -hex 32)
COOKIE_SECRET=$(openssl rand -hex 32)
MEDUSA_DISABLE_TELEMETRY=true
NODE_ENV=development
ENV
chown posdemo:posdemo .env
cat >package.json <<'JSON'
__PACKAGE__
JSON
chown posdemo:posdemo package.json
umask 022
runuser -u posdemo -- env PATH="/opt/pos-node/bin:$PATH" NODE_OPTIONS=--max-old-space-size=3000 npm install --legacy-peer-deps --no-audit --no-fund --loglevel=error >/opt/pos/install.log 2>&1
touch /opt/pos/dependencies-ready
