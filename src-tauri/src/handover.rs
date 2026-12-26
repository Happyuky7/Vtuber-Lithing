//! `handover.json`: this app's settings, avatars list and PNGTuber rigs, for the native app that
//! will replace it (native/docs/HANDOVER.md on its branch). The page builds the text
//! (src/app/handover.ts), without secrets; this writes it where the native app looks.
//!
//! The folder is outside the page's own, so the command takes the text only, never a path, and
//! checks that it is a handover and nothing else.
use serde::Deserialize;
use std::collections::HashMap;
use tauri::{AppHandle, Runtime};

/// Settings are far smaller; a larger text is a mistake.
const MAX_BYTES: usize = 32 * 1024 * 1024;

/// localStorage keys that may be written: the ones the native app reads. The rest of the web
/// view's storage can hold tokens (its secrets, plugins' own data).
const KEYS: [&str; 10] = [
    "vtuber-lite-settings",
    "vtuber-lite-settings-version",
    "vtuber-lite-application-settings",
    "vtuber-lite-avatar-profiles",
    "vtuber-lite-avatar-profiles-version",
    "kyntrum-obs-websocket",
    "vtuber-lite-extensions",
    "kyntrum-throwable-library",
    "kyntrum-collision-limit",
    "kyntrum-stream-integrations",
];
const PNG_RIG_PREFIX: &str = "vtuber-lite-pngtuber:";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Handover {
    app: String,
    kind: String,
    version: u64,
    local_storage: HashMap<String, String>,
}

/// Writes the file. Off the main thread: the page does not wait for the disk. A debug build
/// answers without writing, so that test data never replaces the installed app's file.
#[tauri::command]
pub async fn write_handover<R: Runtime>(app: AppHandle<R>, json: String) -> Result<(), String> {
    check(&json)?;
    #[cfg(desktop)]
    if !cfg!(debug_assertions) {
        use tauri::Manager;
        // %APPDATA%, ~/.config or ~/Library/Application Support: not this app's data folder,
        // which the user can move.
        let folder = app.path().config_dir().map_err(|error| error.to_string())?.join("Vtuber-Lithing").join("native");
        return tauri::async_runtime::spawn_blocking(move || write(&folder, &json)).await.map_err(|error| error.to_string())?;
    }
    let _ = app;
    Ok(())
}

fn check(json: &str) -> Result<(), String> {
    if json.len() > MAX_BYTES {
        return Err("The handover is too large.".into());
    }
    // The parser's own message can quote the text.
    let handover: Handover = serde_json::from_str(json).map_err(|_| "This is not a handover.".to_string())?;
    if handover.app != "Vtuber-Lithing" || handover.kind != "handover" || handover.version != 1 {
        return Err("This is not a handover.".into());
    }
    match handover.local_storage.keys().find(|key| !KEYS.contains(&key.as_str()) && !key.starts_with(PNG_RIG_PREFIX)) {
        Some(key) => Err(format!("{key} does not belong in the handover.")),
        None => Ok(()),
    }
}

/// Writes next to the target, waits for the disk and renames: a reader finds the old file or the
/// new one, never half of one.
#[cfg(any(desktop, test))]
fn write(folder: &std::path::Path, json: &str) -> Result<(), String> {
    use std::io::Write;
    let temporary = folder.join(format!("handover.json.{}.tmp", std::process::id()));
    let result = (|| {
        std::fs::create_dir_all(folder)?;
        let mut file = private_file(&temporary)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, folder.join("handover.json"))
    })();
    result.map_err(|error: std::io::Error| {
        let _ = std::fs::remove_file(&temporary);
        error.to_string()
    })
}

/// The file has names and paths of the user's avatars: only this user reads it (on Windows the
/// folder's own permissions already say so).
#[cfg(any(desktop, test))]
fn private_file(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn handover(storage: serde_json::Value) -> String {
        json!({ "app": "Vtuber-Lithing", "kind": "handover", "version": 1, "appVersion": "1.2.0", "createdAt": "2026-12-24T10:00:00.000Z", "localStorage": storage }).to_string()
    }

    #[test]
    fn writes_the_whole_file_and_replaces_it() {
        let folder = std::env::temp_dir().join(format!("lithing-handover-write-{}", std::process::id())).join("native");
        let _ = std::fs::remove_dir_all(&folder);
        for text in [handover(json!({ "vtuber-lite-settings": "{\"a\":1}" })), handover(json!({}))] {
            write(&folder, &text).unwrap();
            assert_eq!(std::fs::read_to_string(folder.join("handover.json")).unwrap(), text);
        }
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1, "no temporary file stays");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn a_failed_write_keeps_the_old_file_and_says_so() {
        let base = std::env::temp_dir().join(format!("lithing-handover-fail-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        // A folder where the file should go: the rename cannot happen.
        std::fs::create_dir_all(base.join("handover.json").join("in-the-way")).unwrap();
        assert!(write(&base, "{}").is_err());
        assert!(base.join("handover.json").join("in-the-way").is_dir());
        assert_eq!(std::fs::read_dir(&base).unwrap().count(), 1, "no temporary file stays");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn takes_a_handover_with_known_keys_only() {
        assert!(check(&handover(json!({ "vtuber-lite-settings": "{}", "vtuber-lite-pngtuber:abc": "{}" }))).is_ok());
        for key in ["kyntrum-twitch-auth", "kyntrum-youtube-api-key", "kyntrum-obs-websocket-password", "some-plugin:token"] {
            assert!(check(&handover(json!({ key: "secret" }))).is_err(), "{key}");
        }
        assert!(check(&handover(json!({ "vtuber-lite-settings": { "not": "text" } }))).is_err());
        assert!(check(&json!({ "app": "Vtuber-Lithing", "kind": "settings-backup", "version": 1, "localStorage": {} }).to_string()).is_err());
        assert!(!check("{\"app\": secret").unwrap_err().contains("secret"));
    }
}
