# A finished History save resolves in place instead of cutting

Date: 2026-12-31. Pull request #593, issue #591.

## Context

A dictation that is still saving shows a placeholder row in History and on Home.
When the write landed, the placeholder unmounted and the saved card mounted in the
same frame. Two different trees cannot share a transition, so the swap read as a
cut: bars vanished, a sharp card appeared. The row also changed height, so the cut
and the reflow happened together.

## Decision

One `HistoryRowSlot` owns both states for an entry and keeps its identity across
the swap, which is what makes a transition possible at all.

- The saved card enters on `duration.base` (200 ms) from `rowResolve.blurPx`
  (4 px) of blur and zero opacity. The placeholder leaves on `duration.exit`
  (180 ms) into the same blur. Asymmetric halves, because a 50/50 cross-fade looks
  reluctant to finish while the incoming content is still soft.
- Both layers live inside the height the card reserves, and the leaving layer is
  absolute and `pointer-events: none`, so nothing jumps and the card is usable
  during the 200 ms.
- `filter: blur()` stays on the two layers, never on an ancestor that holds more
  than one row, so it cannot promote a long list into its own compositing context
  while a save is in flight.

Guards, each one a real case rather than a hypothetical:

- A save that settles inside `pendingHistoryRevealDelayMs` never painted bars, so
  it takes the slot directly. Cross-fading there would flash a skeleton that was
  never on screen.
- `usePrefersReducedMotion()` skips the resolve entirely, and the app's global
  reduced-motion baseline already collapses the CSS transitions.
- The leaving layer is `aria-hidden`, and the announcement path is unchanged: one
  polite status region, mounted above the routes by `main.tsx` and `PreviewRoot`,
  reading `pendingHistoryEntries`. It used to be mounted by each surface, which
  announced nothing when History opened with a save already in flight.

## Consequences

- The row node survives the settle, so state the card owns is not thrown away
  200 ms after it appears. A test asserts node identity to keep that true.
- The placeholder's reveal delay now belongs to the slot, so `PendingHistoryRow`
  is presentational and takes `revealed`.
- Evidence: `docs/visual-verification/storyboards/desktop-history-pending-save.json`
  and `desktop-home-pending-save.json` record the resolve from the simulated
  desktop on port 1420, and `validate.mjs` passes both with 33.3 fps motion.

## Reuse

A placeholder that becomes real content needs its own slot to animate. Key the slot
by the record id, keep both layers in one reserved height, and gate the transition
on whether the placeholder was actually painted.
