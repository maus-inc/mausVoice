use tokio::sync::Mutex;

use crate::system::link::HostHandle;

/// Owns the running Link v2 host. The host is started explicitly from the
/// settings surface so the port and TLS identity are not opened on launch.
#[derive(Default)]
pub struct LinkHostState {
    pub(crate) inner: Mutex<Option<HostHandle>>,
}

impl LinkHostState {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn set(&self, host: HostHandle) {
        *self.inner.lock().await = Some(host);
    }

    pub async fn take(&self) -> Option<HostHandle> {
        self.inner.lock().await.take()
    }

    pub async fn is_running(&self) -> bool {
        self.inner.lock().await.is_some()
    }
}
