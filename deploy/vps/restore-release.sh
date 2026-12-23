#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/release-scope.sh"
TRANSACTION=${2:-manual}
TARGET_SHA=${1:?usage: restore-release.sh TARGET_SHA}
PROD_DIR=${SHIZZLE_PROD_DIR:-/opt/shizzle/prod}
DOCKER_BIN=${SHIZZLE_DOCKER_BIN:-docker}

[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "TARGET_SHA must be exactly 40 lowercase hexadecimal characters" >&2; exit 2; }
PROD_DIR=$(readlink -f -- "$PROD_DIR") || { echo "Cannot resolve production directory" >&2; exit 2; }
case "$PROD_DIR" in
  ""|/) echo "Refusing unsafe production directory: $PROD_DIR" >&2; exit 2 ;;
esac
cd "$PROD_DIR"
umask 077

ROLLBACK_ARCHIVE=.rollback-release.tar.gz
ROLLBACK_TARGET=.rollback-release-target
ROLLBACK_DB_REV=.rollback-db-revision
DEPLOY_PHASE=.deploy-phase
for required_path in "$ROLLBACK_ARCHIVE" "$ROLLBACK_TARGET" "$ROLLBACK_DB_REV" "$DEPLOY_PHASE"; do
  test -f "$required_path" || { echo "Rollback transaction is incomplete: missing $required_path" >&2; exit 1; }
done
require_transaction "$TARGET_SHA" "$TRANSACTION"
parse_scope "$(cat .rollback-scope)"
unset SHIZZLE_API_IMAGE SHIZZLE_API_TAG
PREV_DB_REV=$(cat "$ROLLBACK_DB_REV")
PHASE=$(cat "$DEPLOY_PHASE")
if ! [[ "$PREV_DB_REV" =~ ^[A-Za-z0-9_.-]+$ ]]; then
  echo "Invalid rollback database revision: $PREV_DB_REV" >&2
  exit 1
fi

RESTORE_DIR=$(mktemp -d "$PROD_DIR/.restore.XXXXXX")
trap 'rm -rf -- "$RESTORE_DIR"' EXIT
tar -xzf "$ROLLBACK_ARCHIVE" -C "$RESTORE_DIR"
for required_path in .env compose.prod.yml Caddyfile player; do
  test -e "$RESTORE_DIR/$required_path" || { echo "Rollback snapshot is incomplete: missing $required_path" >&2; exit 1; }
done

STOP_STATUS=0
DOWNGRADE_STATUS=0
case "$PHASE" in
  migration-started|services-starting|awaiting-health)
    if $migrate; then
      "$DOCKER_BIN" compose -p shizzle -f compose.prod.yml stop api orchestrator \
        || STOP_STATUS=$?
      if [ "$STOP_STATUS" -eq 0 ]; then
        "$DOCKER_BIN" compose -p shizzle -f compose.prod.yml run --rm --no-deps api \
          alembic downgrade "$PREV_DB_REV" || DOWNGRADE_STATUS=$?
      fi
    fi
    ;;
  snapshot-ready) echo "Snapshot only. Active files are unchanged."; exit 0 ;;
  files-activating) ;;
  *) echo "Unknown deployment phase: $PHASE" >&2; exit 1 ;;
esac

if $api; then mv -f "$RESTORE_DIR/.env" .env; fi
if $caddy; then
  mv -f "$RESTORE_DIR/compose.prod.yml" compose.prod.yml
  mv -f "$RESTORE_DIR/Caddyfile" Caddyfile
fi
if $player; then
  if [[ -L player || ! -d player ]]; then
    # A replacement directory requires a fresh bind mount.
    rm -f -- player
    mv "$RESTORE_DIR/player" player
    if ! $caddy; then services+=(caddy); fi
  else
    sync_player "$RESTORE_DIR/player"
  fi
  rm -rf -- player.failed
fi
if [ "$STOP_STATUS" -ne 0 ]; then
  echo "Application stop failed with status $STOP_STATUS; restored prior files and skipped database downgrade and restart" >&2
  exit "$STOP_STATUS"
fi
if [ "$DOWNGRADE_STATUS" -ne 0 ]; then
  echo "Database downgrade failed with status $DOWNGRADE_STATUS; restored prior files and left application services stopped" >&2
  exit "$DOWNGRADE_STATUS"
fi
restart_selected
printf '%s\n' restored > "$DEPLOY_PHASE"
echo "Restored the previous release at database revision $PREV_DB_REV"
