# The Windows-gated desktop tests execute on a Windows runner

Date: 2026-12-26
Status: accepted

## Context

The `cfg(windows)` half of `apps/desktop/src-tauri` was compiled and linted on
`windows-2022` and executed nowhere. The record in
`.github/workflows/test-desktop-unit.yml` said so, and
`scripts/ci/windows-tauri-imports.test.mjs` pinned it with a guard that failed on
any `cargo test` against the crate under a Windows runner.

The stated reason was the link. The desktop crate's test binary links the whole
lib, which reaches `tauri` -> `wry` -> `webview2-com` -> `WebView2Loader.dll`, so
the process needs a WebView2 runtime to start. Without one it exits before
libtest reports anything, and the failure reads as a loader error rather than a
missing prerequisite.

That left the Windows keepalive, the dispatch probe and the dispatch-health
reporter covered by compilation alone. Issue #542 added tests for all three, and
a compile is not an execution: a test that never ran cannot show that a stalled
Win32 message loop is detected, that the retry delay backs off, or that a
destroyed window stops the worker.

## Decision

`rust-windows-gated` provisions the WebView2 Evergreen runtime and then runs the
two filters that name the Windows-gated coverage,
`platform::windows::` and `system::dispatch_health::`. Provisioning is explicit:
the job reads the runtime version from the Edge Update registry key, installs the
silent Evergreen installer only when the key is empty, and fails the job when the
install produced nothing.

Three properties keep the run honest.

- The `cargo test` line names `--manifest-path apps/desktop/src-tauri/Cargo.toml`,
  so the crate a run covers is visible on the line and to the scan in
  `scripts/ci/windows-tauri-imports.test.mjs`. A step that leaves the crate to
  `working-directory` is invisible to that scan, and invisibility is how this
  record rotted the first time.
- Each filter runs separately and must report `test result: ok. <n> passed` with
  `n` above zero. A filter that matches no test fails the step instead of
  passing it.
- The guard in `scripts/ci/windows-tauri-imports.test.mjs` asserts the
  provisioning step comes before the tests, that both filters are present, that
  the count check is present, and that the note above the job no longer claims
  the tests do not execute. It also pins the exact set of Windows `cargo test`
  records against the crate, which is now the gated job's one line.

## What the first native run found

The first run that executed the tests, on head `02fe132a`, failed two of the
thirty-one `platform::windows::` tests, both in
`apps/desktop/src-tauri/src/platform/windows/init.rs`, on `windows_quote`. That
function re-quotes every argument of the running process when the app relaunches
itself elevated, so a wrong quote changes the arguments the elevated process
receives.

Two distinct defects sat behind one module.

- The implementation emitted `backslashes + 1` backslashes before an embedded
  quote. The parser wants `backslashes * 2 + 1`, so `a\"b` came out as `a\\"b`
  and parsed back as `a\b`. Only the case with no backslash before the quote
  happened to be correct, which is why the one hand-written test that covered it
  passed.
- The third expectation in `doubles_trailing_backslashes_before_closing_quote`
  was wrong on its own. It expected three trailing backslashes for an input with
  two, and the implementation was right.

The fix corrects the implementation, corrects the expectation, and adds
`every_quoted_argument_round_trips_through_command_line_to_argv`, which parses the
quoted argument with `CommandLineToArgvW` instead of comparing it to another
hand-written string. The expectations that remain are the parser's contract, not
a second opinion about it.

## Consequences

The Windows tests cost one link of the desktop test binary on a Windows runner,
on top of the clippy build the job already did, and one runtime install when the
image does not carry one.

A test that fails on Windows now fails the pull request instead of hiding behind
compilation, which is the point. The failure mode that motivated the old record,
a loader error with no test output, is still possible when the install silently
does nothing, and that is why the install step checks the registry afterwards
rather than trusting the exit code alone.
