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
