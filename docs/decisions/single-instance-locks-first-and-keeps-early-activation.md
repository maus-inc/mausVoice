# The single-instance guard is registered first and a request that beats the dashboard is kept

Date: 2026-12-21
Status: accepted

## Context

Issue #468 reports two dashboards after an auto-launch followed by a click on the
application icon. The app already registered `tauri-plugin-single-instance`, but
after the logging plugin and, on Linux, after the recording lifecycle plugin.

The plugin's guard is not created when the plugin is registered. It is created in
the plugin's own `setup` hook, which Tauri runs during `Builder::build` in
registration order, and Tauri creates the windows from `tauri.conf.json` later, in
`App::setup`. The official plugin documentation says:

> The Single Instance plugin must be the first one to be registered to work well.
> This assures that it runs before other plugins can interfere.

A launch that arrives before the guard exists is not recognised as a second
launch at all. It starts a complete second instance, and each instance creates its
own `main` window, so the person sees two dashboards. The second window lands
wherever its own `center: true` puts it, so a second display makes the duplicate
easier to notice. The issue says the displays are not the cause, only the most
visible symptom.

The guard also opens a second, quieter hole. Because the guard is live before the
dashboard window exists, the callback's `get_webview_window("main")` can return
`None` and the activation request is dropped with no trace. The person's click
does nothing and the dashboard stays hidden.

No code path in one process creates a second dashboard. `floating_window_create`
is the only other window producer and it labels windows `floating-N`.

## Decision

Register `tauri_plugin_single_instance` before every other plugin, so its guard is
created at the earliest point Tauri allows. Nothing else about the plugin changes,
and the existing platform activation functions remain the only way the dashboard
is shown.

Hold a secondary launch request in an `ActivationGate` until `setup_app` has
created the dashboard and applied its startup visibility. A request that arrives
earlier is recorded rather than dropped, and startup surfaces the window once.
Requests recorded in that interval collapse into one activation, because one
visible dashboard answers all of them and running the platform surface call once
per request is redundant work. Readiness is marked outside the window guard so a
missing window cannot defer every later request forever.

Honour `--mausvoice-autostart-hidden` on a secondary launch. An auto-launch that
arrives while mausVoice is already running asked to stay in the background, so it
does not pull the dashboard forward. A launch the person started never carries
the marker, so this cannot swallow a click.

Surface the dashboard through one call, `platform::surface_dashboard_window`. It
raises the window through the platform adapter, and when that reports the window
never got there it finishes the surface directly through
`window_surface::finish_surface`: unminimize, show, focus, then the same
on-screen verdict the adapters use. On Windows it also refuses to report a
surface when the window is still minimized, because that platform treats a
minimized window as hidden while the window still reports itself visible. A
click the person made must not end with a hidden window because the window
manager refused one call, and a show that returns success is not proof the
window is on screen. Startup, the deferred activation, the tray toggle and the
`surface_main_window` command all call it, so none of them can end in the shape
where the platform error was logged and the person was left looking at nothing.
When startup itself put the dashboard on screen, a request recorded during
startup is not surfaced a second time, because the window the person asked for
is already there.

## Consequences

The trigger for a duplicate is now closed at the mechanism the plugin documents,
rather than by hiding a second window after it exists.

The plugin keeps one gap this change does not close, on every platform. A second
process that arrives after the first one has claimed the singleton but before it
can be told to exit runs in full. On Linux the claim is the D-Bus name and the
notification is a method call on it, on macOS the claim is the listening socket
and the notification is a connection to it, and on Windows the claim is the mutex
while the notification needs the message window the same setup hook creates next,
so the Windows gap is the widest of the three. Closing it would need a second
process-level guard outside the plugin, which duplicates the lock the plugin
already holds without touching the ordering this issue reports, so this change
leaves it and records it here.

A launch that arrives before the dashboard exists now activates it, where it used
to do nothing. That is a deliberate behaviour change and it is what the issue asks
for. It is also why the deferred activation overrides a `TrayOnly` startup. The
person asked for the dashboard by launching again.

Registering the plugin first moves its setup hook ahead of the logging plugin's,
which is what installs the process logger. A panic inside the plugin's setup, the
one case being a Linux session with no D-Bus session bus to publish the service
on, now reaches stderr through the panic hook and `main.rs` instead of the log
file. The app has no window and no session to show one in either way, so the
cheaper side of that trade is the documented plugin order.

The log now separates the three events a duplicate-window report has to tell
apart. `Primary launch (autostart=..)`, `Secondary launch request ...`, and
`Dashboard activated`. `startup_diagnostics.log` gains a `Launch:` line for the
same reason.

Windows elevation is untouched. Its bootstrap helper already waits for the
original process to exit before launching the elevated copy, so the guard is free
when the replacement starts.

The updater relaunch is untouched. `relaunchApp` calls the process plugin's
`relaunch`, which reaches Tauri's `restart`. It spawns the replacement with
`Command::spawn` and then calls `exit(0)`. The replacement needs a full dynamic
link and Tauri build before it reaches the guard, which is far longer than the
parent's exit, so the parent has released the guard first. Registering the plugin
first shortens the replacement's path to the guard by a plugin setup hook, which
does not change that ordering.
