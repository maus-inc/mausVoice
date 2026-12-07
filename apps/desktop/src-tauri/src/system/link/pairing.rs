//! Pairing cryptography shared with the Android client.
//!
//! The PIN is never sent. Both sides derive a key with PBKDF2-HMAC-SHA256 and
//! prove possession with HMAC over a message that binds both nonces and both
//! device IDs. The approval response proves the host knows the same PIN, so a
//! hostile access point cannot complete a pairing by replaying the challenge.

use hmac::{Hmac, Mac};
use sha2::Sha256;
use subtle::ConstantTimeEq;

pub const PIN_ITERATIONS: u32 = 200_000;

pub fn random_hex(bytes: usize) -> String {
    use rand::RngCore;
    let mut buffer = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buffer);
    hex::encode(buffer)
}

pub fn random_secret(bytes: usize) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use rand::RngCore;
    let mut buffer = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

pub fn generate_pin() -> String {
    use rand::Rng;
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000))
}

pub fn hmac_sha256_hex(key: &str, message: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC accepts any key");
    mac.update(message.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub fn verify_hex(expected: &str, presented: &str) -> bool {
    let expected = expected.trim().to_ascii_lowercase();
    let presented = presented.trim().to_ascii_lowercase();
    if expected.len() != presented.len() {
        return false;
    }
    expected.as_bytes().ct_eq(presented.as_bytes()).into()
}

pub fn pairing_proof_message(
    server_nonce: &str,
    client_nonce: &str,
    client_device_id: &str,
    server_device_id: &str,
) -> String {
    format!(
        "mausvoice-link-pair-v2|{server_nonce}|{client_nonce}|{client_device_id}|{server_device_id}"
    )
}

pub fn approval_proof_message(
    server_nonce: &str,
    client_nonce: &str,
    client_device_id: &str,
    credential_id: &str,
) -> String {
    format!(
        "mausvoice-link-approve-v2|{server_nonce}|{client_nonce}|{client_device_id}|{credential_id}"
    )
}

pub fn session_proof_message(session_id: &str, device_id: &str, client_nonce: &str) -> String {
    format!("mausvoice-link-session-v2|{session_id}|{device_id}|{client_nonce}")
}

pub fn proof_key(secret: &str, server_nonce: &str, client_nonce: &str) -> String {
    if secret.len() == 6 && secret.bytes().all(|byte| byte.is_ascii_digit()) {
        let salt = format!("{server_nonce}{client_nonce}");
        hex::encode(pbkdf2_sha256(
            secret.as_bytes(),
            salt.as_bytes(),
            PIN_ITERATIONS,
            32,
        ))
    } else {
        secret.to_string()
    }
}

pub fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32, length: usize) -> Vec<u8> {
    let mut output = Vec::with_capacity(length);
    let mut block: u32 = 1;
    while output.len() < length {
        let mut mac = Hmac::<Sha256>::new_from_slice(password).expect("HMAC accepts any key");
        mac.update(salt);
        mac.update(&block.to_be_bytes());
        let mut u = mac.finalize().into_bytes();
        let mut t = u;
        for _ in 1..iterations {
            let mut mac = Hmac::<Sha256>::new_from_slice(password).expect("HMAC accepts any key");
            mac.update(&u);
            u = mac.finalize().into_bytes();
            for (left, right) in t.iter_mut().zip(u.iter()) {
                *left ^= right;
            }
        }
        output.extend_from_slice(&t);
        block = block.saturating_add(1);
    }
    output.truncate(length);
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pbkdf2_matches_the_standard_vector() {
        // Python hashlib.pbkdf2_hmac("sha256", b"123456",
        // b"servernonceclientnonce", 200_000, 32).hex(). The Kotlin client uses
        // PBEKeySpec with the same parameters.
        assert_eq!(
            proof_key("123456", "servernonce", "clientnonce"),
            "063fdad86a9adf58c9215b2021bd5e9b4b6c1d79c1b6107801178ff2f6cb5fb8"
        );
    }

    #[test]
    fn proof_messages_match_the_shared_contract() {
        assert_eq!(
            pairing_proof_message("s", "c", "phone", "desktop"),
            "mausvoice-link-pair-v2|s|c|phone|desktop"
        );
        assert_eq!(
            approval_proof_message("s", "c", "phone", "cred"),
            "mausvoice-link-approve-v2|s|c|phone|cred"
        );
        assert_eq!(
            session_proof_message("session", "phone", "c"),
            "mausvoice-link-session-v2|session|phone|c"
        );
    }

    #[test]
    fn comparison_is_case_insensitive_and_length_safe() {
        assert!(verify_hex("AABB", "aabb"));
        assert!(!verify_hex("AABB", "aab"));
        assert!(!verify_hex("AABB", "aabc"));
    }
}
