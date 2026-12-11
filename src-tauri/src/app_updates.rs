//! Self-update through the project's update server, with two signing keys.
//!
//! The app asks only updater.vtuber-lithing.happyuky7.com for its manifests: latest.json
//! (stable releases) and, for users on the Beta channel, beta.json too (pre-releases such
//! as 1.1.0-beta.1); the installers they name are downloaded from GitHub Releases and
//! installed only when their signature matches.
//!
//! Every release is signed with the **primary** key. The **emergency** key is kept
//! offline and signs only two notices (scripts/updater-keys.mjs):
//! - a **revocation** of the primary key: from then on updates signed with it are
//!   refused and only the emergency key is trusted. Once seen it is remembered in the
//!   data folder, so taking the file down later does not undo it.
//! - a **pause**: updates stop and the user is told why. It is published outside the
//!   update server (website and repository), so it still reaches the app when that
//!   server is taken down on purpose, and tells a security shutdown from an outage.
//! Nobody without the emergency key can forge either notice.
//!
//! Desktop installs through Tauri's updater. Android downloads the APK, checks the same
//! signature and hands it to the system installer, which also refuses an APK that is not
//! signed with the app's own Android key or that is older than the installed one.
//!
//! Only builds made with `pnpm release:build` / `pnpm release:android` (which set
//! VTL_OFFICIAL_BUILD) update themselves. Dev builds, the personal streaming copy and forks
//! built by hand report "unsupported", and the page only announces the new release.
//!
//! Nothing is installed until the user presses **Update now** in the dialog.

#[cfg(any(desktop, target_os = "android"))]
mod trust {
    use base64::Engine;
    use std::time::Duration;
    use tauri::{AppHandle, Runtime};

    /// Public halves of the two keys (Tauri's format: base64 of the minisign .pub file).
    /// They are public on purpose: they can only check signatures, never make them.
    pub const PRIMARY_KEY: &str = include_str!("../updater-keys/primary.pub");
    pub const EMERGENCY_KEY: &str = include_str!("../updater-keys/emergency.pub");

    pub const ENDPOINT: &str = "https://updater.vtuber-lithing.happyuky7.com/latest.json";
    /// Pre-releases, read only on the Beta channel.
    pub const BETA_ENDPOINT: &str = "https://updater.vtuber-lithing.happyuky7.com/beta.json";

    /// The manifest this channel installs from, with its text. Beta reads both and keeps the
    /// newer one, so a beta user still gets the stable release that follows a beta. A missing
    /// beta.json (no beta published) is not an error: stable is used.
    pub fn channel_manifest(beta: bool) -> Option<(&'static str, String)> {
        let stable = fetch_small(ENDPOINT).map(|text| (ENDPOINT, text));
        if !beta {
            return stable;
        }
        let beta = fetch_small(BETA_ENDPOINT).filter(|text| manifest_version(text).is_some()).map(|text| (BETA_ENDPOINT, text));
        pick_channel(stable, beta)
    }

    fn manifest_version(text: &str) -> Option<String> {
        serde_json::from_str::<serde_json::Value>(text).ok()?["version"].as_str().map(str::to_string)
    }

    /// The newer of the stable and beta manifests; either may be missing.
    pub fn pick_channel(stable: Option<(&'static str, String)>, beta: Option<(&'static str, String)>) -> Option<(&'static str, String)> {
        match (stable, beta) {
            (Some(stable), Some(beta)) => {
                let beta_is_newer = newer(&manifest_version(&beta.1).unwrap_or_default(), &manifest_version(&stable.1).unwrap_or_default());
                Some(if beta_is_newer { beta } else { stable })
            }
            (stable, beta) => beta.or(stable),
        }
    }
    /// Where a revocation is published: three hosts, so blocking one or two is not enough.
    const REVOCATION_URLS: [&str; 3] = [
        "https://updater.vtuber-lithing.happyuky7.com/revocation.sig",
        "https://vtuber-lithing.happyuky7.com/updater-revocation.sig",
        "https://raw.githubusercontent.com/Happyuky7/Vtuber-Lithing/master/updater-revocation.sig",
    ];
    /// Where a pause is published: never on the update server, which may be down on purpose.
    const PAUSE_URLS: [&str; 2] = [
        "https://vtuber-lithing.happyuky7.com/updater-paused.sig",
        "https://raw.githubusercontent.com/Happyuky7/Vtuber-Lithing/master/updater-paused.sig",
    ];
    /// What the emergency key signs to pause updates (scripts/updater-keys.mjs pause).
    pub const PAUSE_MESSAGE: &[u8] = b"Vtuber-Lithing: updates paused for security";
    const REVOKED_FILE: &str = "updater-primary-key-revoked";

    pub fn official() -> bool {
        cfg!(not(debug_assertions)) && cfg!(not(feature = "personal")) && option_env!("VTL_OFFICIAL_BUILD").is_some()
    }

    /// Installs updates itself: official builds made with `pnpm release:build --self-update`
    /// (VTL_SELF_UPDATE, signed installers). Other official builds only announce a new version
    /// and send the user to the download page (manual updates).
    pub fn self_update() -> bool {
        official() && option_env!("VTL_SELF_UPDATE").is_some()
    }

    /// The message the emergency key signs to revoke the primary key: the primary public key itself.
    fn revocation_message() -> &'static [u8] {
        PRIMARY_KEY.trim().as_bytes()
    }

    fn decode(text: &str) -> Option<String> {
        base64::engine::general_purpose::STANDARD
            .decode(text.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
    }

    /// True when `signature_file` (a Tauri .sig: base64 of a minisign signature) signs
    /// `message` with `key` (base64 of a minisign .pub file). Accepts the prehashed form
    /// `tauri signer sign` makes for files, as Tauri's updater does.
    pub fn verify_notice(signature_file: &str, key: &str, message: &[u8]) -> bool {
        let (Some(key), Some(signature)) = (decode(key), decode(signature_file)) else { return false };
        let (Ok(key), Ok(signature)) = (minisign_verify::PublicKey::decode(&key), minisign_verify::Signature::decode(&signature)) else {
            return false;
        };
        key.verify(message, &signature, true).is_ok()
    }

    pub fn agent(timeout: Duration) -> ureq::Agent {
        ureq::Agent::config_builder()
            .timeout_global(Some(timeout))
            .user_agent(concat!("Vtuber-Lithing/", env!("CARGO_PKG_VERSION")))
            .build()
            .into()
    }

    pub fn fetch_small(url: &str) -> Option<String> {
        let mut response = agent(Duration::from_secs(6)).get(url).call().ok()?;
        response.body_mut().with_config().limit(64 * 1024).read_to_string().ok()
    }

    /// True when any of `urls` serves a valid emergency-key signature of `message`.
    async fn notice_online(urls: &'static [&'static str], message: &'static [u8]) -> bool {
        tauri::async_runtime::spawn_blocking(move || {
            urls.iter().filter_map(|url| fetch_small(url)).any(|file| verify_notice(&file, EMERGENCY_KEY, message))
        })
        .await
        .unwrap_or(false)
    }

    /// A newer release published for manual installation: `"manual": true` in latest.json, or no
    /// signed installer for `platform` (e.g. built with --manual, or the keys were left out). Such a
    /// release is only announced and the page opens the download page. Returns its version.
    pub fn manual_release(manifest: &str, platform: &str, current: &str) -> Option<String> {
        let manifest: serde_json::Value = serde_json::from_str(manifest).ok()?;
        let version = manifest["version"].as_str()?.to_string();
        let signed = manifest["platforms"].get(platform).and_then(|asset| asset["signature"].as_str()).is_some_and(|sig| !sig.is_empty());
        (newer(&version, current) && (manifest["manual"].as_bool().unwrap_or(false) || !signed)).then_some(version)
    }

    pub async fn paused() -> bool {
        notice_online(&PAUSE_URLS, PAUSE_MESSAGE).await
    }

    /// True when the primary key is revoked: remembered from before, or a valid revocation is online.
    pub async fn primary_revoked<R: Runtime>(app: &AppHandle<R>) -> bool {
        // The marker holds the revoked key itself: a later version that ships a new primary
        // key trusts that one again.
        let marker = crate::app_storage::data_dir(app).ok().map(|dir| dir.join(REVOKED_FILE));
        if marker.as_ref().and_then(|path| std::fs::read_to_string(path).ok()).is_some_and(|text| text.lines().any(|line| line.trim() == PRIMARY_KEY.trim())) {
            return true;
        }
        let revoked = notice_online(&REVOCATION_URLS, revocation_message()).await;
        if revoked {
            if let Some(path) = marker {
                let _ = std::fs::write(path, format!("# Revoked updater key; only the emergency key is trusted for it.\n{}\n", PRIMARY_KEY.trim()));
            }
        }
        revoked
    }

    #[derive(serde::Serialize)]
    pub struct UpdateSummary {
        pub version: String,
        pub notes: String,
        /// "emergency" after the primary key was revoked.
        pub key: &'static str,
        /// The release is older than this build: a beta going back to the latest stable release.
        pub downgrade: bool,
    }

    /// Whether `target` (the channel's release) is offered to a build at `current`, and if it is a
    /// step back. A newer release always is. On the Stable channel a pre-release build is also
    /// offered the latest stable release even when it is older (1.1.1-beta.1 back to 1.1.0), so
    /// leaving the Beta channel really goes back to stable. `None`: up to date.
    pub fn offer(target: &str, current: &str, beta_channel: bool) -> Option<bool> {
        if newer(target, current) {
            Some(false)
        } else if !beta_channel && is_prerelease(current) && !is_prerelease(target) && compare(target, current) != std::cmp::Ordering::Equal {
            Some(true)
        } else {
            None
        }
    }

    pub fn is_prerelease(version: &str) -> bool {
        version.trim().split('+').next().unwrap_or("").contains('-')
    }

    /// Semantic-version order of two releases (`1.1.0` > `1.1.0-beta.10` > `1.1.0-beta.2`);
    /// build metadata after `+` is ignored. Picks a channel's manifest, and Android's update
    /// check; desktop installs through Tauri's updater, which compares the same way.
    pub fn newer(candidate: &str, current: &str) -> bool {
        compare(candidate, current) == std::cmp::Ordering::Greater
    }

    fn compare(a: &str, b: &str) -> std::cmp::Ordering {
        use std::cmp::Ordering;
        let split = |version: &str| -> (Vec<u64>, Option<String>) {
            let version = version.trim().trim_start_matches('v').split('+').next().unwrap_or("");
            let (core, pre) = version.split_once('-').map_or((version, None), |(core, pre)| (core, Some(pre.to_string())));
            (core.split('.').map(|part| part.parse().unwrap_or(0)).collect(), pre)
        };
        let ((a_core, a_pre), (b_core, b_pre)) = (split(a), split(b));
        for index in 0..a_core.len().max(b_core.len()) {
            let order = a_core.get(index).copied().unwrap_or(0).cmp(&b_core.get(index).copied().unwrap_or(0));
            if order != Ordering::Equal {
                return order;
            }
        }
        match (a_pre, b_pre) {
            (None, None) => Ordering::Equal,
            // A release sorts after its own pre-releases.
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(a), Some(b)) => {
                let (a, b): (Vec<&str>, Vec<&str>) = (a.split('.').collect(), b.split('.').collect());
                for index in 0..a.len().max(b.len()) {
                    let order = match (a.get(index), b.get(index)) {
                        (None, _) => Ordering::Less,
                        (_, None) => Ordering::Greater,
                        (Some(x), Some(y)) => match (x.parse::<u64>(), y.parse::<u64>()) {
                            (Ok(x), Ok(y)) => x.cmp(&y),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => x.cmp(y),
                        },
                    };
                    if order != Ordering::Equal {
                        return order;
                    }
                }
                Ordering::Equal
            }
        }
    }
}

#[cfg(desktop)]
mod desktop {
    use super::trust::{self, UpdateSummary, EMERGENCY_KEY, PRIMARY_KEY};
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Manager, Runtime, State};
    use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

    #[derive(Default)]
    pub struct PendingUpdate(Mutex<Option<Update>>);

    fn describe(error: UpdaterError, otherwise: &str) -> String {
        match error {
            UpdaterError::Minisign(_) | UpdaterError::SignedVersionMismatch { .. } | UpdaterError::MissingSignedVersion => {
                format!("verification: {error}")
            }
            other => format!("{otherwise}{other}"),
        }
    }

    /// Errors reach the page as `<code>: <detail>`. Codes: `unsupported` (this build does not
    /// update itself), `paused` (stopped for security by the project), `unreachable` (the
    /// update server did not answer and no pause is published), `verification` (a signature
    /// or version did not match: nothing was installed). `channel` is `beta` to include pre-releases.
    #[tauri::command]
    pub async fn update_check<R: Runtime>(app: AppHandle<R>, pending: State<'_, PendingUpdate>, channel: Option<String>) -> Result<Option<UpdateSummary>, String> {
        if !trust::self_update() {
            return Err("unsupported: this build does not update itself".into());
        }
        // Checked first and outside the update server, so a pause works even while it is down.
        if trust::paused().await {
            return Err("paused: updates are paused for security by the Vtuber-Lithing project".into());
        }
        let revoked = trust::primary_revoked(&app).await;
        // Tauri's platform keys in latest.json: windows-x86_64, linux-x86_64.
        let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        let current = app.package_info().version.to_string();
        let beta = channel.as_deref() == Some("beta");
        let (endpoint, text) = tauri::async_runtime::spawn_blocking(move || trust::channel_manifest(beta))
            .await
            .ok()
            .flatten()
            .ok_or("unreachable: the update server did not answer")?;
        if let Some(version) = trust::manual_release(&text, &platform, &current) {
            return Err(format!("manual: {version} is installed from the download page"));
        }
        let key = if revoked { EMERGENCY_KEY } else { PRIMARY_KEY };
        let updater = app
            .updater_builder()
            // Tauri's default only takes newer releases; a beta on the Stable channel may go back.
            .version_comparator(move |current, remote| trust::offer(&remote.version.to_string(), &current.to_string(), beta).is_some())
            .pubkey(key.trim())
            .endpoints(vec![endpoint.parse().map_err(|error| format!("unsupported: {error}"))?])
            .map_err(|error| format!("unsupported: {error}"))?
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|error| format!("unsupported: {error}"))?;
        let update = updater.check().await.map_err(|error| describe(error, "unreachable: "))?;
        let summary = update.as_ref().map(|update| UpdateSummary {
            version: update.version.clone(),
            notes: update.body.clone().unwrap_or_default(),
            key: if revoked { "emergency" } else { "primary" },
            downgrade: trust::offer(&update.version, &current, beta) == Some(true),
        });
        *pending.0.lock().map_err(|error| error.to_string())? = update;
        Ok(summary)
    }

    /// Downloads the update found by `update_check`, checks its signature (the updater refuses
    /// it otherwise), installs it and restarts. Progress goes out as `update-progress` (percent).
    #[tauri::command]
    pub async fn update_install<R: Runtime>(app: AppHandle<R>, pending: State<'_, PendingUpdate>) -> Result<(), String> {
        let update = pending.0.lock().map_err(|error| error.to_string())?.take().ok_or("No update to install.")?;
        let mut received = 0usize;
        let events = app.clone();
        update
            .download_and_install(
                move |chunk, total| {
                    received += chunk;
                    if let Some(total) = total.filter(|total| *total > 0) {
                        let _ = events.emit("update-progress", (received as u64 * 100 / total).min(100));
                    }
                },
                || {},
            )
            .await
            .map_err(|error| describe(error, ""))?;
        // On Windows the installer has already closed the app; elsewhere start the new version.
        app.restart();
    }

    pub fn manage<R: Runtime>(app: &AppHandle<R>) {
        app.manage(PendingUpdate::default());
    }
}

#[cfg(desktop)]
pub use desktop::*;

/// Android: the same checks, then the APK goes to the system installer (AppUpdatePlugin.kt).
#[cfg(target_os = "android")]
mod android {
    use super::trust::{self, UpdateSummary, EMERGENCY_KEY, PRIMARY_KEY};
    use std::io::{Read, Write};
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Emitter, Manager, State, Wry};

    /// The platform key in latest.json (scripts/collect-release.mjs).
    const PLATFORM: &str = "android-aarch64";
    /// Downloads larger than this are refused (the APK is about 60 MB).
    const MAX_APK_BYTES: u64 = 400 * 1024 * 1024;

    struct Candidate {
        url: String,
        signature: String,
        key: &'static str,
    }

    #[derive(Default)]
    pub struct PendingUpdate(Mutex<Option<Candidate>>);

    pub struct Installer(PluginHandle<Wry>);

    #[derive(serde::Deserialize)]
    struct Manifest {
        version: String,
        #[serde(default)]
        notes: String,
        #[serde(default)]
        platforms: std::collections::HashMap<String, Asset>,
    }

    #[derive(serde::Deserialize)]
    struct Asset {
        url: String,
        signature: String,
    }

    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::<Wry>::new("app-update")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.happyuky7.vtuber_lithing", "AppUpdatePlugin")?;
                app.manage(Installer(handle));
                app.manage(PendingUpdate::default());
                Ok(())
            })
            .build()
    }

    #[tauri::command]
    pub async fn update_check(app: AppHandle<Wry>, pending: State<'_, PendingUpdate>, channel: Option<String>) -> Result<Option<UpdateSummary>, String> {
        if !trust::self_update() {
            return Err("unsupported: this build does not update itself".into());
        }
        if trust::paused().await {
            return Err("paused: updates are paused for security by the Vtuber-Lithing project".into());
        }
        let revoked = trust::primary_revoked(&app).await;
        let beta = channel.as_deref() == Some("beta");
        let (_, manifest) = tauri::async_runtime::spawn_blocking(move || trust::channel_manifest(beta))
            .await
            .ok()
            .flatten()
            .ok_or("unreachable: the update server did not answer")?;
        if let Some(version) = trust::manual_release(&manifest, PLATFORM, env!("CARGO_PKG_VERSION")) {
            *pending.0.lock().map_err(|error| error.to_string())? = None;
            return Err(format!("manual: {version} is installed from the download page"));
        }
        let manifest: Manifest = serde_json::from_str(&manifest).map_err(|error| format!("unreachable: {error}"))?;
        let asset = manifest.platforms.get(PLATFORM);
        let offer = trust::offer(&manifest.version, env!("CARGO_PKG_VERSION"), beta);
        if offer.is_none() || asset.is_none() {
            *pending.0.lock().map_err(|error| error.to_string())? = None;
            return Ok(None);
        }
        // Android refuses an APK with a lower version code over an installed app: going back to
        // stable from a beta needs an uninstall, so it is only explained, never attempted.
        if offer == Some(true) {
            *pending.0.lock().map_err(|error| error.to_string())? = None;
            return Err(format!("downgrade: {} needs the app uninstalled first on Android", manifest.version));
        }
        let asset = asset.unwrap();
        let key = if revoked { "emergency" } else { "primary" };
        *pending.0.lock().map_err(|error| error.to_string())? = Some(Candidate { url: asset.url.clone(), signature: asset.signature.clone(), key });
        Ok(Some(UpdateSummary { version: manifest.version, notes: manifest.notes, key, downgrade: false }))
    }

    /// Downloads the APK into the cache, checks its signature, then opens the system installer.
    /// `permission` means Android first needs "Install unknown apps" for Vtuber-Lithing: the
    /// settings page has been opened, and pressing Update now again continues.
    #[tauri::command]
    pub async fn update_install(app: AppHandle<Wry>, pending: State<'_, PendingUpdate>) -> Result<(), String> {
        let candidate = pending.0.lock().map_err(|error| error.to_string())?.take().ok_or("No update to install.")?;
        let folder = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("updates");
        let events = app.clone();
        let url = candidate.url.clone();
        let path = tauri::async_runtime::spawn_blocking(move || -> Result<std::path::PathBuf, String> {
            let _ = std::fs::remove_dir_all(&folder);
            std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
            let mut response = trust::agent(Duration::from_secs(600)).get(&url).call().map_err(|error| format!("unreachable: {error}"))?;
            let total = response.body().content_length().unwrap_or(0);
            let mut reader = response.body_mut().with_config().limit(MAX_APK_BYTES).reader();
            let path = folder.join("update.apk");
            let mut file = std::fs::File::create(&path).map_err(|error| error.to_string())?;
            let (mut buffer, mut received, mut last) = (vec![0u8; 256 * 1024], 0u64, u64::MAX);
            loop {
                let read = reader.read(&mut buffer).map_err(|error| format!("unreachable: {error}"))?;
                if read == 0 {
                    break;
                }
                file.write_all(&buffer[..read]).map_err(|error| error.to_string())?;
                received += read as u64;
                if total > 0 {
                    let percent = (received * 100 / total).min(100);
                    if percent != last {
                        last = percent;
                        let _ = events.emit("update-progress", percent);
                    }
                }
            }
            Ok(path)
        })
        .await
        .map_err(|error| error.to_string())??;

        let key = if candidate.key == "emergency" { EMERGENCY_KEY } else { PRIMARY_KEY };
        let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
        if !trust::verify_notice(&candidate.signature, key, &bytes) {
            let _ = std::fs::remove_file(&path);
            return Err("verification: the downloaded APK is not signed by Vtuber-Lithing".into());
        }
        drop(bytes);
        let installer = app.state::<Installer>();
        let handle = installer.0.clone();
        let path_text = path.to_string_lossy().into_owned();
        // Kotlin runs on the main thread; never block it from an async task.
        tauri::async_runtime::spawn_blocking(move || handle.run_mobile_plugin::<serde_json::Value>("installApk", serde_json::json!({ "path": path_text })))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| {
                let text = error.to_string();
                if text.contains("permission") { format!("permission: {text}") } else { text }
            })?;
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub use android::*;

#[cfg(all(mobile, not(target_os = "android")))]
#[tauri::command]
pub async fn update_check() -> Result<Option<()>, String> {
    Err("unsupported: updates come from the store or the download page".into())
}

#[cfg(all(mobile, not(target_os = "android")))]
#[tauri::command]
pub async fn update_install() -> Result<(), String> {
    Err("unsupported".into())
}

#[cfg(all(test, desktop))]
mod tests {
    use super::trust::{newer, offer, pick_channel, verify_notice, PAUSE_MESSAGE};

    #[test]
    fn a_notice_needs_a_real_signature() {
        // Garbage and empty files never count as a revocation or a pause.
        assert!(!verify_notice("", "", b"x"));
        assert!(!verify_notice("bm90IGEgc2lnbmF0dXJl", "bm90IGEga2V5", b"x"));
    }

    /// A throwaway key pair made only for this test (its private half was deleted).
    const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDREOTNGQUFENjBCNjI2MzkKUldRNUpyWmdyZnFUVFptd1NRRi9FZWE4djcxaXZwNHJaWUVjZHEvaTlCbmxJbW90NEQ4UmJIcHoK";
    const TEST_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRNUpyWmdyZnFUVFRvSWwvTEg2aDBWWGVmNjVjNWdiTHkwN21Xa3N0cWlTR003NDJYbSs3dnh4YnhPeTNIVW5VMmpuYlc5dzRRN1RiYzNuMmJUZDJIRG55Vy9MRS9KWUF3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk1MzIyNTcwCWZpbGU6bXNnLnR4dAo5MkJHQkxidXE5L21ZVUgzblZSOHptcG02MTMrbE15K0pMMmlvVnJPRjdrZGRJYU4vWG9rc3NIcFhvdEhHUURrWDdtVnVaMTNnUUhmbmtHSUtHWlBEdz09Cg==";

    #[test]
    fn a_valid_notice_is_accepted_only_for_its_message() {
        assert!(verify_notice(TEST_SIGNATURE, TEST_KEY, b"revocation-test-message"));
        assert!(!verify_notice(TEST_SIGNATURE, TEST_KEY, b"another key"));
        assert!(!verify_notice(TEST_SIGNATURE, TEST_KEY, PAUSE_MESSAGE));
    }

    #[test]
    fn manual_releases_are_detected() {
        use super::trust::manual_release;
        let signed = r#"{"version":"1.0.1","platforms":{"windows-x86_64":{"signature":"abc","url":"u"}}}"#;
        assert_eq!(manual_release(signed, "windows-x86_64", "1.0.0"), None);
        assert_eq!(manual_release(signed, "linux-x86_64", "1.0.0").as_deref(), Some("1.0.1"));
        let forced = r#"{"version":"1.0.1","manual":true,"platforms":{"windows-x86_64":{"signature":"abc","url":"u"}}}"#;
        assert_eq!(manual_release(forced, "windows-x86_64", "1.0.0").as_deref(), Some("1.0.1"));
        let unsigned = r#"{"version":"1.0.1","notes":"","platforms":{}}"#;
        assert_eq!(manual_release(unsigned, "windows-x86_64", "1.0.0").as_deref(), Some("1.0.1"));
        assert_eq!(manual_release(unsigned, "windows-x86_64", "1.0.1"), None);
    }

    #[test]
    fn versions_compare_as_releases() {
        assert!(newer("1.0.1", "1.0.0"));
        assert!(newer("1.10.0", "1.9.9"));
        assert!(newer("v2.0.0", "1.99.0"));
        assert!(!newer("1.0.0", "1.0.0"));
        assert!(!newer("0.9.9", "1.0.0"));
    }

    #[test]
    fn pre_releases_compare_as_semver() {
        assert!(newer("1.1.0", "1.1.0-beta.2"));
        assert!(newer("1.1.0-beta.10", "1.1.0-beta.2"));
        assert!(newer("1.1.0-beta.1", "1.0.0"));
        assert!(newer("1.1.0-rc.1", "1.1.0-beta.3"));
        assert!(!newer("1.1.0-beta.1", "1.1.0"));
        assert!(!newer("1.0.0+build.5", "1.0.0"));
    }

    #[test]
    fn a_beta_on_the_stable_channel_goes_back_to_stable() {
        // Stable channel, on a beta: the latest stable is offered even when older.
        assert_eq!(offer("1.1.0", "1.1.1-beta.1", false), Some(true));
        // ...and the stable release that follows it as a normal update.
        assert_eq!(offer("1.1.1", "1.1.1-beta.1", false), Some(false));
        // Beta channel: never a step back.
        assert_eq!(offer("1.1.0", "1.1.1-beta.1", true), None);
        assert_eq!(offer("1.1.1-beta.2", "1.1.1-beta.1", true), Some(false));
        // A stable build never goes back.
        assert_eq!(offer("1.0.0", "1.1.0", false), None);
        assert_eq!(offer("1.1.0", "1.1.0", false), None);
    }

    #[test]
    fn beta_channel_keeps_the_newer_manifest() {
        let manifest = |url: &'static str, version: &str| Some((url, format!(r#"{{"version":"{version}"}}"#)));
        let pick = |stable, beta| pick_channel(stable, beta).map(|(url, _)| url);
        assert_eq!(pick(manifest("stable", "1.0.0"), manifest("beta", "1.1.0-beta.1")), Some("beta"));
        // The stable release that follows a beta reaches beta users too.
        assert_eq!(pick(manifest("stable", "1.1.0"), manifest("beta", "1.1.0-beta.3")), Some("stable"));
        assert_eq!(pick(manifest("stable", "1.0.0"), None), Some("stable"));
        assert_eq!(pick(None, manifest("beta", "1.1.0-beta.1")), Some("beta"));
    }
}
