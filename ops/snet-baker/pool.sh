# The listener runs as the unprivileged worker user, without the signing lock.
# This is an optional transport. Identity and restart checks always use direct TLS.
stop_pool() {
  if [ -n "$pool_pid" ]; then
    kill -TERM "$pool_pid" 2>/dev/null || :
    wait "$pool_pid" 2>/dev/null || :
    pool_pid=
  fi
  if [ -n "$pool_file" ]; then
    rm -f "$pool_file"
    pool_file=
  fi
  baker_rpc=$rpc
}

start_pool() {
  pool_pid= pool_file= last_pool_exit=0 baker_rpc=$rpc
  trap stop_pool EXIT
  pool_file=$(mktemp) || return 0
  "$1" 9>&- >"$pool_file" &
  pool_pid=$!
  for attempt in 1 2 3; do
    if [ -s "$pool_file" ] || ! kill -0 "$pool_pid" 2>/dev/null; then break; fi
    sleep 1 9>&-
  done
  address=$(cat "$pool_file")
  rm -f "$pool_file"
  pool_file=
  if kill -0 "$pool_pid" 2>/dev/null &&
    echo "$address" | grep -Eq '^http://127\.0\.0\.1:[0-9]+$' &&
    [ "$(get "$address/chains/main/chain_id")" = '"NetXJ5e9155wUJe"' ]; then
    baker_rpc=$address
    echo "Snet RPC pool ready"
  else
    echo "Pool unavailable at startup, using direct Snet RPC" >&2
    stop_pool
  fi
}

# The supervisor invokes this only after reaping the previous signer.
check_pool_on_restart() {
  [ -n "$pool_pid" ] || return 0
  # Do not count isolated node disconnects as recurring proxy failures.
  now=$(date +%s)
  if ! kill -0 "$pool_pid" 2>/dev/null || [ "$((now - last_pool_exit))" -lt 120 ]; then
    echo "Falling back to direct Snet RPC after baker exit" >&2
    stop_pool
  fi
  last_pool_exit=$now
}
