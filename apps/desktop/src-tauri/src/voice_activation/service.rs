use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::voice_activation::state::VaState;
use crate::voice_activation::worker::WorkerHandle;

/// Holds the running worker so a start replaces the previous one and a stop
/// releases the audio tap. The generation counter lets a stop invalidate a
/// start whose blocking transcriber build was still in flight.
#[derive(Default)]
pub struct VoiceActivationState {
    worker: Mutex<Option<WorkerHandle>>,
    generation: AtomicU64,
}

impl VoiceActivationState {
    /// Replaces the worker only if `generation` is still current, and installs
    /// the audio tap under the same lock. Installing here, rather than at the
    /// call site, stops a stale start from overwriting a newer worker's tap:
    /// the loser is stopped and never installs.
    pub fn replace_if_current<F: FnOnce()>(
        &self,
        worker: WorkerHandle,
        generation: u64,
        install_tap: F,
    ) -> bool {
        let mut guard = self.worker.lock().unwrap();
        if self.generation.load(Ordering::SeqCst) != generation {
            drop(guard);
            worker.stop();
            return false;
        }
        if let Some(previous) = guard.replace(worker) {
            previous.stop();
        }
        install_tap();
        true
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    pub fn bump_generation(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    /// Stops the running worker and returns its final state, so a caller can
    /// decide whether a take still needs closing after the join. `None` means no
    /// worker was running.
    pub fn stop(&self) -> Option<VaState> {
        let worker = self.worker.lock().unwrap().take();
        worker.map(|worker| worker.stop())
    }

    pub fn decline(&self) -> bool {
        let guard = self.worker.lock().unwrap();
        match guard.as_ref() {
            Some(worker) => {
                worker.decline();
                true
            }
            None => false,
        }
    }

    pub fn status(&self) -> String {
        self.worker.lock().unwrap().as_ref().map_or_else(
            || "Disabled".to_owned(),
            |worker| format!("{:?}", worker.state()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::VoiceActivationState;

    #[test]
    fn generation_starts_at_zero() {
        assert_eq!(VoiceActivationState::default().generation(), 0);
    }

    #[test]
    fn bump_generation_advances_by_one() {
        let state = VoiceActivationState::default();
        state.bump_generation();
        assert_eq!(state.generation(), 1);
        state.bump_generation();
        assert_eq!(state.generation(), 2);
    }

    #[test]
    fn stop_without_a_worker_returns_none() {
        assert!(VoiceActivationState::default().stop().is_none());
    }

    #[test]
    fn status_without_a_worker_is_disabled() {
        assert_eq!(VoiceActivationState::default().status(), "Disabled");
    }
}
