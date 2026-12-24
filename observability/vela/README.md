# LiveView Vela operator guide

## Retiring VictoriaLogs

**Remove `LIVEVIEW_APM_VL_URL` wherever the destination has retired.**
[Server setup](../../src/bootstrap.rs) only creates that sink for a nonempty
setting. The loopback JSON-line endpoint on port 6302 occurs in an
[ignored integration test](../../src/http/policy_tests.rs). There is no
runtime default or startup connectivity probe. Check deployment configuration
for overrides before attributing warnings to a retired endpoint.

Use the existing [OTLP/HTTP JSON exporter](../../README.md#otlp-observability)
with Vela's logs endpoint and preserve the APM token policy. The legacy sink
posts enriched NDJSON and cannot be pointed at an OTLP receiver. Keeping a
dead sink alongside OTLP still blocks client export. Keep the legacy option
only for installations that require synchronous acknowledgement from a working
VictoriaLogs-compatible receiver.

- The [reader](../../web/src/apm.ts) opts in via `VITE_APM_ENABLED=true`.
  It posts up to 50 events to `/api/ingest` and acknowledges them in IndexedDB
  only on success. Failed batches can recur on subsequent flushes.
- [Ingest](../../src/http/apm.rs) limits bodies to 256 KiB and active batches
  to 1,000 events. It checks the dedicated APM header or bearer when a token
  is configured. Missing credentials without explicit open access or an
  unreadable token file disable the sink with a startup warning. Preview and
  disabled sinks accept and discard valid batches. Removing the only sink
  therefore loses telemetry even when clients see HTTP 200.
- For authenticated nonempty batches a connection error or timeout (five
  seconds) logs WARN `apm.victorialogs.failed`. A non-success response logs
  WARN `apm.victorialogs.rejected`. Both return 502 before client OTLP
  submission. [Rust tracing](../../src/main.rs) still logs locally and can
  independently export these warnings through the server queue.
- With OTLP alone, HTTP 200 acknowledges local handling. Watch stderr for
  configuration errors and cumulative queue or export drops (reported every
  30 seconds when changed). Confirm receipt in both scopes after migration.
  No warnings alone cannot establish that the reader is sending events.

## Offline regression check

From the repository root with Bash, jq and Vela 0.3.0 on PATH, run
`bash observability/vela/check.sh`. This optional check needs no collector,
credentials, production data or network. It copies eight synthetic records into
a temporary format-2 LogFs stream and removes it on exit. The fixture fixes both event
and receive time for deterministic recomputation. It models the stored form
of [LiveView OTLP logs](../../src/telemetry.rs). Server static names appear
in `msg`, client event types in `attributes.event_type`, and both scopes
in `attributes.scope.name`. Client errors have INFO severity.

The check validates schema, checks and explains both plans, asserts aggregate
results and verifies one firing and one clearing transition. The standalone
rule config contains no actions. Replay never dispatches notifications.

## Inspect retained logs

Set `STREAM` to a local LogFs stream directory and `FROM` and `TO` to UTC
epoch milliseconds a minute apart. Use the default service name or update
all service selectors together for a custom `OTEL_SERVICE_NAME`.

```bash
cd observability/vela
vela capabilities --json
scan=(--dir "${STREAM:?}" --service liveview --from "${FROM:?}" --to "${TO:?}"
      --profile constrained --max-wall-ms 5000 --json)
vela schema "${scan[@]}"
for plan in plans/*.toml; do
  vela plan run --file "$plan" "${scan[@]}"
done
vela rule check --config rules/forwarding.toml --json
vela replay --config rules/forwarding.toml --rule liveview-forwarding \
  --dir "$STREAM" --since "$FROM" --until "$TO" --mode recompute --json
```

The constrained profile uses one thread, 25% CPU, 32 MiB compute memory and
32 MiB/s reads. Keep the five-second deadline and narrow the range if coverage
is partial. Check reasons, field validity, population, quality, Track loss and
replay gaps before interpreting zero counts. Replay cannot recover queue loss.
Keep raw logs local. Share only aggregate results and omit identifiers, URLs,
free text and secrets.

- **Health** counts server errors, legacy forwarding warnings, client errors
  and audio waits across the selected interval. Counts include retries.
- **Forwarding Track** counts disjoint pairs of consecutive server forwarding
  warnings less than ten seconds apart. Other server records reset the run.
  One service key bounds state. Client records do not interrupt the run.
- **Forwarding rule** fires on two or more warnings in an aligned ten-second
  window, even with intervening server records. A nonempty server window with
  no forwarding warnings clears it. Silence freezes state. Treat the threshold
  as a diagnostic example. Clearing does not prove successful delivery.
