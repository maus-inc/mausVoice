# Motion design for mausVoice

This guide is binding for motion work. Read it with `apps/desktop/DESIGN.md`, which is
authoritative on anything a user sees, and `apps/desktop/docs/design-system-baseline.md`.
Its reusable rule is simple: motion must communicate a state, a consequence or a
spatial relationship. It must not decorate a frequent workflow and it must not delay an
action.

One numeric tension is already in the repo and is not a defect to fix here. `DESIGN.md`
gives settings and delete transitions a 120 to 180ms range, while `duration.base` is
0.2, which is 200ms. Treat `DESIGN.md` as the constraint for those two cases: use
`duration.fast` at 0.15 or `duration.exit` at 0.18 there, and leave `base` for the
surfaces where no range is recorded.

Every value named here already exists in `apps/desktop/src/styles/motion.ts`. Do not
add a new duration, easing or spring for one component without a reason and a token
update in that file. `motion.test.ts` and `motion.noHover.test.ts` cover the module.

## Choose the motion before choosing the duration

| Class     | Use it for                                                                          | mausVoice examples                                                                        | Default treatment                                                                                                  |
| --------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Immediate | Keyboard actions, hotkey capture, menus, list activation, tab and content switching | `hotkey-recorder`, conversation list activation, settings navigation, `KeyPressSimulator` | Jump cut. Keep focus and selection synchronous with the action                                                     |
| Feedback  | A small state change that benefits from acknowledgement                             | microphone press, copy-confirm, toggle thumb, disclosure chevron, `AppFab`                | `duration.fast` or `duration.base`, or `pressTransition` for a press                                               |
| Spatial   | Showing where a surface came from or which region changed                           | caption overlay entry, composer expand, `collapsingHeader`, onboarding tooltip            | `riseVariants` with `springSnappy`, or `springLayout` for a morph                                                  |
| Progress  | A real operation whose duration is unknown                                          | transcription in flight, sidecar warm-up, model load                                      | Show honest activity. No fake completion, no repeated attention grab, no motion that continues after the work ends |

## Shared timing

`duration` in `motion.ts`, in seconds:

| Token     | Value | Intended use                                            |
| --------- | ----- | ------------------------------------------------------- |
| `instant` | 0.1   | Press-down feedback, the fastest acknowledgement        |
| `fast`    | 0.15  | Small control feedback, colour change, chevron rotation |
| `base`    | 0.2   | Compact disclosure, short fade, press release           |
| `exit`    | 0.18  | Leaving. Exits are shorter than entries                 |
| `enter`   | 0.25  | Arriving, when a spring is not the right tool           |
| `draw`    | 0.42  | One illustration stroke draw, on a settled empty state  |

Entries use `enterTransition`, which is `springSnappy`. Exits use `exitTransition`,
which is `duration.exit`. Layout continuity uses `layoutTransition`, which is
`springSoft`.

An exit that is as slow as its entry reads as reluctance. Keep the asymmetry.

## Easings

| Token               | Value                    | Intended use                                                                                                |
| ------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `easeOutQuint`      | `0.23, 1, 0.32, 1`       | State changes that settle quickly and cleanly                                                               |
| `easeOutCubic`      | `0.33, 1, 0.68, 1`       | Press feedback, gentler settle                                                                              |
| `easeInOutCubic`    | `0.645, 0.045, 0.355, 1` | A move with two ends, such as a reposition                                                                  |
| `odometerRollEase`  | `0.45, 0, 0.1, 1`        | The Home metric wheel's outer width: accelerate, spin, settle                                               |
| `odometerWheelEase` | `0.24, 1.34, 0.38, 1`    | The Home metric wheel's travel: the Bencho overshoot curve, so the digit passes its detent and settles back |

Use `cssEase(points)` to turn any of them into a `cubic-bezier()` string for CSS. Do
not write a raw `cubic-bezier()` in a stylesheet or an `sx` prop.

## Springs

| Token                | Stiffness              | Damping | Mass | Use it for                                       |
| -------------------- | ---------------------- | ------- | ---- | ------------------------------------------------ |
| `springSnappy`       | 420                    | 32      | 0.8  | Default entry. Fast, no overshoot worth noticing |
| `springSoft`         | 280                    | 28      | 0.9  | Layout continuity, reordering, resizing          |
| `springLayout`       | 240                    | 18      | 1.1  | The layout morph. Deliberately underdamped       |
| `springPop`          | duration 0.3, bounce 0 |         |      | Icon swap: copy-confirm, voice-transcribe        |
| `emphasisTransition` | 550                    | 16      | 0.7  | Brief emphasis pop for a state confirmation      |

`springLayout` and `emphasisTransition` may visibly overshoot. The Home
odometer wheel overshoots on `odometerWheelEase` instead of a spring, so its
stop reads as a detent. Do not reach for an underdamped spring on any other
control the user activates often.

## Press feedback

`pressScale` is `0.97` and `pressTransition` is `duration.instant` with
`easeOutCubic`. Respond on pointer-down, not on click, so the surface answers before
the browser has finished deciding. A custom pressable surface uses these two rather
than inventing a scale.

## Enter and exit language

`riseVariants` is the shared shape: hidden at `opacity 0, y 6, scale 0.99`, shown at
`opacity 1, y 0, scale 1`, gone at `opacity 0, y -6, scale 0.99`. Content rises in and
lifts out. `fadeVariants` is the same contract with the movement removed, and it is
what a reduced-motion path uses.

Keep the distance small. Six pixels reads as a nudge; thirty reads as a slide, and a
slide needs a spatial reason.

## Reduced motion

`reducedMotionQuery` is `(prefers-reduced-motion: reduce)`. Cover both the OS media
query and any in-app preference, and do not read the preference once and cache it for
the process lifetime. A component with timers or repeated state changes must observe
preference changes live.

Under reduced motion, swap `riseVariants` for `fadeVariants`. Opacity still changes,
so the state is still communicated; the movement is what goes. Do not remove the
transition entirely, and do not leave the geometry change unannounced.

Keyboard-driven and frequent surfaces stay immediate regardless of the preference. A
reduced-motion setting is not a licence to make a menu slow.

## Touch and hover

`noHoverQuery` is `(hover: none)` and `useNoHoverPointer()` subscribes to it. Any
control whose only affordance is a hover state must carry a resting state under that
query, or it is invisible on a touch screen.

`useNoHoverPointer` shares one module-level `matchMedia` listener across every caller
through `useSyncExternalStore`. That is deliberate. MUI's `useMediaQuery` attaches a
fresh listener per call, so calling it once per rendered message in a long
transcription list adds a listener per message and they all fire on the same change.
Use the shared hook. Do not call `useMediaQuery` with `noHoverQuery` in a list item.

It assumes hover when the environment cannot answer the query, which is the safe
default: a caller that only reveals on hover then keeps its resting state rather than
hiding a control entirely.

## Short windows

`collapsingHeaderDisabledQuery` is `(max-height: 420px)`. Under it a collapsing caption
band scrolls away with the page instead of sticking, because an expanded band would
cover every focusable row. The engine and the page shell both read that one string:
the engine writes no progress under it, and the shell keys its layout rule on it. A
query that only suppresses the drawing of a scroll-driven state leaves the state itself
in place, which is how a visible subtitle once went `inert` while it was still on screen.

## Input, frequency and interruption

- Repeated action gets less motion, not more. A row in a list the user scans dozens of
  times gets a transition; a surface opened once may get a spring.
- Direct manipulation stays 1:1 with the pointer. Do not animate a drag with a spring
  that lags the hand.
- A transition must be interruptible and reversible. If the user reverses the action
  mid-flight, the motion retraces rather than restarting.
- Do not animate a property that triggers layout on every frame when a transform will
  do. `riseVariants` animates `y` and `scale`, not `top` and `height`.

## Native pill drag

The pill is the only surface that follows a pointer for a living, so it carries the
clearest version of the rules above. `packages/rust_pill_shared/src/edge.rs` holds two
maps and `drag.rs` holds one spring.

`drag_point` is the held map: 1:1 with the pointer until the last 12px before an edge,
where a rubber band runs from `EDGE_REST_GAP` 12px down to `EDGE_DRAG_FLOOR` 6px with
unit slope at the line and an asymptote at the floor. A pointer on the screen boundary
puts the window about 6.2px from the edge for a press starting at the resting line (`12 - 6 * tanh(12 / 6)`, the rubber band of `drag_side` at the boundary). A press that
begins inside this band anchors its own position-only map to the displayed origin:
movement away follows the grab offset, and movement toward the edge approaches the
same floor. This prevents a jump when a new press interrupts release settling.
`rest_point` is where a pill belongs: at least 12px from each exposed edge, _when the axis has
room for it_. A line needs one `EDGE_REST_GAP` per exposed side, so an axis with two
exposed edges needs at least 24px of _footprint-adjusted origin span_, and below that the
two resting lines cannot both exist: `rest_axis_between_edges` falls back to a hard clamp
between the edges rather than pushing the pill past the far one to honour a line that does
not fit. (An axis that fits the gaps exactly still has room: the two lines meet in the
middle.) The held map follows the same rule on `drag_point`: on a span too narrow for
both gaps the rubber band gives way to the hard clamp, so the pill can reach the edge
instead of keeping the 6px floor. Footprint-adjusted means the pill's own extent is already subtracted, so the span
is the range the pill's _origin_ may occupy, not the work area itself -- applying the
pill's width to the check a second time is the easy mistake here.

There is no positional spring while held: a stationary pointer leaves the native
window stationary, and moving into free space tracks the grab offset immediately.
The position-dependent edge map still constrains exposed edges, but open seams do
not resist. On release, the bounded critically damped settle at
`SETTLE_STIFFNESS` 220 moves toward `rest_point`. Reduced motion snaps the release.

Build the binary first, so the capture uses the current source. `record` runs the existing
`target/release` binary and does not rebuild it:

```bash
node scripts/verify/pill-harness.mjs build
node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/drag-to-edge.json
```

The record command drives a drag with real pointer events on a headless display, which covers the
single-display case. It cannot change the display under the pill, so the multi-monitor
cases still need a real screen.

## Review checklist

Before calling motion work done:

- [ ] The class is named, and the treatment matches the table above
- [ ] Every value comes from `motion.ts`. No inline duration, easing or spring
- [ ] Exits are not slower than entries
- [ ] Reduced motion swaps to `fadeVariants` or an equivalent, and the state is still communicated
- [ ] Frequent and keyboard-driven surfaces stayed immediate
- [ ] A hover-only affordance has a resting state under `noHoverQuery`
- [ ] The motion is interruptible and retraces on reversal
- [ ] Held drags track the grab offset directly outside exposed-edge constraints; only release settling moves the native window with a spring
- [ ] `motion.test.ts` and `motion.noHover.test.ts` still pass, and a new token has a new test

## Skill routing for motion

`engineering/design-skills.md` holds the full table. For motion specifically, load
`animate` to decide whether the motion belongs, `animation-vocabulary` to name it,
`review-animations` to check it against a craft bar, and `ui-animation` for springs,
gestures and scroll. `find-animation-opportunities` is a read-only sweep: it proposes
motion and rejects what should not animate, and it must not become a wishlist.

`engineering/motion-research-sources.md` records where the guidance came from.
