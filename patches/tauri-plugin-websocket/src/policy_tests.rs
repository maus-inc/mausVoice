use super::{AllowedHosts, ConnectionConfig, Max};

#[test]
fn destination_policy_normalizes_but_does_not_expand_hostnames() {
    let policy = AllowedHosts::default();
    policy.replace(["Speech.Example.test.".to_string()]);

    assert!(policy.permits("speech.example.test"));
    assert!(!policy.permits("other.speech.example.test"));
    assert!(!policy.permits("unapproved.example"));
}

#[test]
fn destination_policy_normalizes_bracketed_ipv6_loopback() {
    let policy = AllowedHosts::default();
    policy.replace(["::1".to_string()]);

    assert!(policy.permits("[::1]"));
    assert!(policy.permits("::1"));
}

#[test]
fn websocket_size_limits_accept_the_documented_none_string() {
    let config: ConnectionConfig = serde_json::from_str(
        r#"{"maxMessageSize":"none","maxFrameSize":"none"}"#,
    )
    .unwrap();

    assert!(matches!(config.max_message_size, Some(Max::None)));
    assert!(matches!(config.max_frame_size, Some(Max::None)));
}
