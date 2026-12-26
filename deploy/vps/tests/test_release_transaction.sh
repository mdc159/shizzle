#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
DEPLOY="$ROOT/deploy/vps/deploy-release.sh"
RESTORE="$ROOT/deploy/vps/restore-release.sh"

# Keep the deployed endpoint compatible with current browser TLS stacks.  This
# is checked here because this suite is the deployment contract exercised by
# CI, and Caddyfile.prod is copied verbatim by the release workflow.
grep -Fq 'shizzle.systems, www.shizzle.systems {' "$ROOT/deploy/vps/Caddyfile.prod"
grep -Fq 'protocols tls1.2 tls1.3' "$ROOT/deploy/vps/Caddyfile.prod"
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
# Tailscale Serve owns the tailnet's 443. Check the effective mappings for
# both the production default and an alternate host without loading a real
# .env, pulling images, starting containers or contacting a Docker daemon.
cp "$ROOT/deploy/vps/compose.prod.yml" "$TMP/compose.prod.yml"
: > "$TMP/.env"
check_bindings() {
  local address=$1 expected=$2
  SHIZZLE_PUBLIC_IP="$address" POSTGRES_PASSWORD=fixture SHIZZLE_API_IMAGE=test:fixture \
    docker compose -p binding-test --env-file "$TMP/.env" -f "$TMP/compose.prod.yml" \
      config --format json | python3 -c '
import json
import sys

ports = json.load(sys.stdin)["services"]["caddy"]["ports"]
actual = sorted((p.get("host_ip") or "", int(p["published"]), p["target"], p["protocol"])
                for p in ports)
ip = sys.argv[1]
# The tailnet-only admin listener may be published on host loopback only.
expected = sorted([("127.0.0.1", 18081, 18081, "tcp"),
                   (ip, 80, 80, "tcp"), (ip, 443, 443, "tcp"), (ip, 443, 443, "udp")])
if actual != expected:
    sys.exit(f"Unexpected Caddy bindings: {actual!r}, expected {expected!r}")
' "$expected"
}
check_bindings "" 72.60.173.171
check_bindings 192.0.2.10 192.0.2.10

BIN="$TMP/bin"
mkdir -p "$BIN"

cat > "$BIN/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$DOCKER_LOG"
if [ "${1:-}" = inspect ]; then
  case "$4" in
    shizzle-api) echo "$API_IMAGE" ;;
    shizzle-orchestrator) echo "$ORCHESTRATOR_IMAGE" ;;
    *) exit 1 ;;
  esac
  exit 0
fi
if [ "${1:-}" = pull ]; then
  [ "${DOCKER_FAIL:-}" != pull ] || exit 31
  exit 0
fi
if [ "${1:-}" != compose ]; then exit 0; fi
case " $* " in
  *" exec -T postgres "*) printf '%s\n' 0004_worker_heartbeats; exit 0 ;;
  *" config -q "*) exit 0 ;;
  *" alembic upgrade head "*) [ "${DOCKER_FAIL:-}" != migration ] || exit 32; exit 0 ;;
  *" alembic downgrade "*) [ "${DOCKER_FAIL:-}" != downgrade ] || exit 33; exit 0 ;;
  *" stop api orchestrator "*) [ "${DOCKER_FAIL:-}" != stop ] || exit 35; exit 0 ;;
  *" up -d "*) [ "${DOCKER_FAIL:-}" != up ] || exit 34; exit 0 ;;
esac
exit 0
STUB
chmod +x "$BIN/docker"

TARGET=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
DIGEST=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
IMAGE="ghcr.io/mdc159/shizzle/api:sha-$TARGET@sha256:$DIGEST"

new_fixture() {
  PROD="$TMP/prod-$1"
  mkdir -p "$PROD/player" "$PROD/incoming/dist"
  printf 'POSTGRES_USER=shizzle\nPOSTGRES_DB=shizzle\nSHIZZLE_API_TAG=sha-old\n' > "$PROD/.env"
  printf 'old-compose\n' > "$PROD/compose.prod.yml"
  printf 'old-caddy\n' > "$PROD/Caddyfile"
  printf 'old-player\n' > "$PROD/player/index.html"
  printf 'new-compose\n' > "$PROD/incoming/compose.prod.yml"
  printf 'new-caddy\n' > "$PROD/incoming/Caddyfile.prod"
  printf 'new-player\n' > "$PROD/incoming/dist/index.html"
  tar -C "$PROD/incoming" -czf "$PROD/incoming/shizzle-player.tar.gz" dist
  DOCKER_LOG="$PROD/docker.log"
  : > "$DOCKER_LOG"
  export PROD DOCKER_LOG
}

run_deploy() {
  PATH="$BIN:$PATH" SHIZZLE_PROD_DIR="$PROD" SHIZZLE_DOCKER_BIN=docker \
    DOCKER_LOG="$DOCKER_LOG" DOCKER_FAIL="${DOCKER_FAIL:-}" \
    bash "$DEPLOY" "$IMAGE" "$TARGET"
}

run_restore() {
  PATH="$BIN:$PATH" SHIZZLE_PROD_DIR="$PROD" SHIZZLE_DOCKER_BIN=docker \
    DOCKER_LOG="$DOCKER_LOG" DOCKER_FAIL="${DOCKER_FAIL:-}" \
    bash "$RESTORE" "$TARGET"
}

new_fixture success
run_deploy
grep -Fx "SHIZZLE_API_IMAGE=$IMAGE" "$PROD/.env"
grep -Fx new-compose "$PROD/compose.prod.yml"
grep -Fx new-player "$PROD/player/index.html"
grep -F 'alembic upgrade head' "$DOCKER_LOG"
grep -F 'up -d --force-recreate --remove-orphans --no-deps api orchestrator caddy' "$DOCKER_LOG"

ln -s / "$TMP/root-link"
if SHIZZLE_PROD_DIR="$TMP/root-link" bash "$DEPLOY" "$IMAGE" "$TARGET" 2> "$TMP/root.err"; then
  echo "root-resolving deploy directory was accepted" >&2
  exit 1
fi
grep -F 'Refusing unsafe production directory: /' "$TMP/root.err"
if SHIZZLE_PROD_DIR="$TMP/root-link" bash "$RESTORE" "$TARGET" 2> "$TMP/root-restore.err"; then
  echo "root-resolving restore directory was accepted" >&2
  exit 1
fi
grep -F 'Refusing unsafe production directory: /' "$TMP/root-restore.err"

new_fixture missing-identity
sed -i '/SHIZZLE_API_TAG=/d' "$PROD/.env"
if run_deploy; then echo "missing identity unexpectedly deployed" >&2; exit 1; fi
grep -Fx old-compose "$PROD/compose.prod.yml"
test ! -e "$PROD/.rollback-release.tar.gz"

new_fixture stale-transaction
touch "$PROD/.rollback-release-target"
if run_deploy; then echo "stale transaction unexpectedly deployed" >&2; exit 1; fi
grep -Fx old-compose "$PROD/compose.prod.yml"
test ! -e "$PROD/.rollback-release.tar.gz"

new_fixture pull-failure
DOCKER_FAIL=pull
if run_deploy; then echo "pull failure unexpectedly deployed" >&2; exit 1; fi
DOCKER_FAIL=
run_restore
grep -Fx old-compose "$PROD/compose.prod.yml"
grep -Fx old-player "$PROD/player/index.html"

new_fixture migration-failure
DOCKER_FAIL=migration
if run_deploy; then echo "migration failure unexpectedly deployed" >&2; exit 1; fi
DOCKER_FAIL=
run_restore
grep -F 'alembic downgrade 0004_worker_heartbeats' "$DOCKER_LOG"
grep -F 'stop api orchestrator' "$DOCKER_LOG"
grep -Fx old-compose "$PROD/compose.prod.yml"

new_fixture post-deploy-health-failure
run_deploy
# Simulate the workflow invoking restore after its external health gate fails.
run_restore
grep -F 'alembic downgrade 0004_worker_heartbeats' "$DOCKER_LOG"
grep -Fx old-caddy "$PROD/Caddyfile"
grep -Fx old-player "$PROD/player/index.html"

new_fixture downgrade-failure
run_deploy
DOCKER_FAIL=downgrade
set +e
run_restore
restore_status=$?
set -e
DOCKER_FAIL=
test "$restore_status" -eq 33
grep -Fx old-compose "$PROD/compose.prod.yml"
grep -Fx old-caddy "$PROD/Caddyfile"
grep -Fx old-player "$PROD/player/index.html"
if tail -n 1 "$DOCKER_LOG" | grep -F 'up -d'; then
  echo "downgrade failure restarted application services" >&2
  exit 1
fi

new_fixture stop-failure
run_deploy
DOCKER_FAIL=stop
set +e
run_restore
restore_status=$?
set -e
DOCKER_FAIL=
test "$restore_status" -eq 35
grep -Fx old-compose "$PROD/compose.prod.yml"
grep -Fx old-caddy "$PROD/Caddyfile"
grep -Fx old-player "$PROD/player/index.html"
tail -n 1 "$DOCKER_LOG" | grep -F 'stop api orchestrator'

new_fixture interrupted-restore
run_deploy
mv "$PROD/player" "$PROD/player.failed"
run_restore
grep -Fx old-player "$PROD/player/index.html"
test ! -e "$PROD/player.failed"

new_fixture dangling-player
run_deploy
rm -rf "$PROD/player"
ln -s missing-player-target "$PROD/player"
run_restore
grep -Fx old-player "$PROD/player/index.html"
test ! -e "$PROD/player.failed"
test ! -L "$PROD/player.failed"

BASE=cccccccccccccccccccccccccccccccccccccccc
OLD_IMAGE="ghcr.io/mdc159/shizzle/api:sha-$BASE@sha256:$DIGEST"
FINALIZE="$ROOT/deploy/vps/finalize-release.sh"
selective_fixture() {
  new_fixture "$1"
  echo "SHIZZLE_API_IMAGE=$OLD_IMAGE" > "$PROD/.env"
  echo "$BASE $OLD_IMAGE" > "$PROD/.deployed-sha"
  export API_IMAGE=$OLD_IMAGE ORCHESTRATOR_IMAGE=$OLD_IMAGE
  inode=$(stat -c %i "$PROD/player")
  echo stale > "$PROD/player/old.js"
}

activate() {
  SHIZZLE_PROD_DIR="$PROD" SHIZZLE_DOCKER_BIN="$BIN/docker" \
    DOCKER_FAIL="${DOCKER_FAIL:-}" bash "$DEPLOY" "$1" "$TARGET" "$2" "$BASE" 42-1
}

rollback() {
  SHIZZLE_PROD_DIR="$PROD" SHIZZLE_DOCKER_BIN="$BIN/docker" \
    bash "$RESTORE" "$TARGET" "${1:-42-1}"
}

finalize() {
  SHIZZLE_PROD_DIR="$PROD" bash "$FINALIZE" "$TARGET" "${1:-42-1}"
}

for scope in player caddy player,caddy api api,player api,caddy api,player,caddy schema schema,player schema,caddy schema,player,caddy; do
  selective_fixture "$scope"
  image=reuse
  if [[ $scope == api* || $scope == schema* ]]; then image=$IMAGE; fi
  if [[ $scope != *player* ]]; then rm "$PROD/incoming/shizzle-player.tar.gz"; fi
  if [[ $scope != *caddy* ]]; then rm "$PROD/incoming/"{compose.prod.yml,Caddyfile.prod}; fi
  activate "$image" "$scope"
  if [[ $scope == *player* ]]; then
    grep -Fx new-player "$PROD/player/index.html"
    test ! -e "$PROD/player/old.js"
    test "$(stat -c %i "$PROD/player")" = "$inode"
  else
    grep -Fx old-player "$PROD/player/index.html"
  fi
  services=""
  if [[ $image == reuse ]]; then
    grep -Fx "SHIZZLE_API_IMAGE=$OLD_IMAGE" "$PROD/.env"
  else
    grep -Fx "SHIZZLE_API_IMAGE=$IMAGE" "$PROD/.env"
    grep -Fx "pull $IMAGE" "$DOCKER_LOG"
    services=" api orchestrator"
  fi
  if [[ $scope == *caddy* ]]; then
    grep -Fx new-caddy "$PROD/Caddyfile"
    services+=" caddy"
  else
    grep -Fx old-caddy "$PROD/Caddyfile"
  fi
  if rollback 42-2 || finalize 42-2; then echo 'wrong attempt accepted'; exit 1; fi
  rollback
  grep -Fx "$BASE $OLD_IMAGE" "$PROD/.deployed-sha"
  grep -Fx "SHIZZLE_API_IMAGE=$OLD_IMAGE" "$PROD/.env"
  grep -Fx old-player "$PROD/player/index.html"
  grep -Fx stale "$PROD/player/old.js"
  grep -Fx old-caddy "$PROD/Caddyfile"
  grep -Fx old-compose "$PROD/compose.prod.yml"
  if [[ $image == reuse ]] && grep -E '^(pull |.* (api|orchestrator)( |$))' "$DOCKER_LOG"; then exit 1; fi
  if [[ $scope == schema* ]]; then
    grep -F 'alembic upgrade head' "$DOCKER_LOG"
    grep -F 'alembic downgrade 0004_worker_heartbeats' "$DOCKER_LOG"
  elif grep -E 'alembic | stop ' "$DOCKER_LOG"; then exit 1
  fi
  if [[ -n $services ]]; then
    test "$(grep -Fxc "compose -p shizzle -f compose.prod.yml up -d --force-recreate --no-deps$services" "$DOCKER_LOG")" = 2
  elif grep -F ' up ' "$DOCKER_LOG"; then exit 1
  fi
done

selective_fixture finalize
activate reuse player
finalize
finalize
grep -Fx "$TARGET $OLD_IMAGE" "$PROD/.deployed-sha"
test ! -e "$PROD/.deploy-phase"
if compgen -G "$PROD/.rollback-*" >/dev/null; then exit 1; fi

selective_fixture bundles
mkdir -p "$PROD/player/assets" "$PROD/incoming/dist/assets"
echo first > "$PROD/player/assets/app-01234567.js"
echo second > "$PROD/incoming/dist/assets/app-abcdefgh.js"
tar -C "$PROD/incoming" -czf "$PROD/incoming/shizzle-player.tar.gz" dist
activate reuse player
finalize
test -f "$PROD/player/assets/app-01234567.js"
test -f "$PROD/player/assets/app-abcdefgh.js"
mv "$PROD/incoming/dist/assets/app-abcdefgh.js" "$PROD/incoming/dist/assets/app-87654321.js"
tar -C "$PROD/incoming" -czf "$PROD/incoming/shizzle-player.tar.gz" dist
SHIZZLE_PROD_DIR="$PROD" SHIZZLE_DOCKER_BIN="$BIN/docker" \
  bash "$DEPLOY" reuse "$BASE" player "$TARGET" 43-1
test ! -e "$PROD/player/assets/app-01234567.js"
test -f "$PROD/player/assets/app-abcdefgh.js"
test -f "$PROD/player/assets/app-87654321.js"
SHIZZLE_PROD_DIR="$PROD" SHIZZLE_DOCKER_BIN="$BIN/docker" bash "$RESTORE" "$BASE" 43-1
test -f "$PROD/player/assets/app-01234567.js"
test ! -e "$PROD/player/assets/app-87654321.js"

selective_fixture invalid
if activate reuse unknown || activate reuse api || activate "$IMAGE" caddy; then exit 1; fi
if API_IMAGE=$IMAGE activate reuse player; then exit 1; fi
if ORCHESTRATOR_IMAGE=$IMAGE activate reuse player; then exit 1; fi
echo "$TARGET $OLD_IMAGE" > "$PROD/.deployed-sha"
if activate reuse player; then exit 1; fi
test ! -e "$PROD/.rollback-release-target"

selective_fixture failed-start
if DOCKER_FAIL=up activate reuse caddy; then exit 1; fi
if finalize; then echo 'premature finalization'; exit 1; fi
rollback
grep -Fx old-caddy "$PROD/Caddyfile"
if grep -E 'alembic |^pull | api | orchestrator' "$DOCKER_LOG"; then exit 1; fi
printf 'release transaction scenarios passed\n'
