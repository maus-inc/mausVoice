use serde::Serialize;

/// Emitted once per recovery episode, after its steps have run.
///
/// `desktop_resume` still marks the start of the episode, because the dashboard
/// refresh and the renderer's lifecycle bus read it. This event is the outcome:
/// which subsystems answered, which did not, and how long each took. A bug
/// report that has this line can say whether the hotkey was never re-armed or
/// whether the audio device was the thing that failed.
pub const EVT_DESKTOP_RECOVERY: &str = "desktop_recovery";

#[derive(Clone, Serialize)]
pub struct DesktopRecoveryPayload {
    /// Monotonic id for the episode, so log lines and events can be matched.
    pub episode: u64,
    /// `recovered` when every attempted step succeeded, `degraded` otherwise.
    pub status: String,
    /// The signals that started the episode, in arrival order.
    pub signals: Vec<String>,
    pub steps: Vec<DesktopRecoveryStep>,
    pub duration_ms: u64,
}

#[derive(Clone, Serialize)]
pub struct DesktopRecoveryStep {
    /// `keyboard`, `audio` or `pill`.
    pub subsystem: String,
    /// `ok`, `skipped` or `failed`.
    pub outcome: String,
    /// Why, in one sentence: the health that was reached, the reason there was
    /// nothing to do, or what went wrong.
    pub detail: String,
    pub duration_ms: u64,
}
