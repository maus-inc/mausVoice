// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Open a WebSocket connection using a Rust client in JS.

#![doc(
    html_logo_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png",
    html_favicon_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png"
)]

use futures_util::{
    stream::{SplitSink, SplitStream},
    SinkExt, StreamExt,
};
use http::header::{HeaderName, HeaderValue};
use serde::{ser::Serializer, Deserialize, Serialize};
use tauri::{
    ipc::Channel,
    plugin::{Builder as PluginBuilder, TauriPlugin},
    AppHandle, Manager, Runtime, State, Window,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::{
    net::TcpStream,
    sync::{oneshot, watch, Mutex, RwLock},
};
#[cfg(any(feature = "rustls-tls", feature = "native-tls"))]
use tokio_tungstenite::connect_async_tls_with_config;
#[cfg(not(any(feature = "rustls-tls", feature = "native-tls")))]
use tokio_tungstenite::connect_async_with_config;
use tokio_tungstenite::{
    tungstenite::{
        client::IntoClientRequest,
        protocol::{CloseFrame as ProtocolCloseFrame, WebSocketConfig},
        Message,
    },
    Connector, MaybeTlsStream, WebSocketStream,
};

use std::str::FromStr;
use std::{collections::HashMap, sync::Arc};

type Id = u32;
type WebSocket = WebSocketStream<MaybeTlsStream<TcpStream>>;
type WebSocketWriter = SplitSink<WebSocket, Message>;
type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
enum Error {
    #[error(transparent)]
    Websocket(#[from] tokio_tungstenite::tungstenite::Error),
    #[error("connection not found for the given id: {0}")]
    ConnectionNotFound(Id),
    #[error("WebSocket destination was not approved by the native session policy")]
    DestinationNotAllowed,
    #[error("WebSocket send timed out")]
    SendTimeout,
    #[error(transparent)]
    InvalidHeaderValue(#[from] tokio_tungstenite::tungstenite::http::header::InvalidHeaderValue),
    #[error(transparent)]
    InvalidHeaderName(#[from] tokio_tungstenite::tungstenite::http::header::InvalidHeaderName),
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(self.to_string().as_str())
    }
}

#[derive(Clone)]
struct ActiveConnection {
    origin: String,
    // Taking the writer under this shared lock permanently disables a
    // connection, including sends that already cloned this entry and are
    // waiting to acquire the writer lock.
    writer: Arc<Mutex<Option<WebSocketWriter>>>,
    reader_cancel: watch::Sender<bool>,
}

#[derive(Default)]
struct ConnectionManager(Mutex<HashMap<Id, ActiveConnection>>);

async fn discard_connection(manager: &ConnectionManager, id: Id) {
    let connection = manager.0.lock().await.remove(&id);
    if let Some(connection) = connection {
        drop(connection.writer.lock().await.take());
        connection.reader_cancel.send_replace(true);
    }
}

/// Wait for the next frame or for the connection to be torn down.
///
/// The reader owns this wait so a client Close can end it without a peer reply:
/// `None` means either the stream ended or the cancel signal fired, and both
/// stop the read loop.
async fn read_next_or_cancel(
    read: &mut SplitStream<WebSocket>,
    cancel: &mut watch::Receiver<bool>,
) -> Option<std::result::Result<Message, tokio_tungstenite::tungstenite::Error>> {
    tokio::select! {
        _ = cancel.changed() => None,
        incoming = read.next() => incoming,
    }
}

fn is_loopback_host(host: &str) -> bool {
    matches!(
        host.trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase()
            .as_str(),
        "localhost" | "127.0.0.1" | "::1"
    )
}

/// Destinations shipped as part of the native provider integrations. Any
/// other external WebSocket origin needs a fresh, OS-owned approval each app
/// session. Saved settings never populate this policy.
pub struct AllowedHosts {
    trusted_origins: std::collections::HashSet<String>,
    session_approved_origins: std::sync::RwLock<std::collections::HashSet<String>>,
    prompt_lock: Mutex<()>,
    // Concurrent sockets may send independently; approval changes and session
    // revocation take the exclusive side before updating the policy.
    authorization_lock: RwLock<()>,
    authorization_epoch: std::sync::atomic::AtomicU64,
}

impl Default for AllowedHosts {
    fn default() -> Self {
        Self {
            trusted_origins: ["wss://api.openai.com", "wss://api.x.ai"]
                .into_iter()
                .map(str::to_string)
                .collect(),
            session_approved_origins: std::sync::RwLock::default(),
            prompt_lock: Mutex::new(()),
            authorization_lock: RwLock::new(()),
            authorization_epoch: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

impl AllowedHosts {
    fn permits_origin(&self, origin: &str) -> bool {
        if self.trusted_origins.contains(origin)
            || self
                .session_approved_origins
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .contains(origin)
        {
            return true;
        }
        url::Url::parse(origin)
            .ok()
            .and_then(|url| url.host_str().map(is_loopback_host))
            .unwrap_or(false)
    }

    async fn register_connection<T, F, Fut>(
        &self,
        expected_epoch: u64,
        origin: &str,
        register: F,
    ) -> Result<T>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = T>,
    {
        let _authorization_guard = self.authorization_lock.read().await;
        if self
            .authorization_epoch
            .load(std::sync::atomic::Ordering::Acquire)
            != expected_epoch
            || !self.permits_origin(origin)
        {
            return Err(Error::DestinationNotAllowed);
        }

        Ok(register().await)
    }

    fn record_user_decision(&self, origin: &str, approved: bool, prompt_epoch: u64) -> bool {
        if !approved
            || self
                .authorization_epoch
                .load(std::sync::atomic::Ordering::Acquire)
                != prompt_epoch
        {
            return false;
        }
        self.session_approved_origins
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(origin.to_string());
        true
    }

    fn clear_session_approvals(&self) {
        self.session_approved_origins
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.authorization_epoch
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    }

    async fn authorize<R: Runtime>(
        &self,
        window: &Window<R>,
        origin: &str,
        host: &str,
    ) -> Result<()> {
        if is_loopback_host(host) || self.permits_origin(origin) {
            return Ok(());
        }

        // Serialize first-use prompts. A concurrent connection to the same
        // destination rechecks the in-memory decision after the first dialog.
        let _prompt_guard = self.prompt_lock.lock().await;
        if self.permits_origin(origin) {
            return Ok(());
        }
        let prompt_epoch = self
            .authorization_epoch
            .load(std::sync::atomic::Ordering::Acquire);

        let (decision_tx, decision_rx) = oneshot::channel();
        window
            .dialog()
            .message(format!(
                "mausVoice is about to connect to an external WebSocket server that may receive microphone audio.\n\nDestination: {origin}\n\nAllow this destination until mausVoice closes? This approval is kept in memory and is not saved with your settings."
            ))
            .title("External audio destination")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Allow for this session".to_string(),
                "Deny".to_string(),
            ))
            .parent(window)
            .show(move |approved| {
                let _ = decision_tx.send(approved);
            });

        let approved = decision_rx.await.unwrap_or(false);
        let _authorization_guard = self.authorization_lock.write().await;
        if self.record_user_decision(origin, approved, prompt_epoch) {
            Ok(())
        } else {
            Err(Error::DestinationNotAllowed)
        }
    }
}

/// Forget approvals and close every active native WebSocket connection.
/// The app calls this before a local-data wipe; no renderer command can grant
/// these approvals again.
pub async fn clear_session_authorizations<R: Runtime>(app: &AppHandle<R>) {
    let Some(allowed_hosts) = app.try_state::<AllowedHosts>() else {
        return;
    };
    let _authorization_guard = allowed_hosts.authorization_lock.write().await;
    allowed_hosts.clear_session_approvals();

    let Some(manager) = app.try_state::<ConnectionManager>() else {
        return;
    };
    let revoked = manager
        .0
        .lock()
        .await
        .drain()
        .map(|(_, connection)| connection)
        .collect::<Vec<_>>();

    futures_util::future::join_all(revoked.into_iter().map(|connection| async move {
        let mut writer = connection.writer.lock().await;
        if let Some(writer) = writer.as_mut() {
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(1),
                writer.send(Message::Close(None)),
            )
            .await;
        }
        drop(writer.take());
        drop(writer);
        connection.reader_cancel.send_replace(true);
    }))
    .await;
}

#[cfg(any(feature = "rustls-tls", feature = "native-tls"))]
struct TlsConnector(Mutex<Option<Connector>>);

enum Max {
    None,
    Number(usize),
}

impl<'de> Deserialize<'de> for Max {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Value {
            String(String),
            Number(usize),
        }

        match Value::deserialize(deserializer)? {
            Value::String(value) if value == "none" => Ok(Self::None),
            Value::String(_) => Err(serde::de::Error::custom(
                "expected a size or the string none",
            )),
            Value::Number(size) => Ok(Self::Number(size)),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionConfig {
    pub read_buffer_size: Option<usize>,
    pub write_buffer_size: Option<usize>,
    pub max_write_buffer_size: Option<usize>,
    pub max_message_size: Option<Max>,
    pub max_frame_size: Option<Max>,
    #[serde(default)]
    pub accept_unmasked_frames: bool,
    pub headers: Option<Vec<(String, String)>>,
}

impl From<ConnectionConfig> for WebSocketConfig {
    fn from(config: ConnectionConfig) -> Self {
        let mut builder =
            WebSocketConfig::default().accept_unmasked_frames(config.accept_unmasked_frames);

        if let Some(read_buffer_size) = config.read_buffer_size {
            builder = builder.read_buffer_size(read_buffer_size)
        }

        if let Some(write_buffer_size) = config.write_buffer_size {
            builder = builder.write_buffer_size(write_buffer_size)
        }

        if let Some(max_write_buffer_size) = config.max_write_buffer_size {
            builder = builder.max_write_buffer_size(max_write_buffer_size)
        }

        if let Some(max_message_size) = config.max_message_size {
            let max_size = match max_message_size {
                Max::None => Option::None,
                Max::Number(n) => Some(n),
            };
            builder = builder.max_message_size(max_size);
        }

        if let Some(max_frame_size) = config.max_frame_size {
            let max_size = match max_frame_size {
                Max::None => Option::None,
                Max::Number(n) => Some(n),
            };
            builder = builder.max_frame_size(max_size);
        }

        builder
    }
}

#[derive(Deserialize, Serialize)]
struct CloseFrame {
    pub code: u16,
    pub reason: String,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", content = "data")]
enum WebSocketMessage {
    Text(String),
    Binary(Vec<u8>),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close(Option<CloseFrame>),
}

#[tauri::command]
async fn connect<R: Runtime>(
    window: Window<R>,
    allowed_hosts: State<'_, AllowedHosts>,
    url: String,
    on_message: Channel<serde_json::Value>,
    config: Option<ConnectionConfig>,
) -> Result<Id> {
    let target = url::Url::parse(&url).map_err(|_| Error::DestinationNotAllowed)?;
    if !matches!(target.scheme(), "ws" | "wss")
        || !target.username().is_empty()
        || target.password().is_some()
        || target.fragment().is_some()
    {
        return Err(Error::DestinationNotAllowed);
    }
    let host = target.host_str().ok_or(Error::DestinationNotAllowed)?;
    let local_plaintext = target.scheme() == "ws" && is_loopback_host(host);
    if target.scheme() == "ws" && !local_plaintext {
        return Err(Error::DestinationNotAllowed);
    }
    let origin = target.origin().ascii_serialization();
    let id = rand::random();
    let mut request = url.into_client_request()?;

    if let Some(headers) = config.as_ref().and_then(|c| c.headers.as_ref()) {
        for (k, v) in headers {
            let header_name = HeaderName::from_str(k.as_str())?;
            let header_value = HeaderValue::from_str(v.as_str())?;
            request.headers_mut().insert(header_name, header_value);
        }
    }
    // A local-data clear revokes session approvals and drains active sockets.
    // Snapshot its generation before any async authorization or network work so
    // a trusted-origin connection that completes after that drain cannot be
    // registered as a fresh, untracked socket.
    let connection_epoch = allowed_hosts
        .authorization_epoch
        .load(std::sync::atomic::Ordering::Acquire);
    allowed_hosts.authorize(&window, &origin, host).await?;

    #[cfg(any(feature = "rustls-tls", feature = "native-tls"))]
    let tls_connector = match window.try_state::<TlsConnector>() {
        Some(tls_connector) => tls_connector.0.lock().await.clone(),
        None => None,
    };

    #[cfg(any(feature = "rustls-tls", feature = "native-tls"))]
    let (ws_stream, _) =
        connect_async_tls_with_config(request, config.map(Into::into), false, tls_connector)
            .await?;
    #[cfg(not(any(feature = "rustls-tls", feature = "native-tls")))]
    let (ws_stream, _) = connect_async_with_config(request, config.map(Into::into), false).await?;

    // Keep the clear-session read guard through registration. If a clear ran
    // during the handshake, the callback is never invoked and the unsplit
    // stream is dropped with this future.
    let registration_window = window.clone();
    let connection_origin = origin.clone();
    let (reader_cancel, mut reader_cancel_rx) = watch::channel(false);
    let read = allowed_hosts
        .register_connection(connection_epoch, &origin, move || async move {
            let (write, read) = ws_stream.split();
            let manager = registration_window.state::<ConnectionManager>();
            manager.0.lock().await.insert(
                id,
                ActiveConnection {
                    origin: connection_origin,
                    writer: Arc::new(Mutex::new(Some(write))),
                    reader_cancel,
                },
            );
            read
        })
        .await?;

    tauri::async_runtime::spawn(async move {
        let mut read = read;
        loop {
            let Some(incoming) = read_next_or_cancel(&mut read, &mut reader_cancel_rx).await else {
                break;
            };
            let message = match incoming {
                Ok(message) => message,
                Err(error) => {
                    let _ = on_message.send(serde_json::to_value(Error::from(error)).unwrap());
                    break;
                }
            };
            let is_close = matches!(&message, Message::Close(_));
            let response = match message {
                Message::Text(t) => {
                    serde_json::to_value(WebSocketMessage::Text(t.to_string())).unwrap()
                }
                Message::Binary(t) => {
                    serde_json::to_value(WebSocketMessage::Binary(t.to_vec())).unwrap()
                }
                Message::Ping(t) => {
                    serde_json::to_value(WebSocketMessage::Ping(t.to_vec())).unwrap()
                }
                Message::Pong(t) => {
                    serde_json::to_value(WebSocketMessage::Pong(t.to_vec())).unwrap()
                }
                Message::Close(t) => {
                    serde_json::to_value(WebSocketMessage::Close(t.map(|v| CloseFrame {
                        code: v.code.into(),
                        reason: v.reason.to_string(),
                    })))
                    .unwrap()
                }
                Message::Frame(_) => serde_json::Value::Null,
            };
            let _ = on_message.send(response);
            if is_close {
                break;
            }
        }
        discard_connection(&window.state::<ConnectionManager>(), id).await;
    });

    Ok(id)
}

#[tauri::command]
async fn send(
    manager: State<'_, ConnectionManager>,
    allowed_hosts: State<'_, AllowedHosts>,
    id: Id,
    message: WebSocketMessage,
) -> Result<()> {
    let closes_connection = matches!(&message, WebSocketMessage::Close(_));
    let message = match message {
        WebSocketMessage::Text(t) => Message::Text(t.into()),
        WebSocketMessage::Binary(t) => Message::Binary(t.into()),
        WebSocketMessage::Ping(t) => Message::Ping(t.into()),
        WebSocketMessage::Pong(t) => Message::Pong(t.into()),
        WebSocketMessage::Close(t) => Message::Close(t.map(|v| ProtocolCloseFrame {
            code: v.code.into(),
            reason: v.reason.into(),
        })),
    };
    let _authorization_guard = allowed_hosts.authorization_lock.read().await;
    let connection = manager
        .0
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or(Error::ConnectionNotFound(id))?;
    if !allowed_hosts.permits_origin(&connection.origin) {
        discard_connection(&manager, id).await;
        return Err(Error::DestinationNotAllowed);
    }
    let mut writer_guard = connection.writer.lock().await;
    let sent = {
        let Some(writer) = writer_guard.as_mut() else {
            return Err(Error::ConnectionNotFound(id));
        };
        tokio::time::timeout(std::time::Duration::from_secs(10), writer.send(message)).await
    };
    match sent {
        Ok(Ok(())) if closes_connection => {
            // A client Close is terminal for this native connection. Disable
            // queued writers and cancel the reader even if the peer never
            // answers the close handshake.
            drop(writer_guard.take());
            drop(writer_guard);
            discard_connection(&manager, id).await;
            Ok(())
        }
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => {
            drop(writer_guard.take());
            drop(writer_guard);
            discard_connection(&manager, id).await;
            Err(Error::from(error))
        }
        Err(_) => {
            // Invalidate and drop the writer before releasing its lock. Sends
            // that already cloned this connection will then see `None` instead
            // of writing to a possibly partially framed stream.
            drop(writer_guard.take());
            drop(writer_guard);
            discard_connection(&manager, id).await;
            Err(Error::SendTimeout)
        }
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::default().build()
}

#[derive(Default)]
pub struct Builder {
    tls_connector: Option<Connector>,
}

impl Builder {
    pub fn new() -> Self {
        Self {
            tls_connector: None,
        }
    }

    pub fn tls_connector(mut self, connector: Connector) -> Self {
        self.tls_connector.replace(connector);
        self
    }

    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        PluginBuilder::new("websocket")
            .invoke_handler(tauri::generate_handler![connect, send])
            .setup(|app, _api| {
                app.manage(ConnectionManager::default());
                app.manage(AllowedHosts::default());
                #[cfg(any(feature = "rustls-tls", feature = "native-tls"))]
                app.manage(TlsConnector(Mutex::new(self.tls_connector)));
                Ok(())
            })
            .build()
    }
}

#[cfg(test)]
mod policy_tests;
