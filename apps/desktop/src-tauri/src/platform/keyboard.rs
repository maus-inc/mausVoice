use crate::domain::{
    KeyboardListenerHealthPayload, KeysHeldPayload, EVT_KEYBOARD_LISTENER_HEALTH, EVT_KEYS_HELD,
};
use rdev::{Event, EventType, Key as RdevKey};
use std::collections::HashSet;
use std::env;
use std::io::{BufRead, BufReader, BufWriter, ErrorKind, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};

use crate::system::dispatch_health::{self, Cause, Surface};

use serde::{Deserialize, Serialize};
use strum::IntoEnumIterator;

static MAUSVOICE_KEYBOARD_PORT: &str = "MAUSVOICE_KEYBOARD_PORT";

/// Helper to acquire a mutex lock, always returning a guard by recovering from poison errors.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(target_os = "linux")]
pub use super::linux::keyboard::run_listener_process;
#[cfg(target_os = "macos")]
pub use super::macos::keyboard::run_listener_process;
#[cfg(target_os = "windows")]
pub use super::windows::keyboard::run_listener_process;

type PressedKeys = Arc<Mutex<HashSet<String>>>;

struct KeyEventEmitter {
    app: AppHandle,
    pressed_keys: PressedKeys,
}
impl KeyEventEmitter {
    fn new(app: &AppHandle) -> Self {
        Self {
            app: app.clone(),
            pressed_keys: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    fn handle_event(&self, event: &Event) {
        if debug_keys_enabled() {
            log::debug!("event: {:?}", event.event_type);
        }

        match event.event_type {
            EventType::KeyPress(key) => {
                self.update_pressed_keys(key, true);
            }
            EventType::KeyRelease(key) => {
                self.update_pressed_keys(key, false);
            }
            _ => {}
        }
    }

    fn update_pressed_keys(&self, key: RdevKey, is_pressed: bool) {
        let key_label = key_to_label(key);
        let mut guard = lock(&self.pressed_keys);

        let changed = if is_pressed {
            guard.insert(key_label.clone())
        } else {
            guard.remove(&key_label)
        };

        if changed {
            let mut snapshot: Vec<String> = guard.iter().cloned().collect();
            snapshot.sort_unstable();
            drop(guard);
            self.emit(keys_payload(snapshot));
        }
    }

    fn reset(&self) {
        let mut guard = lock(&self.pressed_keys);
        guard.clear();
        drop(guard);
        self.emit(keys_payload(Vec::new()));
    }

    fn emit(&self, payload: KeysHeldPayload) {
        // Scope the broadcast to the main window only. The composer popout is a
        // separate webview that loads the same SPA; if it received `keys_held`
        // it would run its own dictation/style-switch pipeline in parallel with
        // the main window, producing duplicate dictation. The main window is
        // the only surface that owns dictation input. A raw label string is the
        // canonical `EventTarget::Window` form (see `emit_to("main", ...)`).
        match self.app.emit_to("main", EVT_KEYS_HELD, payload) {
            Ok(()) => dispatch_health::note_success(Surface::EventEmit),
            Err(err) => dispatch_health::note_failure(Surface::EventEmit, Cause::Dispatch, err),
        }
    }
}

struct ListenerHandle {
    join_handle: JoinHandle<()>,
    running: Arc<AtomicBool>,
    emitter: Arc<KeyEventEmitter>,
}

fn listener_state() -> &'static Mutex<Option<ListenerHandle>> {
    static STATE: OnceLock<Mutex<Option<ListenerHandle>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

/// Observed health of the keyboard listener, grounded in the child's actual grab/listen
/// outcome rather than in OS permission state. Lives in its own static, independent of
/// `listener_state()` (which is `take()`n on stop), so it survives `Stopped`/`Failed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HealthState {
    Starting,
    /// Child is up and speaking the protocol; grab outcome not yet known.
    Connected,
    /// Grab path confirmed alive (no failure within the grace window).
    HealthyGrab,
    /// Child reported `rdev::grab()` failed; fallback not yet started.
    GrabFailed,
    /// Child entered `rdev::listen()` fallback; not yet confirmed alive.
    FallbackStarting,
    /// Fallback confirmed alive (survived the grace window without disconnect).
    DegradedListenFallback,
    Failed,
    Stopped,
}

impl HealthState {
    /// Stable snake-case identifier sent to the frontend.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            HealthState::Starting => "starting",
            HealthState::Connected => "connected",
            HealthState::HealthyGrab => "healthy_grab",
            HealthState::GrabFailed => "grab_failed",
            HealthState::FallbackStarting => "fallback_starting",
            HealthState::DegradedListenFallback => "degraded_listen_fallback",
            HealthState::Failed => "failed",
            HealthState::Stopped => "stopped",
        }
    }
}

/// Grace window after `Connected` with no `grab_failed` and no disconnect, after which the
/// grab path is inferred healthy. rdev gives no "tap installed" callback, so absence of
/// failure within this window is the strongest positive signal available.
const HEALTHY_GRAB_GRACE: Duration = Duration::from_millis(750);

/// After this many consecutive failed attempts, stop fast-retrying: mark `Failed` and switch
/// to a slow-poll auto-recovery loop. The listener thread stays alive throughout (AC-1).
const FAILURE_CAP: u32 = 5;
/// Backoff after the first failure; doubles each consecutive failure up to `BACKOFF_CEILING`.
const BACKOFF_BASE: Duration = Duration::from_millis(500);
const BACKOFF_CEILING: Duration = Duration::from_secs(5);
/// Retry interval once the failure cap is reached — the Rust-owned auto-recovery poll, so a
/// listener that comes back (e.g. Accessibility re-granted) self-heals without an app restart.
const SLOW_RETRY_INTERVAL: Duration = Duration::from_secs(30);
/// How long to wait for a freshly spawned child to connect before treating it as a failure.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

fn health_state() -> &'static Mutex<HealthState> {
    static STATE: OnceLock<Mutex<HealthState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(HealthState::Stopped))
}

/// App handle used to emit health-transition events to the frontend. Stored on
/// `start_key_listener` so `set_health` can emit from any thread (listener loop or grace timer).
fn listener_app() -> &'static Mutex<Option<AppHandle>> {
    static APP: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();
    APP.get_or_init(|| Mutex::new(None))
}

fn emit_health(state: HealthState) {
    let guard = lock(listener_app());
    if let Some(app) = guard.as_ref() {
        let payload = KeyboardListenerHealthPayload {
            state: state.as_str().to_string(),
        };
        if let Err(err) = app.emit(EVT_KEYBOARD_LISTENER_HEALTH, payload) {
            log::error!("Failed to emit keyboard listener health: {err}");
        }
    }
}

/// Monotonic id for the current child connection. A grace timer captures the generation it
/// was armed for and promotes only if it still matches, so a stale timer cannot promote a
/// later connection.
fn connection_generation() -> &'static AtomicU64 {
    static GENERATION: OnceLock<AtomicU64> = OnceLock::new();
    GENERATION.get_or_init(|| AtomicU64::new(0))
}

/// Claims the id of the next child connection.
///
/// The id claimed is the id stored, so a grace timer armed for this connection
/// still matches the counter. `fetch_add` on its own returns the value before
/// the increment, which no timer armed for the connection can ever match, so
/// the promotion to a proven hook would never happen.
fn claim_connection_generation() -> u64 {
    claim_generation(connection_generation())
}

fn claim_generation(counter: &AtomicU64) -> u64 {
    counter.fetch_add(1, Ordering::Relaxed) + 1
}

/// Retires the generation of a connection that ended before it could prove a
/// path, so the grace timer armed for it cannot publish a health it never
/// earned. A connection that did prove its path keeps its id, because that timer
/// already promoted it.
fn retire_unproven_generation(counter: &AtomicU64, proved_alive: bool) {
    if proved_alive {
        return;
    }
    claim_generation(counter);
}

fn set_health(state: HealthState) {
    let changed = {
        let mut guard = lock(health_state());
        if *guard != state {
            log::info!("Keyboard listener health: {:?} -> {state:?}", *guard);
            *guard = state;
            true
        } else {
            false
        }
    };
    if changed {
        emit_health(state);
    }
}

fn get_health() -> HealthState {
    *lock(health_state())
}

/// Current listener health as a snake-case string, for the `get_key_listener_health` command.
pub fn current_listener_health() -> String {
    get_health().as_str().to_string()
}

/// Whether the listener proved it installed a working hook.
///
/// `connected` only says the child speaks the wire protocol, and `grab_failed`
/// says the opposite. `healthy_grab` is the grab path surviving [`HEALTHY_GRAB_GRACE`]
/// without a failure, and `degraded_listen_fallback` is the listen fallback
/// surviving the same window without disconnecting. An event that cannot be
/// suppressed still fires, so the fallback counts.
pub(crate) fn health_proves_hook(state: HealthState) -> bool {
    matches!(
        state,
        HealthState::HealthyGrab | HealthState::DegradedListenFallback
    )
}

/// How often [`await_proven_health`] re-reads the health state.
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(25);

/// Waits up to `timeout` for the listener to prove a working hook.
///
/// Returns the last state it saw, which is the state the caller has to interpret:
/// a timeout has to report the listener as unproven, not as failed to start. The
/// only early exit is [`HealthState::Failed`], which says the listener has
/// already given up rather than that it is still proving itself.
pub(crate) fn await_proven_health(timeout: Duration) -> HealthState {
    let deadline = Instant::now() + timeout;
    loop {
        let state = get_health();
        if health_proves_hook(state) || state == HealthState::Failed {
            return state;
        }
        if Instant::now() >= deadline {
            return state;
        }
        thread::sleep(HEALTH_POLL_INTERVAL);
    }
}

/// Per-connection facts recorded by `pump_stream` while the connection is open. Used to
/// classify the connection's outcome at EOF from timing, independent of the live health
/// state (which a racing grace timer may have promoted just before EOF was processed).
#[derive(Debug, Default)]
struct ConnectionOutcome {
    connected_at: Option<Instant>,
    grab_failed: bool,
    fallback_at: Option<Instant>,
}

impl ConnectionOutcome {
    /// Whether this connection actually *survived* the relevant grace window before dropping —
    /// judged from the recorded timestamps, not from whatever the live grace timer happened to
    /// set. This closes the timer-vs-EOF race: a child that exits before proving a path alive
    /// is never mistaken for a transient disconnect, even if its grace timer fired first.
    fn proved_alive(&self) -> bool {
        connection_proved_alive(
            self.connected_at.map(|at| at.elapsed()),
            self.grab_failed,
            self.fallback_at.map(|at| at.elapsed()),
        )
    }
}

fn connection_proved_alive(
    connected_elapsed: Option<Duration>,
    grab_failed: bool,
    fallback_elapsed: Option<Duration>,
) -> bool {
    // Fallback supersedes the grab outcome: if the child entered listen() fallback, the
    // connection is alive only if the fallback itself survived its grace window.
    if let Some(elapsed) = fallback_elapsed {
        return elapsed >= HEALTHY_GRAB_GRACE;
    }
    // Grab path: connected, never reported a grab failure, and survived the grace window.
    if let Some(elapsed) = connected_elapsed {
        return !grab_failed && elapsed >= HEALTHY_GRAB_GRACE;
    }
    false
}

/// Whether a fired grace timer should promote `from` → its target: only if it is still the
/// same connection and the listener has not since moved off `from` (e.g. via `grab_failed`
/// or `listen_fallback`).
fn should_promote(generation_matches: bool, current: HealthState, from: HealthState) -> bool {
    generation_matches && current == from
}

/// Whether the consecutive-failure count has reached the point where we stop fast-retrying.
fn failure_capped(consecutive_failures: u32) -> bool {
    consecutive_failures >= FAILURE_CAP
}

/// Delay before the next attempt: exponential backoff pre-cap (`BACKOFF_BASE` doubling up to
/// `BACKOFF_CEILING`), then the fixed slow-retry interval once capped.
fn retry_backoff(consecutive_failures: u32) -> Duration {
    if failure_capped(consecutive_failures) {
        return SLOW_RETRY_INTERVAL;
    }
    let shift = consecutive_failures.saturating_sub(1).min(16);
    let ms = (BACKOFF_BASE.as_millis() as u64).saturating_mul(1u64 << shift);
    Duration::from_millis(ms).min(BACKOFF_CEILING)
}

fn handle_control_message(state: ControlState, generation: u64) {
    match state {
        ControlState::Connected => {
            set_health(HealthState::Connected);
            arm_grace_promotion(generation, HealthState::Connected, HealthState::HealthyGrab);
        }
        ControlState::GrabFailed => {
            // Unconditional downgrade: covers a grab that failed after being promoted to
            // HealthyGrab. `listen_fallback` may override this upward if fallback starts.
            set_health(HealthState::GrabFailed);
        }
        ControlState::ListenFallback => {
            set_health(HealthState::FallbackStarting);
            arm_grace_promotion(
                generation,
                HealthState::FallbackStarting,
                HealthState::DegradedListenFallback,
            );
        }
    }
}

fn arm_grace_promotion(generation: u64, from: HealthState, to: HealthState) {
    thread::spawn(move || {
        thread::sleep(HEALTHY_GRAB_GRACE);
        let generation_matches = connection_generation().load(Ordering::SeqCst) == generation;
        let promoted = {
            let mut guard = lock(health_state());
            if should_promote(generation_matches, *guard, from) {
                log::info!("Keyboard listener health: {from:?} -> {to:?}");
                *guard = to;
                true
            } else {
                false
            }
        };
        if promoted {
            emit_health(to);
        }
    });
}

fn keys_payload(keys: Vec<String>) -> KeysHeldPayload {
    KeysHeldPayload { keys }
}

fn combo_store() -> &'static Mutex<Vec<Vec<String>>> {
    static STORE: OnceLock<Mutex<Vec<Vec<String>>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(Vec::new()))
}

fn child_stdin_store() -> &'static Mutex<Option<ChildStdin>> {
    static STORE: OnceLock<Mutex<Option<ChildStdin>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(None))
}

pub fn sync_combos(combos: Vec<Vec<String>>) {
    // The combo lock is held across the write, not released before it. Both
    // writers of the child's stdin -- this and the initial send in the spawn
    // path -- must read the store and write the child as one step, or a spawn
    // that snapshotted older combos can write them after this call has already
    // sent newer ones, leaving the child holding a configuration the store says
    // was superseded.
    //
    // The order is combo_store then child_stdin_store, which is the order this
    // function already used across its two acquisitions and the order the spawn
    // path uses below, so holding both at once introduces no inversion. Nothing
    // in this file takes them in the reverse order.
    let mut combos_guard = lock(combo_store());
    combos_guard.clone_from(&combos);

    let mut guard = lock(child_stdin_store());
    if let Some(stdin) = guard.as_mut() {
        if let Ok(json) = serde_json::to_string(&combos) {
            if let Err(err) = writeln!(stdin, "{json}") {
                log::error!("Failed to write combos to child stdin: {err}");
            }
            let _ = stdin.flush();
        }
    }
}

pub fn reset_pressed_keys() {
    let state = lock(listener_state());

    if let Some(handle) = state.as_ref() {
        handle.emitter.reset();
    }
}

fn lifecycle_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Serializes the whole stop/start sequence. Without this, two overlapping `start_key_listener`
/// calls could each see "nothing to stop", both spawn, and the later store would orphan the
/// first thread + child. Held across the entire stop→spawn→store operation.
///
/// Every entry point goes through here rather than locking at each call
/// site, so the guarantee is a property of the one function below instead of
/// something each caller has to remember to do.
fn with_lifecycle_lock<R>(transition: impl FnOnce() -> R) -> R {
    let _lifecycle = lock(lifecycle_lock());
    transition()
}

pub fn start_key_listener(app: &AppHandle) -> Result<(), String> {
    with_lifecycle_lock(|| {
        stop_listener_locked();

        {
            let mut app_guard = lock(listener_app());
            *app_guard = Some(app.clone());
        }

        // Publish the new state before the child is spawned, not from the thread
        // it spawns. Without this, `get_key_listener_health` still reports the
        // previous listener's `stopped` (or a failure it ended on) for as long as
        // the spawn and the first connection take, and anything that waited for
        // proof would read a stale failure as this attempt's answer.
        set_health(HealthState::Starting);

        let mut state = lock(listener_state());

        log::info!("Starting keyboard listener");
        let emitter = Arc::new(KeyEventEmitter::new(app));
        let (join_handle, running) = match start_external_listener(emitter.clone()) {
            Ok(started) => started,
            Err(error) => {
                // This attempt published `Starting`, so leaving it there on a failed
                // start would read as an attempt still in progress for the rest of
                // the launch, and a later resume would wait on health that never comes.
                set_health(HealthState::Failed);
                return Err(error);
            }
        };
        *state = Some(ListenerHandle {
            join_handle,
            running,
            emitter,
        });

        Ok(())
    })
}

pub fn stop_key_listener() -> Result<(), String> {
    with_lifecycle_lock(stop_listener_locked);
    Ok(())
}

/// Tear down the current listener. Caller must hold `lifecycle_lock`.
fn stop_listener_locked() {
    let handle = {
        let mut state = lock(listener_state());
        state.take()
    };

    if let Some(handle) = handle {
        handle.running.store(false, Ordering::SeqCst);
        stop_listener_child();
        if let Err(err) = handle.join_handle.join() {
            log::error!("Keyboard listener thread join failed: {err:?}");
        }
        handle.emitter.reset();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) enum WireEventKind {
    Press,
    Release,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct KeyboardEventPayload {
    pub kind: WireEventKind,
    pub key_label: String,
    pub raw_code: Option<u32>,
    #[serde(default)]
    pub scan_code: u32,
}

/// Control message the child sends to the parent over the same TCP stream as key events,
/// describing the outcome of installing its event tap. Used to drive listener health.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ControlState {
    /// Child is up and speaking the wire protocol (emitted from shared setup).
    Connected,
    /// `rdev::grab()` returned an error; the child is about to fall back to `listen()`.
    GrabFailed,
    /// Child is running via `rdev::listen()` (degraded: no key suppression).
    ListenFallback,
}

/// Tagged wire protocol over the loopback TCP stream. Both ends are the same binary, so
/// there is no backward-compatibility constraint.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum WireMessage {
    Key(KeyboardEventPayload),
    Control { state: ControlState },
}

pub(crate) fn debug_keys_enabled() -> bool {
    static DEBUG: OnceLock<bool> = OnceLock::new();
    *DEBUG.get_or_init(|| matches!(env::var("MAUSVOICE_DEBUG_KEYS"), Ok(value) if value == "1"))
}

/// The whole lock graph of this file, in one place.
///
/// Six mutexes, and one of them sits above all the others:
///
///     lifecycle_lock                     a ROOT -- see below
///        │
///        ├──> listener_app               its own block in `start_key_listener`
///        ├──> listener_state             held across `start_external_listener`
///        ├──> child_stdin_store          via `stop_listener_locked` -> `stop_listener_child`
///        └──> child_store                ditto
///
///     combo_store   ─┐
///                    ├──> child_stdin_store        (a leaf: nothing is acquired while
///     child_store  ─┘                                    it is held)
///     listener_state  and  listener_app  never overlap: `start_key_listener` releases the
///                                           app guard before taking the state guard.
///
/// `lifecycle_lock` is a root because `with_lifecycle_lock` takes it before the closure
/// runs and nothing anywhere acquires it while holding another mutex. That single fact is
/// what makes the four edges above safe no matter what order the two lower ones acquire
/// in, and it is why `listener_state -> child_store` is NOT an edge, which an earlier
/// version of this comment claimed: `stop_listener_locked` takes the handle out in its own
/// block and drops the guard before it calls `stop_listener_child`, and
/// `run_listener_thread` -- which does reach `child_store` -- is a separate thread, which
/// inherits no guards.
///
/// Three rules, and they are the whole of it:
///
///   1. Never acquire anything while holding `child_stdin_store`. It is the shared leaf
///      that both lower edges point at, so anything leading out of it can close a cycle
///      with either of them.
///   2. Never hold `combo_store` and `child_store` together. They are siblings with no
///      order between them, and neither is under `lifecycle_lock` -- `sync_combos` and
///      `ensure_listener_child` are reached from a Tauri command and a spawned thread
///      respectively -- so any nesting of the two is an inversion waiting for a second
///      thread.
///   3. Never acquire `lifecycle_lock` while holding any of the other five, or the root
///      stops being a root and the first two rules stop being sufficient on their own.
///
/// `stop_listener_child` satisfies rule 1 by SCOPING rather than ordering: it takes the
/// stdin guard in its own block, drops it, and only then takes `child_store`. Sequential,
/// not nested -- which is why it needs no place in the graph.
///
/// What is pinned and what is not, so this paragraph does not read as more than it is:
///
///   * `overlapping_writers_take_the_stores_in_one_order` drives `publish_child_stdin` and
///     fails if the `combo_store` edge is reversed. That pair is covered by a test.
///   * `overlapping_listener_transitions_are_serialized` covers that `lifecycle_lock`
///     serialises. It does NOT cover rule 3: a thread that took `child_stdin_store` and
///     then asked for `lifecycle_lock` would serialise perfectly well and still deadlock.
///   * The `child_store` edge, in the discard branch of `ensure_listener_child`, is NOT
///     covered. Reaching it needs a real spawned child, which a unit test should not own,
///     and the decision above it is already extracted and tested as a pure function. So
///     that edge rests on this comment alone -- as does rule 3. Nesting `child_stdin_store`
///     around a `child_store` acquisition, or taking `lifecycle_lock` under any store,
///     would deadlock with nothing failing first, which is the cost of those gaps, stated
///     so they are known gaps.
fn child_store() -> &'static Mutex<Option<Child>> {
    static CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
    CHILD.get_or_init(|| Mutex::new(None))
}

/// Send the current combos to a freshly spawned child's stdin and publish the handle.
///
/// Exists as one function because two properties have to hold together and neither is
/// visible in the caller:
///
///   * `combo_store` is held across the write, so a concurrent `sync_combos` cannot
///     deliver newer combos between this snapshot and this write and then be overwritten
///     by the stale snapshot.
///   * `child_stdin_store` is held across BOTH the write and the publish, so a
///     `stop_listener_child` cannot take the slot to `None` in between and leave the new
///     child with an empty combo set and no way to be sent them again.
///
/// This function holds the `combo_store` -> `child_stdin_store` edge of the graph
/// documented at the store definitions, and takes it in that order, which is the order
/// `sync_combos` already uses -- so holding both introduces no inversion.
/// `overlapping_writers_take_the_stores_in_one_order` is the test that fails if that edge
/// is ever reversed.
///
/// An earlier version of this comment stated the order as a fact about this function alone
/// ("the lock order is `combo_store` then `child_stdin_store`"), which read as though it
/// covered the file. It did not: the discard branch in `ensure_listener_child` nests
/// `child_store` inside the same slot, so the graph has three nodes and this comment named
/// two. A partial statement of an invariant is worse than none, because it is the one a
/// later edit checks against.
fn publish_child_stdin(mut stdin: Option<ChildStdin>) {
    let combos_guard = lock(combo_store());
    let combos = combos_guard.clone();
    let mut stdin_guard = lock(child_stdin_store());
    if !combos.is_empty() {
        if let Some(handle) = stdin.as_mut() {
            if let Ok(json) = serde_json::to_string(&combos) {
                if let Err(err) = writeln!(handle, "{json}") {
                    log::error!("Failed to send initial combos to child: {err}");
                }
                let _ = handle.flush();
            }
        }
    }
    *stdin_guard = stdin;
    drop(stdin_guard);
    drop(combos_guard);
}

/// Bumped by every `stop_listener_child`, read either side of a spawn.
///
/// A stop is a request about a child that may not be in `child_store` yet. `stop_listener_child`
/// clears the stdin slot, then takes and kills whatever `child_store` holds. A spawn in
/// flight holds its `Child` in a local, so a stop landing in that window finds nothing to
/// kill and the spawn then stores a process that nothing owns: no one signals it, and its
/// stdin slot is `None`, so `sync_combos` cannot reach it either. It runs until the machine
/// reboots.
///
/// The counter makes that window visible. The spawn records the value before it starts and
/// compares after it stores; if a stop happened in between, this child is one the caller
/// has already asked to be rid of, so the spawn kills it rather than publishing it.
fn stop_epoch() -> &'static AtomicU64 {
    static EPOCH: AtomicU64 = AtomicU64::new(0);
    &EPOCH
}

fn start_external_listener(
    emitter: Arc<KeyEventEmitter>,
) -> Result<(JoinHandle<()>, Arc<AtomicBool>), String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|err| format!("failed to bind keyboard listener socket: {err}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|err| format!("failed to configure keyboard listener socket: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("failed to read listener address: {err}"))?
        .port();

    let running = Arc::new(AtomicBool::new(true));
    let thread_running = running.clone();
    let thread_emitter = emitter.clone();

    let handle = thread::spawn(move || {
        run_listener_thread(listener, port, thread_running, thread_emitter);
    });

    Ok((handle, running))
}

enum ConnectResult {
    Connected(TcpStream),
    /// The child did not connect within `CONNECT_TIMEOUT`, or it exited before connecting.
    TimedOut,
    /// The listener was asked to stop while waiting.
    Stopped,
}

/// Wait for the freshly spawned child to connect, bounded by `timeout`. Returns early if the
/// child exits before connecting (avoids waiting the full timeout on a child that crashed) or
/// if the listener is stopping.
fn wait_for_connection(
    listener: &TcpListener,
    running: &AtomicBool,
    timeout: Duration,
) -> ConnectResult {
    let deadline = Instant::now() + timeout;
    while running.load(Ordering::SeqCst) {
        if Instant::now() >= deadline {
            return ConnectResult::TimedOut;
        }
        match listener.accept() {
            Ok((stream, _addr)) => return ConnectResult::Connected(stream),
            Err(err) if err.kind() == ErrorKind::WouldBlock => {
                if listener_child_exited() {
                    return ConnectResult::TimedOut;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(err) => {
                log::error!("Keyboard listener accept error: {err}");
                return ConnectResult::TimedOut;
            }
        }
    }
    ConnectResult::Stopped
}

fn listener_child_exited() -> bool {
    let mut guard = lock(child_store());
    match guard.as_mut() {
        Some(child) => !matches!(child.try_wait(), Ok(None)),
        None => true,
    }
}

/// Sleep for `duration`, but wake promptly if the listener is asked to stop, so a long
/// slow-retry backoff never delays shutdown.
fn interruptible_sleep(duration: Duration, running: &AtomicBool) {
    let deadline = Instant::now() + duration;
    while running.load(Ordering::SeqCst) {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        thread::sleep((deadline - now).min(Duration::from_millis(100)));
    }
}

/// Mark `Failed` once consecutive failures reach the cap, so a persistently broken listener
/// settles on a single terminal state instead of flapping through intermediate states.
fn register_failure(consecutive_failures: u32) {
    if failure_capped(consecutive_failures) {
        set_health(HealthState::Failed);
        log::warn!(
            "Keyboard listener failed {consecutive_failures} consecutive attempts; slow-retrying"
        );
    }
}

fn run_listener_thread(
    listener: TcpListener,
    port: u16,
    running: Arc<AtomicBool>,
    emitter: Arc<KeyEventEmitter>,
) {
    set_health(HealthState::Starting);
    let mut consecutive_failures: u32 = 0;

    while running.load(Ordering::SeqCst) {
        if let Err(err) = ensure_listener_child(port) {
            log::error!("Keyboard listener child error: {err}");
            consecutive_failures = consecutive_failures.saturating_add(1);
            register_failure(consecutive_failures);
            interruptible_sleep(retry_backoff(consecutive_failures), &running);
            continue;
        }

        match wait_for_connection(&listener, &running, CONNECT_TIMEOUT) {
            ConnectResult::Connected(stream) => {
                // Issue #12: Relaxed is sufficient — generation is a monotonic ID, not a
                // synchronisation primitive. The grace timer reads it via SeqCst-compare only
                // to ensure its view is fresh, which is the right place for ordering.
                let generation = claim_connection_generation();

                let outcome = pump_stream(stream, emitter.clone(), generation);
                emitter.reset();

                // Reap the now-disconnected child so the next iteration always respawns fresh.
                // A connection that survived its grace window keeps its id, because that timer
                // is what promoted it. One that ended early retires its id, so its pending
                // timer cannot publish `healthy_grab` for a listener that is already gone.
                retire_unproven_generation(connection_generation(), outcome.proved_alive());
                stop_listener_child();

                if !running.load(Ordering::SeqCst) {
                    break;
                }

                if outcome.proved_alive() {
                    consecutive_failures = 0;
                } else {
                    consecutive_failures = consecutive_failures.saturating_add(1);
                    register_failure(consecutive_failures);
                    interruptible_sleep(retry_backoff(consecutive_failures), &running);
                }
            }
            ConnectResult::TimedOut => {
                log::warn!("Keyboard listener child did not connect within {CONNECT_TIMEOUT:?}");
                stop_listener_child();
                consecutive_failures = consecutive_failures.saturating_add(1);
                register_failure(consecutive_failures);
                interruptible_sleep(retry_backoff(consecutive_failures), &running);
            }
            ConnectResult::Stopped => break,
        }
    }

    set_health(HealthState::Stopped);
    stop_listener_child();
}

fn spawn_listener_child(port: u16) -> Result<Child, String> {
    let exe = std::env::current_exe()
        .map_err(|err| format!("failed to resolve current executable: {err}"))?;

    let mut command = Command::new(exe);
    command
        .env("MAUSVOICE_KEYBOARD_LISTENER", "1")
        .env("MAUSVOICE_KEYBOARD_PORT", port.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command
        .spawn()
        .map_err(|err| format!("failed to spawn keyboard listener process: {err}"))
}

fn ensure_listener_child(port: u16) -> Result<(), String> {
    let should_spawn = {
        let mut guard = lock(child_store());

        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(Some(_status)) => {
                    *guard = None;
                    true
                }
                Ok(None) => {
                    return Ok(());
                }
                Err(err) => {
                    log::warn!("Keyboard listener child wait failed: {err}");
                    *guard = None;
                    true
                }
            }
        } else {
            true
        }
    };

    if !should_spawn {
        return Ok(());
    }

    // Read before spawning, compare after storing. See `stop_epoch`.
    let epoch = stop_epoch().load(Ordering::SeqCst);

    let mut child = spawn_listener_child(port)?;

    // Send the initial combos and PUBLISH the handle as one step, under both locks.
    //
    // Both locks, for the reason given on `sync_combos`: releasing the combo lock between
    // the snapshot and the write lets a concurrent `sync_combos` deliver newer combos
    // first and have this call overwrite them with the stale snapshot.
    //
    // One hold of the stdin lock across BOTH the write and the install, because an earlier
    // version released it in between. A `stop_listener_child` landing in that window took
    // the slot to `None`, so `if let Some(stdin) = ...` was false and the initial send was
    // skipped with no log line -- the handle had already been moved into the store and was
    // dropped by the stop. The new child then sat in `child_store` with an empty combo set,
    // and `ensure_listener_child` returns early whenever the child is alive, so nothing ever
    // resent them. macOS and Windows self-heal, because the child's reader thread takes the
    // EOF branch and exits, and the respawn loop tries again. Linux does not self-heal at
    // all: its reader thread is cfg-gated off, so nothing notices.
    publish_child_stdin(child.stdin.take());

    let id = child.id();
    {
        let mut guard = lock(child_store());
        *guard = Some(child);
    }

    // A stop that landed while this child was being spawned found nothing to kill. Honour
    // it, rather than leaving a process behind that nothing owns.
    //
    // Two details that are easy to get wrong and are therefore a named function with a
    // test rather than an inline block:
    //
    //   * the stdin slot is cleared in the same breath. `publish_child_stdin` installed
    //     a handle a few lines above; killing the child without clearing it leaves
    //     `Some(ChildStdin)` pointing at a dead process, so every `sync_combos` until the
    //     next spawn or stop writes to it and logs an error. On the disconnect path that
    //     is a real window, because `stop_listener_child` runs only after
    //     `wait_for_connection` returns.
    //   * the kill is scoped to THIS child by id. If another spawn won the race and
    //     published its own, this must not kill that one.
    //
    // And it returns `Err`, not `Ok`: reporting success hands `run_listener_thread` a
    // listener that is not there, which parks it in `wait_for_connection` for the full
    // CONNECT_TIMEOUT before retrying. The error path is the one that counts the failure
    // and backs off.
    if should_discard_spawned_child(
        epoch,
        stop_epoch().load(Ordering::SeqCst),
        published_child_id(),
        id,
    ) {
        // Both halves of this branch are scoped to THIS child, and they have to be
        // scoped together. An earlier version cleared the stdin slot unconditionally and
        // then guarded only the kill, so a spawn that lost the race dropped the winner's
        // `ChildStdin` while leaving the winner's child in place -- and nothing pairs a
        // handle with the child it belongs to, so `sync_combos` could not reach that child
        // again until the next spawn. `run_listener_thread` is the only caller of
        // `ensure_listener_child` today, so the window does not open in practice; the
        // comment above this branch argues from the case where another spawn wins, so it
        // is written as though that can happen.
        let mut guard = lock(child_store());
        if guard.as_ref().map(Child::id) == Some(id) {
            {
                let mut stdin_guard = lock(child_stdin_store());
                *stdin_guard = None;
            }
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Err("a stop raced this spawn, so the child was discarded".to_string());
        }
    }
    Ok(())
}

/// The id of whatever child `child_store` currently holds, or `None`.
///
/// Separate from `should_discard_spawned_child` so that call stays a pure decision and can
/// be tested without a process, which is the point: the id comparison inside it is exactly
/// the part a later edit could get wrong with nothing else failing.
fn published_child_id() -> Option<u32> {
    lock(child_store()).as_ref().map(Child::id)
}

/// Whether a spawn that recorded `epoch_at_spawn` should throw away the child it just
/// published.
///
/// True when a stop happened during the spawn (`epoch_now` moved) AND the child in the
/// store is still this one. Both halves matter. Without the first, every spawn would
/// discard itself. Without the second, a spawn that lost the race would kill the winner.
fn should_discard_spawned_child(
    epoch_at_spawn: u64,
    epoch_now: u64,
    published: Option<u32>,
    mine: u32,
) -> bool {
    epoch_now != epoch_at_spawn && published == Some(mine)
}

fn stop_listener_child() {
    // First, so a spawn that is between "read the epoch" and "stored the child" sees it.
    stop_epoch().fetch_add(1, Ordering::SeqCst);

    {
        let mut stdin_guard = lock(child_stdin_store());
        *stdin_guard = None;
    }

    let mut guard = lock(child_store());
    if let Some(mut child) = guard.take() {
        // The child may have already self-exited after we dropped its stdin above.
        // Only signal it if it is still running, and treat a kill race as benign.
        if !matches!(child.try_wait(), Ok(Some(_))) {
            if let Err(err) = child.kill() {
                log::debug!("Keyboard listener child kill skipped: {err}");
            }
        }
        if let Err(err) = child.wait() {
            log::error!("Failed to wait for keyboard listener child: {err}");
        }
    }
}

fn pump_stream(
    stream: TcpStream,
    emitter: Arc<KeyEventEmitter>,
    generation: u64,
) -> ConnectionOutcome {
    let mut outcome = ConnectionOutcome::default();

    if let Err(err) = stream.set_nodelay(true) {
        log::error!("failed to configure keyboard stream: {err}");
        return outcome;
    }
    if let Err(err) = stream.set_nonblocking(false) {
        log::error!("failed to set blocking mode for keyboard stream: {err}");
        return outcome;
    }

    let reader = BufReader::new(stream);
    for line in reader.lines() {
        let line = match line {
            Ok(line) => line,
            Err(err) => {
                log::error!("Keyboard listener stream error: {err}");
                break;
            }
        };
        if line.trim().is_empty() {
            continue;
        }

        match serde_json::from_str::<WireMessage>(&line) {
            Ok(WireMessage::Key(payload)) => {
                #[cfg(target_os = "windows")]
                if payload.scan_code == 0 {
                    if debug_keys_enabled() {
                        log::debug!(
                            "Ignoring injected event (scan_code=0): {:?} {}",
                            payload.kind,
                            payload.key_label
                        );
                    }
                    continue;
                }

                if let Some(event) = event_from_payload(payload) {
                    emitter.handle_event(&event);
                }
            }
            Ok(WireMessage::Control { state }) => {
                match state {
                    ControlState::Connected => outcome.connected_at = Some(Instant::now()),
                    ControlState::GrabFailed => outcome.grab_failed = true,
                    ControlState::ListenFallback => outcome.fallback_at = Some(Instant::now()),
                }
                handle_control_message(state, generation);
            }
            Err(err) => log::warn!("Malformed keyboard wire message: {err}: {line}"),
        }
    }

    outcome
}

fn event_from_payload(payload: KeyboardEventPayload) -> Option<Event> {
    let key = key_from_payload(&payload.key_label, payload.raw_code)?;

    let event_type = match payload.kind {
        WireEventKind::Press => EventType::KeyPress(key),
        WireEventKind::Release => EventType::KeyRelease(key),
    };

    Some(Event {
        time: SystemTime::now(),
        unicode: None,
        event_type,
        platform_code: 0,
        position_code: 0,
        usb_hid: 0,
        #[cfg(target_os = "windows")]
        extra_data: 0,
        #[cfg(target_os = "macos")]
        extra_data: 0,
    })
}

fn key_from_payload(label: &str, raw_code: Option<u32>) -> Option<RdevKey> {
    if let Some(code) = raw_code.or_else(|| parse_unknown_label(label)) {
        return Some(RdevKey::Unknown(code));
    }

    for key in RdevKey::iter() {
        match key {
            RdevKey::Unknown(_) | RdevKey::RawKey(_) => continue,
            _ => {
                if format!("{key:?}") == label {
                    return Some(key);
                }
            }
        }
    }

    None
}

fn parse_unknown_label(label: &str) -> Option<u32> {
    let trimmed = label.strip_prefix("Unknown(")?.strip_suffix(')')?;
    trimmed.parse().ok()
}

pub(crate) fn key_to_label(key: RdevKey) -> String {
    match key {
        RdevKey::Unknown(code) => format!("Unknown({code})"),
        _ => format!("{key:?}"),
    }
}

pub(crate) fn key_raw_code(key: RdevKey) -> Option<u32> {
    match key {
        RdevKey::Unknown(code) => Some(code),
        _ => None,
    }
}

fn write_wire_message(writer: &Mutex<BufWriter<TcpStream>>, message: &WireMessage) {
    if let Ok(json) = serde_json::to_string(message) {
        if let Ok(mut guard) = writer.lock() {
            if let Err(err) = writeln!(guard, "{json}") {
                eprintln!("Keyboard listener write error: {err}");
                std::process::exit(1);
            }
            if let Err(err) = guard.flush() {
                eprintln!("Keyboard listener flush error: {err}");
                std::process::exit(1);
            }
        }
    }
}

pub(crate) fn send_event_to_tcp(
    writer: &Mutex<BufWriter<TcpStream>>,
    payload: &KeyboardEventPayload,
) {
    write_wire_message(writer, &WireMessage::Key(payload.clone()));
}

pub(crate) fn send_control(writer: &Mutex<BufWriter<TcpStream>>, state: ControlState) {
    write_wire_message(writer, &WireMessage::Control { state });
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn matches_any_combo(pressed: &HashSet<String>, combos: &[Vec<String>]) -> bool {
    let pressed_normalized: HashSet<String> =
        pressed.iter().map(|key| key.to_ascii_lowercase()).collect();

    for combo in combos {
        if combo.is_empty() {
            continue;
        }

        let combo_normalized: HashSet<String> =
            combo.iter().map(|key| key.to_ascii_lowercase()).collect();

        if combo_normalized.is_empty() {
            continue;
        }

        if pressed_normalized == combo_normalized {
            return true;
        }
    }
    false
}

/// Whether this key is a member of any configured combo.
///
/// `matches_any_combo` asks whether the pressed SET is a combo; this asks whether
/// the key is PART OF one, which is a different question and is what decides
/// whether a press should stay swallowed after the combo has fired. Normalized
/// the same way, so a combo spelled `KeyZ` matches a press spelled `keyz`.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn key_in_any_combo(key_label: &str, combos: &[Vec<String>]) -> bool {
    let normalized = key_label.to_ascii_lowercase();
    combos
        .iter()
        .filter(|combo| !combo.is_empty())
        .any(|combo| {
            combo
                .iter()
                .any(|key| key.to_ascii_lowercase() == normalized)
        })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn is_modifier_like_key_label(key_label: &str) -> bool {
    let normalized = key_label.to_ascii_lowercase();
    normalized.starts_with("meta")
        || normalized.starts_with("control")
        || normalized.starts_with("shift")
        || normalized.starts_with("alt")
        || normalized.starts_with("option")
        || normalized.starts_with("function")
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn matches_modifier_only_combo(pressed: &HashSet<String>, combos: &[Vec<String>]) -> bool {
    let pressed_normalized: HashSet<String> =
        pressed.iter().map(|key| key.to_ascii_lowercase()).collect();

    for combo in combos {
        if combo.is_empty() || !combo.iter().all(|key| is_modifier_like_key_label(key)) {
            continue;
        }

        let combo_normalized: HashSet<String> =
            combo.iter().map(|key| key.to_ascii_lowercase()).collect();

        if combo_normalized.is_empty() {
            continue;
        }

        if pressed_normalized == combo_normalized {
            return true;
        }
    }

    false
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Debug, Default)]
pub(crate) struct GrabHotkeyState {
    pub pressed_keys: HashSet<String>,
    pub suppressed_keys: HashSet<String>,
    pub combo_active: bool,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GrabDecision {
    PassThrough,
    Suppress,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn update_grab_hotkey_state(
    state: &mut GrabHotkeyState,
    key_label: &str,
    is_press: bool,
    combos: &[Vec<String>],
) -> GrabDecision {
    if is_press {
        state.pressed_keys.insert(key_label.to_string());
        let has_match = matches_any_combo(&state.pressed_keys, combos);
        let has_modifier_only_match = matches_modifier_only_combo(&state.pressed_keys, combos);

        if !state.combo_active && has_match {
            state.combo_active = true;
            if has_modifier_only_match {
                return GrabDecision::PassThrough;
            }
            state.suppressed_keys.insert(key_label.to_string());
            return GrabDecision::Suppress;
        }

        if state.combo_active {
            if state.suppressed_keys.is_empty() {
                if has_match && !has_modifier_only_match {
                    state.suppressed_keys.insert(key_label.to_string());
                    return GrabDecision::Suppress;
                }
                return GrabDecision::PassThrough;
            }
            // The combo has already fired, so the keys that make it up stay
            // swallowed -- but nothing else does.
            //
            // This used to suppress every press unconditionally once
            // `suppressed_keys` was non-empty, so a key in no combo was swallowed
            // too, and swallowed *inconsistently*: holding a modifier and
            // pressing an unrelated key passed through when `suppressed_keys`
            // happened to be empty, and was suppressed once any suppressed key
            // was still held. The same keystroke gave different answers
            // depending on unrelated state, which is not a policy, it is a
            // fallthrough. An exhaustive search over the reachable states found
            // eleven distinct swallowed presses from one combo.
            if key_in_any_combo(key_label, combos) {
                state.suppressed_keys.insert(key_label.to_string());
                return GrabDecision::Suppress;
            }
            return GrabDecision::PassThrough;
        }

        return GrabDecision::PassThrough;
    }

    state.pressed_keys.remove(key_label);
    if state.pressed_keys.is_empty() {
        state.combo_active = false;
    }

    if state.suppressed_keys.remove(key_label) {
        GrabDecision::Suppress
    } else {
        GrabDecision::PassThrough
    }
}

pub(crate) struct ListenerContext {
    pub writer: Arc<Mutex<BufWriter<TcpStream>>>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub combos: Arc<Mutex<Vec<Vec<String>>>>,
}

pub(crate) fn setup_listener_process() -> Result<ListenerContext, String> {
    let port = env::var(MAUSVOICE_KEYBOARD_PORT)
        .map_err(|_| "MAUSVOICE_KEYBOARD_PORT env var missing".to_string())?
        .parse::<u16>()
        .map_err(|err| format!("invalid MAUSVOICE_KEYBOARD_PORT: {err}"))?;

    let stream = TcpStream::connect(("127.0.0.1", port))
        .map_err(|err| format!("keyboard listener failed to connect: {err}"))?;
    stream
        .set_nodelay(true)
        .map_err(|err| format!("failed to configure listener socket: {err}"))?;

    let writer = Arc::new(Mutex::new(BufWriter::new(stream)));

    // Announce that the child is up and speaking the wire protocol. Emitted here in shared
    // setup so macOS and Windows both report Connected identically (AC-2).
    send_control(&writer, ControlState::Connected);

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let combos: Arc<Mutex<Vec<Vec<String>>>> = Arc::new(Mutex::new(Vec::new()));

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let combos_for_stdin = combos.clone();
        thread::spawn(move || {
            let stdin = std::io::stdin();
            let reader = BufReader::new(stdin.lock());
            for line in reader.lines() {
                let line = match line {
                    Ok(l) => l,
                    Err(_) => break,
                };
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<Vec<Vec<String>>>(&line) {
                    Ok(new_combos) => {
                        if let Ok(mut guard) = combos_for_stdin.lock() {
                            *guard = new_combos;
                        }
                    }
                    Err(err) => {
                        eprintln!("Keyboard child: malformed combo update: {err}");
                    }
                }
            }
            // Parent closed stdin (EOF) or the pipe errored: the parent is gone.
            // Exit immediately rather than letting the rdev loop linger until its
            // next failed socket write.
            eprintln!("Keyboard listener: parent stdin closed, exiting");
            std::process::exit(0);
        });
    }

    Ok(ListenerContext {
        writer,
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        combos,
    })
}

pub(crate) fn run_listen_loop(
    writer: Arc<Mutex<BufWriter<TcpStream>>>,
    scan_code_fn: fn(&Event) -> u32,
) -> Result<(), String> {
    rdev::listen(move |event| {
        let payload = match event.event_type {
            EventType::KeyPress(key) => Some(KeyboardEventPayload {
                kind: WireEventKind::Press,
                key_label: key_to_label(key),
                raw_code: key_raw_code(key),
                scan_code: scan_code_fn(&event),
            }),
            EventType::KeyRelease(key) => Some(KeyboardEventPayload {
                kind: WireEventKind::Release,
                key_label: key_to_label(key),
                raw_code: key_raw_code(key),
                scan_code: scan_code_fn(&event),
            }),
            _ => None,
        };

        if let Some(payload) = payload {
            send_event_to_tcp(&writer, &payload);
        }
    })
    .map_err(|err| format!("keyboard listener error: {err:?}"))
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests {
    use super::{
        claim_generation, connection_proved_alive, failure_capped, matches_any_combo,
        retire_unproven_generation, retry_backoff, should_promote, update_grab_hotkey_state,
        ControlState, GrabDecision, GrabHotkeyState, HealthState, KeyboardEventPayload,
        WireEventKind, WireMessage, BACKOFF_CEILING, FAILURE_CAP, HEALTHY_GRAB_GRACE,
        SLOW_RETRY_INTERVAL,
    };
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    fn set(keys: &[&str]) -> HashSet<String> {
        keys.iter().map(|key| key.to_string()).collect()
    }

    #[test]
    fn matches_with_exact_key_set() {
        let pressed = set(&["MetaLeft"]);
        let combos = vec![vec!["MetaLeft".to_string()]];
        assert!(matches_any_combo(&pressed, &combos));
    }

    #[test]
    fn does_not_match_when_extra_keys_are_pressed() {
        let pressed = set(&["MetaLeft", "KeyZ"]);
        let combos = vec![vec!["MetaLeft".to_string()]];
        assert!(!matches_any_combo(&pressed, &combos));
    }

    #[test]
    fn matches_case_insensitively() {
        let pressed = set(&["metaleft", "keyz"]);
        let combos = vec![vec!["MetaLeft".to_string(), "KeyZ".to_string()]];
        assert!(matches_any_combo(&pressed, &combos));
    }

    #[test]
    fn only_suppresses_release_for_keys_suppressed_on_press() {
        let combos = vec![vec!["ControlLeft".to_string(), "MetaLeft".to_string()]];
        let mut state = GrabHotkeyState::default();

        assert_eq!(
            update_grab_hotkey_state(&mut state, "ControlLeft", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "MetaLeft", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "MetaLeft", false, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "ControlLeft", false, &combos),
            GrabDecision::PassThrough
        );
    }

    #[test]
    fn suppresses_press_and_release_for_single_key_combo() {
        let combos = vec![vec!["Escape".to_string()]];
        let mut state = GrabHotkeyState::default();

        assert_eq!(
            update_grab_hotkey_state(&mut state, "Escape", true, &combos),
            GrabDecision::Suppress
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "Escape", false, &combos),
            GrabDecision::Suppress
        );
    }

    #[test]
    fn modifier_only_combo_is_not_suppressed_regardless_of_key_order() {
        let combos = vec![vec!["ControlLeft".to_string(), "MetaLeft".to_string()]];

        let mut control_then_meta = GrabHotkeyState::default();
        assert_eq!(
            update_grab_hotkey_state(&mut control_then_meta, "ControlLeft", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut control_then_meta, "MetaLeft", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut control_then_meta, "MetaLeft", false, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut control_then_meta, "ControlLeft", false, &combos),
            GrabDecision::PassThrough
        );

        let mut meta_then_control = GrabHotkeyState::default();
        assert_eq!(
            update_grab_hotkey_state(&mut meta_then_control, "MetaLeft", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut meta_then_control, "ControlLeft", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut meta_then_control, "ControlLeft", false, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut meta_then_control, "MetaLeft", false, &combos),
            GrabDecision::PassThrough
        );
    }

    #[test]
    fn escalates_from_modifier_only_combo_to_non_modifier_combo() {
        let combos = vec![
            vec!["Function".to_string()],
            vec!["Function".to_string(), "KeyZ".to_string()],
        ];
        let mut state = GrabHotkeyState::default();

        assert_eq!(
            update_grab_hotkey_state(&mut state, "Function", true, &combos),
            GrabDecision::PassThrough
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "KeyZ", true, &combos),
            GrabDecision::Suppress
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "KeyZ", false, &combos),
            GrabDecision::Suppress
        );
        assert_eq!(
            update_grab_hotkey_state(&mut state, "Function", false, &combos),
            GrabDecision::PassThrough
        );
    }

    fn sample_key_payload() -> KeyboardEventPayload {
        KeyboardEventPayload {
            kind: WireEventKind::Press,
            key_label: "KeyZ".to_string(),
            raw_code: None,
            scan_code: 44,
        }
    }

    #[test]
    fn key_wire_message_is_tagged_and_round_trips() {
        let message = WireMessage::Key(sample_key_payload());
        let json = serde_json::to_string(&message).unwrap();
        assert!(json.contains("\"type\":\"key\""));

        match serde_json::from_str::<WireMessage>(&json).unwrap() {
            WireMessage::Key(payload) => {
                assert_eq!(payload.key_label, "KeyZ");
                assert_eq!(payload.scan_code, 44);
            }
            other => panic!("expected Key, got {other:?}"),
        }
    }

    #[test]
    fn control_wire_message_is_tagged_and_round_trips() {
        let json = serde_json::to_string(&WireMessage::Control {
            state: ControlState::Connected,
        })
        .unwrap();
        assert_eq!(json, "{\"type\":\"control\",\"state\":\"connected\"}");

        match serde_json::from_str::<WireMessage>(&json).unwrap() {
            WireMessage::Control { state } => assert_eq!(state, ControlState::Connected),
            other => panic!("expected Control, got {other:?}"),
        }
    }

    #[test]
    fn unknown_wire_message_type_is_rejected() {
        assert!(serde_json::from_str::<WireMessage>("{\"type\":\"bogus\"}").is_err());
    }

    #[test]
    fn connection_is_alive_only_after_surviving_the_grace_window() {
        let under = HEALTHY_GRAB_GRACE / 2;
        let over = HEALTHY_GRAB_GRACE * 2;

        // Never connected -> failed attempt.
        assert!(!connection_proved_alive(None, false, None));
        // Grab path: connected long enough, no grab failure -> alive.
        assert!(connection_proved_alive(Some(over), false, None));
        // Grab path: EOF before grace (the timer-vs-EOF race case) -> not alive.
        assert!(!connection_proved_alive(Some(under), false, None));
        // Grab reported failed and no fallback -> not alive even if connected long.
        assert!(!connection_proved_alive(Some(over), true, None));
        // Fallback supersedes grab: survived its own grace -> alive.
        assert!(connection_proved_alive(Some(over), true, Some(over)));
        // Fallback entered but EOF before fallback grace -> not alive.
        assert!(!connection_proved_alive(Some(over), true, Some(under)));
    }

    #[test]
    fn a_connection_that_ends_before_the_grace_window_retires_its_timer() {
        let counter = AtomicU64::new(0);
        let proven = claim_generation(&counter);
        retire_unproven_generation(&counter, true);
        assert!(
            should_promote(
                counter.load(Ordering::SeqCst) == proven,
                HealthState::Connected,
                HealthState::Connected
            ),
            "a connection that survived the grace window keeps the promotion it earned"
        );

        let unproven = claim_generation(&counter);
        retire_unproven_generation(&counter, false);
        assert!(
            !should_promote(
                counter.load(Ordering::SeqCst) == unproven,
                HealthState::Connected,
                HealthState::Connected
            ),
            "a connection that ended early must not publish healthy_grab from its own timer"
        );
    }

    #[test]
    fn a_connection_claims_the_generation_it_stores() {
        let counter = AtomicU64::new(0);
        let first = claim_generation(&counter);
        assert_eq!(counter.load(Ordering::SeqCst), first);
        let second = claim_generation(&counter);
        assert_eq!(counter.load(Ordering::SeqCst), second);
        assert_ne!(first, second);
        // The timer armed for the latest connection promotes: the claimed id and
        // the stored id are the same, which is what the previous `fetch_add` got
        // wrong by claiming the id before the increment.
        assert!(should_promote(
            counter.load(Ordering::SeqCst) == second,
            HealthState::Connected,
            HealthState::Connected
        ));
    }

    #[test]
    fn grace_promotes_only_when_generation_and_from_state_match() {
        // grab grace: Connected -> HealthyGrab
        assert!(should_promote(
            true,
            HealthState::Connected,
            HealthState::Connected
        ));
        // stale generation must not promote
        assert!(!should_promote(
            false,
            HealthState::Connected,
            HealthState::Connected
        ));
        // moved off `from` (e.g. grab_failed arrived) must not promote
        assert!(!should_promote(
            true,
            HealthState::GrabFailed,
            HealthState::Connected
        ));
        // fallback grace: FallbackStarting -> DegradedListenFallback
        assert!(should_promote(
            true,
            HealthState::FallbackStarting,
            HealthState::FallbackStarting
        ));
        // a connection that already dropped (Failed) must not promote fallback
        assert!(!should_promote(
            true,
            HealthState::Failed,
            HealthState::FallbackStarting
        ));
    }

    #[test]
    fn failure_cap_triggers_at_threshold() {
        assert!(!failure_capped(0));
        assert!(!failure_capped(FAILURE_CAP - 1));
        assert!(failure_capped(FAILURE_CAP));
        assert!(failure_capped(FAILURE_CAP + 10));
    }

    #[test]
    fn backoff_grows_exponentially_then_slow_retries_when_capped() {
        // Exponential growth pre-cap (shift saturates at 0 for the first failure).
        assert_eq!(retry_backoff(0), Duration::from_millis(500));
        assert_eq!(retry_backoff(1), Duration::from_millis(500));
        assert_eq!(retry_backoff(2), Duration::from_millis(1000));
        assert_eq!(retry_backoff(3), Duration::from_millis(2000));
        assert_eq!(retry_backoff(4), Duration::from_millis(4000));
        // Never exceeds the ceiling before the cap kicks in.
        assert!(retry_backoff(FAILURE_CAP - 1) <= BACKOFF_CEILING);
        // Once capped, switch to the slow-retry auto-recovery interval.
        assert_eq!(retry_backoff(FAILURE_CAP), SLOW_RETRY_INTERVAL);
        assert_eq!(retry_backoff(FAILURE_CAP + 5), SLOW_RETRY_INTERVAL);
    }
}

/// The lifecycle serialization is platform-agnostic, and these live outside
/// the `macos`/`windows`-gated module above so the Linux unit-test job is
/// what runs them. They were in the gated module, where neither the CI
/// desktop unit-test job (ubuntu) nor the Windows clippy job ever executed
/// them.
#[cfg(test)]
mod lifecycle_tests {
    use super::{
        child_stdin_store, combo_store, lock, publish_child_stdin, stop_epoch, stop_listener_child,
        sync_combos,
    };
    use std::sync::atomic::Ordering;
    use std::sync::{Mutex, MutexGuard};

    /// Serialises every test in this module that touches `combo_store` or
    /// `child_stdin_store`.
    ///
    /// Both are process-global `OnceLock<Mutex<..>>`, and `cargo test` runs these tests
    /// concurrently in one process, so without this they interfere in both directions and
    /// neither failure has anything to do with the code under test:
    ///
    ///   * `a_stop_is_visible_to_a_spawn_in_flight` calls `stop_listener_child`, whose
    ///     first action after the epoch bump is to set the stdin slot to `None`. That
    ///     landing between the publishing test's call returning and its assertion failed it
    ///     for an unrelated reason.
    ///
    ///     An earlier version of this bullet also named
    ///     `stop_key_listener_is_idempotent`, which cannot interfere: it reaches
    ///     `stop_listener_child` only through `stop_listener_locked`, and that calls it
    ///     inside `if let Some(handle)` where the handle comes from
    ///     `listener_state().take()`. No unit test starts a listener -- `start_key_listener`
    ///     needs an `AppHandle` -- so the slot is always `None` and the call is unreachable
    ///     from there. It correctly does not take this lock either. Naming a racer that
    ///     cannot race is how a justification stops being checkable.
    ///   * the reverse, and worse: any sibling holding `combo_store` makes the ordering
    ///     test's `try_lock` fail, so `saw_combo_held` becomes true without the publisher
    ///     thread holding anything, and a test that cannot fail reports success.
    ///
    /// `with_lifecycle_lock` would only cover the one caller that takes it, so this is its
    /// own lock. It is taken by the test body only, never by a thread the test spawns: the
    /// ordering test holds the stdin store while its publisher waits for it, so a publisher
    /// that also wanted this lock would deadlock.
    static STORE_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn serialise_stores() -> MutexGuard<'static, ()> {
        lock(&STORE_TEST_LOCK)
    }

    /// The two locks must be taken in ONE order, and it is `combo_store` first.
    ///
    /// This is a property of `publish_child_stdin`, so the test drives that function
    /// rather than asserting anything about the source text. It discriminates: if the
    /// order were reversed, the publishing thread would block on `child_stdin_store`
    /// while holding nothing, and the `try_lock` below would succeed.
    ///
    /// It covers the ORDER and nothing else. It passes `None`, and `None` publishes
    /// `None`, so it says nothing about a handle arriving in the store -- which is what
    /// `a_real_handle_survives_into_the_store` is for, twelve lines below.
    ///
    /// It used to also claim the publishing half, which contradicted that test's own doc.
    #[test]
    fn overlapping_writers_take_the_stores_in_one_order() {
        let _serialised = serialise_stores();
        // Hold the stdin store so the publishing thread cannot get past it.
        let held = lock(child_stdin_store());

        let publisher = std::thread::spawn(|| publish_child_stdin(None));

        // The publisher must be blocked on the stdin store AND holding the combo store,
        // because that is the only order that makes the snapshot-and-write atomic.
        //
        // A deadline rather than a spin count: 200 `yield_now` calls can complete before
        // the other thread is ever scheduled on a loaded runner, which turns this into a
        // false failure. Two seconds is far longer than scheduling one thread needs, and
        // a real ordering inversion never satisfies the condition at all.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        let mut saw_combo_held = false;
        while std::time::Instant::now() < deadline {
            if combo_store().try_lock().is_err() {
                saw_combo_held = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        assert!(
            saw_combo_held,
            "the publishing thread does not hold combo_store while waiting for \
             child_stdin_store, so the stores are being taken in more than one order and \
             a same-order acquisition is exactly what would deadlock"
        );

        drop(held);
        publisher.join().expect("publisher thread");
    }

    /// A real handle must survive into the store.
    ///
    /// The ordering test cannot reach this: it passes `None`, and `None` publishes `None`,
    /// so a presence check cannot tell the two apart. A real `ChildStdin` is needed for
    /// that reason -- `cat` on unix and `cmd` on Windows, both present on a runner, neither
    /// talked to, and neither gated, which matters because the point of this module is
    /// that it is not behind a `cfg`.
    ///
    /// What this does NOT assert, and what the doc used to claim, is that the handle
    /// arrives under the same hold that wrote to it. That half has no test: the version
    /// this replaced installed the handle in one critical section and wrote in another,
    /// and it would satisfy every assertion here just as well, because by the time this
    /// runs both versions have returned. Observing the hold needs a pipe this test can read
    /// and a way to catch the write mid-flight, which is timing rather than a property.
    /// So the property is stated in the code that has it -- `publish_child_stdin`'s own
    /// doc comment -- and not claimed to be covered here.
    #[test]
    fn a_real_handle_survives_into_the_store() {
        let _serialised = serialise_stores();
        let mut helper = std::process::Command::new(if cfg!(windows) { "cmd" } else { "cat" })
            .stdin(std::process::Stdio::piped())
            .spawn()
            .expect("spawn a helper process to obtain a ChildStdin");
        let handle = helper.stdin.take().expect("piped stdin");

        // Put something in the store so the write is not skipped by an empty combo set.
        {
            let mut combos = lock(combo_store());
            combos.push(vec!["ctrl".to_string(), "shift".to_string()]);
        }

        publish_child_stdin(Some(handle));

        assert!(
            lock(child_stdin_store()).is_some(),
            "publish_child_stdin did not leave the handle in the store, so a stop could \
             take it away and the child would never be sent its combos"
        );

        // Leave the process-global state as the rest of the suite expects it.
        {
            let mut stdin_guard = lock(child_stdin_store());
            *stdin_guard = None;
        }
        {
            let mut combos = lock(combo_store());
            combos.clear();
        }
        let _ = helper.kill();
        let _ = helper.wait();
    }

    #[test]
    fn empty_sync_clears_the_saved_listener_grabs_for_local_data_reset() {
        let _serialised = serialise_stores();
        *lock(child_stdin_store()) = None;
        sync_combos(vec![vec!["ControlLeft".to_string(), "KeyO".to_string()]]);
        assert_eq!(
            *lock(combo_store()),
            vec![vec!["ControlLeft".to_string(), "KeyO".to_string()]]
        );

        sync_combos(Vec::new());

        assert!(
            lock(combo_store()).is_empty(),
            "clear's empty native sync must not leave a stale combo snapshot for the next listener"
        );
    }

    /// The decision the epoch exists to drive, tested directly.
    ///
    /// Driving it through `ensure_listener_child` needs a real spawned child, which a unit
    /// test should not own. The decision itself is pure, so it is extracted and tested
    /// here -- including the id comparison, which is the half a later edit could invert.
    #[test]
    fn a_spawn_is_discarded_only_when_a_stop_ran_and_the_child_is_still_ours() {
        // A stop during the spawn, and our child is the one published.
        assert!(super::should_discard_spawned_child(7, 8, Some(4242), 4242));

        // No stop during the spawn: never discard, however the ids line up.
        assert!(!super::should_discard_spawned_child(7, 7, Some(4242), 4242));

        // A stop ran, but another spawn's child is published: this one must not kill it.
        assert!(!super::should_discard_spawned_child(7, 8, Some(9999), 4242));

        // A stop ran and nothing is published at all: nothing to discard.
        assert!(!super::should_discard_spawned_child(7, 8, None, 4242));

        // The id comparison is the part that must not be written as a presence check.
        assert!(!super::should_discard_spawned_child(7, 8, Some(4243), 4242));
    }

    /// A stop must be visible to a spawn that is in flight.
    ///
    /// `stop_listener_child` clears the stdin slot and then takes and kills whatever
    /// `child_store` holds. A spawn keeps its `Child` in a local until it stores it, so a
    /// stop landing in that window finds nothing to kill -- and the spawn then publishes a
    /// process that nothing owns and that `sync_combos` cannot reach. The epoch is what
    /// makes that window visible; without it the counter is the whole mechanism and this
    /// is the only thing testing it.
    #[test]
    fn a_stop_is_visible_to_a_spawn_in_flight() {
        let _serialised = serialise_stores();
        let before = stop_epoch().load(Ordering::SeqCst);
        // With no child running this is a no-op beyond the bump, so it is safe to call
        // directly rather than through a spawn.
        stop_listener_child();
        assert_ne!(
            stop_epoch().load(Ordering::SeqCst),
            before,
            "stop_listener_child must bump the epoch, or a spawn that is between \
             reading it and storing its child cannot tell that it was asked to stop"
        );
    }

    /// Regression test for issue #488: the Windows resume path restarts the
    /// listener (`start_key_listener`) after sleep/wake or session unlock, and
    /// may be asked to do so twice in quick succession by two wake
    /// notifications. The platform-agnostic entry point must therefore be safe
    /// to call twice in a row.
    ///
    /// The start half needs an `AppHandle` and spawns a child process, so
    /// what is under test here is the serialization both halves run inside:
    /// every entry point goes through `with_lifecycle_lock`, and that is
    /// what stops two overlapping transitions from each seeing "nothing to
    /// stop" and both spawning. The test drives that same function
    /// concurrently and fails if the critical section is not exclusive.
    #[test]
    fn overlapping_listener_transitions_are_serialized() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let inside = Arc::new(AtomicBool::new(false));
        let overlapped = Arc::new(AtomicBool::new(false));

        let mut threads = Vec::new();
        for _ in 0..8 {
            let inside = inside.clone();
            let overlapped = overlapped.clone();
            threads.push(std::thread::spawn(move || {
                for _ in 0..500 {
                    super::with_lifecycle_lock(|| {
                        if inside.swap(true, Ordering::SeqCst) {
                            overlapped.store(true, Ordering::SeqCst);
                        }
                        // Hold the section long enough that an unguarded
                        // transition is certain to be found inside it.
                        std::thread::sleep(std::time::Duration::from_micros(50));
                        inside.store(false, Ordering::SeqCst);
                    });
                }
            }));
        }
        for thread in threads {
            thread.join().expect("lifecycle thread panicked");
        }

        assert!(
            !overlapped.load(Ordering::SeqCst),
            "two listener transitions ran inside the lifecycle section at once, so a \
             restart could observe an empty slot and orphan the running listener"
        );
    }

    /// A stop with nothing running must stay harmless, which is the state a
    /// duplicate `desktop_resume` finds when the first restart has already
    /// finished.
    #[test]
    fn stop_key_listener_is_idempotent() {
        assert!(super::stop_key_listener().is_ok());
        assert!(super::stop_key_listener().is_ok());
        assert!(super::stop_key_listener().is_ok());
    }
}
