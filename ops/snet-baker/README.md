# Snet Baker RPC Pool

The worker runs a single remote Octez baker. The existing disk lock, signing
history, consensus identity, chain checks and DAL endpoint remain in place.
Never start another signer to test an RPC change.

The Go helper binds an ephemeral IPv4 loopback port and forwards requests to
the fixed Snet RPC over verified HTTPS. Only upstream connections are pooled.
Responses are never cached. Streams flush immediately and cancel when the
client disconnects. Startup and restart checks still use direct HTTPS.

If the proxy fails its chain check, the baker uses direct RPC. After a signer
exit, the supervisor waits for the old process to finish and rechecks the
identity before allowing a restart. A dead proxy or two exits within 120
seconds select direct RPC for the remainder of that worker's lifetime.

## Verification

Run these in this directory. Tests use local servers and mock processes.

```sh
CGO_ENABLED=0 go test pool.go pool_test.go
go vet pool.go pool_test.go
sh test-pool.sh
sh test-supervise.sh
```

Check the worker log for `Snet RPC pool ready`, then verify new attestations
and sTEZ registration on the active chain. The helper reports cumulative
counts for its first three minutes and every 15 minutes thereafter.
Compare differences between two samples from the same process.
`rpc_tx_bytes` measures encrypted writes to the RPC. `network_tx_bytes`
is a best-effort counter for all non-loopback interfaces in the container's
network namespace. Neither is the billing meter. Use Render's complete
hourly outbound bandwidth points for cost comparisons.

If a rollback is needed, revert the release on the baker branch and redeploy
the same worker. Keep the original disk and its latest signing history.
