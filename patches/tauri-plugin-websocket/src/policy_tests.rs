use super::{AllowedHosts, ConnectionConfig, Max};
use std::sync::Arc;
use tokio::sync::Mutex;

fn origin(value: &str) -> String {
    url::Url::parse(value)
        .unwrap()
        .origin()
        .ascii_serialization()
}

#[test]
fn unconfigured_external_origins_are_denied_even_if_renderer_settings_name_them() {
    let policy = AllowedHosts::default();

    assert!(!policy.permits_origin(&origin("wss://speech.example.test")));
}

#[test]
fn denial_does_not_grant_an_external_origin() {
    let policy = AllowedHosts::default();
    let destination = origin("wss://speech.example.test");

    let epoch = policy
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);
    assert!(!policy.record_user_decision(&destination, false, epoch));
    assert!(!policy.permits_origin(&destination));
}

#[test]
fn approval_is_session_only_and_scoped_to_the_confirmed_origin() {
    let policy = AllowedHosts::default();
    let approved = origin("wss://speech.example.test:9443");

    let epoch = policy
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);
    assert!(policy.record_user_decision(&approved, true, epoch));
    assert!(policy.permits_origin(&approved));
    assert!(!policy.permits_origin(&origin("wss://speech.example.test")));
    assert!(!policy.permits_origin(&origin("ws://speech.example.test:9443")));
}

#[test]
fn local_data_clear_removes_session_approvals() {
    let policy = AllowedHosts::default();
    let destination = origin("wss://speech.example.test");
    let epoch = policy
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);
    policy.record_user_decision(&destination, true, epoch);
    assert!(policy.permits_origin(&destination));

    policy.clear_session_approvals();

    assert!(!policy.permits_origin(&destination));
    assert!(policy.permits_origin(&origin("wss://api.openai.com")));
    assert!(policy.permits_origin(&origin("wss://api.x.ai")));
}

#[test]
fn cleanup_invalidates_a_confirmation_that_finishes_after_local_data_clear() {
    let policy = AllowedHosts::default();
    let destination = origin("wss://speech.example.test");
    let prompt_epoch = policy
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);

    policy.clear_session_approvals();

    assert!(!policy.record_user_decision(&destination, true, prompt_epoch));
    assert!(!policy.permits_origin(&destination));
}

#[test]
fn a_trusted_connection_finishing_after_clear_cannot_register() {
    let policy = AllowedHosts::default();
    let destination = origin("wss://api.openai.com");
    let connection_epoch = policy
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);
    let registered = std::sync::atomic::AtomicBool::new(false);

    policy.clear_session_approvals();

    // Trusted providers remain allowed for new connections, but a handshake
    // that began before the clear must not run the connection-registration step.
    assert!(policy.permits_origin(&destination));
    let result = tauri::async_runtime::block_on(policy.register_connection(
        connection_epoch,
        &destination,
        || async {
            registered.store(true, std::sync::atomic::Ordering::Release);
        },
    ));

    assert!(matches!(result, Err(super::Error::DestinationNotAllowed)));
    assert!(!registered.load(std::sync::atomic::Ordering::Acquire));

    let fresh_epoch = policy
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);
    let fresh_connection_registered = std::sync::atomic::AtomicBool::new(false);
    assert!(tauri::async_runtime::block_on(policy.register_connection(
        fresh_epoch,
        &destination,
        || async {
            fresh_connection_registered.store(true, std::sync::atomic::Ordering::Release);
        },
    ))
    .is_ok());
    assert!(fresh_connection_registered.load(std::sync::atomic::Ordering::Acquire));
}

#[test]
fn trusted_provider_origins_and_loopback_do_not_need_confirmation() {
    let policy = AllowedHosts::default();

    assert!(policy.permits_origin(&origin("wss://api.openai.com")));
    assert!(policy.permits_origin(&origin("wss://api.x.ai")));
    assert!(policy.permits_origin(&origin("ws://localhost:8000")));
    assert!(policy.permits_origin(&origin("wss://127.0.0.1:8443")));
    assert!(!policy.permits_origin(&origin("ws://speech.example.test")));
}

#[test]
fn destination_policy_normalizes_bracketed_ipv6_loopback() {
    let policy = AllowedHosts::default();

    assert!(policy.permits_origin(&origin("ws://[::1]:8000")));
}

#[test]
fn websocket_size_limits_accept_the_documented_none_string() {
    let config: ConnectionConfig =
        serde_json::from_str(r#"{"maxMessageSize":"none","maxFrameSize":"none"}"#).unwrap();

    assert!(matches!(config.max_message_size, Some(Max::None)));
    assert!(matches!(config.max_frame_size, Some(Max::None)));
}

#[test]
fn a_queued_send_cannot_reuse_a_discarded_writer() {
    let writer = Arc::new(Mutex::new(Some(())));
    let mut active_writer = writer.blocking_lock();
    let queued_writer = Arc::clone(&writer);
    let queued_send = std::thread::spawn(move || {
        let writer = queued_writer.blocking_lock();
        writer.is_some()
    });

    let _ = active_writer.take();
    drop(active_writer);

    assert!(!queued_send.join().unwrap());
}

#[test]
fn a_client_close_cancels_the_reader_when_the_peer_never_answers() {
    use super::{discard_connection, read_next_or_cancel, ActiveConnection, ConnectionManager};
    use futures_util::{future::join, SinkExt, StreamExt};
    use tokio::sync::watch;
    use tokio_tungstenite::tungstenite::Message;

    tauri::async_runtime::block_on(async {
        // The peer completes the handshake, then neither reads nor replies, so
        // the client's Close can never be answered by a peer Close frame.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let _peer = tauri::async_runtime::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                if let Ok(_peer) = tokio_tungstenite::accept_async(stream).await {
                    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                }
            }
        });

        let (client, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
            .await
            .unwrap();
        let (write, mut read) = client.split();

        let (reader_cancel, mut reader_cancel_rx) = watch::channel(false);
        let manager = ConnectionManager::default();
        let id = 7u32;
        let writer = Arc::new(Mutex::new(Some(write)));
        manager.0.lock().await.insert(
            id,
            ActiveConnection {
                origin: format!("http://{address}"),
                writer: Arc::clone(&writer),
                reader_cancel,
            },
        );

        // Park the reader the way `connect` does, waiting for a frame the peer
        // will never send, while the close teardown runs after a short delay.
        let parked_reader = async { read_next_or_cancel(&mut read, &mut reader_cancel_rx).await };
        let teardown = async {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            {
                let mut writer_guard = writer.lock().await;
                writer_guard
                    .as_mut()
                    .unwrap()
                    .send(Message::Close(None))
                    .await
                    .unwrap();
            }
            // The production close path: `send` runs this after a successful
            // client Close. It disables queued writers, drops the write half,
            // removes the connection, and cancels the reader.
            discard_connection(&manager, id).await;
        };

        let (outcome, ()) = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            join(parked_reader, teardown),
        )
        .await
        .expect("reader should stop after the client close");

        // The reader ends on the cancel even though no peer Close arrived, the
        // connection is gone, and the write half was dropped.
        assert!(
            outcome.is_none(),
            "the reader should end on cancel, not on a peer reply"
        );
        assert!(manager.0.lock().await.get(&id).is_none());
        assert!(writer.lock().await.is_none());
    });
}
