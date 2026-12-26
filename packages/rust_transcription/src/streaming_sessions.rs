use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

use crate::errors::ApiError;
use crate::models::WhisperModel;
use crate::transcription::{InferenceCancel, TranscriptionSegment};

/// A session that stops receiving chunks is almost certainly a crashed or
/// disconnected client — it will never be finalized, so its audio buffer must
/// not sit in memory forever. Ten minutes of no activity marks it stale.
#[cfg(not(test))]
const SESSION_IDLE_TTL: Duration = Duration::from_secs(10 * 60);
#[cfg(test)]
const SESSION_IDLE_TTL: Duration = Duration::from_millis(50);

/// An in-flight inference whose handler was dropped still stops at its own
/// deadline. This TTL only bounds the registry entry a dropped handler leaves
/// behind, so a cancel arriving much later cannot resurrect it.
/// Longer than the 10 minute maximum inference timeout so a cancel handle is
/// still reachable while the engine's own deadline is expiring.
const IN_FLIGHT_TTL: Duration = Duration::from_secs(12 * 60);

/// A completed finalize result is replayable for this long, so a retry after a
/// lost response returns the transcript instead of `session_not_found`. The
/// desktop sends at most one immediate retry, so two minutes covers it. A
/// client that retries after this window gets `session_not_found` and starts a
/// new session.
const COMPLETED_TTL: Duration = Duration::from_secs(2 * 60);

/// How often the background sweeper evicts stale sessions. Runs independently
/// of `finalize`/`remove` so dropped clients cannot leak buffered samples.
const SWEEP_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub struct BufferedTranscriptionSession {
    pub model: WhisperModel,
    pub sample_rate: u32,
    pub language: Option<String>,
    pub initial_prompt: Option<String>,
    pub device_id: Option<String>,
    pub hallucination_filter_enabled: bool,
    pub samples: Vec<f32>,
    /// Last time the session was created or received samples. Drives TTL
    /// eviction; deliberately not refreshed by reads until the buffer is taken.
    pub last_activity: Instant,
}

#[derive(Debug, Clone)]
pub struct BufferedTranscriptionSessionInput {
    pub model: WhisperModel,
    pub sample_rate: u32,
    pub language: Option<String>,
    pub initial_prompt: Option<String>,
    pub device_id: Option<String>,
    pub hallucination_filter_enabled: bool,
}

/// A completed finalize, retained briefly so a retry can replay it.
#[derive(Debug, Clone)]
pub struct FinalizeResult {
    pub model: WhisperModel,
    pub text: String,
    pub inference_device: String,
    pub segments: Vec<TranscriptionSegment>,
    pub duration_ms: u128,
}

/// The outcome of one inference, kept typed so a replay returns the status,
/// code and message the first request produced instead of re-deciding them
/// from rendered text.
pub type InferenceOutcome = Result<FinalizeResult, ApiError>;

/// What a finalize request found for its session id.
pub enum FinalizeClaim {
    /// This request owns the session and must run inference.
    Run(BufferedTranscriptionSession, InferenceCancel),
    /// Another request is already running inference. Wait for its result
    /// instead of starting a second native run.
    Wait(oneshot::Receiver<InferenceOutcome>),
    /// The inference finished and its outcome is still replayable. A failure
    /// is replayed too, so a retry after a deadline returns the same status and
    /// code instead of a misleading 404 for a session that did finish.
    Complete(InferenceOutcome),
}

#[derive(Default)]
struct SessionStore {
    sessions: HashMap<Uuid, BufferedTranscriptionSession>,
    /// Finalize requests currently running native inference, keyed by the
    /// session id the client still holds. A `DELETE` on that id signals the
    /// abort flag so the native task stops instead of running unowned.
    in_flight: HashMap<Uuid, InFlightInference>,
    /// Results of finished finalizes, replayed for a retry that lost the
    /// response. Bounded by [`COMPLETED_TTL`].
    completed: HashMap<Uuid, CompletedInference>,
    /// Last time any eviction pass ran. The periodic sweeper owns cleanup;
    /// session creation only evicts opportunistically, and at most once per
    /// [`SWEEP_INTERVAL`] so a creation burst doesn't pay for a full map scan
    /// on every call while still capping how much abandoned state can pile up
    /// between sweeper ticks.
    last_eviction: Option<Instant>,
}

struct InFlightInference {
    cancel: InferenceCancel,
    started: Instant,
    waiters: Vec<oneshot::Sender<InferenceOutcome>>,
}

struct CompletedInference {
    result: InferenceOutcome,
    completed_at: Instant,
}

impl SessionStore {
    fn evict_stale(&mut self) -> usize {
        let now = Instant::now();
        let before = self.sessions.len();
        self.sessions.retain(|_, session| {
            now.checked_duration_since(session.last_activity)
                .is_none_or(|d| d < SESSION_IDLE_TTL)
        });
        self.in_flight.retain(|_, inference| {
            now.checked_duration_since(inference.started)
                .is_none_or(|d| d < IN_FLIGHT_TTL)
        });
        self.completed.retain(|_, completed| {
            now.checked_duration_since(completed.completed_at)
                .is_none_or(|d| d < COMPLETED_TTL)
        });
        self.last_eviction = Some(now);
        before - self.sessions.len()
    }

    fn evict_stale_at_most_once_per_interval(&mut self) {
        let due = self
            .last_eviction
            .map(|last| last.elapsed() >= SWEEP_INTERVAL)
            .unwrap_or(true);
        if due {
            self.evict_stale();
        }
    }
}

#[derive(Clone, Default)]
pub struct TranscriptionSessionRegistry {
    inner: Arc<Mutex<SessionStore>>,
}

impl TranscriptionSessionRegistry {
    pub async fn create(&self, input: BufferedTranscriptionSessionInput) -> Uuid {
        let session_id = Uuid::new_v4();
        let session = BufferedTranscriptionSession {
            model: input.model,
            sample_rate: input.sample_rate,
            language: input.language,
            initial_prompt: input.initial_prompt,
            device_id: input.device_id,
            hallucination_filter_enabled: input.hallucination_filter_enabled,
            samples: Vec::new(),
            last_activity: Instant::now(),
        };

        let mut store = self.inner.lock().await;
        // Opportunistic eviction while we already hold the lock — gated to at
        // most one pass per sweep interval so creation bursts don't scan the
        // whole registry on every call; the periodic sweeper owns cleanup.
        store.evict_stale_at_most_once_per_interval();
        store.sessions.insert(session_id, session);
        session_id
    }

    pub async fn append_samples(&self, session_id: Uuid, samples: Vec<f32>) -> Option<usize> {
        let mut store = self.inner.lock().await;
        let session = store.sessions.get_mut(&session_id)?;
        session.samples.extend(samples);
        session.last_activity = Instant::now();
        Some(session.samples.len())
    }

    /// Claims a finalize. A completed result is replayed, a request already in
    /// flight is joined instead of started twice, and a new session is removed
    /// and registered under the cancellation token in one critical section.
    pub async fn take_for_finalize(&self, session_id: Uuid) -> Option<FinalizeClaim> {
        let mut store = self.inner.lock().await;
        if let Some(completed) = store.completed.get(&session_id) {
            return Some(FinalizeClaim::Complete(completed.result.clone()));
        }
        if let Some(in_flight) = store.in_flight.get_mut(&session_id) {
            let (sender, receiver) = oneshot::channel();
            in_flight.waiters.push(sender);
            return Some(FinalizeClaim::Wait(receiver));
        }
        let session = store.sessions.remove(&session_id)?;
        let cancel = InferenceCancel::default();
        store.in_flight.insert(
            session_id,
            InFlightInference {
                cancel: cancel.clone(),
                started: Instant::now(),
                waiters: Vec::new(),
            },
        );
        Some(FinalizeClaim::Run(session, cancel))
    }

    /// Stores the result for replay and wakes any request that joined while
    /// this one was running.
    pub async fn complete(&self, session_id: Uuid, result: FinalizeResult) {
        let mut store = self.inner.lock().await;
        // A `DELETE` removes the in-flight entry first. If it is gone, the
        // client cancelled this session, so do not resurrect a result it
        // already deleted.
        let Some(in_flight) = store.in_flight.remove(&session_id) else {
            return;
        };
        for waiter in in_flight.waiters {
            let _ = waiter.send(Ok(result.clone()));
        }
        store.completed.insert(
            session_id,
            CompletedInference {
                result: Ok(result),
                completed_at: Instant::now(),
            },
        );
        store.evict_stale();
    }

    /// Removes the in-flight entry, reports the failure to joined requests and
    /// caches the failure so a retry inside the replay window returns the same
    /// error instead of `session_not_found`.
    pub async fn fail(&self, session_id: Uuid, error: ApiError) {
        let mut store = self.inner.lock().await;
        // Only a still-running session caches a failure. The handler's drop
        // guard runs after `complete`, and a late failure must not overwrite a
        // successful result.
        let Some(in_flight) = store.in_flight.remove(&session_id) else {
            return;
        };
        for waiter in in_flight.waiters {
            let _ = waiter.send(Err(error.clone()));
        }
        store.completed.insert(
            session_id,
            CompletedInference {
                result: Err(error),
                completed_at: Instant::now(),
            },
        );
        store.evict_stale();
    }

    /// Drops the in-flight entry after the handler finished on its own.
    #[cfg(test)]
    pub async fn finish_inference(&self, session_id: Uuid) {
        let mut store = self.inner.lock().await;
        store.in_flight.remove(&session_id);
    }

    /// Removes a buffered session or cancels its running inference.
    ///
    /// Returns true when either happened, so a `DELETE` that arrives while
    /// finalize is already inferring reports success and stops the native task
    /// instead of leaving it running with no owner.
    pub async fn remove(&self, session_id: Uuid) -> bool {
        let mut store = self.inner.lock().await;
        let removed_session = store.sessions.remove(&session_id).is_some();
        let removed_completed = store.completed.remove(&session_id).is_some();
        let cancelled_inference = match store.in_flight.remove(&session_id) {
            Some(inference) => {
                inference.cancel.cancel();
                true
            }
            None => false,
        };
        removed_session || removed_completed || cancelled_inference
    }

    /// Evict sessions that have been idle past [`SESSION_IDLE_TTL`], returning
    /// how many were dropped.
    pub async fn sweep_stale(&self) -> usize {
        let mut store = self.inner.lock().await;
        store.evict_stale()
    }

    /// Periodic stale-session eviction. Call once from a Tokio runtime context
    /// (the sidecar server); the task lives for the process lifetime.
    pub fn spawn_sweeper(&self) {
        let registry = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(SWEEP_INTERVAL);
            // The first tick fires immediately; skip it so startup work isn't
            // sweep-shaped noise.
            interval.tick().await;
            loop {
                interval.tick().await;
                let evicted = registry.sweep_stale().await;
                if evicted > 0 {
                    tracing::info!(
                        evicted,
                        "evicted stale transcription sessions after idle TTL"
                    );
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use axum::response::IntoResponse;

    use super::*;

    fn dummy_input() -> BufferedTranscriptionSessionInput {
        BufferedTranscriptionSessionInput {
            model: WhisperModel::Tiny,
            sample_rate: 16_000,
            language: None,
            initial_prompt: None,
            device_id: None,
            hallucination_filter_enabled: true,
        }
    }

    #[tokio::test]
    async fn stale_sessions_are_evicted_on_sweep() {
        let registry = TranscriptionSessionRegistry::default();
        let stale_id = registry.create(dummy_input()).await;

        tokio::time::sleep(Duration::from_millis(60)).await;

        let fresh_id = registry.create(dummy_input()).await;

        assert_eq!(registry.sweep_stale().await, 1);
        assert!(registry.take_for_finalize(fresh_id).await.is_some());
        assert!(registry.take_for_finalize(stale_id).await.is_none());
    }

    #[tokio::test]
    async fn append_refreshes_activity() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;

        tokio::time::sleep(Duration::from_millis(30)).await;

        assert!(registry
            .append_samples(session_id, vec![0.0, 0.0])
            .await
            .is_some());

        tokio::time::sleep(Duration::from_millis(30)).await;

        assert_eq!(registry.sweep_stale().await, 0);
        assert!(registry.take_for_finalize(session_id).await.is_some());
    }

    #[tokio::test]
    async fn delete_cancels_an_in_flight_finalize() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;

        let FinalizeClaim::Run(_, cancel) = registry
            .take_for_finalize(session_id)
            .await
            .expect("session must exist")
        else {
            panic!("expected a run claim");
        };
        assert!(!cancel.is_cancelled());

        assert!(registry.remove(session_id).await);
        assert!(cancel.is_cancelled());

        // A second delete has nothing left to do and must not report success.
        assert!(!registry.remove(session_id).await);
    }

    #[tokio::test]
    async fn finishing_inference_drops_the_cancel_handle() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;

        let FinalizeClaim::Run(_, cancel) = registry
            .take_for_finalize(session_id)
            .await
            .expect("session must exist")
        else {
            panic!("expected a run claim");
        };
        registry.finish_inference(session_id).await;

        assert!(!registry.remove(session_id).await);
        assert!(!cancel.is_cancelled());
    }

    fn dummy_result() -> FinalizeResult {
        FinalizeResult {
            model: WhisperModel::Tiny,
            text: "hello".to_string(),
            inference_device: "CPU".to_string(),
            segments: Vec::new(),
            duration_ms: 12,
        }
    }

    #[tokio::test]
    async fn completed_finalize_is_replayed() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;

        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));
        registry.complete(session_id, dummy_result()).await;

        match registry.take_for_finalize(session_id).await {
            Some(FinalizeClaim::Complete(Ok(result))) => assert_eq!(result.text, "hello"),
            _ => panic!("expected a completed claim"),
        }
    }

    #[tokio::test]
    async fn a_retry_waits_for_the_in_flight_result() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));

        let Some(FinalizeClaim::Wait(receiver)) = registry.take_for_finalize(session_id).await
        else {
            panic!("expected a wait claim");
        };
        registry.complete(session_id, dummy_result()).await;

        let result = receiver.await.expect("waiter must receive a result");
        assert_eq!(result.expect("result must be Ok").text, "hello");
    }

    #[tokio::test]
    async fn a_failed_finalize_notifies_waiters() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));

        let Some(FinalizeClaim::Wait(receiver)) = registry.take_for_finalize(session_id).await
        else {
            panic!("expected a wait claim");
        };
        registry
            .fail(
                session_id,
                ApiError::internal("transcription_failed", "boom"),
            )
            .await;

        let result = receiver.await.expect("waiter must receive a result");
        assert_eq!(
            result.expect_err("result must be Err").message(),
            "boom",
            "a joined request reads the failure its owner recorded"
        );
    }

    #[tokio::test]
    async fn a_failed_finalize_is_replayed() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));
        registry
            .fail(
                session_id,
                ApiError::gateway_timeout("inference_timeout", "inference timed out"),
            )
            .await;

        match registry.take_for_finalize(session_id).await {
            Some(FinalizeClaim::Complete(Err(error))) => {
                assert_eq!(error.message(), "inference timed out");
                assert_eq!(
                    error.into_response().status(),
                    axum::http::StatusCode::GATEWAY_TIMEOUT,
                    "the replay keeps the status the first request answered with"
                );
            }
            _ => panic!("expected a replayed failure"),
        }
    }

    #[tokio::test]
    async fn delete_removes_a_completed_result() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));
        registry.complete(session_id, dummy_result()).await;

        assert!(registry.remove(session_id).await);
        assert!(registry.take_for_finalize(session_id).await.is_none());
    }

    #[tokio::test]
    async fn a_delete_before_completion_does_not_replay_a_result() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));
        assert!(registry.remove(session_id).await);

        registry.complete(session_id, dummy_result()).await;
        assert!(registry.take_for_finalize(session_id).await.is_none());
    }

    #[tokio::test]
    async fn a_late_failure_does_not_overwrite_a_result() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));
        registry.complete(session_id, dummy_result()).await;
        registry
            .fail(
                session_id,
                ApiError::internal("transcription_failed", "late"),
            )
            .await;

        match registry.take_for_finalize(session_id).await {
            Some(FinalizeClaim::Complete(Ok(result))) => assert_eq!(result.text, "hello"),
            _ => panic!("a late failure replaced the result"),
        }
    }

    #[tokio::test]
    async fn finalize_after_delete_does_not_start_inference() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;

        assert!(registry.remove(session_id).await);
        assert!(registry.take_for_finalize(session_id).await.is_none());
    }
}
