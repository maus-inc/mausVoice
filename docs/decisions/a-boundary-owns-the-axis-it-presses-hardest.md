# A boundary owns the axis it presses hardest

Date: 2026-12-01
Status: accepted

## Context

Two boundaries can press the pill at once: an application window's edge and the
edge of the monitor it is on. The brief asks for "one understandable interaction
model" and explicitly warns against two systems fighting over the shape. The case
is not exotic -- a pill dragged to the bottom of a maximised window is against the
window's edge, the taskbar and the desk floor, and on Windows that is the default
state of the desktop.

The first implementation had only the window boundary, so there was nothing to
combine and no answer to the question. Adding the monitor edge made it urgent.

There is also a measurement problem underneath it. An applied window edge is
measured as *depth crossed*: how far the pill has travelled past the edge line. An
exposed monitor edge cannot be measured that way at all, because the pill is never
allowed to cross it. `edge::drag_point` turns the last of the travel into rubber
band, so a hard fling gets no closer than `EDGE_DRAG_FLOOR`. This is a property of
the easing path, not a guarantee: a work area too small to fit `EDGE_REST_GAP` on
both sides of the pill takes the hard-clamp fallback instead, and there the pill
can reach the edge. The pressure arithmetic reads the same work rectangle either
way, so its answer stays correct in that case even though the resting gap does not
hold. Depth crossed is therefore structurally zero against every exposed edge, and
reusing the window measure would describe a contact that cannot happen -- the
deformation would never fire on the screen edge no matter how hard the user dragged
into it.

## Decision

`EdgeContact` measures pressure rather than crossing: how much further than its
resting line the pointer is pulling the pill, in units of the edge system's own
resting gap. The rubber band is what makes this readable: it slows the pill as the pointer
reaches the edge, so the suppressed travel keeps growing while the drag continues, which is exactly
"the user is pushing the pill into this edge". Expressing it in units of the gap
keeps the indication a property of the edge rather than of the display, so a 4K
and a 1080p screen behave alike.

`compose_contact` combines the two by axis. Whichever boundary is pressed harder
owns that axis; the depths are never added. An exact tie keeps the window, because
it is the boundary the user is looking at and the one that moves when they do.
A sum was rejected: it over-drives a pill caught between a window and a desk edge,
which is the common case and the exact instability the brief calls out. Adding the
monitor edge as a *window rectangle* instead was rejected too -- it would be one
more thing to query and still report zero depth, since the pill cannot cross it.

Reduced motion keeps the monitor edge's indication and drops its elastic shape:
`WindowContact::calm` pins both scales at 1.0 and still reports the lift and the
contact, so the border survives the preference. The safe gap is enforced by the
drag clamp, which is not a preference either, so nothing a user asked to keep is
lost. Answering `NONE` here was the first version, and it left the screen edge
silent while window edges still reported.

## Consequences

The composition lives in the shared crate, so identical contact inputs resolve to
the same selected boundary on GTK, Windows and macOS. Input geometry and timing
remain platform-owned. Each adapter caches the application-window measurement and
recomposes screen-edge pressure on its frame path; the window query is throttled.

An axis can only carry one boundary's shape at a time, so a pill wedged into a
corner shows the window's press on one axis and the desk's on the other rather than
a blend. That is a deliberate simplification: a blend would need a rule for which
axis the blend belongs to, and there is no evidence in the interaction that a user
can tell the difference.

Both axes are read, through `work_area_pressure` in the shared crate. The first
version read only the vertical one, on the reasoning that the pill is anchored to
the bottom of the screen -- but it can be dragged to any monitor, and a pill parked
against a side wall is pressed into an edge just as much. Doing it in the shared
crate rather than once per adapter also means the three platforms cannot disagree
about where a resting line is, which is a difference nobody would notice until it
was on one platform and not the others.

**Which half of a contact is on the poll clock is the same on all three, and it is
deliberate.** The *window* half is gated everywhere: GTK queries the X server for the
window under its probe, Windows enumerates top-level windows, and macOS calls
`CGWindowListCopyWindowInfo`, so all three pay a round trip and all three hold their
window measurement for up to one interval. The window half is therefore up to one
interval late on every platform, which is why it is the half that answers "did the pill
meet something" rather than the half that answers "is it being pressed into it".

The screen-edge half is recomposed on each adapter's active frame path, independently
of the window poll. The shared pressure math uses work-area geometry, whose acquisition
is platform-specific: for example, Windows queries monitor geometry and enumerates
parked topology after invalidation or a half-second fallback, while macOS looks up
screen geometry. The frame path does not
guarantee native scheduling, query cost, or a particular latency; these require platform
runtime verification.
