# shellcheck shell=bash disable=SC2034
# Shared by the deploy, restore and finalize scripts. Never source remote state.
parse_scope() {
  api=false migrate=false player=false caddy=false
  case "$1" in
    full) api=true migrate=true player=true caddy=true ;;
    api|api,player|api,caddy|api,player,caddy|schema|schema,player|schema,caddy|schema,player,caddy|player|player,caddy|caddy)
      case "$1" in
        schema*) api=true migrate=true ;;
        api*) api=true ;;
      esac
      if [[ $1 == *player* ]]; then player=true; fi
      if [[ $1 == *caddy* ]]; then caddy=true; fi
      ;;
    *) echo "Invalid deployment scope" >&2; exit 2 ;;
  esac
  services=()
  if $api; then services+=(api orchestrator); fi
  if $caddy; then services+=(caddy); fi
}

# Preserve the directory inode that Caddy bind-mounts. Publish new assets
# before switching the HTML entry point, then prune the old asset set.
sync_player() {
  local source=$1
  [[ -d player && ! -L player && -s $source/index.html ]] || return 1
  rsync -a --checksum --exclude=/index.html "$source/" player/
  rsync -a --checksum "$source/index.html" player/
  rsync -a --checksum --delete-after "$source/" player/
}

restart_selected() {
  if (( ${#services[@]} )); then
    "$DOCKER_BIN" compose -p shizzle -f compose.prod.yml up -d \
      --force-recreate --no-deps "${services[@]}"
  fi
}

require_transaction() {
  [[ $(cat .rollback-release-target) == "$1" &&
     $(cat .rollback-transaction) == "$2" ]] || {
    echo "Rollback transaction does not match this attempt" >&2
    exit 1
  }
}
