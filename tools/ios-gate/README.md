# The iOS Simulator gate

Checks the web reader where it really runs: in the app's WKWebView, on a Mac,
with real touches. It compares the checkout (**new**) with a fixed earlier
revision (**old**, `OLD_REVISION` in `build.py`) on the same machine.

```bash
python3 -B tools/ios-gate/gate.py --suite probe|functional|perf|update \
    --out DIR --cache DIR --budget-s SECONDS
```

It needs Apple Silicon, Xcode with an iOS Simulator runtime, and network access
to public download sites. It uses only the system's Python 3, no Nix, no
secret and no graphical session. `gate.py` fetches everything else, pinned by
SHA-256 in `build.py`, into the cache. The cache also holds the gate's own
simulators' identifiers, builds and unfinished results; keep it between calls.

Give a call 720 seconds. Work that does not fit in the rest of a budget is not
started: `update` needs 370 seconds in one piece, a known simulator 280 and a
new one, which prepares itself for minutes, 500.

| Suite | What it does |
| --- | --- |
| `probe` | Reports versions and what is missing. Installs nothing. |
| `functional` | `checks.py`: first paint, shelf return and position, cold resume, safe areas, keyboard, status bar, playback sheet, background audio, offline; on iPhone and iPad. The old bundle runs two of them as a control and only informs. |
| `update` | Old app, interrupted download, new bundle, rollback, update again, cold start; content, settings, position and playback must survive. |
| `perf` | `perf.py`: frame gaps of 15 interactions, old and new in alternating order, idle and while content synchronizes. |

## Result

Exit 0: complete and passed. 1: failed. 2: out of budget or stopped by a
signal; call again with the same cache. `DIR/gate.json` is always valid:

```json
{"ok": true, "complete": true, "step": "", "tests_passed": 0, "tests_failed": 0,
 "tests_skipped": 0, "build_ms": 0, "test_ms": 0, "notes": ["failures first"]}
```

Next to it: `perf-table.log`, the raw `*.json`, `*.log`, and up to 16 pictures
of what failed. `<device>-shelf-return-<bundle>.json` holds the touches, clicks
and native-shell messages around each tap. When the app stops answering,
`hang-<device>-<n>-*.log` holds samples of the app and its web process, the
app's log and the state of the Mac's audio service. Finished work is kept per suite as long as its inputs (sources,
gate, machine) stay the same. After a complete call that failed, the next one
repeats what failed and still names the earlier failure in the notes; `perf`
adds two runs to the failed cases instead of discarding any.

## Reading the numbers

- Numbers compare old with new on one machine. Never compare two machines.
- A frame gap is the time between two `requestAnimationFrame` calls in the
  page. It does not see frames that only the compositor drops.
- A case fails when its median p95 or p99 is worse by more than half a frame
  or a frame and by 30 %, when all its gaps together lose more time per loop,
  when all its longest gaps exceed the old ones, when a steady scroll has
  periodic gaps, or when an interaction gets lost.
- A worse p99 is only a remark when gaps lose no more time per loop (± 5 ms) and
  the longest is no longer than before: then one gap was split into several.
- `skipped` means that the Simulator cannot decide, not that it passed.

- `cold_resume` delays the server's reading positions by 1.5 seconds. Without
  the delay the old bundle passes, too: on loopback the server's rows arrive
  before the reader restores the position.

## How it works

- `app/` is built once, with the old bundle embedded. The bundle under test is
  written to the app's container, where an over-the-air update would put it.
  Rust's debug assertions are off, because with them the shell ignores updates.
- `backend.py` runs the server, PostgreSQL and a small object store on loopback
  with the synthetic library of `library.py`; `shims.py` stands in for speech
  synthesis and `ffmpeg`. `netlib.Origin` relays to the server and can throttle
  content or cut an update.
- `touch/` is a UI test that performs touches with exact timing on request; the
  app's loopback bridge (debug configuration) evaluates JavaScript.
- Loopback ports 4160 to 4163, 4170 and 4171 must be free.

`test_gate.py` tests arguments, budget, resuming, signals, output limits and
the comparison on any system; `just test` runs it.
