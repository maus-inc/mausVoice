use std::time::Duration;

use serde::{Deserialize, Serialize};

/// Transcribes one speech segment. The worker depends on this trait so the
/// detection loop can be tested with a scripted engine.
pub trait Transcriber: Send + Sync {
    fn transcribe(&self, samples: &[f32], sample_rate: u32) -> Result<String, String>;
}

/// Calls the local transcription sidecar over its loopback HTTP API.
pub struct HttpTranscriber {
    client: reqwest::blocking::Client,
    url: String,
    model: String,
}

impl HttpTranscriber {
    pub fn new(base_url: &str, model: &str) -> Result<Self, String> {
        // The transcriber carries microphone audio, so it only talks to the
        // local sidecar. A caller-supplied URL that is not loopback would send
        // recordings off the device.
        let parsed = url::Url::parse(base_url)
            .map_err(|error| format!("invalid voice activation sidecar url: {error}"))?;
        let loopback_host = matches!(
            parsed.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("[::1]")
        );
        if !matches!(parsed.scheme(), "http" | "https") || !loopback_host {
            return Err("the voice activation sidecar must be a loopback http URL".to_owned());
        }
        let client = reqwest::blocking::Client::builder()
            // Generous enough for a slow sidecar on a long segment. This does not
            // bound the disable path: the worker join is detached, so a stop
            // returns immediately and this only caps how long a stuck
            // transcription can hold the worker thread.
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|error| format!("failed to build the activation client: {error}"))?;
        Ok(Self {
            client,
            url: format!("{}/v1/transcriptions", base_url.trim_end_matches('/')),
            model: model.to_owned(),
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeRequest<'a> {
    model: &'a str,
    samples: &'a [f32],
    sample_rate: u32,
    hallucination_filter_enabled: bool,
}

#[derive(Deserialize)]
struct TranscribeResponse {
    text: String,
}

impl Transcriber for HttpTranscriber {
    fn transcribe(&self, samples: &[f32], sample_rate: u32) -> Result<String, String> {
        let response = self
            .client
            .post(&self.url)
            .json(&TranscribeRequest {
                model: &self.model,
                samples,
                sample_rate,
                hallucination_filter_enabled: false,
            })
            .send()
            .map_err(|error| format!("activation request failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!("activation request returned {}", response.status()));
        }
        let parsed: TranscribeResponse = response
            .json()
            .map_err(|error| format!("activation response was unreadable: {error}"))?;
        Ok(parsed.text)
    }
}
