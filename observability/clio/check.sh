#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Clio check failed at line $LINENO" >&2' ERR
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
from=1735689600000
to=1735689630000
limits=(--profile constrained --max-wall-ms 5000)
scan=(--dir "$tmp/logs" --service liveview --from "$from" --to "$to" "${limits[@]}" --json)

clio --version
clio capabilities --json | jq -e '
  .profile == "cel-v1" and .source == "log_fs" and
  (.track | index("consecutive") != null) and (.replay | index("recompute") != null)
' >/dev/null
clio ingest --stream "$tmp/logs" fixtures/events.ndjson 2>"$tmp/summary" || {
  cat "$tmp/summary" >&2
  exit 1
}
jq -e '.committed == 8 and .failed + .input_errors + .rejected + .oversized_lines == 0' "$tmp/summary" >/dev/null

echo "Checking LiveView schema"
clio schema "${scan[@]}" | jq -e '
  .coverage == "complete" and .records == 8 and
  .paths["attributes.scope.name"].types.string == 8 and
  .paths["attributes.event_type"].types.string == 3 and .paths.msg.types.string == 8
' >/dev/null

for plan in plans/*.toml; do
  echo "Checking $plan"
  clio plan check --file "$plan" --json | jq -e '.ok' >/dev/null
  clio plan explain --file "$plan" --json >/dev/null
  result="$tmp/$(basename "$plan" .toml).json"
  clio plan run --file "$plan" "${scan[@]}" >"$result"
  jq -e '
    .coverage == "complete" and .reasons == [] and .track_loss == {} and
    (.results | length == 1) and (.results[0].overflow == false) and
    all(.results[0].values[]; .quality == "final" and .coverage == "complete"
        and .population.unknown == 0)
  ' "$result" >/dev/null
done
jq -e '.results[0].values | map_values(.value) == {
  records: 8, server_errors: 1, forward_failures: 2,
  client_events: 3, client_errors: 1, audio_waits: 1
}' "$tmp/health.json" >/dev/null
jq -e '.results[0].values.pairs.value == 1' "$tmp/forwarding.json" >/dev/null

# Exclude the first warning. The remaining rejection alone cannot form a pair.
clio plan run --file plans/forwarding.toml --dir "$tmp/logs" --service liveview \
  --from 1735689612000 --to "$to" "${limits[@]}" --json |
  jq -e '.coverage == "complete" and .results[0].values.pairs.value == 0' >/dev/null

echo "Checking rule admission and replay"
config=rules/forwarding.toml
clio rule check --config "$config" --json | jq -e '.ok' >/dev/null
clio replay --config "$config" --rule liveview-forwarding --mode recompute \
  --dir "$tmp/logs" --since "$from" --until "$to" --json | jq -e '
    .coverage == "complete" and .quality == "final" and .reasons == [] and
    .health.gaps == 0 and .health.late == 0 and .population.valid == 5 and
    [.transitions[] | [.evaluation_time, .firing]] ==
      [[1735689620000, true], [1735689630000, false]]
  ' >/dev/null
echo "LiveView Clio checks passed"
