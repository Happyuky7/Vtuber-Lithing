//! Builds before 1.0.0 used the identifier `com.kyntrum.vtubertracking`. The
//! identifier names the data folders, so without this move an update would
//! start with no profiles, settings, plugins or WebView storage.

use std::path::PathBuf;

const LEGACY_ID: &str = "com.kyntrum.vtubertracking";
const CURRENT_ID: &str = "com.happyuky7.vtuber-lithing";

/// Moves each legacy folder to its new name, once, before any window opens.
/// A folder that already exists under the new name is never touched.
pub fn migrate() {
    for base in data_roots() {
        let legacy = base.join(LEGACY_ID);
        let current = base.join(CURRENT_ID);
        if legacy.is_dir() && !current.exists() {
            if let Err(error) = std::fs::rename(&legacy, &current) {
                eprintln!("Could not move {} to {}: {error}", legacy.display(), current.display());
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn data_roots() -> Vec<PathBuf> {
    // Roaming holds app data and plugins; Local holds the WebView2 profile.
    ["APPDATA", "LOCALAPPDATA"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect()
}

#[cfg(target_os = "linux")]
fn data_roots() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let xdg = |name: &str, fallback: &str| std::env::var_os(name).map(PathBuf::from).or_else(|| home.as_ref().map(|home| home.join(fallback)));
    [xdg("XDG_DATA_HOME", ".local/share"), xdg("XDG_CONFIG_HOME", ".config"), xdg("XDG_CACHE_HOME", ".cache")].into_iter().flatten().collect()
}

// Android installs under a new package are separate apps, and macOS/iOS are
// not shipped, so there is nothing to move there.
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn data_roots() -> Vec<PathBuf> {
    Vec::new()
}
