#!/usr/bin/env bash
# Build the disposable practice image for verification from the unmodified practice sources.
#   bash verification/build-image.sh [extra-ca-bundle.crt]
# practice/Dockerfile prepares files as root under umask 077 and then runs as UID 1000, so an image
# built from it as-is cannot read its own PostgreSQL or node_modules (finding QA-INFRA-01).
# The repair happens in a temporary Dockerfile and is recorded as an image label.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
args=(--network host -t youleap-pos-practice:local)
prefix=
if [[ -n "${1:-}" ]]; then
  mkdir "$work/ca" && cp -- "$1" "$work/ca/extra.crt"
  args+=(--build-context "extraca=$work/ca")
  prefix='--mount=type=bind,from=extraca,target=/extraca NODE_EXTRA_CA_CERTS=/extraca/extra.crt '
fi
sed -e "s#^RUN bash prepare.sh\(.*\)#RUN ${prefix}bash prepare.sh\1 \&\& chmod -R a+rX /pg /opt/pos#" practice/Dockerfile > "$work/Dockerfile"
grep -q 'chmod -R a+rX /pg /opt/pos' "$work/Dockerfile" || { echo 'practice/Dockerfile changed. Review this script.' >&2; exit 1; }
docker build "${args[@]}" --label youleap.verification.repair=QA-INFRA-01 -f "$work/Dockerfile" practice
