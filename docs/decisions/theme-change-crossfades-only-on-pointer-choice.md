# Theme changes crossfade only on pointer choice, and every other change snaps

Date: 2026-11-29
Status: accepted

## Context

Issue #304 asks for a smooth, controlled transition when the user switches
between Light, Dark, and System.

The app turned off every transition on every scheme change. It did this with
`disableTransitionOnChange: true` on the MUI color-scheme provider. MUI injects
`*{transition:none!important}` for each change, and that guard also blocks an
explicit crossfade. The guard ran for every change: explicit choices, OS-driven
changes in System mode, and the first resolve.

Three constraints shape the design:

- `apps/desktop/DESIGN.md` says keyboard-invoked actions never animate.
- `apps/desktop/DESIGN.md` says reduced motion is honored by the global
  kill-switch in `theme.ts`.
- `scripts/ui-lint.mjs` rejects `transition: all`.

Platform support is uneven. MDN lists the View Transition API for Chromium 111+,
Firefox 144+, and Safari 18+. On Linux, WebKitGTK 2.52.x reportedly crashes the
web process when a page starts a view transition without GPU acceleration. The
reports do not say whether the app can detect that state, so Linux is excluded by
platform rather than by capability. See the Hindsight report
(https://github.com/Tomotsugu-dev/Hindsight/pull/203) and the block/buzz report
(https://github.com/block/buzz-app/issues/2931).

## Decision

1. `disableTransitionOnChange` is `false`. The blanket guard is removed.
2. `installThemeSchemeGuard` in `apps/desktop/src/utils/theme-transition.utils.ts`
   watches `data-mui-color-scheme`. Any change that did not come from
   `changeThemeScheme` snaps. The snap applies a `data-theme-snap` rule, forces a
   style flush, and removes the rule. The observer runs as a microtask, before any
   rendering, so the snap is atomic with the attribute write.
3. `changeThemeScheme(apply, { animate })` handles explicit choices:
   - `animate` is false for keyboard activations. In Chromium 153, pressing
     Enter on a MUI `MenuItem` reaches `onClick` as a click with `detail === 0`.
     Pointer clicks report `detail >= 1`. Other engines were not checked.
     Keyboard snapping is kept by the user's instruction, as `DESIGN.md`
     requires. The pointer choice carries the user-initiated crossfade.
   - Reduced motion always snaps.
   - Where `document.startViewTransition` exists and the platform is not Linux,
     the change runs inside a view transition. The browser snapshots the root
     and crossfades the snapshot for 150 ms. That snapshot includes shadows,
     gradients, and canvas content as they appear on screen. It is one group
     animation, not a per-element animation, and it moves no layout.
   - Everywhere else, `html[data-theme-crossfade]` opens for 150 ms. While it is
     open, only palette paint transitions: `background-color`, `border-color`,
     `color`, `fill`, `stroke`, `outline-color`, and `text-decoration-color`.
     Shadows, gradients, layout, and transforms snap.
4. The duration is `duration.fast` (150 ms) with `easeInOutCubic`. Symmetric easing
   keeps the color change visible through the middle of the window. An ease-out
   curve completed most of the change in the first third, which read as a snap
   (the first version used `easeOutCubic`). The duration stays at 150 ms, the
   value that was already in place. A longer View Transition kept the page from
   taking input for longer (see item 6). `DESIGN.md` asks for 120 to 180 ms for
   settings controls, and this crossfade is inside that band. The easing is a
   deliberate departure: `DESIGN.md` specifies ease-out for these transitions,
   and this crossfade uses ease-in-out. The departure is recorded here so it is
   reviewed, not silent.
5. Each flush side of the change runs inside the same task as the change. The
   window timer starts after the second flush.

6. While the View Transition snapshot runs, the browser hit-tests the page
   through it, and no control receives a click. Measured in Chromium 153 with a
   macOS user agent, the trigger returned the root element while the transition
   ran, about 215 ms at 150 ms. `pointer-events: none` on the pseudo elements
   does not release it. `endOnPointer` in
   `apps/desktop/src/utils/theme-transition.utils.ts` ends the transition early
   on the first `pointermove` or `pointerdown` inside its window. A user must
   move to a control to reach it, so the page takes input at that point. Without
   pointer input the transition runs its full length.

   Decision, accepted by the user: keep the View Transition path and accept the
   residual. A press that starts inside the 150 ms window, before any pointer
   movement, lands on the root element and is lost. That press also ends the
   fade early, as any pointer input does. The alternative is the CSS path
   everywhere. It removes the residual, but it cannot crossfade the canvas, and
   the issue asks for the canvas to crossfade with the rest of the app. The
   user's words: "as far as it doesn't break or affect the transition it is not
   a problem." Realistic exposure is low, because reaching the trigger requires
   moving the pointer, and that movement ends the fade first.

## Consequences

- Canvas and media are not themed by CSS. The view transition path crossfades
  the rendered root snapshot, so canvas content crossfades with it. The CSS path
  does not, and a canvas repaints only when its component redraws. That gap is
  why the two paths do not match exactly, and the difference is intentional for
  Linux. Canvas and media were not
  inspected one by one in this change; see the PR body for the inventory status. Native
  surfaces (Direct2D, Core Graphics, Cairo) do not follow the web scheme and are
  static here.
- Browser scrollbar pseudo-elements do not transition. They snap, and they stay
  readable throughout.
- The view transition group rule (`::view-transition-group(root)`) applies
  globally. The app starts no other view transitions. Any future view transition
  must set its own duration or use view transition types.
- Linux always takes the CSS path. Revisit when the WebKitGTK fix is in the
  minimum supported version.
- Windows (WebView2) and macOS (WKWebView) take the view transition when the
  engine supports it. Decision, by the user's instruction: neither is run for this PR. The
  simulated-desktop harness and Chromium are the verification scope.

## Failed approaches

- Keeping MUI's guard and bypassing it for explicit choices. MUI injects
  `*{transition:none!important}` on every scheme change, and the provider config
  offers no way to scope it to explicit choices.
- Closing the crossfade window on a timer that starts at the attribute write.
  When the main thread was busy, the first style flush with the new scheme landed
  after the window closed. The transition was cancelled and the color jumped.
  The fix flushes styles on both sides of the change inside the same task.

## Correction, 2026-12-24: the transition storm, and a palette crossfade that replaces the snapshot path

Issue #535 reports that the #304 crossfade still reads as a jump. The #304
mechanism above is superseded. The record above stays as history.

### Root cause, measured

The CSS fallback transitioned `background-color`, `color`, `border-color`,
`fill`, `stroke`, `outline-color`, and `text-decoration-color` on every element
inside `html[data-theme-crossfade]`. On the dashboard that started about 1900
transitions in one frame, from cards, list rows, borders, icons and the
heatmap. Measured on a production build in Chromium 153 (headless, 1000x640),
the scheme change produced 5 long tasks up to 726 ms, 1928 transitions, and a
1928 ms settle. The browser cannot paint a fade while the main thread is
blocked, so the user saw the old scheme, a stall, then the new scheme. The
transition technically existed; its frames did not.

The View Transition path avoided the per-element cost by snapshotting the root,
but it covered the page for the whole duration and the snapshot took input.
`endOnPointer` cut the fade on the first pointer move to restore clicks, so the
fade could end after one frame. Both paths failed for different reasons: one
starved the animation, the other truncated it.

### New decision

1. The scheme-driven colours are registered as animatable `<color>` custom
   properties with `@property` (`installThemeCrossfadeProperties`). MUI already
   emits them as CSS variables on `:root` and on the dark-scheme selector.
2. A pointer choice sets `data-theme-animate` on `<html>`. That rule
   transitions the registered variables as one inherited value, so the browser
   interpolates one value on the root instead of starting a transition per
   element. The variables are listed in `THEME_CROSSFADE_VARIABLES`.
3. Literal paint the variables do not cover, `border-color` and `box-shadow`,
   still transitions per element inside `data-theme-crossfade`. Only elements
   that paint a border or a shadow start one, so the cost is bounded. The
   window closes on its timer, extended by `transitionrun`, and capped at 2 s.
4. The View Transition path and `endOnPointer` are removed. With the variables
   driving the paint, there is no full-page overlay, so a moving cursor cannot
   cut the fade and no click is intercepted. The canvas is themed by CSS now,
   because its colour is a variable, so the snapshot path is not needed to
   crossfade it.
5. The chrome wash gradient reads two scheme-driven variables
   (`--app-chrome-wash-top`, `--app-chrome-wash-bottom`) instead of a gradient
   literal, so the title bar and rail fade with the palette.
6. The duration is `duration.base` (200 ms) with `easeInOutCubic`. This departs
   from the 120 to 180 ms band in `DESIGN.md`: repainting the whole window is
   not a settings control, and 150 ms was too short to read as continuous.

### Evidence

- Production build, Chromium 153 headless, `getComputedStyle` sampled every
  12 ms: body `rgb(243,244,246)` at 120 ms, `rgb(234,235,237)` at 177 ms,
  `rgb(172,173,174)` at 233 ms, `rgb(76,76,77)` at 261 ms, `rgb(18,18,19)` at
  316 ms, final `rgb(12,12,13)` at 348 ms. Canvas, card, border and text all
  interpolate.
- Long tasks on the same switch fell from 726 ms to 121 ms, and transitions
  from 1928 to 261 (mostly the variable transitions and their inherited
  values). The remaining 121 ms is the React and Emotion re-render that the
  MUI provider performs when the mode changes. A scheme flip that touches only
  the CSS attribute costs 13 ms, so the fade itself is cheap and the stall is
  the provider commit.
- The recordings under `docs/visual-verification/storyboards/` show both
  directions, the keyboard snap, and the reduced-motion snap.

### Deliberate residuals

- The activity heatmap still snaps. It picks `activityHeatmap.light` or
  `activityHeatmap.dark` from `useIsDarkMode()` at render time, so its cells are
  literal fills rather than registered variables, and they change in one frame
  while the surface around them fades. Moving them onto registered variables
  would let them fade too, and is the next step if the snap reads badly in use.
  The `goldFg`/`goldBg` palette tokens have no consumer today, so they are
  registered but unused.
- Filled surfaces that read the palette through `sx` now fade fill and label
  together: `AppFab`, the filled chat bubble, `AppStepper`, `ProfilePhotoWell`
  and the pro form. `primary.contrastText` and `secondary.contrastText` are
  `#fff` in light and `rgba(0, 0, 0, 0.87)` in dark, both are registered, and
  both are pinned in `solidContrast` rather than left to MUI's derivation,
  because a derived value has no name to register.
- MUI's `Button variant="contained"` still snaps its fill and label.
  `elevatedButtonStyle` paints literal per-scheme tones and emits a dark block
  through `applyStyles`, so neither the fill nor the label reads a variable.
  Fixing it means a `containedButton` tone table in `palette.ts`, four
  registered variables (fg, bg, hover, active) and a variable prefix argument
  on `elevatedButtonStyle`, which also serves the error, flat and chrome
  variants. That is a wider change to the most used control than this issue
  scopes, so it is left as the next step and named in the pull request.
- Some secondary components still set literal `ink()` text colours instead of
  `text.primary`/`text.secondary`. Those strings snap while their surface
  fades. The list is tracked in the PR; the fix is to move them onto the text
  tokens.
- Native surfaces (Direct2D, Core Graphics, Cairo) do not follow the web
  scheme.

### Platform scope

The verification ran on Chromium 153 in this sandbox. Windows WebView2 and
macOS WKWebView were not run for this change, so the packaged desktop app is
unverified on those engines. The mechanism is CSS custom properties and
`@property`, which WebView2 (Chromium) supports; WKWebView supports `@property`
from Safari 16.4. Neither was measured here.

An engine without `@property` ignores the registrations, so the variables stay
unregistered strings and the root transition has nothing to interpolate. The
theme then snaps, which is the behaviour before #304. Linux WebKitGTK 2.40 and
later support `@property`, and the repository does not pin an older one.
