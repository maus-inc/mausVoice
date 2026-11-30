use std::sync::Mutex;

use crate::voice_activation::worker::WorkerHandle;

/// Holds the running worker so a start replaces the previous one and a stop
/// releases the audio tap.
#[derive(Default)]
pub struct VoiceActivationState {
    worker: Mutex<Option<WorkerHandle>>,
}

impl VoiceActivationState {
    pub fn replace(&self, worker: WorkerHandle) {
        if let Some(previous) = self.worker.lock().unwrap().replace(worker) {
            previous.stop();
        }
    }

    pub fn stop(&self) -> bool {
        let worker = self.worker.lock().unwrap().take();
        match worker {
            Some(worker) => {
                worker.stop();
                true
            }
            None => false,
        }
    }

    pub fn status(&self) -> String {
        self.worker
            .lock()
            .unwrap()
            .as_ref()
            .map(|worker| format!("{:?}", worker.state()))
            .unwrap_or_else(|| "Disabled".to_owned())
    }
}
