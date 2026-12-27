#!/usr/bin/env bash
# Drive the real Electron offline register on Linux, inside a network namespace that has only loopback.
#   bash verification/electron/run.sh <evidence directory>
# Exit 75 means a missing prerequisite. The keyring, profile and database are disposable.
set -Eeuo pipefail
umask 077
blocked(){ printf 'BLOCKED: %s\n' "$1" >&2; exit 75; }
here=$(cd "$(dirname "$0")" && pwd)
if [[ "${2:-}" != inside ]]; then
  mkdir -p "$1"
  for tool in node unshare ip Xvfb dbus-run-session gnome-keyring-daemon; do
    command -v "$tool" >/dev/null || blocked "$tool is not installed"
  done
  [[ -x "$here/../../desktop/node_modules/electron/dist/electron" ]] || blocked 'The Electron runtime is not installed in desktop/'
  unshare -rn true 2>/dev/null || blocked 'Network namespaces are not available'
  export NODE_PATH="${NODE_PATH:-$(npm root -g 2>/dev/null || true)}"
  node -e "require('playwright')" 2>/dev/null || blocked 'Playwright for Node is not installed. Set NODE_PATH to its node_modules directory'
  exec unshare -rn bash "$0" "$(cd "$1" && pwd)" inside
fi
ip link set lo up
work=$(mktemp -d /tmp/pos-qa.XXXXXX)
display=":$((90 + RANDOM % 400))"
Xvfb "$display" -screen 0 1360x1000x24 -nolisten tcp >/dev/null 2>&1 &
xvfb=$!
trap 'kill "$xvfb" 2>/dev/null || true; rm -rf -- "$work"' EXIT
export DISPLAY=$display HOME="$work/home" XDG_RUNTIME_DIR="$work/run" XDG_CURRENT_DESKTOP=GNOME
export XDG_CONFIG_HOME="$work/home/.config" XDG_DATA_HOME="$work/home/.local/share" XDG_CACHE_HOME="$work/home/.cache"
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
mkdir -p "$HOME" "$XDG_RUNTIME_DIR"
dbus-run-session -- bash -c '
  printf "synthetic-keyring" | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
  exec node "$1" "$2" "$3"' run "$here/offline-register.cjs" "$1" "$work/profile"
