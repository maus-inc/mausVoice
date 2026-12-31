# Recording the pill on a compositor

How to record `packages/rust_gtk_pill` on a real wlroots compositor with two
outputs, so a monitor seam, a layer-shell surface and a window-manager move are
composited rather than imitated. This page is the companion to
`docs/visual-verification/pill-harness.md`: that harness runs the same binary on
Xvfb, this one runs it under sway.

The harness is `scripts/verify/sway-pill-capture.sh`.

## Why a compositor is a different question

Xvfb is an X server with no window manager and no compositor. The pill draws onto
it and the pixels come back, which answers what the pill paints. It cannot answer
three things the pill's own design depends on:

- A layer-shell surface is only composited by a compositor. On a bare X server
  the pill's translucent body has nothing behind it to blend with, so the body can
  disappear while the opaque icon survives.
- Two outputs with a seam between them are a monitor layout, and the pill's
  placement, boundary and drag logic is written against one. Xvfb presents a
  single screen, so a seam cannot exist there.
- A real pointer, moved and held, is what arms a drag. Xvfb has XTEST, so it can
  move a pointer, but the composited result of the move needs a compositor to be
  visible.

sway is a wlroots compositor. With `WLR_BACKENDS=headless` it runs with no GPU,
no seat and no physical display, and `WLR_HEADLESS_OUTPUTS=2` gives it two
outputs that a config places side by side. That is enough for all three
questions, and `grim` reads the composited result back from the server.

## Prerequisites

The operator installs these. The script checks for them and stops with a message
rather than installing anything:

```bash
apt-get install sway grim xwayland x11-utils xdotool ffmpeg gifsicle
```

The pill binary comes from `scripts/verify/pill-harness.mjs build`, which puts it
at `/tmp/pill-target/debug/mausvoice-gtk-pill`.

## Two modes

```bash
scripts/verify/sway-pill-capture.sh \
  --binary /tmp/pill-target/debug/mausvoice-gtk-pill \
  --out /tmp/pill-sway --mode phases
```

`phases` runs the pill as a native Wayland client on its layer-shell surface and
steps it through recording, loading, paused and recording again, with live levels.
The clip shows the shipped body and waveform over a two-output desktop.

```bash
scripts/verify/sway-pill-capture.sh \
  --binary /tmp/pill-target/debug/mausvoice-gtk-pill \
  --out /tmp/pill-sway-drag --mode pointer
```

`pointer` runs the pill as an X client under Xwayland and drives a long-press drag
with `xdotool`, from the middle of the right output to the left edge of the left
output. The sway config floats the pill window, so the drag moves the pill rather
than tiling it.

Each run leaves `frames/`, `times.txt`, `pill.log`, `clip.gif` and `clip-opt.gif`
in the output directory. Frames are paced from the measured timestamps, because
`grim` runs at about 20 fps rather than at a fixed rate.

## What the pointer mode can and cannot show

A drag only arms in `Phase::Idle`. `tick_long_press` in
`packages/rust_gtk_pill/src/pill.rs` returns early for any other phase, so a press
during recording is a click on whatever control sits under it. The script sends
`{"type":"phase","phase":"idle"}` before it presses for that reason.

In idle the pill paints a resting line about 48x6 px, so a clip of an idle drag
changes almost no pixels and encodes to a few kilobytes. That is the design, not a
failed capture. The evidence that the drag happened is in `pill.log`:

```text
{"type":"position_changed",...,"monitor":{"x":800.0,"y":0.0,"width":800.0,"height":900.0}}
{"type":"hover","hovered":true}
{"type":"position_changed",...,"monitor":{"x":0.0,"y":0.0,"width":800.0,"height":900.0}}
```

The second event is the pill re-homing onto the left output after the drag. Quote
the log beside the clip rather than implying the clip shows a deformation that a
six pixel line cannot show.

## Environment limits, measured here

- Native Wayland has no pointer in this sandbox. `swaymsg -t get_seats` reports
  `capabilities: 0` with no devices, `/dev/uinput` is absent and `mknod` is
  denied, so no virtual pointer can be created. A real pointer exists only on the
  Xwayland path, which is what `pointer` mode uses.
- There is no GPU. `WLR_RENDERER=pixman` is set for software rendering, and the
  capture is a software composite. A blur, a shadow or a colour-space effect that
  needs the GPU is not exercised here.
- `wf-recorder` refuses a region that spans two outputs, so the script captures
  with `grim` in a loop instead of recording a stream.
- Xwayland starts lazily. Its socket is `/tmp/.X11-unix/X0`, outside
  `XDG_RUNTIME_DIR`, and it appears only after the first X client connects. The
  script waits for the wayland socket and then sets `DISPLAY=:0`.
- A stale sway from an earlier run keeps `:0` and answers instead of the new one,
  which silently gives the wrong monitor layout. Kill sway by its exact command
  line before a run, and check `xrandr --listmonitors` in the log.

## Scan the whole frame

A band-limited scan produced a false negative here once: the idle pill sat at
y 594 inside a 600x396 window, while the scan covered only the bottom 100 px of a
900 px screen, and the pill was reported as not painted at all. Measure the whole
frame and compare against the background values of both outputs before drawing a
conclusion about whether the pill painted.

## What this does not replace

The macOS and Windows pills in `packages/rust_macos_pill` and
`packages/rust_windows_pill` need their own host. This harness records the GTK
pill only, and a clip from it is not evidence about either of the others.
