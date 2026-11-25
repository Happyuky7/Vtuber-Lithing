//! Phone link: lets the Android app send its camera to the desktop app over the LAN.
//!
//! The desktop runs a small WebSocket signalling server at `ws://<lan-ip>:<port>/link`.
//! The phone connects, proves it knows the pairing code with a `hello` frame, and from
//! then on every frame (WebRTC offer/answer/ICE, `bye`, `info`) is relayed verbatim
//! between the phone and the webview, which runs the actual peer connection. Video
//! never passes through here.
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub struct PhoneLinkInfo {
    port: u16,
    addresses: Vec<String>,
    code: String,
}

/// Starts the signalling server, or returns the running one's details.
///
/// `preferred_port` is the first port tried (47830 when absent or below 1024);
/// if it is busy the next nine are tried in turn. A running server keeps its
/// port: stop it first to move it.
#[tauri::command]
pub async fn phone_link_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    preferred_port: Option<u16>,
) -> Result<PhoneLinkInfo, String> {
    server::start(app, preferred_port).await
}

/// Closes the phone socket and the listener.
#[tauri::command]
pub fn phone_link_stop<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    server::stop(&app);
}

/// Sends one text frame to the connected phone.
#[tauri::command]
pub fn phone_link_send(message: String) -> Result<(), String> {
    server::send(message)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod server {
    use super::PhoneLinkInfo;
    use futures_util::{SinkExt, StreamExt};
    use serde::{Deserialize, Serialize};
    use std::net::{Ipv4Addr, UdpSocket};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter, Runtime};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::{mpsc, watch};
    use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
    use tokio_tungstenite::tungstenite::http::StatusCode;
    use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
    use tokio_tungstenite::tungstenite::Message;

    const DEFAULT_PORT: u16 = 47830;
    /// Ports below this need elevated rights on most systems.
    const MIN_PORT: u16 = 1024;
    /// Fallbacks tried after the preferred port when it is busy.
    const FALLBACK_PORTS: u16 = 9;
    const PROTOCOL_VERSION: u64 = 1;
    const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
    const MAX_FAILED_CODES: u32 = 5;
    const LOCKOUT: Duration = Duration::from_secs(30);
    const PING_INTERVAL: Duration = Duration::from_secs(10);
    /// A phone that dropped off the Wi-Fi never sends a close frame; give up on it
    /// once it has not even answered a ping for this long.
    const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
    /// SDP offers are a few KB; anything far larger is not signalling.
    const MAX_FRAME_BYTES: usize = 256 * 1024;

    struct Server {
        session: u64,
        info: PhoneLinkInfo,
        /// Dropping or signalling this stops the listener and the phone connection.
        shutdown: watch::Sender<bool>,
        phone: Option<Phone>,
        failed_codes: u32,
        locked_until: Option<Instant>,
    }

    struct Phone {
        connection: u64,
        device: Option<String>,
        outgoing: mpsc::UnboundedSender<Message>,
    }

    #[derive(Deserialize)]
    struct Hello {
        #[serde(rename = "type")]
        kind: String,
        #[serde(default)]
        version: serde_json::Value,
        #[serde(default)]
        code: String,
        #[serde(default)]
        device: Option<String>,
    }

    #[derive(Clone, Serialize)]
    struct Status<'a> {
        state: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        device: Option<String>,
    }

    static SERVER: OnceLock<Mutex<Option<Server>>> = OnceLock::new();
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);

    fn server() -> MutexGuard<'static, Option<Server>> {
        SERVER
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn next_id() -> u64 {
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    }

    fn emit_status<R: Runtime>(app: &AppHandle<R>, state: &str, device: Option<String>) {
        let _ = app.emit("phone-link://status", Status { state, device });
    }

    pub async fn start<R: Runtime>(
        app: AppHandle<R>,
        preferred_port: Option<u16>,
    ) -> Result<PhoneLinkInfo, String> {
        if let Some(running) = server().as_ref() {
            return Ok(running.info.clone());
        }
        let (listener, port) = bind(preferred_port).await?;
        let info = PhoneLinkInfo {
            port,
            addresses: lan_addresses(),
            code: pairing_code()?,
        };
        let session = next_id();
        let (shutdown, shutdown_signal) = watch::channel(false);
        {
            let mut guard = server();
            // Two starts raced; the first one wins and this listener is dropped.
            if let Some(running) = guard.as_ref() {
                return Ok(running.info.clone());
            }
            *guard = Some(Server {
                session,
                info: info.clone(),
                shutdown,
                phone: None,
                failed_codes: 0,
                locked_until: None,
            });
        }
        tauri::async_runtime::spawn(accept_loop(app.clone(), listener, session, shutdown_signal));
        emit_status(&app, "waiting", None);
        Ok(info)
    }

    pub fn stop<R: Runtime>(app: &AppHandle<R>) {
        let Some(running) = server().take() else {
            return;
        };
        let _ = running.shutdown.send(true);
        if let Some(phone) = running.phone {
            emit_status(app, "disconnected", phone.device);
        }
    }

    pub fn send(message: String) -> Result<(), String> {
        if message.len() > MAX_FRAME_BYTES {
            return Err("Phone link message is too large.".into());
        }
        let guard = server();
        let phone = guard
            .as_ref()
            .and_then(|running| running.phone.as_ref())
            .ok_or_else(|| "No phone is connected.".to_string())?;
        phone
            .outgoing
            .send(Message::text(message))
            .map_err(|_| "The phone connection is closing.".to_string())
    }

    async fn bind(preferred_port: Option<u16>) -> Result<(TcpListener, u16), String> {
        let first = preferred_port
            .filter(|port| *port >= MIN_PORT)
            .unwrap_or(DEFAULT_PORT);
        let last = first.saturating_add(FALLBACK_PORTS);
        for port in first..=last {
            if let Ok(listener) = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await {
                return Ok((listener, port));
            }
        }
        Err(format!(
            "No free port between {first} and {last} for the phone link."
        ))
    }

    /// Six random digits, rejection-sampled so every code is equally likely.
    fn pairing_code() -> Result<String, String> {
        loop {
            let mut bytes = [0u8; 4];
            getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
            let value = u32::from_le_bytes(bytes);
            if value < u32::MAX - u32::MAX % 1_000_000 {
                return Ok(format!("{:06}", value % 1_000_000));
            }
        }
    }

    /// Non-loopback IPv4 addresses of this PC, the most likely LAN address first.
    fn lan_addresses() -> Vec<String> {
        let usable = |ip: &Ipv4Addr| {
            !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_broadcast()
        };
        let mut ranked: Vec<(u8, Ipv4Addr)> = Vec::new();
        // The address the system would route outwards through is almost always the
        // Wi-Fi/Ethernet one the phone can see. Connecting a UDP socket sends nothing.
        if let Some(primary) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
            .and_then(|socket| {
                socket
                    .connect((Ipv4Addr::new(192, 0, 2, 1), 9))
                    .map(|_| socket)
            })
            .and_then(|socket| socket.local_addr())
            .ok()
            .and_then(|address| match address.ip() {
                std::net::IpAddr::V4(ip) if usable(&ip) => Some(ip),
                _ => None,
            })
        {
            ranked.push((0, primary));
        }
        for interface in if_addrs::get_if_addrs().unwrap_or_default() {
            let std::net::IpAddr::V4(ip) = interface.ip() else {
                continue;
            };
            if !usable(&ip) || !interface.is_oper_up() {
                continue;
            }
            let octets = ip.octets();
            let mut rank = match octets {
                [192, 168, ..] => 1,
                [10, ..] => 2,
                [172, second, ..] if (16..32).contains(&second) => 3,
                _ => 5,
            };
            // Hyper-V, WSL, VirtualBox and VPN adapters are reachable only from this PC.
            let name = interface.name.to_ascii_lowercase();
            if [
                "vethernet",
                "virtualbox",
                "vmware",
                "wsl",
                "hyper-v",
                "docker",
                "vpn",
                "tailscale",
                "zerotier",
            ]
            .iter()
            .any(|virtual_name| name.contains(virtual_name))
                || interface.is_p2p()
            {
                rank += 5;
            }
            ranked.push((rank, ip));
        }
        ranked.sort_by_key(|(rank, _)| *rank);
        let mut addresses: Vec<String> = Vec::new();
        for (_, ip) in ranked {
            let text = ip.to_string();
            if !addresses.contains(&text) {
                addresses.push(text);
            }
        }
        addresses
    }

    async fn accept_loop<R: Runtime>(
        app: AppHandle<R>,
        listener: TcpListener,
        session: u64,
        mut shutdown: watch::Receiver<bool>,
    ) {
        loop {
            tokio::select! {
                _ = shutdown.changed() => break,
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        // Usually a transient resource error; do not spin on it.
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    };
                    // While locked out after too many wrong codes the server does not
                    // accept anyone.
                    if locked_out(session) {
                        drop(stream);
                        continue;
                    }
                    tauri::async_runtime::spawn(handle_connection(app.clone(), stream, session, shutdown.clone()));
                }
            }
        }
    }

    fn locked_out(session: u64) -> bool {
        let mut guard = server();
        let Some(running) = guard.as_mut().filter(|running| running.session == session) else {
            return true;
        };
        match running.locked_until {
            Some(until) if Instant::now() < until => true,
            Some(_) => {
                running.locked_until = None;
                false
            }
            None => false,
        }
    }

    async fn handle_connection<R: Runtime>(
        app: AppHandle<R>,
        stream: TcpStream,
        session: u64,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let _ = stream.set_nodelay(true);
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_FRAME_BYTES))
            .max_frame_size(Some(MAX_FRAME_BYTES));
        // The error type is fixed by tungstenite's handshake callback.
        #[allow(clippy::result_large_err)]
        let only_link_path =
            |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
                if request.uri().path() == "/link" {
                    return Ok(response);
                }
                let mut rejection = ErrorResponse::new(Some("Not found".into()));
                *rejection.status_mut() = StatusCode::NOT_FOUND;
                Err(rejection)
            };
        // The handshake and the hello share the same 10 s budget.
        let deadline = tokio::time::Instant::now() + HELLO_TIMEOUT;
        let handshake =
            tokio_tungstenite::accept_hdr_async_with_config(stream, only_link_path, Some(config));
        let Ok(Ok(socket)) = tokio::time::timeout_at(deadline, handshake).await else {
            return;
        };
        let (mut sink, mut source) = socket.split();

        let first = tokio::time::timeout_at(deadline, async {
            loop {
                match source.next().await {
                    Some(Ok(Message::Text(text))) => return Some(text.to_string()),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return None,
                }
            }
        })
        .await;
        let Some(hello) = first
            .ok()
            .flatten()
            .and_then(|text| serde_json::from_str::<Hello>(&text).ok())
        else {
            let _ = sink.close().await;
            return;
        };
        if hello.kind != "hello" {
            let _ = sink.close().await;
            return;
        }
        let admitted = if hello.version.as_u64() != Some(PROTOCOL_VERSION) {
            Err(Some("version"))
        } else {
            admit(session, &hello)
        };
        let (connection, device, mut outgoing) = match admitted {
            Ok(admitted) => admitted,
            Err(reason) => {
                if let Some(reason) = reason {
                    let _ = sink
                        .send(Message::text(
                            serde_json::json!({ "type": "error", "reason": reason }).to_string(),
                        ))
                        .await;
                }
                let _ = sink.close().await;
                return;
            }
        };
        let welcome =
            serde_json::json!({ "type": "welcome", "version": PROTOCOL_VERSION }).to_string();
        if sink.send(Message::text(welcome)).await.is_err() {
            release(&app, session, connection);
            return;
        }
        emit_status(&app, "connected", device);

        let mut ping = tokio::time::interval(PING_INTERVAL);
        ping.tick().await;
        let mut last_seen = Instant::now();
        loop {
            tokio::select! {
                _ = shutdown.changed() => {
                    // Deliver what the webview queued before stopping, such as its `bye`.
                    while let Ok(message) = outgoing.try_recv() {
                        if sink.send(message).await.is_err() { break; }
                    }
                    break;
                }
                message = outgoing.recv() => {
                    let Some(message) = message else { break };
                    if sink.send(message).await.is_err() { break; }
                }
                incoming = source.next() => match incoming {
                    Some(Ok(Message::Text(text))) => {
                        last_seen = Instant::now();
                        let _ = app.emit("phone-link://message", text.to_string());
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => last_seen = Instant::now(),
                },
                _ = ping.tick() => {
                    if last_seen.elapsed() > IDLE_TIMEOUT { break; }
                    if sink.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
                }
            }
        }
        let _ = sink.close().await;
        release(&app, session, connection);
    }

    /// Checks the code and claims the single phone slot. `Err(None)` means the server
    /// went away and the socket should just be closed.
    #[allow(clippy::type_complexity)]
    fn admit(
        session: u64,
        hello: &Hello,
    ) -> Result<(u64, Option<String>, mpsc::UnboundedReceiver<Message>), Option<&'static str>> {
        let mut guard = server();
        let Some(running) = guard.as_mut().filter(|running| running.session == session) else {
            return Err(None);
        };
        // A connection accepted just before the lockout began still gets refused.
        if running
            .locked_until
            .is_some_and(|until| Instant::now() < until)
        {
            return Err(Some("bad-code"));
        }
        if hello.code != running.info.code {
            running.failed_codes += 1;
            if running.failed_codes >= MAX_FAILED_CODES {
                running.failed_codes = 0;
                running.locked_until = Some(Instant::now() + LOCKOUT);
            }
            return Err(Some("bad-code"));
        }
        running.failed_codes = 0;
        if running.phone.is_some() {
            return Err(Some("busy"));
        }
        let device = hello
            .device
            .as_deref()
            .map(|device| {
                device
                    .trim()
                    .chars()
                    .filter(|character| !character.is_control())
                    .take(64)
                    .collect::<String>()
            })
            .filter(|device| !device.is_empty());
        let (sender, receiver) = mpsc::unbounded_channel();
        let connection = next_id();
        running.phone = Some(Phone {
            connection,
            device: device.clone(),
            outgoing: sender,
        });
        Ok((connection, device, receiver))
    }

    /// Frees the phone slot if this connection still holds it and tells the webview.
    fn release<R: Runtime>(app: &AppHandle<R>, session: u64, connection: u64) {
        let phone = {
            let mut guard = server();
            let Some(running) = guard.as_mut().filter(|running| running.session == session) else {
                return;
            };
            if running.phone.as_ref().map(|phone| phone.connection) != Some(connection) {
                return;
            }
            running.phone.take()
        };
        if let Some(phone) = phone {
            emit_status(app, "disconnected", phone.device);
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod server {
    use super::PhoneLinkInfo;

    const UNAVAILABLE: &str = "Using a phone as a camera is only available in the desktop app.";

    pub async fn start<R: tauri::Runtime>(
        _app: tauri::AppHandle<R>,
        _preferred_port: Option<u16>,
    ) -> Result<PhoneLinkInfo, String> {
        Err(UNAVAILABLE.into())
    }

    pub fn stop<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}

    pub fn send(_message: String) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }
}
