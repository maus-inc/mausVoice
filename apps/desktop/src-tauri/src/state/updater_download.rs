use std::sync::{Arc, Mutex, PoisonError};

use tokio::sync::watch;

/// The live transfer: the renderer's operation id, and the sender whose
/// receiver the download future selects on to be abandoned.
type ActiveDownload = (u64, watch::Sender<bool>);

/// The cancellation handle for the one updater download this process may run.
///
/// `tauri-plugin-updater` 2.10.1 streams the package into memory and verifies
/// its signature only after the last chunk, so dropping the download future is
/// a safe cancellation: no partial file survives, the installer is never
/// handed to the OS, and the trust check simply never runs. The plugin exposes
/// no cancel API, so the app keeps the one signal the download future selects
/// on.
///
/// Single-flight is structural rather than advisory. A second `begin` while a
/// transfer is live is refused, and the slot is only released when the
/// cancelled task itself reports `finish`, so a cancel cannot hand the slot to
/// a retry while the old transfer is still unwinding.
#[derive(Clone, Default)]
pub struct UpdaterDownloads(Arc<Mutex<Option<ActiveDownload>>>);

impl UpdaterDownloads {
    /// Registers `operation` and returns the receiver its download selects on,
    /// or `None` when another transfer is still live.
    ///
    /// A sender whose receiver has been dropped belongs to a task that finished
    /// without reporting, which is the only way this slot can be left occupied
    /// with nothing running. Treating that as live would block every later
    /// attempt for the life of the process.
    pub fn begin(&self, operation: u64) -> Option<watch::Receiver<bool>> {
        let mut slot = self.lock();
        if let Some((_, active)) = slot.as_ref() {
            if !active.is_closed() {
                return None;
            }
        }
        let (sender, receiver) = watch::channel(false);
        *slot = Some((operation, sender));
        Some(receiver)
    }

    /// Signals the transfer registered under `operation`.
    ///
    /// Returns `false` for an id that is not the live operation, so a cancel
    /// that arrives after the transfer finished cannot stop the retry that
    /// already replaced it.
    pub fn cancel(&self, operation: u64) -> bool {
        let slot = self.lock();
        match slot.as_ref() {
            Some((active, sender)) if *active == operation => sender.send(true).is_ok(),
            _ => false,
        }
    }

    /// Releases the slot for `operation`, ignoring a task that was superseded.
    pub fn finish(&self, operation: u64) {
        let mut slot = self.lock();
        if slot
            .as_ref()
            .is_some_and(|(active, _)| *active == operation)
        {
            *slot = None;
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<ActiveDownload>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::UpdaterDownloads;

    #[test]
    fn a_live_transfer_holds_the_slot_against_a_second_download() {
        let downloads = UpdaterDownloads::default();
        let receiver = downloads.begin(1).expect("first transfer starts");
        assert!(downloads.begin(2).is_none());

        downloads.finish(1);
        drop(receiver);
        assert!(downloads.begin(2).is_some());
    }

    #[test]
    fn cancel_reaches_the_matching_operation_and_no_other() {
        let downloads = UpdaterDownloads::default();
        let mut receiver = downloads.begin(7).expect("transfer starts");

        assert!(!downloads.cancel(6));
        assert!(downloads.cancel(7));
        assert!(*receiver.borrow_and_update());
    }

    #[test]
    fn a_superseded_finish_leaves_the_new_transfer_alone() {
        let downloads = UpdaterDownloads::default();
        let first = downloads.begin(1).expect("first transfer starts");
        downloads.finish(1);
        drop(first);

        let _second = downloads.begin(2).expect("second transfer starts");
        downloads.finish(1);
        assert!(downloads.begin(3).is_none());
    }

    #[test]
    fn a_slot_abandoned_without_finish_does_not_block_later_attempts() {
        let downloads = UpdaterDownloads::default();
        let abandoned = downloads.begin(1).expect("first transfer starts");
        drop(abandoned);

        assert!(downloads.begin(2).is_some());
    }
}
