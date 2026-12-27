//! Reporting for work that has to run on the Tauri main thread.
//!
//! `run_on_main_thread` and the event emitter both hand work to the Windows
//! event loop, and both report the same opaque `runtime error: failed to send
//! message to the webview` when that loop stops pumping. Reporting every
//! attempt is what turned one stall into 10,241 error lines in the session
//! behind issue #542, against a log directory capped at 250 MB, and none of
//! those lines said whether the window still existed.
//!
//! The reporter keeps the first failure in full, writes one summary per
//! minute while it repeats, and writes the recovery line, which is the part a
//! bug report needs. [`Backoff`] keeps the retry rate from growing while the
//! loop is unresponsive, and [`Liveness`] turns probe results into the two
//! transitions worth knowing about.

use std::fmt::Display;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::utils::sync::lock;

/// How long a surface may keep failing before it is summarised again.
const SUMMARY_INTERVAL: Duration = Duration::from_secs(60);

/// How many consecutive probe misses mean the main thread stopped answering,
/// rather than being busy with one long task.
const MISSES_BEFORE_REPORT: u32 = 3;

/// A surface whose work has to reach the Tauri main thread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    /// The WebView2 keepalive that re-asserts controller visibility.
    Keepalive,
    /// Events emitted from background threads, such as `keys_held`.
    EventEmit,
}

impl Surface {
    fn name(self) -> &'static str {
        match self {
            Surface::Keepalive => "WebView keepalive",
            Surface::EventEmit => "event emit",
        }
    }
}

/// Why a dispatch attempt failed, as far as this process can tell it apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cause {
    /// The call returned an error, so the runtime reported the loop gone.
    Dispatch,
    /// The window the work was aimed at no longer exists.
    TargetGone,
}

impl Cause {
    fn name(self) -> &'static str {
        match self {
            Cause::Dispatch => "dispatch",
            Cause::TargetGone => "window gone",
        }
    }
}

/// What one probe of the main thread found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pump {
    Pumping,
    NotPumping,
    TargetGone,
}

/// A log line the reporter decided is worth writing.
pub struct Report {
    pub level: log::Level,
    pub line: String,
}

/// Counts consecutive failures for one surface and decides what to log.
pub struct Reporter {
    surface: Surface,
    failures: u32,
    first: Option<Instant>,
    last_report: Option<Instant>,
    cause: Option<Cause>,
    suppressed: u32,
}

impl Reporter {
    fn new(surface: Surface) -> Self {
        Self {
            surface,
            failures: 0,
            first: None,
            last_report: None,
            cause: None,
            suppressed: 0,
        }
    }

    /// Records one failure and returns the line to write, if any.
    ///
    /// The first failure is always written. A different cause is written at
    /// once, because it is a different fault. Everything else waits for the
    /// summary interval, and the repeats in between are counted, not written.
    fn failure(&mut self, cause: Cause, detail: &str, now: Instant) -> Option<Report> {
        self.failures += 1;
        let first = *self.first.get_or_insert(now);
        if self.failures == 1 {
            self.cause = Some(cause);
            self.last_report = Some(now);
            return Some(Report {
                level: log::Level::Error,
                line: format!(
                    "{} dispatch failed ({}): {detail}; retrying with backoff",
                    self.surface.name(),
                    cause.name()
                ),
            });
        }

        let changed = self.cause != Some(cause);
        let due = self
            .last_report
            .is_none_or(|last| now.saturating_duration_since(last) >= SUMMARY_INTERVAL);
        if !changed && !due {
            self.suppressed += 1;
            return None;
        }

        let line = format!(
            "{} dispatch still failing ({}): {} failures over {}s, {} repeats suppressed; {detail}",
            self.surface.name(),
            cause.name(),
            self.failures,
            now.saturating_duration_since(first).as_secs(),
            self.suppressed
        );
        self.cause = Some(cause);
        self.last_report = Some(now);
        self.suppressed = 0;
        Some(Report {
            level: log::Level::Warn,
            line,
        })
    }

    /// Records a success and returns the recovery line when failures preceded it.
    fn success(&mut self, now: Instant) -> Option<Report> {
        let failures = std::mem::take(&mut self.failures);
        let first = self.first.take();
        self.last_report = None;
        self.cause = None;
        self.suppressed = 0;
        if failures == 0 {
            return None;
        }
        let elapsed = first.map_or(0, |at| now.saturating_duration_since(at).as_secs());
        Some(Report {
            level: log::Level::Info,
            line: format!(
                "{} dispatch recovered after {failures} failures over {elapsed}s",
                self.surface.name()
            ),
        })
    }
}

/// One reporter per surface, so a stall in one does not reset the other.
fn reporter(surface: Surface) -> &'static Mutex<Reporter> {
    static KEEPALIVE: OnceLock<Mutex<Reporter>> = OnceLock::new();
    static EVENT_EMIT: OnceLock<Mutex<Reporter>> = OnceLock::new();
    match surface {
        Surface::Keepalive => {
            KEEPALIVE.get_or_init(|| Mutex::new(Reporter::new(Surface::Keepalive)))
        }
        Surface::EventEmit => {
            EVENT_EMIT.get_or_init(|| Mutex::new(Reporter::new(Surface::EventEmit)))
        }
    }
}

/// Records a failed dispatch for `surface` and writes it when it is newsworthy.
pub fn note_failure(surface: Surface, cause: Cause, detail: impl Display) {
    let detail = detail.to_string();
    let report = lock(reporter(surface)).failure(cause, &detail, Instant::now());
    write(report);
}

/// Records a successful dispatch for `surface`, closing any open failure run.
pub fn note_success(surface: Surface) {
    let report = lock(reporter(surface)).success(Instant::now());
    write(report);
}

fn write(report: Option<Report>) {
    if let Some(report) = report {
        log::log!(report.level, "{}", report.line);
    }
}

/// Turns a run of probe results into the transitions worth a log line.
#[derive(Default)]
pub struct Liveness {
    misses: u32,
    stalled: bool,
    gone: bool,
}

impl Liveness {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records one probe result. `None` means nothing changed that is worth
    /// writing, which is the ordinary case while the thread answers.
    pub fn observe(&mut self, pump: Pump) -> Option<Report> {
        match pump {
            Pump::Pumping => {
                self.misses = 0;
                if !self.stalled {
                    return None;
                }
                self.stalled = false;
                Some(Report {
                    level: log::Level::Info,
                    line: "The main thread answers probes again; WebView dispatch resumed".into(),
                })
            }
            Pump::NotPumping => {
                self.misses += 1;
                if self.stalled || self.misses < MISSES_BEFORE_REPORT {
                    return None;
                }
                self.stalled = true;
                Some(Report {
                    level: log::Level::Warn,
                    line: format!(
                        "The main thread has not answered {MISSES_BEFORE_REPORT} probes in a row; work queued for the WebView is not running"
                    ),
                })
            }
            Pump::TargetGone => {
                if self.gone {
                    return None;
                }
                self.gone = true;
                self.stalled = false;
                self.misses = 0;
                Some(Report {
                    level: log::Level::Warn,
                    line: "The main window is gone; the WebView keepalive stops here".into(),
                })
            }
        }
    }
}

/// Doubling retry delay for a surface that keeps failing.
pub struct Backoff {
    first: Duration,
    cap: Duration,
    next: Duration,
}

impl Backoff {
    pub fn new(first: Duration, cap: Duration) -> Self {
        Self {
            first,
            cap,
            next: first,
        }
    }

    /// The delay before the next attempt, doubling up to the cap.
    pub fn delay(&mut self) -> Duration {
        let delay = self.next;
        self.next = (self.next * 2).min(self.cap);
        delay
    }

    /// Returns to the ordinary interval after a success.
    pub fn reset(&mut self) {
        self.next = self.first;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The origin of a test's timestamps, read once so an assertion about a
    /// 59-second offset cannot drift past the 60-second window because the
    /// runner paused between calls.
    fn base() -> Instant {
        Instant::now()
    }

    fn at(base: Instant, offset: Duration) -> Instant {
        base + offset
    }

    #[test]
    fn the_first_failure_is_written_in_full() {
        let base = base();
        let mut reporter = Reporter::new(Surface::Keepalive);
        let report = reporter
            .failure(
                Cause::Dispatch,
                "runtime error: failed to send message to the webview",
                at(base, Duration::ZERO),
            )
            .expect("the first failure must be written");
        assert_eq!(report.level, log::Level::Error);
        assert!(report
            .line
            .contains("WebView keepalive dispatch failed (dispatch)"));
        assert!(report
            .line
            .contains("failed to send message to the webview"));
    }

    #[test]
    fn repeats_inside_the_summary_window_are_counted_not_written() {
        let mut reporter = Reporter::new(Surface::Keepalive);
        let base = base();
        let first = reporter.failure(Cause::Dispatch, "boom", at(base, Duration::ZERO));
        assert!(first.is_some());
        for second in 1..=100u32 {
            let offset = Duration::from_millis(500) * second;
            assert!(
                reporter
                    .failure(Cause::Dispatch, "boom", at(base, offset))
                    .is_none(),
                "repeat {second} inside the window must stay quiet"
            );
        }
        assert_eq!(reporter.suppressed, 100);
    }

    #[test]
    fn one_summary_is_written_per_interval_with_the_suppressed_count() {
        let mut reporter = Reporter::new(Surface::EventEmit);
        let base = base();
        reporter.failure(Cause::Dispatch, "boom", at(base, Duration::ZERO));
        for second in 1..=59u32 {
            let offset = Duration::from_secs(second.into());
            assert!(reporter
                .failure(Cause::Dispatch, "boom", at(base, offset))
                .is_none());
        }
        let first_summary = reporter
            .failure(Cause::Dispatch, "boom", at(base, Duration::from_secs(60)))
            .expect("the interval elapsed, so a summary is due");
        assert_eq!(first_summary.level, log::Level::Warn);
        assert!(first_summary.line.contains("61 failures over 60s"));
        assert!(first_summary.line.contains("59 repeats suppressed"));
        assert_eq!(reporter.suppressed, 0, "a summary resets the counter");

        for second in 61..=119u32 {
            let offset = Duration::from_secs(second.into());
            assert!(reporter
                .failure(Cause::Dispatch, "boom", at(base, offset))
                .is_none());
        }
        let second_summary = reporter
            .failure(Cause::Dispatch, "boom", at(base, Duration::from_secs(120)))
            .expect("a second interval elapsed");
        assert!(second_summary.line.contains("121 failures over 120s"));
        assert!(second_summary.line.contains("59 repeats suppressed"));
    }

    #[test]
    fn a_different_cause_is_written_at_once() {
        let mut reporter = Reporter::new(Surface::Keepalive);
        let base = base();
        reporter.failure(Cause::Dispatch, "boom", at(base, Duration::ZERO));
        let report = reporter
            .failure(
                Cause::TargetGone,
                "no window",
                at(base, Duration::from_millis(500)),
            )
            .expect("a different fault must not wait for the summary window");
        assert!(report.line.contains("window gone"));
        assert!(report.line.contains("2 failures over 0s"));
    }

    #[test]
    fn recovery_is_written_once_and_resets_the_run() {
        let mut reporter = Reporter::new(Surface::Keepalive);
        let base = base();
        reporter.failure(Cause::Dispatch, "boom", at(base, Duration::ZERO));
        reporter.failure(Cause::Dispatch, "boom", at(base, Duration::from_secs(1)));
        let recovery = reporter
            .success(at(base, Duration::from_secs(5)))
            .expect("a recovery after failures is news");
        assert_eq!(recovery.level, log::Level::Info);
        assert!(recovery.line.contains("recovered after 2 failures over 5s"));
        assert!(reporter.success(at(base, Duration::from_secs(6))).is_none());
        let next = reporter
            .failure(
                Cause::Dispatch,
                "boom again",
                at(base, Duration::from_secs(7)),
            )
            .expect("a new run reports its first failure in full");
        assert_eq!(next.level, log::Level::Error);
    }

    /// Issue #542's session produced 10,241 error lines from one stalled
    /// event loop. Replay that many attempts at the keepalive's cadence and
    /// count what reaches the log: the first failure in full, one summary per
    /// elapsed minute, and the recovery line that names the total.
    #[test]
    fn the_reported_session_flood_becomes_nineteen_lines() {
        const ATTEMPTS: u32 = 10_241;
        const CADENCE: Duration = Duration::from_millis(100);
        let mut reporter = Reporter::new(Surface::Keepalive);
        let base = base();
        let mut written = 0u32;
        for attempt in 0..ATTEMPTS {
            if reporter
                .failure(Cause::Dispatch, "boom", at(base, CADENCE * attempt))
                .is_some()
            {
                written += 1;
            }
        }
        assert_eq!(written, 18, "the first failure plus 17 minute summaries");
        assert_eq!(
            reporter.suppressed, 40,
            "the tail stays counted, not written"
        );

        let recovery = reporter
            .success(at(base, CADENCE * ATTEMPTS))
            .expect("the recovery line closes the run");
        assert_eq!(recovery.level, log::Level::Info);
        assert!(recovery.line.contains("recovered after 10241 failures"));
        assert!(recovery.line.contains("over 1024s"));
    }

    #[test]
    fn a_success_with_no_failures_writes_nothing() {
        let mut reporter = Reporter::new(Surface::EventEmit);
        let base = base();
        assert!(reporter.success(at(base, Duration::ZERO)).is_none());
    }

    #[test]
    fn the_retry_delay_doubles_to_the_cap_and_resets() {
        let mut backoff = Backoff::new(Duration::from_millis(500), Duration::from_secs(30));
        let delays: Vec<Duration> = (0..8).map(|_| backoff.delay()).collect();
        assert_eq!(
            delays,
            vec![
                Duration::from_millis(500),
                Duration::from_secs(1),
                Duration::from_secs(2),
                Duration::from_secs(4),
                Duration::from_secs(8),
                Duration::from_secs(16),
                Duration::from_secs(30),
                Duration::from_secs(30),
            ]
        );
        backoff.reset();
        assert_eq!(backoff.delay(), Duration::from_millis(500));
    }

    #[test]
    fn one_stray_probe_miss_is_not_a_stall() {
        let mut liveness = Liveness::new();
        assert!(liveness.observe(Pump::NotPumping).is_none());
        assert!(liveness.observe(Pump::NotPumping).is_none());
        assert!(liveness.observe(Pump::Pumping).is_none());
        assert!(liveness.observe(Pump::NotPumping).is_none());
    }

    #[test]
    fn a_stall_is_written_once_and_its_recovery_once() {
        let mut liveness = Liveness::new();
        assert!(liveness.observe(Pump::NotPumping).is_none());
        assert!(liveness.observe(Pump::NotPumping).is_none());
        let stall = liveness
            .observe(Pump::NotPumping)
            .expect("three misses in a row is a stall");
        assert_eq!(stall.level, log::Level::Warn);
        assert!(stall.line.contains("has not answered 3 probes"));
        assert!(liveness.observe(Pump::NotPumping).is_none());
        let resumed = liveness
            .observe(Pump::Pumping)
            .expect("a stall that ends is news");
        assert_eq!(resumed.level, log::Level::Info);
        assert!(resumed.line.contains("answers probes again"));
        assert!(liveness.observe(Pump::Pumping).is_none());
    }

    #[test]
    fn a_vanished_window_is_reported_once() {
        let mut liveness = Liveness::new();
        let gone = liveness
            .observe(Pump::TargetGone)
            .expect("a missing window is news");
        assert!(gone.line.contains("main window is gone"));
        assert!(liveness.observe(Pump::TargetGone).is_none());
    }
}
