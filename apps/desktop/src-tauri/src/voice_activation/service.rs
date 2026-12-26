use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::voice_activation::lock_or_recover;
use crate::voice_activation::state::RetiredWorker;
use crate::voice_activation::worker::WorkerHandle;

/// What one start did with the worker it was given.
#[derive(Debug)]
pub struct ReplaceOutcome {
    /// Whether this start installed its worker and tap.
    pub accepted: bool,
    /// Whether the worker it replaced owned a take at the moment it retired.
    /// That take has no stop phrase detector now, so the caller closes it.
    pub retired_take: bool,
}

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
    ///
    /// `install_tap` must return within its own deadline. A capture worker that
    /// wedges in a driver call would otherwise hold this mutex for as long as the
    /// wedge lasts, and `status()` and `stop()` behind it would never run. An
    /// install that fails leaves the previous worker and its tap in place and
    /// returns the failure, so the caller reports a start that did not happen.
    pub fn replace_if_current<F: FnOnce() -> Result<(), String>>(
        &self,
        worker: WorkerHandle,
        generation: u64,
        install_tap: F,
    ) -> Result<ReplaceOutcome, String> {
        let previous = {
            let mut guard = lock_or_recover(&self.worker);
            if self.generation.load(Ordering::SeqCst) != generation {
                drop(guard);
                worker.stop();
                return Ok(ReplaceOutcome {
                    accepted: false,
                    retired_take: false,
                });
            }
            if let Err(error) = install_tap() {
                drop(guard);
                worker.stop();
                return Err(error);
            }
            guard.replace(worker)
        };
        // Retirement happens after the lock is released. Stopping the old worker
        // can wait on a device call, and holding the worker mutex across it would
        // block every other reader, including the wipe and the stop path. The new
        // worker and its tap are already installed, and the tap swap disconnected
        // the old worker's audio, so it cannot act on new samples while it
        // finishes.
        let retired_take = previous
            .map(|previous| previous.stop().owns_take)
            .unwrap_or(false);
        Ok(ReplaceOutcome {
            accepted: true,
            retired_take,
        })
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
    pub fn stop(&self) -> Option<RetiredWorker> {
        let worker = lock_or_recover(&self.worker).take();
        worker.map(|worker| worker.stop())
    }

    pub fn decline(&self) -> bool {
        let guard = lock_or_recover(&self.worker);
        match guard.as_ref() {
            Some(worker) => {
                worker.decline();
                true
            }
            None => false,
        }
    }

    pub fn status(&self) -> String {
        lock_or_recover(&self.worker).as_ref().map_or_else(
            || "Disabled".to_owned(),
            |worker| format!("{:?}", worker.state()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::VoiceActivationState;
    use crate::voice_activation::state::VaState;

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
    fn a_stale_start_installs_no_worker_and_no_tap() {
        // Regression: a clear or stop that bumps the generation while a start is
        // opening its stream must make that start fail, not install its worker
        // or tap. The caller reads the false return to close the stream it
        // opened and report the start as failed.
        let state = VoiceActivationState::default();
        let generation = state.generation();
        state.bump_generation();
        let mut installed = false;
        let outcome = state
            .replace_if_current(
                crate::voice_activation::worker::WorkerHandle::idle_for_test(),
                generation,
                || {
                    installed = true;
                    Ok(())
                },
            )
            .expect("a stale start installs nothing and reports no error");
        assert!(!outcome.accepted, "a stale start must not be accepted");
        assert!(!outcome.retired_take, "a stale start retires nothing");
        assert!(!installed, "a stale start must not install its tap");
        assert_eq!(state.status(), "Disabled");
    }

    #[test]
    fn a_current_start_installs_its_worker_and_tap() {
        let state = VoiceActivationState::default();
        let generation = state.generation();
        let mut installed = false;
        let outcome = state
            .replace_if_current(
                crate::voice_activation::worker::WorkerHandle::idle_for_test(),
                generation,
                || {
                    installed = true;
                    Ok(())
                },
            )
            .expect("a current start installs its tap");
        assert!(outcome.accepted);
        assert!(!outcome.retired_take);
        assert!(installed);
    }

    #[test]
    fn replacing_a_worker_that_owns_a_take_reports_the_take() {
        // A take the retired worker owned has no stop phrase detector once the
        // replacement arms, so the caller has to close it.
        let state = VoiceActivationState::default();
        let generation = state.generation();
        let first = state
            .replace_if_current(
                crate::voice_activation::worker::WorkerHandle::for_test(VaState::Dictating),
                generation,
                || Ok(()),
            )
            .expect("the first start installs its tap");
        assert!(first.accepted);
        assert!(!first.retired_take);

        let outcome = state
            .replace_if_current(
                crate::voice_activation::worker::WorkerHandle::idle_for_test(),
                generation,
                || Ok(()),
            )
            .expect("the replacement start installs its tap");
        assert!(outcome.accepted);
        assert!(outcome.retired_take);
    }

    #[test]
    fn a_failed_tap_install_keeps_the_previous_worker_and_reports_the_failure() {
        // A capture worker that wedges during the tap install must fail the start
        // rather than leave the service holding a worker with no audio, and the
        // previous worker must keep both its slot and its tap.
        let state = VoiceActivationState::default();
        let generation = state.generation();
        state
            .replace_if_current(
                crate::voice_activation::worker::WorkerHandle::for_test(VaState::Armed),
                generation,
                || Ok(()),
            )
            .expect("the first start installs its tap");

        let failure = state
            .replace_if_current(
                crate::voice_activation::worker::WorkerHandle::idle_for_test(),
                generation,
                || Err("recording worker did not answer within 500ms".to_owned()),
            )
            .expect_err("a failed install must be reported");
        assert_eq!(failure, "recording worker did not answer within 500ms");
        assert_eq!(
            state.status(),
            "Armed",
            "the previous worker must still own the slot"
        );
    }

    #[test]
    fn status_without_a_worker_is_disabled() {
        assert_eq!(VoiceActivationState::default().status(), "Disabled");
    }
}
