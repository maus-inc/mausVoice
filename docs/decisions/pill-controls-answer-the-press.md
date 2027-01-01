# A side control answers the press and the pointer, not only the hover

Date: 2026-12-28
Status: accepted

## Context

The pill's Pause and Cancel discs sit outside the capsule. Each backend painted
them from a hover sample, so the pointer brightened a disc and nothing else
reached it. Three separate gaps produced that.

`pointer_down` is a body-press latch. GTK's `begin_press`, macOS's `mouse_down`
and Windows's `WM_LBUTTONDOWN` each set it only after the body hit test passes,
because every rule that reads it is about dragging the body. A press that began
on a disc left it false.

The control paint read that same flag, so a held control had nothing to paint
from and no tone to reach for.

The cursor came from the body too. Windows had put a hand over its buttons all
along, because its cursor asked its drawn regions. GTK and macOS asked only the
body hit test, so the same control showed the desktop arrow on two platforms and
a pointing hand on the third.

The missed-release backstops then inherited the same mistake. GTK's
`clear_pin_if_released` and `release_pointer_if_button_up`, and macOS's
`release_pointer_if_button_up`, all gated on `pointer_down`, so a press on a disc
whose release event was lost had no backstop at all.

## Decision

A control answers the press and the pointer on every backend.

- One raw latch, `button_held`, is set at the press before the body test and
  cleared when the gesture ends. `pointer_down` keeps its body-only meaning.
- `control_alpha(over, pressed)` in `rust_pill_shared::controls` owns the three
  tones, rest 0.52, hover 0.72, pressed 0.36, and `control_paint` owns the 0.94
  press scale. No backend keeps its own numbers.
- The clear belongs to the gesture teardown (`finish_pointer_gesture` on GTK,
  `end_drag`'s callers on macOS and Windows), so every path that ends a press
  drops the latch.
- Both missed-release backstops answer the raw latch, not `pointer_down`.
- `interaction::control_under_pointer` answers the cursor from the regions each
  backend already publishes, so GTK and macOS show the pointing hand without
  growing a region table of their own.
- A held drag outranks the control, and `pr28-contracts` pins the shape of that
  chain on macOS. The control branch goes inside the held arm, not ahead of it.

## Why not a pressed state on `pointer_down`

Widening `pointer_down` to every press would change what `refuses_the_click`,
`press_arm` and both backstops mean. Each of those rules is about the body, and
the flag is the thing that keeps a control press from becoming a body click. A
second latch states the new question instead of overloading the old one.

Measured from the GTK pill under Xvfb by sampling a disc's ring away from its
centre, where the glyph and the cursor do not reach: rest 0.52, hover 0.72,
pressed 0.36, then 0.52 again on slide-off while still held. The 0.94 scale is
asserted by a unit test and is visible in the frames.

## Consequences

Makes easy: a control can be pressed, held and cancelled like any other button,
and a new backend gets the three tones and the hand by calling two shared
functions. Two GTK cases pin the backstops, and reverting
`clear_pin_if_released` to `pointer_down` fails
`a_control_press_with_a_lost_release_is_cleared_by_the_motion_path`.

Makes hard: there are now two latches that both mean "a button is down", and
each new rule has to say which it wants. The backstops showed the cost of
getting that wrong. A press on a control still cannot drag, so a user who
pushes the pill from a disc gets a click, not a move.

The clip and the scenario that produced it are
`docs/visual-verification/pill-scenarios/pill-control-press.json`.

## Correction, 2026-12-28: the release has an origin, and the press has no ramp

Three gaps survived the first pass, each found by asking what the rule looks like
from the other side of the gesture.

Windows painted its controls with `pointer_down`, which a control press never
sets, so its discs had no press feedback at all. The macOS paint read the right
latch, which is why the same rule looked correct on two platforms and dead on the
third. `control_paint` now takes `ControlInput`, a struct with named fields, so a
renderer cannot pass the body latch again: a positional bool swapped places
silently, and two adjacent bools invited it.

The tones answered the pointer and the button but not where the press began. A
press on Cancel, slid off and released over the body, hit-tested the release point
and started dictation, so a cancelled gesture became a recording. `release_may_run`
now drops a release that crossed between the body and a disc in either direction.
A press on the body released over Pause no longer pauses either, because a button
answers only the press that began on it.

The press scale was a step with no clock behind it, and nothing said so. A
control that eases in over 200 ms reads as a machine catching up, and at 24 logical
pixels the 6% shrink is 1.4 pixels of travel, so the step is the right answer and
the reason is now recorded in `control_press_scale`. Reduced motion keeps the tone
and drops the shrink, which is the part of a press that moves. `control_alpha`
applies its own `over` conjunction, since the doc claimed that rule while only
`control_paint` implemented it.

Measured from `pill-press-timing.json`, recorded at 60 fps and sampled on a 5x5
patch inside the disc, clear of the glyph and the cursor: hover 184, pressed 88,
rest 133, each held for dozens of frames with no intermediate value, and every
change one frame wide. 184/255 is 0.72, 88/255 is 0.34 and 133/255 is 0.52, so the
discs on screen carry exactly the shared constants.

One finding from the same capture is not fixed here and belongs to the tone ladder
rather than to the press. The hover fill, 184, is 1.98:1 against a white desktop
and the white glyph on it is the same 1.98:1, so a hovered disc nearly vanishes on
a light wallpaper. Rest 3.69:1 and pressed 7.11:1 both pass. Changing the ladder is
a design decision for the human, not a defect to patch silently.

## Correction, 2026-12-28: the pressed reading was 92, and the ladder is now fixed

The pressed figure above, 88, was read from the MP4 the encoder writes beside the
frames. The lossless still in `screenshots/` reads 92, which is 0.36 of 255, so the
discs carried the shared constant exactly and the earlier note was measuring the
encoder. Every tone on this page now comes from a still.

The hover finding was raised on issue #428 and is fixed. The ladder is one set of
tones for all three renderers, and it sits dark:

| state | before | after | white glyph on the fill, before | after |
| --- | --- | --- | --- | --- |
| rest | 133 (0.52) | 92 (0.36) | 3.69:1 | 6.69:1 |
| hover | 184 (0.72) | 117 (0.46) | 1.98:1 | 4.61:1 |
| pressed | 92 (0.36) | 61 (0.24) | 6.69:1 | 10.86:1 |

Three things forced that shape rather than a preference. The discs float outside
the capsule, so their backdrop is the desktop, and the glyph is a 1.5 pixel white
stroke, which takes the 4.5:1 floor that text takes. A fill of 117, which is 0.46,
is the brightest that keeps the glyph there, so hover is a ceiling. Rest then had
to move down with it, or the hover step would be invisible. Pressed moved down
again to stay under rest.

A rim carries the edge the fill cannot. On a black desktop a 61 fill is 1.93:1 on
its own, so the disc would dissolve into a terminal window. The rim is white at
`BORDER_ALPHA` at rest and 0.5 under the pointer, the same pair the keyboard disc
beside the pill already uses, and measured on the still its peak is 137, 154 and
114, which is 6.00:1, 7.46:1 and 4.37:1 against black. The rim also gives hover a
second channel besides the tone, which matters because 25 levels of grey is a
quieter step than 51 was.

macOS painted its discs as SF Symbols, `pause.circle.fill` and its siblings, whose
marks are holes rather than paint. A hole takes the desktop's colour, so the bars
inverted with the wallpaper and a pressed control on a black desktop lost its mark
entirely. All three crates now draw the disc, the rim and the mark from
`rust_pill_shared::controls`, and the marks no longer disagree either. Windows had
dropped its cross arm to 3.0 where GTK used 3.5, and its glyph ignored the press
shrink. The disc radius was 12 on GTK and 11 on the other two, so the GTK disc
filled its target box edge to edge.

Nothing on macOS was watched running. CI compiles it and a person has to look.
