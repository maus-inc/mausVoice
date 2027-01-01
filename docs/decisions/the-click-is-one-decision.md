# The click is one decision

Date: 2026-12-30
Status: accepted

## Context

Each pill backend grew its own `dispatch_click`: a match over the same action set,
calling the same decisions, differing only in how it reads state and reaches the
desktop. Three copies meant a fix to one click path reached one backend. The
copies had already drifted: pause and resume sent the press thock only on macOS,
and Windows compared a banner's token and generation inline where GTK called
`flash_banner::is_current_action`.

## Decision

`interaction::dispatch_click` owns what a click means. A backend implements
`ClickHost`, which names the state a click reads and the three things it asks the
backend to do: send a message, switch style, submit the entry. Everything else,
including the review identity, the permission answers, the flash banner and the
haptic, is decided in one place.

The alternative, a shared match that still took a `PillState` per crate, was
rejected because the state types differ and the crates do not depend on each
other. The alternative of a trait object behind a dyn pointer was rejected because
the dispatch runs on the click path and a generic parameter costs nothing.

## Consequences

A behaviour difference between backends is now a compile error or a host method
with a reason, not a silent divergence. Two differences were removed rather than
kept: pause and resume send the press thock everywhere, because the settings copy
promises the click on a press, and Windows calls the shared banner predicate. A
backend that needs a new click behaviour adds a host method, which is visible in
one diff instead of three.
