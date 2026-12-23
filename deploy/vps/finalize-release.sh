#!/usr/bin/env bash
# Only the workflow's successful external health gate calls this script.
set -euo pipefail
source "$(dirname "$0")/release-scope.sh"
target=${1:?target commit required}
attempt=${2:?transaction required}
[[ $target =~ ^[0-9a-f]{40}$ && $attempt =~ ^(manual|[0-9]+-[0-9]+)$ ]] || exit 2
cd -P "${SHIZZLE_PROD_DIR:-/opt/shizzle/prod}"
[[ $PWD != / ]] || exit 2
umask 077
image=$(sed -n 's/^SHIZZLE_API_IMAGE=//p' .env | tail -n 1)
[[ $image =~ ^ghcr\.io/mdc159/shizzle/api:sha-[0-9a-f]{40}@sha256:[0-9a-f]{64}$ ]] || exit 1
if [[ -f .rollback-transaction ]]; then
  require_transaction "$target" "$attempt"
  [[ $(cat .deploy-phase) == awaiting-health ]] || exit 1
  printf '%s %s\n' "$target" "$image" > .deployed-sha.tmp
  if [[ -f .rollback-next-assets ]]; then mv -f .rollback-next-assets .deployed-assets; fi
  mv -f .deployed-sha.tmp .deployed-sha
  rm -f .rollback-release.tar.gz .rollback-db-revision .rollback-scope
  rm -f .rollback-transaction
else
  [[ -f .deployed-sha && $(cat .deployed-sha) == "$target $image" ]] || exit 1
fi
rm -f .rollback-release-target .deploy-phase
