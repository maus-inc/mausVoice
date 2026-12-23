# Navigation runs as transitions, the heatmap uses one delegated tooltip, and every pill renderer gates idle paints

Date: 2026-12-23
Status: accepted

## Context

Issue #485 reports that the dashboard feels less fluid than it should while
navigating and scrolling, and that the native pill stutters. Measurements
against the production preview build (`vite build --mode preview`, headless
Chromium, CDP `Performance` metrics and `PerformanceObserver` long tasks, 3
runs) located the cost:

| Scenario | Before | After |
| --- | --- | --- |
| Home mount, script time | 202 ms | 131 ms |
| Home mount, total task time | 286 ms | 211 ms |
| History navigation, longest task | 84 ms | 55 ms |
| Styles and Settings navigation | 57 ms and 54 ms | no long task |
| Rapid Home and History, 10 navigations | 10 long tasks, p95 180 ms, max 188 ms | 5 long tasks, p95 62 ms, max 69 ms |
| Home and heatmap scrolling | no long task | no long task |

Disabling the `ActivityHeatmap` subtree alone cut Home mount script time from
202 ms to 94 ms, and stubbing only its MUI `Tooltip` wrappers reached the same
94 ms. The 371 per-cell tooltips, not the cells themselves, were the dominant
cost.

On the native side, the GTK `frame_tick` (`packages/rust_gtk_pill/src/pill.rs`)
and the macOS `finish_frame` (`packages/rust_macos_pill/src/app.rs`) queued a
paint every 16 ms whether or not anything had changed. Windows already gated
its paint on a `needs_redraw` predicate.

## Decision

- Route state updates run inside `React.startTransition` through the documented
  React Router `v7_startTransition` future flag on both `RouterProvider`
  instances (`apps/desktop/src/router.tsx`, `apps/desktop/src/preview/PreviewApp.tsx`).
  A navigation can then be interrupted and the main thread yields between
  components instead of queueing a full mount per click.
- The activity heatmap renders one MUI `Tooltip` anchored to a positioned
  overlay, driven by delegated pointer and touch handlers, instead of one
  `Tooltip` per cell. MUI still owns the popper, placement, transition, Escape
  dismissal and non-interactive behavior. The cell description is formatted on
  hover, not for all 371 cells on every render.
- `FadingScrollArea` writes the two fade opacities directly to their nodes
  inside one animation frame. The per-scroll React state update is gone.
- The idle-redraw predicate moves to `rust_pill_shared::redraw` as
  `RedrawSignals`, `needs_redraw` and `frame_needs_paint`. All three renderers
  call it, and the settle latch paints exactly one extra frame after the last
  active one so a press restore, a cancel flash, or a ring clear cannot freeze
  on its last moving frame. GTK and macOS gain a `dirty` flag, set on every IPC
  message, on the ring clear, and on the hidden-to-visible transition.

Rejected: virtualizing the heatmap tooltips on scroll (reintroduces scroll-rate
work), and a per-cell native `title` attribute (loses the styled tooltip and the
accessible list contract).

## Consequences

Home mount does roughly a third less main-thread script work, and rapid
navigation produces about half as many long tasks with the longest cut from
188 ms to 69 ms. Scrolling was already clean and stays clean.

The heatmap keeps its visual and accessibility contract: 371 cells, the same
computed cell colors, the same tooltip text and placement, and the visually
hidden per-cell description list.

An idle pill no longer repaints while nothing moves, on all three platforms.
The frame timer still runs so the springs and the pointer poll keep sampling.

Known gaps:

- The remaining Home mount cost (about 131 ms) is the rest of the page. The
  heatmap still generates one Emotion class per cell because the tests assert
  the intensity colors in the Emotion sheet; hoisting those into one parent rule
  is the next candidate.
- The native runtime, audio device, and pill pixels were not exercised in this
  sandbox (no display server, GTK development libraries, or macOS and Windows
  hosts). The GTK, macOS and Windows crates are compiled and tested by CI; only
  `rust_pill_shared` was built and tested locally (544 tests).
