# Recording the native pill

The pill is a GTK overlay, not a web page. The browser pipeline in this skill
cannot see it, and an HTML imitation of it is not evidence. Record the real
binary instead.

Reference page: `docs/visual-verification/pill-harness.md`. This file is the short
version: when to reach for it, the commands, and the rules that keep a pill
recording honest.

## When to use this instead of the browser pipeline

| The change | Harness |
| --- | --- |
| Anything in `packages/rust_gtk_pill`, `packages/rust_pill_shared`, or pill geometry, drawing, animation, IPC parsing | `scripts/verify/pill-harness.mjs` |
| The desktop app's screens behind the pill | `scripts/verify/ui-harness.mjs` |
| Both, because the change crosses the bridge | record both, and say in the pull request which clip shows which surface |

A pill change is always motion, so it is always a GIF: the waveform reacts, the
panel opens, the toasts arrive and leave, the flame burns. A still cannot show
that, and a still of a pill is easy to fake, so a GIF is the only useful evidence.

## Commands

```bash
node scripts/verify/pill-harness.mjs setup      # once per sandbox: sysroot, Rust, crates, X tools
node scripts/verify/pill-harness.mjs build      # the pill binary, ~90s cold
node scripts/verify/pill-harness.mjs doctor     # every prerequisite, with the fix for each
node scripts/verify/pill-harness.mjs scenarios  # the bundled flows
node scripts/verify/pill-harness.mjs record \
  docs/visual-verification/pill-scenarios/dictation-phases.json
```

`record` runs display, capture, encode and validate, and prints the GIF, the
inspect sheet and the report. Everything it installs lives under
`/tmp/pill-vendor`, and it builds into `/tmp/pill-target`; never move either into
the workspace. `timeline.json` records the measured rate, the named stills and
the captions in the delivered GIF's own frame base, and `gif-frames/` holds the
frames that caption read-back indexes. Two runs at once on one host need
`PILL_SCRATCH` and `PILL_DISPLAY` each; `docs/visual-verification/pill-harness.md`
has the command.

## Writing a scenario

Copy a file from `docs/visual-verification/pill-scenarios/`. A step is the pill's
stdin message plus the narration:

```json
{
  "caption": "Recording, Professional style selected",
  "label": "02-recording",
  "send": [
    { "type": "style_info", "count": 3, "name": "Professional" },
    { "type": "phase", "phase": "recording" }
  ],
  "levelsMs": 2400
}
```

- `send` is the host's message stream, in order. The vocabulary is the one
  `packages/rust_gtk_pill/test.sh` drives: `visibility`, `style_info`, `phase`,
  `levels`, `window_size`, `assistant_state`, `toast`, `dismiss_toast`,
  `fireworks`, `flame`, `quit`.
- `levelsMs` keeps the waveform moving for that long, at the rate the host uses.
- A scenario may end with `quit`; when it does not, the harness closes the pill
  itself. Sending `quit` is the tidier ending, because the pill exits on its own
  rather than being signalled.
- `holdMs` holds a state so it can be read.
- `caption` is the subtitle; every step needs one that names what is on screen.
- `label` writes `screenshots/<label>.png`. Add `sampleAt` (`0` to `1`) when the
  interesting instant is early in the step, as with the celebrations.
- `screen` is the X screen, default `640x400`. Raise the height for animations
  that throw particles above the pill.
- `focus` crops and zooms: a `width` and `height` taken from the screen's bottom
  centre, where the pill anchors, plus a `scale`.

Keep one scenario under fifteen seconds, like any other clip.

## Rules

- Record the shipped binary. Never substitute a drawing, a screenshot of a mock,
  or a hand-placed rectangle for the pill.
- The microphone levels are generated, because the sandbox has no microphone.
  That is the input to the pill, not a redraw of it. Say so when the waveform is
  the thing being demonstrated.
- Say when the environment is the limit: this sandbox has no compositor, so the
  pill's translucent body composites against black, and only the X11 window path
  runs here. If a change is layer-shell-only, it cannot be recorded this way.
- Watch the GIF. The validator proves it moves and carries captions; it cannot
  prove the pill shows the right state.
- Attach it through the pin-and-delete flow in
  `docs/visual-verification/README.md` section 4, the same as a browser clip.

## Failure modes

`docs/visual-verification/pill-harness.md` carries the full table. The three that
cost the most time:

| Symptom | Cause |
| --- | --- |
| `Failed to activate virtual core keyboard` | `xkbcomp` and `xkeyboard-config` are not linked; re-run `setup` |
| The pill never maps a window | it only shows itself after a `visibility` message |
| The panel is clipped, or the animation leaves the frame | the scenario's `screen` or `focus` is too small |
