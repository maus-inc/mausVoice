pub mod app;
pub mod commands;
pub mod db;
pub mod domain;
pub mod errors;
pub mod overlay;
pub mod pill_position;
pub mod pill_preferences;
pub mod pill_process;
pub mod platform;
pub mod state;
pub mod system;
pub mod utils;
pub mod voice_activation;

pub fn run() {
    app::run(tauri::generate_context!()).expect("tauri runtime failure");
}

/// Test-only: the one process environment this test binary has.
///
/// `cargo test` runs a crate's tests on many threads inside ONE process, so a
/// `std::env::set_var` in one test is visible to every other test running at the same
/// moment. Two module-local locks used to guard this -- `PATH_GUARD` in `commands` and
/// `ENV_LOCK` in `platform::linux::launch_env` -- and because neither could exclude the
/// other, the two modules could still interleave. One process has one environment, so it
/// gets one lock.
///
/// This module is LAST in the file because `clippy::items_after_test_module` is right
/// to insist: an item after a `#[cfg(test)] mod` reads as belonging to it.
///
/// It is gated `not(target_os = "windows")` because that is exactly where its users are:
/// `commands::tests::terminal_command_runs_ls_without_path_in_environment` is
/// `not(windows)`, the `mkfifo` block in `commands::tests` is `cfg(unix)`, and
/// `platform::linux::launch_env` is `cfg(target_os = "linux")`. On a Windows test binary
/// all three are compiled out, and `-D warnings` then reports `ENV` and `lock` as dead code
/// -- which is what `Rust (Windows-gated code)` did, the one gate that runs on
/// `windows-2022`.
///
/// Gated rather than given an `allow(dead_code)`, on purpose. The lock itself is not
/// Unix-specific -- a process has one environment on every platform -- and an allowance
/// would silence dead code in this module forever, including the next item that really is
/// unused. A Windows test that mutates the environment should have to widen this predicate,
/// and the compile error it gets names the line to widen.
///
/// Take it in any test that mutates the environment, or that resolves a program through
/// `PATH`. The second half is easy to forget and is the one that bites: a bare
/// `Command::new("mkfifo")` searches `PATH`, so it fails while another test has `PATH`
/// removed -- and `if let Ok(status)` around the result turns that into a silently skipped
/// assertion rather than a red test.
/// Test-only: the one logger this test binary can install.
///
/// `log::set_boxed_logger` succeeds once per process and every test in the
/// crate shares it, so a second module that installs its own logger silently
/// gets nothing on the threads it cares about. This module installs the one
/// logger, on demand, and records every line into a thread-local buffer, so a
/// test reads only what its own thread logged even while other tests run in
/// parallel. Capturing clears the buffer first, so a test never sees a line
/// from the run before it.
///
/// The process-wide level is raised once and left alone, because changing it
/// per test would race with every other test in the binary. Callers filter by
/// level when they read.
#[cfg(test)]
pub(crate) mod test_log {
    use std::cell::RefCell;
    use std::sync::Once;

    /// A test that logs in a loop must not grow its thread's buffer without
    /// bound, and the newest lines are the ones a failing test needs.
    const MAX_LINES: usize = 1024;

    thread_local! {
        static LINES: RefCell<Vec<(log::Level, String)>> = const { RefCell::new(Vec::new()) };
    }

    struct Capture;

    impl log::Log for Capture {
        fn enabled(&self, _metadata: &log::Metadata) -> bool {
            true
        }

        fn log(&self, record: &log::Record) {
            LINES.with(|lines| {
                let mut lines = lines.borrow_mut();
                if lines.len() >= MAX_LINES {
                    lines.remove(0);
                }
                lines.push((record.level(), record.args().to_string()));
            });
        }

        fn flush(&self) {}
    }

    static INSTALL: Once = Once::new();

    /// Run `f` and return the lines it logged on this thread at `level` or above.
    pub(crate) fn capture_at(level: log::Level, f: impl FnOnce()) -> Vec<String> {
        INSTALL.call_once(|| {
            log::set_boxed_logger(Box::new(Capture)).expect("capture logger must install");
            log::set_max_level(log::LevelFilter::Trace);
        });
        LINES.with(|lines| lines.borrow_mut().clear());
        f();
        LINES.with(|lines| {
            lines
                .borrow()
                .iter()
                .filter(|(recorded, _)| *recorded <= level)
                .map(|(recorded, line)| format!("{recorded}: {line}"))
                .collect()
        })
    }

    /// Run `f` and return the warnings and errors it logged on this thread.
    pub(crate) fn capture_warnings(f: impl FnOnce()) -> Vec<String> {
        capture_at(log::Level::Warn, f)
    }
}

#[cfg(all(test, not(target_os = "windows")))]
pub(crate) mod test_env {
    use std::sync::{Mutex, MutexGuard};

    pub(crate) static ENV: Mutex<()> = Mutex::new(());

    /// Take [`ENV`]. A poisoned mutex means some other test panicked while holding it,
    /// which says nothing about this one's precondition, so the state is recovered rather
    /// than propagated as a second, misleading failure.
    pub(crate) fn lock() -> MutexGuard<'static, ()> {
        ENV.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}
