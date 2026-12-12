//! Link v2 host: TLS listener, pairing endpoints, authenticated WebSocket
//! sessions, text delivery, settings and sync.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch, Mutex, RwLock};
use tokio_rustls::TlsAcceptor;

use super::pairing;
use super::protocol::{
    new_id, now_iso, DevicePlatform, DictationStateMessage, InboundMessage, LinkCapability,
    LinkError, LinkErrorCode, PairApprove, PairChallenge, PairReject, PairRequest, SessionHello,
    SessionWelcome, SettingsValue, SyncAck, SyncGroupId, SyncPage, SyncPush, TextAck, TextDeliver,
    TextRoute, HEARTBEAT_INTERVAL_MS, PROTOCOL_VERSION,
};
use super::store::{LinkDevice, LinkStore};
use super::tls::LinkTlsIdentity;
use super::ws;

pub const EVT_LINK_PAIRING_REQUEST: &str = "link_pairing_request";
pub const EVT_LINK_DEVICE_CONNECTED: &str = "link_device_connected";
pub const EVT_LINK_DEVICE_REVOKED: &str = "link_device_revoked";
pub const EVT_LINK_HOST_STATUS: &str = "link_host_status";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingRequestEvent {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub scopes: Vec<String>,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkHostStatus {
    pub running: bool,
    pub port: u16,
    pub addresses: Vec<String>,
    pub fingerprint_sha256: String,
    pub device_id: String,
    pub device_name: String,
    pub pairing_pin: Option<String>,
    pub pairing_expires_at: Option<String>,
    pub connected_devices: Vec<String>,
    pub paired_devices: Vec<LinkDevice>,
}

#[derive(Debug, Clone)]
pub struct HostConfig {
    pub data_dir: std::path::PathBuf,
    pub bind_port: u16,
    pub device_name: String,
    pub auto_approve: bool,
    pub pairing_ttl: Duration,
}

impl HostConfig {
    pub fn new(data_dir: std::path::PathBuf) -> Self {
        Self {
            data_dir,
            bind_port: 0,
            device_name: hostname::get()
                .ok()
                .and_then(|name| name.into_string().ok())
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| "mausVoice desktop".to_string()),
            auto_approve: false,
            pairing_ttl: Duration::from_secs(120),
        }
    }
}

#[derive(Clone)]
pub enum EventSink {
    App(tauri::AppHandle),
    Recording(Arc<Mutex<Vec<String>>>),
    None,
}

impl EventSink {
    async fn emit(&self, event: &str, payload: impl Serialize + Clone) {
        if let Self::App(app) = self {
            use tauri::Emitter;
            let _ = app.emit(event, payload);
        } else if let Self::Recording(events) = self {
            events.lock().await.push(event.to_string());
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveredText {
    pub device_id: String,
    pub event_id: String,
    pub text: String,
    pub route: String,
}

pub const EVT_LINK_DICTATION_START: &str = "link_dictation_start";
pub const EVT_LINK_DICTATION_CANCEL: &str = "link_dictation_cancel";

#[derive(Clone)]
pub enum DictationSink {
    App(tauri::AppHandle),
    Recording(Arc<Mutex<Vec<String>>>),
}

impl DictationSink {
    async fn command(&self, event: &str, command_id: &str) {
        match self {
            Self::App(app) => {
                use tauri::Emitter;
                let _ = app.emit(event, serde_json::json!({ "commandId": command_id }));
            }
            Self::Recording(events) => events.lock().await.push(event.to_string()),
        }
    }
}

#[derive(Clone)]
pub enum TextSink {
    App(tauri::AppHandle),
    Recording(Arc<Mutex<Vec<DeliveredText>>>),
}

impl TextSink {
    async fn deliver(
        &self,
        device_id: &str,
        event_id: &str,
        text: &str,
        route: TextRoute,
    ) -> Result<(), String> {
        match self {
            Self::Recording(records) => {
                records.lock().await.push(DeliveredText {
                    device_id: device_id.to_string(),
                    event_id: event_id.to_string(),
                    text: text.to_string(),
                    route: match route {
                        TextRoute::Focused => "focused",
                        TextRoute::Clipboard => "clipboard",
                    }
                    .to_string(),
                });
                Ok(())
            }
            Self::App(app) => deliver_to_renderer(app, device_id, event_id, text, route).await,
        }
    }
}

async fn deliver_to_renderer(
    app: &tauri::AppHandle,
    device_id: &str,
    event_id: &str,
    text: &str,
    route: TextRoute,
) -> Result<(), String> {
    use tauri::{Emitter, Listener};
    let (receipt_tx, receipt_rx) = oneshot::channel();
    let receipt_event = format!("link_delivery_{}", pairing::random_hex(8));
    let listener = app.once(receipt_event.clone(), move |event| {
        let _ = receipt_tx.send(event.payload() == "true");
    });
    let payload = crate::system::remote_receiver::RemoteFinalTextReceivedPayload {
        sender_device_id: device_id.to_string(),
        event_id: event_id.to_string(),
        text: text.to_string(),
        mode: match route {
            TextRoute::Focused => "focused",
            TextRoute::Clipboard => "clipboard",
        }
        .to_string(),
        created_at: now_iso(),
        receipt_event,
    };
    if let Err(error) = app.emit(
        crate::system::remote_receiver::EVT_REMOTE_FINAL_TEXT_RECEIVED,
        payload,
    ) {
        app.unlisten(listener);
        return Err(format!("Failed to emit Link transcript event: {error}"));
    }
    let result = tokio::time::timeout(Duration::from_secs(5), receipt_rx).await;
    app.unlisten(listener);
    match result {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err("The desktop did not insert the transcript".to_string()),
        _ => Err("The desktop did not confirm transcript delivery".to_string()),
    }
}

struct PairingSession {
    server_nonce: String,
    client_nonce: String,
    proof_key: String,
    scopes: Vec<LinkCapability>,
    expires_at: std::time::Instant,
    approval: Option<oneshot::Sender<bool>>,
    attempts: u32,
}

struct PairingState {
    pin: String,
    expires_at: std::time::Instant,
    sessions: HashMap<String, PairingSession>,
    active: bool,
}

struct SessionControl {
    device_id: String,
    shutdown: watch::Sender<bool>,
    outbound: mpsc::UnboundedSender<String>,
}

pub struct LinkHost {
    pub status: Arc<RwLock<LinkHostStatus>>,
    pub store: LinkStore,
    identity: LinkTlsIdentity,
    device_id: String,
    device_name: String,
    pairing: Arc<Mutex<PairingState>>,
    sessions: Arc<Mutex<Vec<SessionControl>>>,
    events: EventSink,
    text_sink: TextSink,
    dictation_sink: DictationSink,
    dictation_commands: Arc<Mutex<HashMap<String, std::time::Instant>>>,
    dictation_sequence: Arc<std::sync::atomic::AtomicU64>,
    active_dictation: Arc<Mutex<Option<(String, String)>>>,
    auto_approve: bool,
}

pub struct HostHandle {
    pub status: Arc<RwLock<LinkHostStatus>>,
    pub store: LinkStore,
    pub identity: LinkTlsIdentity,
    pairing: Arc<Mutex<PairingState>>,
    sessions: Arc<Mutex<Vec<SessionControl>>>,
    shutdown: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
    mdns: Option<super::mdns::Handle>,
    dictation_sequence: Arc<std::sync::atomic::AtomicU64>,
    active_dictation: Arc<Mutex<Option<(String, String)>>>,
}

impl HostHandle {
    pub async fn stop(self) {
        let _ = self.shutdown.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(3), self.task).await;
        if let Some(mdns) = self.mdns {
            mdns.stop.store(true, std::sync::atomic::Ordering::Relaxed);
            let _ = mdns.thread.join();
        }
        let mut status = self.status.write().await;
        status.running = false;
        status.pairing_pin = None;
        status.pairing_expires_at = None;
        status.connected_devices.clear();
    }

    pub async fn start_pairing(&self, pin: Option<String>) -> String {
        let pin = pin.unwrap_or_else(pairing::generate_pin);
        let mut pairing_state = self.pairing.lock().await;
        pairing_state.pin = pin.clone();
        pairing_state.expires_at = std::time::Instant::now() + Duration::from_secs(120);
        pairing_state.active = true;
        pairing_state.sessions.clear();
        let mut status = self.status.write().await;
        status.pairing_pin = Some(pin.clone());
        status.pairing_expires_at = Some(expires_iso(120));
        pin
    }

    pub async fn cancel_pairing(&self) {
        let mut pairing_state = self.pairing.lock().await;
        pairing_state.active = false;
        pairing_state.sessions.clear();
        let mut status = self.status.write().await;
        status.pairing_pin = None;
        status.pairing_expires_at = None;
    }

    pub async fn approve_pairing(&self, device_id: &str, approved: bool) -> bool {
        let mut pairing_state = self.pairing.lock().await;
        let Some(session) = pairing_state.sessions.get_mut(device_id) else {
            return false;
        };
        let Some(sender) = session.approval.take() else {
            return false;
        };
        sender.send(approved).is_ok()
    }

    pub async fn revoke(&self, device_id: &str) -> Result<bool, String> {
        let revoked = self.store.revoke_device(device_id).await?;
        if revoked {
            let mut sessions = self.sessions.lock().await;
            sessions.retain(|session| {
                if session.device_id == device_id {
                    let _ = session.shutdown.send(true);
                    false
                } else {
                    true
                }
            });
            let mut status = self.status.write().await;
            status.connected_devices.retain(|id| id != device_id);
        }
        Ok(revoked)
    }

    pub async fn refresh_devices(&self) -> Result<(), String> {
        let devices = self.store.list_devices().await?;
        self.status.write().await.paired_devices = devices;
        Ok(())
    }
}

impl HostHandle {
    pub async fn publish_dictation_state(
        &self,
        command_id: &str,
        state: &'static str,
    ) -> Result<(), String> {
        let active = self.active_dictation.lock().await.clone();
        let Some((device_id, active_command)) = active else {
            return Err("No desktop dictation is active".to_string());
        };
        if active_command != command_id {
            return Err("The command does not match the active desktop take".to_string());
        }
        let message = DictationStateMessage {
            message_type: "dictation.state",
            protocol_version: PROTOCOL_VERSION,
            message_id: new_id(),
            sent_at: now_iso(),
            command_id: command_id.to_string(),
            state,
            sequence: self
                .dictation_sequence
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1,
            interim_text: None,
            final_text: None,
            error_code: None,
        };
        if matches!(state, "done" | "cancelled" | "error") {
            *self.active_dictation.lock().await = None;
        }
        let encoded = serde_json::to_string(&message).map_err(|err| err.to_string())?;
        let sessions = self.sessions.lock().await;
        let mut sent = false;
        for session in sessions
            .iter()
            .filter(|session| session.device_id == device_id)
        {
            if session.outbound.send(encoded.clone()).is_ok() {
                sent = true;
            }
        }
        if !sent {
            return Err("The paired phone is not connected".to_string());
        }
        Ok(())
    }
}

impl LinkHost {
    pub async fn revoke(&self, device_id: &str) -> Result<bool, String> {
        let revoked = self.store.revoke_device(device_id).await?;
        if revoked {
            let mut sessions = self.sessions.lock().await;
            sessions.retain(|session| {
                if session.device_id == device_id {
                    let _ = session.shutdown.send(true);
                    false
                } else {
                    true
                }
            });
            let mut status = self.status.write().await;
            status.connected_devices.retain(|id| id != device_id);
        }
        Ok(revoked)
    }
}

pub async fn start(
    config: HostConfig,
    store: LinkStore,
    events: EventSink,
    text_sink: TextSink,
    dictation_sink: DictationSink,
) -> Result<HostHandle, String> {
    let identity = LinkTlsIdentity::load_or_create(&config.data_dir)?;
    let device_id = store.ensure_host_identity().await?;
    let devices = store.list_devices().await?;
    let listener = TcpListener::bind(("0.0.0.0", config.bind_port))
        .await
        .map_err(|err| format!("Failed to bind Link host: {err}"))?;
    let local_addr = listener
        .local_addr()
        .map_err(|err| format!("Failed to read Link host address: {err}"))?;
    let server_config = identity.server_config()?;
    let acceptor = TlsAcceptor::from(Arc::new(server_config));
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let status = Arc::new(RwLock::new(LinkHostStatus {
        running: true,
        port: local_addr.port(),
        addresses: local_addresses(),
        fingerprint_sha256: identity.fingerprint_sha256.clone(),
        device_id: device_id.clone(),
        device_name: config.device_name.clone(),
        pairing_pin: None,
        pairing_expires_at: None,
        connected_devices: Vec::new(),
        paired_devices: devices,
    }));
    let pairing = Arc::new(Mutex::new(PairingState {
        pin: String::new(),
        expires_at: std::time::Instant::now(),
        sessions: HashMap::new(),
        active: false,
    }));
    let sessions = Arc::new(Mutex::new(Vec::new()));
    let host = Arc::new(LinkHost {
        status: status.clone(),
        store: store.clone(),
        identity: identity.clone(),
        device_id: device_id.clone(),
        device_name: config.device_name.clone(),
        pairing: pairing.clone(),
        sessions: sessions.clone(),
        events,
        text_sink,
        dictation_sink,
        dictation_commands: Arc::new(Mutex::new(HashMap::new())),
        dictation_sequence: Arc::new(std::sync::atomic::AtomicU64::new(0)),
        active_dictation: Arc::new(Mutex::new(None)),
        auto_approve: config.auto_approve,
    });
    let dictation_sequence = host.dictation_sequence.clone();
    let active_dictation = host.active_dictation.clone();
    let host_for_task = host.clone();
    let task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => break,
                accepted = listener.accept() => {
                    let Ok((stream, peer)) = accepted else { break };
                    let acceptor = acceptor.clone();
                    let host = host_for_task.clone();
                    tokio::spawn(async move {
                        match tokio::time::timeout(Duration::from_secs(15), acceptor.accept(stream)).await {
                            Ok(Ok(tls)) => {
                                if let Err(error) = handle_connection(host, tls, peer).await {
                                    log::warn!("Link connection from {peer} failed: {error}");
                                }
                            }
                            Ok(Err(error)) => log::warn!("Link TLS handshake from {peer} failed: {error}"),
                            Err(_) => log::warn!("Link TLS handshake from {peer} timed out"),
                        }
                    });
                }
            }
        }
    });
    let addresses = local_addresses();
    let mdns = addresses
        .first()
        .and_then(|address| address.parse::<std::net::Ipv4Addr>().ok())
        .and_then(|address| {
            let short = device_id.replace("desktop-", "");
            super::mdns::start(super::mdns::Advertisement {
                instance: format!("mausVoice-{short}._mausvoice._tcp.local"),
                host: format!("mausvoice-{short}.local"),
                port: local_addr.port(),
                device_id: device_id.clone(),
                device_name: config.device_name.clone(),
                fingerprint: identity.fingerprint_sha256.clone(),
                address,
            })
        });
    Ok(HostHandle {
        status,
        store,
        identity,
        pairing,
        sessions,
        shutdown: shutdown_tx,
        task,
        mdns,
        dictation_sequence,
        active_dictation,
    })
}

async fn remember_command(cache: &Mutex<HashMap<String, std::time::Instant>>, key: String) -> bool {
    let mut cache = cache.lock().await;
    cache.retain(|_, at| at.elapsed() < Duration::from_secs(600));
    let first = !cache.contains_key(&key);
    cache.insert(key, std::time::Instant::now());
    if cache.len() > 512 {
        if let Some(oldest) = cache
            .iter()
            .min_by_key(|(_, at)| *at)
            .map(|(key, _)| key.clone())
        {
            cache.remove(&oldest);
        }
    }
    first
}

async fn handle_connection(
    host: Arc<LinkHost>,
    mut stream: tokio_rustls::server::TlsStream<TcpStream>,
    _peer: SocketAddr,
) -> Result<(), String> {
    let request = ws::read_request(&mut stream).await?;
    match (request.method.as_str(), request.path.as_str()) {
        ("POST", "/link/v2/pair/challenge") => {
            let response = challenge(&host, &request.body).await;
            write_json(&mut stream, response).await
        }
        ("POST", "/link/v2/pair/request") => {
            let response = pair_request(&host, &request.body).await;
            write_json(&mut stream, response).await
        }
        ("GET", "/link/v2/session") if request.is_websocket_upgrade() => {
            let key = request
                .header("sec-websocket-key")
                .ok_or_else(|| "Missing Sec-WebSocket-Key".to_string())?;
            ws::accept_websocket(&mut stream, key).await?;
            session(host, stream).await
        }
        _ => {
            ws::write_http_response(
                &mut stream,
                "404 Not Found",
                "application/json",
                br#"{"error":"not_found"}"#,
            )
            .await
        }
    }
}

async fn write_json<S>(stream: &mut S, body: Vec<u8>) -> Result<(), String>
where
    S: tokio::io::AsyncWrite + Unpin,
{
    ws::write_http_response(stream, "200 OK", "application/json", &body).await
}

async fn challenge(host: &LinkHost, body: &[u8]) -> Vec<u8> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Request {
        client_device_id: String,
        client_device_name: String,
        client_nonce: String,
        client_platform: DevicePlatform,
    }
    let Ok(request) = serde_json::from_slice::<Request>(body) else {
        return error_body(LinkErrorCode::InvalidRequest, "Invalid challenge request");
    };
    if request.client_device_name.trim().is_empty()
        || request.client_device_id.trim().is_empty()
        || request.client_device_name.len() > 80
        || request.client_device_id.len() > 200
        || request.client_nonce.len() < 16
        || request.client_nonce.len() > 256
    {
        return error_body(
            LinkErrorCode::InvalidRequest,
            "Incomplete challenge request",
        );
    }
    let _platform = request.client_platform.as_str();
    let mut pairing_state = host.pairing.lock().await;
    if !pairing_state.active || std::time::Instant::now() > pairing_state.expires_at {
        return reject_body(
            LinkErrorCode::PairingExpired,
            "Start pairing on the desktop first",
        );
    }
    let server_nonce = pairing::random_hex(16);
    let proof_key = pairing::proof_key(&pairing_state.pin, &server_nonce, &request.client_nonce);
    let expires_at = pairing_state.expires_at;
    pairing_state.sessions.insert(
        request.client_device_id.clone(),
        PairingSession {
            server_nonce: server_nonce.clone(),
            client_nonce: request.client_nonce,
            proof_key,
            scopes: Vec::new(),
            expires_at,
            approval: None,
            attempts: 0,
        },
    );
    serialize(&PairChallenge {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        server_device_id: host.device_id.clone(),
        server_device_name: host.device_name.clone(),
        server_platform: DevicePlatform::current(),
        server_nonce,
        tls_fingerprint_sha256: host.identity.fingerprint_sha256.clone(),
        expires_at: expires_at_iso(expires_at),
    })
}

async fn pair_request(host: &LinkHost, body: &[u8]) -> Vec<u8> {
    let Ok(request) = serde_json::from_slice::<PairRequest>(body) else {
        return error_body(LinkErrorCode::InvalidRequest, "Invalid pair request");
    };
    if request.client_device_id.len() > 200
        || request.client_device_name.len() > 80
        || request.client_nonce.len() > 256
        || request.capabilities.len() > 13
    {
        return error_body(
            LinkErrorCode::InvalidRequest,
            "Pair request exceeds a limit",
        );
    }
    let capabilities = allowed_scopes(&request.capabilities);
    let (proof_key, server_nonce, expires_at) = {
        let pairing_state = host.pairing.lock().await;
        let Some(session) = pairing_state.sessions.get(&request.client_device_id) else {
            return reject_body(LinkErrorCode::PairingExpired, "Pairing session expired");
        };
        if std::time::Instant::now() > session.expires_at
            || session.client_nonce != request.client_nonce
        {
            return reject_body(LinkErrorCode::PairingExpired, "Pairing session expired");
        }
        (
            session.proof_key.clone(),
            session.server_nonce.clone(),
            session.expires_at,
        )
    };
    let expected = pairing::hmac_sha256_hex(
        &proof_key,
        &pairing::pairing_proof_message(
            &server_nonce,
            &request.client_nonce,
            &request.client_device_id,
            &host.device_id,
        ),
    );
    if !pairing::verify_hex(&expected, &request.proof) {
        let mut pairing_state = host.pairing.lock().await;
        let attempts =
            if let Some(session) = pairing_state.sessions.get_mut(&request.client_device_id) {
                session.attempts += 1;
                session.attempts
            } else {
                0
            };
        if attempts >= 5 {
            pairing_state.sessions.remove(&request.client_device_id);
        }
        return reject_body(LinkErrorCode::Unauthorized, "Pairing proof did not verify");
    }
    let approved = if host.auto_approve {
        true
    } else {
        let (tx, rx) = oneshot::channel();
        {
            let mut pairing_state = host.pairing.lock().await;
            let Some(session) = pairing_state.sessions.get_mut(&request.client_device_id) else {
                return reject_body(LinkErrorCode::PairingExpired, "Pairing session expired");
            };
            session.approval = Some(tx);
            session.scopes = capabilities.clone();
        }
        let event = PairingRequestEvent {
            device_id: request.client_device_id.clone(),
            device_name: request.client_device_name.clone(),
            platform: request.client_platform.as_str().to_string(),
            scopes: capabilities
                .iter()
                .map(|capability| capability.as_str().to_string())
                .collect(),
            expires_at: expires_at_iso(expires_at),
        };
        host.events.emit(EVT_LINK_PAIRING_REQUEST, event).await;
        match tokio::time::timeout(Duration::from_secs(60), rx).await {
            Ok(Ok(value)) => value,
            _ => false,
        }
    };
    if !approved {
        return reject_body(
            LinkErrorCode::PairingRejected,
            "The desktop rejected this device",
        );
    }
    let secret = pairing::random_secret(32);
    let scopes = capabilities;
    let device = match host
        .store
        .create_device(
            &request.client_device_name,
            request.client_platform.as_str(),
            &scopes,
            &secret,
        )
        .await
    {
        Ok(device) => device,
        Err(error) => return error_body(LinkErrorCode::Internal, &error),
    };
    let proof = pairing::hmac_sha256_hex(
        &proof_key,
        &pairing::approval_proof_message(
            &server_nonce,
            &request.client_nonce,
            &request.client_device_id,
            &device.credential_id,
        ),
    );
    {
        let mut pairing_state = host.pairing.lock().await;
        pairing_state.sessions.remove(&request.client_device_id);
        if pairing_state.sessions.is_empty() {
            pairing_state.active = false;
        }
    }
    if let Ok(devices) = host.store.list_devices().await {
        host.status.write().await.paired_devices = devices;
    }
    serialize(&PairApprove {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        device_id: device.device_id,
        credential_id: device.credential_id,
        credential_secret: secret,
        scopes,
        server_nonce,
        proof,
        expires_at: expires_at_iso(expires_at),
    })
}

fn group_capability(group: SyncGroupId, write: bool) -> LinkCapability {
    match group {
        SyncGroupId::Profile
        | SyncGroupId::Preferences
        | SyncGroupId::Providers
        | SyncGroupId::Targets
        | SyncGroupId::Agent => {
            if write {
                LinkCapability::SettingsWrite
            } else {
                LinkCapability::SettingsRead
            }
        }
        SyncGroupId::Styles => LinkCapability::StylesManage,
        SyncGroupId::Dictionary | SyncGroupId::Replacements => LinkCapability::DictionaryManage,
        SyncGroupId::History => {
            if write {
                LinkCapability::HistoryWrite
            } else {
                LinkCapability::HistoryRead
            }
        }
        SyncGroupId::Chat => LinkCapability::ChatManage,
        SyncGroupId::Usage => {
            if write {
                LinkCapability::UsageWrite
            } else {
                LinkCapability::HistoryRead
            }
        }
    }
}

fn allowed_scopes(requested: &[LinkCapability]) -> Vec<LinkCapability> {
    let mut scopes = Vec::new();
    for capability in requested {
        if !scopes.contains(capability) {
            scopes.push(*capability);
        }
    }
    scopes
}

async fn session(
    host: Arc<LinkHost>,
    mut stream: tokio_rustls::server::TlsStream<TcpStream>,
) -> Result<(), String> {
    let first =
        match tokio::time::timeout(Duration::from_secs(10), ws::read_frame(&mut stream)).await {
            Ok(Ok(ws::Frame::Text(text))) => text,
            _ => {
                let _ = ws::write_close(&mut stream).await;
                return Err("Link session did not start with a hello".to_string());
            }
        };
    let hello: SessionHello =
        serde_json::from_str(&first).map_err(|err| format!("Invalid Link session hello: {err}"))?;
    if hello.protocol_version != PROTOCOL_VERSION {
        send_error(
            &mut stream,
            None,
            LinkErrorCode::UnsupportedVersion,
            "Unsupported Link version",
        )
        .await?;
        return Ok(());
    }
    let Some(device) = host
        .store
        .find_device_by_credential(&hello.credential_id)
        .await?
    else {
        send_error(
            &mut stream,
            Some(&hello.session_id),
            LinkErrorCode::Unauthorized,
            "Unknown credential",
        )
        .await?;
        return Ok(());
    };
    if !device.is_active() || device.device_id != hello.device_id {
        send_error(
            &mut stream,
            Some(&hello.session_id),
            LinkErrorCode::Unauthorized,
            "Device is revoked",
        )
        .await?;
        return Ok(());
    }
    let Some(secret) = host.store.reveal_credential(&hello.credential_id).await? else {
        send_error(
            &mut stream,
            Some(&hello.session_id),
            LinkErrorCode::Unauthorized,
            "Credential unavailable",
        )
        .await?;
        return Ok(());
    };
    let expected = pairing::hmac_sha256_hex(
        &secret,
        &pairing::session_proof_message(&hello.session_id, &hello.device_id, &hello.client_nonce),
    );
    if !pairing::verify_hex(&expected, &hello.proof) {
        send_error(
            &mut stream,
            Some(&hello.session_id),
            LinkErrorCode::Unauthorized,
            "Session proof did not verify",
        )
        .await?;
        return Ok(());
    }
    let welcome = SessionWelcome {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        session_id: hello.session_id.clone(),
        server_id: host.device_id.clone(),
        scopes: device.scopes.clone(),
        heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
    };
    ws::write_text(
        &mut stream,
        &serde_json::to_string(&welcome).map_err(|err| err.to_string())?,
    )
    .await?;
    let (session_shutdown_tx, mut session_shutdown_rx) = watch::channel(false);
    let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<String>();
    {
        let mut sessions = host.sessions.lock().await;
        sessions.push(SessionControl {
            device_id: device.device_id.clone(),
            shutdown: session_shutdown_tx,
            outbound: outbound_tx,
        });
    }
    host.store.mark_seen(&device.device_id).await?;
    {
        let mut status = host.status.write().await;
        if !status.connected_devices.contains(&device.device_id) {
            status.connected_devices.push(device.device_id.clone());
        }
    }
    host.events
        .emit(
            EVT_LINK_DEVICE_CONNECTED,
            serde_json::json!({"deviceId": device.device_id, "name": device.name}),
        )
        .await;
    let result = loop {
        tokio::select! {
            _ = session_shutdown_rx.changed() => break Ok(()),
            Some(text) = outbound_rx.recv() => {
                ws::write_text(&mut stream, &text).await?;
            }
            frame = ws::read_frame(&mut stream) => {
                match frame {
                    Ok(ws::Frame::Text(text)) => {
                        if let Err(error) = handle_message(&host, &device, &hello.session_id, &mut stream, &text).await {
                            break Err(error);
                        }
                    }
                    Ok(ws::Frame::Ping(payload)) => ws::write_pong(&mut stream, &payload).await?,
                    Ok(ws::Frame::Close) | Err(_) => break Ok(()),
                }
            }
        }
    };
    let interrupted = {
        let mut active = host.active_dictation.lock().await;
        match active.as_ref() {
            Some((device_id, command_id)) if device_id == &device.device_id => {
                let command_id = command_id.clone();
                *active = None;
                Some(command_id)
            }
            _ => None,
        }
    };
    if let Some(command_id) = interrupted {
        host.dictation_sink
            .command(EVT_LINK_DICTATION_CANCEL, &command_id)
            .await;
    }
    {
        let mut sessions = host.sessions.lock().await;
        sessions.retain(|session| session.device_id != device.device_id);
        let mut status = host.status.write().await;
        status
            .connected_devices
            .retain(|id| id != &device.device_id);
    }
    let _ = ws::write_close(&mut stream).await;
    result
}

async fn handle_text_deliver(
    host: &LinkHost,
    device: &LinkDevice,
    session_id: &str,
    stream: &mut tokio_rustls::server::TlsStream<TcpStream>,
    delivery: TextDeliver,
) -> Result<(), String> {
    if !device.has(LinkCapability::DictationDeliver) {
        send_error(
            stream,
            Some(session_id),
            LinkErrorCode::Forbidden,
            "dictation.deliver is not granted",
        )
        .await?;
        return Ok(());
    }
    if delivery.text.len() > 64 * 1024 {
        send_error(
            stream,
            Some(session_id),
            LinkErrorCode::InvalidRequest,
            "Transcript is too large",
        )
        .await?;
        return Ok(());
    }
    if host
        .store
        .has_delivery(&device.device_id, &delivery.event_id)
        .await?
    {
        let ack = TextAck {
            protocol_version: PROTOCOL_VERSION,
            message_id: new_id(),
            sent_at: now_iso(),
            event_id: delivery.event_id,
            sequence: delivery.sequence,
            delivered_at: now_iso(),
        };
        return ws::write_text(stream, &serde_json::to_string(&ack).unwrap()).await;
    }
    match host
        .text_sink
        .deliver(
            &device.device_id,
            &delivery.event_id,
            &delivery.text,
            delivery.route,
        )
        .await
    {
        Ok(()) => {
            host.store
                .record_delivery_once(&device.device_id, &delivery.event_id)
                .await?;
            let ack = TextAck {
                protocol_version: PROTOCOL_VERSION,
                message_id: new_id(),
                sent_at: now_iso(),
                event_id: delivery.event_id,
                sequence: delivery.sequence,
                delivered_at: now_iso(),
            };
            ws::write_text(
                stream,
                &serde_json::to_string(&ack).map_err(|err| err.to_string())?,
            )
            .await
        }
        Err(error) => send_error(stream, Some(session_id), LinkErrorCode::Internal, &error).await,
    }
}

async fn handle_sync_push(
    host: &LinkHost,
    device: &LinkDevice,
    session_id: &str,
    stream: &mut tokio_rustls::server::TlsStream<TcpStream>,
    push: SyncPush,
) -> Result<(), String> {
    if !device.has(LinkCapability::Sync) {
        send_error(
            stream,
            Some(session_id),
            LinkErrorCode::Forbidden,
            "sync is not granted",
        )
        .await?;
        return Ok(());
    }
    if !device.has(group_capability(push.group_id, true)) {
        send_error(
            stream,
            Some(session_id),
            LinkErrorCode::Forbidden,
            "the sync group write capability is not granted",
        )
        .await?;
        return Ok(());
    }
    if push.records.len() > 200 {
        send_error(
            stream,
            Some(session_id),
            LinkErrorCode::InvalidRequest,
            "Sync batch exceeds 200 records",
        )
        .await?;
        return Ok(());
    }
    let (applied, rejected_ids) = host.store.apply_push(push.group_id, &push.records).await?;
    let ack = SyncAck {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        batch_id: push.batch_id,
        applied,
        rejected: rejected_ids.len() as u32,
        rejected_ids,
        next_cursor: None,
    };
    ws::write_text(
        stream,
        &serde_json::to_string(&ack).map_err(|err| err.to_string())?,
    )
    .await
}

async fn handle_message(
    host: &LinkHost,
    device: &LinkDevice,
    session_id: &str,
    stream: &mut tokio_rustls::server::TlsStream<TcpStream>,
    text: &str,
) -> Result<(), String> {
    let message: InboundMessage = match serde_json::from_str(text) {
        Ok(message) => message,
        Err(error) => {
            send_error(
                stream,
                Some(session_id),
                LinkErrorCode::InvalidRequest,
                &format!("Invalid Link message: {error}"),
            )
            .await?;
            return Ok(());
        }
    };
    if message.protocol_version() != PROTOCOL_VERSION {
        send_error(
            stream,
            Some(session_id),
            LinkErrorCode::UnsupportedVersion,
            "Unsupported Link version",
        )
        .await?;
        return Ok(());
    }
    match message {
        InboundMessage::SessionHello(_) => {
            send_error(
                stream,
                Some(session_id),
                LinkErrorCode::InvalidRequest,
                "Session is already authenticated",
            )
            .await
        }
        InboundMessage::SessionHeartbeat(_) => Ok(()),
        InboundMessage::TextDeliver(delivery) => {
            handle_text_deliver(host, device, session_id, stream, delivery).await
        }
        InboundMessage::SyncPush(push) => {
            handle_sync_push(host, device, session_id, stream, push).await
        }
        InboundMessage::SyncPull(pull) => {
            if !device.has(LinkCapability::Sync) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "sync is not granted",
                )
                .await?;
                return Ok(());
            }
            if !device.has(group_capability(pull.group_id, false)) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "the sync group read capability is not granted",
                )
                .await?;
                return Ok(());
            }
            let (records, next_cursor, has_more) = host
                .store
                .pull(pull.group_id, pull.cursor.as_deref(), pull.limit)
                .await?;
            let page = SyncPage {
                protocol_version: PROTOCOL_VERSION,
                message_id: new_id(),
                sent_at: now_iso(),
                request_id: pull.request_id,
                group_id: pull.group_id,
                records,
                next_cursor,
                has_more,
            };
            ws::write_text(
                stream,
                &serde_json::to_string(&page).map_err(|err| err.to_string())?,
            )
            .await
        }
        InboundMessage::SettingsGet(request) => {
            if !device.has(LinkCapability::SettingsRead) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "settings.read is not granted",
                )
                .await?;
                return Ok(());
            }
            let values = read_settings(host, &request.keys).await?;
            let response = SettingsValue {
                protocol_version: PROTOCOL_VERSION,
                message_id: new_id(),
                sent_at: now_iso(),
                request_id: request.request_id,
                values,
            };
            ws::write_text(
                stream,
                &serde_json::to_string(&response).map_err(|err| err.to_string())?,
            )
            .await
        }
        InboundMessage::SettingsUpdate(update) => {
            if !device.has(LinkCapability::SettingsWrite) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "settings.write is not granted",
                )
                .await?;
                return Ok(());
            }
            write_settings(host, &update.values).await?;
            let response = SettingsValue {
                protocol_version: PROTOCOL_VERSION,
                message_id: new_id(),
                sent_at: now_iso(),
                request_id: update.command_id,
                values: read_settings(host, &update.values.keys().cloned().collect::<Vec<_>>())
                    .await?,
            };
            ws::write_text(
                stream,
                &serde_json::to_string(&response).map_err(|err| err.to_string())?,
            )
            .await
        }
        InboundMessage::DictationStart(start) => {
            if !device.has(LinkCapability::DictationControl) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "dictation.control is not granted",
                )
                .await?;
                return Ok(());
            }
            let first = remember_command(
                &host.dictation_commands,
                format!("start:{}", start.idempotency_key),
            )
            .await;
            if first {
                let mut active = host.active_dictation.lock().await;
                if active.is_some() {
                    drop(active);
                    send_error(
                        stream,
                        Some(session_id),
                        LinkErrorCode::Conflict,
                        "A desktop dictation is already active",
                    )
                    .await?;
                    return Ok(());
                }
                *active = Some((device.device_id.clone(), start.command_id.clone()));
                drop(active);
                host.dictation_sink
                    .command(EVT_LINK_DICTATION_START, &start.command_id)
                    .await;
            }
            let sequence = host
                .dictation_sequence
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            let state = DictationStateMessage {
                message_type: "dictation.state",
                protocol_version: PROTOCOL_VERSION,
                message_id: new_id(),
                sent_at: now_iso(),
                command_id: start.command_id,
                state: "pending",
                sequence,
                interim_text: None,
                final_text: None,
                error_code: None,
            };
            ws::write_text(
                stream,
                &serde_json::to_string(&state).map_err(|err| err.to_string())?,
            )
            .await
        }
        InboundMessage::DictationCancel(cancel) => {
            if !device.has(LinkCapability::DictationControl) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "dictation.control is not granted",
                )
                .await?;
                return Ok(());
            }
            let first = remember_command(
                &host.dictation_commands,
                format!("cancel:{}", cancel.idempotency_key),
            )
            .await;
            if first {
                host.dictation_sink
                    .command(EVT_LINK_DICTATION_CANCEL, &cancel.command_id)
                    .await;
            }
            let sequence = host
                .dictation_sequence
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            let state = DictationStateMessage {
                message_type: "dictation.state",
                protocol_version: PROTOCOL_VERSION,
                message_id: new_id(),
                sent_at: now_iso(),
                command_id: cancel.command_id,
                state: "cancelled",
                sequence,
                interim_text: None,
                final_text: None,
                error_code: None,
            };
            let mut active = host.active_dictation.lock().await;
            if active
                .as_ref()
                .is_some_and(|(_, id)| id == &state.command_id)
            {
                *active = None;
            }
            drop(active);
            ws::write_text(
                stream,
                &serde_json::to_string(&state).map_err(|err| err.to_string())?,
            )
            .await
        }
        InboundMessage::DeviceRevoke(revoke) => {
            if !device.has(LinkCapability::DevicesManage) {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::Forbidden,
                    "devices.manage is not granted",
                )
                .await?;
                return Ok(());
            }
            if revoke.device_id == host.device_id {
                send_error(
                    stream,
                    Some(session_id),
                    LinkErrorCode::InvalidRequest,
                    "The host cannot revoke itself",
                )
                .await?;
                return Ok(());
            }
            host.revoke(&revoke.device_id).await?;
            host.events
                .emit(
                    EVT_LINK_DEVICE_REVOKED,
                    serde_json::json!({"deviceId": revoke.device_id}),
                )
                .await;
            Ok(())
        }
    }
}

async fn read_settings(host: &LinkHost, keys: &[String]) -> Result<Map<String, Value>, String> {
    const ALLOWED: &[&str] = &[
        "remoteOutputEnabled",
        "syncEnabled",
        "incognito",
        "theme",
        "language",
    ];
    let mut values = Map::new();
    for key in keys {
        if !ALLOWED.contains(&key.as_str()) {
            continue;
        }
        if let Some(value) = host.store.read_setting(key).await? {
            values.insert(key.clone(), value);
        }
    }
    Ok(values)
}

async fn write_settings(host: &LinkHost, values: &Map<String, Value>) -> Result<(), String> {
    const ALLOWED: &[&str] = &[
        "remoteOutputEnabled",
        "syncEnabled",
        "incognito",
        "theme",
        "language",
    ];
    let mut total = 0usize;
    for (key, value) in values {
        if !ALLOWED.contains(&key.as_str()) {
            return Err(format!("Setting {key} is not remotely writable"));
        }
        if !(value.is_boolean() || value.is_string() || value.is_number()) {
            return Err(format!("Setting {key} must be a scalar value"));
        }
        let size = serde_json::to_vec(value)
            .map_err(|err| format!("Setting {key} could not be sized: {err}"))?
            .len();
        if size > 64 * 1024 {
            return Err(format!("Setting {key} exceeds the size limit"));
        }
        total = total.saturating_add(size);
        if total > 256 * 1024 {
            return Err("Settings update exceeds the size limit".to_string());
        }
        host.store.write_setting(key, value).await?;
    }
    Ok(())
}

async fn send_error<S>(
    stream: &mut S,
    session_id: Option<&str>,
    code: LinkErrorCode,
    message: &str,
) -> Result<(), String>
where
    S: tokio::io::AsyncWrite + Unpin,
{
    let error = LinkError {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        code,
        message: message.to_string(),
        retryable: false,
        request_id: session_id.map(str::to_string),
    };
    ws::write_text(
        stream,
        &serde_json::to_string(&error).map_err(|err| err.to_string())?,
    )
    .await
}

fn serialize<T: Serialize>(value: &T) -> Vec<u8> {
    serde_json::to_vec(value)
        .unwrap_or_else(|_| error_body(LinkErrorCode::Internal, "Serialization failed"))
}

fn error_body(code: LinkErrorCode, message: &str) -> Vec<u8> {
    serde_json::to_vec(&LinkError {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        code,
        message: message.to_string(),
        retryable: false,
        request_id: None,
    })
    .unwrap_or_default()
}

fn reject_body(code: LinkErrorCode, message: &str) -> Vec<u8> {
    serde_json::to_vec(&PairReject {
        protocol_version: PROTOCOL_VERSION,
        message_id: new_id(),
        sent_at: now_iso(),
        reason: code,
        retry_after_ms: 0,
    })
    .unwrap_or_else(|_| error_body(LinkErrorCode::Internal, message))
}

fn expires_iso(seconds: u64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(seconds as i64)).to_rfc3339()
}

fn expires_at_iso(instant: std::time::Instant) -> String {
    let remaining = instant
        .saturating_duration_since(std::time::Instant::now())
        .as_secs();
    expires_iso(remaining)
}

pub fn local_addresses() -> Vec<String> {
    let mut addresses = Vec::new();
    if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("192.0.2.1:9").is_ok() {
            if let Ok(addr) = socket.local_addr() {
                addresses.push(addr.ip().to_string());
            }
        }
    }
    addresses
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn recording_sinks_capture_remote_commands_and_text() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = DictationSink::Recording(events.clone());
        sink.command(EVT_LINK_DICTATION_START, "cmd-1").await;
        sink.command(EVT_LINK_DICTATION_CANCEL, "cmd-2").await;
        assert_eq!(
            *events.lock().await,
            vec![
                EVT_LINK_DICTATION_START.to_string(),
                EVT_LINK_DICTATION_CANCEL.to_string()
            ]
        );

        let delivered = Arc::new(Mutex::new(Vec::new()));
        TextSink::Recording(delivered.clone())
            .deliver("phone-1", "evt-1", "hello", TextRoute::Focused)
            .await
            .expect("deliver");
        let records = delivered.lock().await;
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].device_id, "phone-1");
        assert_eq!(records[0].text, "hello");
        assert_eq!(records[0].route, "focused");
    }

    #[tokio::test]
    async fn dictation_command_cache_deduplicates_and_stays_bounded() {
        let cache = Mutex::new(HashMap::new());
        assert!(remember_command(&cache, "start:a".to_string()).await);
        assert!(!remember_command(&cache, "start:a".to_string()).await);
        for index in 0..600 {
            remember_command(&cache, format!("start:{index}")).await;
        }
        assert!(cache.lock().await.len() <= 512);
    }

    #[test]
    fn dictation_state_uses_the_shared_kind_discriminator() {
        let message = DictationStateMessage {
            message_type: "dictation.state",
            protocol_version: PROTOCOL_VERSION,
            message_id: "m-1".to_string(),
            sent_at: now_iso(),
            command_id: "cmd-1".to_string(),
            state: "recording",
            sequence: 1,
            interim_text: None,
            final_text: None,
            error_code: None,
        };
        let value = serde_json::to_value(&message).expect("serialize");
        assert_eq!(value["kind"], "dictation.state");
        assert!(value.get("type").is_none());
    }
}
