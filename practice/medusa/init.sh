#!/bin/bash
set -eu
umask 077
test ! -e seed.json && test ! -e private-test-pass || exit 1
if [[ -L db ]]; then
  [[ -d db && -z "$(ls -A db)" ]] || exit 1
else
  [[ ! -e db ]] || exit 1
fi
mkdir -p src/{api,modules,links,scripts} home
export HOME="$PWD/home"
node -e "require('node:fs').writeFileSync('private-test-pass',require('node:crypto').randomUUID(),{flag:'wx'})"
bash pg-local.sh init >init.log 2>&1
bash local.sh db:migrate >migrate.log 2>&1
bash check.sh seed
bash check.sh prepare-local
bash check.sh links
