#!/bin/sh
set -eu
umask 077
data=/var/data
state=$data/NetXJ5e9155wUJe
wallet=$state/client
rpc=https://rpc.snet.teztnets.com
dal=https://dal-attester-rpc.snet.teztnets.com
delegate=tz1XUcXQLu95qqeCviF7rbxLUUWhkJmWyqsd
protocol=PtUSHuaiA2pg9vB3Lruk6qkuvu55J41qxECxUuNRXj3HDFmykQy

# Require the dedicated volume before generating or opening a signer.
if [ "$(id -u)" = 0 ]; then
  grep -q " $data " /proc/self/mountinfo || { echo 'Missing signing disk' >&2; exit 1; }
  mkdir -p "$state"
  chown tezos:tezos "$state"
  chmod 700 "$state"
  exec su -s /bin/sh tezos -c 'exec /usr/local/bin/start-snet'
fi
cd "$state"
exec 9>worker.lock
flock -n 9 || { echo 'Signing disk is already in use' >&2; exit 1; }
export TEZOS_CLIENT_UNSAFE_DISABLE_DISCLAIMER=Y
client() { octez-client -d "$wallet" -E "$rpc" "$@"; }
get() { wget -q -T 12 -O - "$1"; }
check_chain() {
  [ "$(get "$rpc/chains/main/chain_id")" = '"NetXJ5e9155wUJe"' ] &&
    get "$rpc/chains/main/blocks/head/header" | grep -Fq "$protocol" &&
    get "$dal/version" | grep -Fq 'DAL_TEZOS_SNET_2026-12-18T11:00:00Z'
}
check_chain || { echo 'Snet endpoint or protocol mismatch' >&2; exit 1; }

# Each volume has one new consensus-only identity. Never import the manager.
if [ ! -e "$wallet" ]; then
  mkdir -m 700 "$wallet"
  client gen keys consensus --sig ed25519 >/dev/null
fi
test -s "$wallet/secret_keys"
pk=$(client show address consensus | awk '/^Public Key: edpk/ {print $3}')
echo "$pk" | grep -Eq '^edpk[1-9A-HJ-NP-Za-km-z]{50}$' || exit 1
echo "Snet consensus public key $pk"
echo "Waiting for $delegate to assign this key on Snet"
# Start as soon as the assignment is pending so Octez sees the cycle transition.
while ! get "$rpc/chains/main/blocks/head/context/delegates/$delegate/consensus_key" | grep -Fq "$pk"; do
  sleep 15 9>&-
done
check_chain
echo "Starting Snet remote baker for $delegate"
ready_to_resume() {
  check_pool_on_restart
  test -s "$wallet/secret_keys" &&
    check_chain &&
    get "$rpc/chains/main/blocks/head/context/delegates/$delegate/consensus_key" | grep -Fq "$pk"
}
. /usr/local/lib/snet-supervise.sh
run_baker() {
  exec octez-baker -d "$wallet" -E "$baker_rpc" run remotely consensus \
    --liquidity-baking-toggle-vote pass --dal-node "$dal" --record-state
}
. /usr/local/lib/snet-pool.sh
start_pool /usr/local/bin/snet-pool
supervise run_baker
