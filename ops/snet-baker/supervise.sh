# Sourced after the exclusive signing-volume lock has been acquired.
# Octez 26.1 --keep-alive leaves a mempool monitor running after reconnect.
# Keep the lock in this shell and reap the old process before replacement.
supervise() {
  child=
  stopping=0
  trap 'stopping=1; if [ -n "$child" ]; then kill -TERM "$child" 2>/dev/null || :; fi' TERM INT
  delay=1
  while [ "$stopping" = 0 ]; do
    started=$(date +%s)
    "$@" &
    child=$!
    if [ "$stopping" = 1 ]; then kill -TERM "$child" 2>/dev/null || :; fi
    status=0
    wait "$child" || status=$?
    if [ "$stopping" = 1 ]; then
      wait "$child" 2>/dev/null || :
      return 0
    fi
    child=
    if [ "$status" = 0 ]; then return 0; fi
    if [ "$(( $(date +%s) - started ))" -ge 60 ]; then delay=1; fi
    echo "Baker exited ($status). Rechecking Snet before a clean restart in $delay s." >&2
    sleep "$delay" &
    child=$!
    wait "$child" || :
    child=
    if [ "$stopping" = 1 ]; then return 0; fi
    # Failed guards return control to Render, never start an unchecked signer.
    ready_to_resume || return 1
    if [ "$delay" -lt 16 ]; then delay=$((delay * 2)); fi
  done
}
