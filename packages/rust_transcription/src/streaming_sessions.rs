use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::Mutex;
use uuid::Uuid;

use crate::models::WhisperModel;
use crate::transcription::InferenceCancel;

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

#[derive(Default)]
struct SessionStore {
    sessions: HashMap<Uuid, BufferedTranscriptionSession>,
    /// Finalize requests currently running native inference, keyed by the
    /// session id the client still holds. A `DELETE` on that id signals the
    /// abort flag so the native task stops instead of running unowned.
    in_flight: HashMap<Uuid, InFlightInference>,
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

    /// Removes the session and registers its in-flight cancellation in one
    /// critical section. A `DELETE` that lands after this call finds the token
    /// and cancels; one that lands before it removes the session, so finalize
    /// gets `None` instead of starting work for a client that already left.
    pub async fn take_for_finalize(
        &self,
        session_id: Uuid,
    ) -> Option<(BufferedTranscriptionSession, InferenceCancel)> {
        let mut store = self.inner.lock().await;
        let session = store.sessions.remove(&session_id)?;
        let cancel = InferenceCancel::default();
        store.in_flight.insert(
            session_id,
            InFlightInference {
                cancel: cancel.clone(),
                started: Instant::now(),
            },
        );
        Some((session, cancel))
    }

    /// Drops the in-flight entry after the handler finished on its own.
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
        let cancelled_inference = match store.in_flight.remove(&session_id) {
            Some(inference) => {
                inference.cancel.cancel();
                true
            }
            None => false,
        };
        removed_session || cancelled_inference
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

        let (_, cancel) = registry
            .take_for_finalize(session_id)
            .await
            .expect("session must exist");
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

        let (_, cancel) = registry
            .take_for_finalize(session_id)
            .await
            .expect("session must exist");
        registry.finish_inference(session_id).await;

        assert!(!registry.remove(session_id).await);
        assert!(!cancel.is_cancelled());
    }

    #[tokio::test]
    async fn finalize_after_delete_does_not_start_inference() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry.create(dummy_input()).await;

        assert!(registry.remove(session_id).await);
        assert!(registry.take_for_finalize(session_id).await.is_none());
    }
}
