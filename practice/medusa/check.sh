set -eu
export HOME=$PWD/home
unset RESUME_SYNTHETIC
bash local.sh exec "./$1.js" >"$1.log" 2>&1 || { grep -iE 'error|failed|invalid|cannot|not found|unsupported|missing' "$1.log"|head -7|cut -c1-155;tail -8 "$1.log"|cut -c1-150;exit 1;}
grep PASS "$1.log"
