#!/usr/bin/bash
set -Eeuo pipefail
umask 077
root=$(cd "$(dirname "$0")" && pwd)
evidence=$(cd "$1" && pwd)
export POS_PREVIEW_PORT=19971
host_port=$POS_PREVIEW_PORT
api_port=19972
fixture_port=19973
export POS_PRACTICE_PORT=$api_port POS_FIXTURE_PORT=$fixture_port
cd "$root/../practice/gateway"
[[ -f ../../dist/index.html ]] || { echo 'Missing training Web export'; exit 1; }
name="youleap-verification-$$"
for port in "$host_port" "$api_port" "$fixture_port"; do
  if [[ -n $(ss -H -ltn "sport = :$port") ]]; then
    printf 'Reserved verification port %s is in use. Existing services were preserved.\n' "$port" >&2
    exit 1
  fi
done
command -v ss >/dev/null
mkdir transfer
browser_tmp=$(mktemp -d "$evidence/tmp/browser.XXXXXXXX")
fixture_pid=
gateway_pid=
owns_container=0
cleanup(){
  if [[ -n "$gateway_pid" ]]; then kill "$gateway_pid" 2>/dev/null || true; wait "$gateway_pid" 2>/dev/null || true; fi
  if [[ -n "$fixture_pid" ]]; then kill "$fixture_pid" 2>/dev/null || true; wait "$fixture_pid" 2>/dev/null || true; fi
  if [[ "$owns_container" = 1 ]]; then
    docker logs --tail 120 "$name" > "$evidence/browser-backend.log" 2>&1 || true
    docker rm -f "$name" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$browser_tmp" transfer
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker run -d --pull never --name "$name" --read-only --user 1000:1000 \
  --tmpfs /lab:rw,exec,size=192m,mode=0700,uid=1000,gid=1000 \
  --tmpfs /tmp:rw,size=32m,mode=1777 \
  --publish "127.0.0.1:$api_port:19883" --mount "type=bind,src=$PWD/transfer,dst=/transfer" \
  youleap-pos-practice:local >/dev/null
owns_container=1
node "fixture.cjs" &
fixture_pid=$!
deadline=$((SECONDS+95))
until curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:$api_port/health" 2>/dev/null | grep -qx OK; do
  (( SECONDS < deadline )) || exit 1
  [[ $(docker inspect --format '{{.State.Status}}' "$name") = running ]] || exit 1
  sleep 1
done
POS_CATALOG_FIXTURE=1 node server.cjs &
gateway_pid=$!
base="http://127.0.0.1:$host_port"
deadline=$((SECONDS+15))
until curl --noproxy '*' -fsS --max-time 2 "$base/migrationtest/health" 2>/dev/null | grep -q '"synthetic":true'; do
  (( SECONDS < deadline )) || exit 1
  kill -0 "$gateway_pid"
  sleep 0.5
done
for endpoint in products orders payments; do
  status=$(curl --noproxy '*' -sS --max-time 3 -o /dev/null -w '%{http_code}' -X POST     -H "Origin: $base" "$base/migrationtest/admin/$endpoint")
  [[ "$status" = 403 ]]
done
TMPDIR="$browser_tmp" python3 "verify-sale.py"
TMPDIR="$browser_tmp" python3 "$root/browser-cold-start.py" "$base" "$evidence/web-offline.json"
