#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Vela check failed at line $LINENO" >&2' ERR
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
from=1735689600000
to=1735689630000
limits=(--profile constrained --max-wall-ms 5000)
scan=(--dir "$tmp/logs" --service liveview --from "$from" --to "$to" "${limits[@]}" --json)

vela --version
vela capabilities --json | jq -e '
  .profile == "cel-v1" and .source == "log_fs" and
  (.track | index("consecutive") != null) and (.replay | index("recompute") != null)
' >/dev/null
# The fixture is an unsealed file of a format-2 stream.
mkdir -m 700 "$tmp/logs"
echo '{"format":2,"retain_seconds":0,"rotate_seconds":3600,"segment_bytes":4194304,"max_bytes":67108864,"zstd_level":3}' \
  >"$tmp/logs/policy.json"
cp fixtures/events.ndjson "$tmp/logs/active-00000000000000000001.jsonl"

echo "Checking LiveView schema"
vela schema "${scan[@]}" | jq -e '
  .coverage == "complete" and .records == 8 and
  .paths["attributes.scope.name"].types.string == 8 and
  .paths["attributes.event_type"].types.string == 3 and .paths.msg.types.string == 8
' >/dev/null

for plan in plans/*.toml; do
  echo "Checking $plan"
  vela plan check --file "$plan" --json | jq -e '.ok' >/dev/null
  vela plan explain --file "$plan" --json >/dev/null
  result="$tmp/$(basename "$plan" .toml).json"
  vela plan run --file "$plan" "${scan[@]}" >"$result"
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
vela plan run --file plans/forwarding.toml --dir "$tmp/logs" --service liveview \
  --from 1735689612000 --to "$to" "${limits[@]}" --json |
  jq -e '.coverage == "complete" and .results[0].values.pairs.value == 0' >/dev/null

echo "Checking rule admission and replay"
config=rules/forwarding.toml
vela rule check --config "$config" --json | jq -e '.ok' >/dev/null
vela replay --config "$config" --rule liveview-forwarding --mode recompute \
  --dir "$tmp/logs" --since "$from" --until "$to" --json | jq -e '
    .coverage == "complete" and .quality == "final" and .reasons == [] and
    .health.gaps == 0 and .health.late == 0 and .population.valid == 5 and
    [.transitions[] | [.evaluation_time, .firing]] ==
      [[1735689620000, true], [1735689630000, false]]
  ' >/dev/null
echo "LiveView Vela checks passed"
