---
name: ui-capture
description: This skill should be used when the user asks to "record a GIF of the UI", "capture a UI change", "make a demo GIF", "record a smooth 30fps GIF to validate UI work", "show the mouse in a recording", "add subtitles to a UI recording", "record mouse actions", or when an agent must prove a UI change works by watching it rather than reading the diff, and whenever a change moves, because a still cannot show motion. Records the running app through a browser driven by playwright-core, draws a simulated mouse and a bottom subtitle bar, encodes a smooth 30fps GIF, builds the images an agent must look at before reporting, and attaches the clip to the pull request.
---

# UI capture and review

Record the running app into a smooth GIF that shows what the pointer did, then
watch the recording and confirm it makes sense. The GIF is the evidence that a
UI change works, and the review of it is the work.

This skill is for a change that a user sees and interacts with. It is not for
reading code, running unit tests, or judging design taste. Those have their own
skills. Use it when the honest answer to "does this work" is "watch it".

## GIF or still

Answer this before capturing, because it decides whether a screenshot can be the
evidence at all.

| The change | The evidence |
|---|---|
| Moves: a transition, an animation, a drag, a scroll, a dialog opening and closing, a hover state, a loading state resolving, a progress or recording indicator, a control that reports state over time | A GIF. A still cannot show motion, and a still attached in place of one is a claim the reviewer cannot check |
| Does not move: a restyle, a spacing or token change, a contrast fix, a static layout, a copy change | A still, captured through `docs/visual-verification/README.md`. Add a clip only when the change is about how it feels in motion |

A change that moves needs both: the dark frames this page's `screenshots/` step
writes, and the GIF that shows the movement. Attach the GIF beside them, then
finish the procedure in `docs/visual-verification/README.md` rather than stopping
at the encode. This skill owns steps 1 to 6 below; that page owns the inspection
language, the pull request shape, and the record of what was seen.

## What it produces

For each captured flow, under an output directory:

- `out.gif` a smooth GIF at 30fps, sized to embed in a pull request
- `out.mp4` the same clip as a video, for a reviewer who wants a scrub bar
- `frames/` every captured frame, the raw evidence
- `screenshots/` one still per named state, for static evidence
- `contact-sheet.png` the whole timeline in one image
- `review/inspect-sheet.png` twelve numbered frames for one vision read
- `review/subtitle-strip.png` the bottom caption band from every frame, stacked
- `timeline.json`, `encode-report.json`, `review/validate-report.json` machine checks

`timeline.json` also carries `clickChecks`, the rendered ring/ripple center read
back after each click, `ambiguous`, any selector that matched more than one
element, and `unverifiedClicks`, clicks whose geometry could not be attributed
because the page navigated. `validate.mjs` turns those into a `click-position`
check and warnings.

## Toolchain

The scripts need `ffmpeg`, `ffprobe`, and `gifsicle`, plus `playwright-core` and a
Chromium it can launch. `scripts/verify/ui-harness.mjs setup` installs the last two
outside the tree and `doctor` reports every missing prerequisite with its fix;
`docs/visual-verification/harness.md` is the reference page for both. What follows
is what that setup does, and why, so a failure is diagnosable.

`capture.mjs` requires `playwright-core` at load time, and this repository
deliberately has no browser dependency of its own, so install the automation
library outside the tree and point `NODE_PATH` at it:

```bash
npm install --prefix /tmp/ui-capture-deps playwright-core
export NODE_PATH=/tmp/ui-capture-deps/node_modules
```

`NODE_PATH` is what lets `capture.mjs`, which resolves modules from its own
directory, find a package that lives in `/tmp`. Without it the script exits on
`MODULE_NOT_FOUND` before it reaches the browser. Never `pnpm add` it into the
workspace: the tree must not gain a browser dependency for a recording, and a
`node_modules` under this skill folder changes its hash.

Install the media tools when they are missing:

```bash
sudo apt-get install -y ffmpeg gifsicle      # Debian/Ubuntu
brew install ffmpeg gifsicle                 # macOS
```

On the Linux x86-64 agent sandbox, where no Debian mirror is reachable, the vendored
toolchain branch in `AGENTS.md` carries all three in `system/tools/bin`; follow its
`FETCH.md` and they are on `PATH`. `ffmpeg` and `ffprobe` are separate binaries there,
unlike the Debian package that ships both, and `encode.mjs` exits 3 rather than writing a
GIF it cannot read back when `ffprobe` is missing: fetch both. The same tree carries
`tesseract` (G19) and Chromium 156 (G25) for the OCR and browser steps below. It carries
no Node runtime and no `playwright-core`, so the `/tmp` install above is still required
there.

`tesseract-ocr` is optional. When it is installed, `validate.mjs` reads each
caption back with OCR and compares it to the storyboard, which is the strongest
automated proof that the clip shows what it claims. Install it with
`sudo apt-get install -y tesseract-ocr` or `brew install tesseract`. Without it,
that one check is skipped and the report says so; the vision read still applies.

Chromium resolves through `PLAYWRIGHT_CHROMIUM_PATH` first, then the Playwright
bundled browser, then `@sparticuz/chromium`, then a few well-known paths. On a
sandbox with no browser of its own, point `PLAYWRIGHT_CHROMIUM_PATH` at the
vendored one:

```bash
export PLAYWRIGHT_CHROMIUM_PATH=<vendor>/system/tools/bin/chromium
```

The vendored `chromium` is a shim that sets `LD_LIBRARY_PATH` for the payload's own
libraries, so it starts without the host's NSS and NSPR; `PLAYWRIGHT_SANDBOX_LIBS`
is only for a bare binary that needs them supplied separately.

## The native pill

The pill in `packages/rust_gtk_pill` is a GTK overlay with no DOM, so this
pipeline cannot record it, and an HTML imitation of it is not evidence. It has its
own harness, which runs the compiled binary on an `Xvfb` display and captures the
server's pixels:

```bash
node scripts/verify/pill-harness.mjs setup    # once per sandbox
node scripts/verify/pill-harness.mjs build
node scripts/verify/pill-harness.mjs record \
  docs/visual-verification/pill-scenarios/dictation-phases.json
```

It drives the same stdin protocol the host uses, then runs this skill's `encode.mjs`
and `validate.mjs` unchanged, so a pill clip produces the same artifacts and is
reviewed the same way. A pill change is always motion, so it is always a GIF.

Read `references/pill.md` before writing a scenario, and
`docs/visual-verification/pill-harness.md` when something will not start. The one
environment limit to state in the report: this sandbox has no compositor, so the
pill's translucent body composites against black and only the X11 window path runs.

## Workflow

Run the six steps in order. Steps 3 and 4 are mechanical. Steps 1, 2, 5 and 6 are
where the judgement is.

### 1. Prepare the app

Capture the branch's live work, not a mock of it. Start the app the way the repo
does and leave it running:

```bash
pnpm --filter desktop dev:preview            # the app against the mocked Tauri layer, port 1420
pnpm --filter @maus-inc/preview dev          # the component catalogue, port 5193
```

Capture `dev:preview` for anything a person meets in the app. The catalogue has no
routes of its own beyond a demo page per component group, so it is the surface for a
demo group that has no app route. Add `?previewPopup=hidden` to keep the preview-only
toolbar out of the frame, and pick the scenario the change affects.

Run `node scripts/verify/ui-harness.mjs doctor` first. It checks the app on 1420,
the browser, `playwright-core` resolution and the media tools, and prints the fix
for each one that is missing, so a failed recording is diagnosed before the
storyboard is blamed.

Confirm the flow works before you record it. `pnpm --filter @maus-inc/preview test`
covers the preview surface, and `scripts/verify/` holds the screenshot harness that
already walks the settings pages and the microphone dialog. Reuse their URL variables,
seeded states and selectors; do not invent a parallel harness. A capture of a broken
flow wastes an encode and teaches nothing.

### 2. Write the storyboard

A storyboard is JSON that lists the steps of one flow. Copy
`examples/example-storyboard.json` and edit it. Each step is one action, run in
order, while the capture loop records frames underneath.

```json
{
  "name": "settings-shortcuts-switch",
  "url": "http://127.0.0.1:1420/dashboard/settings?previewPopup=hidden",
  "viewport": { "width": 1280, "height": 800 },
  "steps": [
    { "action": "badge", "text": "settings-shortcuts-switch" },
    { "action": "subtitle", "text": "Settings opens on the first page" },
    { "action": "wait", "ms": 700 },
    { "action": "screenshot", "label": "settings-open" },
    { "action": "subtitle", "text": "Select the Shortcuts page" },
    { "action": "move", "selector": "nav.settings-layout-navigation >> a:has-text(\"Shortcuts\")", "ms": 600 },
    { "action": "click", "selector": "nav.settings-layout-navigation >> a:has-text(\"Shortcuts\")" },
    { "action": "wait", "ms": 700 },
    { "action": "dismiss" },
    { "action": "screenshot", "label": "settings-shortcuts" },
    { "action": "subtitle", "text": "Open the hotkey shortcuts" },
    { "action": "move", "selector": "#setting-hotkey_shortcuts", "ms": 500 },
    { "action": "click", "selector": "#setting-hotkey_shortcuts" },
    { "action": "wait", "ms": 900 },
    { "action": "screenshot", "label": "hotkey-shortcuts" }
  ]
}
```

The action set is in `references/storyboard.md`. The ones that matter most:
`move` glides the cursor to a target, `click` presses and releases with a
ripple, `hover`, `drag`, `dblclick`, `type` and `scroll` cover the rest of the
mouse and keyboard. `subtitle` sets the caption. `screenshot` saves a labelled
still. `wait` holds a state long enough to read. A storyboard can also set `colorScheme: "dark"` and `reducedMotion: "reduce"`, so
the dark theme and the reduced-motion branch are settings of the capture rather
than separate flows. `dismiss` closes an overlapping
tip card or announcement and reports how many it found still open.

Point `selector` at a real control using the repo's role and text locators. A
capture where the cursor lands beside the button is a failed capture, not a
rendering quirk. Check the control exists on the page you navigated to: a
`[role="switch"]` is on the rows that toggle a setting, not on the rows that open
a dialog, and a selector that matches nothing fails the whole clip after the
capture has already run. `dismiss` before a screenshot on any page a tip can
land on; it reports `0 left`, and it always spends its attempt budget (about a
second at the defaults), so budget that into the fifteen.

Write one storyboard per flow, and keep each under about fifteen seconds. A
reviewer watches a short clip. Split a long flow into two clips.

### 3. Capture

```bash
node scripts/verify/ui-harness.mjs record docs/visual-verification/storyboards/desktop-home-history.json
```

That is the harness: it checks the prerequisites, runs the three stages with the
env each one needs, and prints what to inspect. To run a stage by hand, or to
record a storyboard that lives elsewhere:

```bash
node .agents/skills/ui-capture/scripts/capture.mjs storyboard.json --out .qa-artifacts/capture
```

This launches Chromium, installs the overlay before the first paint, runs the
storyboard, and writes viewport frames at up to 60fps. Capture at 60 and encode
at 30: the extra frames are what make the encode smooth rather than stuttery. On a
two-vCPU sandbox the measured rate lands near 20 to 25fps, which `timeline.json`
records and the encode follows; the clip still plays at wall-clock speed.

Three storyboards ship in `docs/visual-verification/storyboards/`, one for Home
and its history and two for the settings sections, and `storyboards` lists them.
Copy one rather than starting from an empty file: the selectors in them are the
ones that survive a copy change.

### 4. Encode

```bash
node .agents/skills/ui-capture/scripts/encode.mjs .qa-artifacts/capture --width 1100
```

Two-pass palette generation, then `gifsicle -O3`. The encode reads
`timeline.json` for the measured capture rate, so the GIF plays at wall-clock
speed. Keep the GIF under 10MB; GitHub renders that inline. If the report warns
the file is larger, re-run with `--width 900 --max-seconds 12`.

### 5. Watch it, then report

This is the step that makes the skill worth running. Run the validator, then
open the images it writes and read them.

```bash
node .agents/skills/ui-capture/scripts/validate.mjs .qa-artifacts/capture
```

The validator writes `review/inspect-sheet.png`, twelve frames spread across the
whole clip and including the last one, `review/subtitle-strip.png`, and a
`validate-report.json` with mechanical checks: the clip moves, the moving
frames are at 30fps, the length is sane, the caption band is present, and, with
`tesseract` installed, the caption text reads back as the storyboard text. When
the capture recorded click geometry, `click-position` also confirms each
indicator stayed on its target; captures that record none, such as the pill
harness, skip that check rather than pass it. Those checks prove the clip moves,
is smooth and says the right words, and where geometry was recorded, that it
clicks where it claims. They cannot prove the pixels show the right screen. That
part is a vision read, and it is required.

The sheet is a sample of twelve frames; the `screenshots/` stills are the named
states you claim. Open both, and open the still for each state that matters.

Open both images and answer every question:

- Does each frame match the step it claims? The subtitle names the step, so a
  caption over the wrong screen is a finding.
- Does the cursor land on the intended control, and is the click ripple on it?
- Do the captions read as correct, legible English, and in the right order?
- Does the changed state actually appear? The before and after must differ in
  the way the change promises.
- Is anything clipped, overlapping, or scrolled out of view at this viewport?

Write the answers into the report. A capture that passes the mechanical checks
but shows the wrong thing is a failed capture. Fix the storyboard or the code
and re-run. Never attach a GIF you have not looked at.

### 6. Attach it to the pull request

A GIF that stays in `.qa-artifacts/` is not evidence a reviewer reaches. Embed it
in the pull request description, above the folds, beside the dark frames, using
the pin-and-delete commit flow `docs/visual-verification/README.md` §4 describes:

- Stage `out.gif` under `docs/assets/`, commit it as a pin commit, and record that
  commit's full SHA.
- Embed `https://github.com/maus-inc/mausVoice/raw/<pin-sha>/docs/assets/<name>.gif`
  in the description as a markdown image. Never `raw/HEAD/...`, which resolves to
  the default branch and 404s on a feature branch.
- Delete the file with `git rm` in the very next commit, and check the pinned URL
  still returns `200` or `302` with
  `curl -s -o /dev/null -w '%{http_code}' <url>`.
- Keep the GIF under 10MB, or GitHub links it instead of playing it inline.
- Re-capture and re-pin after any edit that changes what the clip shows, exactly
  as a still is re-captured. The description must show the head, not an earlier
  commit.
- `scripts/ci/check-visual-evidence.mjs` counts a GIF as an image, so it satisfies
  the unfolded-image requirement. It cannot tell a still from a recording of a
  change that moves: that judgement is yours, and it is why this step exists.

Then finish `docs/visual-verification/README.md` §3 to §6 on the recording, not
only on the stills. The clip is looked at, its measurements and what it showed are
recorded in the folded verification block, and every surface that could not be
recorded is named with its reason.

## Rules

- Capture the live branch, never a mock of it. The point is to see the real app.
- One flow per clip, under fifteen seconds.
- Every clip carries a subtitle that names the step, so the clip explains itself
  without the diff.
- The mouse must be visible and must land on the controls it acts on. A cursor
  that misses is a wrong capture.
- Watch the output. The mechanical checks are necessary and not sufficient.
- A change that moves gets a GIF. A still in its place is a claim the reviewer
  cannot check.
- Attach the clip to the pull request description, pinned above the folds and
  deleted in the next commit. A recording kept only under `.qa-artifacts/` is
  evidence nobody reads.
- Do not edit the overlay to hide a real defect. If the UI is wrong, that is the
  finding.
- Keep the artifacts out of git. Write under `.qa-artifacts/`, which is ignored.

## When a capture cannot run

Say so and say why, in the report. A blocked browser, a missing `ffmpeg`, or a
route behind auth that the mock does not serve are all reportable outcomes.
Describe what you tried and what could not be shown. An honest gap beats a
fabricated GIF.

## Additional resources

- `references/storyboard.md` the full storyboard schema, every action, and the
  field each one takes.
- `references/pill.md` the native pill: when it needs its own harness, the
  scenario fields, and the rules that keep a pill recording honest.
- `references/troubleshooting.md` choppy output, oversized GIFs, cursor
  desync, missing fonts, and the sandbox browser.
- `scripts/overlay.js` the mouse, ripple and subtitle overlay, installed as an
  init script.
- `scripts/capture.mjs`, `scripts/encode.mjs`, `scripts/validate.mjs` the three
  pipeline stages.
- `examples/example-storyboard.json` a working storyboard for this repo.
- `docs/visual-verification/harness.md` setup, the simulated desktop, the bundled
  storyboards, and every failure mode with its fix.
- `docs/visual-verification/storyboards/` the recorded flows this repo ships.
- `docs/visual-verification/pill-harness.md` the native pill's harness: the Xvfb
  display, the sysroot build, the scenarios, and every failure mode with its fix.
- `docs/visual-verification/pill-scenarios/` the recorded pill flows this repo
  ships.
