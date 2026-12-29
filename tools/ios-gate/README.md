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
started: `update` needs 400 seconds in one piece, `large_library` 420, a known simulator 280 and a
new one, which prepares itself for minutes, 500.

| Suite | What it does |
| --- | --- |
| `probe` | Reports versions and what is missing. Installs nothing. |
| `functional` | `checks.py`: first paint, cold starts, shelf return and position, tap window, cold resume, safe areas, keyboard, change of chapter, status bar, playback sheet, background audio, offline reading and offline narration; on iPhone and iPad; on iPhone also `large.py`, chapters during an update of a large library. The old bundle runs seven of them, as a control or for comparison, and only informs. |
| `update` | Old app with narration, interrupted download, new bundle, rollback, update again, cold start; content, settings, position and playback must survive. |
| `perf` | `perf.py`: frame gaps of 15 interactions, old and new in alternating order, idle and while content synchronizes. |

## Result

Exit 0: complete and passed. 1: failed. 2: out of budget, stopped by a signal, or
undecided because the Mac stood still; call again with the same cache. `DIR/gate.json` is always valid:

```json
{"ok": true, "complete": true, "step": "", "tests_passed": 0, "tests_failed": 0,
 "tests_skipped": 0, "build_ms": 0, "test_ms": 0, "notes": ["failures first"]}
```

Next to it: `perf-table.log`, the raw `*.json`, `*.log`, and up to 16 pictures
of what failed. `<device>-shelf-return-<bundle>.json` holds the touches, clicks
and native-shell messages around each tap. When the app stops answering,
`hang-<device>-<n>-*.log` holds samples of the app, of its web process and
of WebKit's network process, which answers questions about storage, the app's log and the state of the Mac's audio service.
When a launched app never opens its bridge, `not-up-<device>-<n>-*.log` holds the
launch, the processes, the port, the app's log, and its crash report or a sample. `<device>-tap-window-*.json`
and `<device>-first-paint-*.json` hold what those checks recorded. When an update
does not arrive or its reader does not start, `iphone-update.json` (or `-rollback`,
`-second-update`) says how far it came: what the app asked of the server, the
versions and files the shell holds, the stages of the page's start, and whether the
native host and IndexedDB still answer. Finished work is kept per suite as long as its inputs (sources,
gate, machine) stay the same. After a complete call that failed, the next one
repeats what failed and still names the earlier failure in the notes; `perf`
adds two runs to the failed cases instead of discarding any.

`update` tells its whole story in every call, also after it has passed, so call it
again for another pass. The notes count the complete passes and name every earlier
story that did not pass; a changed gate or source starts the count again.

## A Mac that stands still

After a boot the gate waits, for at most 120 seconds, until half of the cores were
idle three times in a row, and a note says how long that took. The load average is
recorded with it and at the start of every part, but not waited for: it falls minutes
after the work is done, and a VM can report hundreds while everything answers at once.
Nothing is excused by it. The gate first shuts down its own simulators (`lv-gate-*`)
that an earlier call left running. It names any other one and leaves it alone.

`mac.json` records the Mac at the start of a suite and at every failure: display,
power, load, memory and the busiest processes, and for a failure also whether the
page got frames and timers and was visible (`pulse`). A watch beside the suite
measures how late the gate's own clock is and, except during `perf`, how long a
program takes to start that does nothing.

A failure becomes `UNDECIDED`, never passed, only with proof from outside the
reader and within the step that failed: the clock was 3 seconds late, that program
took 5 seconds, the system took 10 seconds to create WebKit's web process, or the
display sleeps and the page gets no frames. The next call repeats that part. High
load alone proves nothing: such a failure stays a failure. When a display sleeps
or its timer allows it to, `caffeinate` keeps it on until the call ends, and a
note says so. When a sheet does not go away, `<device>-sheet-stays.json` tells
which touches the page received.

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
- `skipped` means that the Simulator or this Mac cannot decide, not that it
  passed. The next call after a complete one repeats what was skipped because
  the Mac could not play sound.
- `tap_window` swipes back and taps 250, 300 or 400 ms later, 21 times. Sooner is
  not possible: iOS finishes the synthetic swipe only then, so a touch of its own
  arrives after 210 to 240 ms whatever was asked. It says nothing about a faster
  person, except that the page's `ready` time is part of the remark. A round counts
  only if the finger came down within 40 ms of that delay; touch events carry the
  time, and a tap that the page never saw is placed by when it was sent. It fails
  when a tap is lost after the page said that it is ready. A tap before that is
  held back by the native shell on purpose and only reported.
- `first_paint` judges what a person sees. Until React's first commit that is the
  static splash; the page under it has no theme yet.
- `cold_start` starts old and new in turn, ten times each after one start that does not
  count, and fails if the new median to the shelf is more than 300 ms over the old one.
  Old and new alternate with every start, so a busy moment of the Mac that lasts longer
  than one start meets both. Starts 1 second over the old median are counted for each
  version and named, never dropped, but do not fail by themselves. Each is named with
  its clock time, its longest step and what the Mac did meanwhile: idle time, disk,
  load and the processes with the most CPU time. `<device>-cold-start.json` has this
  for every start. The steps come from the `lv-boot` marks, which the old bundle does
  not have. A long time without a frame means a busy page or a slow Mac; a page that
  only waits for an answer keeps drawing.
- `keyboard` taps the search field 20 times, in turn 0.3 and 1.0 seconds after the
  keyboard has closed, and fails if it loses the focus once or if a tap does not arrive.
  Only a tap after 0.3 seconds that never reaches the page is reported with its count
  and does not fail: the old bundle has it too, probably because iOS still removes the
  keyboard. After 1 second it fails.
  `<device>-keyboard-<bundle>.json` holds the touches, focus changes, calls of
  `blur()`, sizes and page changes of each tap, and the remark says what took the
  focus. Sizes are layout height/visual height/offset/scroll position.
- `chapter_switch` reads one text chapter, opens an audiobook and goes from there to
  another text chapter, once by the address, as Back does, and once by the button. It
  looks at the reader in every frame and fails if the text read before shows again,
  or if the first way loses the position. Reading positions arrive 1.5 seconds late.
  `<device>-chapter-switch-<bundle>.json` has what was shown and when. The old bundle
  has this defect and only informs.
- Every check opens chapters by their address. A chapter that goes away within 1.2
  seconds after it was shown, or a page that is loaded anew then, fails the check, for
  either bundle: a person would see it flash, and nothing loads the page then on purpose.
- Every switch of `update` first proves that the version it starts from still runs, and
  names both versions and the time; `iphone-switches.json` has them. After the cut the
  server offers the old bundle again, or the app would update itself unwatched.
- `perf` does not judge a quick tap after returning to the shelf: `openclose` waits 1.5
  seconds with both bundles. The old one never says that the shelf has painted, and the
  shell then holds back touches for 1.2 seconds. `shelf_return` and `tap_window` judge it.
- `update` compares each narration file by size and SHA-256 with what was there
  before, and first waits until every file equals the server's and none has come for
  5 seconds. `iphone-narration.json` also keeps the modification time. That is not
  compared: the shell sets it to now whenever it loads a file.
- `status_bar` taps the status bar in a chapter, on the shelf and with a sheet open. The
  tap is an event of the system, as a finger's: iOS keeps it and asks the native shell.
  A page that stays fails, and the remark says whether iOS did not ask the shell or the
  page did not follow. The app is built from the checkout for both bundles, so the
  native half is always the new one.
- `large_library` writes a made-up library of about 31,000 bodies, 150 MB and 32,000
  paths (`tools/large-library`) into the app's database, publishes an edition that
  changes half of the books, and opens twelve chapters from the moment the app has the
  manifest: once with the network gone, once online. It fails if a chapter does not
  open within 25 seconds, if the second slowest takes 300 ms longer than the second
  slowest without an update, or the slowest 1.5 seconds longer than the slowest: a
  single slow one is the Mac's. The old bundle opens none after the network is gone.
  `just library-gate` in `nix develop .#webkit` tells the same story on Linux, in
  WebKit without the app, over the whole update including its downloads.
- `cold_resume` delays the server's reading positions by 1.5 seconds. Without
  the delay the old bundle passes, too: on loopback the server's rows arrive
  before the reader restores the position.

## How it works

- `app/` is built once, with the old bundle embedded. The bundle under test is
  written to the app's container, where an over-the-air update would put it.
  Rust's debug assertions are off, because with them the shell ignores updates.
- `backend.py` runs the server of the checkout on loopback, with its store in the
  cache directory and the synthetic library of `library.py`; `shims.py` stands in
  for speech synthesis and `ffmpeg`. Both web bundles talk to this one server. `netlib.Origin` relays to the server and can throttle
  content or cut an update.
- `touch/` is a UI test that performs touches with exact timing on request; the
  app's loopback bridge (debug configuration) evaluates JavaScript.
- On a Mac whose sound output also has input channels, the Simulator asks for the
  microphone, and without a person playback hangs. The gate then skips the playback
  checks with that reason, and `hang-<device>-<n>-permission.log` holds the evidence.
  Reading offline and the update story are judged without playback. Once the owner
  of the Mac has decided about "SimulatorTrampoline", the next call tries again.
- On the sandbox VM, and on no other Mac, `prompt.py` answers that one prompt with
  "Don't Allow", as the VM's owner decided. After the simulator has booted, a call
  plays once, waits at most 30 seconds for the prompt, and presses the button that
  has this title if the prompt's text and tccd's log both name the Simulator and the
  microphone. It never presses "Allow", answers nothing else, changes no permission
  database and asks for no access: without Accessibility access a note says so and
  the checks are skipped as above. Afterwards playback has to move while the page
  answers. The checks stay skipped only if the app was asked to play and a sample shows
  it hanging in the audio libraries. An app that does not come up at all is started
  once more, which the notes say, and never blamed on the microphone.
  The notes say what was answered;
  `microphone-permission.log` and `screenshots/mac-prompt-*.jpg` show it. `probe`
  reports, without causing a prompt, whether all this is possible.
- The tests of the app's Swift models run before the app is built.
- Loopback ports 4160, 4161, 4164, 4170 and 4171 must be free.

`test_gate.py` tests arguments, budget, resuming, signals, output limits and
the comparison on any system; `just test` runs it.
