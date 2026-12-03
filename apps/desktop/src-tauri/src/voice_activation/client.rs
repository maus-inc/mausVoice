use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::voice_activation::phrase::Sensitivity;

/// Reject any base URL that is not loopback. Both clients carry microphone
/// audio, so a non-loopback URL would send recordings off the device.
fn loopback_base_url(base_url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(base_url)
        .map_err(|error| format!("invalid voice activation url: {error}"))?;
    let loopback_host = matches!(
        parsed.host_str(),
        Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("[::1]")
    );
    if !matches!(parsed.scheme(), "http" | "https") || !loopback_host {
        return Err("the voice activation sidecar must be a loopback http URL".to_owned());
    }
    Ok(base_url.trim_end_matches('/').to_owned())
}

fn audio_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| format!("failed to build the activation client: {error}"))
}

/// Transcribes one fixed clip for the phrase test and the sample recorder.
pub trait Transcriber: Send + Sync {
    fn transcribe(&self, samples: &[f32], sample_rate: u32) -> Result<String, String>;
}

/// Calls the batch transcription endpoint for a single recorded clip.
pub struct HttpTranscriber {
    client: reqwest::blocking::Client,
    url: String,
    model: String,
    language: String,
}

impl HttpTranscriber {
    pub fn new(base_url: &str, model: &str, language: &str) -> Result<Self, String> {
        let base_url = loopback_base_url(base_url)?;
        Ok(Self {
            client: audio_client()?,
            url: format!("{base_url}/v1/transcriptions"),
            model: model.to_owned(),
            language: language.to_owned(),
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeRequest<'a> {
    model: &'a str,
    samples: &'a [f32],
    sample_rate: u32,
    language: &'a str,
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
                language: &self.language,
                // The clip is a short fixed recording, so the silence gate must
                // be on to stop a quiet room producing a fabricated phrase.
                hallucination_filter_enabled: true,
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

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationToken {
    pub text: String,
    /// Seconds relative to the start of this segment.
    pub start: f32,
    /// Seconds relative to the start of this segment.
    pub end: f32,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationSegment {
    /// Sample index at 16 kHz relative to the start of the stream.
    pub start_sample: u64,
    /// Sample index at 16 kHz relative to the start of the stream.
    pub end_sample: u64,
    pub text: String,
    pub tokens: Vec<VoiceActivationToken>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateStreamRequest<'a> {
    model: &'a str,
    sample_rate: u32,
    language: &'a str,
    sensitivity: Sensitivity,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateStreamResponse {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppendChunkResponse {
    segments: Vec<VoiceActivationSegment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FinalizeStreamResponse {
    segments: Vec<VoiceActivationSegment>,
}

/// Streaming detection client. The sidecar owns the voice activity detector and
/// the recogniser, so this only creates a stream, forwards 16 kHz audio, and
/// reads back the segments it closes.
pub struct VoiceActivationClient {
    client: reqwest::blocking::Client,
    base_url: String,
    model: String,
    language: String,
}

impl VoiceActivationClient {
    pub fn new(base_url: &str, model: &str, language: &str) -> Result<Self, String> {
        Ok(Self {
            client: audio_client()?,
            base_url: loopback_base_url(base_url)?,
            model: model.to_owned(),
            language: language.to_owned(),
        })
    }

    pub fn create_stream(&self, sensitivity: Sensitivity) -> Result<String, String> {
        let response = self
            .client
            .post(format!("{}/v1/voice-activation/streams", self.base_url))
            .json(&CreateStreamRequest {
                model: &self.model,
                sample_rate: 16_000,
                language: &self.language,
                sensitivity,
            })
            .send()
            .map_err(|error| format!("voice activation stream create failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "voice activation stream create returned {}",
                response.status()
            ));
        }
        let parsed: CreateStreamResponse = response
            .json()
            .map_err(|error| format!("voice activation stream create was unreadable: {error}"))?;
        Ok(parsed.session_id)
    }

    pub fn append_chunk(
        &self,
        session_id: &str,
        samples: &[f32],
    ) -> Result<Vec<VoiceActivationSegment>, String> {
        let mut bytes = Vec::with_capacity(std::mem::size_of_val(samples));
        for sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let response = self
            .client
            .post(format!(
                "{}/v1/voice-activation/streams/{session_id}/chunks",
                self.base_url
            ))
            .body(bytes)
            .send()
            .map_err(|error| format!("voice activation append failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "voice activation append returned {}",
                response.status()
            ));
        }
        let parsed: AppendChunkResponse = response
            .json()
            .map_err(|error| format!("voice activation append was unreadable: {error}"))?;
        Ok(parsed.segments)
    }

    pub fn finalize(&self, session_id: &str) -> Result<Vec<VoiceActivationSegment>, String> {
        let response = self
            .client
            .post(format!(
                "{}/v1/voice-activation/streams/{session_id}/finalize",
                self.base_url
            ))
            .send()
            .map_err(|error| format!("voice activation finalize failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "voice activation finalize returned {}",
                response.status()
            ));
        }
        let parsed: FinalizeStreamResponse = response
            .json()
            .map_err(|error| format!("voice activation finalize was unreadable: {error}"))?;
        Ok(parsed.segments)
    }

    pub fn delete(&self, session_id: &str) {
        let _ = self
            .client
            .delete(format!(
                "{}/v1/voice-activation/streams/{session_id}",
                self.base_url
            ))
            .send();
    }
}

#[cfg(test)]
mod tests {
    use super::loopback_base_url;

    #[test]
    fn accepts_ipv4_and_ipv6_loopback() {
        assert_eq!(
            loopback_base_url("http://127.0.0.1:8080/").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert_eq!(
            loopback_base_url("http://localhost:8080").unwrap(),
            "http://localhost:8080"
        );
        assert_eq!(
            loopback_base_url("http://[::1]:8080/").unwrap(),
            "http://[::1]:8080"
        );
    }

    #[test]
    fn rejects_non_loopback_hosts() {
        assert!(loopback_base_url("http://example.com:8080").is_err());
        assert!(loopback_base_url("ftp://127.0.0.1").is_err());
    }
}
