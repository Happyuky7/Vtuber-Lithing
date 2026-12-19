//! Who is using the camera: asked only when opening the camera failed because it is busy, and
//! from the Camera assistant's "Who is using my camera?" button. Read-only and local: it never
//! stops a process and nothing leaves the computer.
//!
//! - Windows records camera use per app for the privacy settings ("currently in use") under
//!   `HKCU\...\CapabilityAccessManager\ConsentStore\webcam` (and HKLM): a subkey per packaged
//!   app and, under `NonPackaged`, one per program path with `#` for `\`. `LastUsedTimeStart`
//!   and `LastUsedTimeStop` are FILETIMEs; a stop of 0 (or older than the start) means in use.
//!   A program that crashed leaves its stop at 0, so desktop programs only count while a
//!   process with that file name runs.
//! - Linux: processes with a `/dev/video*` open, from `/proc/<pid>/fd` (only the user's own
//!   processes can be read, which covers the apps they started). This app and its children
//!   (the web view's processes) are left out.
//! - Other systems (Android shows its own indicator; macOS is not built): `supported: false`.

use serde::Serialize;

/// The kind of app, which picks the advice the interface shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CameraUserKind {
    /// OBS Studio: a Video Capture Device source.
    Obs,
    /// Other streaming software with camera sources (Streamlabs, XSplit...).
    Streaming,
    /// Video calls and chat (Zoom, Teams, Discord, Skype, Webex...).
    Call,
    /// A web browser: a tab (Google Meet, a web call...).
    Browser,
    /// VTuber trackers (VTube Studio, VSeeFace, Warudo, Animaze...).
    Vtuber,
    /// Camera effects and phone-as-webcam apps that hold the real camera and offer their own.
    Effects,
    /// An app built on a web view (WebView2): often the new Teams or another chat app.
    Webview,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraUser {
    /// A friendly name ("OBS Studio") or the program's file name.
    pub name: String,
    /// The program's file name or package name, as the system reports it.
    pub process: String,
    pub pid: Option<u32>,
    pub kind: CameraUserKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraUsers {
    /// Whether this system can say which app uses the camera.
    pub supported: bool,
    pub users: Vec<CameraUser>,
}

/// Friendly names: (lower-case file name or package prefix, name, kind).
const KNOWN: &[(&str, &str, CameraUserKind)] = {
    use CameraUserKind::*;
    &[
        ("obs64", "OBS Studio", Obs),
        ("obs32", "OBS Studio", Obs),
        ("obs", "OBS Studio", Obs),
        ("streamlabs obs", "Streamlabs Desktop", Streaming),
        ("streamlabs desktop", "Streamlabs Desktop", Streaming),
        ("streamlabs", "Streamlabs Desktop", Streaming),
        ("xsplit.core", "XSplit", Streaming),
        ("xsplit.broadcaster", "XSplit Broadcaster", Streaming),
        ("xsplit", "XSplit", Streaming),
        ("prismlivestudio", "PRISM Live Studio", Streaming),
        ("meld", "Meld Studio", Streaming),
        ("zoom", "Zoom", Call),
        ("zoom.us", "Zoom", Call),
        ("zoomworkplace", "Zoom", Call),
        ("ms-teams", "Microsoft Teams", Call),
        ("msteams", "Microsoft Teams", Call),
        ("teams", "Microsoft Teams", Call),
        ("discord", "Discord", Call),
        ("discordptb", "Discord", Call),
        ("discordcanary", "Discord", Call),
        ("skype", "Skype", Call),
        ("skypeapp", "Skype", Call),
        ("lync", "Skype for Business", Call),
        ("webex", "Webex", Call),
        ("ciscowebexstart", "Webex", Call),
        ("atmgr", "Webex", Call),
        ("ptoneclk", "Webex", Call),
        ("slack", "Slack", Call),
        ("whatsapp", "WhatsApp", Call),
        ("telegram", "Telegram", Call),
        ("signal", "Signal", Call),
        ("signal-desktop", "Signal", Call),
        ("chrome", "Google Chrome", Browser),
        ("google-chrome", "Google Chrome", Browser),
        ("chromium", "Chromium", Browser),
        ("chromium-browser", "Chromium", Browser),
        ("msedge", "Microsoft Edge", Browser),
        ("microsoft-edge", "Microsoft Edge", Browser),
        ("firefox", "Firefox", Browser),
        ("firefox-esr", "Firefox", Browser),
        ("opera", "Opera", Browser),
        ("opera_gx", "Opera GX", Browser),
        ("brave", "Brave", Browser),
        ("vivaldi", "Vivaldi", Browser),
        ("librewolf", "LibreWolf", Browser),
        ("vtube studio", "VTube Studio", Vtuber),
        ("vtubestudio", "VTube Studio", Vtuber),
        ("vseeface", "VSeeFace", Vtuber),
        ("facetrackernoqt", "VSeeFace (OpenSeeFace tracker)", Vtuber),
        ("facetracker", "OpenSeeFace tracker", Vtuber),
        ("warudo", "Warudo", Vtuber),
        ("animaze", "Animaze", Vtuber),
        ("facerig", "FaceRig", Vtuber),
        ("vnyan", "VNyan", Vtuber),
        ("3tene", "3tene", Vtuber),
        ("vmagicmirror", "VMagicMirror", Vtuber),
        ("luppet", "Luppet", Vtuber),
        ("webcam motion capture", "Webcam Motion Capture", Vtuber),
        ("nvidia broadcast", "NVIDIA Broadcast", Effects),
        ("nvidiabroadcast", "NVIDIA Broadcast", Effects),
        ("nvidia broadcast ui", "NVIDIA Broadcast", Effects),
        ("rtx voice", "NVIDIA Broadcast", Effects),
        ("camo", "Camo", Effects),
        ("camo studio", "Camo", Effects),
        ("reincubate.camo", "Camo", Effects),
        ("camera hub", "Elgato Camera Hub", Effects),
        ("camerahub", "Elgato Camera Hub", Effects),
        ("lghub", "Logitech G HUB", Effects),
        ("logi tune", "Logi Tune", Effects),
        ("logitune", "Logi Tune", Effects),
        ("logioptionsplus", "Logi Options+", Effects),
        ("snap camera", "Snap Camera", Effects),
        ("xsplit.vcam", "XSplit VCam", Effects),
        ("droidcam", "DroidCam", Effects),
        ("iriun webcam", "Iriun Webcam", Effects),
        ("iriunwebcam", "Iriun Webcam", Effects),
        ("epoccam", "EpocCam", Effects),
        ("windowscamera", "Camera (Windows)", Other),
        ("microsoft.windowscamera", "Camera (Windows)", Other),
        ("cheese", "Cheese", Other),
        ("snapshot", "Snapshot (GNOME camera)", Other),
        ("guvcview", "guvcview", Other),
        ("kamoso", "Kamoso", Other),
        ("msedgewebview2", "An app built on Microsoft Edge WebView2", Webview),
        ("webkitwebprocess", "An app built on WebKitGTK", Webview),
        ("pipewire", "PipeWire (an app using the camera through it, often a browser)", Other),
        ("wireplumber", "PipeWire (an app using the camera through it, often a browser)", Other),
    ]
};

/// The friendly name and kind of a program, from its file name, path or package name.
pub fn describe(process: &str) -> (String, CameraUserKind) {
    let file = process.rsplit(['\\', '/', '#']).next().unwrap_or(process);
    let lower = file.to_ascii_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    if let Some((_, name, kind)) = KNOWN.iter().find(|(key, _, _)| *key == stem) {
        return ((*name).to_string(), *kind);
    }
    // Packaged apps: "Microsoft.WindowsCamera_8wekyb3d8bbwe", "MSTeams_8wekyb3d8bbwe".
    let package = stem.split('_').next().unwrap_or(stem);
    let package_tail = package.rsplit('.').next().unwrap_or(package);
    for candidate in [package, package_tail] {
        if let Some((_, name, kind)) = KNOWN.iter().find(|(key, _, _)| *key == candidate) {
            return ((*name).to_string(), *kind);
        }
    }
    (file.to_string(), CameraUserKind::Other)
}

/// One app's record in the camera consent store: in use now when it started and has not stopped
/// since (a stop of 0, or one older than the start).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn in_use_now(start: Option<u64>, stop: Option<u64>) -> bool {
    match start {
        Some(start) if start != 0 => match stop {
            None | Some(0) => true,
            Some(stop) => start > stop,
        },
        _ => false,
    }
}

/// A `NonPackaged` subkey name ("C:#Program Files#obs-studio#bin#64bit#obs64.exe") as a path.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn non_packaged_path(key: &str) -> String {
    key.replace('#', "\\")
}

/// The program's file name in a path with either separator.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn file_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

/// A consent-store entry, already read: the subkey name, whether it is a desktop program, and its times.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone)]
pub struct ConsentEntry {
    pub key: String,
    pub non_packaged: bool,
    pub start: Option<u64>,
    pub stop: Option<u64>,
}

/// Looks a lower-case file name up among the running processes: `Some(pid)` when it runs
/// (`Some(None)`: runs, pid unknown), `None` when it does not.
pub type RunningLookup<'a> = &'a dyn Fn(&str) -> Option<Option<u32>>;

/// The apps using the camera now, from the consent store's entries. `own_exe` (this app) is left
/// out; `running` decides whether a desktop program still runs and gives its pid (`None`: not
/// known, every entry counts).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn users_from_consent(entries: &[ConsentEntry], own_exe: Option<&str>, running: Option<RunningLookup>) -> Vec<CameraUser> {
    let own = own_exe.map(|path| file_name(path).to_ascii_lowercase());
    let mut users: Vec<CameraUser> = Vec::new();
    for entry in entries {
        if !in_use_now(entry.start, entry.stop) {
            continue;
        }
        let (process, pid) = if entry.non_packaged {
            let path = non_packaged_path(&entry.key);
            let file = file_name(&path).to_string();
            if own.as_deref() == Some(file.to_ascii_lowercase().as_str()) {
                continue;
            }
            let pid = match running {
                Some(running) => match running(&file.to_ascii_lowercase()) {
                    Some(pid) => pid,
                    // Stopped without the system noting it (it crashed): not using the camera.
                    None => continue,
                },
                None => None,
            };
            (file, pid)
        } else {
            (entry.key.clone(), None)
        };
        if users.iter().any(|user| user.process.eq_ignore_ascii_case(&process)) {
            continue;
        }
        let (name, kind) = describe(&process);
        users.push(CameraUser { name, process, pid, kind });
    }
    users
}

/// Whether an `fd` link's target is a camera device (`/dev/video0`; not `/dev/video-foo` or a deleted node).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn is_video_device(target: &str) -> bool {
    target
        .strip_prefix("/dev/video")
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_digit()))
}

/// The parent pid in a `/proc/<pid>/stat` line ("12 (name with) spaces) S 1 ...").
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parent_pid(stat: &str) -> Option<u32> {
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(1)?.parse().ok()
}

/// Every process using a camera, as the system reports it.
#[tauri::command]
pub async fn camera_users() -> CameraUsers {
    tauri::async_runtime::spawn_blocking(read_camera_users)
        .await
        .unwrap_or(CameraUsers { supported: false, users: Vec::new() })
}

#[cfg(windows)]
fn read_camera_users() -> CameraUsers {
    let entries = windows_store::consent_entries();
    let processes = windows_store::running_processes();
    let own = std::env::current_exe().ok().map(|path| path.to_string_lossy().into_owned());
    let running = |file: &str| processes.as_ref().map_or(Some(None), |list| list.iter().find(|(name, _)| name == file).map(|(_, pid)| Some(*pid)));
    let users = users_from_consent(&entries, own.as_deref(), Some(&running));
    CameraUsers { supported: true, users }
}

#[cfg(target_os = "linux")]
fn read_camera_users() -> CameraUsers {
    let own = std::process::id();
    let mut users: Vec<CameraUser> = Vec::new();
    let Ok(dir) = std::fs::read_dir("/proc") else { return CameraUsers { supported: false, users } };
    let ours = |mut pid: u32| {
        // This app and the processes it started (the web view's own) are this app.
        for _ in 0..16 {
            if pid == own { return true; }
            if pid <= 1 { return false; }
            match std::fs::read_to_string(format!("/proc/{pid}/stat")).ok().as_deref().and_then(parent_pid) {
                Some(parent) => pid = parent,
                None => return false,
            }
        }
        false
    };
    for entry in dir.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|name| name.parse::<u32>().ok()) else { continue };
        let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else { continue };
        let holds = fds.flatten().any(|fd| std::fs::read_link(fd.path()).ok().is_some_and(|target| is_video_device(&target.to_string_lossy())));
        if !holds || ours(pid) {
            continue;
        }
        let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).unwrap_or_default().trim().to_string();
        // comm is cut at 15 bytes; the executable's name is the full one when it can be read.
        let process = std::fs::read_link(format!("/proc/{pid}/exe"))
            .ok()
            .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()))
            .filter(|name| !name.is_empty())
            .unwrap_or(comm);
        if process.is_empty() || users.iter().any(|user| user.process == process) {
            continue;
        }
        let (name, kind) = describe(&process);
        users.push(CameraUser { name, process, pid: Some(pid), kind });
    }
    CameraUsers { supported: true, users }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn read_camera_users() -> CameraUsers {
    CameraUsers { supported: false, users: Vec::new() }
}

#[cfg(windows)]
mod windows_store {
    use super::ConsentEntry;
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_SUCCESS, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS},
            Registry::{RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, REG_QWORD},
        },
    };

    const STORE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam";

    fn wide(text: &str) -> Vec<u16> {
        OsStr::new(text).encode_wide().chain(Some(0)).collect()
    }

    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe { RegCloseKey(self.0) };
        }
    }

    fn open(root: HKEY, path: &str) -> Option<Key> {
        let mut key: HKEY = ptr::null_mut();
        let status = unsafe { RegOpenKeyExW(root, wide(path).as_ptr(), 0, KEY_READ, &mut key) };
        (status == ERROR_SUCCESS).then_some(Key(key))
    }

    fn subkeys(key: &Key) -> Vec<String> {
        let mut names = Vec::new();
        let mut buffer = vec![0u16; 1024];
        for index in 0.. {
            let mut length = buffer.len() as u32;
            let status = unsafe { RegEnumKeyExW(key.0, index, buffer.as_mut_ptr(), &mut length, ptr::null(), ptr::null_mut(), ptr::null_mut(), ptr::null_mut()) };
            if status != ERROR_SUCCESS {
                break;
            }
            names.push(String::from_utf16_lossy(&buffer[..length as usize]));
        }
        names
    }

    fn qword(key: &Key, name: &str) -> Option<u64> {
        let mut kind = 0u32;
        let mut value = 0u64;
        let mut size = std::mem::size_of::<u64>() as u32;
        let status = unsafe { RegQueryValueExW(key.0, wide(name).as_ptr(), ptr::null(), &mut kind, (&mut value as *mut u64).cast(), &mut size) };
        (status == ERROR_SUCCESS && kind == REG_QWORD && size == 8).then_some(value)
    }

    pub fn consent_entries() -> Vec<ConsentEntry> {
        let mut entries = Vec::new();
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            for (path, non_packaged) in [(STORE.to_string(), false), (format!(r"{STORE}\NonPackaged"), true)] {
                let Some(parent) = open(root, &path) else { continue };
                for name in subkeys(&parent) {
                    // The NonPackaged folder itself sits among the packaged apps.
                    if !non_packaged && name.eq_ignore_ascii_case("NonPackaged") {
                        continue;
                    }
                    let Some(app) = open(root, &format!(r"{path}\{name}")) else { continue };
                    entries.push(ConsentEntry { start: qword(&app, "LastUsedTimeStart"), stop: qword(&app, "LastUsedTimeStop"), key: name, non_packaged });
                }
            }
        }
        entries
    }

    /// Running processes as (lower-case file name, pid); `None` when the list could not be read.
    pub fn running_processes() -> Option<Vec<(String, u32)>> {
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
                return None;
            }
            let mut list = Vec::new();
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                let length = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                list.push((String::from_utf16_lossy(&entry.szExeFile[..length]).to_ascii_lowercase(), entry.th32ProcessID));
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
            Some(list)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(key: &str, non_packaged: bool, start: Option<u64>, stop: Option<u64>) -> ConsentEntry {
        ConsentEntry { key: key.into(), non_packaged, start, stop }
    }

    #[test]
    fn in_use_when_started_and_not_stopped() {
        assert!(in_use_now(Some(133_000_000_000_000_000), Some(0)));
        assert!(in_use_now(Some(133_000_000_000_000_000), None));
        assert!(in_use_now(Some(133_000_000_000_000_500), Some(133_000_000_000_000_000)));
        assert!(!in_use_now(Some(133_000_000_000_000_000), Some(133_000_000_000_000_500)));
        assert!(!in_use_now(Some(0), Some(0)));
        assert!(!in_use_now(None, Some(0)));
        assert!(!in_use_now(None, None));
    }

    #[test]
    fn non_packaged_keys_become_paths() {
        let path = non_packaged_path("C:#Program Files#obs-studio#bin#64bit#obs64.exe");
        assert_eq!(path, r"C:\Program Files\obs-studio\bin\64bit\obs64.exe");
        assert_eq!(file_name(&path), "obs64.exe");
        assert_eq!(file_name("/usr/bin/obs"), "obs");
    }

    #[test]
    fn friendly_names() {
        assert_eq!(describe("obs64.exe"), ("OBS Studio".into(), CameraUserKind::Obs));
        assert_eq!(describe(r"C:\Users\x\AppData\Roaming\Zoom\bin\Zoom.exe"), ("Zoom".into(), CameraUserKind::Call));
        assert_eq!(describe("ms-teams.exe"), ("Microsoft Teams".into(), CameraUserKind::Call));
        assert_eq!(describe("MSTeams_8wekyb3d8bbwe"), ("Microsoft Teams".into(), CameraUserKind::Call));
        assert_eq!(describe("Microsoft.WindowsCamera_8wekyb3d8bbwe"), ("Camera (Windows)".into(), CameraUserKind::Other));
        assert_eq!(describe("chrome.exe").1, CameraUserKind::Browser);
        assert_eq!(describe("firefox").1, CameraUserKind::Browser);
        assert_eq!(describe("msedge.exe").0, "Microsoft Edge");
        assert_eq!(describe("Discord.exe").1, CameraUserKind::Call);
        assert_eq!(describe("VTube Studio.exe"), ("VTube Studio".into(), CameraUserKind::Vtuber));
        assert_eq!(describe("VSeeFace.exe").1, CameraUserKind::Vtuber);
        assert_eq!(describe("Warudo.exe").1, CameraUserKind::Vtuber);
        assert_eq!(describe("Animaze.exe").1, CameraUserKind::Vtuber);
        assert_eq!(describe("NVIDIA Broadcast.exe"), ("NVIDIA Broadcast".into(), CameraUserKind::Effects));
        assert_eq!(describe("Camo.exe").1, CameraUserKind::Effects);
        assert_eq!(describe("XSplit.Core.exe").1, CameraUserKind::Streaming);
        assert_eq!(describe("Streamlabs OBS.exe"), ("Streamlabs Desktop".into(), CameraUserKind::Streaming));
        assert_eq!(describe("Skype.exe").1, CameraUserKind::Call);
        assert_eq!(describe("CiscoWebexStart.exe").0, "Webex");
        assert_eq!(describe("msedgewebview2.exe").1, CameraUserKind::Webview);
        // Unknown programs keep their file name.
        assert_eq!(describe(r"D:\Tools\SomeRecorder.exe"), ("SomeRecorder.exe".into(), CameraUserKind::Other));
    }

    #[test]
    fn consent_store_users() {
        let entries = [
            entry("C:#Program Files#obs-studio#bin#64bit#obs64.exe", true, Some(200), Some(0)),
            entry("C:#Program Files#Zoom#bin#Zoom.exe", true, Some(100), Some(150)),
            entry("C:#Apps#Crashed.exe", true, Some(100), Some(0)),
            entry("C:#Program Files#Vtuber-Lithing#vtuber-lithing.exe", true, Some(300), Some(0)),
            entry("MSTeams_8wekyb3d8bbwe", false, Some(400), Some(0)),
            entry("Microsoft.WindowsCamera_8wekyb3d8bbwe", false, Some(10), Some(20)),
        ];
        let running = |file: &str| match file {
            "obs64.exe" => Some(Some(42)),
            "zoom.exe" => Some(Some(7)),
            "vtuber-lithing.exe" => Some(Some(1)),
            _ => None,
        };
        let users = users_from_consent(&entries, Some(r"C:\Program Files\Vtuber-Lithing\vtuber-lithing.exe"), Some(&running));
        assert_eq!(users.len(), 2, "{users:?}");
        assert_eq!(users[0], CameraUser { name: "OBS Studio".into(), process: "obs64.exe".into(), pid: Some(42), kind: CameraUserKind::Obs });
        assert_eq!(users[1].name, "Microsoft Teams");
        assert_eq!(users[1].pid, None);
        // Without a process list every open record counts (the crashed one too).
        assert_eq!(users_from_consent(&entries, None, None).len(), 4);
    }

    #[test]
    fn proc_fd_targets() {
        assert!(is_video_device("/dev/video0"));
        assert!(is_video_device("/dev/video12"));
        assert!(!is_video_device("/dev/video"));
        assert!(!is_video_device("/dev/video0 (deleted)"));
        assert!(!is_video_device("/dev/videofoo"));
        assert!(!is_video_device("/dev/snd/pcmC0D0c"));
        assert!(!is_video_device("socket:[12345]"));
    }

    #[test]
    fn proc_stat_parent() {
        assert_eq!(parent_pid("1234 (obs) S 1000 1234 1234 0 -1"), Some(1000));
        assert_eq!(parent_pid("99 (Web Content (x)) R 42 99"), Some(42));
        assert_eq!(parent_pid("garbage"), None);
    }

    /// Reads this machine's consent store once to check the parser against the real shape:
    /// `cargo test camera_users -- --ignored --nocapture`.
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn probe_consent_store() {
        let entries = windows_store::consent_entries();
        let packaged = entries.iter().filter(|entry| !entry.non_packaged).count();
        let with_times = entries.iter().filter(|entry| entry.start.is_some() && entry.stop.is_some()).count();
        println!("entries: {} ({} packaged, {} with both times)", entries.len(), packaged, with_times);
        println!("running processes readable: {}", windows_store::running_processes().is_some());
        let users = read_camera_users();
        println!("in use now: {} app(s), kinds {:?}", users.users.len(), users.users.iter().map(|user| user.kind).collect::<Vec<_>>());
    }
}
