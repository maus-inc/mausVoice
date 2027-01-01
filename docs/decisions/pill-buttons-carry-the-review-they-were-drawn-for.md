# Pill buttons carry the review they were drawn for

Date: 2026-12-30
Status: accepted

## Context

A review of a transcript is drawn as a card with a Close, a Send and a decision
bar. The card can be replaced between the frame that drew it and the click that
lands on it, because the desktop answers a review with the next one before the
user has finished reading the first. A click that reads the pending review at
dispatch time answers whatever is on screen then, not what the person aimed at.

The three backends drew their buttons differently. macOS and Windows registered
`AssistantClose` and `SendButton` with no review id, so a click always applied to
the current review. GTK carried the id, and `interaction::drawn_for_pending`
refused a click whose id no longer matched.

## Decision

Every backend draws these two controls with the review they were painted for, and
the shared dispatch refuses the click when that review is no longer pending. The
button that was pressed stays inert and the next frame offers the current control.

The alternative, answering the review that is pending now, was rejected because
it applies a decision the person never saw. The alternative of removing the card
on replacement was rejected because the transcript would vanish mid-read.

## Consequences

A click on a stale card does nothing, which reads as a missed press. The frame
that follows always carries a live control, so the cost is one press rather than a
wrong decision. `packages/rust_pill_shared/src/interaction.rs` holds the rule,
`packages/rust_pill_shared/src/review_actions.rs` holds the decisions it guards,
and `packages/rust_gtk_pill/src/pill.rs` pins the identity through the shared
predicate because the macOS and Windows crates do not run on this host.
