use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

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
        // The clip is microphone audio, so the request must not leave the
        // machine. The loopback check covers the initial URL; a redirect from
        // the sidecar and a system proxy are the two other ways out, so both
        // are disabled.
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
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
    hallucination_filter_enabled: bool,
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
///
/// The requests are async so a disable can cancel the one in flight. The worker
/// drives them through a private current-thread runtime and signals the watch
/// channel from [`VoiceActivationClient::stop_handle`].
pub struct VoiceActivationClient {
    client: reqwest::Client,
    runtime: tokio::runtime::Runtime,
    base_url: String,
    model: String,
    language: String,
    stop_tx: watch::Sender<bool>,
    stop_rx: Mutex<watch::Receiver<bool>>,
}

impl VoiceActivationClient {
    pub fn new(base_url: &str, model: &str, language: &str) -> Result<Self, String> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| format!("failed to build the activation runtime: {error}"))?;
        let (stop_tx, stop_rx) = watch::channel(false);
        Ok(Self {
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()
                .map_err(|error| format!("failed to build the activation client: {error}"))?,
            runtime,
            base_url: loopback_base_url(base_url)?,
            model: model.to_owned(),
            language: language.to_owned(),
            stop_tx,
            stop_rx: Mutex::new(stop_rx),
        })
    }

    /// The handle the worker signals when the user disables voice activation.
    /// Sending `true` cancels the request in flight instead of leaving the
    /// worker thread to wait out the request timeout.
    pub fn stop_handle(&self) -> watch::Sender<bool> {
        self.stop_tx.clone()
    }

    fn run<F, T>(&self, future: F) -> Result<T, String>
    where
        F: std::future::Future<Output = Result<T, String>>,
    {
        let mut stop = self
            .stop_rx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.runtime.block_on(async {
            tokio::select! {
                biased;
                _ = stop.changed() => Err("voice activation stopped".to_owned()),
                result = future => result,
            }
        })
    }

    /// A cleanup call must still reach the sidecar after the worker stopped, so
    /// it runs without the stop select and is bounded by `budget` instead.
    fn run_cleanup<F, T>(&self, future: F, budget: Duration) -> Result<T, String>
    where
        F: std::future::Future<Output = Result<T, String>>,
    {
        self.runtime.block_on(async {
            tokio::time::timeout(budget, future)
                .await
                .map_err(|_| "voice activation cleanup timed out".to_owned())?
        })
    }

    async fn create_stream_request(&self, sensitivity: Sensitivity) -> Result<String, String> {
        let response = self
            .client
            .post(format!("{}/v1/voice-activation/streams", self.base_url))
            .json(&CreateStreamRequest {
                model: &self.model,
                sample_rate: 16_000,
                language: &self.language,
                sensitivity,
                // The armed detector must reject a quiet room the same way the
                // batch phrase test does, so a noise floor cannot fabricate a
                // wake or stop phrase.
                hallucination_filter_enabled: true,
            })
            .send()
            .await
            .map_err(|error| format!("voice activation stream create failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "voice activation stream create returned {}",
                response.status()
            ));
        }
        let parsed: CreateStreamResponse = response
            .json()
            .await
            .map_err(|error| format!("voice activation stream create was unreadable: {error}"))?;
        Ok(parsed.session_id)
    }

    pub fn create_stream(&self, sensitivity: Sensitivity) -> Result<String, String> {
        self.run(self.create_stream_request(sensitivity))
    }

    async fn append_chunk_request(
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
            .await
            .map_err(|error| format!("voice activation append failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "voice activation append returned {}",
                response.status()
            ));
        }
        let parsed: AppendChunkResponse = response
            .json()
            .await
            .map_err(|error| format!("voice activation append was unreadable: {error}"))?;
        Ok(parsed.segments)
    }

    pub fn append_chunk(
        &self,
        session_id: &str,
        samples: &[f32],
    ) -> Result<Vec<VoiceActivationSegment>, String> {
        self.run(self.append_chunk_request(session_id, samples))
    }

    async fn finalize_request(
        &self,
        session_id: &str,
    ) -> Result<Vec<VoiceActivationSegment>, String> {
        let response = self
            .client
            .post(format!(
                "{}/v1/voice-activation/streams/{session_id}/finalize",
                self.base_url
            ))
            .send()
            .await
            .map_err(|error| format!("voice activation finalize failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "voice activation finalize returned {}",
                response.status()
            ));
        }
        let parsed: FinalizeStreamResponse = response
            .json()
            .await
            .map_err(|error| format!("voice activation finalize was unreadable: {error}"))?;
        Ok(parsed.segments)
    }

    pub fn finalize(&self, session_id: &str) -> Result<Vec<VoiceActivationSegment>, String> {
        self.run(self.finalize_request(session_id))
    }

    async fn delete_request(&self, session_id: &str) -> Result<(), String> {
        self.client
            .delete(format!(
                "{}/v1/voice-activation/streams/{session_id}",
                self.base_url
            ))
            .send()
            .await
            .map(|_| ())
            .map_err(|error| format!("voice activation delete failed: {error}"))
    }

    pub fn delete(&self, session_id: &str) {
        // A worker that never created a stream, or cleared its id after a failed
        // request, has nothing to delete. An empty id would send DELETE to the
        // collection path and spend the cleanup budget for no effect.
        if session_id.is_empty() {
            return;
        }
        let _ = self.run_cleanup(self.delete_request(session_id), Duration::from_secs(2));
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    use super::{loopback_base_url, HttpTranscriber, Transcriber, VoiceActivationClient};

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

    /// Binds a source that answers with a redirect to a second listener, so a
    /// test can prove the client never connects to the redirect target.
    fn redirect_pair() -> (std::net::SocketAddr, std::net::TcpListener) {
        let target = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let target_address = target.local_addr().unwrap();
        let source = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let source_address = source.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = source.accept() {
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let response = format!(
                    "HTTP/1.1 302 Found\r\nLocation: http://{target_address}/v1/transcriptions\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (source_address, target)
    }

    #[test]
    fn blocking_client_does_not_follow_redirects() {
        let (source, target) = redirect_pair();
        let transcriber = HttpTranscriber::new(&format!("http://{source}"), "model", "en").unwrap();
        assert!(transcriber.transcribe(&[0.0f32; 160], 16_000).is_err());
        target.set_nonblocking(true).unwrap();
        assert!(
            target.accept().is_err(),
            "the redirect target must not receive the clip"
        );
    }

    #[test]
    fn stream_client_does_not_follow_redirects() {
        let (source, target) = redirect_pair();
        let client =
            VoiceActivationClient::new(&format!("http://{source}"), "model", "en").unwrap();
        assert!(client.append_chunk("session", &[0.0f32; 160]).is_err());
        target.set_nonblocking(true).unwrap();
        assert!(
            target.accept().is_err(),
            "the redirect target must not receive the audio"
        );
    }

    #[test]
    fn deleting_a_stream_that_was_never_created_sends_nothing() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let client =
            VoiceActivationClient::new(&format!("http://{address}"), "model", "en").unwrap();
        client.delete("");
        listener.set_nonblocking(true).unwrap();
        assert!(
            listener.accept().is_err(),
            "an empty session id must not reach the sidecar"
        );
    }

    #[test]
    fn stop_cancels_an_in_flight_request() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (accepted_tx, accepted_rx) = std::sync::mpsc::channel();
        let server = std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                // Signal the accept before the client starts waiting, so a stop
                // that fires first cannot leave this thread blocked in accept.
                let _ = accepted_tx.send(());
                std::thread::sleep(Duration::from_millis(400));
                drop(stream);
            }
        });
        let client =
            VoiceActivationClient::new(&format!("http://{address}"), "model", "en").unwrap();
        let stop = client.stop_handle();
        let canceller = std::thread::spawn(move || {
            if accepted_rx.recv_timeout(Duration::from_secs(5)).is_err() {
                return;
            }
            let _ = stop.send(true);
        });
        let started = Instant::now();
        let result = client.append_chunk("session", &[0.0f32; 1_600]);
        assert_eq!(result.unwrap_err(), "voice activation stopped");
        assert!(started.elapsed() < Duration::from_secs(1));
        canceller.join().unwrap();
        server.join().unwrap();
    }
}
