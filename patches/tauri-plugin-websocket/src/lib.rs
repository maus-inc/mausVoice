// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Open a WebSocket connection using a Rust client in JS.

#![doc(
    html_logo_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png",
    html_favicon_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png"
)]

use futures_util::{stream::SplitSink, SinkExt, StreamExt, TryStreamExt};
use http::header::{HeaderName, HeaderValue};
use serde::{ser::Serializer, Deserialize, Serialize};
use tauri::{
    ipc::Channel,
    plugin::{Builder as PluginBuilder, TauriPlugin},
    Manager, Runtime, State, Window,
};
use tokio::{net::TcpStream, sync::Mutex};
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

use std::{collections::HashMap, sync::Arc};
use std::str::FromStr;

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
    #[error("WebSocket destination is not approved by the saved provider configuration")]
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

#[derive(Default)]
struct ConnectionManager(Mutex<HashMap<Id, Arc<Mutex<WebSocketWriter>>>>);

fn normalize_host(host: &str) -> String {
    host.trim_end_matches('.')
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase()
}

/// Exact hostnames approved by the application from trusted provider defaults
/// and saved API-key streaming configurations. The renderer cannot grant
/// itself additional destinations.
#[derive(Default)]
pub struct AllowedHosts(std::sync::RwLock<std::collections::HashSet<String>>);

impl AllowedHosts {
    pub fn replace(&self, hosts: impl IntoIterator<Item = String>) {
        let normalized = hosts
            .into_iter()
            .map(|host| normalize_host(&host))
            .collect();
        *self
            .0
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = normalized;
    }

    fn permits(&self, host: &str) -> bool {
        self.0
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains(&normalize_host(host))
    }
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
    let local_plaintext = target.scheme() == "ws"
        && matches!(normalize_host(host).as_str(), "localhost" | "127.0.0.1" | "::1");
    if (target.scheme() == "ws" && !local_plaintext) || !allowed_hosts.permits(host) {
        return Err(Error::DestinationNotAllowed);
    }
    let id = rand::random();
    let mut request = url.into_client_request()?;

    if let Some(headers) = config.as_ref().and_then(|c| c.headers.as_ref()) {
        for (k, v) in headers {
            let header_name = HeaderName::from_str(k.as_str())?;
            let header_value = HeaderValue::from_str(v.as_str())?;
            request.headers_mut().insert(header_name, header_value);
        }
    }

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

    let (write, read) = ws_stream.split();
    {
        let manager = window.state::<ConnectionManager>();
        manager
            .0
            .lock()
            .await
            .insert(id, Arc::new(Mutex::new(write)));
    }

    tauri::async_runtime::spawn(async move {
        let reader_window = window.clone();
        let reader_channel = on_message.clone();
        let result = read
            .try_for_each(move |message| {
                let window_ = reader_window.clone();
                let on_message_ = reader_channel.clone();
                async move {
                    if let Message::Close(_) = &message {
                        window_
                            .state::<ConnectionManager>()
                            .0
                            .lock()
                            .await
                            .remove(&id);
                    }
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
                    let _ = on_message_.send(response);
                    Ok::<(), tokio_tungstenite::tungstenite::Error>(())
                }
            })
            .await;
        if let Err(error) = result {
            let _ = on_message.send(serde_json::to_value(Error::from(error)).unwrap());
        }
        window
            .state::<ConnectionManager>()
            .0
            .lock()
            .await
            .remove(&id);
    });

    Ok(id)
}

#[tauri::command]
async fn send(
    manager: State<'_, ConnectionManager>,
    id: Id,
    message: WebSocketMessage,
) -> Result<()> {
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
    let writer = manager
        .0
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or(Error::ConnectionNotFound(id))?;
    let sent = {
        let mut writer = writer.lock().await;
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            writer.send(message),
        )
        .await
    };
    match sent {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => {
            manager.0.lock().await.remove(&id);
            Err(Error::from(error))
        }
        Err(_) => {
            // A timed-out SinkExt::send may have written only part of a frame.
            // Drop the writer so later commands cannot mistake that connection
            // for a healthy transport or remain queued behind it.
            manager.0.lock().await.remove(&id);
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
