use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

use crate::domain::{OverlayPhase, PillWindowSize};
use crate::system::diagnostics::{StageOutcome, StartupTimeline};

/// How long the sidecar gets to report ready before it is treated as failed.
///
/// The wait is bounded so an unresponsive sidecar cannot leave the overlay
/// starting forever. It no longer runs on the event-loop thread: see
/// [`spawn_pill_async`].
pub const READY_TIMEOUT: Duration = Duration::from_secs(30);

/// Polling interval for the readiness channel and the child's exit state.
const READY_POLL: Duration = Duration::from_millis(500);

/// Cap on messages held while the pill starts.
///
/// The window this covers is short and the messages are the ones the renderer
/// pushes on mount, so this is a bound on a misbehaving sender rather than a
/// working limit. A frame that does not fit is dropped and counted.
const MAX_QUEUED_PILL_MESSAGES: usize = 256;

/// Why the native pill is not available on this launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PillFailure {
    /// The sidecar binary is in neither the bundle resources nor the dev tree.
    BinaryMissing,
    /// `Command::spawn` failed.
    SpawnFailed(String),
    /// The child started without the pipe the protocol needs.
    MissingPipe(&'static str),
    /// The child exited before it reported ready.
    ExitedBeforeReady(String),
    /// The child stayed alive but did not report ready inside the deadline.
    ReadyTimeout(Duration),
    /// The child closed its output without reporting ready.
    ReaderEnded,
    /// The child reported ready and then stopped before the handoff settled.
    StoppedAfterReady,
    /// A pill process was already managed, so this attempt was rejected.
    AlreadyManaged,
    /// The app exited while the pill was still starting, so the child was
    /// stopped before it reported ready.
    Cancelled,
}

impl std::fmt::Display for PillFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BinaryMissing => write!(formatter, "the pill binary is missing"),
            Self::SpawnFailed(err) => {
                write!(formatter, "the pill process could not be started: {err}")
            }
            Self::MissingPipe(pipe) => write!(formatter, "the pill process has no {pipe}"),
            Self::ExitedBeforeReady(status) => {
                write!(formatter, "the pill exited before it was ready ({status})")
            }
            Self::ReadyTimeout(deadline) => write!(
                formatter,
                "the pill did not report ready within {}s",
                deadline.as_secs()
            ),
            Self::ReaderEnded => {
                write!(
                    formatter,
                    "the pill closed its output before reporting ready"
                )
            }
            Self::StoppedAfterReady => {
                write!(formatter, "the pill stopped as soon as it reported ready")
            }
            Self::AlreadyManaged => write!(formatter, "another pill process is already managed"),
            Self::Cancelled => write!(formatter, "the app exited while the pill was starting"),
        }
    }
}

/// How long the sidecar took to start and then to report ready.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PillSpawnTiming {
    pub spawn: Duration,
    pub ready: Duration,
}

/// `child` is behind a `Mutex` so a spawn that `manage` REJECTS can still kill the process
/// it started. While the state is managed nothing reads it -- it exists to keep the child
/// alive for as long as the managed state does -- but `Child::kill` needs `&mut Child`, and
/// on the reject path the only handle is inside a value `manage` has already taken by value.
///
/// The `_` prefix is not a claim that the field is unread; it marks the field as not part of
/// `PillProcess`'s own API. The one read is [`publish_pill_process`]'s reject branch.
pub struct PillProcess {
    _child: Mutex<Child>,
    // A failed nonblocking write or flag restoration can invalidate framing.
    // Closing the pipe prevents a later control message following a partial line.
    stdin: Mutex<Option<ChildStdin>>,
    // Which child this handle owns. A restart installs a live child while the
    // previous reader may still be finishing its exit path, and that reader must
    // not report the death of a child it never read from.
    generation: AtomicU64,
    // The newest generation whose stdout reader has returned, or zero. Storing
    // the generation rather than a flag makes the comparison monotonic: a reader
    // that stores during a restart records the generation it belonged to, which
    // is below the one now current, so it cannot mark a live child dead however
    // the two operations interleave.
    stopped_generation: AtomicU64,
    // The newest generation observed to have exited, or zero. `try_wait` reaps
    // the child, and a second `try_wait` on a reaped child reports "still
    // running", so the observation is remembered rather than derived again.
    exited_generation: AtomicU64,
    // Serialises an admitted event's dispatch against a replacement. Separate
    // from `_child` because dispatch emits to the window and must not hold the
    // child lock, and because `install_child` has to wait for a dispatch that
    // already passed its generation check instead of letting it land on the
    // replacement.
    dispatch_gate: Mutex<()>,
}

/// Monotonic sequence number for phase messages. A rapid loading -> idle
/// sequence must never leave the pill rendering a stale phase, and a
/// duplicate/late write must not regress the rendered phase.
static PHASE_SEQ: AtomicU64 = AtomicU64::new(0);

/// The generation of the child a launch spawns first.
const FIRST_GENERATION: u64 = 1;

/// The marker for a generation that has never been recorded, for both the
/// reader stop and the child exit.
const NO_GENERATION_RECORDED: u64 = 0;

/// A failed `write_all` can have written a prefix. Closing the channel on
/// failure prevents either a retry or another sender from appending to it.
fn write_control_frame<W: Write>(writer: &mut Option<W>, msg: &str) -> std::io::Result<()> {
    rust_pill_shared::ipc::write_complete_line(writer, msg.as_bytes())
}

impl PillProcess {
    fn new(child: Child, stdin: ChildStdin) -> Self {
        Self {
            _child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            generation: AtomicU64::new(FIRST_GENERATION),
            stopped_generation: AtomicU64::new(NO_GENERATION_RECORDED),
            exited_generation: AtomicU64::new(NO_GENERATION_RECORDED),
            dispatch_gate: Mutex::new(()),
        }
    }

    /// Whether the reader for the current child has returned.
    ///
    /// False while a child is live, and false for a generation whose reader is
    /// still running, which is what a restart installs before its reader starts.
    fn reader_stopped(&self) -> bool {
        self.stopped_generation.load(Ordering::Acquire) >= self.generation.load(Ordering::Acquire)
    }

    /// Whether this handle owns a child that has already exited.
    ///
    /// The reader notices a dead child through end of stream, which can lag the
    /// exit itself, so a restart decides from the child as well as from the flag.
    fn child_exited(&self) -> bool {
        let generation = self.generation.load(Ordering::Acquire);
        if self.exited_generation.load(Ordering::Acquire) >= generation {
            return true;
        }
        let mut child = self
            ._child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        // A query that fails says nothing about the child's lifetime, so it
        // counts as alive; the reader's flag covers that case instead.
        if matches!(child.try_wait(), Ok(Some(_))) {
            // Reaping is once. Remembering the generation keeps the answer stable
            // for the next caller, which would otherwise be told the collected
            // child is still running.
            self.exited_generation.store(generation, Ordering::Release);
            return true;
        }
        false
    }

    /// Install a live child and the pipe to it, replacing the generation whose
    /// reader has stopped.
    ///
    /// The old child is collected here because `Child`'s `Drop` neither kills nor
    /// reaps, and the old pipe is dropped so a later control message cannot follow
    /// a partial frame on it.
    fn install_child(&self, child: Child, stdin: ChildStdin) -> u64 {
        // The generation advances inside this lock, and [`Self::record_reader_stop`]
        // reads it inside the same lock, so a reader that is finishing cannot pass
        // the check just before a replacement installs and then withdraw erases the
        // live child declared.
        let generation = {
            // Taken before the child lock, and the only place that takes both, so
            // no path can hold `_child` while waiting for the gate. A reader that
            // already passed its generation check and is dispatching holds the
            // gate, so this waits for that dispatch rather than letting a click on
            // the retired pill land after the replacement is on screen.
            let _gate = self
                .dispatch_gate
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let mut slot = self
                ._child
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let mut previous = std::mem::replace(&mut *slot, child);
            kill_and_reap(&mut previous);
            let generation = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
            // A clear sent to the child being replaced can never be answered, and
            // the reader for the old generation returns before its own withdrawal
            // once the generation has moved. Retiring the declarations here, under
            // the same lock, is what keeps the latch from dropping every later
            // position save for the rest of the launch.
            crate::pill_position::withdraw_all_erases();
            generation
        };
        {
            let mut slot = self
                .stdin
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *slot = Some(stdin);
        }
        generation
    }

    /// Dispatches one event parsed by the reader for `generation`, and answers
    /// whether it was dispatched.
    ///
    /// The generation check and the dispatch happen under one gate, which
    /// [`Self::install_child`] takes before it advances the generation. A retired
    /// reader's events are dropped: a click from the child that was replaced is
    /// not a click on the pill on screen, and checking the generation without
    /// holding the gate leaves room for an admitted click to land after the
    /// replacement installed. A replacement waits for an admitted event to finish
    /// dispatching, and the gate is released before the reader parses the next
    /// line, so a slow dispatch delays only its own replacement.
    pub(crate) fn with_admitted_event(&self, generation: u64, dispatch: impl FnOnce()) -> bool {
        let _gate = self
            .dispatch_gate
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if self.generation.load(Ordering::Acquire) != generation {
            return false;
        }
        dispatch();
        true
    }

    /// Records that the reader for `generation` reached EOF, if that is still the
    /// installed child.
    ///
    /// Returns whether it was. The stop marker and the erase withdrawal happen
    /// under the child lock, which [`Self::install_child`] also takes before it
    /// advances the generation, so a reader for a replaced child can neither mark
    /// the live child stopped nor withdraw the erases the live child declared.
    pub(crate) fn record_reader_stop(&self, generation: u64) -> bool {
        let _guard = self
            ._child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if self.generation.load(Ordering::Acquire) != generation {
            return false;
        }
        // Record the stop before withdrawing, so a clear that reads the marker
        // while this reader is finishing sees a dead pill rather than one that
        // will never answer. Both orders leave the latch consistent: the
        // withdrawal opens it either way.
        self.stopped_generation.store(generation, Ordering::Release);
        // The pill is gone, so no report can answer a declaration still waiting
        // on it. `send` returning Ok only proved the frame reached the pipe.
        crate::pill_position::withdraw_all_erases();
        true
    }

    /// Write one record while holding the pipe lock. Failed writes close the
    /// channel because an unknown prefix may already have reached the child.
    pub fn send(&self, msg: &str) -> Result<(), String> {
        let mut stdin = self
            .stdin
            .lock()
            .map_err(|err| format!("failed to lock pill stdin: {err}"))?;
        write_control_frame(&mut stdin, msg)
            .map_err(|err| format!("failed to write to pill process: {err}"))
    }

    /// Levels are replaceable visualization data. Never wait for a busy or
    /// stalled child from the capture callback. Linux guarantees nonblocking
    /// writes up to PIPE_BUF are all-or-nothing for a pipe.
    #[cfg(target_os = "linux")]
    fn try_send_levels(&self, msg: &str) -> Result<(), String> {
        use std::os::fd::AsRawFd;
        use std::sync::TryLockError;

        if msg.len() >= libc::PIPE_BUF {
            return Err("pill level frame exceeds PIPE_BUF".into());
        }
        let mut frame = Vec::with_capacity(msg.len() + 1);
        frame.extend_from_slice(msg.as_bytes());
        frame.push(b'\n');
        let mut guard = match self.stdin.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::WouldBlock) => return Ok(()),
            Err(TryLockError::Poisoned(_)) => return Err("pill stdin lock is poisoned".into()),
        };
        let Some(stdin) = guard.as_mut() else {
            return Ok(());
        };
        let fd = stdin.as_raw_fd();
        // The mutex gives this code exclusive access to the write descriptor.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags == -1 {
            return Err(format!(
                "could not read pill pipe flags: {}",
                std::io::Error::last_os_error()
            ));
        }
        if unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1 {
            return Err(format!(
                "could not set pill pipe nonblocking: {}",
                std::io::Error::last_os_error()
            ));
        }
        let written = stdin.write(&frame);
        let restored = unsafe { libc::fcntl(fd, libc::F_SETFL, flags) } != -1;
        let restore_error = (!restored).then(std::io::Error::last_os_error);
        if !restored || matches!(&written, Ok(n) if *n != frame.len()) {
            // Never append a new JSON record after a partial frame, or use a
            // descriptor whose original blocking mode could not be restored.
            *guard = None;
        }
        if let Some(error) = restore_error {
            return Err(format!("could not restore pill pipe flags: {error}"));
        }
        match written {
            Ok(n) if n == frame.len() => Ok(()),
            Ok(_) => Err("partial pill level frame; pipe closed".into()),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => Ok(()),
            Err(error) => Err(format!("could not write pill level frame: {error}")),
        }
    }
}

/// Publish `process` as the managed pill, killing the child it owns if the app already has
/// one.
///
/// Returns whether THIS CALL installed the handle, not whether a managed pill exists, so the
/// caller in `platform/common.rs` turns `false` into `PillFailure::AlreadyManaged`. The kill is
/// this function's job rather than the caller's because `Child`'s `Drop` does not kill: a
/// `PillProcess` that `Manager::manage` rejects is dropped at the end of `set`, and without
/// this the overlay would run with nothing owning it.
fn publish_pill_process<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    process: std::sync::Arc<PillProcess>,
) -> bool {
    if app.manage(process.clone()) {
        return true;
    }

    // `set` rejects on the TYPE, so publishing the handle the app already manages is a
    // rejection too -- and in that case the child is not an orphan, it is the pill the app
    // is using right now. Check before killing, or a second publish of the same handle tears
    // down the live overlay. `try_spawn_pill` builds a fresh `PillProcess` every time so this
    // cannot happen on the current path, but the branch is cheap and the failure it prevents
    // is the app losing its overlay rather than leaking a duplicate.
    if let Some(live) = app.try_state::<std::sync::Arc<PillProcess>>() {
        if std::sync::Arc::ptr_eq(&live, &process) {
            log::warn!(
                "The managed pill was published again; it is the same handle, so it was left \
                 running"
            );
            return false;
        }
    }

    // Rejected, so this `Arc` is the only handle to a live process and dropping it leaks the
    // process. Kill it, and report what the kill actually did -- which is not always "killed".
    // Both of these can fail and the previous version claimed success either way: `kill()`
    // errors once the child has already exited, and the mutex is poisoned if anything
    // panicked while holding it. This is the one log that matters most, because it is what a
    // support answer reads when a second overlay turns up.
    match process._child.lock() {
        Ok(mut child) => match child.kill() {
            Ok(()) => {
                // `kill()` signals and returns; it does not reap, and `Child`'s `Drop` does
                // not reap either -- it only closes the handles. So without this the killed
                // duplicate stays a zombie until the app exits, one per duplicate spawn,
                // and the comment above this block would be right about the process and
                // wrong about what is left over. `wait()` on an already-signalled child
                // returns immediately.
                let _ = child.wait();
                log::error!(
                    "A pill overlay is already managed; killed the duplicate this call spawned"
                );
            }
            Err(err) => log::error!(
                "A pill overlay is already managed; could not kill the duplicate this call \
                 spawned ({err}). It may still be running."
            ),
        },
        Err(_) => log::error!(
            "A pill overlay is already managed; the duplicate's child lock is poisoned, so it \
             could not be killed and may still be running."
        ),
    }
    false
}

/// Kill and reap a child that will not be used.
///
/// `Child`'s `Drop` neither kills nor reaps, so every early return after a successful
/// `spawn` has to do both. `kill` fails once the child has already exited, which is why
/// `wait` runs on that path too: the process still needs collecting, and a failed launch
/// that leaves a zombie behind is the leak this exists to prevent.
fn kill_and_reap(child: &mut Child) {
    if let Err(err) = child.kill() {
        log::debug!("Pill process could not be signalled to stop: {err}");
    }
    match child.wait() {
        Ok(status) => log::debug!("Reaped the unused pill process ({status})"),
        Err(err) => log::warn!("Could not reap the unused pill process: {err}"),
    }
}

/// Start the sidecar with the pipes the line protocol needs.
///
/// Split from the handshake so the spawn failures, which is where a missing or
/// unlaunchable binary lands, are reachable without an app handle.
fn spawn_pill_child(
    pill_path: &std::path::Path,
    saved_position: Option<String>,
) -> Result<(Child, ChildStdin, ChildStdout), PillFailure> {
    let mut command = Command::new(pill_path);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    // The position the user left the pill at, handed over before the first
    // frame. The line protocol on stdin is only read once the window exists, so
    // an argument is the only way to place the window correctly rather than
    // moving it after the user has already seen it in the default corner.
    if let Some(argument) = saved_position {
        command.arg(argument);
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|err| PillFailure::SpawnFailed(err.to_string()))?;

    let stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            kill_and_reap(&mut child);
            return Err(PillFailure::MissingPipe("stdin"));
        }
    };

    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            kill_and_reap(&mut child);
            return Err(PillFailure::MissingPipe("stdout"));
        }
    };

    Ok((child, stdin, stdout))
}

pub fn try_spawn_pill(
    app: &tauri::AppHandle,
    pill_path: &std::path::Path,
    startup: &PillStartup,
) -> Result<PillSpawnTiming, PillFailure> {
    let (stdin, reader, timing) = spawn_and_await_ready(app, pill_path, startup, "Spawning")?;

    // The child moves from the slot into the process while the slot is held, so
    // an exit either finds the child here or finds it published. A registration
    // that lands in between would be lost, and a landing after the publish that
    // this guard covers would leave a child that nothing owns.
    let mut slot = startup.lock_pending();
    let Some(child) = slot.take() else {
        return Err(PillFailure::Cancelled);
    };
    let process = Arc::new(PillProcess::new(child, stdin));
    let published = publish_pill_process(app, process.clone());
    drop(slot);
    if !published {
        let mut child = process
            ._child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        kill_and_reap(&mut child);
        return Err(PillFailure::AlreadyManaged);
    }

    start_stdout_reader(app.clone(), reader, FIRST_GENERATION);

    log::info!(
        "Native pill overlay is active (spawned in {:.1}s, ready in {:.1}s)",
        timing.spawn.as_secs_f64(),
        timing.ready.as_secs_f64()
    );
    Ok(timing)
}

// ── Startup phase ───────────────────────────────────────────────────────

/// How the native pill's startup stands on this launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PillPhase {
    /// The sidecar is spawned and the readiness handshake is still running.
    Starting,
    /// The pill reported ready and its process is managed.
    Ready,
    /// The pill cannot be used on this launch.
    Unavailable(PillFailure),
}

/// Whether a message is a replaceable visualization frame or a control record.
///
/// Levels are sent on every capture callback and are skipped rather than
/// blocked when the pipe is busy, so they take a different write path from the
/// records the pill interprets as state. A snapshot is a control record whose
/// content replaces an earlier one whole, so the startup queue keeps only the
/// latest rather than spending a slot per streaming update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PillMessageKind {
    Control,
    Levels,
    Snapshot,
}

/// What happened to one message handed to the pill.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Routed {
    /// Written to the pill's stdin.
    Delivered,
    /// Held until the readiness handshake succeeds.
    Queued,
    /// There is no pill on this launch.
    NoPill,
    /// A live pill rejected the write.
    Failed(String),
}

/// The native pill's startup state, managed before the sidecar is spawned.
///
/// Messages sent while the pill is starting are held here and delivered in
/// order once the readiness handshake succeeds. Without that, everything the
/// renderer pushes on mount (visibility, placement, loading indicator, the
/// assistant surface) would be dropped whenever the frontend loaded before the
/// sidecar reported ready, which is exactly the window this change creates by
/// moving the readiness wait off the event loop.
pub struct PillStartup {
    inner: Mutex<PillStartupInner>,
    settled: Condvar,
    /// The child this startup is waiting on, until it is published as a
    /// `PillProcess`. Separate from `inner` because the readiness poll looks at
    /// it on every tick, and the queue lock must not wait behind that.
    pending_child: Mutex<Option<Child>>,
    /// Set once the app is exiting, so a child that appears after that point is
    /// stopped instead of being waited on.
    exiting: std::sync::atomic::AtomicBool,
}

struct PillStartupInner {
    phase: PillPhase,
    queued: Vec<(String, PillMessageKind)>,
    /// Set once the first frame was dropped for lack of room, so a sender that
    /// floods the queue cannot also flood the log.
    overflow_reported: bool,
}

/// The erase declaration a queued frame carries, if it carries one.
fn queued_erase_declaration(message: &str) -> Option<u64> {
    serde_json::from_str::<serde_json::Value>(message)
        .ok()?
        .get("ack")?
        .as_u64()
}

/// Withdraw the erase a queued frame declared, for the case where the queue is
/// drained with no process to deliver to.
///
/// The caller of a queued `forget_position` or `reset_position` was told the
/// frame is on its way, so it cannot withdraw the declaration itself, and with
/// no managed reader no report can ever answer it. Without this the latch stays
/// closed and every later drag is discarded for the rest of the launch.
///
/// A failed write to a pill that is still managed does not reach here. That pill
/// may already have a report buffered on its stdout that describes the position
/// the clear deleted, and the latch is what stops that report being stored, the
/// same trade [`crate::pill_position::forget_running_pill_position`] makes for a
/// direct send that failed. The reader withdraws every declaration when it
/// stops, so the latch cannot close for the rest of the process either.
fn withdraw_queued_erase(message: &str) {
    if let Some(declaration) = queued_erase_declaration(message) {
        crate::pill_position::withdraw_erase(declaration);
    }
}

impl PillStartup {
    fn new() -> Self {
        Self {
            inner: Mutex::new(PillStartupInner {
                phase: PillPhase::Starting,
                queued: Vec::new(),
                overflow_reported: false,
            }),
            settled: Condvar::new(),
            pending_child: Mutex::new(None),
            exiting: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn lock_pending(&self) -> std::sync::MutexGuard<'_, Option<Child>> {
        self.pending_child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Hand the child to the state that an exit can reach it through.
    ///
    /// Returns false when the app is already exiting, in which case the child
    /// is stopped here rather than waited on.
    fn install_pending_child(&self, mut child: Child) -> bool {
        let mut slot = self.lock_pending();
        if self.exiting.load(Ordering::Acquire) {
            kill_and_reap(&mut child);
            return false;
        }
        *slot = Some(child);
        true
    }

    /// Stop whatever child the startup is still waiting on.
    fn stop_pending_child(&self) {
        let mut slot = self.lock_pending();
        if let Some(mut child) = slot.take() {
            kill_and_reap(&mut child);
        }
    }

    /// Stop the child this startup is still waiting on, because the app exits.
    ///
    /// A pill that is wedged before it reads stdin ends on nothing but a signal,
    /// and it is not published as a `PillProcess` until it reports ready, so the
    /// exit path has no other way to reach it. Killing and reaping under the slot
    /// lock is what keeps that safe: the readiness poll cannot collect this child
    /// between the lookup and the kill, which is what would free the pid for
    /// reuse and let the signal land on an unrelated process.
    pub fn kill_pending_child(&self) {
        self.exiting.store(true, Ordering::Release);
        let mut slot = self.lock_pending();
        let Some(mut child) = slot.take() else {
            return;
        };
        log::warn!(
            "Stopping the pill that had not reported ready (pid {})",
            child.id()
        );
        kill_and_reap(&mut child);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, PillStartupInner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn phase(&self) -> PillPhase {
        self.lock().phase.clone()
    }

    /// Route one message, holding the state lock so the ready handoff cannot
    /// interleave a direct send ahead of a queued one.
    fn deliver<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        message: &str,
        kind: PillMessageKind,
    ) -> Routed {
        // The lock is released before the write. Ordering is still total: a
        // ready pill only becomes visible after `settle_ready` drained the
        // queue under this same lock, so a sender that sees `Ready` cannot
        // overtake a queued frame. Holding the lock across a blocking pipe
        // write would instead stall the readiness wait behind a full pipe.
        let pill = {
            let mut inner = self.lock();
            match inner.phase.clone() {
                PillPhase::Starting => {
                    if kind == PillMessageKind::Snapshot {
                        // The pill draws the last snapshot it receives, so an
                        // earlier one is dead weight. Streaming text can send
                        // hundreds of these during one slow launch, and without
                        // this they would fill the queue and cost the pill its
                        // phase changes and permission buttons.
                        inner
                            .queued
                            .retain(|(_, queued)| *queued != PillMessageKind::Snapshot);
                    }
                    if inner.queued.len() >= MAX_QUEUED_PILL_MESSAGES {
                        // A dropped level is one skipped frame. A control frame
                        // is state the caller keeps a promise about: a dropped
                        // phase leaves the pill rendering the previous one, and
                        // a dropped forget or reset leaves its erase
                        // declaration outstanding, which closes the saved
                        // position latch for the rest of the launch. So a
                        // control frame makes room by evicting the oldest
                        // level, and only a queue with no level to evict
                        // rejects it.
                        let evictable = if kind != PillMessageKind::Levels {
                            inner
                                .queued
                                .iter()
                                .position(|(_, queued)| *queued == PillMessageKind::Levels)
                        } else {
                            None
                        };
                        match evictable {
                            Some(index) => {
                                inner.queued.remove(index);
                            }
                            None => {
                                if !inner.overflow_reported {
                                    inner.overflow_reported = true;
                                    log::warn!(
                                        "Dropping pill messages: more than \
                                         {MAX_QUEUED_PILL_MESSAGES} were queued before the pill \
                                         reported ready"
                                    );
                                }
                                return match kind {
                                    PillMessageKind::Levels => Routed::Queued,
                                    PillMessageKind::Control | PillMessageKind::Snapshot => {
                                        Routed::Failed(format!(
                                            "the pill message queue is full \
                                             ({MAX_QUEUED_PILL_MESSAGES})"
                                        ))
                                    }
                                };
                            }
                        }
                    }
                    inner.queued.push((message.to_string(), kind));
                    return Routed::Queued;
                }
                PillPhase::Unavailable(_) => return Routed::NoPill,
                PillPhase::Ready => app.try_state::<Arc<PillProcess>>(),
            }
        };
        match pill {
            Some(pill) => match send_to_pill(&pill, message, kind) {
                Ok(()) => {
                    // A write that succeeds only says the frame reached the
                    // pipe. A clear whose reader has already stopped can never
                    // be answered, so the declaration it carries would keep the
                    // position latch closed for the rest of the launch. A live
                    // reader keeps it, because its next report may describe the
                    // position the clear deleted.
                    if pill.reader_stopped() {
                        withdraw_queued_erase(message);
                    }
                    Routed::Delivered
                }
                Err(err) => Routed::Failed(err),
            },
            None => Routed::NoPill,
        }
    }

    /// Mark the pill ready and deliver everything queued while it started.
    ///
    /// The queue is drained and the phase flipped under the lock, but the
    /// writes happen outside it: a full pipe blocks `write_all`, and holding
    /// the lock across that would stall the readiness wait and every later
    /// message behind one unread frame. Draining in batches keeps the order
    /// total, because a message that arrives mid-drain lands in the next batch
    /// rather than overtaking one already taken.
    fn settle_ready<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>) {
        loop {
            let batch = {
                let mut inner = self.lock();
                if inner.queued.is_empty() {
                    inner.phase = PillPhase::Ready;
                    break;
                }
                std::mem::take(&mut inner.queued)
            };
            match app.try_state::<Arc<PillProcess>>() {
                Some(pill) => {
                    for (message, kind) in &batch {
                        if let Err(err) = send_to_pill(&pill, message, *kind) {
                            log::error!("Failed to deliver a queued pill message: {err}");
                        }
                        // A live reader may still answer with a report that
                        // predates the clear this frame carried, so the
                        // declaration stays until that answer or the reader
                        // stops. A reader that has already stopped withdrew
                        // every declaration when it stopped, which was before
                        // this one was made, so nothing is left to withdraw
                        // it. Checked after every write rather than only after
                        // a failed one, because a reader can stop while the
                        // frame this batch just wrote still reaches the pipe.
                        if pill.reader_stopped() {
                            withdraw_queued_erase(message);
                        }
                    }
                }
                None => {
                    for (message, _) in &batch {
                        withdraw_queued_erase(message);
                    }
                    log::error!(
                        "The pill reported ready without a managed process; dropped {} queued message(s)",
                        batch.len()
                    );
                }
            }
        }
        self.settled.notify_all();
    }

    /// Mark the pill unavailable and drop everything queued for it.
    fn settle_unavailable(&self, failure: PillFailure) {
        let mut inner = self.lock();
        let dropped = inner.queued.len();
        inner.queued.clear();
        inner.phase = PillPhase::Unavailable(failure);
        drop(inner);
        self.settled.notify_all();
        if dropped > 0 {
            log::warn!("Dropped {dropped} pill message(s) because the native pill did not start");
        }
        // A queued forget for a local-data clear will never be delivered, and
        // the reader that would withdraw it on exit never started. Leaving the
        // latch closed would discard every saved position for the rest of the
        // launch.
        crate::pill_position::withdraw_all_erases();
    }

    /// Move a settled `Ready` pill back to `Starting` because its child is being
    /// replaced, and answer whether this call took that transition.
    ///
    /// Only a launch whose pill reported ready can restart. An `Unavailable`
    /// launch keeps its answer, because the surface the renderer cached for the
    /// session was chosen from it and a retry here would silently disagree with
    /// that cache. `Starting` also refuses, which is the guard against two
    /// restarts running at once.
    fn begin_restart(&self) -> bool {
        let mut inner = self.lock();
        if inner.phase != PillPhase::Ready {
            return false;
        }
        inner.phase = PillPhase::Starting;
        true
    }

    /// Wait until the pill is ready or known to be unavailable, or `timeout`
    /// passes. A timeout returns `Starting`.
    fn wait(&self, timeout: Duration) -> PillPhase {
        let deadline = Instant::now() + timeout;
        let mut inner = self.lock();
        while inner.phase == PillPhase::Starting {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (guard, _) = self
                .settled
                .wait_timeout(inner, deadline - now)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            inner = guard;
        }
        inner.phase.clone()
    }
}

fn send_to_pill(pill: &PillProcess, message: &str, kind: PillMessageKind) -> Result<(), String> {
    match kind {
        PillMessageKind::Control | PillMessageKind::Snapshot => pill.send(message),
        PillMessageKind::Levels => {
            #[cfg(target_os = "linux")]
            {
                pill.try_send_levels(message)
            }
            #[cfg(not(target_os = "linux"))]
            {
                pill.send(message)
            }
        }
    }
}

/// Install the startup state and spawn the readiness wait on its own thread.
///
/// `None` means a startup was already recorded for this launch, which is not a
/// failure to retry: Tauri cannot replace a managed state, so a second attempt
/// would have nowhere to report into.
fn begin_pill_startup<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Arc<PillStartup>> {
    let startup = Arc::new(PillStartup::new());
    app.manage(startup.clone()).then_some(startup)
}

/// Spawn the pill without blocking the caller.
///
/// `try_spawn_pill` waits for the readiness handshake, bounded at
/// [`READY_TIMEOUT`]. Running that inside Tauri's setup callback meant the wait
/// happened on the event-loop thread, so window activation, tray events and
/// the frontend all stalled behind the sidecar. The wait runs here instead, and
/// the outcome is published to [`PillStartup`].
pub fn spawn_pill_async(app: &tauri::AppHandle, pill_path: PathBuf, timeline: StartupTimeline) {
    let Some(startup) = begin_pill_startup(app) else {
        log::warn!("A native pill startup is already recorded for this launch");
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let began = Instant::now();
        match try_spawn_pill(&app, &pill_path, &startup) {
            Ok(timing) => {
                timeline.record("native-pill-spawn", &StageOutcome::Ok, timing.spawn);
                timeline.record("native-pill-ready", &StageOutcome::Ok, timing.ready);
                startup.settle_ready(&app);
            }
            Err(PillFailure::Cancelled) => {
                log::info!("The app exited while the native pill was starting");
            }
            Err(failure) => {
                timeline.record(
                    failure_stage(&failure),
                    &StageOutcome::Failed(failure.to_string()),
                    began.elapsed(),
                );
                log::error!(
                    "The native pill overlay is unavailable ({failure}). mausVoice keeps \
                     running: dictation, the dashboard, the tray and the composer review \
                     window do not depend on it."
                );
                startup.settle_unavailable(failure);
            }
        }
    });
}

/// What a resume finds when it looks at the native pill.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PillResumeState {
    /// This launch never managed a pill, such as a build with no pill binary.
    NoPill,
    /// The launch settled on no pill, so its surface answer stands.
    Unavailable,
    /// A child is alive, or startup is still running. Nothing to repair.
    Running,
    /// The launch had a pill and its child is gone.
    Stopped,
}

/// The pill's state for a resume, from the managed handle and the startup phase.
pub fn pill_state_after_resume<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> PillResumeState {
    let managed = app.try_state::<Arc<PillProcess>>();
    let phase = app.try_state::<Arc<PillStartup>>().map(|s| s.phase());
    let (stopped, exited) = match managed.as_ref() {
        Some(pill) => (pill.reader_stopped(), pill.child_exited()),
        None => (true, true),
    };
    resume_state_for(phase, managed.is_some(), stopped, exited)
}

/// The decision behind [`pill_state_after_resume`], separated from the reads so
/// every arm is checked without a running app.
///
/// `stopped` is the reader's answer, not its opposite, because the same answer
/// decides whether the renderer keeps its cached `native` surface. A resume that
/// read it backwards would leave a dead pill in place while the renderer fell
/// back to the composer.
fn resume_state_for(
    phase: Option<PillPhase>,
    managed: bool,
    stopped: bool,
    exited: bool,
) -> PillResumeState {
    if !managed {
        return PillResumeState::NoPill;
    }
    if matches!(phase, Some(PillPhase::Unavailable(_))) {
        return PillResumeState::Unavailable;
    }
    if !stopped && !exited {
        return PillResumeState::Running;
    }
    PillResumeState::Stopped
}

/// Replace the pill child after it exited, keeping the managed handle and the
/// settled readiness answer.
///
/// A pill that quits mid-session leaves the app in a state nothing repaired: the
/// managed handle outlives the child, `ReaderEnded` is only reachable during
/// startup, and the renderer keeps the `native` surface it cached, so the next
/// dictation opens a review on a window that never appears. The ways in are
/// ordinary: the child exits on stdin end of stream, which `send` causes when a
/// write fails and closes the pipe, and a hard sleep or an undock can take the
/// process with it.
///
/// This is the one place that repairs it. It runs off the event loop on the
/// resume worker, waits for the new child's readiness record so the caller's
/// step reports what actually happened, and leaves the launch alone when the
/// pill was never ready in the first place.
pub fn restart_pill_after_resume(
    app: &tauri::AppHandle,
    pill_path: &std::path::Path,
) -> Result<(), String> {
    let Some(startup) = app.try_state::<Arc<PillStartup>>() else {
        return Err("this launch never attempted a native pill".to_string());
    };
    let Some(pill) = app.try_state::<Arc<PillProcess>>() else {
        return Err("this launch has no managed pill process".to_string());
    };
    if !startup.begin_restart() {
        return Err(format!(
            "the pill startup is {:?}, so it was left alone",
            startup.phase()
        ));
    }

    let restart = spawn_and_install_restart(app, pill_path, &startup, &pill);
    match restart {
        Ok(timing) => {
            // A replacement that reported ready and then exited can beat this
            // handoff. Settling `Ready` on it would leave the renderer on a native
            // pill that is gone, and the renderer only drops its cached answer
            // when this fails, so the step fails here instead. A child that exits
            // after this check walks the Ready-then-exit path the next resume
            // repairs.
            if !replacement_survived_handoff(&pill) {
                let failure = PillFailure::StoppedAfterReady;
                startup.settle_unavailable(failure.clone());
                log::error!(
                    "The native pill stopped during its restart handoff ({failure}); \
                     reviews open in the composer window from now on"
                );
                return Err(failure.to_string());
            }
            startup.settle_ready(app);
            log::info!(
                "Native pill overlay restarted after its process exited (spawned in {:.1}s, \
                 ready in {:.1}s)",
                timing.spawn.as_secs_f64(),
                timing.ready.as_secs_f64()
            );
            Ok(())
        }
        Err(failure) => {
            startup.settle_unavailable(failure.clone());
            log::error!(
                "The native pill could not be restarted after its process exited ({failure}); \
                 reviews open in the composer window from now on"
            );
            Err(failure.to_string())
        }
    }
}

/// Whether the replacement installed by a restart is still running.
///
/// The reader records its own end of stream, which can lag the exit, so both
/// answers count as stopped: a replacement that reported ready and exited before
/// this check is as gone as one whose reader already returned.
fn replacement_survived_handoff(pill: &PillProcess) -> bool {
    !pill.reader_stopped() && !pill.child_exited()
}

/// The bodies of a restart, kept apart so the caller owns the phase transitions.
fn spawn_and_install_restart(
    app: &tauri::AppHandle,
    pill_path: &std::path::Path,
    startup: &PillStartup,
    pill: &Arc<PillProcess>,
) -> Result<PillSpawnTiming, PillFailure> {
    let (stdin, reader, timing) = spawn_and_await_ready(app, pill_path, startup, "Restarting the")?;

    let mut slot = startup.lock_pending();
    let Some(child) = slot.take() else {
        return Err(PillFailure::Cancelled);
    };
    let generation = pill.install_child(child, stdin);
    drop(slot);

    start_stdout_reader(app.clone(), reader, generation);
    Ok(timing)
}

/// Spawns a pill child, parks it in the pending slot, and waits until it reports
/// ready. The first spawn and a post-resume restart differ only in what they do
/// with the child afterwards, so the handshake lives here once.
///
/// The child is left in the pending slot. The caller takes it while holding the
/// slot lock and publishes it in the same critical section, so an exit either
/// finds the child parked or finds it published.
fn spawn_and_await_ready(
    app: &tauri::AppHandle,
    pill_path: &std::path::Path,
    startup: &PillStartup,
    verb: &str,
) -> Result<
    (
        ChildStdin,
        std::io::BufReader<std::process::ChildStdout>,
        PillSpawnTiming,
    ),
    PillFailure,
> {
    let spawn_started = Instant::now();
    log::info!("{verb} pill overlay from: {}", pill_path.display());
    let (child, stdin, stdout) = spawn_pill_child(
        pill_path,
        crate::pill_position::saved_position_argument(app),
    )?;
    let spawn = spawn_started.elapsed();
    if !startup.install_pending_child(child) {
        return Err(PillFailure::Cancelled);
    }

    let ready_started = Instant::now();
    let reader = match wait_for_ready(stdout, &startup.pending_child) {
        Ok(reader) => reader,
        Err(failure) => {
            startup.stop_pending_child();
            return Err(failure);
        }
    };
    let ready = ready_started.elapsed();

    Ok((stdin, reader, PillSpawnTiming { spawn, ready }))
}

/// The stage a failure belongs to, so the log line names the part that failed.
fn failure_stage(failure: &PillFailure) -> &'static str {
    match failure {
        PillFailure::BinaryMissing
        | PillFailure::SpawnFailed(_)
        | PillFailure::MissingPipe(_)
        | PillFailure::AlreadyManaged => "native-pill-spawn",
        PillFailure::ExitedBeforeReady(_)
        | PillFailure::ReadyTimeout(_)
        | PillFailure::ReaderEnded
        | PillFailure::StoppedAfterReady
        | PillFailure::Cancelled => "native-pill-ready",
    }
}

/// Record that the pill could not even be attempted, such as a missing binary.
///
/// The startup state is created here when nothing published one yet. A missing
/// binary is detected before [`spawn_pill_async`] runs, so without this the
/// surface probe would find no state and report the generic did-not-start
/// reason instead of naming the missing binary.
/// Stop a pill that is still waiting for its readiness record.
///
/// Called from the app exit path. A published pill ends on stdin end of stream,
/// which the pill turns into a quit, so this covers only the child that has not
/// reported ready and is therefore not published anywhere.
pub fn kill_pending_pill<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(startup) = app.try_state::<Arc<PillStartup>>() {
        startup.kill_pending_child();
    }
}

pub fn report_pill_unavailable<R: tauri::Runtime>(app: &tauri::AppHandle<R>, failure: PillFailure) {
    let startup = begin_pill_startup(app).or_else(|| {
        app.try_state::<Arc<PillStartup>>()
            .map(|s| Arc::clone(s.inner()))
    });
    if let Some(startup) = startup {
        startup.settle_unavailable(failure.clone());
    }
    log::error!(
        "The native pill overlay is unavailable ({failure}). mausVoice keeps running: dictation, \
         the dashboard, the tray and the composer review window do not depend on it."
    );
}

/// The native pill's phase, waiting up to `timeout` for a startup in progress.
///
/// `None` means this launch never attempted a native pill, which is the macOS
/// build: its pill is linked into the process and does not go through this
/// module's startup state.
pub fn wait_for_pill_phase<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    timeout: Duration,
) -> Option<PillPhase> {
    app.try_state::<Arc<PillStartup>>()
        .map(|startup| startup.wait(timeout))
}

fn deliver_message<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    message: &str,
    kind: PillMessageKind,
) -> Result<Routed, String> {
    if let Some(startup) = app.try_state::<Arc<PillStartup>>() {
        return Ok(startup.deliver(app, message, kind));
    }
    match app.try_state::<Arc<PillProcess>>() {
        Some(pill) => send_to_pill(&pill, message, kind).map(|()| Routed::Delivered),
        None => Ok(Routed::NoPill),
    }
}

/// Send a control message, logging the failure the caller has no answer to.
///
/// `deliver_message` reports a rejected write as `Ok(Routed::Failed)`, so both
/// that and an outer error are logged. Otherwise a broken pipe on a live pill
/// leaves no diagnostic at all.
fn send_control(app: &tauri::AppHandle, message: &str, what: &str) {
    match deliver_message(app, message, PillMessageKind::Control) {
        Ok(Routed::Failed(err)) | Err(err) => {
            log::error!("Failed to notify pill of {what}: {err}");
        }
        Ok(Routed::Delivered | Routed::Queued | Routed::NoPill) => {}
    }
}

pub fn notify_phase(app: &tauri::AppHandle, phase: &OverlayPhase) {
    let phase_str = match phase {
        OverlayPhase::Idle => "idle",
        OverlayPhase::Recording => "recording",
        OverlayPhase::Loading => "loading",
        OverlayPhase::Paused => "paused",
    };
    let seq = PHASE_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let msg = format!(r#"{{"type":"phase","phase":"{phase_str}","seq":{seq}}}"#);
    send_control(app, &msg, &format!("phase {phase_str}"));
}

/// Set by the first audio-level frame the pill did not accept, so a pill that
/// has gone away is reported once instead of once per frame.
static LEVELS_DELIVERY_FAILED: AtomicBool = AtomicBool::new(false);

pub fn notify_audio_levels(app: &tauri::AppHandle, levels: &[f32]) {
    if let Ok(json) =
        serde_json::to_string(&serde_json::json!({"type": "levels", "levels": levels}))
    {
        match deliver_message(app, &json, PillMessageKind::Levels) {
            // Levels arrive on every frame, so a pill that has gone away would
            // otherwise write one error sixty times a second. The first failure
            // is the diagnostic; the rest are repeats of it.
            Ok(Routed::Failed(err)) | Err(err) => {
                if !LEVELS_DELIVERY_FAILED.swap(true, Ordering::Relaxed) {
                    log::error!("Failed to notify pill of audio levels: {err}");
                } else {
                    log::debug!("Failed to notify pill of audio levels: {err}");
                }
            }
            Ok(_) => LEVELS_DELIVERY_FAILED.store(false, Ordering::Relaxed),
        }
    }
}

pub fn notify_visibility(app: &tauri::AppHandle, visibility: &str) {
    let msg = format!(r#"{{"type":"visibility","visibility":"{visibility}"}}"#);
    send_control(app, &msg, "visibility");
}

pub fn notify_pill_placement(app: &tauri::AppHandle, placement: &str) {
    let msg = format!(r#"{{"type":"pill_placement","placement":"{placement}"}}"#);
    send_control(app, &msg, "placement");
}

/// Forwards the user's loading indicator choice (`verbatim`, `circular`,
/// `circular-only`, `text-only`, or `line-only`) to the native pill. The pill
/// applies it on its next frame, so a change never needs a restart and does
/// not touch transcription.
pub fn notify_pill_loading_indicator(app: &tauri::AppHandle, style: &str) {
    let msg = serde_json::json!({ "type": "loading_indicator", "style": style }).to_string();
    send_control(app, &msg, "loading indicator");
}

/// Forwards the active writing-style name and total count to the native
/// pill so it can render its style indicator.
pub fn notify_style_info(app: &tauri::AppHandle, count: u32, name: &str) {
    if let Ok(json) = serde_json::to_string(&serde_json::json!({
        "type": "style_info",
        "count": count,
        "name": name,
    })) {
        send_control(app, &json, "style info");
    }
}

pub fn notify_pill_window_size(app: &tauri::AppHandle, size: &PillWindowSize) {
    let size_str = match size {
        PillWindowSize::Dictation => "dictation",
        PillWindowSize::AssistantCompact => "assistant_compact",
        PillWindowSize::AssistantExpanded => "assistant_expanded",
        PillWindowSize::AssistantTyping => "assistant_typing",
    };
    let msg = format!(r#"{{"type":"window_size","size":"{size_str}"}}"#);
    send_control(app, &msg, "window size");
}

/// Whether a report from the pill can still arrive.
///
/// True covers a pill whose stdin has already failed, because its stdout reader
/// can still be draining lines it read before the failure, and one of those can
/// be a saved-position report. That is the window a local-data clear has to treat
/// as unsafe.
///
/// It is also true while the sidecar is still starting. The pill may already be
/// running and holding a position it will report, so a clear that treated it as
/// absent would let that report write the cleared row straight back.
///
/// False once that reader has returned, or once startup is known to have failed.
/// The managed state is never removed, so the presence of `PillProcess` says only
/// that one was spawned at some point; a pill that crashed earlier would
/// otherwise read as live forever and block every later clear.
pub fn pill_is_running<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    if let Some(startup) = app.try_state::<Arc<PillStartup>>() {
        if startup.phase() == PillPhase::Starting {
            return true;
        }
    }
    app.try_state::<Arc<PillProcess>>()
        .is_some_and(|pill| !pill.reader_stopped())
}

/// Send a snapshot of the assistant state to the pill.
///
/// Queued rather than written straight to the handle, because the pill can
/// still be starting and there is no handle to write to yet. Only the latest
/// assistant state waits in that queue, so `Ok` means this one reaches the pill
/// when it reports ready, or that it was written now.
pub fn notify_assistant_state<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    payload: &str,
) -> Result<(), String> {
    match deliver_message(app, payload, kind_for_payload(payload))? {
        Routed::Delivered | Routed::Queued => Ok(()),
        Routed::NoPill => Err("no managed pill process to notify".to_string()),
        Routed::Failed(err) => Err(format!("failed to notify pill of assistant state: {err}")),
    }
}

/// Which queue slot a payload owns.
///
/// `assistant_state` carries the whole panel, so a newer one makes the queued
/// copy redundant. The other payloads that share this entry point, such as a
/// toast or a stage label, are separate records and must not erase each other.
fn kind_for_payload(payload: &str) -> PillMessageKind {
    let is_snapshot = serde_json::from_str::<serde_json::Value>(payload)
        .ok()
        .and_then(|value| {
            value
                .get("type")
                .and_then(|kind| kind.as_str())
                .map(str::to_owned)
        })
        .is_some_and(|kind| kind == "assistant_state");
    if is_snapshot {
        PillMessageKind::Snapshot
    } else {
        PillMessageKind::Control
    }
}

/// Deliver a terminal outcome to the pill and report whether it is displayed.
///
/// The caller shows the outcome on another surface when this fails, so a queue
/// is not an answer: a copy queued now would be drawn by the pill later as a
/// second banner for the same event. A pill that is still starting is reported
/// as a failure before anything is queued.
pub fn deliver_outcome<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    payload: &str,
) -> Result<(), String> {
    if app
        .try_state::<Arc<PillStartup>>()
        .is_some_and(|startup| startup.phase() == PillPhase::Starting)
    {
        return Err("the pill is still starting".to_string());
    }
    match deliver_message(app, payload, PillMessageKind::Control)? {
        Routed::Delivered => Ok(()),
        Routed::Queued => Err("the pill is still starting".to_string()),
        Routed::NoPill => Err("no managed pill process to notify".to_string()),
        Routed::Failed(err) => Err(format!("failed to notify pill of outcome: {err}")),
    }
}

/// Ask the pill to re-publish its geometry so the desktop can anchor windows
/// to it before the user has ever moved it.
///
/// Queued rather than dropped while the pill is still starting, because the
/// composer asks for the geometry as soon as it opens and the pill can be
/// behind it. `NoPill` is the only answer that fails: a launch with no native
/// pill has no geometry to publish, which is what the availability probe reads.
pub fn notify_request_position(app: &tauri::AppHandle) -> Result<(), String> {
    match deliver_message(
        app,
        r#"{"type":"request_position"}"#,
        PillMessageKind::Control,
    )? {
        Routed::NoPill => Err("Pill position requested with no managed pill process".to_string()),
        Routed::Delivered | Routed::Queued => Ok(()),
        Routed::Failed(err) => Err(format!("failed to request pill position: {err}")),
    }
}

/// Tell the pill to stop treating its current spot as saved, without moving it.
///
/// Sent after a local-data clear wipes the stored row. The pill keeps the
/// position it is sitting at in memory, and the reloaded window asks for it, so
/// without this the row is written straight back. `ack` is the declaration the
/// pill's answer retires; the caller withdraws it when this returns an error, so a
/// clear that never reached the pill cannot close the latch forever.
pub fn notify_forget_position(app: &tauri::AppHandle, ack: Option<u64>) -> Result<(), String> {
    let ack = ack.map_or_else(String::new, |id| format!(r#","ack":{id}"#));
    match deliver_message(
        app,
        &format!(r#"{{"type":"forget_position"{ack}}}"#),
        PillMessageKind::Control,
    )? {
        Routed::NoPill => Err("Pill position forgotten with no managed pill process".to_string()),
        Routed::Delivered | Routed::Queued => Ok(()),
        Routed::Failed(err) => Err(format!("failed to forget the pill position: {err}")),
    }
}

pub async fn notify_reset_position(app: &tauri::AppHandle, strategy: &str) -> Result<(), String> {
    // The stored record is what the next launch restores, so a reset has to
    // forget it before it tells the pill to re-home. Otherwise the pill moves
    // back to the default corner now and returns to the old spot next launch.
    //
    // A reset that reports success while the row survives is the failure this
    // guards: the window moves, the user sees it move, and the next launch
    // undoes it. Failing leaves the pill where it is, which is recoverable.

    // The write gate first, then the delivery order. The local-data clear holds
    // the gate and takes the delivery order for its own forget, so this path
    // taking them the other way round is an ABBA deadlock: the reset waits for a
    // gate the clear holds, and the clear waits for a delivery order the reset
    // holds, and neither finishes.
    let Ok(_write) = crate::db::local_data_write_gate::lock_local_data_write(None).await else {
        return Err("Could not clear the pill's stored position, so it was not reset".to_string());
    };
    // Held across the clear and the send, so arrival order at the pill matches
    // declaration order. Released on every path, including the failures.
    let _delivery = crate::pill_position::lock_clear_delivery().await;
    let Some(declaration) = crate::pill_position::clear_saved_position(app, &_write).await else {
        return Err("Could not clear the pill's stored position, so it was not reset".to_string());
    };
    // The row is gone by now, which is the durable half of a reset: the next launch
    // starts at the default corner whether or not the pill hears about it. So a
    // delivery failure is logged, not reported as a failed reset, because the user
    // would otherwise be told to retry an action that already took effect.
    // Serialised rather than interpolated: the strategy reaches this function as a
    // string, and the pill deserialises it into an enum that accepts only `current`
    // and `cursor`. Building the record by hand meant any other value produced a
    // message the pill rejected after the row was already gone.
    let msg = serde_json::json!({
        "type": "reset_position",
        "strategy": strategy,
        "ack": declaration,
    })
    .to_string();
    let send_failed = match deliver_message(app, &msg, PillMessageKind::Control) {
        // No process is the same outcome as a failed send: the row is gone and
        // there is nothing on screen to move.
        Ok(Routed::NoPill) => {
            log::debug!("Reset the stored pill position with no managed pill process");
            None
        }
        // Queued counts as delivered: the pill is starting and the record will
        // reach it in order, so the declaration it retires is still live.
        Ok(Routed::Delivered | Routed::Queued) => None,
        Ok(Routed::Failed(err)) | Err(err) => Some(err),
    };
    if let Some(err) = send_failed {
        // The pill will never answer this declaration, so it has to go back now.
        // Left outstanding it closes the latch for the rest of the process and
        // every later drag is dropped silently.
        crate::pill_position::withdraw_erase(declaration);
        log::warn!("Reset the stored pill position but could not tell the pill to re-home: {err}");
    }
    Ok(())
}

pub fn resolve_pill_binary_in_resources(
    app: &tauri::AppHandle,
    binary_name: &str,
) -> Option<std::path::PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let path = resource_dir.join("resources").join(binary_name);
        if path.exists() {
            return Some(path);
        }
    }
    None
}

pub fn resolve_pill_binary_in_dev(
    package_dir_name: &str,
    binary_name: &str,
) -> Option<std::path::PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    let mut dir = exe.parent();
    while let Some(d) = dir {
        let dev_path = d
            .join("packages")
            .join(package_dir_name)
            .join("target/debug")
            .join(binary_name);
        if dev_path.exists() {
            return Some(dev_path);
        }
        dir = d.parent();
    }
    None
}

fn is_ready_message(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line)
        .is_ok_and(|value| value.get("type").and_then(serde_json::Value::as_str) == Some("ready"))
}

fn wait_for_ready(
    stdout: ChildStdout,
    pending: &Mutex<Option<Child>>,
) -> Result<std::io::BufReader<ChildStdout>, PillFailure> {
    wait_for_ready_with_timeout(stdout, pending, READY_TIMEOUT)
}

/// What the slot the startup shares with the exit path holds right now.
enum PendingState {
    Running,
    Exited(std::process::ExitStatus),
    /// The exit path took the child and stopped it.
    Taken,
}

fn pending_state(pending: &Mutex<Option<Child>>) -> PendingState {
    let mut slot = pending
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match slot.as_mut() {
        Some(child) => match child.try_wait() {
            Ok(Some(status)) => PendingState::Exited(status),
            // A query that fails says nothing about the child's lifetime, which
            // is the same reading the wait had before the slot existed.
            Ok(None) | Err(_) => PendingState::Running,
        },
        None => PendingState::Taken,
    }
}

/// Wait for the pill's readiness record, up to `timeout`.
///
/// The timeout is a parameter so a test can exercise the expiry and the
/// early-exit paths without waiting thirty seconds. Every failure says which
/// one it was, because "the sidecar is missing" and "the sidecar started and
/// never answered" have different causes and the log is the only place a user
/// can tell them apart.
fn wait_for_ready_with_timeout(
    stdout: ChildStdout,
    pending: &Mutex<Option<Child>>,
    timeout: Duration,
) -> Result<std::io::BufReader<ChildStdout>, PillFailure> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = std::io::BufReader::new(stdout);
        let mut line = String::default();
        loop {
            match rust_pill_shared::ipc::read_complete_line(&mut reader, &mut line) {
                Ok(false) | Err(_) => {
                    let _ = tx.send(None);
                    return;
                }
                Ok(true) => {
                    if is_ready_message(&line) {
                        let _ = tx.send(Some(reader));
                        return;
                    }
                }
            }
        }
    });

    let deadline = Instant::now() + timeout;
    loop {
        match rx.recv_timeout(READY_POLL) {
            Ok(Some(reader)) => return Ok(reader),
            // The reader ended without a ready record. The exit status is the
            // useful half when there is one, and a child that is still alive
            // means it closed its own output instead.
            Ok(None) => return Err(ended_before_ready(pending)),
            Err(RecvTimeoutError::Disconnected) => return Err(ended_before_ready(pending)),
            Err(RecvTimeoutError::Timeout) => {
                match pending_state(pending) {
                    PendingState::Exited(status) => {
                        return Err(PillFailure::ExitedBeforeReady(status.to_string()))
                    }
                    // The exit path stopped this child, so there is nothing left
                    // to wait for and nothing to report as a failure.
                    PendingState::Taken => return Err(PillFailure::Cancelled),
                    PendingState::Running => {}
                }
                if Instant::now() >= deadline {
                    return Err(PillFailure::ReadyTimeout(timeout));
                }
            }
        }
    }
}

fn ended_before_ready(pending: &Mutex<Option<Child>>) -> PillFailure {
    // The exit status is the useful half when there is one, so the child gets a
    // moment to finish exiting: a sidecar that closes its output and exits
    // immediately is the common shape, and calling that a closed stream would
    // lose the status the log needs. Bounded, because a child that closed its
    // own output and stays alive is a different failure and must not hang here.
    let deadline = Instant::now() + Duration::from_millis(500);
    loop {
        match pending_state(pending) {
            PendingState::Exited(status) => {
                return PillFailure::ExitedBeforeReady(status.to_string())
            }
            PendingState::Taken => return PillFailure::Cancelled,
            PendingState::Running => {}
        }
        if Instant::now() >= deadline {
            return PillFailure::ReaderEnded;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn start_stdout_reader(
    app: tauri::AppHandle,
    reader: std::io::BufReader<ChildStdout>,
    generation: u64,
) {
    std::thread::spawn(move || {
        let mut reader = reader;
        let mut line = String::default();
        loop {
            match rust_pill_shared::ipc::read_complete_line(&mut reader, &mut line) {
                Ok(false) | Err(_) => break,
                Ok(true) => {
                    let Some(event) = parse_pill_event(&line) else {
                        continue;
                    };
                    // A reader from a replaced generation can still hold lines the
                    // old child wrote before it was killed, and dispatching them
                    // would act on a pill that is no longer on screen. With no
                    // handle installed there is nothing that could have replaced
                    // it, so the event stands.
                    let dispatched = match app.try_state::<std::sync::Arc<PillProcess>>() {
                        Some(pill) => pill
                            .with_admitted_event(generation, || dispatch_pill_event(&app, event)),
                        None => {
                            dispatch_pill_event(&app, event);
                            true
                        }
                    };
                    if !dispatched {
                        log::debug!(
                            "Pill overlay dropped an event from the replaced generation {generation}"
                        );
                    }
                }
            }
        }
        // A reader from a generation that has already been replaced must not
        // clear the liveness of the child this handle owns now, and its erases
        // belong to the child that stopped reading.
        if let Some(pill) = app.try_state::<std::sync::Arc<PillProcess>>() {
            if pill.record_reader_stop(generation) {
                log::info!("Pill overlay process stdout closed (generation {generation})");
            }
        }
    });
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum PillEvent {
    Click,
    AgentTalk,
    AssistantClose,
    EnableTypeMode,
    CancelDictation,
    PauseDictation,
    ResumeDictation,
    TypedMessage {
        text: String,
    },
    OpenConversation {
        conversation_id: String,
    },
    ResolvePermission {
        permission_id: String,
        status: String,
        always_allow: bool,
    },
    ReviewDecision {
        review_id: String,
        action: PillReviewAction,
        text: Option<String>,
    },
    StyleSwitch {
        direction: PillStyleSwitchDirection,
    },
    ToastAction {
        action: String,
    },
    HapticFeedback {
        kind: String,
    },
    PositionChanged {
        has_saved_position: bool,
        rect: Option<serde_json::Value>,
        monitor: Option<serde_json::Value>,
        /// The pill's stable token for the display it is parked on, when it could
        /// name one. Carried through to the stored record so the next launch can
        /// recognise that display rather than only its rectangle.
        display_id: Option<u64>,
        /// The newest clear the pill has applied, echoed from the id the desktop
        /// sent with that clear. Retires exactly the declarations at or below it,
        /// so an earlier clear's answer cannot retract a later clear's declaration.
        ack: Option<u64>,
    },
}

/// Cap on the distinct-error set, so a pill that varies its malformed output
/// cannot grow this without bound.
const MAX_REPORTED_PILL_PARSE_ERRORS: usize = 64;

/// Separate budget for the unknown-review-action diagnostic, and the reason it
/// is not the parse budget above.
///
/// Sharing one set made the two failure modes able to silence each other: a pill
/// that emitted 64 distinct parse failures filled the set, and from then on every
/// unknown review action — the drift this diagnostic exists to surface — was
/// dropped silently. The reverse held too. Each keeps its own budget so neither
/// can spend the other's.
const MAX_REPORTED_PILL_REVIEW_ACTIONS: usize = 64;

thread_local! {
    /// Distinct parser errors already reported on this thread.
    ///
    /// Thread-local rather than process-global because the parse failures come
    /// from exactly one place: the stdout reader `start_stdout_reader` spawns,
    /// one per pill process. Scoping the set to that thread matches the scope
    /// of the failure, and it means a restarted pill reports its first bad line
    /// again rather than staying silent for the rest of the app's life because
    /// an earlier pill process happened to send the same text.
    static REPORTED_PILL_PARSE_ERRORS: std::cell::RefCell<std::collections::HashSet<String>> =
        std::cell::RefCell::new(std::collections::HashSet::new());

    /// Deliberately not the set above. A parse-failure flood and an
    /// action-vocabulary drift are different failures with different fixes, and
    /// sharing one budget let whichever happened first blind the other. See
    /// `MAX_REPORTED_PILL_REVIEW_ACTIONS`.
    static REPORTED_PILL_REVIEW_ACTIONS: std::cell::RefCell<std::collections::HashSet<String>> =
        std::cell::RefCell::new(std::collections::HashSet::new());
}

/// Describe a token that arrived from the pill without reproducing it.
///
/// The token is whatever sat in a field this build does not recognise, so it is
/// user text as far as anything here can tell: a mapping slip that puts the
/// transcript in `action` is exactly the case the caller is guarding against, and
/// truncating to 32 characters would still ship the opening words of someone's
/// speech in a log that travels with bug reports.
///
/// A length plus a short non-cryptographic hash keeps the diagnostic useful —
/// a repeated token is recognisable across lines and builds, and a length
/// catches a wholesale field swap — without carrying the content.
fn describe_untrusted_token(token: &str) -> String {
    // FNV-1a, computed inline to avoid pulling a hashing dependency in for a
    // diagnostic. Collision resistance is not the goal; only making the content
    // unrecoverable from the log is.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in token.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("<{} chars, fnv1a:{hash:016x}>", token.chars().count())
}

/// Report the first occurrence of each distinct parse error, then stay quiet.
///
/// Every record is registered against the log directory, stdout and the webview
/// at once, and the log directory is capped at a few hundred MB that this same
/// purge exists to shrink. A pill whose output shape drifts emits one of these
/// for every line it sends, for the whole session, so the unthrottled version
/// turns a diagnostic into the thing that fills the disk it is meant to protect.
///
/// The first occurrence still carries the full message: that is what makes the
/// failure visible, and it is the one a bug report needs. Only the repeat
/// count is dropped, so the error stays findable without the volume.
///
/// Returns whether the error was new. Extracted so the dedupe can be tested
/// without installing a logger or asserting on how many records a run emits.
fn note_unreported_pill_parse_error(error: &serde_json::Error) -> bool {
    let message = error.to_string();
    REPORTED_PILL_PARSE_ERRORS.with(|seen| {
        let mut seen = seen.borrow_mut();
        if seen.contains(&message) || seen.len() >= MAX_REPORTED_PILL_PARSE_ERRORS {
            return false;
        }
        seen.insert(message);
        true
    })
}

/// Log an unparseable pill line at most once per distinct parser error.
fn report_unparseable_pill_line(error: &serde_json::Error) {
    if note_unreported_pill_parse_error(error) {
        log::warn!("Ignoring unparseable pill line: {error}");
    }
}

/// Report the first occurrence of each distinct unknown review action, then
/// stay quiet.
///
/// This is the same reasoning as [`note_unreported_pill_parse_error`], applied
/// to the review-decision branch. The token arrives from the pill's JSON with
/// nothing enforcing that it is an action rather than whatever a mapping slip
/// left in that field, so the record carries a length and a hash of it; and
/// every record is registered against the log directory, stdout and the webview
/// at once. A pill whose action vocabulary has drifted repeats the same unknown
/// token on every review click, so an unthrottled warn here produces one record
/// per click for the whole session — the same unbounded growth the parse path
/// is throttled against.
///
/// The key is the token as received, not the described form, so the first
/// occurrence of each distinct drift is still reported. Returns whether it was
/// new, so the dedupe is testable without installing a logger.
fn note_unreported_pill_review_decision(action: &str) -> bool {
    REPORTED_PILL_REVIEW_ACTIONS.with(|seen| {
        let mut seen = seen.borrow_mut();
        let key = action.to_string();
        if seen.contains(&key) || seen.len() >= MAX_REPORTED_PILL_REVIEW_ACTIONS {
            return false;
        }
        seen.insert(key);
        true
    })
}

pub(crate) fn parse_pill_event(line: &str) -> Option<PillEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    // The line carries the user's transcript, so this reports the parse error
    // and never repeats the line: logs travel with bug reports.
    let val: serde_json::Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(error) => {
            report_unparseable_pill_line(&error);
            return None;
        }
    };
    let event_type = val.get("type").and_then(|v| v.as_str())?;
    match event_type {
        "click" => Some(PillEvent::Click),
        "agent_talk" => Some(PillEvent::AgentTalk),
        "assistant_close" => Some(PillEvent::AssistantClose),
        "enable_type_mode" => Some(PillEvent::EnableTypeMode),
        "cancel_dictation" => Some(PillEvent::CancelDictation),
        "pause_dictation" => Some(PillEvent::PauseDictation),
        "resume_dictation" => Some(PillEvent::ResumeDictation),
        "typed_message" => {
            let text = val.get("text").and_then(|v| v.as_str())?.to_string();
            Some(PillEvent::TypedMessage { text })
        }
        "open_conversation" => {
            let conversation_id = val
                .get("conversation_id")
                .and_then(|v| v.as_str())?
                .to_string();
            Some(PillEvent::OpenConversation { conversation_id })
        }
        "resolve_permission" => {
            let permission_id = val
                .get("permission_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let status = val
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("denied")
                .to_string();
            let always_allow = val
                .get("always_allow")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            Some(PillEvent::ResolvePermission {
                permission_id,
                status,
                always_allow,
            })
        }
        "review_decision" => {
            let (review_id, action, text) = parse_review_decision_value(&val)?;
            Some(PillEvent::ReviewDecision {
                review_id,
                action,
                text,
            })
        }
        "style_switch" => {
            let direction = parse_style_switch_direction_value(&val)?;
            Some(PillEvent::StyleSwitch { direction })
        }
        "toast_action" => {
            let action = val.get("action").and_then(|v| v.as_str())?.to_string();
            Some(PillEvent::ToastAction { action })
        }
        "haptic_feedback" => {
            let kind = val.get("kind").and_then(|v| v.as_str())?.to_string();
            Some(PillEvent::HapticFeedback { kind })
        }
        "position_changed" => {
            let has_saved_position = val
                .get("has_saved_position")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let rect = val.get("rect").cloned().filter(|v| v.is_object());
            let monitor = val.get("monitor").cloned().filter(|v| v.is_object());
            // A token that is not a number is treated as absent rather than
            // guessed at: an unnamed display falls back to geometry, which is
            // what every build before this one did.
            let display_id = val.get("display_id").and_then(|v| v.as_u64());
            // A report may carry the id of the clear it answers. A missing or
            // non-numeric one is treated as absent, which retires nothing, so a
            // malformed field cannot open the latch.
            let ack = val.get("ack").and_then(|v| v.as_u64());
            Some(PillEvent::PositionChanged {
                has_saved_position,
                rect,
                monitor,
                display_id,
                ack,
            })
        }
        _ => None,
    }
}

fn dispatch_pill_event(app: &tauri::AppHandle, event: PillEvent) {
    match event {
        PillEvent::Click => {
            let _ = app.emit_to("main", "on-click-dictate", ());
        }
        PillEvent::AgentTalk => {
            let _ = app.emit_to("main", "on-click-agent-talk", ());
        }
        PillEvent::AssistantClose => {
            let _ = app.emit_to("main", "assistant-mode-close", ());
        }
        PillEvent::EnableTypeMode => {
            let _ = app.emit_to("main", "assistant-enable-type-mode", ());
        }
        PillEvent::CancelDictation => {
            let _ = app.emit_to("main", "cancel-dictation", ());
        }
        PillEvent::PauseDictation => {
            let _ = app.emit_to("main", "pause-dictation", ());
        }
        PillEvent::ResumeDictation => {
            let _ = app.emit_to("main", "resume-dictation", ());
        }
        PillEvent::TypedMessage { text } => {
            let payload = serde_json::json!({ "text": text });
            let _ = app.emit_to("main", "assistant-typed-message", payload);
        }
        PillEvent::OpenConversation { conversation_id } => {
            let payload = serde_json::json!({ "conversationId": conversation_id });
            let _ = app.emit_to("main", "open-pill-conversation", payload);
            let _ = app.emit_to("main", "assistant-mode-close", ());
        }
        PillEvent::ResolvePermission {
            permission_id,
            status,
            always_allow,
        } => {
            let payload = serde_json::json!({
                "permissionId": permission_id,
                "status": status,
                "alwaysAllow": always_allow,
            });
            let _ = app.emit_to("main", "overlay-resolve-permission", payload);
        }
        PillEvent::ReviewDecision {
            review_id,
            action,
            text,
        } => {
            let payload = serde_json::json!({
                "reviewId": review_id,
                "action": action.as_str(),
                "text": text,
            });
            if let Err(err) = app.emit_to("main", "pill-review-decision", payload) {
                log::error!("Failed to deliver a pill review decision: {err}");
            }
        }
        PillEvent::StyleSwitch { direction } => {
            emit_pill_style_switch(app, direction);
        }
        PillEvent::ToastAction { action } => {
            let payload = serde_json::json!({ "action": action });
            let _ = app.emit_to("main", "toast-action", payload);
        }
        PillEvent::HapticFeedback { kind } => {
            crate::system::audio_feedback::play_thock(&kind);
        }
        PillEvent::PositionChanged {
            has_saved_position,
            rect,
            monitor,
            display_id,
            ack,
        } => {
            let payload = crate::pill_position::apply_published_position(
                app,
                has_saved_position,
                rect,
                monitor,
                display_id,
                ack,
            );
            let _ = app.emit_to("main", "pill-position-changed", payload);
        }
    }
}

/// Direction of a pill style switch. A closed enum lets the emit path match
/// exhaustively instead of defensively warning on a value the parser already
/// guarantees is valid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PillStyleSwitchDirection {
    Forward,
    Backward,
}

impl PillStyleSwitchDirection {
    /// Case-insensitive parse from the direction string the pills emit.
    pub fn parse(direction: &str) -> Option<Self> {
        if direction.eq_ignore_ascii_case("forward") {
            Some(Self::Forward)
        } else if direction.eq_ignore_ascii_case("backward") {
            Some(Self::Backward)
        } else {
            None
        }
    }
}

pub(crate) fn parse_style_switch_direction_value(
    value: &serde_json::Value,
) -> Option<PillStyleSwitchDirection> {
    if value.get("type").and_then(|v| v.as_str()) != Some("style_switch") {
        return None;
    }
    let Some(raw_direction) = value.get("direction").and_then(|v| v.as_str()) else {
        log::warn!("Ignoring pill style-switch line missing direction");
        return None;
    };
    match PillStyleSwitchDirection::parse(raw_direction) {
        Some(direction) => Some(direction),
        None => {
            log::warn!("Ignoring unknown pill style-switch direction from payload");
            None
        }
    }
}

/// What the user chose for the transcript shown on the pill.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PillReviewAction {
    Insert,
    Copy,
    Cancel,
    Open,
    Edit,
}

impl PillReviewAction {
    /// Case-insensitive so a casing drift cannot silently drop a decision.
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "insert" => Some(Self::Insert),
            "copy" => Some(Self::Copy),
            "cancel" => Some(Self::Cancel),
            "open" => Some(Self::Open),
            "edit" => Some(Self::Edit),
            _ => None,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Insert => "insert",
            Self::Copy => "copy",
            Self::Cancel => "cancel",
            Self::Open => "open",
            Self::Edit => "edit",
        }
    }
}

/// The `review_decision` payload out of a pill stdout line.
///
/// The id and the action are both required. A decision this cannot read is
/// dropped instead of guessed at, because assuming an action would throw away
/// the very transcript the user is being asked about. Dropping it leaves the
/// transcript on the pill, so the click can simply be repeated.
///
/// The text is what the pill's entry held at the time. Insert, Copy, Open,
/// and Edit carry it so the desktop can preserve the edit before settling the
/// review. Cancel leaves it out.
///
/// The line carries the user's transcript, so none of the diagnostics below
/// repeat it — logs travel with bug reports. That includes the unknown-action
/// token: nothing enforces that the `action` field holds an action rather than
/// whatever a mapping slip or a renamed field left there, so the diagnostic
/// records only the token's length and a short hash of it. A hash is enough to
/// tell two failing builds apart ("every click reports the same token") without
/// being able to read the user's words back out of a shipped log.
pub(crate) fn parse_review_decision_value(
    value: &serde_json::Value,
) -> Option<(String, PillReviewAction, Option<String>)> {
    if value.get("type").and_then(|v| v.as_str()) != Some("review_decision") {
        return None;
    }
    let review_id = value
        .get("review_id")
        .and_then(|v| v.as_str())
        .filter(|id| !id.is_empty());
    let Some(review_id) = review_id else {
        // Throttled for the same reason as the unknown action below: both are
        // per-line records registered against the log directory, stdout and the
        // webview at once, and a pill that drops the field does so on every
        // review click.
        if note_unreported_pill_review_decision("<no review id>") {
            log::warn!("Ignoring pill review decision with no review id");
        }
        return None;
    };
    let raw_action = value.get("action").and_then(|v| v.as_str());
    let Some(action) = raw_action.and_then(PillReviewAction::parse) else {
        let raw = raw_action.unwrap_or("<missing>");
        if note_unreported_pill_review_decision(raw) {
            log::warn!(
                "Ignoring pill review decision with an unknown action: {}",
                describe_untrusted_token(raw)
            );
        }
        return None;
    };
    let text = value
        .get("text")
        .and_then(|v| v.as_str())
        .map(|text| text.to_string());
    Some((review_id.to_string(), action, text))
}

/// Tauri event names the pill bridge emits for a chevron click. These must
/// stay in sync with the `useTauriListen` event strings in
/// `DictationSideEffects.tsx` (currently the hard-coded `"tone-switch-forward"`
/// / `"tone-switch-backward"` listeners), which are the webview's counterpart.
pub const PILL_STYLE_SWITCH_FORWARD_EVENT: &str = "tone-switch-forward";
pub const PILL_STYLE_SWITCH_BACKWARD_EVENT: &str = "tone-switch-backward";

/// Emit the pill chevron click to the desktop webview.
///
/// Prefer the main window (dictation is owned there) but fall back to a
/// broadcast so a hidden/relabeled window cannot swallow the switch.
pub fn emit_pill_style_switch(app: &tauri::AppHandle, direction: PillStyleSwitchDirection) {
    let event = match direction {
        PillStyleSwitchDirection::Forward => PILL_STYLE_SWITCH_FORWARD_EVENT,
        PillStyleSwitchDirection::Backward => PILL_STYLE_SWITCH_BACKWARD_EVENT,
    };
    log::debug!("Pill style switch: {direction:?}");
    if let Err(err) = app.emit_to("main", event, ()) {
        log::warn!("Failed to emit {event} to main: {err}; broadcasting");
        if let Err(err) = app.emit(event, ()) {
            log::error!("Failed to broadcast {event}: {err}");
        }
    }
}

#[cfg(test)]
mod style_switch_parse_tests {
    use super::{parse_pill_event, PillEvent, PillStyleSwitchDirection};

    // These go through `parse_pill_event`, the only entry point
    // `start_stdout_reader` uses, so they cover the path a real pill click
    // takes rather than a test-only wrapper around it.

    #[test]
    fn parses_canonical_pill_line() {
        assert_eq!(
            parse_pill_event(r#"{"type":"style_switch","direction":"forward"}"#),
            Some(PillEvent::StyleSwitch {
                direction: PillStyleSwitchDirection::Forward
            })
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"style_switch","direction":"backward"}"#),
            Some(PillEvent::StyleSwitch {
                direction: PillStyleSwitchDirection::Backward
            })
        );
    }

    #[test]
    fn accepts_trailing_newline_and_mixed_case() {
        assert_eq!(
            parse_pill_event("{\"type\":\"style_switch\",\"direction\":\"Forward\"}\n"),
            Some(PillEvent::StyleSwitch {
                direction: PillStyleSwitchDirection::Forward
            })
        );
        assert_eq!(
            parse_pill_event("{\"type\":\"style_switch\",\"direction\":\"BACKWARD\"}\r\n"),
            Some(PillEvent::StyleSwitch {
                direction: PillStyleSwitchDirection::Backward
            })
        );
    }

    #[test]
    fn rejects_malformed_or_unrelated_lines() {
        // A click line is a click, never a style switch: the two carry
        // different payloads and a crossover would fire the wrong action.
        assert_eq!(
            parse_pill_event(r#"{"type":"click"}"#),
            Some(PillEvent::Click)
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"style_switch","direction":"sideways"}"#),
            None
        );
        assert_eq!(parse_pill_event("not json"), None);
        assert_eq!(
            parse_pill_event(r#"{"type":"style_switch"}"#),
            None,
            "a style switch with no direction cannot be resolved"
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"style_info","name":"forward"}"#),
            None
        );
    }
}

#[cfg(test)]
mod review_decision_parse_tests {
    use super::{parse_pill_event, PillEvent, PillReviewAction};

    // As with the style-switch tests above, these exercise `parse_pill_event`,
    // the entry point the stdout reader actually calls.

    fn decision(line: &str) -> Option<(String, PillReviewAction, Option<String>)> {
        match parse_pill_event(line) {
            Some(PillEvent::ReviewDecision {
                review_id,
                action,
                text,
            }) => Some((review_id, action, text)),
            _ => None,
        }
    }

    #[test]
    fn parses_every_decision() {
        for (raw, expected) in [
            ("insert", PillReviewAction::Insert),
            ("copy", PillReviewAction::Copy),
            ("cancel", PillReviewAction::Cancel),
            ("open", PillReviewAction::Open),
            ("edit", PillReviewAction::Edit),
        ] {
            let line = format!(r#"{{"type":"review_decision","review_id":"r1","action":"{raw}"}}"#);
            assert_eq!(decision(&line), Some(("r1".to_string(), expected, None)));
            assert_eq!(expected.as_str(), raw);
        }
    }

    #[test]
    fn keeps_the_text_edited_on_the_pill() {
        assert_eq!(
            decision(
                r#"{"type":"review_decision","review_id":"r1","action":"insert","text":"edited words"}"#
            ),
            Some((
                "r1".to_string(),
                PillReviewAction::Insert,
                Some("edited words".to_string())
            ))
        );
    }

    #[test]
    fn keeps_the_text_edited_before_opening_history() {
        assert_eq!(
            decision(
                r#"{"type":"review_decision","review_id":"r1","action":"open","text":"edited words"}"#
            ),
            Some((
                "r1".to_string(),
                PillReviewAction::Open,
                Some("edited words".to_string())
            ))
        );
    }

    #[test]
    fn accepts_trailing_newline_and_mixed_case() {
        assert_eq!(
            decision("{\"type\":\"review_decision\",\"review_id\":\"r1\",\"action\":\"Insert\"}\n"),
            Some(("r1".to_string(), PillReviewAction::Insert, None))
        );
    }

    #[test]
    fn drops_a_decision_it_cannot_read_instead_of_guessing() {
        // A missing or unknown action must never fall back to cancel: that
        // would discard the transcript the card is asking about.
        assert_eq!(
            decision(r#"{"type":"review_decision","review_id":"r1"}"#),
            None
        );
        assert_eq!(
            decision(r#"{"type":"review_decision","review_id":"r1","action":"delete"}"#),
            None
        );
        assert_eq!(
            decision(r#"{"type":"review_decision","action":"insert"}"#),
            None
        );
        assert_eq!(
            decision(r#"{"type":"review_decision","review_id":"","action":"insert"}"#),
            None
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"click"}"#),
            Some(PillEvent::Click),
            "a click line is a click, never a review decision"
        );
        assert_eq!(parse_pill_event("not json"), None);
    }
}

#[cfg(test)]
mod pill_line_log_tests {
    // The dedupe set is thread-local and `cargo test` gives each test its own
    // thread, so the tests below start from an empty set whatever order they run
    // in. `warnings_from` only clears the capture buffer, never the set: doing
    // so there would let one test hide a duplicate it is meant to observe.
    use super::describe_untrusted_token;
    use super::note_unreported_pill_parse_error;
    use super::note_unreported_pill_review_decision;
    use super::parse_pill_event;
    use super::parse_review_decision_value;
    use crate::test_log::capture_warnings as warnings_from;

    // A pill that renames a field or emits a shape this build's serde_json
    // rejects used to stop responding to clicks with nothing in the log, which
    // is the failure this pins: the drop has to be visible.
    //
    // Reporting is deduped per distinct parser error, and that set is
    // process-wide, so this asserts the warning is still produced for an error
    // no other test has spent — a test that merely parsed a line another test
    // already reported would pass on a build that logs nothing at all.
    #[test]
    fn an_unparseable_line_is_reported() {
        let warnings = warnings_from(|| {
            assert_eq!(parse_pill_event("not json at all"), None);
        });
        assert!(
            warnings
                .iter()
                .any(|w| w.contains("WARN") && w.contains("unparseable pill line")),
            "an unparseable pill line must be reported, got {warnings:?}"
        );
    }

    // The line carries the user's transcript and logs travel with bug reports,
    // so the diagnostic may name the failure but never the content.
    #[test]
    fn the_report_never_repeats_the_line() {
        let canary = "transcript-canary-4f2a";
        let warnings = warnings_from(|| {
            assert_eq!(parse_pill_event(canary), None);
        });
        assert!(
            !warnings.is_empty(),
            "a diagnostic is required here, or the content assertions below are vacuous"
        );
        for warning in &warnings {
            assert!(
                !warning.contains(canary),
                "the diagnostic repeated the pill line: {warning}"
            );
        }
    }

    // The warn is for a line that failed to parse, not for routine framing: a
    // reader would otherwise emit one record per blank line forever.
    #[test]
    fn readable_lines_and_blank_lines_stay_quiet() {
        let warnings = warnings_from(|| {
            assert_eq!(parse_pill_event(""), None);
            assert_eq!(parse_pill_event("   \n"), None);
            assert_eq!(
                parse_pill_event(r#"{"type":"click"}"#),
                Some(super::PillEvent::Click)
            );
            assert_eq!(
                parse_pill_event(r#"{"type":"typed_message","text":"hello"}"#),
                Some(super::PillEvent::TypedMessage {
                    text: "hello".to_string()
                })
            );
        });
        assert!(
            warnings.is_empty(),
            "readable and blank lines must not log, got {warnings:?}"
        );
    }

    // Every log record is registered against the log directory, stdout and the
    // webview, and the log directory is capped at a few hundred MB that the
    // purge exists to shrink. A pill that drifts emits one parse failure per
    // line for the whole session, so an unthrottled warn fills the disk it is
    // meant to protect. The first occurrence of each distinct error is kept — it
    // is what makes the failure visible — and the repeats are not.
    #[test]
    fn a_repeated_parse_error_is_reported_once_and_its_repeats_stay_quiet() {
        // A message unique to this test, so an earlier assertion in the same
        // thread having spent the shared one cannot make this pass vacuously.
        let message = serde_json::from_str::<serde_json::Value>("dedupe-probe-a39f \u{1} extra")
            .expect_err("probe is not valid JSON");
        assert!(
            note_unreported_pill_parse_error(&message),
            "the first occurrence of a parse error must be reported"
        );
        for _ in 0..500 {
            assert!(
                !note_unreported_pill_parse_error(&message),
                "a repeated parse error must not be reported again"
            );
        }

        // And the dedupe is per distinct error, not a blanket mute: a different
        // failure mode still gets through.
        let other = serde_json::from_str::<serde_json::Value>("{\"unterminated\": ")
            .expect_err("second probe is not valid JSON");
        assert!(
            note_unreported_pill_parse_error(&other),
            "a distinct parse error must still be reported after another has been deduped"
        );
    }

    // The unknown-action diagnostic carries a length and a hash of a token that
    // could be user dictation text, and every record lands in the log directory,
    // stdout and the webview at once. The parse-failure path above throttles for
    // exactly that reason; this branch did not, so a pill whose action vocabulary
    // drifts emitted one record per review click for the whole session.
    #[test]
    fn a_repeated_unknown_action_is_reported_once_and_its_repeats_stay_quiet() {
        // An ACTION unique to this test, so an earlier assertion on the shared per-thread
        // set cannot make this pass vacuously. It has to survive a JSON round trip, since it
        // is interpolated into the probe line.
        //
        // Named for what it is. It goes into the `action` field, the dedupe is keyed on it,
        // and a secret scanner reads a bare `token` bound to a hyphenated pseudo-random
        // string as a credential -- which is how this line came to be reported as "cryptographic
        // key material, confidence HIGH" by a gate that is otherwise finding nothing at all
        // here. The old name was the inaccurate one.
        let probe_action = "drifted-action-probe-7c1e";
        let line =
            format!(r#"{{"type":"review_decision","review_id":"r1","action":"{probe_action}"}}"#);

        assert!(
            note_unreported_pill_review_decision(probe_action),
            "the first unknown action must be reported"
        );
        for _ in 0..500 {
            assert!(
                !note_unreported_pill_review_decision(probe_action),
                "a repeated unknown action must not be reported again"
            );
        }

        // And the dedupe is per distinct token, not a blanket mute: a second
        // failing build with a different vocabulary still gets through.
        assert!(
            note_unreported_pill_review_decision("other-drifted-action-probe"),
            "a distinct unknown action must still be reported after another has been deduped"
        );

        // The decision is still dropped either way; throttling the log must not
        // turn an unreadable action into an accepted one.
        let parsed =
            serde_json::from_str::<serde_json::Value>(&line).expect("probe parses as JSON");
        assert!(
            parse_review_decision_value(&parsed).is_none(),
            "an unknown action must stay unparseable no matter how often it repeats"
        );
    }

    // The two throttles shared one set and one 64-entry budget, so either
    // failure mode could spend the other's: a pill emitting 64 distinct parse
    // failures left every unknown review action unreported, which is the exact
    // drift the review diagnostic exists to surface, and the reverse held too.
    //
    // Two tests rather than one, because the budgets are per-thread and a single
    // test cannot both exhaust the parse budget and then expect a parse error to
    // still get through. That was the mistake in the first version: it asserted
    // the second direction after filling the first budget, so it failed at
    // baseline for a reason that had nothing to do with the defect.
    //
    // The dedupe keys on `serde_json::Error::to_string()`, which carries a column
    // and not the input, so probes of one shape collapse to a single key. Varying
    // the LENGTH of the input varies the reported column, which is what makes
    // these distinct.
    #[test]
    fn a_parse_failure_flood_does_not_silence_the_unknown_action_diagnostic() {
        for index in 0..super::MAX_REPORTED_PILL_PARSE_ERRORS {
            let error = serde_json::from_str::<serde_json::Value>(&format!(
                "{{\"{}\": ",
                "x".repeat(index)
            ))
            .expect_err("probe is not valid JSON");
            assert!(
                note_unreported_pill_parse_error(&error),
                "parse probe {index} should have been reported ({error})"
            );
        }
        // The budget is real: one more distinct parse error stays quiet. Without
        // this the test could pass with no cap in place at all.
        let overflow = serde_json::from_str::<serde_json::Value>("{\"one-over-the-top\": ")
            .expect_err("probe is not valid JSON");
        assert!(
            !note_unreported_pill_parse_error(&overflow),
            "the parse budget must actually be exhausted"
        );

        // And the review diagnostic, on its own budget, is unaffected.
        assert!(
            note_unreported_pill_review_decision("flood-probe-review"),
            "a parse-failure flood must not silence the unknown-action diagnostic"
        );
    }

    #[test]
    fn an_action_vocabulary_flood_does_not_silence_the_parse_diagnostic() {
        for index in 0..super::MAX_REPORTED_PILL_REVIEW_ACTIONS {
            assert!(
                note_unreported_pill_review_decision(&format!("flood-probe-review-{index}")),
                "review probe {index} should have been reported"
            );
        }
        assert!(
            !note_unreported_pill_review_decision("flood-probe-review-overflow"),
            "the review budget must actually be exhausted"
        );

        // The other direction: the parse diagnostic, on its own budget, still
        // reports a failure it has never seen.
        let survivor = serde_json::from_str::<serde_json::Value>("{\"still-reported\": ")
            .expect_err("probe is not valid JSON");
        assert!(
            note_unreported_pill_parse_error(&survivor),
            "an action-vocabulary flood must not silence the parse diagnostic"
        );
    }

    // The doc on the unknown-action diagnostic claimed the token "cannot be user
    // text", but nothing enforced that: the value comes straight out of the
    // pill's JSON, so a mapping slip that put the transcript in `action` would
    // write the opening words of someone's speech into a log that ships with bug
    // reports. The claim has to hold by construction.
    #[test]
    fn the_unknown_action_diagnostic_never_repeats_the_token_it_was_given() {
        let canary = "the user said something private on 4f2a";
        let line = format!(r#"{{"type":"review_decision","review_id":"r1","action":"{canary}"}}"#);

        let described = describe_untrusted_token(canary);
        assert!(
            !described.contains(canary),
            "the diagnostic repeated the token: {described}"
        );
        assert!(
            !described.contains("private"),
            "the diagnostic leaked part of the token: {described}"
        );

        // End to end through the parser, not just the helper: the warning this
        // decision emits must not carry the content either.
        let warnings = warnings_from(|| {
            assert!(parse_review_decision_value(
                &serde_json::from_str(&line).expect("fixture must be valid JSON")
            )
            .is_none());
        });
        assert!(
            !warnings.is_empty(),
            "an unknown action must still be reported, got none"
        );
        for warning in &warnings {
            assert!(
                !warning.contains("private"),
                "the unknown-action diagnostic leaked the token: {warning}"
            );
        }

        // Still useful: a length and a stable hash, so the same token is
        // recognisable across lines without being readable.
        assert!(
            described.starts_with(&format!("<{} chars,", canary.chars().count())),
            "the diagnostic should still report the token's length, got {described}"
        );
        assert_eq!(
            described,
            describe_untrusted_token(canary),
            "the hash must be stable for the same token"
        );
        assert_ne!(
            described,
            describe_untrusted_token("something else entirely"),
            "different tokens must not collapse to the same description"
        );
    }

    // A payload the desktop understands but cannot act on is a different
    // failure from an unparseable line: the `*_value` parsers report it, and
    // `parse_pill_event` must not double-report it as a parse error.
    #[test]
    fn a_known_type_with_a_bad_payload_is_not_reported_as_unparseable() {
        let warnings = warnings_from(|| {
            assert_eq!(
                parse_pill_event(r#"{"type":"style_switch","direction":"sideways"}"#),
                None
            );
        });
        for warning in &warnings {
            assert!(
                !warning.contains("unparseable pill line"),
                "a readable payload must not be reported as unparseable, got {warnings:?}"
            );
        }
    }
}

#[cfg(test)]
mod pill_event_dispatch_tests {
    use super::{parse_pill_event, PillEvent, PillReviewAction};

    #[test]
    fn review_decision_containing_click_is_not_misdispatched_as_click() {
        let line = r#"{"type":"review_decision","review_id":"r1","action":"insert","text":"click here to dictate"}"#;
        assert_eq!(
            parse_pill_event(line),
            Some(PillEvent::ReviewDecision {
                review_id: "r1".to_string(),
                action: PillReviewAction::Insert,
                text: Some("click here to dictate".to_string()),
            })
        );
    }

    #[test]
    fn review_decision_containing_typed_message_is_not_misdispatched_as_typed_message() {
        let line = r#"{"type":"review_decision","review_id":"r2","action":"copy","text":"here is a typed_message from assistant"}"#;
        assert_eq!(
            parse_pill_event(line),
            Some(PillEvent::ReviewDecision {
                review_id: "r2".to_string(),
                action: PillReviewAction::Copy,
                text: Some("here is a typed_message from assistant".to_string()),
            })
        );
    }

    #[test]
    fn drops_malformed_unrelated_or_empty_lines() {
        assert_eq!(parse_pill_event(""), None);
        assert_eq!(parse_pill_event("   \n"), None);
        assert_eq!(parse_pill_event("not a json payload"), None);
        assert_eq!(parse_pill_event(r#"{"random":"field"}"#), None);
        assert_eq!(parse_pill_event(r#"{"type":"unknown_future_event"}"#), None);
    }

    #[test]
    fn dispatches_other_valid_events_by_exact_type() {
        assert_eq!(
            parse_pill_event(r#"{"type":"click"}"#),
            Some(PillEvent::Click)
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"agent_talk"}"#),
            Some(PillEvent::AgentTalk)
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"cancel_dictation"}"#),
            Some(PillEvent::CancelDictation)
        );
        assert_eq!(
            parse_pill_event(r#"{"type":"typed_message","text":"hello world"}"#),
            Some(PillEvent::TypedMessage {
                text: "hello world".to_string()
            })
        );
    }
}

#[cfg(test)]
mod control_frame_tests {
    use super::write_control_frame;
    use std::io::{self, Write};
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct Observed {
        bytes: Vec<u8>,
        writes: usize,
        flushes: usize,
    }

    enum Failure {
        AfterPrefix,
        OnDelimiter,
        OnFlush,
        Never,
    }

    struct Writer {
        observed: Arc<Mutex<Observed>>,
        failure: Failure,
        interrupted: bool,
    }

    impl Write for Writer {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let mut state = self.observed.lock().unwrap();
            state.writes += 1;
            if self.interrupted {
                self.interrupted = false;
                return Err(io::ErrorKind::Interrupted.into());
            }
            if matches!(self.failure, Failure::AfterPrefix) && !state.bytes.is_empty() {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            if matches!(self.failure, Failure::OnDelimiter) && bytes == b"\n" {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            let count = if matches!(self.failure, Failure::AfterPrefix | Failure::Never) {
                bytes.len().min(2)
            } else {
                bytes.len()
            };
            state.bytes.extend_from_slice(&bytes[..count]);
            Ok(count)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.observed.lock().unwrap().flushes += 1;
            if matches!(self.failure, Failure::OnFlush) {
                Err(io::ErrorKind::BrokenPipe.into())
            } else {
                Ok(())
            }
        }
    }

    fn writer(failure: Failure, interrupted: bool) -> (Option<Writer>, Arc<Mutex<Observed>>) {
        let observed = Arc::new(Mutex::new(Observed::default()));
        (
            Some(Writer {
                observed: observed.clone(),
                failure,
                interrupted,
            }),
            observed,
        )
    }

    #[test]
    fn failed_frames_close_the_channel_without_replaying_a_prefix() {
        for (failure, expected) in [
            (Failure::AfterPrefix, &b"ab"[..]),
            (Failure::OnDelimiter, &b"abcdef"[..]),
            (Failure::OnFlush, &b"abcdef\n"[..]),
        ] {
            let (mut output, observed) = writer(failure, false);
            assert!(write_control_frame(&mut output, "abcdef").is_err());
            assert!(output.is_none());
            let writes = observed.lock().unwrap().writes;
            assert!(write_control_frame(&mut output, "next").is_err());
            let state = observed.lock().unwrap();
            assert_eq!(state.bytes, expected);
            assert_eq!(state.writes, writes);
        }
    }

    #[test]
    fn ready_handshake_accepts_only_the_ready_type() {
        assert!(super::is_ready_message(r#"{"type":"ready"}"#));
        assert!(super::is_ready_message(r#"{"extra":true,"type":"ready"}"#));
        assert!(!super::is_ready_message(
            r#"{"type":"hover","value":"ready"}"#
        ));
        assert!(!super::is_ready_message(r#"{"message":"ready"}"#));
        assert!(!super::is_ready_message(r#"{"type":"ready""#));
    }

    #[cfg(unix)]
    #[test]
    fn ready_handshake_requires_a_complete_line_and_preserves_later_records() {
        use std::process::{Command, Stdio};
        let mut child = Command::new("sh")
            .args([
                "-c",
                r#"printf '%s\n' '{"message":"ready"}' '{"type":"ready"}' '{"type":"click"}'"#,
            ])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let pending = std::sync::Mutex::new(Some(child));
        let mut reader = super::wait_for_ready(stdout, &pending).expect("ready message");
        let mut next = String::new();
        assert!(rust_pill_shared::ipc::read_complete_line(&mut reader, &mut next).unwrap());
        assert_eq!(next, "{\"type\":\"click\"}\n");
        let mut child = pending
            .into_inner()
            .unwrap()
            .expect("the child is still here");
        assert!(child.wait().unwrap().success());

        let mut child = Command::new("sh")
            .args(["-c", r#"printf '%s' '{"type":"ready"}'"#])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let pending = std::sync::Mutex::new(Some(child));
        // An incomplete record is not readiness, and the child's own exit is
        // the reason to report: it closed the stream on its way out.
        assert!(matches!(
            super::wait_for_ready(stdout, &pending),
            Err(super::PillFailure::ExitedBeforeReady(_))
        ));
        let mut child = pending
            .into_inner()
            .unwrap()
            .expect("the child is still here");
        assert!(child.wait().unwrap().success());
    }

    #[cfg(unix)]
    #[test]
    fn a_sidecar_that_stays_alive_without_reporting_ready_times_out() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        let mut child = Command::new("sleep")
            .arg("30")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let pending = std::sync::Mutex::new(Some(child));
        let began = Instant::now();
        let failure =
            super::wait_for_ready_with_timeout(stdout, &pending, Duration::from_millis(300))
                .expect_err("a silent sidecar cannot report ready");
        assert_eq!(
            failure,
            super::PillFailure::ReadyTimeout(Duration::from_millis(300))
        );
        // The point of the deadline is that the wait is bounded, so this must
        // not have run anywhere near the child's own lifetime.
        assert!(began.elapsed() < Duration::from_secs(5));
        let mut child = pending
            .into_inner()
            .unwrap()
            .expect("the child is still here");
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(unix)]
    #[test]
    fn a_sidecar_that_exits_before_ready_reports_its_status() {
        use std::process::{Command, Stdio};
        use std::time::Duration;
        let mut child = Command::new("sh")
            .args(["-c", "exit 3"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let pending = std::sync::Mutex::new(Some(child));
        let failure = super::wait_for_ready_with_timeout(stdout, &pending, Duration::from_secs(5))
            .expect_err("an exited sidecar cannot report ready");
        match failure {
            super::PillFailure::ExitedBeforeReady(status) => {
                assert!(status.contains('3'), "status was {status}")
            }
            other => panic!("expected the exit status, got {other:?}"),
        }
        let mut child = pending
            .into_inner()
            .unwrap()
            .expect("the child is still here");
        let _ = child.wait();
    }

    #[test]
    fn interrupted_and_short_writes_complete_once_in_order() {
        let (mut output, observed) = writer(Failure::Never, true);
        write_control_frame(&mut output, "abcdef").unwrap();
        write_control_frame(&mut output, "next").unwrap();
        let state = observed.lock().unwrap();
        assert_eq!(state.bytes, b"abcdef\nnext\n");
        assert_eq!(state.flushes, 2);
        assert!(output.is_some());
    }
}

#[cfg(test)]
mod pill_publish_tests {
    // The reject branch of `publish_pill_process`, driven with real child processes.
    //
    // `tauri::test::mock_app` is `#[cfg(any(test, feature = "test"))]` at
    // tauri-2.10.3/src/lib.rs:1100, so it is not reachable from a crate that merely depends
    // on tauri -- which is why `[dev-dependencies]` in Cargo.toml enables the feature. With
    // it, an `AppHandle` that already has a managed `PillProcess` is available here without
    // the overlay binary `try_spawn_pill` would otherwise need.
    use super::{publish_pill_process, PillProcess};
    use std::process::{Child, ChildStdin, Command, Stdio};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// A child that outlives the test unless something kills it.
    ///
    /// `sleep` and `ping` directly, with no shell between: `sh -c "sleep 120"` and
    /// `cmd /C ping ...` both make the shell the child, and killing the shell leaves the
    /// grandchild running -- which on Windows would outlive the reaper below by however long
    /// the ping takes. Naming the program itself means the handle this module holds is the
    /// only process there is.
    fn idle_child() -> (Child, ChildStdin) {
        #[cfg(windows)]
        let mut command = {
            let mut c = Command::new("ping");
            c.args(["-n", "120", "127.0.0.1"]);
            c
        };
        #[cfg(not(windows))]
        let mut command = {
            let mut c = Command::new("sleep");
            c.arg("120");
            c
        };
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = command.spawn().expect("spawn an idle child");
        let stdin = child.stdin.take().expect("piped stdin");
        (child, stdin)
    }

    /// Kills the pill's child when the test ends, panic or not.
    ///
    /// `Child`'s `Drop` does not kill, so without this every run leaves a process behind for
    /// as long as it sleeps -- two minutes here -- and a failing `assert!` leaks the ones the
    /// test meant to keep alive, which are the ones that would otherwise be checked.
    pub(super) struct ReapOnDrop(pub(super) Arc<PillProcess>);

    impl Drop for ReapOnDrop {
        fn drop(&mut self) {
            // `unwrap_or_else(std::sync::PoisonError::into_inner)`, not `if let Ok`.
            //
            // The third of the three places in this module that lock `_child`, and the only
            // one that cannot poison the mutex: `kill()`'s `Result` is discarded rather than
            // unwrapped, so nothing here panics with the guard held. Recovering anyway is
            // what makes this guard reap on the panicking path, which is the path that needs
            // it -- the two sites that CAN poison are the ones this shares a lock with.
            //
            // `has_exited` is the other half of this and carries the rest: which two sites
            // can poison, and why an `expect` on the lock is never one of them.
            //
            // `kill()` itself still errors when the child already exited, which is not worth a
            // log line here.
            let mut child = self
                .0
                ._child
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = child.kill();
        }
    }

    /// A handle whose child has already exited, as a wake finds one.
    fn pill_process_with_a_dead_child() -> ReapOnDrop {
        let (mut child, stdin) = idle_child();
        let _ = child.kill();
        let _ = child.wait();
        ReapOnDrop(Arc::new(PillProcess {
            _child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            generation: std::sync::atomic::AtomicU64::new(1),
            stopped_generation: std::sync::atomic::AtomicU64::new(1),
            exited_generation: std::sync::atomic::AtomicU64::new(0),
            dispatch_gate: Mutex::new(()),
        }))
    }

    #[test]
    fn installing_a_replacement_retires_what_the_old_child_cannot_answer() {
        let _turn = crate::pill_position::take_latch();
        let pill = pill_process_with_a_dead_child();
        let declaration = crate::pill_position::declare_erase_for_test();
        assert!(crate::pill_position::outstanding_erases().contains(&declaration));

        let (child, stdin) = idle_child();
        pill.0.install_child(child, stdin);

        assert!(
            !crate::pill_position::outstanding_erases().contains(&declaration),
            "a replacement cannot answer a clear sent to the child it replaced"
        );
    }

    #[test]
    fn installing_a_child_replaces_the_generation_and_its_liveness() {
        let _turn = crate::pill_position::take_latch();
        let pill = pill_process_with_a_dead_child();
        assert!(pill.0.child_exited());
        assert!(pill.0.reader_stopped());

        let (child, stdin) = idle_child();
        let generation = pill.0.install_child(child, stdin);

        // The new generation is what a restart's reader reports against, so the
        // old reader cannot clear it, and the handle owns a live child again.
        assert_eq!(generation, super::FIRST_GENERATION + 1);
        assert_eq!(
            pill.0.generation.load(std::sync::atomic::Ordering::Acquire),
            generation,
        );
        assert!(!pill.0.child_exited());
        assert!(!pill.0.reader_stopped());
        // The pipe is the new child's, so a control record reaches it instead of
        // the closed one the dead child left behind.
        assert!(pill.0.send(r#"{"type":"idle"}"#).is_ok());
    }

    #[test]
    fn installing_over_a_running_child_stops_the_one_it_replaces() {
        let _turn = crate::pill_position::take_latch();
        let first = pill_process();
        let pid = first.0._child.lock().unwrap().id();
        let (child, stdin) = idle_child();

        first.0.install_child(child, stdin);

        // `install_child` kills the replaced child and then waits on it, so a
        // returned call means it was reaped. Asking the process table about the
        // old pid is the only check that proves the process is gone rather than
        // merely signalled, and `sysinfo` makes it portable.
        assert!(
            process_is_gone(pid),
            "the replaced child {pid} is still present"
        );
    }

    /// Whether the kernel says `pid` no longer exists.
    fn process_is_gone(pid: u32) -> bool {
        let mut system = sysinfo::System::new();
        system.refresh_processes();
        system.process(sysinfo::Pid::from_u32(pid)).is_none()
    }

    pub(super) fn pill_process() -> ReapOnDrop {
        let (child, stdin) = idle_child();
        ReapOnDrop(Arc::new(PillProcess {
            _child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            generation: std::sync::atomic::AtomicU64::new(1),
            stopped_generation: std::sync::atomic::AtomicU64::new(0),
            exited_generation: std::sync::atomic::AtomicU64::new(0),
            dispatch_gate: Mutex::new(()),
        }))
    }

    /// The managed state outlives the child, so the presence of `PillProcess`
    /// cannot be what tells a clear whether a report can still arrive. A pill that
    /// crashed before the clear would otherwise read as live forever and reject
    /// every later attempt.
    #[test]
    fn a_finished_reader_reads_as_not_running() {
        let process = pill_process();
        assert!(
            !process.0.reader_stopped(),
            "a freshly spawned pill must read as live, because its reader is draining"
        );
        process.0.stopped_generation.store(
            super::FIRST_GENERATION,
            std::sync::atomic::Ordering::Release,
        );
        assert!(
            process.0.reader_stopped(),
            "a reader that returned must read as dead, or every later clear is blocked"
        );
    }

    #[test]
    fn a_reader_from_a_replaced_generation_cannot_mark_the_new_child_dead() {
        let _turn = crate::pill_position::take_latch();
        let process = pill_process();
        process.0.stopped_generation.store(
            super::FIRST_GENERATION,
            std::sync::atomic::Ordering::Release,
        );
        let (child, stdin) = idle_child();
        process.0.install_child(child, stdin);
        assert!(
            !process.0.reader_stopped(),
            "the replacement generation has its own reader and reads as live"
        );

        let erase = crate::pill_position::declare_erase_for_test();

        // The previous reader finishing now records the generation it belonged
        // to through the same call the reader makes, and that call has to answer
        // no: the live child keeps its liveness and the erase it declared.
        assert!(
            !process.0.record_reader_stop(super::FIRST_GENERATION),
            "a retired reader must not be told it stopped the live child"
        );
        assert!(
            !process.0.reader_stopped(),
            "the live child keeps its own reader's liveness"
        );
        assert_eq!(
            crate::pill_position::outstanding_erases(),
            vec![erase],
            "a retired reader must not withdraw an erase the live child declared"
        );
    }

    #[test]
    fn a_replaced_generation_does_not_admit_events() {
        use std::sync::atomic::Ordering;
        let _turn = crate::pill_position::take_latch();
        let process = pill_process();
        let current = process
            .0
            .generation
            .load(std::sync::atomic::Ordering::Acquire);
        let ran = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

        let flag = std::sync::Arc::clone(&ran);
        assert!(
            process
                .0
                .with_admitted_event(current, move || flag.store(true, Ordering::SeqCst)),
            "the installed child's own reader dispatches its events"
        );
        assert!(ran.swap(false, Ordering::SeqCst));

        let (child, stdin) = idle_child();
        let replacement = process.0.install_child(child, stdin);

        let flag = std::sync::Arc::clone(&ran);
        assert!(
            !process
                .0
                .with_admitted_event(current, move || flag.store(true, Ordering::SeqCst)),
            "the replaced child's reader must not deliver a click the user did not make on it"
        );
        assert!(
            !ran.load(Ordering::SeqCst),
            "a refused event must not reach the window at all"
        );

        let flag = std::sync::Arc::clone(&ran);
        assert!(
            process
                .0
                .with_admitted_event(replacement, move || flag.store(true, Ordering::SeqCst)),
            "the installed child's reader still dispatches"
        );
        assert!(ran.load(Ordering::SeqCst));
    }

    #[test]
    fn a_replacement_waits_for_an_admitted_event_to_finish_dispatching() {
        let _turn = crate::pill_position::take_latch();
        let process = std::sync::Arc::new(pill_process());
        let current = process
            .0
            .generation
            .load(std::sync::atomic::Ordering::Acquire);
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();

        let reader = {
            let process = std::sync::Arc::clone(&process);
            std::thread::spawn(move || {
                process.0.with_admitted_event(current, || {
                    entered_tx.send(()).expect("the test waits for this");
                    release_rx.recv().expect("the test releases this");
                })
            })
        };
        entered_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("the admitted event starts dispatching");

        let (installed_tx, installed_rx) = std::sync::mpsc::channel();
        let installer = {
            let process = std::sync::Arc::clone(&process);
            std::thread::spawn(move || {
                let (child, stdin) = idle_child();
                let generation = process.0.install_child(child, stdin);
                installed_tx.send(generation).expect("the test reads this");
            })
        };

        assert!(
            installed_rx
                .recv_timeout(Duration::from_millis(250))
                .is_err(),
            "the replacement must wait while the admitted event is dispatching"
        );
        release_tx.send(()).expect("the reader is waiting for this");
        assert!(
            installed_rx.recv_timeout(Duration::from_secs(5)).is_ok(),
            "the replacement installs once the dispatch returns"
        );
        assert!(
            reader.join().expect("the reader thread finishes"),
            "the admitted event was dispatched rather than dropped"
        );
        installer.join().expect("the installer thread finishes");
    }

    #[test]
    fn a_replacement_that_stopped_before_the_handoff_does_not_survive_it() {
        let _turn = crate::pill_position::take_latch();
        let live = pill_process();
        assert!(
            super::replacement_survived_handoff(&live.0),
            "a live replacement survives the handoff"
        );

        let stopped_reader = pill_process();
        let generation = stopped_reader
            .0
            .generation
            .load(std::sync::atomic::Ordering::Acquire);
        assert!(stopped_reader.0.record_reader_stop(generation));
        assert!(
            !super::replacement_survived_handoff(&stopped_reader.0),
            "a replacement whose reader ended fails the handoff"
        );

        // Spawned and left unreaped, which is how an exit looks to `try_wait`
        // before anything collects it.
        let mut command = Command::new(if cfg!(windows) { "cmd" } else { "sh" });
        if cfg!(windows) {
            command.args(["/C", "exit 0"]);
        } else {
            command.args(["-c", "exit 0"]);
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut exited = command.spawn().expect("spawn a child that exits");
        let stdin = exited.stdin.take().expect("piped stdin");
        let exited_process = pill_process();
        exited_process.0.install_child(exited, stdin);
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while super::replacement_survived_handoff(&exited_process.0)
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(
            !super::replacement_survived_handoff(&exited_process.0),
            "a replacement that exited fails the handoff even with no reader"
        );
        assert!(
            !super::replacement_survived_handoff(&exited_process.0),
            "the answer stays put after the exit is collected once"
        );
        assert!(
            exited_process.0.child_exited(),
            "the exit is remembered rather than derived from a reaped child"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn levels_skip_a_full_pipe_and_restore_blocking_mode() {
        use std::io::Write;
        use std::os::fd::AsRawFd;
        use std::sync::mpsc;

        let process = pill_process();
        {
            let mut guard = process.0.stdin.lock().unwrap();
            let stdin = guard.as_mut().unwrap();
            let fd = stdin.as_raw_fd();
            let original = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            assert!(original >= 0);
            assert_eq!(
                unsafe { libc::fcntl(fd, libc::F_SETFL, original | libc::O_NONBLOCK) },
                0
            );
            let bytes = [b'x'; 4096];
            loop {
                match stdin.write(&bytes) {
                    Ok(n) => assert!(n > 0),
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(e) => panic!("filling pipe: {e}"),
                }
            }
            assert_eq!(unsafe { libc::fcntl(fd, libc::F_SETFL, original) }, 0);
        }
        // Exercise the same admission gate used by the capture callback, not
        // just the pipe operation in isolation.
        use crate::platform::recording_ownership::{start_idle_admission, RecordingOwnership};
        let ownership = Arc::new(RecordingOwnership::default());
        let window = ownership.window(99);
        let generation = ownership.reserve("owner", &window).unwrap();
        let admission = start_idle_admission(&ownership, "owner", &window, generation);
        let (entered_tx, entered_rx) = mpsc::channel();
        let (go_tx, go_rx) = mpsc::channel();
        let (tx, rx) = mpsc::channel();
        let pill = process.0.clone();
        let emitter_admission = admission.clone();
        let worker = std::thread::spawn(move || {
            emitter_admission.with_active_level_callback(|| {
                entered_tx.send(()).unwrap();
                go_rx.recv().unwrap();
                tx.send(pill.try_send_levels(r#"{"type":"levels","levels":[0.5]}"#))
                    .unwrap();
            });
        });
        entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let (stopped_tx, stopped_rx) = mpsc::channel();
        let stopping = ownership.clone();
        let stopper = std::thread::spawn(move || {
            stopped_tx
                .send(stopping.stop("owner", || (Ok(()), false)))
                .unwrap();
        });
        go_tx.send(()).unwrap();
        assert!(rx
            .recv_timeout(Duration::from_secs(2))
            .expect("level write blocked")
            .is_ok());
        stopped_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("release blocked")
            .unwrap();
        worker.join().unwrap();
        stopper.join().unwrap();
        admission.with_active_level_callback(|| panic!("retired callback ran"));
        let guard = process.0.stdin.lock().unwrap();
        let flags = unsafe { libc::fcntl(guard.as_ref().unwrap().as_raw_fd(), libc::F_GETFL) };
        assert_ne!(flags, -1);
        assert_eq!(flags & libc::O_NONBLOCK, 0);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn levels_skip_a_busy_writer_and_reject_oversized_frames() {
        let process = pill_process();
        let guard = process.0.stdin.lock().unwrap();
        assert!(process.0.try_send_levels("busy").is_ok());
        drop(guard);
        let oversized = "x".repeat(libc::PIPE_BUF);
        assert!(process.0.try_send_levels(&oversized).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn poisoned_pill_pipe_fails_closed_for_level_and_control_writes() {
        let process = pill_process();
        let pill = process.0.clone();
        assert!(std::thread::spawn(move || {
            let _guard = pill.stdin.lock().unwrap();
            panic!("simulate a failed writer");
        })
        .join()
        .is_err());
        assert!(process.0.try_send_levels("levels").is_err());
        assert!(process.0.send("control").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn levels_and_control_frames_remain_separate_lines() {
        use std::io::{BufRead, BufReader};
        let mut child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let process = ReapOnDrop(Arc::new(PillProcess {
            _child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            generation: std::sync::atomic::AtomicU64::new(1),
            stopped_generation: std::sync::atomic::AtomicU64::new(0),
            exited_generation: std::sync::atomic::AtomicU64::new(0),
            dispatch_gate: Mutex::new(()),
        }));
        let level = r#"{"type":"levels","levels":[0.5]}"#;
        let phase = r#"{"type":"phase","phase":"idle"}"#;
        process.0.try_send_levels(level).unwrap();
        process.0.send(phase).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            for _ in 0..2 {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            format!("{level}\n")
        );
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            format!("{phase}\n")
        );
        reader.join().unwrap();
    }

    /// How long to wait for a kill this test SENT to be observed. `kill()` raises a signal and
    /// the operating system reaps on its own schedule, so this is polled rather than slept
    /// through -- a fixed sleep would be racing the thing it is measuring.
    const KILLED: Duration = Duration::from_secs(10);

    /// How long to watch a child that should NOT have been killed.
    ///
    /// Not zero, and that is the subtle part. `Child::kill` raises a signal and returns
    /// immediately; the exit is observed afterwards, by `try_wait`, on the operating system's
    /// schedule. So a single observation cannot tell "no kill was sent" from "a kill was sent
    /// and has not been reaped yet" -- and the second reading is precisely the bug these
    /// assertions exist to catch, reported as a pass.
    ///
    /// So the number is no longer the evidence. `the_untouched_window_observes_a_real_kill`
    /// kills a child and asserts it becomes observable inside this same budget, in the same
    /// run, on whatever machine and operating system the suite is on. If a loaded runner
    /// cannot manage that, the control fails and the "must not be killed" assertions are not to
    /// be believed -- which is the only arrangement in which they mean anything.
    const UNTOUCHED: Duration = Duration::from_millis(250);

    /// Whether `process`'s child has exited within `budget`.
    fn has_exited(process: &PillProcess, budget: Duration) -> bool {
        // `unwrap_or_else(std::sync::PoisonError::into_inner)`, not `expect`, at each of the
        // two places that lock `_child` and can then panic inside the lock: the
        // `try_wait().expect(..)` below, and `kill().expect(..)` in the control test. The
        // third lock site, `ReapOnDrop::drop`, cannot panic and accounts for itself.
        //
        // The `expect`s in question are on `try_wait` and `kill`, NOT on the lock -- and
        // that is the whole distinction. `Mutex::lock` returning `Err` is how a poison is
        // OBSERVED, so an `expect` on the lock could never have caused one. These two can
        // only fire because of one, which is the direction that matters, and it is why both
        // recover rather than just this one.
        //
        // The cascade, since `has_exited` is never itself on an unwinding path: it is always
        // evaluated to a bool first, and only then does an `assert!` around it fire. So a
        // `try_wait` panic here poisons the lock and returns through `None`, and the caller
        // carries on to the assertion that failed. THAT unwind runs `ReapOnDrop::drop`, and a
        // lock `expect` there would be a second panic while the first is unwinding -- which
        // aborts the process, skips every remaining `Drop`, and leaves the `sleep`/`ping`
        // children this suite spawns alive for their full 120 s.
        let mut child = process
            ._child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let deadline = Instant::now() + budget;
        loop {
            if child
                .try_wait()
                .expect("try_wait on an idle child")
                .is_some()
            {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn a_second_pill_is_rejected_and_the_child_it_started_is_killed() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();

        let first = pill_process();
        assert!(
            publish_pill_process(&handle, first.0.clone()),
            "the first pill must be managed"
        );

        let second = pill_process();
        assert!(
            !publish_pill_process(&handle, second.0.clone()),
            "a second pill must be rejected"
        );

        // The point of the branch: the rejected spawn's process is not left running with
        // nothing owning it. `Child`'s `Drop` does not kill, so without the explicit kill this
        // outlives the test.
        assert!(
            has_exited(&second.0, KILLED),
            "the duplicate pill process was left running after being rejected"
        );

        // ...and the kill is scoped to the REJECTED spawn. If it were not, this would take the
        // live overlay down with it, which is the worse failure of the two.
        assert!(
            !has_exited(&first.0, UNTOUCHED),
            "the already-managed pill must not be killed by a rejected spawn"
        );
    }

    #[test]
    fn the_same_process_can_be_published_twice_and_the_second_is_still_rejected() {
        // The rejection is keyed on the TYPE, not on the value, so publishing the same
        // `Arc` twice takes the same branch -- and must not kill the pill the app is using.
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let only = pill_process();

        assert!(publish_pill_process(&handle, only.0.clone()));
        assert!(!publish_pill_process(&handle, only.0.clone()));
        assert!(!has_exited(&only.0, UNTOUCHED));
    }

    /// The positive control for `UNTOUCHED`, and the only reason the two tests above can be
    /// believed.
    ///
    /// Every "must not be killed" assertion is negative: it passes when `has_exited` returns
    /// false, and it ALSO passes when the window is simply too short for a kill to become
    /// observable. That is the same direction those tests exist to catch -- the live pill was
    /// killed and the assertion reports otherwise -- so the window, not the code under test, is
    /// what they are really measuring.
    ///
    /// This measures the window against a real kill, here, now. `KILLED` is ten seconds and
    /// `UNTOUCHED` a quarter of one, and that asymmetry is a choice rather than a constraint: if
    /// a platform needs longer, raising `UNTOUCHED` costs a fraction of a second per test,
    /// whereas a window that is too short costs a silent false pass indefinitely.
    #[test]
    fn the_untouched_window_observes_a_real_kill() {
        let reaped = pill_process();
        {
            let mut child = reaped
                .0
                ._child
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            child.kill().expect("kill the control child");
        }
        assert!(
            has_exited(&reaped.0, UNTOUCHED),
            "a killed child did not become observable within UNTOUCHED ({UNTOUCHED:?}), so a \
             'the pill must not be killed' assertion cannot tell an untouched child from a \
             slow one"
        );
    }
}

#[cfg(test)]
#[cfg(unix)]
mod pill_startup_tests {
    // The startup state, driven with a real child process on the other end of
    // the pipe. `cat` echoes every record it reads, which is what makes the
    // delivery order observable instead of asserted from the outside.
    use super::{PillFailure, PillMessageKind, PillPhase, PillProcess, PillStartup, Routed};
    use std::io::BufRead;
    use std::process::{Command, Stdio};
    use std::sync::atomic::AtomicU64;
    use std::sync::{Arc, Mutex};
    use tauri::Manager;

    /// A managed pill whose stdin reaches an echoing child.
    fn echo_process() -> (Arc<PillProcess>, impl BufRead) {
        let mut child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn the echo child");
        let echo = std::io::BufReader::new(child.stdout.take().expect("piped stdout"));
        let stdin = child.stdin.take().expect("piped stdin");
        let process = Arc::new(PillProcess {
            _child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            generation: AtomicU64::new(1),
            stopped_generation: AtomicU64::new(0),
            exited_generation: AtomicU64::new(0),
            dispatch_gate: std::sync::Mutex::new(()),
        });
        (process, echo)
    }

    /// Kills the echo child when the test ends, panic or not, so a failed
    /// assertion does not leave a process behind for the rest of the suite.
    struct ReapOnDrop(Arc<PillProcess>);

    impl Drop for ReapOnDrop {
        fn drop(&mut self) {
            let mut child = self
                .0
                ._child
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn read_line(echo: &mut impl BufRead) -> String {
        let mut line = String::new();
        echo.read_line(&mut line).expect("read an echoed record");
        line
    }

    #[test]
    fn messages_are_held_while_starting_and_delivered_in_order() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());
        let (process, mut echo) = echo_process();
        let _reap = ReapOnDrop(process.clone());

        assert_eq!(
            startup.deliver(&handle, "first", PillMessageKind::Control),
            Routed::Queued
        );
        assert_eq!(
            startup.deliver(&handle, "second", PillMessageKind::Control),
            Routed::Queued
        );
        assert_eq!(startup.phase(), PillPhase::Starting);

        handle.manage(process);
        startup.settle_ready(&handle);

        assert_eq!(startup.phase(), PillPhase::Ready);
        assert_eq!(read_line(&mut echo), "first\n");
        assert_eq!(read_line(&mut echo), "second\n");
    }

    #[test]
    fn a_message_sent_after_readiness_is_delivered_directly() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());
        let (process, mut echo) = echo_process();
        let _reap = ReapOnDrop(process.clone());

        handle.manage(process);
        startup.settle_ready(&handle);

        assert_eq!(
            startup.deliver(&handle, "live", PillMessageKind::Control),
            Routed::Delivered
        );
        assert_eq!(read_line(&mut echo), "live\n");
    }

    #[test]
    fn a_failed_startup_drops_the_queue_and_reports_no_pill() {
        // Settling as unavailable withdraws every erase declaration, so
        // this test must hold the process-wide latch turn.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        assert_eq!(
            startup.deliver(&handle, "held", PillMessageKind::Control),
            Routed::Queued
        );
        startup.settle_unavailable(PillFailure::BinaryMissing);

        assert_eq!(
            startup.phase(),
            PillPhase::Unavailable(PillFailure::BinaryMissing)
        );
        // The pill is gone, so later messages report that rather than queueing
        // for a process that will never exist.
        assert_eq!(
            startup.deliver(&handle, "late", PillMessageKind::Control),
            Routed::NoPill
        );
    }
}

#[cfg(test)]
mod pill_startup_state_tests {
    // The parts of the startup state that need no child process, so they run
    // on every platform the app ships.
    use super::{
        queued_erase_declaration, resume_state_for, PillFailure, PillMessageKind, PillPhase,
        PillResumeState, PillStartup, Routed,
    };
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use tauri::Manager;

    #[test]
    fn waiting_for_a_startup_that_never_settles_returns_starting() {
        let startup = PillStartup::new();
        let began = Instant::now();
        assert_eq!(startup.wait(Duration::from_millis(50)), PillPhase::Starting);
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_settled_startup_returns_without_waiting_for_the_timeout() {
        // Settling as unavailable withdraws every erase declaration, so
        // this test must hold the process-wide latch turn.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());
        startup.settle_unavailable(PillFailure::ReadyTimeout(Duration::from_secs(30)));

        let began = Instant::now();
        assert_eq!(
            startup.wait(Duration::from_secs(30)),
            PillPhase::Unavailable(PillFailure::ReadyTimeout(Duration::from_secs(30)))
        );
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn only_a_ready_pill_moves_back_to_starting_for_a_restart() {
        let startup = PillStartup::new();
        assert!(
            !startup.begin_restart(),
            "a startup that is still running must not be restarted",
        );

        startup.settle_ready(&tauri::test::mock_app().handle().clone());
        assert!(startup.begin_restart());
        assert_eq!(startup.phase(), PillPhase::Starting);
        assert!(
            !startup.begin_restart(),
            "a second restart must not start while the first is running",
        );
    }

    #[test]
    fn an_unavailable_pill_is_never_retried_by_a_resume() {
        // `native-pill-startup-never-blocks-setup` settled this launch's surface
        // as the composer, and the renderer cached that answer.
        let _turn = crate::pill_position::take_latch();
        let startup = PillStartup::new();
        startup.settle_unavailable(PillFailure::BinaryMissing);
        assert!(!startup.begin_restart());
        assert_eq!(
            startup.phase(),
            PillPhase::Unavailable(PillFailure::BinaryMissing)
        );
    }

    #[test]
    fn a_launch_with_no_managed_pill_has_nothing_to_restart() {
        assert_eq!(
            resume_state_for(None, false, true, true),
            PillResumeState::NoPill,
        );
    }

    #[test]
    fn a_running_child_is_left_alone_and_a_dead_one_is_replaced() {
        assert_eq!(
            resume_state_for(Some(PillPhase::Ready), true, false, false),
            PillResumeState::Running,
        );
        assert_eq!(
            resume_state_for(Some(PillPhase::Ready), true, false, true),
            PillResumeState::Stopped,
        );
        // A reader that returned means the pipe is closed and no report can
        // arrive, so the child is replaced even before its exit is reaped.
        assert_eq!(
            resume_state_for(Some(PillPhase::Ready), true, true, false),
            PillResumeState::Stopped,
        );
        assert_eq!(
            resume_state_for(Some(PillPhase::Ready), true, true, true),
            PillResumeState::Stopped,
        );
    }

    #[test]
    fn a_startup_still_in_flight_is_not_restarted_by_a_resume() {
        assert_eq!(
            resume_state_for(Some(PillPhase::Starting), true, false, false),
            PillResumeState::Running,
        );
    }

    /// The decision reads the reader's answer, so a resume against a live pill
    /// must leave it alone. The arm tests above take hand-written booleans and
    /// cannot see a call site that passes the flag inverted.
    #[test]
    fn a_resume_against_a_live_pill_leaves_it_running() {
        use super::pill_publish_tests::pill_process;

        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        startup.settle_ready(&handle);
        handle.manage(startup);
        let pill = pill_process();
        handle.manage(pill.0.clone());

        assert_eq!(
            super::pill_state_after_resume(&handle),
            super::PillResumeState::Running,
        );
    }

    #[test]
    fn the_queue_is_bounded() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        for index in 0..(super::MAX_QUEUED_PILL_MESSAGES + 10) {
            assert_eq!(
                startup.deliver(&handle, &format!("frame {index}"), PillMessageKind::Levels),
                Routed::Queued
            );
        }
        // The frames that did not fit were dropped, not queued, so the queue is
        // exactly at its cap.
        assert_eq!(startup.lock().queued.len(), super::MAX_QUEUED_PILL_MESSAGES);
    }

    #[test]
    fn a_control_message_evicts_a_queued_level_when_the_queue_is_full() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        for index in 0..super::MAX_QUEUED_PILL_MESSAGES {
            assert_eq!(
                startup.deliver(&handle, &format!("frame {index}"), PillMessageKind::Levels),
                Routed::Queued
            );
        }
        // A dropped level is one skipped frame, but a dropped phase leaves the
        // pill rendering the previous one and a dropped forget or reset closes
        // the saved-position latch for the rest of the launch. The control
        // frame is kept and the oldest level goes instead.
        assert_eq!(
            startup.deliver(
                &handle,
                r#"{"type":"forget_position","ack":7}"#,
                PillMessageKind::Control
            ),
            Routed::Queued
        );
        let inner = startup.lock();
        assert_eq!(inner.queued.len(), super::MAX_QUEUED_PILL_MESSAGES);
        assert_eq!(
            inner.queued.last().map(|(message, _)| message.as_str()),
            Some(r#"{"type":"forget_position","ack":7}"#)
        );
        assert!(
            inner.queued.iter().all(|(message, _)| message != "frame 0"),
            "the oldest level must be the frame that makes room"
        );
    }

    #[test]
    fn an_assistant_snapshot_sent_during_startup_is_queued() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        // Setup returns before the pill reports ready, so a snapshot that
        // arrived in that window must survive rather than be rejected for a
        // handle that does not exist yet.
        let snapshot = r#"{"type":"assistant_state","state":"thinking"}"#;
        assert_eq!(super::notify_assistant_state(&handle, snapshot), Ok(()));
        let inner = startup.lock();
        assert_eq!(
            inner
                .queued
                .last()
                .map(|(message, kind)| (message.as_str(), *kind)),
            Some((snapshot, super::PillMessageKind::Snapshot))
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_unpublished_child_is_killed_at_exit() {
        let startup = PillStartup::new();
        let child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn a stand-in child");
        let pid = child.id();
        assert!(startup.install_pending_child(child));

        // A pill wedged before it reads stdin ends on nothing but a signal, and
        // no handle is published while it starts, so the shared slot is the only
        // way the exit path can reach it.
        startup.kill_pending_child();
        assert!(
            startup.lock_pending().is_none(),
            "the slot is taken once the child is stopped"
        );
        assert!(!process_exists(pid), "the pending child was not stopped");
    }

    #[cfg(unix)]
    #[test]
    fn a_child_that_appears_after_the_exit_starts_is_stopped() {
        let startup = PillStartup::new();
        startup.kill_pending_child();
        let child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn a stand-in child");
        let pid = child.id();

        // The exit can land before the spawn finishes, and a child installed
        // after it would otherwise be waited on by a thread that is going away.
        assert!(!startup.install_pending_child(child));
        assert!(startup.lock_pending().is_none());
        assert!(!process_exists(pid), "the late child was not stopped");
    }

    /// Whether a pid is still a live process, so a kill can be observed.
    #[cfg(unix)]
    fn process_exists(pid: u32) -> bool {
        // SAFETY: `kill` with signal 0 only reports whether the pid exists.
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }

    #[test]
    fn a_later_snapshot_replaces_the_queued_one() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        assert_eq!(
            super::notify_assistant_state(&handle, r#"{"type":"assistant_state","text":"a"}"#),
            Ok(())
        );
        assert_eq!(
            super::notify_assistant_state(&handle, r#"{"type":"assistant_state","text":"b"}"#),
            Ok(())
        );
        let inner = startup.lock();
        assert_eq!(inner.queued.len(), 1, "only the latest snapshot waits");
        assert_eq!(
            inner.queued.first().map(|(message, _)| message.as_str()),
            Some(r#"{"type":"assistant_state","text":"b"}"#)
        );
    }

    #[test]
    fn a_stream_of_snapshots_does_not_crowd_out_queued_controls() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        // A phase change and a permission snapshot are state the pill cannot
        // recover on its own, and streaming text can send far more snapshots
        // than the queue has slots.
        assert_eq!(
            startup.deliver(
                &handle,
                r#"{"type":"phase","phase":"recording","seq":1}"#,
                super::PillMessageKind::Control
            ),
            super::Routed::Queued
        );
        for index in 0..(super::MAX_QUEUED_PILL_MESSAGES + 64) {
            assert_eq!(
                super::notify_assistant_state(
                    &handle,
                    &format!(r#"{{"type":"assistant_state","text":"{index}"}}"#)
                ),
                Ok(())
            );
        }
        let inner = startup.lock();
        assert!(
            inner
                .queued
                .iter()
                .any(|(message, _)| message == r#"{"type":"phase","phase":"recording","seq":1}"#),
            "the phase change must survive the snapshot stream"
        );
        assert_eq!(
            inner
                .queued
                .iter()
                .filter(|(_, kind)| *kind == super::PillMessageKind::Snapshot)
                .count(),
            1,
            "the snapshot stream collapses to the newest frame"
        );
    }

    #[test]
    fn an_outcome_is_refused_while_the_pill_starts() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        // The caller has the app window behind it and shows the outcome there
        // when this fails, so returning `Ok` would strand the outcome behind a
        // pill that may never report ready.
        assert_eq!(
            super::deliver_outcome(&handle, r#"{"type":"toast","message":"done"}"#),
            Err("the pill is still starting".to_string())
        );
        assert!(startup.lock().queued.is_empty());
    }

    #[test]
    fn a_stage_text_does_not_erase_a_queued_snapshot() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        // The same entry point carries assistant state and the transient
        // records beside it, so only the state may be treated as replaceable.
        assert_eq!(
            super::notify_assistant_state(&handle, r#"{"type":"assistant_state","active":true}"#),
            Ok(())
        );
        assert_eq!(
            super::notify_assistant_state(&handle, r#"{"type":"stage_text","text":"Saved"}"#),
            Ok(())
        );
        let inner = startup.lock();
        assert_eq!(
            inner
                .queued
                .iter()
                .map(|(message, _)| message.as_str())
                .collect::<Vec<_>>(),
            vec![
                r#"{"type":"assistant_state","active":true}"#,
                r#"{"type":"stage_text","text":"Saved"}"#,
            ]
        );
    }

    #[test]
    fn an_assistant_snapshot_with_no_pill_is_refused() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();

        // No startup state and no pill: the caller's other surface is the only
        // place the snapshot can appear, so the failure has to reach it.
        assert_eq!(
            super::notify_assistant_state(&handle, r#"{"type":"assistant_state"}"#),
            Err("no managed pill process to notify".to_string())
        );
    }

    #[test]
    fn a_control_message_is_rejected_only_when_no_level_is_left_to_evict() {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        for index in 0..super::MAX_QUEUED_PILL_MESSAGES {
            assert_eq!(
                startup.deliver(&handle, &format!("frame {index}"), PillMessageKind::Control),
                Routed::Queued
            );
        }
        // Nothing replaceable is left, so the caller has to be told its frame
        // did not go: a silent drop would leave its declaration outstanding.
        assert!(matches!(
            startup.deliver(&handle, "one more", PillMessageKind::Control),
            Routed::Failed(_)
        ));
        assert_eq!(startup.lock().queued.len(), super::MAX_QUEUED_PILL_MESSAGES);
    }

    #[test]
    fn a_missing_binary_publishes_its_own_reason() {
        // Settling as unavailable withdraws every erase declaration, so
        // this test must hold the process-wide latch turn.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();

        super::report_pill_unavailable(&handle, PillFailure::BinaryMissing);

        assert_eq!(
            super::wait_for_pill_phase(&handle, Duration::from_secs(1)),
            Some(PillPhase::Unavailable(PillFailure::BinaryMissing))
        );
    }

    #[test]
    fn a_starting_pill_counts_as_running() {
        // Settling as unavailable withdraws every erase declaration, so
        // this test must hold the process-wide latch turn.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = Arc::new(PillStartup::new());
        handle.manage(startup.clone());

        assert!(super::pill_is_running(&handle));
        startup.settle_unavailable(PillFailure::BinaryMissing);
        assert!(!super::pill_is_running(&handle));
    }

    #[test]
    fn a_missing_sidecar_reports_the_spawn_failure() {
        let failure = super::spawn_pill_child(
            std::path::Path::new("/nonexistent/mausvoice-pill-for-test"),
            None,
        )
        .expect_err("a path that does not exist cannot be spawned");
        assert!(
            matches!(failure, PillFailure::SpawnFailed(_)),
            "{failure:?}"
        );
    }

    #[test]
    fn failure_stages_name_the_part_that_failed() {
        assert_eq!(
            super::failure_stage(&PillFailure::BinaryMissing),
            "native-pill-spawn"
        );
        assert_eq!(
            super::failure_stage(&PillFailure::SpawnFailed("denied".to_string())),
            "native-pill-spawn"
        );
        assert_eq!(
            super::failure_stage(&PillFailure::ReadyTimeout(Duration::from_secs(30))),
            "native-pill-ready"
        );
        assert_eq!(
            super::failure_stage(&PillFailure::ExitedBeforeReady(
                "exit status: 1".to_string()
            )),
            "native-pill-ready"
        );
    }

    #[test]
    fn every_failure_explains_itself() {
        let failures = [
            PillFailure::BinaryMissing,
            PillFailure::SpawnFailed("denied".to_string()),
            PillFailure::MissingPipe("stdin"),
            PillFailure::ExitedBeforeReady("exit status: 1".to_string()),
            PillFailure::ReadyTimeout(Duration::from_secs(30)),
            PillFailure::ReaderEnded,
            PillFailure::AlreadyManaged,
        ];
        for failure in failures {
            let message = failure.to_string();
            assert!(!message.is_empty(), "{failure:?} has no message");
            // The message reaches a user-facing log line, so it says what
            // failed rather than naming the variant.
            assert!(
                !message.contains("PillFailure"),
                "{failure:?} leaked the type name: {message}"
            );
        }
    }
    /// A mock app with a declared erase and a startup that has not settled, the
    /// state a queued clear leaves behind. The caller keeps the latch turn.
    fn declared_startup(
        app: &tauri::App<tauri::test::MockRuntime>,
    ) -> (tauri::AppHandle<tauri::test::MockRuntime>, PillStartup, u64) {
        let handle = app.handle().clone();
        let declaration = crate::pill_position::declare_erase_for_test();
        (handle, PillStartup::new(), declaration)
    }

    /// Queue a forget for `declaration`, asserting it was held rather than
    /// delivered.
    fn queue_forget(
        startup: &PillStartup,
        handle: &tauri::AppHandle<tauri::test::MockRuntime>,
        declaration: u64,
    ) {
        assert_eq!(
            startup.deliver(
                handle,
                &format!(r#"{{"type":"forget_position","ack":{declaration}}}"#),
                PillMessageKind::Control,
            ),
            Routed::Queued
        );
    }

    #[test]
    fn a_queued_forget_with_no_managed_pill_withdraws_its_declaration() {
        // The drain is the last place a queued clear can be lost: the caller was
        // already told the frame is on its way, so nothing else withdraws the
        // declaration and the latch would stay closed for the launch.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let (handle, startup, declaration) = declared_startup(&app);

        assert!(crate::pill_position::outstanding_erases().contains(&declaration));
        queue_forget(&startup, &handle, declaration);

        startup.settle_ready(&handle);

        assert!(
            !crate::pill_position::outstanding_erases().contains(&declaration),
            "a queued forget that never reached the pill must withdraw its declaration"
        );
    }

    #[test]
    fn a_queued_frame_without_an_ack_leaves_the_declaration_alone() {
        // The withdrawal is keyed on the frame's `ack`, so a dropped level frame
        // must not take an unrelated clear's declaration with it.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = PillStartup::new();
        let declaration = crate::pill_position::declare_erase_for_test();

        assert_eq!(
            startup.deliver(
                &handle,
                r#"{"type":"levels","levels":[0.2]}"#,
                PillMessageKind::Levels,
            ),
            Routed::Queued
        );
        assert_eq!(
            queued_erase_declaration(r#"{"type":"levels","levels":[]}"#),
            None
        );

        startup.settle_ready(&handle);

        assert!(
            crate::pill_position::outstanding_erases().contains(&declaration),
            "a frame with no ack withdrew a declaration it does not own"
        );
    }

    // Spawns `cat`, which is not present on every platform the app ships.
    #[cfg(unix)]
    fn pill_without_writer(reader_running: bool) -> Arc<super::PillProcess> {
        let child = std::process::Command::new("cat")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn the child the drain writes to");
        Arc::new(super::PillProcess {
            _child: std::sync::Mutex::new(child),
            // No writer, so the drain's write fails the way a broken pipe does.
            stdin: std::sync::Mutex::new(None),
            generation: std::sync::atomic::AtomicU64::new(1),
            stopped_generation: std::sync::atomic::AtomicU64::new(if reader_running {
                0
            } else {
                1
            }),
            exited_generation: std::sync::atomic::AtomicU64::new(0),
            dispatch_gate: std::sync::Mutex::new(()),
        })
    }

    // Spawns `cat`, which is not present on every platform the app ships.
    #[cfg(unix)]
    fn pill_with_stdin(reader_running: bool) -> Arc<super::PillProcess> {
        let mut child = std::process::Command::new("cat")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn the child the direct write goes to");
        let stdin = child.stdin.take().expect("piped stdin");
        Arc::new(super::PillProcess {
            _child: std::sync::Mutex::new(child),
            stdin: std::sync::Mutex::new(Some(stdin)),
            generation: std::sync::atomic::AtomicU64::new(1),
            stopped_generation: std::sync::atomic::AtomicU64::new(if reader_running {
                0
            } else {
                1
            }),
            exited_generation: std::sync::atomic::AtomicU64::new(0),
            dispatch_gate: std::sync::Mutex::new(()),
        })
    }

    #[cfg(unix)]
    fn reap(process: &Arc<super::PillProcess>) {
        let mut child = process
            ._child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _ = child.kill();
        let _ = child.wait();
    }

    // Spawns `cat`, which is not present on every platform the app ships.
    #[cfg(unix)]
    #[test]
    fn a_direct_clear_after_the_reader_stopped_withdraws_its_declaration() {
        // The write succeeds because the child still holds its end of the pipe,
        // but no report can ever answer the clear. Left declared, the latch
        // would drop every later position save for the rest of the launch.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = PillStartup::new();
        startup.settle_ready(&handle);
        let process = pill_with_stdin(false);
        handle.manage(process.clone());
        let declaration = crate::pill_position::declare_erase_for_test();

        assert_eq!(
            startup.deliver(
                &handle,
                &format!(r#"{{"type":"forget_position","ack":{declaration}}}"#),
                PillMessageKind::Control,
            ),
            Routed::Delivered
        );
        assert!(
            !crate::pill_position::outstanding_erases().contains(&declaration),
            "a clear no reader can answer must withdraw its declaration"
        );
        reap(&process);
    }

    // Spawns `cat`, which is not present on every platform the app ships.
    #[cfg(unix)]
    #[test]
    fn a_direct_clear_with_a_live_reader_keeps_its_declaration() {
        // The pill may already have a report buffered that describes the row the
        // clear deleted, and the latch is what stops that report putting it back.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let startup = PillStartup::new();
        startup.settle_ready(&handle);
        let process = pill_with_stdin(true);
        handle.manage(process.clone());
        let declaration = crate::pill_position::declare_erase_for_test();

        assert_eq!(
            startup.deliver(
                &handle,
                &format!(r#"{{"type":"forget_position","ack":{declaration}}}"#),
                PillMessageKind::Control,
            ),
            Routed::Delivered
        );
        assert!(
            crate::pill_position::outstanding_erases().contains(&declaration),
            "a clear a live reader can still answer keeps its declaration"
        );
        reap(&process);
    }

    // Spawns `cat`, which is not present on every platform the app ships.
    #[cfg(unix)]
    #[test]
    fn a_queued_forget_the_managed_pill_missed_keeps_its_declaration() {
        // The pill is still the managed process, so it may already have a
        // saved-position report on its stdout that describes the row the clear
        // deleted. Withdrawing the declaration here is how that report put the
        // row back, so the drain leaves it for the pill's answer or the
        // reader's exit.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let (handle, startup, declaration) = declared_startup(&app);
        let process = pill_without_writer(true);

        queue_forget(&startup, &handle, declaration);
        handle.manage(process.clone());

        startup.settle_ready(&handle);

        assert!(
            crate::pill_position::outstanding_erases().contains(&declaration),
            "a clear the running pill never received lost its latch protection"
        );
        reap(&process);
    }

    // Spawns `cat`, which is not present on every platform the app ships.
    #[cfg(unix)]
    #[test]
    fn a_queued_forget_a_stopped_reader_cannot_answer_withdraws_its_declaration() {
        // The reader withdrew every declaration when it stopped, which was
        // before this one was made, so nothing else can withdraw it. Leaving it
        // declared would discard every later position save for the launch.
        let _turn = crate::pill_position::take_latch();
        let app = tauri::test::mock_app();
        let (handle, startup, declaration) = declared_startup(&app);
        let process = pill_without_writer(false);

        queue_forget(&startup, &handle, declaration);
        handle.manage(process.clone());

        startup.settle_ready(&handle);

        assert!(
            !crate::pill_position::outstanding_erases().contains(&declaration),
            "a clear no reader can answer must withdraw its declaration"
        );
        reap(&process);
    }
}

#[cfg(test)]
mod pill_lifecycle_tests {
    // The acknowledgement design in `pill_position` is sound only because a
    // pill process belongs to exactly one desktop process: its reports arrive
    // on that child's stdout, and a child cannot answer after the desktop that
    // owns the pipe has exited. Retirement in isolation does not prove that, so
    // these tests drive the real launch abstraction with a real child and pin
    // the coupling by behaviour: the child is a direct child of this process,
    // both protocol channels are pipes this process holds, and closing the
    // desktop's stdin ends the child. A future change that detaches the pill or
    // adopts a child across processes fails here before a stale `ack` can
    // retire a declaration the pill never applied.

    #[cfg(unix)]
    fn write_stand_in_pill(body: &str) -> std::path::PathBuf {
        use std::io::Write as _;
        use std::os::unix::fs::PermissionsExt;
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "mausvoice-pill-lifecycle-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        ));
        // `create_new` refuses a path that already exists, so a link planted at
        // the predictable name is never followed and its target is never written.
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .expect("create the pill stand-in script");
        file.write_all(format!("#!/bin/sh\n{body}\n").as_bytes())
            .expect("write the pill stand-in script");
        file.sync_all().expect("flush the pill stand-in script");
        file.set_permissions(std::fs::Permissions::from_mode(0o755))
            .expect("make the pill stand-in script executable");
        path
    }

    /// A concurrent test can hold a writable handle on a script through a
    /// forked child for a few microseconds, and the kernel rejects `execve`
    /// with `ETXTBSY` until that handle closes. Retry the spawn, which is what
    /// the Linux execve man page recommends for that errno.
    #[cfg(unix)]
    fn spawn_stand_in_pill(
        script: &std::path::Path,
    ) -> Result<
        (
            std::process::Child,
            std::process::ChildStdin,
            std::process::ChildStdout,
        ),
        super::PillFailure,
    > {
        for _ in 0..50 {
            match super::spawn_pill_child(script, None) {
                Err(super::PillFailure::SpawnFailed(message))
                    if message.ends_with("(os error 26)") =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                result => return result,
            }
        }
        super::spawn_pill_child(script, None)
    }

    /// The stand-in pill, its script and its child, cleaned up on every path.
    ///
    /// A failing assertion unwinds, so a plain `remove_file` at the end of a
    /// test never runs and the child outlives the test run. This guard kills and
    /// reaps the child and removes the script from `Drop`.
    #[cfg(unix)]
    struct StandInPill {
        script: std::path::PathBuf,
        child: std::process::Child,
        stdin: Option<std::process::ChildStdin>,
        stdout: Option<std::process::ChildStdout>,
    }

    #[cfg(unix)]
    impl StandInPill {
        fn start(body: &str) -> Self {
            let script = write_stand_in_pill(body);
            let (child, stdin, stdout) =
                spawn_stand_in_pill(&script).expect("spawn the stand-in pill");
            Self {
                script,
                child,
                stdin: Some(stdin),
                stdout: Some(stdout),
            }
        }

        fn stdin(&mut self) -> &mut std::process::ChildStdin {
            self.stdin.as_mut().expect("the stand-in pill stdin")
        }

        fn take_stdout(&mut self) -> std::process::ChildStdout {
            self.stdout.take().expect("the stand-in pill stdout")
        }

        fn pid(&self) -> u32 {
            self.child.id()
        }

        /// Wait for the exit status, and kill the child when it outlives the
        /// deadline instead of hanging the test job on a pipe that never closes.
        fn wait_with_deadline(
            &mut self,
            timeout: std::time::Duration,
        ) -> std::io::Result<std::process::ExitStatus> {
            let deadline = std::time::Instant::now() + timeout;
            loop {
                if let Some(status) = self.child.try_wait()? {
                    return Ok(status);
                }
                if std::time::Instant::now() >= deadline {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "the stand-in pill did not exit",
                    ));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    }

    #[cfg(unix)]
    impl Drop for StandInPill {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_file(&self.script);
        }
    }

    /// Read one line, and give up when the pipe stays silent. A regression that
    /// stops the child from answering would otherwise block the read forever.
    #[cfg(unix)]
    fn read_line_with_deadline(
        stdout: std::process::ChildStdout,
        timeout: std::time::Duration,
    ) -> std::io::Result<String> {
        use std::io::BufRead;
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(stdout);
            let mut line = String::default();
            let result = reader.read_line(&mut line).map(|_| line);
            let _ = sender.send(result);
        });
        receiver.recv_timeout(timeout).map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "the stand-in pill did not answer",
            )
        })?
    }

    #[cfg(unix)]
    #[test]
    fn the_desktop_owns_both_pill_channels_and_closing_stdin_ends_the_child() {
        use std::io::Write;

        // `cat` echoes each line it reads and exits when its stdin reaches EOF,
        // which is the same rule a pill follows on its line protocol.
        let mut pill = StandInPill::start("exec cat");
        let stdout = pill.take_stdout();

        // Both directions travel the pipes this process holds. A frame written
        // on stdin is echoed on stdout, so neither channel is the terminal or
        // an inherited descriptor.
        pill.stdin().write_all(b"{\"type\":\"ready\"}\n").unwrap();
        pill.stdin().flush().unwrap();
        let line = read_line_with_deadline(stdout, std::time::Duration::from_secs(10))
            .expect("the stand-in pill answers on its stdout pipe");
        assert_eq!(line, "{\"type\":\"ready\"}\n");

        // Closing the desktop's write end is what parent termination does to
        // the pipe. A child whose only stdin was this pipe sees EOF and exits.
        // A leaked duplicate handle or a detached process would keep it alive,
        // and that is the state in which a stale acknowledgement could outlive
        // the session that minted its ids.
        drop(pill.stdin.take());
        let status = pill
            .wait_with_deadline(std::time::Duration::from_secs(10))
            .expect("reap the stand-in pill");
        assert!(status.success(), "the child must end on EOF, got {status}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_pill_is_a_direct_child_of_this_process_not_a_detached_one() {
        // A pill re-parented to init, or backgrounded inside a shell, could
        // outlive the desktop that launched it and answer a later session's
        // reports with a stale acknowledgement. The parent id is the
        // falsifiable proof that the launched process is owned by this one.
        let mut pill = StandInPill::start("exec cat");

        let stat = std::fs::read_to_string(format!("/proc/{}/stat", pill.pid()))
            .expect("read the child's process status");
        // Field 4 is the parent pid. The comm field (2) may contain spaces and
        // parentheses, so count the fields after the last ')'.
        let after_comm = &stat[stat.rfind(')').expect("closed comm field") + 1..];
        let ppid: u32 = after_comm
            .split_whitespace()
            .nth(1)
            .expect("the parent pid field")
            .parse()
            .expect("a numeric parent pid");
        assert_eq!(
            ppid,
            std::process::id(),
            "the pill must be a direct child of the desktop that launched it"
        );

        drop(pill.stdin.take());
        drop(pill.stdout.take());
        pill.wait_with_deadline(std::time::Duration::from_secs(10))
            .expect("reap the stand-in pill");
    }
}
