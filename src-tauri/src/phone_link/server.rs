//! The signalling server: when it listens, the greeting, and the relay to the webview.
use super::gate::{self, Gate, Verdict};
use super::{net, PhoneLinkInfo};
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Runtime};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch, Notify};
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

const DEFAULT_PORT: u16 = 47830;
/// Ports below this need elevated rights on most systems.
const MIN_PORT: u16 = 1024;
/// Fallbacks tried after the preferred port when it is busy.
const FALLBACK_PORTS: u16 = 9;
const PROTOCOL_VERSION: u64 = 1;
/// SDP offers are a few KB; anything far larger is not signalling.
const MAX_FRAME_BYTES: usize = 64 * 1024;
/// Frames a phone may send in ten seconds. Linking takes a few dozen (offer, info, ICE, pongs).
const MAX_FRAMES: u32 = 200;
const FRAMES_WINDOW: Duration = Duration::from_secs(10);
/// Connections that may be saying hello at the same time, in all and from one address.
const MAX_GREETING: usize = 8;
const MAX_GREETING_PER_PEER: usize = 3;
/// A write that takes longer than this means the phone is gone.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const REBIND_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Clone, Copy)]
struct Timing {
    /// How long a new pairing waits for a phone.
    pairing: Duration,
    /// How long the PC waits for a phone that dropped. The phone app retries for a minute.
    reconnect: Duration,
    /// Handshake and hello together. The phone app gives up after the same time.
    hello: Duration,
    ping: Duration,
    /// Without any sign of life for this long, the PC listens again in case the phone is already
    /// trying to come back: it never sends a close frame when it drops off the Wi-Fi.
    silent: Duration,
    /// ... and for this long, its connection is over.
    idle: Duration,
}

const TIMING: Timing = Timing {
    pairing: Duration::from_secs(10 * 60),
    reconnect: Duration::from_secs(75),
    hello: Duration::from_secs(10),
    ping: Duration::from_secs(5),
    silent: Duration::from_secs(12),
    idle: Duration::from_secs(30),
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    /// Listening for a phone.
    Pairing,
    /// A phone is connected: nothing listens.
    Connected,
    /// The connected phone has gone quiet: listening for that same phone.
    Silent,
    /// The phone dropped: listening for that same phone.
    Reconnecting,
    /// Over, and why (None: closed from this PC).
    Ended(Option<&'static str>),
}

impl Phase {
    fn listens(self) -> bool {
        matches!(self, Phase::Pairing | Phase::Silent | Phase::Reconnecting)
    }
}

/// What the webview hears about.
#[derive(Clone, Debug, PartialEq)]
enum Notice {
    Status {
        state: &'static str,
        device: Option<String>,
        /// Why the pairing ended by itself: `expired`, `lost` or `wrong-codes`.
        reason: Option<&'static str>,
    },
    Message(String),
}

type Emit = Box<dyn Fn(Notice) + Send + Sync>;

struct Phone {
    connection: u64,
    device: Option<String>,
    outgoing: mpsc::UnboundedSender<Message>,
}

struct State {
    gate: Gate,
    phase: Phase,
    /// When the current phase runs out.
    until: Option<Instant>,
    phone: Option<Phone>,
    /// Addresses being greeted now.
    greeting: Vec<IpAddr>,
}

/// One pairing, from opening it until it ends.
struct Link {
    timing: Timing,
    state: Mutex<State>,
    /// Wakes the listener task after a change of phase or deadline.
    changed: Notify,
    emit: Emit,
}

struct Running {
    info: PhoneLinkInfo,
    link: Arc<Link>,
    /// Dropping or signalling this stops the listener and the phone connection.
    shutdown: watch::Sender<bool>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
}

static SERVER: Mutex<Option<Running>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The running pairing's details, if there is one. Asking for them opens the pairing for longer.
fn running() -> Option<PhoneLinkInfo> {
    let guard = lock(&SERVER);
    let running = guard.as_ref()?;
    running.link.extend();
    Some(running.info.clone())
}

pub async fn start<R: Runtime>(app: AppHandle<R>, preferred_port: Option<u16>) -> Result<PhoneLinkInfo, String> {
    if let Some(info) = running() {
        return Ok(info);
    }
    let (listener, port) = bind(preferred_port).await?;
    let info = PhoneLinkInfo { port, addresses: net::lan_addresses(), code: gate::new_code()? };
    let address = SocketAddr::from((Ipv4Addr::UNSPECIFIED, port));
    let (shutdown, shutdown_signal) = watch::channel(false);
    let link = Link::new(
        info.code.clone(),
        TIMING,
        Box::new(move |notice| {
            let _ = match notice {
                Notice::Status { state, device, reason } => app.emit("phone-link://status", Status { state, device, reason }),
                Notice::Message(text) => app.emit("phone-link://message", text),
            };
        }),
    );
    {
        let mut guard = lock(&SERVER);
        // Two starts raced; the first one wins and this listener is dropped.
        if let Some(running) = guard.as_ref() {
            return Ok(running.info.clone());
        }
        *guard = Some(Running { info: info.clone(), link: link.clone(), shutdown });
        link.status("waiting", None, None);
    }
    tauri::async_runtime::spawn(async move {
        let Some(reason) = listen(link.clone(), listener, address, shutdown_signal).await else {
            return;
        };
        // Said while holding the lock: a new pairing cannot start before the webview has been
        // told that this one ended.
        let mut guard = lock(&SERVER);
        if guard.as_ref().is_some_and(|running| Arc::ptr_eq(&running.link, &link)) {
            *guard = None;
            link.status("stopped", None, Some(reason));
        }
    });
    Ok(info)
}

pub fn stop() {
    let Some(running) = lock(&SERVER).take() else {
        return;
    };
    running.link.close();
    let _ = running.shutdown.send(true);
}

pub fn send(message: String) -> Result<(), String> {
    let guard = lock(&SERVER);
    guard.as_ref().ok_or_else(|| "No phone is connected.".to_string())?.link.send(message)
}

async fn bind(preferred_port: Option<u16>) -> Result<(TcpListener, u16), String> {
    let first = preferred_port.filter(|port| *port >= MIN_PORT).unwrap_or(DEFAULT_PORT);
    let last = first.saturating_add(FALLBACK_PORTS);
    for port in first..=last {
        if let Ok(listener) = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await {
            return Ok((listener, port));
        }
    }
    Err(format!("No free port between {first} and {last} for the phone link."))
}

/// The only web page that may connect is the phone app's own. Its web view sends this origin in
/// every release: Tauri serves the page from there on Android, and no version has turned on
/// `useHttpsScheme`, which would make it https. A program that is not a web page sends no origin.
fn origin_allowed(origin: Option<&str>) -> bool {
    match origin {
        None | Some("http://tauri.localhost") => true,
        // `tauri dev` and the phone page in a browser, from the dev server (tauri.conf.json, devUrl).
        Some("http://127.0.0.1:1420" | "http://localhost:1420") => cfg!(debug_assertions),
        Some(_) => false,
    }
}

/// Owns the listener: it exists only in the phases that listen. Answers why the pairing ended by
/// itself, or None when it was closed.
async fn listen(link: Arc<Link>, first: TcpListener, address: SocketAddr, mut shutdown: watch::Receiver<bool>) -> Option<&'static str> {
    let mut listener = Some(first);
    loop {
        let (phase, until) = link.phase();
        if let Phase::Ended(reason) = phase {
            return reason;
        }
        if !phase.listens() {
            listener = None;
        } else if listener.is_none() {
            // Can fail for a moment while the old connection goes away: tried again below.
            listener = TcpListener::bind(address).await.ok();
        }
        tokio::select! {
            biased;
            _ = shutdown.changed() => return None,
            _ = link.changed.notified() => {}
            _ = at(until) => link.expire(),
            accepted = accept(listener.as_ref()) => match accepted {
                Ok((stream, peer)) => {
                    if let Some(greeting) = link.greet(peer.ip()) {
                        tauri::async_runtime::spawn(serve(greeting, stream, shutdown.clone()));
                    }
                }
                // Usually a transient resource error; do not spin on it.
                Err(_) => tokio::time::sleep(REBIND_INTERVAL).await,
            },
            _ = tokio::time::sleep(REBIND_INTERVAL), if phase.listens() && listener.is_none() => {}
        }
    }
}

async fn at(until: Option<Instant>) {
    match until {
        Some(until) => tokio::time::sleep_until(until).await,
        None => std::future::pending().await,
    }
}

async fn accept(listener: Option<&TcpListener>) -> std::io::Result<(TcpStream, SocketAddr)> {
    match listener {
        Some(listener) => listener.accept().await,
        None => std::future::pending().await,
    }
}

impl Link {
    fn new(code: String, timing: Timing, emit: Emit) -> Arc<Self> {
        Arc::new(Self {
            timing,
            state: Mutex::new(State {
                gate: Gate::new(code),
                phase: Phase::Pairing,
                until: Some(Instant::now() + timing.pairing),
                phone: None,
                greeting: Vec::new(),
            }),
            changed: Notify::new(),
            emit,
        })
    }

    fn status(&self, state: &'static str, device: Option<String>, reason: Option<&'static str>) {
        (self.emit)(Notice::Status { state, device, reason });
    }

    fn phase(&self) -> (Phase, Option<Instant>) {
        let state = lock(&self.state);
        (state.phase, state.until)
    }

    fn enter(&self, state: &mut State, phase: Phase, time: Option<Duration>) {
        state.phase = phase;
        state.until = time.map(|time| Instant::now() + time);
        self.changed.notify_one();
    }

    /// The user opened the pairing again while the PC waits for the phone to come back.
    fn extend(&self) {
        let mut state = lock(&self.state);
        if matches!(state.phase, Phase::Pairing | Phase::Reconnecting) {
            let phase = state.phase;
            self.enter(&mut state, phase, Some(self.timing.pairing));
        }
    }

    fn expire(&self) {
        let mut state = lock(&self.state);
        if state.until.is_some_and(|until| Instant::now() >= until) {
            let reason = if state.phase == Phase::Pairing { "expired" } else { "lost" };
            self.enter(&mut state, Phase::Ended(Some(reason)), None);
        }
    }

    fn close(&self) {
        let mut state = lock(&self.state);
        self.enter(&mut state, Phase::Ended(None), None);
        if let Some(phone) = state.phone.take() {
            self.status("disconnected", phone.device, None);
        }
    }

    fn send(&self, message: String) -> Result<(), String> {
        if message.len() > MAX_FRAME_BYTES {
            return Err("Phone link message is too large.".into());
        }
        let state = lock(&self.state);
        let phone = state.phone.as_ref().ok_or_else(|| "No phone is connected.".to_string())?;
        phone.outgoing.send(Message::text(message)).map_err(|_| "The phone connection is closing.".to_string())
    }

    /// Whether to talk to a new connection at all. Refused ones are dropped without an answer.
    fn greet(self: &Arc<Self>, ip: IpAddr) -> Option<Greeting> {
        if !net::is_local_peer(ip) {
            return None;
        }
        let mut state = lock(&self.state);
        let same = state.greeting.iter().filter(|other| **other == ip).count();
        if !state.phase.listens()
            || !state.gate.listens_to(ip, std::time::Instant::now())
            || same >= MAX_GREETING_PER_PEER
            || state.greeting.len() >= MAX_GREETING
        {
            return None;
        }
        state.greeting.push(ip);
        Some(Greeting { link: self.clone(), ip })
    }

    /// Checks the code and claims the single phone slot. `Err(None)` means the pairing is over
    /// and the socket should just be closed.
    fn admit(&self, ip: IpAddr, hello: &Hello) -> Result<Admitted, Option<&'static str>> {
        let mut state = lock(&self.state);
        if matches!(state.phase, Phase::Ended(_)) {
            return Err(None);
        }
        match state.gate.check(ip, &hello.code, std::time::Instant::now()) {
            Verdict::Admitted => {}
            Verdict::BadCode => return Err(Some("bad-code")),
            Verdict::Exhausted => {
                self.enter(&mut state, Phase::Ended(Some("wrong-codes")), None);
                return Err(Some("bad-code"));
            }
        }
        if state.phase == Phase::Connected {
            return Err(Some("busy"));
        }
        // The same phone is back before its old connection was given up.
        if let Some(old) = state.phone.take() {
            self.status("disconnected", old.device, None);
        }
        let (sender, outgoing) = mpsc::unbounded_channel();
        let connection = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let device = hello.device.as_deref().and_then(clean_name);
        state.phone = Some(Phone { connection, device: device.clone(), outgoing: sender });
        self.enter(&mut state, Phase::Connected, None);
        Ok(Admitted { connection, device, outgoing })
    }

    /// Runs `action` if this connection is still the phone's.
    fn with_phone(&self, connection: u64, action: impl FnOnce(&mut State)) {
        let mut state = lock(&self.state);
        if state.phone.as_ref().is_some_and(|phone| phone.connection == connection) {
            action(&mut state);
        }
    }

    fn set_silent(&self, connection: u64, silent: bool) {
        self.with_phone(connection, |state| {
            self.enter(state, if silent { Phase::Silent } else { Phase::Connected }, None);
        });
    }

    /// Frees the phone slot if this connection still holds it, and waits for the phone's return.
    fn release(&self, connection: u64) {
        self.with_phone(connection, |state| {
            let device = state.phone.take().and_then(|phone| phone.device);
            self.enter(state, Phase::Reconnecting, Some(self.timing.reconnect));
            self.status("disconnected", device, None);
        });
    }
}

struct Admitted {
    connection: u64,
    device: Option<String>,
    outgoing: mpsc::UnboundedReceiver<Message>,
}

/// A connection saying hello; dropping it makes room for the next.
struct Greeting {
    link: Arc<Link>,
    ip: IpAddr,
}

impl Drop for Greeting {
    fn drop(&mut self) {
        let mut state = lock(&self.link.state);
        if let Some(index) = state.greeting.iter().position(|ip| *ip == self.ip) {
            state.greeting.swap_remove(index);
        }
    }
}

/// The device name as shown: no control characters, 64 at most.
fn clean_name(name: &str) -> Option<String> {
    let name: String = name.trim().chars().filter(|character| !character.is_control()).take(64).collect();
    (!name.is_empty()).then_some(name)
}

type Sink = SplitSink<WebSocketStream<TcpStream>, Message>;
type Source = SplitStream<WebSocketStream<TcpStream>>;

async fn write(sink: &mut Sink, message: Message) -> bool {
    matches!(tokio::time::timeout(WRITE_TIMEOUT, sink.send(message)).await, Ok(Ok(())))
}

async fn close(sink: &mut Sink) {
    let _ = tokio::time::timeout(WRITE_TIMEOUT, sink.close()).await;
}

/// Greets a connection and, once it proved the code, relays until it ends.
async fn serve(greeting: Greeting, stream: TcpStream, mut shutdown: watch::Receiver<bool>) {
    let link = greeting.link.clone();
    let deadline = Instant::now() + link.timing.hello;
    let greeted = tokio::select! {
        _ = shutdown.changed() => return,
        greeted = tokio::time::timeout_at(deadline, welcome(&greeting, stream)) => greeted,
    };
    drop(greeting);
    if let Ok(Some((admitted, sink, source))) = greeted {
        talk(&link, admitted, sink, source, shutdown).await;
    }
}

/// Handshake, `hello` and code check.
async fn welcome(greeting: &Greeting, stream: TcpStream) -> Option<(Admitted, Sink, Source)> {
    let _ = stream.set_nodelay(true);
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME_BYTES))
        .max_frame_size(Some(MAX_FRAME_BYTES))
        .max_write_buffer_size(4 * MAX_FRAME_BYTES);
    // The error type is fixed by tungstenite's handshake callback.
    #[allow(clippy::result_large_err)]
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        let origin = request.headers().get("origin").map(|origin| origin.to_str().unwrap_or("?"));
        let status = if request.uri().path() != "/link" {
            StatusCode::NOT_FOUND
        } else if !origin_allowed(origin) {
            StatusCode::FORBIDDEN
        } else {
            return Ok(response);
        };
        let mut rejection = ErrorResponse::new(None);
        *rejection.status_mut() = status;
        Err(rejection)
    };
    let socket = tokio_tungstenite::accept_hdr_async_with_config(stream, check, Some(config)).await.ok()?;
    let (mut sink, mut source) = socket.split();
    let hello = loop {
        match source.next().await {
            Some(Ok(Message::Text(text))) => break serde_json::from_str::<Hello>(&text).ok(),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            _ => break None,
        }
    };
    let Some(hello) = hello.filter(|hello| hello.kind == "hello") else {
        close(&mut sink).await;
        return None;
    };
    let admitted = if hello.version.as_u64() != Some(PROTOCOL_VERSION) {
        Err(Some("version"))
    } else {
        greeting.link.admit(greeting.ip, &hello)
    };
    match admitted {
        // Nothing may wait from here on: the slot is taken, and only `talk` gives it back.
        Ok(admitted) => Some((admitted, sink, source)),
        Err(reason) => {
            if let Some(reason) = reason {
                write(&mut sink, Message::text(serde_json::json!({ "type": "error", "reason": reason }).to_string())).await;
            }
            close(&mut sink).await;
            None
        }
    }
}

async fn talk(link: &Link, admitted: Admitted, mut sink: Sink, mut source: Source, mut shutdown: watch::Receiver<bool>) {
    let Admitted { connection, device, mut outgoing } = admitted;
    let welcome = serde_json::json!({ "type": "welcome", "version": PROTOCOL_VERSION }).to_string();
    if !write(&mut sink, Message::text(welcome)).await {
        link.release(connection);
        return;
    }
    link.with_phone(connection, |_| link.status("connected", device, None));

    let mut ping = tokio::time::interval(link.timing.ping);
    ping.tick().await;
    let mut last_seen = Instant::now();
    let mut silent = false;
    let mut window = (Instant::now(), 0u32);
    loop {
        tokio::select! {
            _ = shutdown.changed() => {
                // Deliver what the webview queued before stopping, such as its `bye`.
                while let Ok(message) = outgoing.try_recv() {
                    if !write(&mut sink, message).await { break; }
                }
                break;
            }
            // None: the same phone came back on a newer connection.
            message = outgoing.recv() => {
                let Some(message) = message else { break };
                if !write(&mut sink, message).await { break; }
            }
            incoming = source.next() => {
                let Some(Ok(incoming)) = incoming else { break };
                last_seen = Instant::now();
                if silent {
                    silent = false;
                    link.set_silent(connection, false);
                }
                if window.0.elapsed() > FRAMES_WINDOW {
                    window = (Instant::now(), 0);
                }
                window.1 += 1;
                if window.1 > MAX_FRAMES { break; }
                match incoming {
                    Message::Text(text) => link.with_phone(connection, |_| (link.emit)(Notice::Message(text.to_string()))),
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            _ = ping.tick() => {
                if last_seen.elapsed() > link.timing.idle { break; }
                if !silent && last_seen.elapsed() > link.timing.silent {
                    silent = true;
                    link.set_silent(connection, true);
                }
                if !write(&mut sink, Message::Ping(Vec::new().into())).await { break; }
            }
        }
    }
    // The slot first: the phone may already be coming back while the old socket closes.
    link.release(connection);
    close(&mut sink).await;
}

#[cfg(test)]
mod tests;
