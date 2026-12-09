# The dashboard is created hidden and one native decision shows it

Date: 2026-12-08
Status: accepted

## Context

mausVoice already had two ways a launch could end up without a dashboard: the
auto-launch entry passed `--mausvoice-autostart-hidden`, and the window
configuration created the main window visible, so a native `hide_main_window`
call during `setup_app` was the only thing that kept it off screen. Issue #469
adds a "Start minimized" preference that must work on a manual launch too,
independent of operating-system auto-launch, and must not flash a dashboard it
is about to hide.

## Decision

`tauri.conf.json` creates the main window with `"visible": false`. `setup_app`
makes one decision from two inputs, the auto-launch argument and the persisted
`start_minimized` column, and applies it through the existing platform
functions: `surface_main_window` for a normal launch and `hide_main_window` for
a hidden one. Both are the same functions the tray's "Open Dashboard" action
already uses, so there is no second way to show or hide the dashboard.

The preference is read from SQLite before the renderer loads, because the first
show happens first. A read failure logs and shows the dashboard. Both
preferences are unknown at that point, and the tray state with them, so hiding
could end as a process with no window and no tray item to open it: a dashboard
that should have stayed hidden is the cheaper mistake.

A hidden launch is reached through the tray, so the same function reads
`menu_bar_icon_hidden` and shows the dashboard when the person hid the tray
icon in Appearance. A second launch does surface the window through the
single-instance handler, but that is not a way in the person was told about, so
the rule stands: an unreachable process with no window and no tray item is worse
than a launch that ignored a preference the person cannot use. The settings row is disabled in that state and
says why, so nobody sets a switch that will not be honoured.

The updater's relaunch flag is untouched. A user who restarts into an update
did so from the dashboard, and the existing behaviour of showing it again on
the next launch is what "resume where you were" means there. The preference
governs cold launches, including manual ones.

## Consequences

A launch with the preference off still shows the dashboard, but through
`surface_main_window` rather than the window manager's own first show. That call
now reports whether the window reached the screen, and a failure falls back to a
direct `show()`, so the dashboard still appears unless both attempts fail. Only
then is it left hidden, reachable through the tray while the menu bar icon is
visible and through a second launch, which surfaces it in the single-instance
handler. Both failures are logged.

The window is no longer mapped before `setup_app` runs, which is what removes
the flash. Anything that assumed the window was visible at that point has to
call `surface_main_window` instead.
