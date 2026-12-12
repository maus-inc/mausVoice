use super::AllowedHosts;

#[test]
fn destination_policy_normalizes_but_does_not_expand_hostnames() {
    let policy = AllowedHosts::default();
    policy.replace(["Speech.Example.test.".to_string()]);

    assert!(policy.permits("speech.example.test"));
    assert!(!policy.permits("other.speech.example.test"));
    assert!(!policy.permits("unapproved.example"));
}
