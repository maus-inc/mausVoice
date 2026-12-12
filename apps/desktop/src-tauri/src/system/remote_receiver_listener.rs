use crate::state::RemoteReceiverState;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

// Notify waiters only after the listening socket has actually been dropped,
// including when the accept task is cancelled or unwinds.
pub(super) struct ListenerLease {
    listener: Option<TcpListener>,
    closed: watch::Sender<bool>,
    state: RemoteReceiverState,
    generation: u64,
}

impl ListenerLease {
    pub(super) fn new(
        listener: TcpListener,
        closed: watch::Sender<bool>,
        state: RemoteReceiverState,
        generation: u64,
    ) -> Self {
        Self {
            listener: Some(listener),
            closed,
            state,
            generation,
        }
    }

    pub(super) async fn accept(&self) -> std::io::Result<(TcpStream, std::net::SocketAddr)> {
        self.listener
            .as_ref()
            .expect("listener is present until lease drop")
            .accept()
            .await
    }
}

impl Drop for ListenerLease {
    fn drop(&mut self) {
        self.state.stop_if_generation(self.generation);
        drop(self.listener.take());
        let _ = self.closed.send(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn unexpected_listener_exit_clears_status_before_notifying_and_allows_rebind() {
        let state = RemoteReceiverState::new();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (closed, mut closed_rx) = watch::channel(false);
        let (shutdown, mut shutdown_rx) = watch::channel(false);
        let expected = state.generation();
        assert!(state.start(
            "127.0.0.1".into(),
            port,
            shutdown,
            closed_rx.clone(),
            expected
        ));
        let generation = state.generation();
        let lease = ListenerLease::new(listener, closed, state.clone(), generation);
        assert!(state.is_enabled());
        // Exiting the accept task on an I/O error drops the same lease.
        drop(lease);
        closed_rx.wait_for(|closed| *closed).await.unwrap();
        assert!(
            !state.is_enabled(),
            "a closed listener must not remain enabled"
        );
        assert!(!state.is_generation_active(generation));
        assert_eq!(state.status().port, None);
        shutdown_rx.changed().await.unwrap();
        assert!(
            *shutdown_rx.borrow(),
            "active connections must receive shutdown"
        );
        let rebound = TcpListener::bind(("127.0.0.1", port))
            .await
            .expect("socket released before close notification");
        let (next_shutdown, _next_shutdown_rx) = watch::channel(false);
        let (_next_closed, next_closed_rx) = watch::channel(false);
        assert!(state.start(
            "127.0.0.1".into(),
            port,
            next_shutdown,
            next_closed_rx,
            state.generation()
        ));
        drop(rebound);
    }

    #[tokio::test]
    async fn stale_listener_exit_never_disables_a_replacement_generation() {
        let state = RemoteReceiverState::new();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let (closed, closed_rx) = watch::channel(false);
        let (shutdown, _shutdown_rx) = watch::channel(false);
        assert!(state.start(
            "127.0.0.1".into(),
            1234,
            shutdown,
            closed_rx,
            state.generation()
        ));
        let old = state.generation();
        let lease = ListenerLease::new(listener, closed, state.clone(), old);
        state.stop();
        let (new_shutdown, new_shutdown_rx) = watch::channel(false);
        let (_new_closed, new_closed_rx) = watch::channel(false);
        assert!(state.start(
            "127.0.0.1".into(),
            2345,
            new_shutdown,
            new_closed_rx,
            state.generation()
        ));
        let current = state.generation();
        drop(lease);
        assert!(state.is_generation_active(current));
        assert_eq!(state.status().port, Some(2345));
        assert!(!*new_shutdown_rx.borrow());
    }

    #[tokio::test]
    async fn aborting_listener_task_also_clears_current_status() {
        let state = RemoteReceiverState::new();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (closed, mut closed_rx) = watch::channel(false);
        let (shutdown, _shutdown_rx) = watch::channel(false);
        assert!(state.start(
            "127.0.0.1".into(),
            port,
            shutdown,
            closed_rx.clone(),
            state.generation()
        ));
        let lease = ListenerLease::new(listener, closed, state.clone(), state.generation());
        let task = tokio::spawn(async move {
            let _lease = lease;
            std::future::pending::<()>().await
        });
        task.abort();
        let _ = task.await;
        tokio::time::timeout(Duration::from_secs(1), closed_rx.wait_for(|closed| *closed))
            .await
            .unwrap()
            .unwrap();
        assert!(!state.is_enabled());
        TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    }
}
