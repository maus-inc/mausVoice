# The Windows dispatch stall is a tao 0.38 fix, so the desktop app moves to the Tauri 2.13 line

Date: 2026-12-25
Status: accepted

## Context

Issue #542 reported the Windows build logging the same line 10,241 times:

```
Failed to schedule WebView keepalive: runtime error: failed to send message to the webview
```

The message is what `WebviewWindow::run_on_main_thread` returns when the runtime cannot
hand work to the event loop. Nothing in it says whether the window still exists, whether
the loop is running, or whether the work ever ran. The keepalive retried every 500 ms for
the rest of the session, so a single stall filled a log directory capped at 250 MB and
buried the one line a bug report needs, which is the recovery.

The cause is upstream. `EventLoopProxy::send_event` posted `USER_EVENT_MSG_ID` before it
queued the event, and the window procedure answered that message with a blocking
`recv()`. A sending thread preempted between the post and the queue left the event loop
thread waiting for an event that was never queued, so the loop stopped retrieving
messages until the send completed. The fix, `tao` commit `7315d1f` (pull request 1394,
issue 1393, released in tao 0.38.0), queues first and posts after, and drains with
`try_recv`. The 0.38.0 changelog entry reads "On Windows, fix the event loop sometimes
freezing while waiting for an `EventLoopProxy::send_event` event that had not arrived
yet."

`tauri-runtime-wry` 2.13.0 requires `tao ^0.38`, so the fix arrives with the Tauri 2.13
line and with nothing earlier. This desktop app pinned `tauri = "=2.10.3"`, which
resolves tao 0.37.x.

## Decision

Move the desktop app and the Windows installer to `tauri = "=2.13.1"`,
`tauri-build = "=2.8.1"` and `tauri-plugin-dialog = "=2.9.0"`, and raise the sibling
dependencies the new line requires, `rfd` 0.15 to 0.18, `gtk` 0.18 to 0.19 and
`webkit2gtk` 2 to 3. Raise `rust-toolchain.toml` from 1.88.0 to 1.97.0, which the
resolved graph requires, and keep the runtime side of the issue inside our own code as
well, because a fixed upstream still has to be observable when it stalls:

- `platform/windows/window.rs` keeps the visibility keepalive, gains a stop channel so
  shutdown does not leave a thread scheduling work against a closing window, and backs
  off from 500 ms to 30 s while dispatch keeps failing instead of retrying at full rate.
- `platform/windows/dispatch_probe.rs` asks the thread that owns the window whether it
  still retrieves messages, with `SendMessageTimeoutW` and `WM_NULL`. This is the only
  cross-thread evidence the stack offers, because a stalled loop still returns `Ok` from
  `run_on_main_thread`.
- `system/dispatch_health.rs` writes the first failure in full, one summary per minute
  with a suppressed count, the recovery line, and a separate report for a probe stall.
  `the_reported_session_flood_becomes_nineteen_lines` replays the reported 10,241
  attempts at the keepalive cadence and asserts what reaches the log: one error line, 17
  minute summaries, and one recovery line naming the total. The stall itself is injected
  by the test's timestamps rather than produced by a real WebView2 failure, so the test
  pins the reporting contract at the reported volume and not the platform fault.

Rejected: pinning `tao` directly through `[patch.crates-io]` to keep Tauri 2.10. A patch
entry would have to keep working against a `tauri-runtime-wry` that was never built for
it, and the tree would then carry two version stories for one dependency line.

## Consequences

- The MSRV is now 1.97.0, set by `cargo-platform` 0.3.5 through `cargo_metadata` 0.23,
  above the 1.92 floors that `tao` 0.38, `wry` 0.58, `tauri` 2.13 and `rfd` 0.18
  declare and the 1.94 floor of `tauri-plugin-dialog` 2.9. Never pass
  `--ignore-rust-version` here, because Cargo would then build crates that do not
  compile on the chosen compiler.
- The vendored payload on `vendor/sandbox-toolchain` still carries Rust 1.88.0, and
  `setup-toolchain.sh` refuses to install it while `rust-toolchain.toml` pins a different
  channel, naming both versions and the rebuild instruction. That guard landed with PR
  #546, merged as `00bbb61b`, and the script also selects the compiler and `rust-std`
  archives by the payload channel, so a rebuilt payload installs without a script change.
  Until the branch is rebuilt at 1.97.0, that is gap G41, not a workaround to remove. The
  rebuild recipe is `docs/sandbox-toolchain-vendor-spec.md`.
- `cargo clippy` on Linux does not compile `#[cfg(windows)]` code. The local proof for
  `platform/windows/dispatch_probe.rs` and the keepalive changes is a cross-target
  `cargo check --target x86_64-pc-windows-gnu` against the vendored mingw toolchain,
  which builds every `cfg(windows)` module under the 1.97.0 type rules. The measured
  recipe and its one payload gap are in `engineering/rust-toolchain.md`. The
  `rust-windows-gated` job on `windows-2022` stays the msvc proof, and it executes the
  three Win32 unit tests in `dispatch_probe.rs` along with the keepalive and
  dispatch-health tests, after provisioning the WebView2 runtime the desktop test binary
  links. `docs/decisions/windows-gated-tests-run-on-windows.md` records that change.
- Our own `windows` crate had to move with the line, from 0.61.3 to 0.62.2. `tao` 0.38
  compiles against 0.62, so a keepalive that passed `window.hwnd()` into an API typed by
  0.61 failed to compile with `expected HWND, found windows::Win32::Foundation::HWND`,
  and the four `windows` features the 0.61 side used to inherit from `tao`'s own
  dependency (`Win32_Graphics_Gdi`, `Win32_UI_HiDpi`, `Win32_System_Ole`, `Win32_Graphics`)
  disappeared with it. One version in the graph and the features we use declared in
  `Cargo.toml` is the fix for both, and it is why the cross-target check, not Linux
  clippy, has to run before a Windows change ships.
- The JavaScript side of the same line has to move with the crates. `tauri build`
  refuses a tree where `@tauri-apps/api` and the `tauri` crate disagree on the minor
  version, so the 2.13.1 crate needs `@tauri-apps/api` 2.13 and `tauri-plugin-dialog`
  2.9.0 needs `@tauri-apps/plugin-dialog` 2.9. The first `Build Desktop` run on the
  upgrade failed on exactly that check for Linux ARM64, after the sidecar had already
  built, so the fix is in the manifests, not the build script. `apps/preview`,
  `packages/desktop-native-apis` and `packages/desktop-utils` carry the same pin and
  moved with it, which keeps one `@tauri-apps/api` in the lockfile instead of two.
- `HWND` is not `Send` in `windows` 0.62, because the type wraps a raw pointer. The
  probe's test scaffolding spawned a thread that sent the handle back over an
  `mpsc` channel, which compiles on gnu only when test targets are built. It reached
  `rust-windows-gated` and failed there. The handle now crosses as its address and is
  rebuilt with `HWND(raw as *mut c_void)`, and the cross-target command in
  `engineering/rust-toolchain.md` carries `--all-targets` so the same gap cannot pass
  locally again.
- `apps/windows-installer/src-tauri` pinned `windows` 0.58 for three features that no
  file in that crate imports. Removing the unused dependency and regenerating its
  lockfile leaves one `windows` 0.62 in that graph too, which is the same duplicate
  handle class this record exists to close.
- The probe cannot ask the event loop for the window handle. On the 2.13 line
  `Window::hwnd()` sends a request to the loop and waits on `recv()` with no timeout,
  so a probe that resolved the handle per attempt would block inside its own first
  call on exactly the stall it exists to report. The handle is captured once during
  setup, on the main thread while the loop still answers, and the worker receives its
  address because `HWND` is not `Send`. `IsWindow` stays ahead of every timed probe so
  a closed window still reports `TargetGone`. The compile proof for any change on this
  path is `rust-windows-gated` and the Windows half of `Lint Desktop`, because a Linux
  host never compiles `cfg(windows)` code.
- A later dependency bump that moves `tao` again should be checked against this record
  first. The probe, the backoff and the reporter stay valuable even with the upstream
  fix in place, because they are what makes the next stall diagnosable instead of a
  silent freeze.
