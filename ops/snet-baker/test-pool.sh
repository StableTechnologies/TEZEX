#!/bin/sh
# Exercise the exact supervisor/pool lifecycle with stand-ins only.
set -eu
cd "$(dirname "$0")"
. ./supervise.sh
. ./pool.sh
tmp=$(mktemp -d)
trap 'rm -f "$tmp/mock" "$tmp/used" "$tmp/pid"; rmdir "$tmp"' EXIT
export tmp
rpc=https://rpc.snet.teztnets.com
get() { echo '"NetXJ5e9155wUJe"'; }
cat >"$tmp/mock" <<'MOCK'
#!/bin/sh
echo $$ >"$tmp/pid"
echo http://127.0.0.1:12345
exec sleep 40
MOCK
chmod +x "$tmp/mock"
(
  start_pool "$tmp/mock"
  [ "$baker_rpc" = http://127.0.0.1:12345 ]
  ready_to_resume() { check_pool_on_restart; }
  mock_baker() {
    exec sh -c 'echo "$1" >>"$tmp/used"; test "$(wc -l < "$tmp/used")" -eq 3' mock "$baker_rpc"
  }
  supervise mock_baker
  [ "$baker_rpc" = "$rpc" ]
)
test "$(grep -c '^http://127.0.0.1:12345$' "$tmp/used")" -eq 2
test "$(tail -1 "$tmp/used")" = "$rpc"
! kill -0 "$(cat "$tmp/pid")" 2>/dev/null || exit 1
(
  get() { echo '"wrong-chain"'; }
  start_pool "$tmp/mock"
  [ "$baker_rpc" = "$rpc" ]
)
(
  start_pool "$tmp/mock"
  [ "$baker_rpc" != "$rpc" ]
  kill "$pool_pid"
  wait "$pool_pid" 2>/dev/null || :
  check_pool_on_restart
  [ "$baker_rpc" = "$rpc" ]
)
echo 'Proxy fallback, cleanup and signer restart passed.'
