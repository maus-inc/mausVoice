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
        let client = reqwest::blocking::Client::builder()
            // Bounded so a hung sidecar cannot hold the worker, and the disable
            // command that releases its tap, for longer than this.
            .timeout(Duration::from_secs(10))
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
