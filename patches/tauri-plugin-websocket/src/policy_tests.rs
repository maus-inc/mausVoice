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

    drop(active_writer.take());
    drop(active_writer);

    assert!(!queued_send.join().unwrap());
}
