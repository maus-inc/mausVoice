# The recording harness

How to drive the simulated desktop and record what an agent did, with a cursor
that is visible and a click you can watch land. This page is the practical
companion to `docs/visual-verification/README.md` section 2b and to
`.agents/skills/ui-capture/SKILL.md`: that page owns what a recording has to
prove, this page owns the commands and the failure modes.

## What the simulated desktop is

`pnpm --filter desktop dev:preview` serves the real desktop app on port 1420: the
real components from `apps/desktop/src`, the real router, the real MUI theme, and
the real routing and state code. The one thing replaced is the native layer: a
fake Tauri bridge answers `invoke` calls with seeded data, so the app runs in a
plain browser.

That is why a recording needs no installer and no native binary:

| A capture needs | Where it comes from |
| --- | --- |
| The app's own pixels | the preview server on 1420 |
| A desktop window and its chrome | the app's own title bar and sidebar |
| Seeded history, a signed-in user | the preview runtime's fixtures |
| A visible pointer and click ripple | `scripts/overlay.js`, installed before first paint |
| A browser | `scripts/verify/install-chromium.mjs`, fetched from npm |
| Media encoding | `ffmpeg`, `ffprobe`, `gifsicle` |

Nothing is downloaded from a browser CDN, and nothing is added to `package.json`.
The desktop bundle is never built, so a UI change can be demonstrated in about a
minute instead of after a Tauri build.

A recording uses this surface only. `apps/preview` on 5193 is the component
catalogue for static inspection and stills; it has no app state or router, so a
storyboard there cannot prove the real path, and `ui-harness record` refuses it.

## Setup, once per sandbox

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter desktop dev:preview            # leave this running, port 1420
node scripts/verify/ui-harness.mjs setup
node scripts/verify/ui-harness.mjs doctor
```

`setup` puts two things outside the repository:

- Chromium in `/tmp/chr` through `install-chromium.mjs`, from the npm registry.
  The sandbox cannot reach `cdn.playwright.dev` or `dl.google.com`, which is why
  `playwright install` fails here and this path does not.
- `playwright-core` in `/tmp/ui-capture-deps`. `capture.mjs` requires it at load
  time and resolves modules from its own folder, so `NODE_PATH` is what connects
  the two.

`--ignore-scripts` matters: the first `pnpm install` without it dies on
`chromedriver`'s postinstall, which calls `googlechromelabs.github.io`, a host this
sandbox cannot reach. The JS toolchain the preview needs does not depend on those
postinstalls.

`doctor` checks every prerequisite and prints the fix for each one that is missing,
so a failed recording can be diagnosed before the storyboard is blamed.

## The bundled storyboards

```bash
node scripts/verify/ui-harness.mjs storyboards
```

| Storyboard | What it walks |
| --- | --- |
| `desktop-home-history.json` | The full history, Home reached through the sidebar, a scroll to Recent transcriptions, View all, a scroll through History, and one transcript's details dialog |
| `desktop-home-odometer.json` | Home, the Simulate a dictation button, the totals rolling after a dictation, and rolling again |
| `desktop-settings-tour-a.json` | Settings from the sidebar, then Overview, Dictation, AI and models, Shortcuts |
| `desktop-settings-tour-b.json` | Overview, then Appearance, Privacy and data, System, Account |
| `desktop-caption-band-tour.json` | One long clip: Home as the plain page it is, Dictionary, History, Styles, Help, then every Settings section clicked and scrolled. It breaks the fifteen-second rule on purpose, for a walkthrough that asked for one video |

The tour is two clips because of the fifteen-second rule, not because it is two
flows. Record both when the change is the settings surface.

## Record one

```bash
node scripts/verify/ui-harness.mjs record \
  docs/visual-verification/storyboards/desktop-home-history.json
```

The command runs the three stages the skill defines and prints where to look:

```text
[harness] recorded
  gif        .qa-artifacts/desktop-home-history/out.gif  (3119KB)
  inspect    .qa-artifacts/desktop-home-history/review/inspect-sheet.png
  report     .qa-artifacts/desktop-home-history/review/validate-report.json
```

Artifacts stay under `.qa-artifacts/`, which is ignored. A recording is not
committed; a GIF reaches the pull request through the pin and delete commit in
`docs/visual-verification/README.md` section 4.

Options: `--out DIR` to choose the artifact folder, `--width PX` to set the GIF
width (default 1100, which keeps a fifteen-second clip near 3MB).

## The storyboard steps that matter here

The full schema is `.agents/skills/ui-capture/references/storyboard.md`. The four
that decide whether a clip reads:

- `move` glides the pointer to a target over `ms` milliseconds. Under 400ms the
  move crosses the screen in two frames at 25fps and reads as a jump.
- `click` presses, holds, releases and leaves a ripple. It glides first, so pair a
  `click` with a `move` on the same selector only to slow the approach down.
- `scroll` wheels at the current pointer position, so move the pointer over the
  region you want scrolled first. The app's shell scrolls `main`, not the window.
- `dismiss` closes overlapping announcements. It targets
  `[data-tip-card="true"]` by default and never fails when there is nothing to
  close; it spends its whole attempt budget, so a card that mounts a beat after
  the route settles is still caught.
- `colorScheme` and `reducedMotion` set what the page is told the system prefers:
  `"dark"` records the dark theme, `"reduce"` records the reduced-motion branch.
  Both default to what the repository's stills already use, light and motion on.
- A storyboard's `url` must be on the app's origin, `http://127.0.0.1:1420`. The
  capture browser runs without a sandbox, and a storyboard is a file in the tree,
  so an arbitrary `url` would make a recording a way to reach anything the sandbox
  can reach. `record` refuses any other origin.
- `--out` must name a directory inside `.qa-artifacts` or `/tmp`, not one of those
  roots itself: the recording clears the directory it resolves to, and a symlink
  that points outside is refused too.

Selectors that survive a copy change, in the order to prefer them:

| Surface | Selector |
| --- | --- |
| Sidebar entries | `nav[aria-label="Dashboard navigation"] [role="button"]:has-text("History")` |
| Settings rail | `nav.settings-layout-navigation a[href="/dashboard/settings/system"]` |
| A transcript's actions menu | `[data-transcription-row='transcription-email'] button[aria-haspopup='menu']` |
| The Home history block | `#home-recent-transcriptions-heading` |

Prefer `href` and `data-*` attributes over visible text: the text is translated, so
a text selector stops matching the moment the app runs in Spanish.

## What goes wrong, and the fix

| Symptom | Cause | Fix |
| --- | --- | --- |
| `MODULE_NOT_FOUND: playwright-core` | `NODE_PATH` is not set | `node scripts/verify/ui-harness.mjs setup`, or export `NODE_PATH=/tmp/ui-capture-deps/node_modules` |
| `No Chromium found` | `/tmp/chr` was wiped between turns | re-run `setup`; it is idempotent and takes about five seconds |
| `encode: ffprobe not found` | `ffmpeg` and `ffprobe` are separate binaries in the vendored payload | put both on `PATH` |
| `pnpm install` dies on `chromedriver` | its postinstall calls a blocked host | `--ignore-scripts` |
| A tip card covers the rows | announcements mount per route, after the page settles | add a `dismiss` step after each navigation, and again after a scroll |
| The sheet never shows the last screen | old `validate.mjs` sampled `frames/12` apart and stopped short of the end | fixed: the sheet now includes the final frame |
| A blank frame after a navigation | the wait was shorter than the route transition | raise that page's `wait` to 900ms or more |
| The GIF is choppy | the capture rate fell below the encode rate on a loaded host | lower the viewport, or accept it: `timeline.json` records the measured rate |
| A clip passes `validate.mjs` and shows the wrong screen | the mechanical checks cannot read pixels | open the inspect sheet and the named screenshots and read them |
| The click ring/ripple drew in the top-left corner | a scale keyframe dropped the positioning translate on the same node | fixed: `.marker` wrapper holds position, child holds scale; the `click-position` check guards it |
| A selector matched several elements | the capture clicked the first match, which may be inert | read `ambiguous` in `timeline.json` and tighten the selector |

Two environment notes worth knowing before they look like defects:

- The preview prints a `Typekit fails softly` snackbar when the display font
  cannot load. It clears on its own in a few seconds and is a preview-environment
  message, not a product state. It may cross one frame of a settings clip.
- A capture on this sandbox runs at about 20 to 25 frames per second, not the 60
  the storyboard asks for, because two vCPUs are encoding JPEGs while the app
  renders. The GIF still plays at wall-clock speed and the click still reads; the
  measured rate is in `timeline.json` and the encode uses it.

## Reading the result

Mechanical checks first, then the vision read, which nothing automates:

1. Open `review/inspect-sheet.png`. Twelve frames including the last one, so the
   final state is in the image. Check that the caption names the screen under it,
   and that the cursor is on the control it claims. When the capture recorded
   click geometry, `click-position` already confirms the indicator centered on
   each point; older captures and the pill harness record none, so that check is
   absent and the vision read is the only confirmation. Either way the vision
   read confirms the click did what the flow claims.
2. Open `screenshots/*.png`, one per named state, at full size. The sheet is a
   sample; the stills are the states you claimed.
3. Open `out.gif` and watch it once at speed. A clip that passes every check can
   still show the wrong screen or a click that misses.
4. Record what you saw in the pull request, per `docs/visual-verification/README.md`
   section 6, and name any surface you could not capture.
