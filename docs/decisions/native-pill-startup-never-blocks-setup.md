# Native pill startup never blocks setup, and a failed pill settles the surface to the composer

Date: 2026-12-20
Status: accepted

## Context

Issue #501 reports launches where the process is visible in Task Manager and the
taskbar, the dashboard stays blank, the pill never appears, and clicking the tray
or the window does nothing. The native pill's readiness handshake ran inside
Tauri's `setup` callback on the event-loop thread, and `wait_for_ready` polled for
up to 30 seconds with no way to distinguish a slow sidecar from a hung one. While
that wait ran, every window event, tray click and renderer message queued behind
it, which matches the reported symptoms exactly.

The failure was also silent. `try_spawn_pill` returned `bool`, the caller discarded
it, and the only trace was a warn line saying the app was falling back to "Tauri
overlays". No such overlay exists in this tree: the fallback the comment promised
is the composer review window, reached through `isNativePillAvailable`. That probe
called `requestPillPosition`, which the desktop holds until the pill is ready, so
it could answer "available" for a pill that died a moment later.

## Decision

The readiness wait runs on its own thread. `setup_app` spawns the sidecar, records
an `OverlayStart`, and returns. The outcome is published once to a managed
`PillStartup` state as `Ready` or `Unavailable(PillFailure)`, and `PillFailure`
carries the reason, such as a missing binary, a spawn error, an exit before ready,
or the readiness deadline. Every message the desktop sends to the pill goes through
one routing function, so a message sent while the pill starts is queued and
delivered in order rather than dropped, and a message sent after a failure is
reported as "no pill" instead of vanishing.

`PillFailure` is a first-class value rather than a `bool`. The failure is logged
once, with the stage that produced it, and the app continues: the dashboard, tray,
dictation and composer do not depend on the pill.

The renderer's availability answer now comes from a `get_pill_surface_status`
command that waits for the settled phase and answers `native` or `composer`. The
composer is the documented fallback, so the answer names the surface that actually
exists instead of a probe that could succeed on a pill about to die.

Every startup stage in `setup_app` is timed through `StartupTimeline`. Each stage
calls `begin` before its body runs, which logs `result=start` with `total_ms=<n>`,
`previous=<stage>` and `since_previous_ms=<n>`, so the last line in a stalled log
names the stage the process is inside and the gap since the previous checkpoint is
how long that stage took. `record` carries a stage that finishes on another thread,
such as the native pill reporting readiness, with `result=<ok|failed>` and its own
`elapsed_ms`. The window layer logs both ends of its navigation with the query
string stripped. A stalled launch now names the stage it stopped in from the log
alone.

Rejected: hooking WebView2's `ProcessFailed` event for the renderer and browser
processes. It needs a Windows-only `webview2-com` dependency and unsafe COM wiring
that no gate in this sandbox compiles, and the navigation lines already separate a
dead window layer from a stalled native stage. Recorded here as a known gap rather
than claimed as covered.

Rejected: retrying the pill later in the session. The surface answer is cached for
the session, so a retry would need to invalidate that cache and the renderer's
copy of it. A restart picks up a repaired sidecar, and the docs say so.

Amendment 2026-12-26: the rejection above covers a launch whose pill settled
`Unavailable`, and that arm is unchanged. A pill that reported `Ready` and then
lost its child is a different case, and `456-windows-resume-recovery` replaces that
child in place. The cached answer needs no invalidation there, because it was
`native` and becomes true again once the replacement reports ready. The cache and
the renderer's copy are still what a failed replacement has to fix, and #456 does
that: the episode reports `pill=failed`, the renderer clears its cached answer, and
the next review opens in the composer. The managed `PillProcess` is reused rather
than re-published, so the "second startup attempt is rejected" rule below still
holds, and the phase returns to `Starting` only for the length of the handshake.

## Consequences

`setup_app` no longer knows whether the pill started. Anything that assumed the
native overlay was live once setup returned has to ask `PillStartup`, and
`pill_is_running` now counts a starting pill as running so a position clear cannot
be undone by a report from a pill that was already holding a position.

A pill that hangs past the deadline leaves the app fully usable and the log names
`native-pill-ready` as the stage that failed. A pill that fails to spawn leaves the
same trail under `native-pill-spawn`.

`PillStartup` is managed before the spawn, so a second startup attempt in one
launch is rejected rather than overwriting the first. Tauri cannot replace managed
state, and a second attempt would have nowhere to report into.

A clear that was queued while the pill started is withdrawn only when the queue
is drained with no managed process left to deliver to. That reader has stopped,
so no report can answer the declaration and nothing can recreate the cleared row.

A write that fails while the pill is still managed keeps its declaration. That
pill may already have a saved-position report buffered on its stdout describing
the position the clear deleted, and withdrawing the declaration is how that
report puts the row back on the next launch. `forget_running_pill_position`
already makes this trade for a direct send that failed, and the reader withdraws
every declaration when it stops, so the latch cannot stay closed for the rest of
the process. A reviewer proposed withdrawing on the drain failure too. That
proposal was corrected here after a second review showed it reopens the exact
resurrection window the latch exists to close, and the drain now matches the
direct path.

The withdrawal is keyed on the frame's `ack` field, so a level frame that is
dropped cannot withdraw a declaration it does not own, and the tests that drive
the latch take one process-wide turn so a concurrent test cannot clear the state
they read.

Two message contracts reach the pill while it starts, and they answer
differently on purpose. An assistant-state snapshot is state, so a copy queued
during startup is still correct when the pill reports ready, and
`notify_assistant_state` reports `Ok` for a queued frame. A terminal outcome is
an event with exactly one banner, so `deliver_outcome` refuses while the pill is
starting and the caller shows it on the app window instead, because a queued
copy would be drawn a second time when the pill appears. Both go through the
same router, and a snapshot queued during startup no longer fails for a handle
that setup has not created yet.

The startup queue keeps only the newest assistant snapshot, because the pill
draws the last one it receives and streaming text can emit far more snapshots
than the queue has slots. Snapshots therefore take their own message kind,
replace the queued one on arrival, and are never counted as crowding out a
phase change, a permission snapshot or a position control. A snapshot that
arrives with the queue full of controls still evicts the oldest audio level,
the same way a control frame does.

`sync_native_pill_assistant` is one entry point for several payloads, so the
snapshot slot is claimed by the payload type rather than by the function. Only
`assistant_state` replaces the queued copy, because it carries the whole panel.
A toast, a dismissal, a stage label, a flame or a locate request are separate
records and take a control slot each, so a stage label arriving after a
snapshot cannot erase the conversation the pill has not drawn yet.

The direct path needs the same check the drain makes. A write that returns
success only says the frame reached the pipe, so a clear sent after the reader
stopped would leave its declaration open with nothing left to answer it, and the
position latch would stay closed for the launch. A live reader keeps the
declaration, because its next report may describe the row the clear deleted.

A pill that has not reported ready is also stopped when the app exits. The
ordinary case needs nothing: the stdin reader starts before the ready record is
written, and the shared reader turns end of stream into a quit, so closing the
pipe on exit ends it. A pill wedged before it reads that pipe ends on nothing
but a signal, and it is not published as a managed process until it reports
ready, so the startup keeps the child itself until then.

The exit path takes that child out of the startup slot, kills it and reaps it
while the slot is held. A copy of the pid is not enough: the readiness poll
collects the child as soon as it exits, which frees the pid for reuse, and a
signal sent afterwards would land on an unrelated process. One lock around the
lookup, the kill and the reap is what makes the stop safe, and an exit that
lands before the child is installed leaves a latch that makes the installer
stop the child instead of publishing it.
