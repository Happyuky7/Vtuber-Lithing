//! VRChat (OSC, Beta): sends the face tracking to VRChat as avatar parameters over OSC/UDP.
//!
//! VRChat listens on 127.0.0.1:9000 by default (docs.vrchat.com/docs/osc-overview). The page
//! sends one batch of named floats per frame; each goes out as an OSC message to
//! `/avatar/parameters/FT/v2/<name>` and `/avatar/parameters/v2/<name>`, the two prefixes
//! VRCFaceTracking-ready avatars use (docs.vrcft.io, Unified Expressions parameters).
//! Only bare parameter names are accepted, so the page cannot reach VRChat's other OSC
//! endpoints (input, chatbox), and only this PC or the local network can be the target.
//!
//! Every avatar is built differently, so when VRChat runs on this PC its avatar config
//! (`LocalLow/VRChat/VRChat/OSC/usr_*/Avatars/avtr_*.json`) says what the worn avatar really
//! has, and exactly that is sent: floats where it has floats; binary-encoded bools (`JawOpen1`,
//! `JawOpen2`, ... `JawOpenNegative`) where it syncs those (its animator rebuilds the float from
//! the bits and overwrites a float sent alone); the `EyeTrackingActive` / `LipTrackingActive` /
//! `ExpressionTrackingActive` switches the templates gate face tracking on (off by default:
//! nothing moved without them), in the type the avatar declares; and VRCFury's renamed copies
//! (`VF57_FT/v2/JawOpen`). The worn avatar is the one VRChat's log last loaded or saved avatar
//! data for (only the local player's own avatar gets those lines), or the one it names in
//! `/avatar/change` on its OSC output (127.0.0.1:9001, when that port is free). Without a config
//! (VRChat on another device) every name goes to both prefixes as a float, plus the switches.
//!
//! Expressions to avatar parameters (experimental): the same config lists the worn avatar's
//! other input parameters (expression-menu toggles, bools, ints, floats). The page may map its
//! expressions to them by name (`vrchat_osc_send_parameters`); only names that config declares
//! as inputs are sent, at the address and in the type it gives, so nothing else is reachable.
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};

/// Where the parameters go (in front of the name): the common avatar templates use `FT/v2/`,
/// VRCFaceTracking's own naming is a bare `v2/`. VRChat drops the ones the avatar lacks.
const PREFIXES: [&str; 2] = ["/avatar/parameters/FT/v2/", "/avatar/parameters/v2/"];

/// One OSC argument. Only floats are sent today; ints and bools are kept for the encoder's tests
/// and for parameters that may need them later (VRChat's avatar parameters are float, int or bool).
#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(not(test), allow(dead_code))]
pub enum OscArg {
    Float(f32),
    Int(i32),
    Bool(bool),
}

/// Encodes one OSC 1.0 message: the address and the type tag string, each null-terminated and
/// padded to a multiple of 4 bytes, then the argument big-endian (bools live in the tag only).
pub fn encode_message(address: &str, arg: OscArg, out: &mut Vec<u8>) {
    push_padded(out, address.as_bytes());
    let tag: &[u8] = match arg {
        OscArg::Float(_) => b",f",
        OscArg::Int(_) => b",i",
        OscArg::Bool(true) => b",T",
        OscArg::Bool(false) => b",F",
    };
    push_padded(out, tag);
    match arg {
        OscArg::Float(value) => out.extend_from_slice(&value.to_be_bytes()),
        OscArg::Int(value) => out.extend_from_slice(&value.to_be_bytes()),
        OscArg::Bool(_) => {}
    }
}

/// An OSC string: the bytes, a terminating null and up to three more to reach a multiple of 4.
fn push_padded(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(bytes);
    let padding = 4 - bytes.len() % 4;
    out.extend(std::iter::repeat(0).take(padding));
}

/// A parameter name the page may send: letters and digits only (VRCFT names like `JawOpen`,
/// `EyeLeftX`), so it can only ever extend the avatar parameter prefixes above.
pub fn valid_parameter_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

/// This PC or the local network only: loopback, private IPv4 (10/8, 172.16/12, 192.168/16),
/// link-local, and IPv6 loopback, unique-local (fc00::/7) or link-local (fe80::/10).
pub fn allowed_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return allowed_address(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            v6.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

/// The host as typed in the settings: an IP literal, or `localhost`. Names are not resolved,
/// so a DNS answer can never point the stream at the internet.
pub fn parse_host(host: &str) -> Result<IpAddr, String> {
    let host = host.trim();
    let address = if host.eq_ignore_ascii_case("localhost") {
        IpAddr::V4(Ipv4Addr::LOCALHOST)
    } else {
        host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().map_err(|_| format!("'{host}' is not an IP address."))?
    };
    if allowed_address(address) {
        Ok(address)
    } else {
        Err(format!("{address} is not on this PC or the local network."))
    }
}

/// How one avatar parameter takes a value.
#[derive(Debug, Clone, PartialEq)]
pub enum Slot {
    /// One parameter of this type at this input address.
    Direct { address: String, kind: Kind },
    /// Binary-encoded bools (VRCFaceTracking "binary parameters"): `bits[i]` is the address of the
    /// bit worth 2^i, `negative` the sign bit when the value can go below zero.
    Binary { bits: Vec<String>, negative: Option<String> },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Float,
    Int,
    Bool,
}

/// One of the avatar's own input parameters (not face tracking): a menu toggle, an int, a float.
#[derive(Debug, Clone, PartialEq)]
pub struct InputParameter {
    pub name: String,
    pub address: String,
    pub kind: Kind,
}

/// What the worn avatar has: the VRCFT v2 names it uses, its tracking-active switches, and its
/// other input parameters (for the expression mappings).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Layout {
    pub id: String,
    pub name: String,
    pub params: HashMap<String, Vec<Slot>>,
    pub active: Vec<(String, Kind)>,
    pub inputs: Vec<InputParameter>,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Kind::Float => "float",
            Kind::Int => "int",
            Kind::Bool => "bool",
        }
    }
}

/// A mapped expression's value in the parameter's own type: VRChat floats are -1..1, ints
/// 0..255, bools on from 0.5.
pub fn parameter_arg(kind: Kind, value: f32) -> OscArg {
    match kind {
        Kind::Float => OscArg::Float(value.clamp(-1.0, 1.0)),
        Kind::Int => OscArg::Int(value.round().clamp(0.0, 255.0) as i32),
        Kind::Bool => OscArg::Bool(value >= 0.5),
    }
}

const ACTIVE_SWITCHES: [&str; 3] = ["EyeTrackingActive", "LipTrackingActive", "ExpressionTrackingActive"];

/// VRCFury renames parameters with a `VF<number>_` prefix.
fn strip_vrcfury(name: &str) -> &str {
    if let Some(rest) = name.strip_prefix("VF") {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && rest.as_bytes().get(digits) == Some(&b'_') {
            return &rest[digits + 1..];
        }
    }
    name
}

/// The VRCFT v2 name of an avatar parameter (`FT/v2/JawOpen`, `v2/JawOpen`, `VF3_FT/v2/JawOpen` → `JawOpen`).
fn v2_name(name: &str) -> Option<&str> {
    let name = strip_vrcfury(name);
    name.strip_prefix("FT/v2/").or_else(|| name.strip_prefix("v2/")).filter(|rest| !rest.is_empty() && !rest.contains('/'))
}

/// Reads an avatar config VRChat wrote (UTF-8, often with a byte-order mark).
pub fn parse_layout(text: &str) -> Option<Layout> {
    let value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let mut layout = Layout { id: value["id"].as_str()?.to_string(), name: value["name"].as_str().unwrap_or("").to_string(), ..Layout::default() };
    // Binary groups by address root: their v2 name, bit value → address, and the sign bit.
    let mut groups: HashMap<String, (String, HashMap<u32, String>, Option<String>)> = HashMap::new();
    for parameter in value["parameters"].as_array()? {
        let (Some(name), Some(address), Some(kind)) = (parameter["name"].as_str(), parameter["input"]["address"].as_str(), parameter["input"]["type"].as_str()) else { continue };
        if !address.starts_with("/avatar/parameters/") {
            continue;
        }
        let kind = match kind {
            "Float" => Kind::Float,
            "Int" => Kind::Int,
            "Bool" => Kind::Bool,
            _ => continue,
        };
        let bare = strip_vrcfury(name);
        let switch = bare.rsplit('/').next().unwrap_or(bare);
        if ACTIVE_SWITCHES.contains(&switch) {
            layout.active.push((address.to_string(), kind));
            continue;
        }
        let Some(v2) = v2_name(name) else {
            // The avatar's own parameters, for the expression mappings (configs list a few hundred at most).
            if layout.inputs.len() < 1024 && name.len() <= 128 {
                layout.inputs.push(InputParameter { name: name.to_string(), address: address.to_string(), kind });
            }
            continue;
        };
        if kind == Kind::Bool {
            if let Some(base) = v2.strip_suffix("Negative").filter(|base| !base.is_empty()) {
                let root = address.strip_suffix("Negative").unwrap_or(address).to_string();
                groups.entry(root).or_insert_with(|| (base.to_string(), HashMap::new(), None)).2 = Some(address.to_string());
                continue;
            }
            let digits = v2.bytes().rev().take_while(u8::is_ascii_digit).count();
            if digits > 0 && digits < v2.len() {
                if let Ok(bit) = v2[v2.len() - digits..].parse::<u32>() {
                    if bit.is_power_of_two() {
                        let base = &v2[..v2.len() - digits];
                        let root = address[..address.len() - digits].to_string();
                        groups.entry(root).or_insert_with(|| (base.to_string(), HashMap::new(), None)).1.insert(bit, address.to_string());
                        continue;
                    }
                }
            }
        }
        layout.params.entry(v2.to_string()).or_default().push(Slot::Direct { address: address.to_string(), kind });
    }
    for (_, (base, bits, negative)) in groups {
        // The bits worth 1, 2, 4, ... in a row; a group without the 1 is not a binary parameter.
        let mut ordered = Vec::new();
        while ordered.len() < 16 {
            let Some(address) = bits.get(&(1u32 << ordered.len())) else { break };
            ordered.push(address.clone());
        }
        if !ordered.is_empty() {
            layout.params.entry(base).or_default().push(Slot::Binary { bits: ordered, negative });
        }
    }
    Some(layout)
}

/// VRCFaceTracking's binary encoding: |value| (0..1) as an n-bit number (truncated), and the sign.
pub fn binary_bits(value: f32, count: usize) -> (u32, bool) {
    let steps = ((1u64 << count.min(16)) - 1) as f32;
    ((value.abs().min(1.0) * steps) as u32, value < 0.0)
}

/// VRChat's data folders (Windows, or Proton on Linux): its logs, and `OSC/` with the avatar configs.
fn vrchat_folders() -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        folders.push(Path::new(&profile).join("AppData/LocalLow/VRChat/VRChat"));
    }
    if let Some(home) = std::env::var_os("HOME") {
        for steam in [".steam/steam", ".local/share/Steam"] {
            folders.push(Path::new(&home).join(steam).join("steamapps/compatdata/438100/pfx/drive_c/users/steamuser/AppData/LocalLow/VRChat/VRChat"));
        }
    }
    folders
}

fn config_roots() -> Vec<PathBuf> {
    vrchat_folders().into_iter().map(|folder| folder.join("OSC")).collect()
}

/// The last avatar id in a piece of VRChat's log that it loaded or saved avatar data for. Only
/// the local player's own avatar gets those lines (other players' avatars only "Switching ...").
pub fn avatar_in_log(text: &str) -> Option<String> {
    let mut found: Option<(usize, String)> = None;
    for marker in ["Loading Avatar Data:", "Saving Avatar Data:"] {
        if let Some(at) = text.rfind(marker) {
            if found.as_ref().map_or(true, |(best, _)| at > *best) {
                let id: String = text[at + marker.len()..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
                if id.starts_with("avtr_") && id.len() < 80 {
                    found = Some((at, id));
                }
            }
        }
    }
    found.map(|(_, id)| id)
}

/// The avatar the local player wears now, from the end of VRChat's newest log.
pub fn worn_avatar() -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut newest: Option<(std::time::SystemTime, PathBuf)> = None;
    for folder in vrchat_folders() {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if !name.starts_with("output_log_") || !name.ends_with(".txt") {
                continue;
            }
            let modified = entry.metadata().and_then(|meta| meta.modified()).unwrap_or(std::time::UNIX_EPOCH);
            if newest.as_ref().map_or(true, |(time, _)| modified > *time) {
                newest = Some((modified, entry.path()));
            }
        }
    }
    let (_, path) = newest?;
    // The end of the log is enough: VRChat saves the worn avatar's data again every minute or so.
    let mut file = std::fs::File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    let start = length.saturating_sub(2 * 1024 * 1024);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::with_capacity((length - start) as usize);
    file.read_to_end(&mut bytes).ok()?;
    avatar_in_log(&String::from_utf8_lossy(&bytes))
}

/// The config of avatar `id` (the newest, when several accounts have one).
pub fn find_layout(id: &str) -> Option<Layout> {
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for root in config_roots() {
        let Ok(users) = std::fs::read_dir(&root) else { continue };
        for user in users.flatten() {
            let Ok(entries) = std::fs::read_dir(user.path().join("Avatars")) else { continue };
            for file in entries.flatten() {
                let path = file.path();
                let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else { continue };
                if !stem.starts_with("avtr_") || path.extension().and_then(|ext| ext.to_str()) != Some("json") || id != stem {
                    continue;
                }
                let Ok(meta) = file.metadata() else { continue };
                // Configs are tens of kB; a huge file is not one.
                if meta.len() > 4 * 1024 * 1024 {
                    continue;
                }
                files.push((meta.modified().unwrap_or(std::time::UNIX_EPOCH), path));
            }
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let (_, path) = files.first()?;
    parse_layout(&std::fs::read_to_string(path).ok()?)
}

/// The avatar id in an `/avatar/change` message from VRChat's OSC output, if `packet` is one.
pub fn avatar_change(packet: &[u8]) -> Option<String> {
    fn padded(bytes: &[u8]) -> Option<(&[u8], usize)> {
        let end = bytes.iter().position(|&byte| byte == 0)?;
        Some((&bytes[..end], (end / 4 + 1) * 4))
    }
    let (address, used) = padded(packet)?;
    if address != b"/avatar/change" {
        return None;
    }
    let rest = packet.get(used..)?;
    let (tag, used) = padded(rest)?;
    if tag != b",s" {
        return None;
    }
    let (id, _) = padded(rest.get(used..)?)?;
    let id = std::str::from_utf8(id).ok()?;
    (id.starts_with("avtr_") && id.len() < 80 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')).then(|| id.to_string())
}

/// Points the sender at `host:port`, or closes it when `enabled` is false.
#[tauri::command]
pub fn vrchat_osc_configure(enabled: bool, host: String, port: u16) -> Result<(), String> {
    sender::configure(enabled, &host, port)
}

/// The avatar the values were laid out for, as the page shows it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarInfo {
    /// VRChat's avatar id (`avtr_...`): the expression mappings are kept per avatar.
    pub id: String,
    pub name: String,
    /// Whether it has any face tracking parameter at all (else nothing on it moves).
    pub face_tracking: bool,
}

/// Sends one frame of parameters (`[name, value]` pairs); a no-op while switched off. Returns the
/// avatar the values were laid out for, when its config was found.
/// Async so the socket work runs off the main thread.
#[tauri::command]
pub async fn vrchat_osc_send(values: Vec<(String, f32)>) -> Result<Option<AvatarInfo>, String> {
    sender::send(&values)
}

/// One input parameter of the worn avatar, for the expression mapping list.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ParameterInfo {
    pub name: String,
    /// `bool`, `int` or `float`.
    pub kind: &'static str,
}

/// The worn avatar and its own input parameters (face tracking ones left out).
#[derive(Debug, Clone, serde::Serialize)]
pub struct AvatarParameters {
    pub id: String,
    pub name: String,
    pub parameters: Vec<ParameterInfo>,
}

impl AvatarParameters {
    pub fn from_layout(layout: &Layout) -> Self {
        let mut parameters: Vec<ParameterInfo> = layout.inputs.iter().map(|input| ParameterInfo { name: input.name.clone(), kind: input.kind.label() }).collect();
        parameters.sort_by_key(|parameter| parameter.name.to_lowercase());
        AvatarParameters { id: layout.id.clone(), name: layout.name.clone(), parameters }
    }
}

/// The worn avatar's own input parameters, when VRChat runs on this PC and its config was found.
#[tauri::command]
pub async fn vrchat_osc_avatar_parameters() -> Result<Option<AvatarParameters>, String> {
    sender::avatar_parameters()
}

/// Sends mapped expressions (`[parameter name, value]`) to the worn avatar's own parameters, in
/// the type its config declares. Names it does not declare as inputs are dropped; without a
/// config nothing is sent. Returns the avatar, as `vrchat_osc_send` does.
#[tauri::command]
pub async fn vrchat_osc_send_parameters(values: Vec<(String, f32)>) -> Result<Option<AvatarInfo>, String> {
    sender::send_parameters(&values)
}

#[cfg(desktop)]
mod sender {
    use super::*;
    use std::net::{Ipv6Addr, SocketAddr, UdpSocket};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    struct Sender {
        udp: UdpSocket,
        /// The worn avatar's layout, when its config was found.
        layout: Option<Layout>,
        /// The avatar worn (from VRChat's log or its OSC output), when its config was last
        /// looked for, and when the log was last read.
        avatar: Option<String>,
        looked: Option<Instant>,
        log_read: Option<Instant>,
        /// The target is this PC, so the configs on disk are VRChat's.
        local: bool,
        packet: Vec<u8>,
    }

    static SENDER: Mutex<Option<Sender>> = Mutex::new(None);
    /// Bumped on every configure, so an old output listener stops.
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    /// How often a missing config is looked for again (VRChat writes it as the avatar loads).
    const LOOK_AGAIN: Duration = Duration::from_secs(3);

    fn send_one(sender: &mut Sender, address: &str, arg: OscArg) -> Result<(), String> {
        sender.packet.clear();
        encode_message(address, arg, &mut sender.packet);
        if let Err(error) = sender.udp.send(&sender.packet) {
            // Nothing listening yet (VRChat closed, OSC off): Windows reports the ICMP
            // "port unreachable" on the next send. Not an error for a fire-and-forget stream.
            if error.kind() != std::io::ErrorKind::ConnectionReset && error.kind() != std::io::ErrorKind::ConnectionRefused {
                return Err(error.to_string());
            }
        }
        Ok(())
    }

    fn typed(kind: Kind, value: f32) -> OscArg {
        match kind {
            Kind::Float => OscArg::Float(value),
            Kind::Int => OscArg::Int(value.round() as i32),
            Kind::Bool => OscArg::Bool(value >= 0.5),
        }
    }

    /// The tracking-active switches: on while sending, off when switched off.
    fn switches(sender: &mut Sender, on: bool) -> Result<(), String> {
        let value = if on { 1.0 } else { 0.0 };
        match sender.layout.as_ref().map(|layout| layout.active.clone()) {
            Some(active) => {
                for (address, kind) in active {
                    send_one(sender, &address, typed(kind, value))?;
                }
            }
            None => {
                for switch in ACTIVE_SWITCHES {
                    for prefix in ["/avatar/parameters/", PREFIXES[0], PREFIXES[1]] {
                        send_one(sender, &format!("{prefix}{switch}"), OscArg::Bool(on))?;
                    }
                }
            }
        }
        Ok(())
    }

    /// Listens on VRChat's OSC output for avatar changes, while this generation lasts.
    fn listen(generation: u64) {
        let Ok(socket) = UdpSocket::bind((Ipv4Addr::LOCALHOST, 9001)) else { return };
        let _ = socket.set_read_timeout(Some(Duration::from_millis(500)));
        let mut buffer = [0u8; 2048];
        while GENERATION.load(Ordering::Relaxed) == generation {
            let Ok(size) = socket.recv(&mut buffer) else { continue };
            let Some(id) = avatar_change(&buffer[..size]) else { continue };
            let Ok(mut guard) = SENDER.lock() else { return };
            if let Some(sender) = guard.as_mut() {
                if sender.avatar.as_deref() != Some(id.as_str()) {
                    sender.avatar = Some(id);
                    sender.layout = None;
                    sender.looked = None;
                }
            }
        }
    }

    pub fn configure(enabled: bool, host: &str, port: u16) -> Result<(), String> {
        let generation = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
        let mut guard = SENDER.lock().map_err(|_| "The OSC sender is unavailable.")?;
        if let Some(mut old) = guard.take() {
            let _ = switches(&mut old, false);
        }
        if !enabled {
            return Ok(());
        }
        if port == 0 {
            return Err("The port must be between 1 and 65535.".into());
        }
        let target = SocketAddr::new(parse_host(host)?, port);
        // Loopback targets bind to loopback, so nothing is exposed on the network side.
        let local: IpAddr = match (target.ip().is_loopback(), target.is_ipv4()) {
            (true, true) => Ipv4Addr::LOCALHOST.into(),
            (true, false) => Ipv6Addr::LOCALHOST.into(),
            (false, true) => Ipv4Addr::UNSPECIFIED.into(),
            (false, false) => Ipv6Addr::UNSPECIFIED.into(),
        };
        let udp = UdpSocket::bind(SocketAddr::new(local, 0)).map_err(|error| error.to_string())?;
        udp.connect(target).map_err(|error| error.to_string())?;
        let is_local = target.ip().is_loopback();
        *guard = Some(Sender { udp, layout: None, avatar: None, looked: None, log_read: None, local: is_local, packet: Vec::with_capacity(64) });
        drop(guard);
        if is_local {
            std::thread::Builder::new().name("vrchat-osc-output".into()).spawn(move || listen(generation)).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    /// Follows the worn avatar (VRChat's log) and loads its config, both rate-limited.
    fn refresh_avatar(sender: &mut Sender) {
        if sender.local && sender.log_read.map_or(true, |at| at.elapsed() >= LOOK_AGAIN) {
            sender.log_read = Some(Instant::now());
            if let Some(id) = worn_avatar() {
                if sender.avatar.as_deref() != Some(id.as_str()) {
                    sender.avatar = Some(id);
                    sender.layout = None;
                    sender.looked = None;
                }
            }
        }
        // Only the avatar known to be worn: a guess would drive the wrong parameters.
        if sender.local && sender.layout.is_none() && sender.avatar.is_some() && sender.looked.map_or(true, |at| at.elapsed() >= LOOK_AGAIN) {
            sender.looked = Some(Instant::now());
            sender.layout = sender.avatar.as_deref().and_then(find_layout);
        }
    }

    fn info(sender: &Sender) -> Option<AvatarInfo> {
        sender.layout.as_ref().map(|layout| AvatarInfo { id: layout.id.clone(), name: layout.name.clone(), face_tracking: !layout.params.is_empty() })
    }

    pub fn avatar_parameters() -> Result<Option<AvatarParameters>, String> {
        let mut guard = SENDER.lock().map_err(|_| "The OSC sender is unavailable.")?;
        let Some(sender) = guard.as_mut() else { return Ok(None) };
        refresh_avatar(sender);
        Ok(sender.layout.as_ref().map(AvatarParameters::from_layout))
    }

    pub fn send_parameters(values: &[(String, f32)]) -> Result<Option<AvatarInfo>, String> {
        let mut guard = SENDER.lock().map_err(|_| "The OSC sender is unavailable.")?;
        let Some(sender) = guard.as_mut() else { return Ok(None) };
        refresh_avatar(sender);
        let Some(layout) = sender.layout.as_ref() else { return Ok(None) };
        let targets: Vec<(String, OscArg)> = values
            .iter()
            .filter(|(_, value)| value.is_finite())
            .filter_map(|(name, value)| layout.inputs.iter().find(|input| &input.name == name).map(|input| (input.address.clone(), parameter_arg(input.kind, *value))))
            .collect();
        for (address, arg) in targets {
            send_one(sender, &address, arg)?;
        }
        Ok(info(sender))
    }

    pub fn send(values: &[(String, f32)]) -> Result<Option<AvatarInfo>, String> {
        let mut guard = SENDER.lock().map_err(|_| "The OSC sender is unavailable.")?;
        let Some(sender) = guard.as_mut() else { return Ok(None) };
        refresh_avatar(sender);
        switches(sender, true)?;
        for (name, value) in values {
            if !valid_parameter_name(name) || !value.is_finite() {
                continue;
            }
            let slots = sender.layout.as_ref().map(|layout| layout.params.get(name.as_str()).cloned().unwrap_or_default());
            match slots {
                Some(slots) => {
                    for slot in slots {
                        match slot {
                            Slot::Direct { address, kind } => send_one(sender, &address, typed(kind, *value))?,
                            Slot::Binary { bits, negative } => {
                                let (number, below) = binary_bits(if negative.is_some() { *value } else { value.max(0.0) }, bits.len());
                                for (index, address) in bits.iter().enumerate() {
                                    send_one(sender, address, OscArg::Bool((number >> index) & 1 == 1))?;
                                }
                                if let Some(address) = negative {
                                    send_one(sender, &address, OscArg::Bool(below))?;
                                }
                            }
                        }
                    }
                }
                None => {
                    for prefix in PREFIXES {
                        send_one(sender, &format!("{prefix}{name}"), OscArg::Float(*value))?;
                    }
                }
            }
        }
        Ok(info(sender))
    }
}

/// Android and iOS: not offered yet (the page hides the panel there).
#[cfg(mobile)]
mod sender {
    use super::{AvatarInfo, AvatarParameters};

    pub fn avatar_parameters() -> Result<Option<AvatarParameters>, String> {
        Ok(None)
    }

    pub fn send_parameters(_values: &[(String, f32)]) -> Result<Option<AvatarInfo>, String> {
        Ok(None)
    }

    pub fn configure(enabled: bool, _host: &str, _port: u16) -> Result<(), String> {
        if enabled { Err("VRChat OSC is only available on desktop.".into()) } else { Ok(()) }
    }

    pub fn send(_values: &[(String, f32)]) -> Result<Option<AvatarInfo>, String> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_a_float_message() {
        let mut out = Vec::new();
        encode_message("/avatar/parameters/FT/v2/JawOpen", OscArg::Float(0.5), &mut out);
        let mut expected = b"/avatar/parameters/FT/v2/JawOpen".to_vec();
        // 32 address bytes: a full word of nulls terminates it.
        expected.extend_from_slice(&[0, 0, 0, 0]);
        expected.extend_from_slice(&[b',', b'f', 0, 0]);
        expected.extend_from_slice(&[0x3f, 0x00, 0x00, 0x00]);
        assert_eq!(out, expected);
        assert_eq!(out.len() % 4, 0);
    }

    #[test]
    fn encodes_padding_ints_and_bools() {
        let mut out = Vec::new();
        encode_message("/a", OscArg::Float(1.0), &mut out);
        assert_eq!(out, [0x2f, 0x61, 0, 0, 0x2c, 0x66, 0, 0, 0x3f, 0x80, 0, 0]);
        out.clear();
        encode_message("/abc", OscArg::Int(-2), &mut out);
        assert_eq!(out, [b'/', b'a', b'b', b'c', 0, 0, 0, 0, b',', b'i', 0, 0, 0xff, 0xff, 0xff, 0xfe]);
        out.clear();
        encode_message("/b", OscArg::Bool(true), &mut out);
        assert_eq!(out, [b'/', b'b', 0, 0, b',', b'T', 0, 0]);
        out.clear();
        encode_message("/b", OscArg::Bool(false), &mut out);
        assert_eq!(out, [b'/', b'b', 0, 0, b',', b'F', 0, 0]);
    }

    #[test]
    fn allows_only_this_pc_and_the_lan() {
        for ok in ["127.0.0.1", "localhost", "LOCALHOST", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.20", "169.254.3.4", "::1", "[::1]", "fd12:3456::1", "fe80::1", "::ffff:192.168.0.2"] {
            assert!(parse_host(ok).is_ok(), "{ok} should be allowed");
        }
        for bad in ["8.8.8.8", "172.32.0.1", "1.1.1.1", "0.0.0.0", "255.255.255.255", "2001:4860:4860::8888", "::ffff:8.8.8.8", "vrchat.com", "", "192.168.1.300"] {
            assert!(parse_host(bad).is_err(), "{bad} should be refused");
        }
    }

    #[cfg(desktop)]
    #[test]
    fn sends_both_prefixes_to_a_loopback_listener() {
        let listener = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        listener.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(sender::configure(true, "8.8.8.8", port).is_err());
        sender::configure(true, "127.0.0.1", port).unwrap();
        sender::send(&[("JawOpen".into(), 0.5), ("../input/Jump".into(), 1.0)]).unwrap();
        // Mapped expressions need the worn avatar's config: without one (or for a name it lacks) nothing goes out.
        if worn_avatar().and_then(|id| find_layout(&id)).is_none() {
            assert!(sender::send_parameters(&[("../input/Jump".into(), 1.0)]).unwrap().is_none());
        }
        let mut buffer = [0u8; 128];
        let mut received = Vec::new();
        listener.set_read_timeout(Some(std::time::Duration::from_millis(300))).unwrap();
        while let Ok(size) = listener.recv(&mut buffer) {
            received.push(buffer[..size].to_vec());
        }
        sender::configure(false, "", 0).unwrap();
        // With an avatar config on this PC the names follow it; the switches always go out.
        let mut switch = Vec::new();
        encode_message("/avatar/parameters/EyeTrackingActive", OscArg::Bool(true), &mut switch);
        if worn_avatar().and_then(|id| find_layout(&id)).is_none() {
            assert!(received.contains(&switch));
            for prefix in PREFIXES {
                let mut expected = Vec::new();
                encode_message(&format!("{prefix}JawOpen"), OscArg::Float(0.5), &mut expected);
                assert!(received.contains(&expected));
            }
        }
        // The refused name never went out.
        assert!(!received.iter().any(|packet| packet.windows(5).any(|window| window == b"input")));
    }

    #[test]
    fn accepts_only_bare_parameter_names() {
        assert!(valid_parameter_name("JawOpen"));
        assert!(valid_parameter_name("EyeLeftX"));
        assert!(!valid_parameter_name(""));
        assert!(!valid_parameter_name("../input/Jump"));
        assert!(!valid_parameter_name("chatbox/input"));
        assert!(!valid_parameter_name("Jaw Open"));
    }

    /// A config shaped like VRChat's (BOM, VRCFury copies, binary groups, a Float switch).
    const CONFIG: &str = "\u{feff}{\"id\":\"avtr_1\",\"name\":\"Test\",\"parameters\":[
        {\"name\":\"FT/v2/JawOpen\",\"input\":{\"address\":\"/avatar/parameters/FT/v2/JawOpen\",\"type\":\"Float\"}},
        {\"name\":\"VF57_FT/v2/JawOpen\",\"input\":{\"address\":\"/avatar/parameters/VF57_FT/v2/JawOpen\",\"type\":\"Float\"}},
        {\"name\":\"FT/v2/MouthX1\",\"input\":{\"address\":\"/avatar/parameters/FT/v2/MouthX1\",\"type\":\"Bool\"}},
        {\"name\":\"FT/v2/MouthX2\",\"input\":{\"address\":\"/avatar/parameters/FT/v2/MouthX2\",\"type\":\"Bool\"}},
        {\"name\":\"FT/v2/MouthX4\",\"input\":{\"address\":\"/avatar/parameters/FT/v2/MouthX4\",\"type\":\"Bool\"}},
        {\"name\":\"FT/v2/MouthXNegative\",\"input\":{\"address\":\"/avatar/parameters/FT/v2/MouthXNegative\",\"type\":\"Bool\"}},
        {\"name\":\"EyeTrackingActive\",\"input\":{\"address\":\"/avatar/parameters/EyeTrackingActive\",\"type\":\"Float\"}},
        {\"name\":\"LipTrackingActive\",\"input\":{\"address\":\"/avatar/parameters/LipTrackingActive\",\"type\":\"Bool\"}},
        {\"name\":\"VelocityX\",\"output\":{\"address\":\"/avatar/parameters/VelocityX\",\"type\":\"Float\"}},
        {\"name\":\"Toggle1\",\"input\":{\"address\":\"/avatar/parameters/Toggle1\",\"type\":\"Bool\"}}
    ]}";

    #[test]
    fn reads_an_avatar_layout() {
        let layout = parse_layout(CONFIG).unwrap();
        assert_eq!(layout.name, "Test");
        let jaw = &layout.params["JawOpen"];
        assert_eq!(jaw.len(), 2, "the plain and the VRCFury copy");
        assert!(jaw.contains(&Slot::Direct { address: "/avatar/parameters/VF57_FT/v2/JawOpen".into(), kind: Kind::Float }));
        assert_eq!(
            layout.params["MouthX"],
            vec![Slot::Binary {
                bits: vec!["/avatar/parameters/FT/v2/MouthX1".into(), "/avatar/parameters/FT/v2/MouthX2".into(), "/avatar/parameters/FT/v2/MouthX4".into()],
                negative: Some("/avatar/parameters/FT/v2/MouthXNegative".into())
            }]
        );
        assert!(layout.active.contains(&("/avatar/parameters/EyeTrackingActive".into(), Kind::Float)));
        assert!(layout.active.contains(&("/avatar/parameters/LipTrackingActive".into(), Kind::Bool)));
        // Not face tracking: kept apart, as the avatar's own parameters (inputs only, switches out).
        assert_eq!(layout.params.len(), 2);
        assert_eq!(layout.inputs, vec![InputParameter { name: "Toggle1".into(), address: "/avatar/parameters/Toggle1".into(), kind: Kind::Bool }]);
    }

    #[test]
    fn lists_the_avatars_own_parameters() {
        let config = "{\"id\":\"avtr_2\",\"name\":\"Plain\",\"parameters\":[
            {\"name\":\"Hat\",\"input\":{\"address\":\"/avatar/parameters/Hat\",\"type\":\"Bool\"}},
            {\"name\":\"VF12_Outfit\",\"input\":{\"address\":\"/avatar/parameters/VF12_Outfit\",\"type\":\"Int\"}},
            {\"name\":\"blush\",\"input\":{\"address\":\"/avatar/parameters/blush\",\"type\":\"Float\"}},
            {\"name\":\"Angle\",\"input\":{\"address\":\"/somewhere/else\",\"type\":\"Float\"}},
            {\"name\":\"Viseme\",\"output\":{\"address\":\"/avatar/parameters/Viseme\",\"type\":\"Int\"}}
        ]}";
        let layout = parse_layout(config).unwrap();
        assert!(layout.params.is_empty(), "no face tracking");
        let listed = AvatarParameters::from_layout(&layout);
        assert_eq!(listed.id, "avtr_2");
        let names: Vec<(&str, &str)> = listed.parameters.iter().map(|parameter| (parameter.name.as_str(), parameter.kind)).collect();
        // Sorted without case; outputs and other addresses left out; VRCFury names kept as they are.
        assert_eq!(names, vec![("blush", "float"), ("Hat", "bool"), ("VF12_Outfit", "int")]);
    }

    #[test]
    fn converts_mapped_values_to_the_parameter_type() {
        assert_eq!(parameter_arg(Kind::Bool, 1.0), OscArg::Bool(true));
        assert_eq!(parameter_arg(Kind::Bool, 0.0), OscArg::Bool(false));
        assert_eq!(parameter_arg(Kind::Bool, 0.49), OscArg::Bool(false));
        assert_eq!(parameter_arg(Kind::Int, 3.0), OscArg::Int(3));
        assert_eq!(parameter_arg(Kind::Int, 2.6), OscArg::Int(3));
        assert_eq!(parameter_arg(Kind::Int, 300.0), OscArg::Int(255));
        assert_eq!(parameter_arg(Kind::Int, -4.0), OscArg::Int(0));
        assert_eq!(parameter_arg(Kind::Float, 0.25), OscArg::Float(0.25));
        assert_eq!(parameter_arg(Kind::Float, 2.0), OscArg::Float(1.0));
        assert_eq!(parameter_arg(Kind::Float, -3.0), OscArg::Float(-1.0));
    }

    #[test]
    fn encodes_binary_values_like_vrcft() {
        assert_eq!(binary_bits(0.0, 3), (0, false));
        assert_eq!(binary_bits(1.0, 3), (7, false));
        assert_eq!(binary_bits(0.5, 3), (3, false));
        assert_eq!(binary_bits(-0.5, 3), (3, true));
        assert_eq!(binary_bits(2.0, 7), (127, false));
    }

    #[test]
    fn reads_avatar_change_messages() {
        let mut packet = Vec::new();
        push_padded(&mut packet, b"/avatar/change");
        push_padded(&mut packet, b",s");
        push_padded(&mut packet, b"avtr_8b244e19-fcc4-4ec2-b9c2-707c95260077");
        assert_eq!(avatar_change(&packet).as_deref(), Some("avtr_8b244e19-fcc4-4ec2-b9c2-707c95260077"));
        let mut other = Vec::new();
        encode_message("/avatar/parameters/JawOpen", OscArg::Float(0.5), &mut other);
        assert_eq!(avatar_change(&other), None);
        let mut bad = Vec::new();
        push_padded(&mut bad, b"/avatar/change");
        push_padded(&mut bad, b",s");
        push_padded(&mut bad, b"../../etc");
        assert_eq!(avatar_change(&bad), None);
    }

    #[test]
    fn reads_the_worn_avatar_from_the_log() {
        let log = "02:03:51 Debug - [Behaviour] Switching Someone to avatar Other\n02:04:17 Debug - Loading Avatar Data:avtr_8b244e19-fcc4-4ec2-b9c2-707c95260077\n02:05:00 Debug - Switching Friend to avatar X\n02:06:38 Debug - Saving Avatar Data:avtr_28cd96e5-d07b-4386-972e-6da791626258\n";
        assert_eq!(avatar_in_log(log).as_deref(), Some("avtr_28cd96e5-d07b-4386-972e-6da791626258"));
        assert_eq!(avatar_in_log("Switching Someone to avatar Other"), None);
    }

    #[test]
    #[ignore = "reads this PC's VRChat log and configs"]
    fn probe_this_pc() {
        let id = worn_avatar();
        println!("worn: {id:?} -> {:?}", id.as_deref().and_then(find_layout).map(|layout| layout.name));
    }
}
