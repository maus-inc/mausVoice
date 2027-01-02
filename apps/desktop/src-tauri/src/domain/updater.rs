use serde::Serialize;

/// Progress for an in-flight updater download.
///
/// Carries the renderer's operation id so a listener can ignore a transfer it
/// no longer owns, and so a late event from a cancelled operation cannot move
/// the progress bar of the retry that replaced it.
pub const EVT_UPDATER_DOWNLOAD: &str = "updater_download";

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterDownloadProgress {
    pub operation: u64,
    pub downloaded_bytes: u64,
    /// `None` until the server reports a `Content-Length`. The renderer draws an
    /// indeterminate ring rather than inventing a total.
    pub total_bytes: Option<u64>,
}

/// The outcome of one download attempt.
///
/// `bytes_rid` names the resource holding the verified package, or `None` when
/// the transfer was cancelled. A cancelled attempt leaves no bytes resource and
/// never reaches signature verification or installation.
#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterDownloadOutcome {
    pub bytes_rid: Option<u32>,
}
