//! Phone link: lets the Android app send its camera to the desktop app over the LAN.
//!
//! The desktop runs a small WebSocket signalling server at `ws://<lan-ip>:<port>/link`.
//! The phone connects, proves it knows the pairing code with a `hello` frame, and from
//! then on every frame (WebRTC offer/answer/ICE, `bye`, `info`) is relayed verbatim
//! between the phone and the webview, which runs the actual peer connection. Video
//! never passes through here.
//!
//! What protects it, without any change to the protocol (the published phone apps keep working):
//! - it listens only while pairing is open (10 minutes at most) and for a short while after the
//!   phone drops, never while a phone is connected ([`server`]);
//! - only the local network and this PC may connect ([`net`]), and of all web pages only the
//!   phone app's own;
//! - the code belongs to the first phone that uses it, and wrong codes lock out the address that
//!   sends them, not everybody ([`gate`]);
//! - frames are at most 64 KB. The code and the SDP never reach a log.
use serde::Serialize;

#[derive(Clone, Serialize)]
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub struct PhoneLinkInfo {
    port: u16,
    addresses: Vec<String>,
    code: String,
}

/// Without the code, so that it cannot end up in a log.
impl std::fmt::Debug for PhoneLinkInfo {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PhoneLinkInfo")
            .field("port", &self.port)
            .field("addresses", &self.addresses)
            .finish_non_exhaustive()
    }
}

/// Opens the pairing, or returns the running one's details. While the PC waits for a phone
/// that dropped, this keeps the pairing (same phone, same code) open for longer.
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
pub fn phone_link_stop() {
    server::stop();
}

/// Sends one text frame to the connected phone.
#[tauri::command]
pub fn phone_link_send(message: String) -> Result<(), String> {
    server::send(message)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod gate;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod net;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod server;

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

    pub fn stop() {}

    pub fn send(_message: String) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_code_never_shows_in_debug_output() {
        let info = super::PhoneLinkInfo { port: 47830, addresses: vec!["192.168.1.2".into()], code: "123456".into() };
        let text = format!("{info:?}");
        assert!(text.contains("47830") && !text.contains("123456"), "{text}");
    }
}
