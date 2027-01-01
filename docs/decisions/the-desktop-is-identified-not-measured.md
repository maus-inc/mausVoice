# A window's identity decides whether it is a boundary, not its size

Date: 2026-12-01
Status: accepted

## Context

The pill deforms when it straddles the edge of the application window under it. The
desktop itself is not an edge anyone meets: a pill floating over the wallpaper should
stay round. The first implementation separated the two by extent, rejecting any window
that covered most of the monitor.

That rule cannot work. A fullscreen application covers the monitor exactly as the
desktop does -- a fullscreen video and a wallpaper are the same rectangle -- so no
threshold on area can answer a question that is about identity. Whichever way the
threshold was set, one of the two cases was wrong: high enough to reject the desktop
and a fullscreen window no longer deformed, low enough to keep the fullscreen window
and the pill deformed against the wallpaper.

## Decision

Each platform names the shell from something only the shell has, and reports the
result as a tag on the rectangle:

- **Windows**: the window class is `Progman` or `WorkerW`.
- **macOS**: the owning process name is `Dock` or `Window Server`. The window-list call
  also passes `kCGWindowListExcludeDesktopElements`, so the desktop is normally gone
  before the name is ever read. `Dock` is listed because desktop-picture windows are
  attributed to it on current releases; `kCGWindowOwnerName` is the process name and can
  vary by locale, so the name is a second line of defence behind the API exclusion.
- **X11**: `_NET_WM_WINDOW_TYPE_DESKTOP` appears in `_NET_WM_WINDOW_TYPE`.

`WindowCover { rect, is_shell }` carries it, and the shared model deforms only when
`is_shell` is false. A platform that cannot tell answers "application", because
deforming against a wallpaper the user is not looking at is the smaller error.

Rejected: the area threshold (above), and drawing the desktop as a boundary *and*
special-casing fullscreen (it needs two rules where one tag does the work).

## Consequences

The two cases are now separable on every platform that queries windows at all --
Windows, macOS and X11. Wayland is the exception and not a gap in this rule: a client
is not told where its own surface is, let alone another application's, so it returns no
contact and the shell-versus-application question never arises there.

A newly discovered shell -- a different compositor's desktop window, a screensaver -- is
fixed by naming it rather than by retuning a number.

`Finder` is deliberately *not* named as the shell. It was, briefly, on the theory
that some sessions attribute the desktop to it -- but Finder owns every Finder
window, and the owner name cannot tell one of those from a desktop icon window.
Naming it turned every Finder window into the shell, so the pill silently refused
to deform against the application a person is most likely to have open. The
API-level exclusion is what removes the desktop; the name is only a fallback for a
session that returns a desktop entry anyway.

The cost is three platform-specific queries to keep working instead of one shared
constant, and X11 needs a property read per candidate window. If a shell goes unnamed
the pill deforms against the wallpaper: visible, harmless, and caught by the tests that
pin each platform's names.
