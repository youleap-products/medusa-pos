#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
test ! -e pg && test ! -e db || exit 2
mkdir pg
npm ci --legacy-peer-deps --omit=optional --ignore-scripts --no-audit --no-fund
(cd pg
 npm pack --ignore-scripts @embedded-postgres/linux-x64@16.8.0-beta.15
 echo 'b88f372b40eef502d0922425763a71b7cb238d1bc28f1368b828b8c129a3a091  embedded-postgres-linux-x64-16.8.0-beta.15.tgz'|sha256sum -c -
 tar xzf embedded-postgres-linux-x64-16.8.0-beta.15.tgz
 cd package && python3 -B ../../hydrate.py)
