use rand::{rngs::OsRng, RngCore};
use serde::Serialize;
use sqlx::SqlitePool;
use std::net::UdpSocket;
use tauri::async_runtime;
use tauri::{AppHandle, Emitter, EventId, Listener};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};

use super::remote_channel::{ReceiverMessage, SenderMessage};
use crate::state::{RemoteReceiverEventDetails, RemoteReceiverState, RemoteReceiverStatus};

pub const EVT_REMOTE_FINAL_TEXT_RECEIVED: &str = "remote_final_text_received";

use super::remote_channel::MAX_FRAME_BYTES;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFinalTextReceivedPayload {
    pub sender_device_id: String,
    pub event_id: String,
    pub text: String,
    pub mode: String,
    pub created_at: String,
    pub receipt_event: String,
}

const RENDERER_RECEIPT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(4);

// Notify waiters only after the listening socket has actually been dropped,
// including when the accept task is cancelled or unwinds.
struct ListenerLease {
    listener: Option<TcpListener>,
    closed: watch::Sender<bool>,
}

impl ListenerLease {
    async fn accept(&self) -> std::io::Result<(TcpStream, std::net::SocketAddr)> {
        self.listener
            .as_ref()
            .expect("listener is present until lease drop")
            .accept()
            .await
    }
}

impl Drop for ListenerLease {
    fn drop(&mut self) {
        drop(self.listener.take());
        let _ = self.closed.send(true);
    }
}

struct RendererReceipt<'a>(&'a AppHandle, EventId);

impl Drop for RendererReceipt<'_> {
    fn drop(&mut self) {
        self.0.unlisten(self.1);
    }
}

pub async fn start(
    app: AppHandle,
    state: RemoteReceiverState,
    pool: SqlitePool,
    port: Option<u16>,
) -> Result<RemoteReceiverStatus, String> {
    let write_generation = crate::db::local_data_write_gate::current_write_generation()
        .ok_or_else(|| "Local data is being cleared".to_string())?;
    let receiver_generation = state.generation();
    let _start_guard = state.lock_start().await;
    if state.is_enabled() {
        return Ok(state.status());
    }
    // stop() invalidates connections immediately but cannot wait while a local
    // data clear holds the write gate. Wait here, before binding or taking that
    // gate, so an immediate restart can reuse the previous port safely.
    let listener = bind_after_previous_listener(&state, port.unwrap_or(0)).await?;
    let local_addr = listener
        .local_addr()
        .map_err(|err| format!("Failed to get receiver listener address: {err}"))?;
    let connect_address = detect_connect_address().unwrap_or_else(|| "127.0.0.1".to_string());

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let (closed_tx, closed_rx) = watch::channel(false);
    let listener = ListenerLease {
        listener: Some(listener),
        closed: closed_tx,
    };
    {
        let _write_guard =
            crate::db::local_data_write_gate::lock_local_data_write(Some(write_generation))
                .await
                .map_err(|err| err.to_string())?;
        if !state.start(
            connect_address,
            local_addr.port(),
            shutdown_tx,
            closed_rx,
            receiver_generation,
        ) {
            return Err("Receiver was stopped while starting".to_string());
        }
    }

    let state_for_task = state.clone();
    async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    break;
                }
                accept_result = listener.accept() => {
                    match accept_result {
                        Ok((stream, _)) => {
                            let Some(write_generation) =
                                crate::db::local_data_write_gate::current_write_generation()
                            else {
                                continue;
                            };
                            let state = state_for_task.clone();
                            let receiver_generation = state.generation();
                            if !state.is_generation_active(receiver_generation) {
                                continue;
                            }
                            let pool = pool.clone();
                            let app = app.clone();
                            let connection_shutdown = shutdown_rx.clone();
                            async_runtime::spawn(async move {
                                if let Err(err) = handle_connection(
                                    stream,
                                    pool,
                                    state,
                                    app,
                                    write_generation,
                                    receiver_generation,
                                    connection_shutdown,
                                )
                                .await
                                {
                                    log::error!("Remote receiver connection failed: {err}");
                                }
                            });
                        }
                        Err(err) => {
                            log::error!("Remote receiver accept failed: {err}");
                            break;
                        }
                    }
                }
            }
        }
    });

    Ok(state.status())
}

async fn bind_after_previous_listener(
    state: &RemoteReceiverState,
    port: u16,
) -> Result<TcpListener, String> {
    state.wait_for_listener_close().await;
    TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(|err| format!("Failed to bind receiver listener: {err}"))
}

/// Pick a "best-guess" LAN IP address the companion device can use to reach
/// this machine, without actually sending any packet.
///
/// We use the standard "UDP connect to a TEST-NET address" trick (RFC 5737 —
/// `192.0.2.0/24` is reserved documentation range and is guaranteed not to
/// host a real host): `connect()` on a connectionless UDP socket does NOT
/// send traffic; it only pins a source address chosen by the OS routing
/// table for that destination, which on a normal home LAN resolves to the
/// machine's private IPv4. The socket is dropped immediately after reading
/// the local address.
fn detect_connect_address() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:80").ok()?;
    let local_addr = socket.local_addr().ok()?;
    let ip = local_addr.ip();
    if ip.is_loopback() || ip.is_unspecified() {
        return None;
    }
    Some(ip.to_string())
}

pub fn stop(state: RemoteReceiverState) {
    state.stop();
}

/// A sender session that presented a valid shared secret at `SessionHello`.
///
/// The secret is kept for the life of the connection so every later frame can be
/// re-authorized against the device row: revoking or re-trusting a device then
/// takes effect on its next frame instead of when the connection closes.
#[derive(Clone)]
struct AuthenticatedSender {
    device_id: String,
    auth_token: String,
    /// The session the `SessionHello` authenticated; every later frame must
    /// carry it or the frame is rejected instead of delivered and acked.
    session_id: String,
}

impl AuthenticatedSender {
    fn matches(&self, session_id: &str) -> bool {
        self.session_id == session_id
    }
}

/// Compare two shared secrets without stopping at the first differing byte.
///
/// The transport has no TLS and the secret is a bearer token, so a comparison
/// that returns early leaks its prefix length to anyone who can time the reply.
fn secret_matches(expected: &str, presented: &str) -> bool {
    let expected = expected.as_bytes();
    let presented = presented.as_bytes();
    if expected.len() != presented.len() {
        return false;
    }
    let mut difference = 0u8;
    for (left, right) in expected.iter().zip(presented.iter()) {
        difference |= left ^ right;
    }
    difference == 0
}

fn generate_shared_secret() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_connection_current(
    state: &RemoteReceiverState,
    receiver_generation: u64,
    write_generation: u64,
) -> bool {
    state.is_generation_active(receiver_generation)
        && crate::db::local_data_write_gate::is_write_generation_current(write_generation)
}

async fn wait_for_shutdown(shutdown: &mut watch::Receiver<bool>) {
    if *shutdown.borrow() {
        return;
    }
    let _ = shutdown.changed().await;
}

async fn write_message_while_active(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    message: &ReceiverMessage,
    shutdown: &mut watch::Receiver<bool>,
    state: &RemoteReceiverState,
    receiver_generation: u64,
    write_generation: u64,
) -> Result<bool, String> {
    if !is_connection_current(state, receiver_generation, write_generation) {
        return Ok(false);
    }

    tokio::select! {
        result = write_message(writer, message) => {
            result?;
            Ok(is_connection_current(state, receiver_generation, write_generation))
        }
        _ = wait_for_shutdown(shutdown) => Ok(false),
    }
}

async fn record_error_while_active(
    state: &RemoteReceiverState,
    receiver_generation: u64,
    write_generation: u64,
    details: RemoteReceiverEventDetails,
    message: String,
) -> bool {
    let Ok(_write_guard) =
        crate::db::local_data_write_gate::lock_local_data_write(Some(write_generation)).await
    else {
        return false;
    };
    if !is_connection_current(state, receiver_generation, write_generation) {
        return false;
    }
    state.record_error_for_generation(receiver_generation, details, message)
}

async fn record_delivery_while_active(
    state: &RemoteReceiverState,
    receiver_generation: u64,
    write_generation: u64,
    details: RemoteReceiverEventDetails,
    delivered_at: Option<String>,
) -> bool {
    let Ok(_write_guard) =
        crate::db::local_data_write_gate::lock_local_data_write(Some(write_generation)).await
    else {
        return false;
    };
    if !is_connection_current(state, receiver_generation, write_generation) {
        return false;
    }
    state.record_delivery_for_generation(receiver_generation, details, delivered_at)
}

async fn rotate_pairing_code_while_active(
    state: &RemoteReceiverState,
    receiver_generation: u64,
    write_generation: u64,
) -> bool {
    let Ok(_write_guard) =
        crate::db::local_data_write_gate::lock_local_data_write(Some(write_generation)).await
    else {
        return false;
    };
    is_connection_current(state, receiver_generation, write_generation)
        && state.rotate_pairing_code_for_generation(receiver_generation)
}

/// Why a sender was turned away.
///
/// The code and message travel to the companion app, which shows them to the
/// person holding the phone, so they are part of the wire contract rather than
/// free-form logging text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SenderRejection {
    NotPaired,
    Unauthorized,
}

impl SenderRejection {
    fn code(self) -> &'static str {
        match self {
            Self::NotPaired => "unknown_sender",
            Self::Unauthorized => "unauthorized",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::NotPaired => "Sender is not paired.",
            Self::Unauthorized => "Sender authentication failed.",
        }
    }
}

/// Build the delivery error a rejected sender receives.
fn rejection_message(session_id: String, rejection: SenderRejection) -> ReceiverMessage {
    ReceiverMessage::DeliveryError {
        session_id,
        event_id: String::new(),
        sequence: 0,
        code: rejection.code().to_string(),
        message: rejection.message().to_string(),
    }
}

struct ConnectionMessageHandler<'a> {
    pool: &'a SqlitePool,
    state: &'a RemoteReceiverState,
    app: &'a AppHandle,
    write_generation: u64,
    receiver_generation: u64,
    writer: &'a mut tokio::net::tcp::OwnedWriteHalf,
    shutdown: &'a mut watch::Receiver<bool>,
    authenticated_sender: &'a mut Option<AuthenticatedSender>,
}

impl ConnectionMessageHandler<'_> {
    async fn handle(&mut self, envelope: SenderMessage) -> Result<bool, String> {
        match envelope {
            SenderMessage::PairingRequest {
                request_id,
                sender_device_id,
                sender_device_name,
                sender_platform,
                pairing_code,
            } => {
                self.handle_pairing_request(
                    request_id,
                    sender_device_id,
                    sender_device_name,
                    sender_platform,
                    pairing_code,
                )
                .await
            }
            SenderMessage::SessionHello {
                session_id,
                sender_device_id,
                auth_token,
            } => {
                self.handle_session_hello(session_id, sender_device_id, auth_token)
                    .await
            }
            SenderMessage::FinalText {
                session_id,
                event_id,
                sequence,
                text,
                mode,
                created_at,
            } => {
                self.handle_final_text(session_id, event_id, sequence, text, mode, created_at)
                    .await
            }
            SenderMessage::Heartbeat {
                session_id,
                sent_at,
            } => self.handle_heartbeat(session_id, sent_at).await,
        }
    }

    async fn handle_pairing_request(
        &mut self,
        request_id: String,
        sender_device_id: String,
        sender_device_name: String,
        sender_platform: String,
        pairing_code: String,
    ) -> Result<bool, String> {
        if pairing_code != self.state.status().pairing_code {
            let message = "Pairing code is invalid.".to_string();
            if !record_error_while_active(
                self.state,
                self.receiver_generation,
                self.write_generation,
                RemoteReceiverEventDetails {
                    sender_device_id: Some(sender_device_id),
                    ..RemoteReceiverEventDetails::default()
                },
                message.clone(),
            )
            .await
            {
                return Ok(false);
            }
            return write_message_while_active(
                self.writer,
                &ReceiverMessage::DeliveryError {
                    session_id: String::new(),
                    event_id: String::new(),
                    sequence: 0,
                    code: "invalid_pairing_code".to_string(),
                    message,
                },
                self.shutdown,
                self.state,
                self.receiver_generation,
                self.write_generation,
            )
            .await;
        }

        let shared_secret = generate_shared_secret();
        let sender_device = crate::domain::PairedRemoteDevice {
            id: sender_device_id,
            name: sender_device_name,
            platform: sender_platform,
            role: "sender".to_string(),
            shared_secret: shared_secret.clone(),
            paired_at: chrono::Utc::now().to_rfc3339(),
            last_seen_at: None,
            last_known_address: None,
            trusted: true,
        };

        if !is_connection_current(self.state, self.receiver_generation, self.write_generation) {
            return Ok(false);
        }
        if let Err(error) =
            crate::db::paired_remote_device_queries::upsert_paired_remote_device_for_generation(
                (*self.pool).clone(),
                &sender_device,
                self.write_generation,
            )
            .await
        {
            if !is_connection_current(self.state, self.receiver_generation, self.write_generation) {
                return Ok(false);
            }
            return Err(format!("Failed to store paired sender: {error}"));
        }
        if !is_connection_current(self.state, self.receiver_generation, self.write_generation)
            || !rotate_pairing_code_while_active(
                self.state,
                self.receiver_generation,
                self.write_generation,
            )
            .await
        {
            return Ok(false);
        }

        let receiver_status = self.state.status();
        write_message_while_active(
            self.writer,
            &ReceiverMessage::PairingAccept {
                request_id,
                receiver_device_id: receiver_status.device_id,
                receiver_device_name: receiver_status.device_name,
                receiver_platform: receiver_status.device_platform,
                shared_secret,
            },
            self.shutdown,
            self.state,
            self.receiver_generation,
            self.write_generation,
        )
        .await
    }

    /// Turn away a sender that did not authenticate, recording the reason on
    /// the receiver status and answering with the matching delivery error.
    async fn reject_sender(
        &mut self,
        session_id: String,
        sender_device_id: &str,
        rejection: SenderRejection,
    ) -> Result<bool, String> {
        if !record_error_while_active(
            self.state,
            self.receiver_generation,
            self.write_generation,
            RemoteReceiverEventDetails {
                sender_device_id: Some(sender_device_id.to_string()),
                ..RemoteReceiverEventDetails::default()
            },
            rejection.message().to_string(),
        )
        .await
        {
            return Ok(false);
        }

        write_message_while_active(
            self.writer,
            &rejection_message(session_id, rejection),
            self.shutdown,
            self.state,
            self.receiver_generation,
            self.write_generation,
        )
        .await
    }

    async fn handle_session_hello(
        &mut self,
        session_id: String,
        sender_device_id: String,
        auth_token: String,
    ) -> Result<bool, String> {
        let device_result =
            crate::db::paired_remote_device_queries::fetch_paired_remote_device_by_id(
                (*self.pool).clone(),
                &sender_device_id,
            )
            .await;
        if !is_connection_current(self.state, self.receiver_generation, self.write_generation) {
            return Ok(false);
        }
        let device =
            device_result.map_err(|error| format!("Failed to validate sender device: {error}"))?;

        match device {
            Some(device)
                if device.trusted && secret_matches(&device.shared_secret, &auth_token) => {}
            Some(_) => {
                return self
                    .reject_sender(session_id, &sender_device_id, SenderRejection::Unauthorized)
                    .await
            }
            None => {
                return self
                    .reject_sender(session_id, &sender_device_id, SenderRejection::NotPaired)
                    .await
            }
        };

        if !is_connection_current(self.state, self.receiver_generation, self.write_generation) {
            return Ok(false);
        }
        *self.authenticated_sender = Some(AuthenticatedSender {
            device_id: sender_device_id,
            auth_token,
            session_id: session_id.clone(),
        });
        self.write_session_ack(session_id).await
    }

    /// Re-authorize the connection's sender for one frame.
    ///
    /// The session was authenticated once at `SessionHello`, but a bearer token
    /// on a plain TCP stream must be re-checked per frame: a device revoked or
    /// re-trusted while it holds an open connection would otherwise keep
    /// delivering with the access it had when it connected.
    ///
    /// Returns the sender device id, or `None` when the frame must be rejected.
    /// A failed check clears the session so the peer has to present
    /// `SessionHello` again.
    async fn authorize_final_text(&mut self) -> Result<Option<String>, String> {
        let Some(session) = self.authenticated_sender.clone() else {
            return Ok(None);
        };
        let device_result =
            crate::db::paired_remote_device_queries::fetch_paired_remote_device_by_id(
                (*self.pool).clone(),
                &session.device_id,
            )
            .await;
        if !is_connection_current(self.state, self.receiver_generation, self.write_generation) {
            return Ok(None);
        }
        let authorized = device_result
            .map_err(|error| format!("Failed to validate sender device: {error}"))?
            .is_some_and(|device| {
                device.trusted && secret_matches(&device.shared_secret, &session.auth_token)
            });
        if !authorized {
            *self.authenticated_sender = None;
            return Ok(None);
        }
        Ok(Some(session.device_id))
    }

    async fn handle_final_text(
        &mut self,
        session_id: String,
        event_id: String,
        sequence: u64,
        text: String,
        mode: String,
        created_at: String,
    ) -> Result<bool, String> {
        let Some(sender_device_id) = self.authorize_final_text().await? else {
            if !record_error_while_active(
                self.state,
                self.receiver_generation,
                self.write_generation,
                RemoteReceiverEventDetails {
                    event_id: Some(event_id.clone()),
                    ..RemoteReceiverEventDetails::default()
                },
                "No authenticated sender session.".to_string(),
            )
            .await
            {
                return Ok(false);
            }
            return write_message_while_active(
                self.writer,
                &ReceiverMessage::DeliveryError {
                    session_id,
                    event_id,
                    sequence,
                    code: "unauthorized".to_string(),
                    message: "No authenticated sender session.".to_string(),
                },
                self.shutdown,
                self.state,
                self.receiver_generation,
                self.write_generation,
            )
            .await;
        };
        if let Some(active_device) = self.mismatched_session_device(&session_id) {
            return self
                .reject_session_mismatch(active_device, session_id, Some(event_id), sequence)
                .await;
        }

        if mode == "test" {
            let delivered_at = chrono::Utc::now().to_rfc3339();
            if !record_delivery_while_active(
                self.state,
                self.receiver_generation,
                self.write_generation,
                RemoteReceiverEventDetails {
                    sender_device_id: Some(sender_device_id),
                    event_id: Some(event_id.clone()),
                    ..RemoteReceiverEventDetails::default()
                },
                Some(delivered_at.clone()),
            )
            .await
            {
                return Ok(false);
            }
            return self
                .write_delivery_ack(session_id, event_id, sequence, delivered_at)
                .await;
        }

        let target_info = current_target_info();
        let target_editable = current_target_editable_status();
        let (receipt_tx, receipt_rx) = oneshot::channel();
        let receipt_event = format!("remote_delivery_{}", generate_shared_secret());
        let receipt = RendererReceipt(
            self.app,
            self.app.once(receipt_event.clone(), move |event| {
                let _ = receipt_tx.send(event.payload() == "true");
            }),
        );
        let payload = RemoteFinalTextReceivedPayload {
            sender_device_id: sender_device_id.clone(),
            event_id: event_id.clone(),
            text,
            mode,
            created_at,
            receipt_event,
        };

        let emission = {
            let Ok(_event_guard) = crate::db::local_data_write_gate::lock_local_data_write(Some(
                self.write_generation,
            ))
            .await
            else {
                return Ok(false);
            };
            if !is_connection_current(self.state, self.receiver_generation, self.write_generation) {
                return Ok(false);
            }
            // Revocation uses the same gate. Recheck here so a device revoked
            // after the initial frame validation cannot hand text to a renderer.
            if self.authorize_final_text().await?.is_none() {
                Err("Sender authorization was revoked before delivery.".to_string())
            } else {
                self.app
                    .emit(EVT_REMOTE_FINAL_TEXT_RECEIVED, payload)
                    .map_err(|error| format!("Failed to emit remote transcript event: {error}"))
            }
        };
        let delivered = match emission {
            Ok(()) => tokio::select! {
                biased;
                _ = wait_for_shutdown(self.shutdown) => return Ok(false),
                result = tokio::time::timeout(RENDERER_RECEIPT_TIMEOUT, receipt_rx) => match result {
                    Ok(Ok(true)) => Ok(()),
                    Ok(Ok(false)) => Err("The receiving window did not insert the transcript.".to_string()),
                    _ => Err("The receiving window did not confirm transcript delivery.".to_string()),
                },
            },
            Err(message) => Err(message),
        };
        drop(receipt);

        let event_details = RemoteReceiverEventDetails {
            sender_device_id: Some(sender_device_id),
            event_id: Some(event_id.clone()),
            target_class_name: target_info.class_name.clone(),
            target_title: target_info.title.clone(),
            target_editable,
        };
        match delivered {
            Ok(()) => {
                let delivered_at = chrono::Utc::now().to_rfc3339();
                if !record_delivery_while_active(
                    self.state,
                    self.receiver_generation,
                    self.write_generation,
                    event_details,
                    Some(delivered_at.clone()),
                )
                .await
                {
                    return Ok(false);
                }
                self.write_delivery_ack(session_id, event_id, sequence, delivered_at)
                    .await
            }
            Err(message) => {
                if !record_error_while_active(
                    self.state,
                    self.receiver_generation,
                    self.write_generation,
                    event_details,
                    message.clone(),
                )
                .await
                {
                    return Ok(false);
                }
                write_message_while_active(
                    self.writer,
                    &ReceiverMessage::DeliveryError {
                        session_id,
                        event_id,
                        sequence,
                        code: "delivery_unconfirmed".to_string(),
                        message,
                    },
                    self.shutdown,
                    self.state,
                    self.receiver_generation,
                    self.write_generation,
                )
                .await
            }
        }
    }

    async fn write_session_ack(&mut self, session_id: String) -> Result<bool, String> {
        write_message_while_active(
            self.writer,
            &ReceiverMessage::SessionAck {
                session_id,
                receiver_device_id: self.state.status().device_id,
            },
            self.shutdown,
            self.state,
            self.receiver_generation,
            self.write_generation,
        )
        .await
    }

    async fn write_delivery_ack(
        &mut self,
        session_id: String,
        event_id: String,
        sequence: u64,
        delivered_at: String,
    ) -> Result<bool, String> {
        write_message_while_active(
            self.writer,
            &ReceiverMessage::DeliveryAck {
                session_id,
                event_id,
                sequence,
                delivered_at,
            },
            self.shutdown,
            self.state,
            self.receiver_generation,
            self.write_generation,
        )
        .await
    }

    fn mismatched_session_device(&self, session_id: &str) -> Option<String> {
        self.authenticated_sender
            .as_ref()
            .filter(|session| !session.matches(session_id))
            .map(|session| session.device_id.clone())
    }

    async fn reject_session_mismatch(
        &mut self,
        active_device: String,
        session_id: String,
        event_id: Option<String>,
        sequence: u64,
    ) -> Result<bool, String> {
        let message = "Frame session id does not match the authenticated session.".to_string();
        if !record_error_while_active(
            self.state,
            self.receiver_generation,
            self.write_generation,
            RemoteReceiverEventDetails {
                sender_device_id: Some(active_device),
                event_id: event_id.clone(),
                ..RemoteReceiverEventDetails::default()
            },
            message.clone(),
        )
        .await
        {
            return Ok(false);
        }
        write_message_while_active(
            self.writer,
            &ReceiverMessage::DeliveryError {
                session_id,
                event_id: event_id.unwrap_or_default(),
                sequence,
                code: "session_mismatch".to_string(),
                message,
            },
            self.shutdown,
            self.state,
            self.receiver_generation,
            self.write_generation,
        )
        .await
    }

    async fn handle_heartbeat(
        &mut self,
        session_id: String,
        _sent_at: String,
    ) -> Result<bool, String> {
        if let Some(active_device) = self.mismatched_session_device(&session_id) {
            return self
                .reject_session_mismatch(active_device, session_id, None, 0)
                .await;
        }
        self.write_session_ack(session_id).await
    }
}

/// Read one newline-delimited frame, refusing a frame larger than
/// [`MAX_FRAME_BYTES`].
///
/// The cap is per frame rather than per connection, so a well-behaved peer keeps
/// its connection for as long as it sends ordinary frames. An oversized or
/// unterminated frame fails the connection instead of being parsed.
async fn read_frame<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
    frame: &mut Vec<u8>,
) -> Result<Option<String>, String> {
    frame.clear();
    loop {
        let (complete, consumed) = {
            let available = reader
                .fill_buf()
                .await
                .map_err(|err| format!("Failed to read receiver message: {err}"))?;
            if available.is_empty() {
                if frame.is_empty() {
                    return Ok(None);
                }
                return Err("Remote receiver frame ended before its newline".to_string());
            }
            let newline = available.iter().position(|byte| *byte == b'\n');
            let count = newline.unwrap_or(available.len());
            // Reserve one byte for the required newline before growing the buffer.
            if count
                > MAX_FRAME_BYTES
                    .saturating_sub(1)
                    .saturating_sub(frame.len())
            {
                return Err("Remote receiver frame exceeds the size limit".to_string());
            }
            frame.extend_from_slice(&available[..count]);
            (newline.is_some(), count + usize::from(newline.is_some()))
        };
        reader.consume(consumed);
        if complete {
            break;
        }
    }

    let frame = std::mem::take(frame);
    String::from_utf8(frame)
        .map(Some)
        .map_err(|err| format!("Remote receiver frame is not UTF-8: {err}"))
}

async fn handle_connection(
    stream: TcpStream,
    pool: SqlitePool,
    state: RemoteReceiverState,
    app: AppHandle,
    write_generation: u64,
    receiver_generation: u64,
    mut shutdown: watch::Receiver<bool>,
) -> Result<(), String> {
    if !is_connection_current(&state, receiver_generation, write_generation) {
        return Ok(());
    }

    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    let mut frame = Vec::new();
    let mut authenticated_sender: Option<AuthenticatedSender> = None;

    loop {
        let line = tokio::select! {
            result = read_frame(&mut reader, &mut frame) => result?,
            _ = wait_for_shutdown(&mut shutdown) => return Ok(()),
        };
        let Some(line) = line else {
            break;
        };
        if !is_connection_current(&state, receiver_generation, write_generation) {
            return Ok(());
        }
        let envelope: SenderMessage = serde_json::from_str(&line)
            .map_err(|err| format!("Failed to parse receiver message: {err}"))?;
        if !is_connection_current(&state, receiver_generation, write_generation) {
            return Ok(());
        }

        let keep_connection_active = {
            let mut handler = ConnectionMessageHandler {
                pool: &pool,
                state: &state,
                app: &app,
                write_generation,
                receiver_generation,
                writer: &mut writer,
                shutdown: &mut shutdown,
                authenticated_sender: &mut authenticated_sender,
            };
            handler.handle(envelope).await?
        };
        if !keep_connection_active {
            return Ok(());
        }
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn current_target_info() -> crate::platform::windows::input::WindowTargetInfo {
    crate::platform::windows::input::get_foreground_window_target_info()
}

#[cfg(target_os = "windows")]
fn current_target_editable_status() -> Option<bool> {
    Some(crate::platform::accessibility::is_text_input_focused())
}

#[cfg(not(target_os = "windows"))]
fn current_target_info() -> FallbackWindowTargetInfo {
    FallbackWindowTargetInfo {
        class_name: None,
        title: None,
    }
}

#[cfg(not(target_os = "windows"))]
fn current_target_editable_status() -> Option<bool> {
    None
}

#[cfg(not(target_os = "windows"))]
struct FallbackWindowTargetInfo {
    class_name: Option<String>,
    title: Option<String>,
}

async fn write_message(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    message: &ReceiverMessage,
) -> Result<(), String> {
    super::remote_channel::write_json_message(writer, message, "receiver").await
}

#[cfg(test)]
mod tests {
    use super::{
        read_frame, rejection_message, secret_matches, wait_for_shutdown, AuthenticatedSender,
        SenderRejection, MAX_FRAME_BYTES,
    };
    use crate::system::remote_channel::ReceiverMessage;
    use std::time::Duration;

    #[tokio::test]
    async fn stopped_listener_is_released_before_failed_bind_and_rollback() {
        use super::{bind_after_previous_listener, ListenerLease};
        use crate::state::RemoteReceiverState;
        use tokio::net::TcpListener;
        use tokio::sync::watch;

        let state = RemoteReceiverState::new();
        let listener = TcpListener::bind(("0.0.0.0", 0)).await.unwrap();
        let old_port = listener.local_addr().unwrap().port();
        let (closed, closed_rx) = watch::channel(false);
        let lease = ListenerLease {
            listener: Some(listener),
            closed,
        };
        let (shutdown, mut shutdown_rx) = watch::channel(false);
        assert!(state.start(
            "127.0.0.1".to_string(),
            old_port,
            shutdown,
            closed_rx,
            state.generation()
        ));
        state.stop();
        shutdown_rx.changed().await.unwrap();
        assert!(*shutdown_rx.borrow());

        // A cancelled waiter must not consume the notification for a later try.
        assert!(tokio::time::timeout(
            Duration::from_millis(30),
            bind_after_previous_listener(&state, old_port)
        )
        .await
        .is_err());
        assert!(TcpListener::bind(("0.0.0.0", old_port)).await.is_err());

        let occupied = TcpListener::bind(("0.0.0.0", 0)).await.unwrap();
        let occupied_port = occupied.local_addr().unwrap().port();
        drop(lease);
        assert!(bind_after_previous_listener(&state, occupied_port)
            .await
            .is_err());
        let restored = bind_after_previous_listener(&state, old_port)
            .await
            .expect("rollback must be able to rebind the released port");
        assert_eq!(restored.local_addr().unwrap().port(), old_port);
    }

    #[tokio::test]
    async fn cancelling_accept_task_releases_socket_before_notifying_waiters() {
        use super::ListenerLease;
        use tokio::net::TcpListener;
        use tokio::sync::watch;

        let listener = TcpListener::bind(("0.0.0.0", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (closed, mut closed_rx) = watch::channel(false);
        let lease = ListenerLease {
            listener: Some(listener),
            closed,
        };
        let task = tokio::spawn(async move {
            let _lease = lease;
            std::future::pending::<()>().await;
        });
        task.abort();
        let _ = task.await;
        tokio::time::timeout(Duration::from_secs(1), closed_rx.wait_for(|closed| *closed))
            .await
            .expect("listener closure notification timed out")
            .unwrap();
        TcpListener::bind(("0.0.0.0", port))
            .await
            .expect("socket must be released before the notification");
    }

    #[test]
    fn shared_secrets_compare_without_stopping_at_the_first_difference() {
        assert!(secret_matches("0123456789abcdef", "0123456789abcdef"));
        // A single differing byte, in the middle and at the end.
        assert!(!secret_matches("0123456789abcdef", "0123456789abcdee"));
        assert!(!secret_matches("0123456789abcdef", "0123456789abcde0"));
        // Length differences never compare equal, and an empty pair does.
        assert!(!secret_matches("0123456789abcdef", "0123456789abcde"));
        assert!(!secret_matches("", "0"));
        assert!(secret_matches("", ""));
    }

    #[test]
    fn rejected_senders_get_the_code_and_text_the_companion_app_shows() {
        assert_eq!(SenderRejection::NotPaired.code(), "unknown_sender");
        assert_eq!(
            SenderRejection::NotPaired.message(),
            "Sender is not paired."
        );
        assert_eq!(SenderRejection::Unauthorized.code(), "unauthorized");
        assert_eq!(
            SenderRejection::Unauthorized.message(),
            "Sender authentication failed."
        );
    }

    #[test]
    fn only_the_session_the_hello_authenticated_is_accepted() {
        let session = AuthenticatedSender {
            device_id: "device-1".to_string(),
            auth_token: "token".to_string(),
            session_id: "session-1".to_string(),
        };
        assert!(session.matches("session-1"));
        assert!(!session.matches("session-2"));
    }

    #[test]
    fn a_rejection_carries_no_event_identity_so_the_sender_can_retry() {
        assert_eq!(
            rejection_message("session-1".to_string(), SenderRejection::Unauthorized),
            ReceiverMessage::DeliveryError {
                session_id: "session-1".to_string(),
                event_id: String::new(),
                sequence: 0,
                code: "unauthorized".to_string(),
                message: "Sender authentication failed.".to_string(),
            }
        );
    }

    #[tokio::test]
    async fn a_frame_larger_than_the_cap_fails_the_connection() {
        let oversized = vec![b'a'; MAX_FRAME_BYTES + 1];
        let mut reader: &[u8] = &oversized;
        let mut frame = Vec::new();

        let err = read_frame(&mut reader, &mut frame)
            .await
            .expect_err("an oversized frame is refused");

        assert!(err.contains("size limit"), "{err}");
    }

    #[tokio::test]
    async fn a_complete_json_value_without_a_newline_is_not_a_frame() {
        let mut reader: &[u8] = b"{\"text\":\"partial\"}";
        let err = read_frame(&mut reader, &mut Vec::new())
            .await
            .expect_err("an unterminated frame is refused even when it contains valid JSON");
        assert!(err.contains("newline"), "{err}");
    }

    #[tokio::test]
    async fn frame_limit_includes_the_newline() {
        let mut at_limit = vec![b'a'; MAX_FRAME_BYTES - 1];
        at_limit.push(b'\n');
        let mut reader: &[u8] = &at_limit;
        let result = read_frame(&mut reader, &mut Vec::new()).await.unwrap();
        assert_eq!(result.unwrap().len(), MAX_FRAME_BYTES - 1);

        let mut over_limit = vec![b'a'; MAX_FRAME_BYTES];
        over_limit.push(b'\n');
        let mut reader: &[u8] = &over_limit;
        let err = read_frame(&mut reader, &mut Vec::new())
            .await
            .expect_err("the newline counts toward the size limit");
        assert!(err.contains("size limit"), "{err}");
    }

    #[tokio::test]
    async fn fragmented_utf8_frame_and_clean_eof_are_handled() {
        let bytes = "{\"text\":\"café\"}\n".as_bytes();
        let mut reader = tokio::io::BufReader::with_capacity(2, bytes);
        let mut frame = Vec::new();
        assert_eq!(
            read_frame(&mut reader, &mut frame).await.unwrap(),
            Some("{\"text\":\"café\"}".to_string())
        );
        assert_eq!(read_frame(&mut reader, &mut frame).await.unwrap(), None);
    }

    #[tokio::test]
    async fn oversized_read_does_not_copy_unbounded_input_into_the_frame() {
        let oversized = vec![b'a'; MAX_FRAME_BYTES * 2];
        let mut reader: &[u8] = &oversized;
        let mut frame = Vec::new();
        assert!(read_frame(&mut reader, &mut frame).await.is_err());
        assert!(frame.is_empty());
    }

    #[tokio::test]
    async fn frames_are_read_one_line_at_a_time_and_reject_a_partial_last_frame() {
        let mut reader: &[u8] = b"{\"a\":1}\n{\"b\":2}\n{\"c\":";
        let mut frame = Vec::new();

        assert_eq!(
            read_frame(&mut reader, &mut frame).await.unwrap(),
            Some("{\"a\":1}".to_string())
        );
        assert_eq!(
            read_frame(&mut reader, &mut frame).await.unwrap(),
            Some("{\"b\":2}".to_string())
        );
        let err = read_frame(&mut reader, &mut frame)
            .await
            .expect_err("a partial final frame is refused");
        assert!(err.contains("newline"), "{err}");
        assert_eq!(read_frame(&mut reader, &mut frame).await.unwrap(), None);
    }

    #[tokio::test]
    async fn shutdown_signal_releases_a_waiting_connection_task() {
        let (shutdown, mut receiver) = tokio::sync::watch::channel(false);
        let waiting = tokio::spawn(async move {
            wait_for_shutdown(&mut receiver).await;
        });

        shutdown.send(true).expect("receiver is still waiting");
        tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .expect("shutdown interrupts the connection wait")
            .expect("wait task does not panic");
    }
}
