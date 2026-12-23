# Recording the native pill

How to record `packages/rust_gtk_pill` itself, on a real X display, in a sandbox
with no desktop. This page is the companion to `docs/visual-verification/harness.md`:
that one records the browser-rendered app, this one records the GTK overlay that
sits above everything else on a person's screen.

The harness is `scripts/verify/pill-harness.mjs`.

## Why the pill needs its own harness

The pill is Cairo and GTK. It has no DOM, no page, and no accessible tree, so the
browser pipeline cannot see it at all. The tempting substitute, an HTML card that
looks like the pill, is not evidence: it is a second implementation that drifts
from the Rust layer the moment either changes, and nothing in the review catches
the drift.

So this harness starts an X server, runs the compiled binary inside it, drives it
over the same stdin protocol the real host uses, and captures the pixels the
server receives. Nothing about the pill is re-created: the binary, its fonts, its
animations, and its IPC parsing are the shipped ones.

| A pill capture needs | Where it comes from |
| --- | --- |
| The pill's own pixels | `packages/rust_gtk_pill`, built against the vendored GTK sysroot |
| A display to draw on | `Xvfb` from `system/debian12-dev-sysroot` on the vendor branch |
| The host's messages | JSON lines on stdin, the vocabulary `packages/rust_gtk_pill/test.sh` already drives |
| A GTK stack to link | `libgtk-3`, `libgtk-layer-shell`, Cairo, Pango in the same sysroot |
| A toolchain | Rust 1.88.0 and 1114 vendored crates from `rust/` on the vendor branch |
| Window geometry | `xdotool` from `system/tools/bin` |
| Frames | `ffmpeg -f x11grab`, the same encoder the browser harness uses |

Nothing is downloaded from a package mirror, nothing is added to `package.json`,
and the desktop app is never built, so a pill change can be recorded in about
twenty seconds instead of after a Tauri build.

This harness records the GTK pill, which is the one that runs on Linux. The macOS
and Windows pills in `packages/rust_macos_pill` and `packages/rust_windows_pill`
need their own host and their own capture, and cannot be recorded from this
sandbox; say so in the pull request rather than implying a cross-platform capture.
It is also not a CI gate. It needs sudo for two links and about 700MB of downloads,
so it is an agent-driven procedure, run when a change touches the pill.

## Setup, once per sandbox

```bash
node scripts/verify/pill-harness.mjs setup     # sysroot, Rust, crates, X tools, xkb links
node scripts/verify/pill-harness.mjs build     # the pill, about 90 seconds cold
node scripts/verify/pill-harness.mjs doctor    # every prerequisite, with the fix for each
```

`setup` puts everything under `/tmp/pill-vendor` and builds into `/tmp/pill-target`.
Never move any of it into the workspace: the sandbox snapshots the workspace, and
the sysroot alone is 1.5GB extracted.

Two of its steps need root and are the two that people rediscover the hard way:

- `Xvfb` compiles its keymap with `xkbcomp` at the path baked into the server, and
  reads `xkeyboard-config` from `/usr/share/X11/xkb`. Neither exists in this
  sandbox, so the server exits with `Failed to activate virtual core keyboard`.
  `setup` links `/usr/bin/xkbcomp` and `/usr/share/X11/xkb` at the sysroot copies.
  Both links are idempotent.
- The sysroot ships the GTK stack, so a build needs `PKG_CONFIG_PATH` pointing at
  both `usr/share/pkgconfig` (which holds `xproto.pc` and `renderproto.pc`, without
  which even `cairo.pc` fails to resolve) and `usr/lib/x86_64-linux-gnu/pkgconfig`,
  plus `PKG_CONFIG_SYSROOT_DIR` so the linker looks inside the sysroot.
  `build` sets all three.

`doctor` checks the display pieces, the toolchain, the built binary, `ffmpeg`'s
x11grab device, `gifsicle`, the caption font, and the bundled scenarios. Run it
before blaming a scenario.

## The bundled scenarios

```bash
node scripts/verify/pill-harness.mjs scenarios
```

| Scenario | What it shows |
| --- | --- |
| `dictation-phases.json` | The dictation pill idle, recording with a style name and live levels, transcribing, then idle again |
| `assistant-conversation.json` | The compact panel, a voice turn, transcription, reasoning, a tool call, and a streamed answer |
| `assistant-permission-typing.json` | A tool permission prompt, its resolution, typed input, and the panel closing back to the pill |
| `toasts.json` | A plain notice, one with an action button, an error toast, and an early dismissal |
| `flame.json` | The streak flame igniting, holding its message, and burning out |
| `fireworks.json` | The milestone celebration launching, blooming, and falling away |

Each is under fifteen seconds, because a reviewer watches a short clip. A flow
that does not fit belongs in a second scenario.

## Record one

Build the binary first. `record` runs the existing `target/release` binary and does not rebuild it:

```bash
node scripts/verify/pill-harness.mjs build
node scripts/verify/pill-harness.mjs record \
  docs/visual-verification/pill-scenarios/dictation-phases.json
```

The command starts a display, waits for the pill to report ready, captures the
screen at 30fps, drives the steps, then runs the same encode and validate stages
the browser harness uses, so one review habit covers both surfaces:

```text
[pill] recorded
  gif        .qa-artifacts/pill-dictation-phases/out.gif  (503KB)
  inspect    .qa-artifacts/pill-dictation-phases/review/inspect-sheet.png
  report     .qa-artifacts/pill-dictation-phases/review/validate-report.json
```

Artifacts land beside the browser captures, under `.qa-artifacts/`, which is
ignored. A recording is not committed; it reaches the pull request through the
pin-and-delete flow in `docs/visual-verification/README.md` section 4.

For caption validation, the harness decodes the delivered GIF on a regular time
grid and records each caption's end in `timeline.json`. This matters when the
last caption ends before the blank tail, and when GIF optimization merges still
frames into longer holds. Missing or stale GIF samples fail the caption check
when OCR is available. The inspection sheet and subtitle strip also sample the
GIF's decoded frames at evenly spaced indices, always including the first and last. With
unequal frame delays, those samples are not evenly spaced in time. They cannot prove behavior on
a real window manager or on macOS and Windows.

Options: `--out DIR`, `--width PX`. `PILL_DISPLAY` chooses the X display number,
default `99`.

## What a scenario says

A scenario is the pill's stdin script plus the narration a recording needs.

```json
{
  "name": "pill-dictation-phases",
  "description": "Dictation pill across its three phases",
  "screen": { "width": 640, "height": 400 },
  "focus": { "width": 320, "height": 200, "scale": 2 },
  "fps": 30,
  "steps": [
    {
      "caption": "Recording, Professional style selected",
      "label": "02-recording",
      "send": [
        { "type": "style_info", "count": 3, "name": "Professional" },
        { "type": "phase", "phase": "recording" }
      ],
      "levelsMs": 2400
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `send` | Messages written to the pill's stdin, in order, as JSON lines |
| `pointer` | Pointer actions on the live pill window, run after `send`: `move` to the absolute screen pixels `x`/`y` (measured from a recorded idle frame; falls back to the window centre plus `dx`/`dy`), `down`, `up`, or `wait` for `ms`; every action settles for `after` milliseconds (default 30) so the next one lands on a painted frame. Press feedback and the long-press states are pointer-driven, so a scenario that only writes stdin cannot show them |
| `levelsMs` | While this step runs, emit microphone levels at 15Hz, the way the host does, so the waveform moves |
| `holdMs` | Hold the state with no messages, so it can be read. It also moves the clock: an effect with a fixed lifetime has to fit inside the holds after it. The flame runs five seconds, so a hold that pushes the burn-out between two steps leaves no frame of it |
| `caption` | The subtitle drawn under the frame for this step |
| `label` | Save `screenshots/<label>.png` for this step |
| `sampleAt` | Where in the step that still is taken, `0` to `1`, default `0.6`. Lower it when the animation peaks early |
| `screen` | The X screen to run, default `640x400`. Raise the height for the celebrations, which throw particles above the pill |
| `focus` | Crop and zoom the subject: `width` and `height` of the crop, taken from the screen's bottom centre, and `scale` to enlarge it |

The message vocabulary is the one `packages/rust_gtk_pill/test.sh` drives and the
host actually sends: `visibility`, `style_info`, `phase`, `levels`, `window_size`,
`assistant_state`, `toast`, `dismiss_toast`, `fireworks`, `flame`, `quit`. Read
that script for a working example of every message, including the assistant
payloads with messages, streaming, and permissions.

## Recording a pointer gesture

`record` drives the pill with stdin messages, and a gesture the pointer has to
make, such as dragging the pill into a screen edge, is not a message. A step
takes a `drag` object for that: the harness presses, holds, travels, dwells and
releases with `xdotool` on the display it is capturing. Its caption covers the
whole step, including the release and settle, so it must describe the whole
gesture rather than say the button is held throughout.

```json
{
  "caption": "Pressed and held, so the drag arms",
  "drag": {
    "from": [640, 775],
    "to": [4, 775],
    "pressHoldMs": 700,
    "moveMs": 320,
    "dwellMs": 260,
    "settleMs": 1100
  }
}
```

`from` and `to` are screen pixels. The times above are the ones
`pill-scenarios/drag-to-edge.json` uses; `runDrag`'s defaults are
`700`/`300`/`220`/`900`. A press becomes a drag on movement past `DRAG_SLOP` as
well as on the hold, so `pressHoldMs` only has to clear the 0.45s long press when
the step is testing hold-based arming: a step that travels further than 8px arms
the drag on its own, which is what `pressHoldMs: 0` relies on. `dwellMs` is a
stationary hold before release; it does not trigger positional motion. Release
starts the settle. `steps` defaults to 12 and must be an integer from 1 to 200;
each step injects a separate pointer move. Durations may be zero.

On failure the harness retries release up to three times before stopping its
children. If it still cannot confirm release, it quarantines the display lock
and refuses later recordings on that display. Release the button manually or
reset the display, then remove the lock named in the error before retrying.
A failed release command does not itself confirm that the button is up.

A scenario that drives the pointer also wants `"cursor": true`. The capture is
`x11grab`, whose `-draw_mouse` has to be on for the cursor to be in the frames at
all, because the cursor is not part of the root window. With it on, the stills
either side of a release show the closed hand while the button is down. After
release, the cursor is an open hand over a draggable body and an arrow off it;
the edge scenario is designed to release off the body. These cursor states are
visible in the frames and are not something a unit test can show.

```sh
node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/drag-to-edge.json
```

`drag-without-hold.json` is the same gesture with `pressHoldMs: 0`: it shows the
drag arms on movement rather than on the hold, and it is the one to record after
touching anything on the way into a drag.

A clip is for the eye; a claim about how far the pill moved is a measurement, and
the frames carry it. Threshold the pill's own column on a row band above the
cursor, so the pointer cannot be mistaken for its edge. Stills are wall-clock
rather than frame-locked, so a frame is evidence for a state that lasts half a
second or more; anything shorter comes from a log or from the controller's tests.

## What is exact, and what differs from a desktop

The pill's pixels are exact. The pill receives its real messages and paints with
its real renderer, fonts and animations. Three properties of the environment do
differ, and a reviewer should know them before reading a frame:

- **No compositor.** This sandbox has none, so the pill's translucent background
  and its rounded corners composite against the black root instead of a desktop.
  Everything drawn on the pill, the text, the waveform, the icons, the toasts and
  the animations, is unaffected; the body of the pill reads slightly darker than
  it does over a wallpaper. A compositor would fix it and none is vendored.
- **The X11 window path, not layer-shell.** `main.rs` re-execs with
  `GDK_BACKEND=x11` when layer-shell is unavailable, which is exactly what happens
  on this display. A change that only touches the layer-shell path needs a
  compositing Wayland session and cannot be recorded here; say so rather than
  recording the fallback and calling it the feature.
- **Synthetic microphone levels.** `levelsMs` emits the same shape of amplitudes
  the host feeds from the microphone. The waveform is the pill's own renderer;
  only the input numbers are generated, because there is no microphone.
- **No other application windows.** The display has the pill and nothing else, so a
  scenario can drive every state the *host* sends but cannot put a foreign
  application window under the pill. The window-boundary deformation is driven by a
  query against the window server, so no message can simulate it, and a clip here
  shows the undeflected pill whatever the scenario says. That path is evidenced
  instead by the raster of the draw pass in
  `docs/assets/pill-window-boundary-deformation.png`.

  Its provenance: the test `record_the_lean` in `painted_deformation_tests`
  (`packages/rust_gtk_pill`) drives the real `BoundaryRig` at 60 Hz through a drag
  that travels, meets a window edge, holds, and moves on. The synthetic window contact
  uses the real pill footprint and shared `window_contact` calculation; the recorder
  asserts the approach, press, hold and departure frames. It does not query a real window
  manager. Each frame is rendered by `crate::draw::draw_all` onto a Cairo ARGB32 surface, with `PILL_CAPTURE_DIR` set it
  is written as raw little-endian BGRA (`lean000.bgra` onward, `DICTATION_WINDOW_WIDTH` x
  `DICTATION_WINDOW_HEIGHT`), and its silhouette is asserted rather than assumed.
  The lean, window-deformation and screen-edge recorders use separate filename
  prefixes and clear only their own numbered frames. Do not run two instances of
  the same recorder into one directory at once: those writes are not locked.

  `scripts/verify/pill-capture-sheet.mjs` converts those frames to the published PNG,
  from `docs/visual-verification/pill-sheets/lean.json`, which names the
  frames and their captions. The conversion used to be done by hand and no script
  regenerated it, which meant a re-record was a redraw and the image could go stale
  with no gate to notice. To reproduce:

  The recorder draws on a display, and `cargo test` does not start one, so each
  command runs under `xvfb-run`:

  ```
  PILL_CAPTURE_DIR=$PWD/target/lean \
    xvfb-run -a cargo test --locked --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_lean
  node scripts/verify/pill-capture-sheet.mjs target/lean \
    docs/visual-verification/pill-sheets/lean.json \
    docs/assets/pill-window-boundary-deformation.png
  ```

  The two clips the pull request shows come from the same pass, through
  `scripts/verify/pill-boundary-recordings.mjs`. It plates every frame at the
  capture stride over the page's paper colour and writes
  `docs/assets/pill-window-boundary-recording.gif` from `record_the_deformation`
  and `docs/assets/pill-screen-edge-recording.gif` from
  `record_the_screen_edge_press`:

  ```
  PILL_CAPTURE_DIR=$PWD/target/deform \
    xvfb-run -a cargo test --locked --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_deformation
  PILL_CAPTURE_DIR=$PWD/target/edge \
    xvfb-run -a cargo test --locked --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_screen_edge_press
  node scripts/verify/pill-boundary-recordings.mjs
  ```

  The encoder is written by hand because GIF's image data is LZW, not a raw index
  stream. The first version skipped that step and produced two files whose headers
  read correctly and which decoded to a solid colour, which is why
  `pill-boundary-recordings.test.mjs` runs in the unit job.

  Each plate carries the **measured** lean for its own frame, computed by the script
  from the pixels it is about to draw, not copied from a log. That number is on the
  sheet because the shape is subtle by design. `CONTOUR_MAX_LEAN` is 9% of the short
  side, under 3px at full engagement and about 1px at an ordinary drag, so a caption
  reading only "leaning" would invite the conclusion that nothing happens. The top and
  bottom quarters of the ink have horizontal centroids, and a shear moves them apart
  while a symmetric squeeze leaves them coincident; that difference is the number.

Stage text is laid out with Pango, so Chinese and Korean fall back to the Noto CJK
faces, as on a desktop. Those faces are not vendored and `doctor` does not check them: a
recording machine needs them installed. A frame whose CJK characters show as empty boxes
means they are missing, and the recording must be redone.

## The Appearance loading previews

`scripts/verify/pill-loading-previews.mjs` records the five loading styles once
per locale, from the real pill, with that locale's two loading stage labels
(`Finalizing audio`, then `Transcribing`). It writes the WebP and still that the
Appearance dropdown shows, under `apps/desktop/src/assets/pill-loading/<locale>/`.

```bash
node scripts/verify/pill-loading-previews.mjs all      # scenarios, record, assets
node scripts/verify/pill-loading-previews.mjs assets zh-CN-circular   # one run
```

The pill's window is opaque, so the transparent corners are not in the capture.
Each frame is matted to its own pill outline: the pill is a stadium inside the
box of its non-black pixels, and everything outside that shape is transparent.
The box is per frame because the pill resizes as its label changes, so a single
box for the whole recording would leave an opaque margin in the narrower states.

## What goes wrong, and the fix

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Xvfb exited` with `Failed to activate virtual core keyboard` | `xkbcomp` or `xkeyboard-config` is not where the server looks | `node scripts/verify/pill-harness.mjs setup` re-links both (needs sudo) |
| `the pill never mapped a window` | the pill only shows itself after a `visibility` message, and it quits as soon as stdin reaches EOF | the harness sends one before it looks and holds stdin open; if it persists, check `doctor` and `Xvfb.log` under the configured vendor directory |
| `no window` although the pill logged `ready` | GTK titles the toplevel with the executable's basename, so a binary copied to `target/pill-head` answers to `pill-head`, not to `mausvoice-gtk-pill` | search by class or by geometry, not by a window name you assumed; `xdotool search --class ""` plus `getwindowname` lists everything that exists |
| a bare launch prints `ready`, then exits, and maps nothing | stdin was a closed descriptor, so the reader hit EOF and queued `Quit` before the first frame | hold the pipe open (`sleep 3600 > fifo &`), or drive the pill through the harness |
| `cargo build` fails in `cairo-sys-rs` | `PKG_CONFIG_PATH` is missing the sysroot's `share/pkgconfig` | use `build`, which sets the three pkg-config variables |
| `fetching ffmpeg failed` | `gh api` truncates large blobs when stdout is captured | fixed: the fetch writes through a file descriptor |
| `No such filter: 'drawtext'` | the vendored ffmpeg is a static build without freetype | fixed: captions are an ASS track rendered with libass |
| Captions exist but `validate.mjs` reports a few percent | the captions are drawn before the clip is resized, so a 20px style arrives at 10px when a 1280 capture is delivered at 640 and the strokes average below the checker's luma threshold; a clip whose pill never rests in the caption band then reads as caption-less even though every step has one | fixed: the band and the type are authored at the capture size and shrink with the frame, so the delivered proportions are unchanged and the strokes stay white |
| A still contradicts its caption | the still was taken on a segment boundary | fixed: stills are sampled inside the step, at `sampleAt` |
| The panel is clipped at the bottom | the scenario's `screen` is shorter than the pill's window | raise `screen.height`; the harness prints a warning when it does not fit |
| The celebration throws particles off the top | the crop is smaller than the animation | drop `focus`, or raise `screen.height` |
| A GIF is choppy | the display was under load while frames were captured | `timeline.json` records the measured rate; re-record on an idle host |
| `display :99 is already in use` | another recording, or a run that was killed before the fix above | `pgrep -a Xvfb`, kill the stale server, or record with `PILL_DISPLAY=101` |
| The caption is a second or two off the pill state | the clock was started after the encoder's lead-in | fixed: the clock starts with the capture, so `startMs` and the frames share an origin |
| A shape in the frames sits still for a quarter of a second and then jumps, while the animation looked smooth on the machine that ran it | the capture holds one painted shape while the pill goes on painting new ones: at a release the app's `connect_draw` ran about sixty times a second through thirteen widths (141.6 down to 120.2), and the frames showed one of them for about 300ms, with the window still and moving alike. Cause not established | do not read a sub-second shape out of the frames. Log the rect inside `connect_draw`, record the same scenario, and compare the log with the clip; the frames are evidence for states that hold half a second or more |

## What the artifacts say

`record` writes the same directory the browser harness does, plus the two files
that explain the clip:

- `timeline.json` holds what the run measured: `captureFps`, the captured frame
  count, the window geometry, the named `marks` behind `screenshots/`, and every
  caption segment with its `startMs`/`endMs`. It also carries `gif`, the file
  that was delivered and its own frame base, and `timeline[]`, the caption
  segments rewritten as `action: "subtitle"` steps in that base. `validate.mjs`
  reads `timeline[]` to OCR the caption under each segment, which is why the
  indices are in the GIF's frames and not the capture's: `encode.mjs` re-times
  the clip with `fps=`, so capture frame 40 and GIF frame 40 are different
  moments.
- `gif-frames/` holds the frames that read-back indexes, re-timed from the
  capture the same way the encoder does it. `validate.mjs` prefers them over
  `frames/` when they exist. Without `tesseract` installed it reports
  `caption text was not read back` and the rest of the checks still run.

Only one run at a time can use display `:99`, and two runs on one host would
also share `/tmp/pill-vendor`. For a second concurrent recording, give each run
its own scratch tree and display:

```bash
PILL_SCRATCH=/tmp/pill-b PILL_DISPLAY=101 \
  node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/flame.json
```

`setup` and `build` are needed once per scratch tree, so this is for a second
agent on a shared host, not for every recording. A run interrupted with Ctrl-C
kills the pill, the encoder and the display before it exits, so the next attempt
does not find the port taken.

## Reading the result

The same four steps as the browser harness, on the pill's artifacts:

1. Open `review/inspect-sheet.png` and check each frame matches the caption under
   it, and that the pill shows the state the step claims.
2. Open `screenshots/*.png`, one per named state, at full size.
3. Open `out.gif` and watch it once. An animation can look wrong in motion and
   fine as a still.
4. Record what you saw in the pull request, per
   `docs/visual-verification/README.md` section 6, and name any surface you could
   not record, with the reason.
