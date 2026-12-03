# A window is rejected by what it is, not by what it paints

Date: 2026-12-01
Status: accepted

## Context

Enumerating the top-level windows returns windows that are on screen but are not
something a boundary can be met at: the pill's own toplevel, iconified windows,
zero-extent windows, and every override-redirect popup the toolkit owns -- menus,
tooltips, dropdowns, drag icons. The last group matters on X11, where a context menu
opening under the pill would otherwise make it deform against a menu.

There is a tempting shortcut: read the pixels under the pill and look for an edge. It
requires no platform query, and it "just works" for anything visible.

## Decision

Each layer rejects on a property the window server states, and nothing reads pixels.
The properties differ per platform, and the list below is X11's, because those are the
names in that layer:

- the pill's own toplevel, by handle (every platform);
- unmapped or unviewable windows, by `map_state` (X11);
- zero-extent windows, by the extent (every platform, through `usable`);
- override-redirect popups, by `override_redirect` (X11);
- the desktop shell, by identity (see
  `the-desktop-is-identified-not-measured.md`).

Windows has no `map_state` or `override_redirect` to read: it rejects by owner
(`GetWindowThreadProcessId` for the pill's own pid, zero for a stale handle) and by
`IsWindowVisible`. macOS rejects by layer (anything but `kCGWindowLayer == 0`) and by
the owner pid the list reports. Each platform states what it has, and all three hand the
shared crate a rectangle and, where they can name it, the shell tag.

Rejected: pixel inspection. It cannot tell the pill's own rendering from an
application's, it cannot run without a composited frame, it puts image analysis on the
frame path, and it answers differently for the same window depending on what that
window happens to be drawing.

Extent is intentionally *not* used to reject large windows, for the reason recorded in
the desktop decision: size cannot separate a fullscreen application from the shell.

## Consequences

The rules are pure predicates over values the platform already returns, so each one is
tested without an X server, a window server or a desktop session, and the animation and
redraw paths stay as cheap as they were.

A window type that is not in the list is treated as an application and deforms. That is
the intended direction: a false deformation is visible and harmless, while a missed one
makes the feature look broken.
