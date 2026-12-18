#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/release-scope.sh"
IMAGE_REF=${1:?expected a pinned image or reuse}
SCOPE=${3:-full}
BASE_SHA=${4:-unknown}
TRANSACTION=${5:-manual}
[[ $TRANSACTION =~ ^(manual|[0-9]+-[0-9]+)$ ]] || exit 2
parse_scope "$SCOPE"
TARGET_SHA=${2:?usage: deploy-release.sh IMAGE_REF TARGET_SHA}
PROD_DIR=${SHIZZLE_PROD_DIR:-/opt/shizzle/prod}
DOCKER_BIN=${SHIZZLE_DOCKER_BIN:-docker}

PROD_DIR=$(readlink -f -- "$PROD_DIR") || { echo "Cannot resolve production directory" >&2; exit 2; }
case "$PROD_DIR" in
  ""|/) echo "Refusing unsafe production directory: $PROD_DIR" >&2; exit 2 ;;
esac
[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]] || {
  echo "TARGET_SHA must be exactly 40 lowercase hexadecimal characters" >&2
  exit 2
}
if $api && ! [[ "$IMAGE_REF" =~ ^ghcr\.io/mdc159/shizzle/api:sha-${TARGET_SHA}@sha256:[0-9a-f]{64}$ ]]; then
  echo "IMAGE_REF must pin the target SHA tag and a sha256 digest" >&2
  exit 2
fi

cd "$PROD_DIR"
umask 077
for stale_artifact in .rollback-* .deploy-phase; do
  if [[ -e $stale_artifact || -L $stale_artifact ]]; then
    echo "Refusing deployment with stale transaction artifact: $stale_artifact" >&2
    exit 1
  fi
done
required=(.env compose.prod.yml Caddyfile player)
if $caddy; then required+=(incoming/compose.prod.yml incoming/Caddyfile.prod); fi
if $player; then
  required+=(incoming/shizzle-player.tar.gz)
  command -v rsync >/dev/null || { echo "Player deployment requires rsync" >&2; exit 1; }
fi
for required_path in "${required[@]}"; do
  test -e "$required_path" || { echo "Missing $required_path" >&2; exit 1; }
done

PREV_IMAGE=$(sed -n 's/^SHIZZLE_API_IMAGE=//p' .env | tail -n 1)
PREV_TAG=$(sed -n 's/^SHIZZLE_API_TAG=//p' .env | tail -n 1)
if [ -z "$PREV_IMAGE" ] && [ -z "$PREV_TAG" ]; then
  echo "Refusing automated first deployment: the active release has no recorded API identity" >&2
  exit 1
fi

if [[ $SCOPE != full ]]; then
  # The GitHub comparison and the last healthy VPS release must agree.
  [[ $BASE_SHA =~ ^[0-9a-f]{40}$ && -f .deployed-sha &&
     $(cat .deployed-sha) == "$BASE_SHA $PREV_IMAGE" ]] || {
    echo "Production baseline mismatch. Reconcile the release before retrying." >&2
    exit 1
  }
  [[ $PREV_IMAGE =~ ^ghcr\.io/mdc159/shizzle/api:sha-[0-9a-f]{40}@sha256:[0-9a-f]{64}$ ]] ||
    { echo "Prior API reference must pin a digest" >&2; exit 1; }
  for service in shizzle-api shizzle-orchestrator; do
    [[ $("$DOCKER_BIN" inspect --format '{{.Config.Image}}' "$service") == "$PREV_IMAGE" ]] ||
      { echo "Running $service disagrees with the release identity" >&2; exit 1; }
  done
fi
if ! $api; then [[ $IMAGE_REF == reuse ]] || exit 2; fi

PREV_DB_REV=$(
  # Variables expand inside the postgres container, not in this shell.
  # shellcheck disable=SC2016
  "$DOCKER_BIN" compose -p shizzle -f compose.prod.yml exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "SELECT version_num FROM alembic_version"'
)
if ! [[ "$PREV_DB_REV" =~ ^[A-Za-z0-9_.-]+$ ]]; then
  echo "Cannot capture the previous database revision: $PREV_DB_REV" >&2
  exit 1
fi

ROLLBACK_ARCHIVE=.rollback-release.tar.gz
ROLLBACK_TARGET=.rollback-release-target
ROLLBACK_DB_REV=.rollback-db-revision
DEPLOY_PHASE=.deploy-phase
STAGE_DIR=$(mktemp -d "$PROD_DIR/.release-stage.XXXXXX")
trap 'rm -rf -- "$STAGE_DIR"; rm -f -- "$ROLLBACK_ARCHIVE.tmp" "$ROLLBACK_TARGET.tmp" "$ROLLBACK_DB_REV.tmp" "$DEPLOY_PHASE.tmp"' EXIT

tar -czf "$ROLLBACK_ARCHIVE.tmp" -- .env compose.prod.yml Caddyfile player
printf '%s\n' "$TARGET_SHA" > "$ROLLBACK_TARGET.tmp"
printf '%s\n' "$PREV_DB_REV" > "$ROLLBACK_DB_REV.tmp"
printf '%s\n' snapshot-ready > "$DEPLOY_PHASE.tmp"
printf '%s\n' "$TRANSACTION" > .rollback-transaction
printf '%s\n' "$SCOPE" > .rollback-scope
mv -f "$ROLLBACK_ARCHIVE.tmp" "$ROLLBACK_ARCHIVE"
mv -f "$ROLLBACK_DB_REV.tmp" "$ROLLBACK_DB_REV"
mv -f "$ROLLBACK_TARGET.tmp" "$ROLLBACK_TARGET"
mv -f "$DEPLOY_PHASE.tmp" "$DEPLOY_PHASE"

install -m 600 .env "$STAGE_DIR/.env"
if $api; then
  "$DOCKER_BIN" pull "$IMAGE_REF"
  sed -i '/^SHIZZLE_API_TAG=/d; /^SHIZZLE_API_IMAGE=/d' "$STAGE_DIR/.env"
  printf 'SHIZZLE_API_IMAGE=%s\n' "$IMAGE_REF" >> "$STAGE_DIR/.env"
fi
if $caddy; then
  install -m 644 incoming/compose.prod.yml "$STAGE_DIR/compose.prod.yml"
  install -m 644 incoming/Caddyfile.prod "$STAGE_DIR/Caddyfile"
else
  cp compose.prod.yml "$STAGE_DIR/"
fi
if $player; then
  tar -xzf incoming/shizzle-player.tar.gz -C "$STAGE_DIR"
  test -s "$STAGE_DIR/dist/index.html"
  retain_previous_assets "$STAGE_DIR/dist"
fi
# Resolve the image only from the staged file, including static releases.
unset SHIZZLE_API_IMAGE SHIZZLE_API_TAG
"$DOCKER_BIN" compose --env-file "$STAGE_DIR/.env" -p shizzle \
  -f "$STAGE_DIR/compose.prod.yml" config -q

phase() {
  printf '%s\n' "$1" > "$DEPLOY_PHASE.tmp"
  mv -f "$DEPLOY_PHASE.tmp" "$DEPLOY_PHASE"
}
phase files-activating
if $api; then mv -f "$STAGE_DIR/.env" .env; fi
if $caddy; then
  mv -f "$STAGE_DIR/compose.prod.yml" compose.prod.yml
  mv -f "$STAGE_DIR/Caddyfile" Caddyfile
fi
if $player; then sync_player "$STAGE_DIR/dist"; fi
if $migrate; then
  phase migration-started
  "$DOCKER_BIN" compose -p shizzle -f compose.prod.yml run --rm --no-deps api alembic upgrade head
fi
phase services-starting
restart_selected
phase awaiting-health
echo "Activated $SCOPE at $TARGET_SHA from database revision $PREV_DB_REV"
