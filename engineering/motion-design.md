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

Entries use `enterTransition`, which is `springSnappy`. Exits use `exitTransition`,
which is `duration.exit`. Layout continuity uses `layoutTransition`, which is
`springSoft`.

An exit that is as slow as its entry reads as reluctance. Keep the asymmetry.

## Easings

| Token              | Value                    | Intended use                                                  |
| ------------------ | ------------------------ | ------------------------------------------------------------- |
| `easeOutQuint`     | `0.23, 1, 0.32, 1`       | State changes that settle quickly and cleanly                 |
| `easeOutCubic`     | `0.33, 1, 0.68, 1`       | Press feedback, gentler settle                                |
| `easeInOutCubic`   | `0.645, 0.045, 0.355, 1` | A move with two ends, such as a reposition                    |
| `odometerRollEase` | `0.45, 0, 0.1, 1`        | The Home metric wheel's outer width: accelerate, spin, settle |

Use `cssEase(points)` to turn any of them into a `cubic-bezier()` string for CSS. Do
not write a raw `cubic-bezier()` in a stylesheet or an `sx` prop.

## Springs

| Token                 | Stiffness                        | Damping | Mass | Use it for                                                     |
| --------------------- | -------------------------------- | ------- | ---- | -------------------------------------------------------------- |
| `springSnappy`        | 420                              | 32      | 0.8  | Default entry. Fast, no overshoot worth noticing               |
| `springSoft`          | 280                              | 28      | 0.9  | Layout continuity, reordering, resizing                        |
| `springLayout`        | 240                              | 18      | 1.1  | The layout morph. Deliberately underdamped                     |
| `springPop`           | duration 0.3, bounce 0           |         |      | Icon swap: copy-confirm, voice-transcribe                      |
| `emphasisTransition`  | 550                              | 16      | 0.7  | Brief emphasis pop for a state confirmation                    |
| `odometerWheelSpring` | visualDuration 0.62, bounce 0.22 |         |      | The Home metric wheel's vertical settle; a small detent bounce |

`springLayout`, `emphasisTransition` and `odometerWheelSpring` may visibly
overshoot. The odometer's bounce is deliberate so its stop reads as a detent. Do
not reach for an underdamped spring on any other control the user activates often.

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
puts the window 6.2px out, so the hand keeps moving and the pill keeps answering.
`rest_point` is where a pill belongs: at least 12px from each exposed edge, _when the axis has
room for it_. A line needs one `EDGE_REST_GAP` per exposed side, so an axis with two
exposed edges needs at least 24px of _footprint-adjusted origin span_, and below that the
two resting lines cannot both exist: `rest_axis_between_edges` falls back to a hard clamp
between the edges rather than pushing the pill past the far one to honour a line that does
not fit. (An axis that fits the gaps exactly still has room: the two lines meet in the
middle.) Footprint-adjusted means the pill's own extent is already subtracted, so the span
is the range the pill's _origin_ may occupy, not the work area itself -- applying the
pill's width to the check a second time is the easy mistake here.

The return is the only spring in the held path, and it runs on a displacement between
the two maps, never on the window position. Stiffness 140, critically damped, slower
than Material 3's slow-spatial spring on purpose. Its target is zero until the pointer
stays inside the stillness disc for `EDGE_DWELL` 0.16s; then the target becomes the
distance to the resting line and the window eases there in 0.77s of travel. Leaving
the disc zeroes the target, so the displacement decays instead of snapping. A stiffer spring covers the
same distance in fewer frames and reads as a correction rather than motion.

Stillness is `EDGE_STILL_RADIUS`, a 1px disc around the point the pointer came to rest
at, not a speed: a rattling hand stays inside it and the return runs once. Movement and the dwell do different jobs, which is worth
keeping straight. Leaving the disc _before_ `EDGE_DWELL` 0.16s expires **prevents** the
return from starting at all: the target is still zero until the dwell is up. Leaving it
_after_ the dwell **cancels** a return already running. Both are the same stillness test,
and neither is a speed threshold. The window for prevention is much narrower than it
sounds. Two frames of motion is nothing -- at 60Hz
a pointer moving 6px/s travels 0.2px in two frames. The number that matters is when it
crosses the radius, and it has two terms that point opposite ways: 1px at 6px/s takes
about 0.167s, which is _just longer_ than the 0.16s dwell, so at that speed the dwell
expires before the pointer leaves the disc -- but the return only starts if a frame
happens to land in the narrow interval between those two instants. At a 30ms tick the
6px/s pointer is still inside at 150ms and outside by 180ms, so whether a tick observes
the expired dwell with the pointer still inside decides it. Say the return _can_ start
there, rather than that it does. Below roughly 6.2px/s the pointer need never leave
before the dwell expires at all, and a return that is running is cancelled by the
_leaving_ whenever it comes. The disc and the dwell are the whole test; there is no
speed threshold to reason about. A release uses the settle
spring at `SETTLE_STIFFNESS` 220 and lands on `rest_point` from the window's own
velocity, so a release mid-return continues it. Reduced motion places both maps
directly, with no spring in the held path and no glide on release.

`node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/drag-to-edge.json`
drives a drag with real pointer events on a headless display, which covers the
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
- [ ] A free drag with no residual edge displacement tracks the pointer 1:1; after a dwell, the return may decay outside the edge band. Any spring runs on a displacement rather than on the window position
- [ ] `motion.test.ts` and `motion.noHover.test.ts` still pass, and a new token has a new test

## Skill routing for motion

`engineering/design-skills.md` holds the full table. For motion specifically, load
`animate` to decide whether the motion belongs, `animation-vocabulary` to name it,
`review-animations` to check it against a craft bar, and `ui-animation` for springs,
gestures and scroll. `find-animation-opportunities` is a read-only sweep: it proposes
motion and rejects what should not animate, and it must not become a wishlist.

`engineering/motion-research-sources.md` records where the guidance came from.
