use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rand::RngCore;

const SCOPE_LIFETIME: Duration = Duration::from_secs(4 * 60 * 60);
const MAX_SCOPES: usize = 512;

#[derive(Clone)]
struct Scope {
    api_key_id: String,
    base_url: String,
    expires_at: Instant,
}

/// Native-issued, expiring authorization snapshots for in-flight transcription
/// takes. A renderer can reuse a scope only for the endpoint saved when the
/// scope was issued; it cannot mint a scope for an arbitrary URL.
#[derive(Clone, Default)]
pub struct OpenAiCompatibleRequestScopes(Arc<Mutex<HashMap<String, Scope>>>);

impl OpenAiCompatibleRequestScopes {
    pub fn issue(&self, api_key_id: String, base_url: String) -> String {
        let mut bytes = [0_u8; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        let token = bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let now = Instant::now();
        let mut scopes = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        scopes.retain(|_, scope| scope.expires_at > now);
        if scopes.len() >= MAX_SCOPES {
            if let Some(oldest) = scopes
                .iter()
                .min_by_key(|(_, scope)| scope.expires_at)
                .map(|(token, _)| token.clone())
            {
                scopes.remove(&oldest);
            }
        }
        scopes.insert(
            token.clone(),
            Scope {
                api_key_id,
                base_url,
                expires_at: now + SCOPE_LIFETIME,
            },
        );
        token
    }

    pub fn resolve(&self, token: &str, api_key_id: &str) -> Option<String> {
        let now = Instant::now();
        let mut scopes = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        scopes.retain(|_, scope| scope.expires_at > now);
        scopes
            .get(token)
            .filter(|scope| scope.api_key_id == api_key_id)
            .map(|scope| scope.base_url.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::OpenAiCompatibleRequestScopes;

    #[test]
    fn scopes_are_random_and_bound_to_the_issuing_key_and_endpoint() {
        let scopes = OpenAiCompatibleRequestScopes::default();
        let original = scopes.issue(
            "key-a".to_string(),
            "https://speech.example/v1".to_string(),
        );
        let second = scopes.issue(
            "key-a".to_string(),
            "https://other.example/v1".to_string(),
        );

        assert_ne!(original, second);
        assert_eq!(
            scopes.resolve(&original, "key-a").as_deref(),
            Some("https://speech.example/v1")
        );
        assert_eq!(scopes.resolve(&original, "key-b"), None);
        assert_eq!(scopes.resolve("renderer-chosen-token", "key-a"), None);
    }
}
