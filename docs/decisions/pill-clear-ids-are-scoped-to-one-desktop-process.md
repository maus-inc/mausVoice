# Pill clear ids are scoped to one desktop process, and the pill's lifetime is what keeps them unique

Date: 2026-12-21
Status: accepted

## Context

The desktop and the native pill agree on an erase with a counter. A clear calls
`mark_position_erased`, which mints an id; the id travels to the pill with the
forget instruction; the pill echoes the newest id it has applied as `ack` on
every position report; and `note_report` retires every declaration at or below
that `ack`. The comparison is only sound if a higher `ack` means the pill has
applied every lower clear, which the desktop guarantees by holding
`lock_clear_delivery` across each declare-and-deliver pair.

`EraseState::next_id` lives in a process static, so it starts at zero on every
launch and the first clear a restarted desktop sends carries id 1 again. An
acknowledgement from a pill started by an earlier desktop would therefore name
ids this process never minted, and `note_report` would retire declarations the
pill never applied, opening the latch to a save the pill published before the
clear. The cleared position would come back on the next launch.

Nothing in the code stated that this cannot happen, and no test pinned it. The
hazard is closed only by the pill being a child process of the desktop: its
reports arrive on that child's stdout, and a child cannot answer after the
parent that owns the pipe has exited. A replacement pill started by a new
desktop gets a new pipe, and `withdraw_all_erases` runs when the old reader
stops.

## Decision

Keep the counter process-local and keep the pill a child process of the desktop.
State the coupling where the counter is defined, in the doc comment on
`EraseState::declare`, and pin it with two tests in `pill_position.rs`.

`clear_ids_restart_at_one_and_only_the_pills_lifetime_keeps_them_unique` drives a
fresh `EraseState` and asserts that numbering starts at zero, that the first
declaration is 1, and that an `ack` above every declaration retires them all.
`an_ack_from_before_a_restart_would_spend_a_new_declaration` drives the same
shape through `note_report`.

The alternative considered was seeding the counter from the wall clock so ids
never repeat across launches. It was rejected for two reasons. It changes the
value every pill renderer parses and echoes, on all three platforms, for a
hazard that the process tree already prevents. And it replaces a lifetime
guarantee that holds by construction with an ordering assumption about clocks
that can move backwards.

## Consequences

The invariant is now written down and enforced by tests, so a change that gives
the pill a lifetime independent of the desktop fails in `pill_position.rs`
instead of silently restoring a cleared position.

The dependency stays implicit in the process model rather than in the protocol.
A future design that detaches the pill, for example a daemon shared by several
windows, has to carry a session identity in the `ack` before it can trust the
comparison, and these tests name that requirement.
