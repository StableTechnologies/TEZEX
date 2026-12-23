#!/bin/sh
# Offline tests. No wallet, Octez, signing volume or network required.
set -eu
cd "$(dirname "$0")"
. ./supervise.sh
tmp=$(mktemp -d)
trap 'rm -f "$tmp/calls" "$tmp/guards" "$tmp/stopped"; rmdir "$tmp"' EXIT
export tmp
# Simulate a stream loss, then normal completion. The old child must
# be gone before the guard runs, and the next child must get identical args.
(
  ready_to_resume() {
    previous=$(tail -1 "$tmp/calls")
    if kill -0 "$previous" 2>/dev/null; then return 1; fi
    echo checked >> "$tmp/guards"
  }
  supervise sh -c '
    test "$1" = "--record-state" || exit 9
    echo $$ >> "$tmp/calls"
    test "$(wc -l < "$tmp/calls")" -eq 2
  ' mock --record-state
)
test "$(wc -l < "$tmp/calls")" -eq 2
test "$(wc -l < "$tmp/guards")" -eq 1
# A failed identity/chain guard must never launch another process.
(
  ready_to_resume() { return 1; }
  supervise sh -c 'echo $$ >> "$tmp/calls"; exit 1' && exit 2
  test "$?" -eq 1
)
test "$(wc -l < "$tmp/calls")" -eq 3
# A stop must propagate to the baker without starting a new one.
(
  ready_to_resume() { return 1; }
  supervise sh -c '
    trap "echo stopped > \"$tmp/stopped\"; exit 0" TERM
    echo $$ >> "$tmp/calls"
    while :; do sleep 1; done
  '
) &
parent=$!
for n in 1 2 3 4 5; do
  if [ "$(wc -l < "$tmp/calls")" -eq 4 ]; then break; fi
  sleep 1
done
kill -TERM "$parent"
wait "$parent"
test -s "$tmp/stopped"
test "$(wc -l < "$tmp/calls")" -eq 4
echo 'Restart, identity guard and shutdown passed.'
