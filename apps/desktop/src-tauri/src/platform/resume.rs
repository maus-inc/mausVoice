//! One recovery episode per system resume.
//!
//! A sleep, hibernation or session unlock tears down native state the renderer
//! cannot see: the low-level keyboard hook and a WASAPI capture stream. Before
//! this module the only recovery that existed was a `restart_key_listener` call
//! issued by the renderer when it received `desktop_resume`. That put the recovery lifecycle
//! in the one component the transition can also disturb, made it dependent on
//! the WebView being mounted at the moment the event was emitted, and gave three
//! separate wake signals three full teardown-and-spawn cycles for one wake.
//!
//! This module owns the episode in Rust instead:
//!
//! * every signal is reported here instead of acted on directly,
//! * signals within [`COALESCE_WINDOW`] of an episode join it rather than
//!   starting another,
//! * each subsystem is asked whether it is healthy, so a healthy stream is not
//!   destroyed because a duplicate notification arrived,
//! * the keyboard step waits for the listener to prove its hook instead of
//!   treating a spawned child as a working one,
//! * one structured line is logged per step and one summary per episode, so a
//!   bug report can say which subsystem failed and how long it took.
//!
//! The worker runs on its own thread. Nothing here touches the Tauri event loop,
//! so a slow device enumeration cannot freeze the dashboard or the tray.

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use crate::domain::{
    DesktopRecoveryPayload, DesktopRecoveryStep, EVT_DESKTOP_RECOVERY, EVT_DESKTOP_RESUME,
};

/// How long after an episode starts a further signal is folded into it.
///
/// One wake reaches this process as up to three messages: an APM resume, the
/// console display coming back on, and a session unlock. They arrive within a
/// second or two of each other. A genuine second wake inside this window is not
/// something a user can produce.
pub const COALESCE_WINDOW: Duration = Duration::from_secs(3);

/// How long the keyboard step waits for a restarted listener to prove its hook.
///
/// The listener reports `connected` as soon as its child speaks the wire
/// protocol, then promotes to `healthy_grab` after a 750 ms grace window with no
/// grab failure. Three seconds covers the grace window plus a cold child spawn.
pub const KEYBOARD_HEALTH_TIMEOUT: Duration = Duration::from_secs(3);

/// How many times an episode re-asks the hook when a session unlock arrives
/// during the episode. Each re-check costs up to `KEYBOARD_HEALTH_TIMEOUT`, so
/// the bound keeps a machine that keeps locking from holding the episode open
/// while still letting the last lock be followed by a check.
const MAX_KEYBOARD_RECHECKS: usize = 2;

/// What woke the machine, as far as the native watcher can tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeSignal {
    /// `PBT_APMRESUMEAUTOMATIC` or `PBT_APMRESUMESUSPEND`. The authoritative
    /// signal.
    ApmResume,
    /// The console display came back on after being off, which is the only
    /// signal some machines send.
    DisplayOn,
    /// `WTS_SESSION_UNLOCK`. The hook is torn down by the input-desktop switch.
    SessionUnlock,
}

impl ResumeSignal {
    pub fn as_str(self) -> &'static str {
        match self {
            ResumeSignal::ApmResume => "apm_resume",
            ResumeSignal::DisplayOn => "display_on",
            ResumeSignal::SessionUnlock => "session_unlock",
        }
    }
}

/// Whether a signal starts an episode or belongs to one already running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Admission {
    Start(u64),
    Coalesce,
}

/// Decides which signals start an episode.
///
/// Deliberately separate from the worker so the coalescing rule is a value that
/// can be tested with a clock rather than a thread and a sleep.
#[derive(Debug, Default)]
pub struct EpisodeTracker {
    next_episode: u64,
    started_at: Option<Instant>,
    finished_at: Option<Instant>,
    /// When the running or finished episode last checked the hook and read the
    /// signal queue. An unlock that arrives at or after this instant was never
    /// checked against, whether or not that check passed.
    keyboard_checked_at: Option<Instant>,
}

impl EpisodeTracker {
    /// Decides admission from `arrived_at`, the instant the worker took the
    /// signal off the channel, measured against the start of the last episode.
    /// A signal that arrived while an episode ran is folded into that episode by
    /// its drain rather than admitted here, so the window only has to cover the
    /// signals of one wake that reach the channel after the previous episode
    /// started.
    ///
    /// A session unlock is the exception. It is the one signal that can invalidate
    /// a hook the episode has already checked, so an unlock that arrives after that
    /// check starts its own episode. Folding it in would report the check the lock
    /// invalidated, and a hook that failed the check would stay broken until the
    /// next wake.
    pub fn admit(&mut self, signal: ResumeSignal, arrived_at: Instant) -> Admission {
        let covered = self
            .started_at
            .is_some_and(|started| arrived_at.saturating_duration_since(started) < COALESCE_WINDOW);
        // Only a finished episode can be invalidated. While one runs, the
        // unlock folds in and the step's own re-check handles it. A finished
        // episode with no recorded check never got that far, a panic for
        // example, so the unlock is the one chance to ask the hook again.
        let after_the_hook_was_checked = signal == ResumeSignal::SessionUnlock
            && self.finished_at.is_some()
            && self
                .keyboard_checked_at
                .is_none_or(|checked| arrived_at >= checked);
        if covered && !after_the_hook_was_checked {
            return Admission::Coalesce;
        }
        self.next_episode += 1;
        self.started_at = Some(arrived_at);
        self.finished_at = None;
        self.keyboard_checked_at = None;
        Admission::Start(self.next_episode)
    }

    /// Marks the running episode finished, which bounds the coalescing window.
    pub fn finish(&mut self, finished_at: Instant) {
        self.finished_at = Some(finished_at);
    }

    /// Records that the hook was checked and that every signal up to
    /// `checked_at` was seen. A later unlock is admitted as its own episode.
    pub fn note_keyboard_checked(&mut self, checked_at: Instant) {
        self.keyboard_checked_at = Some(checked_at);
    }
}

/// What one subsystem's recovery did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepOutcome {
    /// The subsystem answered its health check.
    Ok(String),
    /// There was nothing to recover, and why.
    Skipped(String),
    /// Recovery was attempted and the subsystem did not come back.
    Failed(String),
}

impl StepOutcome {
    fn as_str(&self) -> &'static str {
        match self {
            StepOutcome::Ok(_) => "ok",
            StepOutcome::Skipped(_) => "skipped",
            StepOutcome::Failed(_) => "failed",
        }
    }

    fn detail(&self) -> &str {
        match self {
            StepOutcome::Ok(detail)
            | StepOutcome::Skipped(detail)
            | StepOutcome::Failed(detail) => detail,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepReport {
    pub subsystem: &'static str,
    pub outcome: StepOutcome,
    pub duration: Duration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpisodeReport {
    pub episode: u64,
    pub signals: Vec<ResumeSignal>,
    pub steps: Vec<StepReport>,
    pub duration: Duration,
    /// The last instant the episode looked at the signal queue. A signal that
    /// arrives later was not folded into this episode.
    pub checked_at: Instant,
}

/// `degraded` once any attempted step failed. A skipped step is not a failure:
/// there was nothing to recover for that subsystem on this machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EpisodeStatus {
    Recovered,
    Degraded,
}

impl EpisodeStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            EpisodeStatus::Recovered => "recovered",
            EpisodeStatus::Degraded => "degraded",
        }
    }
}

impl EpisodeReport {
    pub fn status(&self) -> EpisodeStatus {
        if self
            .steps
            .iter()
            .any(|step| matches!(step.outcome, StepOutcome::Failed(_)))
        {
            EpisodeStatus::Degraded
        } else {
            EpisodeStatus::Recovered
        }
    }

    /// One line for the log: which signals, what each subsystem did, how long.
    pub fn summary_line(&self) -> String {
        let signals = self
            .signals
            .iter()
            .map(|signal| signal.as_str())
            .collect::<Vec<_>>()
            .join(",");
        let steps = self
            .steps
            .iter()
            .map(|step| format!("{}={}", step.subsystem, step.outcome.as_str()))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "resume episode {} ({signals}) {} in {}ms: {steps}",
            self.episode,
            self.status().as_str(),
            self.duration.as_millis(),
        )
    }

    pub fn payload(&self) -> DesktopRecoveryPayload {
        DesktopRecoveryPayload {
            episode: self.episode,
            status: self.status().as_str().to_string(),
            signals: self
                .signals
                .iter()
                .map(|signal| signal.as_str().to_string())
                .collect(),
            steps: self
                .steps
                .iter()
                .map(|step| DesktopRecoveryStep {
                    subsystem: step.subsystem.to_string(),
                    outcome: step.outcome.as_str().to_string(),
                    detail: step.outcome.detail().to_string(),
                    duration_ms: step.duration.as_millis() as u64,
                })
                .collect(),
            duration_ms: self.duration.as_millis() as u64,
        }
    }
}

/// The subsystems a resume has to put back, in the order they are attempted.
///
/// Behind a trait so the episode sequence and its aggregation can be tested
/// without a keyboard child process, an audio device or a pill.
pub trait RecoveryEffects {
    fn recover_keyboard(&self) -> StepOutcome;
    fn recover_audio(&self) -> StepOutcome;
    fn recover_pill(&self) -> StepOutcome;
}

fn time_step(subsystem: &'static str, run: impl FnOnce() -> StepOutcome) -> StepReport {
    let started = Instant::now();
    let outcome = run();
    let report = StepReport {
        subsystem,
        outcome,
        duration: started.elapsed(),
    };
    match &report.outcome {
        StepOutcome::Ok(detail) => log::info!(
            "lifecycle: {} recovered in {}ms: {detail}",
            report.subsystem,
            report.duration.as_millis(),
        ),
        StepOutcome::Skipped(detail) => {
            log::info!("lifecycle: {} skipped: {detail}", report.subsystem,)
        }
        StepOutcome::Failed(detail) => log::warn!(
            "lifecycle: {} did not recover in {}ms: {detail}",
            report.subsystem,
            report.duration.as_millis(),
        ),
    }
    report
}

/// Runs one episode's steps and returns what happened.
pub fn run_episode<E: RecoveryEffects>(
    effects: &E,
    episode: u64,
    signals: &[ResumeSignal],
) -> EpisodeReport {
    run_episode_draining(effects, episode, signals, &|| Vec::new())
}

/// Runs the steps, then folds in the signals that arrived while they ran.
///
/// An unlock is the one signal that says the session was locked, and the lock is
/// what tears the hook down. A signal that waits in the queue until the episode
/// finishes would otherwise be dropped as a duplicate of an episode that already
/// reported `keyboard=ok`, so the hook is asked again and the queue is read once
/// more before the episode is reported. Nothing else is re-run: a lock holds the
/// capture stream and the pill open.
fn run_episode_draining<E: RecoveryEffects>(
    effects: &E,
    episode: u64,
    signals: &[ResumeSignal],
    drain: &dyn Fn() -> Vec<ResumeSignal>,
) -> EpisodeReport {
    let started = Instant::now();
    let mut signals = dedupe_signals(signals);
    log::info!(
        "lifecycle: resume episode {episode} starting ({})",
        signals
            .iter()
            .map(|signal| signal.as_str())
            .collect::<Vec<_>>()
            .join(","),
    );

    // Summed across attempts rather than measured as a span, because the audio
    // and pill steps run between the first attempt and the re-checks and their
    // time is reported by their own steps.
    let mut keyboard_total = Duration::ZERO;
    let mut keyboard = time_step("keyboard", || effects.recover_keyboard());
    keyboard_total += keyboard.duration;
    let audio = time_step("audio", || effects.recover_audio());
    let pill = time_step("pill", || effects.recover_pill());

    // The instant is taken before the last read, not after it. Everything queued
    // at this instant is read by the drain that follows, so it was seen. A signal
    // that arrives later either gets read by that drain, and acted on, or carries
    // an arrival time at or after this instant and is admitted as its own episode.
    let mut rechecks = 0;
    let checked_at = loop {
        let read_at = Instant::now();
        let late = drain();
        let unlocked = late.contains(&ResumeSignal::SessionUnlock);
        signals.extend(late);
        if !unlocked {
            break read_at;
        }
        if rechecks < MAX_KEYBOARD_RECHECKS {
            log::info!(
                "lifecycle: a session unlock arrived after the keyboard step; asking the hook again"
            );
            keyboard = time_step("keyboard", || effects.recover_keyboard());
            keyboard_total += keyboard.duration;
            rechecks += 1;
            continue;
        }
        // The session keeps locking, so no check can be the last word on the
        // hook: the check this step reports predates the lock that just landed.
        // Reporting it as ok would be the same false proof the re-check exists
        // to prevent, and the loop needs a bound so a machine that keeps locking
        // cannot hold the episode open.
        keyboard = StepReport {
            subsystem: "keyboard",
            outcome: StepOutcome::Failed(
                "the session kept locking, so the hook could not be proven".into(),
            ),
            // Every attempt, because the outcome describes all of them.
            duration: keyboard_total,
        };
        break read_at;
    };
    let signals = dedupe_signals(&signals);

    let report = EpisodeReport {
        episode,
        signals,
        steps: vec![keyboard, audio, pill],
        duration: started.elapsed(),
        checked_at,
    };
    match report.status() {
        EpisodeStatus::Recovered => log::info!("lifecycle: {}", report.summary_line()),
        EpisodeStatus::Degraded => log::warn!("lifecycle: {}", report.summary_line()),
    }
    report
}

fn dedupe_signals(signals: &[ResumeSignal]) -> Vec<ResumeSignal> {
    let mut deduped: Vec<ResumeSignal> = Vec::with_capacity(signals.len());
    for signal in signals {
        if !deduped.contains(signal) {
            deduped.push(*signal);
        }
    }
    deduped
}

/// The production effects: the real keyboard listener and capture manager.
struct AppEffects {
    app: AppHandle,
}

impl RecoveryEffects for AppEffects {
    fn recover_keyboard(&self) -> StepOutcome {
        if crate::platform::get_hotkey_strategy()
            != crate::platform::common::LISTENER_HOTKEY_STRATEGY
        {
            return StepOutcome::Skipped(
                "this platform reads the hotkey without a keyboard listener".into(),
            );
        }
        if !crate::platform::common::permission_authorized(
            crate::platform::permissions::check_accessibility_permission(),
        ) {
            return StepOutcome::Skipped("accessibility permission is not authorized".into());
        }
        if let Err(error) = crate::platform::keyboard::start_key_listener(&self.app) {
            return StepOutcome::Failed(format!("restarting the listener failed: {error}"));
        }
        // A spawned child is not a working hook: `rdev::grab` can fail inside it
        // and the command still returns Ok. Ask the health machine instead.
        let state = crate::platform::keyboard::await_proven_health(KEYBOARD_HEALTH_TIMEOUT);
        if crate::platform::keyboard::health_proves_hook(state) {
            StepOutcome::Ok(format!("restarted, health {}", state.as_str()))
        } else {
            StepOutcome::Failed(format!(
                "restarted but the hook never proved itself, health {}",
                state.as_str()
            ))
        }
    }

    fn recover_audio(&self) -> StepOutcome {
        let Some(warm) = self
            .app
            .try_state::<std::sync::Arc<dyn crate::platform::WarmCapture>>()
        else {
            return StepOutcome::Skipped("no capture manager is registered".into());
        };
        match warm.recover_after_resume() {
            crate::platform::AudioRecovery::Healthy => {
                StepOutcome::Ok("the held stream is still delivering".into())
            }
            crate::platform::AudioRecovery::Reopened { reason } => {
                StepOutcome::Ok(format!("reopened the held stream after {reason}"))
            }
            crate::platform::AudioRecovery::Released { reason } => StepOutcome::Skipped(format!(
                "released the held stream after {reason}; the next press opens a device"
            )),
            crate::platform::AudioRecovery::Silent { reason } => StepOutcome::Failed(format!(
                "the replacement stream stayed silent after {reason}"
            )),
            crate::platform::AudioRecovery::Idle => {
                StepOutcome::Skipped("no capture stream is held".into())
            }
            crate::platform::AudioRecovery::Recording => {
                StepOutcome::Skipped("a recording owns the device".into())
            }
            crate::platform::AudioRecovery::Unavailable { reason } => {
                StepOutcome::Failed(format!("the microphone did not come back: {reason}"))
            }
        }
    }

    fn recover_pill(&self) -> StepOutcome {
        match crate::overlay::restart_after_resume(&self.app) {
            crate::platform::PillRestart::Restarted => {
                StepOutcome::Ok("the process had exited and was replaced".into())
            }
            crate::platform::PillRestart::Skipped(reason) => StepOutcome::Skipped(reason.into()),
            crate::platform::PillRestart::Failed(reason) => StepOutcome::Failed(reason),
        }
    }
}

fn signal_sender() -> &'static OnceLock<Sender<ResumeSignal>> {
    static SENDER: OnceLock<Sender<ResumeSignal>> = OnceLock::new();
    &SENDER
}

fn install_lock() -> &'static Mutex<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    &LOCK
}

/// Starts the recovery worker. Idempotent, and retryable after a failed spawn.
///
/// Called from [`note_signal`] rather than from setup, so a signal can never
/// arrive before the worker exists. The sender is published only once the thread
/// is running, because a sender left behind by a failed spawn would make every
/// later wake fail to queue with no way to install a worker again.
pub fn install(app: &AppHandle) {
    if signal_sender().get().is_some() {
        return;
    }
    let _guard = install_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if signal_sender().get().is_some() {
        return;
    }
    let (sender, receiver) = mpsc::channel();
    let effects = AppEffects { app: app.clone() };
    let spawned = std::thread::Builder::new()
        .name("mausvoice-resume".to_string())
        .spawn(move || worker(effects, receiver));
    match spawned {
        Ok(_) => {
            let _ = signal_sender().set(sender);
        }
        Err(error) => log::error!("lifecycle: could not spawn the resume worker: {error}"),
    }
}

/// Reports one wake signal. The worker decides whether it starts an episode.
pub fn note_signal(app: &AppHandle, signal: ResumeSignal) {
    install(app);
    let Some(sender) = signal_sender().get() else {
        log::error!(
            "lifecycle: {} arrived with no resume worker; recovery was not attempted",
            signal.as_str()
        );
        return;
    };
    log::info!("lifecycle: {} reported", signal.as_str());
    if let Err(error) = sender.send(signal) {
        log::error!("lifecycle: could not queue {}: {error}", signal.as_str());
    }
}

fn worker(effects: AppEffects, receiver: Receiver<ResumeSignal>) {
    let mut tracker = EpisodeTracker::default();
    while let Ok(signal) = receiver.recv() {
        // The instant is read here, not where the signal was reported. A
        // reporter preempted between reading a clock and queueing its message
        // would otherwise hand over a stamp older than a read that already
        // finished, and the episode would coalesce an unlock it never saw. The
        // episode relies on this: an arrival at or after its last read is its
        // own episode.
        let arrived_at = Instant::now();
        let admission = tracker.admit(signal, arrived_at);
        let Admission::Start(episode) = admission else {
            log::info!(
                "lifecycle: {} arrived inside the {}s coalescing window of the last episode, so no second episode started",
                signal.as_str(),
                COALESCE_WINDOW.as_secs()
            );
            continue;
        };

        // Mark the start for the renderer before the steps run, because the
        // dashboard refresh and its lifecycle bus read `desktop_resume` and
        // should not wait for a device open.
        if let Err(error) = effects.app.emit(EVT_DESKTOP_RESUME, ()) {
            log::error!("lifecycle: failed to emit desktop_resume: {error}");
        }

        let mut signals = vec![signal];
        while let Ok(next) = receiver.try_recv() {
            signals.push(next);
        }

        // A panic in a step must not take the worker down with it: the next
        // resume would then have no coordinator at all.
        let drain = || {
            let mut late = Vec::new();
            while let Ok(next) = receiver.try_recv() {
                late.push(next);
            }
            late
        };
        let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_episode_draining(&effects, episode, &signals, &drain)
        }));
        tracker.finish(Instant::now());

        match ran {
            Ok(report) => {
                // Recorded whether or not the step passed. A failed check still
                // means every earlier unlock was seen, and a later unlock is the
                // one event that can have fixed the hook.
                tracker.note_keyboard_checked(report.checked_at);
                if let Err(error) = effects.app.emit(EVT_DESKTOP_RECOVERY, report.payload()) {
                    log::error!("lifecycle: failed to emit desktop_recovery: {error}");
                }
            }
            Err(_) => log::error!(
                "lifecycle: resume episode {episode} panicked; the coordinator is still running"
            ),
        }
    }
}

/// A recording [`RecoveryEffects`] shared by the coordinator tests and the
/// Windows integration test, so both drive one fake rather than two copies that
/// can drift.
#[cfg(test)]
pub(crate) mod test_support {
    use super::{RecoveryEffects, StepOutcome};
    use std::sync::Mutex;

    pub(crate) struct RecordingEffects {
        calls: Mutex<Vec<&'static str>>,
        keyboard: StepOutcome,
        audio: StepOutcome,
        pill: StepOutcome,
    }

    impl RecordingEffects {
        pub(crate) fn new(keyboard: StepOutcome, audio: StepOutcome, pill: StepOutcome) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                keyboard,
                audio,
                pill,
            }
        }

        pub(crate) fn recorded(&self) -> Vec<&'static str> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl RecoveryEffects for RecordingEffects {
        fn recover_keyboard(&self) -> StepOutcome {
            self.calls.lock().unwrap().push("keyboard");
            self.keyboard.clone()
        }

        fn recover_audio(&self) -> StepOutcome {
            self.calls.lock().unwrap().push("audio");
            self.audio.clone()
        }

        fn recover_pill(&self) -> StepOutcome {
            self.calls.lock().unwrap().push("pill");
            self.pill.clone()
        }
    }

    /// The three subsystems answering as they do on a healthy machine: the hook
    /// comes back, and there is nothing held to rebuild or replace.
    pub(crate) fn all_ok() -> RecordingEffects {
        RecordingEffects::new(
            StepOutcome::Ok("restarted, health healthy_grab".into()),
            StepOutcome::Skipped("no capture stream is held".into()),
            StepOutcome::Skipped("the pill process is still running".into()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{all_ok, RecordingEffects as FakeEffects};
    use super::{
        dedupe_signals, run_episode, run_episode_draining, Admission, EpisodeStatus,
        EpisodeTracker, RecoveryEffects, ResumeSignal, StepOutcome, COALESCE_WINDOW,
        MAX_KEYBOARD_RECHECKS,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    fn tracker_and_clock() -> (EpisodeTracker, Instant) {
        (EpisodeTracker::default(), Instant::now())
    }

    #[test]
    fn the_first_signal_starts_an_episode() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1)
        );
    }

    #[test]
    fn a_signal_during_the_episode_joins_it() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1)
        );
        // Still running, a signal one second in.
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now + Duration::from_secs(1)),
            Admission::Coalesce,
        );
    }

    /// The reported defect: one wake produced an APM resume, a display-on and a
    /// session unlock, each of which tore the listener down and spawned it again.
    #[test]
    fn the_three_signals_of_one_wake_produce_one_episode() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1)
        );
        tracker.finish(now + Duration::from_millis(1_500));
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now + Duration::from_millis(200)),
            Admission::Coalesce
        );
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now + Duration::from_millis(900)),
            Admission::Coalesce
        );
    }

    /// A lock is the one signal that can invalidate a hook the episode already
    /// checked, so it gets its own episode instead of folding into the window.
    #[test]
    fn an_unlock_after_the_hook_was_checked_starts_its_own_episode() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1),
        );
        tracker.note_keyboard_checked(now + Duration::from_millis(400));
        tracker.finish(now + Duration::from_millis(450));
        assert_eq!(
            tracker.admit(
                ResumeSignal::SessionUnlock,
                now + Duration::from_millis(420)
            ),
            Admission::Start(2),
        );
    }

    /// An episode that never recorded a check, a panic for example, leaves the
    /// hook unchecked. The unlock is then the only chance to ask it again, so it
    /// starts its own episode instead of folding into the window.
    #[test]
    fn an_unlock_after_an_episode_that_recorded_no_check_starts_its_own_episode() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1),
        );
        tracker.finish(now + Duration::from_millis(200));
        assert_eq!(
            tracker.admit(
                ResumeSignal::SessionUnlock,
                now + Duration::from_millis(300)
            ),
            Admission::Start(2),
        );
    }

    #[test]
    fn an_unlock_that_arrives_before_the_hook_is_checked_joins_the_episode() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1),
        );
        assert_eq!(
            tracker.admit(
                ResumeSignal::SessionUnlock,
                now + Duration::from_millis(120)
            ),
            Admission::Coalesce,
        );
        tracker.note_keyboard_checked(now + Duration::from_millis(400));
        tracker.finish(now + Duration::from_millis(450));
        // The rest of the burst still folds in after the check.
        assert_eq!(
            tracker.admit(ResumeSignal::DisplayOn, now + Duration::from_millis(460)),
            Admission::Coalesce,
        );
    }

    #[test]
    fn a_signal_after_the_window_starts_the_next_episode() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1)
        );
        tracker.finish(now + Duration::from_millis(500));
        assert_eq!(
            tracker.admit(
                ResumeSignal::ApmResume,
                now + COALESCE_WINDOW + Duration::from_millis(1)
            ),
            Admission::Start(2),
        );
    }

    /// The signal waits in the channel while the episode runs, so it is dequeued
    /// after the window has closed. Admission has to read its arrival time, not
    /// the dequeue time, or one wake costs a second teardown of every subsystem.
    #[test]
    fn a_signal_that_arrived_during_a_long_episode_does_not_start_a_second() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1)
        );
        tracker.finish(now + Duration::from_secs(9));
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now + Duration::from_millis(500)),
            Admission::Coalesce,
            "a signal that arrived mid-episode belongs to that episode",
        );
    }

    #[test]
    fn episode_ids_increase_across_wakes() {
        let (mut tracker, now) = tracker_and_clock();
        assert_eq!(
            tracker.admit(ResumeSignal::ApmResume, now),
            Admission::Start(1)
        );
        tracker.finish(now + Duration::from_millis(400));
        assert_eq!(
            tracker.admit(
                ResumeSignal::ApmResume,
                now + COALESCE_WINDOW + Duration::from_secs(1)
            ),
            Admission::Start(2),
        );
        tracker.finish(now + COALESCE_WINDOW + Duration::from_millis(1_400));
        assert_eq!(
            tracker.admit(
                ResumeSignal::ApmResume,
                now + COALESCE_WINDOW + Duration::from_secs(120)
            ),
            Admission::Start(3),
        );
    }

    #[test]
    fn a_repeated_signal_is_reported_once() {
        assert_eq!(
            dedupe_signals(&[
                ResumeSignal::ApmResume,
                ResumeSignal::DisplayOn,
                ResumeSignal::ApmResume,
            ]),
            vec![ResumeSignal::ApmResume, ResumeSignal::DisplayOn],
        );
    }

    /// A hook that fails the first proof and passes the second, which is the
    /// order a lock produces when it lands between the step and the drain.
    #[derive(Default)]
    struct RecheckEffects {
        keyboard_calls: AtomicUsize,
        /// Time the audio and pill steps burn, so a keyboard step that measured
        /// a span across them would report their time as its own.
        slow_step: Duration,
    }

    impl RecoveryEffects for RecheckEffects {
        fn recover_keyboard(&self) -> StepOutcome {
            let call = self.keyboard_calls.fetch_add(1, Ordering::SeqCst) + 1;
            if call == 1 {
                StepOutcome::Failed("restarted but the hook never proved itself".into())
            } else {
                StepOutcome::Ok("restarted, health healthy_grab".into())
            }
        }

        fn recover_audio(&self) -> StepOutcome {
            std::thread::sleep(self.slow_step);
            StepOutcome::Skipped("no capture stream is held".into())
        }

        fn recover_pill(&self) -> StepOutcome {
            std::thread::sleep(self.slow_step);
            StepOutcome::Skipped("the pill process is still running".into())
        }
    }

    /// A drain that hands back each queued batch once, in order.
    fn drain_once(batches: Vec<Vec<ResumeSignal>>) -> impl Fn() -> Vec<ResumeSignal> {
        let next = AtomicUsize::new(0);
        move || {
            let index = next.fetch_add(1, Ordering::SeqCst);
            batches.get(index).cloned().unwrap_or_default()
        }
    }

    #[test]
    fn an_unlock_that_arrived_after_the_keyboard_step_asks_the_hook_again() {
        let before = Instant::now();
        let effects = RecheckEffects::default();
        let drain = drain_once(vec![vec![ResumeSignal::SessionUnlock]]);
        let report = run_episode_draining(&effects, 9, &[ResumeSignal::ApmResume], &drain);

        assert_eq!(effects.keyboard_calls.load(Ordering::SeqCst), 2);
        assert!(
            matches!(report.steps[0].outcome, StepOutcome::Ok(_)),
            "the later proof is the one reported"
        );
        assert_eq!(report.status(), EpisodeStatus::Recovered);
        assert_eq!(
            report.signals,
            vec![ResumeSignal::ApmResume, ResumeSignal::SessionUnlock],
        );
        assert!(
            report.checked_at >= before,
            "the report names the instant the queue was last read"
        );
    }

    #[test]
    fn an_unlock_that_arrived_during_the_recheck_asks_the_hook_again() {
        // The second unlock lands while the first re-check runs, so the proof
        // that re-check produced predates it. Folding it into the report as
        // `keyboard=ok` is the false proof the drain exists to prevent.
        let effects = RecheckEffects::default();
        let drain = drain_once(vec![
            vec![ResumeSignal::SessionUnlock],
            vec![ResumeSignal::SessionUnlock],
        ]);
        let report = run_episode_draining(&effects, 11, &[ResumeSignal::ApmResume], &drain);

        assert_eq!(effects.keyboard_calls.load(Ordering::SeqCst), 3);
        assert!(matches!(report.steps[0].outcome, StepOutcome::Ok(_)));
        assert_eq!(report.status(), EpisodeStatus::Recovered);
        assert_eq!(
            report.signals,
            vec![ResumeSignal::ApmResume, ResumeSignal::SessionUnlock],
        );
    }

    #[test]
    fn an_exhausted_recheck_reports_only_the_keyboard_attempts() {
        // The audio and pill steps run between the first attempt and the
        // re-checks, so a span measured across them would bill their time to the
        // keyboard step. The step is what a diagnostics reader times, and the
        // audio step alone is made slower than any keyboard attempt here.
        let effects = RecheckEffects {
            slow_step: Duration::from_millis(400),
            ..Default::default()
        };
        let drain = || vec![ResumeSignal::SessionUnlock];
        let report = run_episode_draining(&effects, 13, &[ResumeSignal::ApmResume], &drain);

        assert!(matches!(report.steps[0].outcome, StepOutcome::Failed(_)));
        assert!(
            report.steps[0].duration < report.steps[1].duration,
            "the keyboard step reported {:?}, and the audio step {:?}",
            report.steps[0].duration,
            report.steps[1].duration,
        );
    }

    #[test]
    fn a_session_that_keeps_locking_is_not_reported_as_a_working_hook() {
        // The bound keeps a machine that keeps locking from holding the episode
        // open, and the step must not report a proof that a later lock
        // invalidated.
        let effects = RecheckEffects::default();
        let drain = || vec![ResumeSignal::SessionUnlock];
        let report = run_episode_draining(&effects, 12, &[ResumeSignal::ApmResume], &drain);

        assert_eq!(
            effects.keyboard_calls.load(Ordering::SeqCst),
            1 + MAX_KEYBOARD_RECHECKS
        );
        match &report.steps[0].outcome {
            StepOutcome::Failed(detail) => assert!(detail.contains("kept locking")),
            other => panic!("expected a failed keyboard step, got {other:?}"),
        }
        assert_eq!(report.status(), EpisodeStatus::Degraded);
    }

    #[test]
    fn a_late_signal_that_is_not_an_unlock_does_not_ask_the_hook_again() {
        let effects = all_ok();
        let report = run_episode_draining(&effects, 10, &[ResumeSignal::DisplayOn], &|| {
            vec![ResumeSignal::ApmResume]
        });

        assert_eq!(effects.recorded(), vec!["keyboard", "audio", "pill"]);
        assert_eq!(
            report.signals,
            vec![ResumeSignal::DisplayOn, ResumeSignal::ApmResume],
        );
    }

    #[test]
    fn every_subsystem_is_attempted_in_a_fixed_order() {
        let effects = all_ok();
        let report = run_episode(&effects, 4, &[ResumeSignal::ApmResume]);
        assert_eq!(effects.recorded(), vec!["keyboard", "audio", "pill"]);
        assert_eq!(
            report
                .steps
                .iter()
                .map(|step| step.subsystem)
                .collect::<Vec<_>>(),
            vec!["keyboard", "audio", "pill"],
        );
    }

    #[test]
    fn one_failed_step_degrades_the_episode_and_the_rest_still_run() {
        let effects = FakeEffects::new(
            StepOutcome::Failed("restarted but the hook never proved itself".into()),
            StepOutcome::Ok("the held stream is still delivering".into()),
            StepOutcome::Ok("the process had exited and was replaced".into()),
        );
        let report = run_episode(&effects, 7, &[ResumeSignal::ApmResume]);
        assert_eq!(report.status(), EpisodeStatus::Degraded);
        assert!(
            effects.recorded().contains(&"pill"),
            "a failed keyboard step must not stop the remaining subsystems",
        );
    }

    #[test]
    fn a_skipped_step_is_not_a_failure() {
        let effects = FakeEffects::new(
            StepOutcome::Skipped("accessibility permission is not authorized".into()),
            StepOutcome::Skipped("no capture stream is held".into()),
            StepOutcome::Skipped("the macOS pill runs inside the app process".into()),
        );
        assert_eq!(
            run_episode(&effects, 1, &[ResumeSignal::SessionUnlock]).status(),
            EpisodeStatus::Recovered,
        );
    }

    #[test]
    fn the_report_carries_the_episode_signals_and_status() {
        let effects = all_ok();
        let report = run_episode(
            &effects,
            9,
            &[ResumeSignal::ApmResume, ResumeSignal::DisplayOn],
        );
        let payload = report.payload();
        assert_eq!(payload.episode, 9);
        assert_eq!(payload.status, "recovered");
        assert_eq!(payload.signals, vec!["apm_resume", "display_on"]);
        assert_eq!(payload.steps.len(), 3);
        assert_eq!(payload.steps[0].subsystem, "keyboard");
        assert_eq!(payload.steps[0].outcome, "ok");
        assert_eq!(payload.steps[1].outcome, "skipped");
    }

    #[test]
    fn the_summary_line_names_the_signals_and_every_subsystem() {
        let effects = FakeEffects::new(
            StepOutcome::Failed("restarted but the hook never proved itself".into()),
            StepOutcome::Ok("reopened the held stream after no longer available".into()),
            StepOutcome::Failed("the pill did not report ready".into()),
        );
        let report = run_episode(&effects, 12, &[ResumeSignal::SessionUnlock]);
        let line = report.summary_line();
        assert!(line.contains("resume episode 12"), "{line}");
        assert!(line.contains("session_unlock"), "{line}");
        assert!(line.contains("degraded"), "{line}");
        assert!(line.contains("keyboard=failed"), "{line}");
        assert!(line.contains("audio=ok"), "{line}");
        assert!(line.contains("pill=failed"), "{line}");
    }
}
