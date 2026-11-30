use serde::{Deserialize, Serialize};
#[cfg(target_os = "windows")]
use std::process::Command;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use zip::ZipArchive;
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareDevice {
    name: String,
    device_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    installation_dir: String,
    data_dir: String,
    extensions_dir: String,
    storage: crate::app_storage::StorageStatus,
}

const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 100 * 1024 * 1024;

fn valid_profile_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

#[tauri::command]
pub async fn save_avatar_profile_json(
    app: tauri::AppHandle,
    id: String,
    profile: serde_json::Value,
) -> Result<(), String> {
    if !valid_profile_id(&id) {
        return Err("Invalid avatar profile id.".into());
    }
    let directory = crate::app_storage::data_dir(&app)?
        .join("avatar-profiles");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let json = serde_json::to_string_pretty(&profile).map_err(|error| error.to_string())?;
    fs::write(directory.join(format!("{id}.json")), &json).map_err(|error| error.to_string())?;
    crate::public_storage::mirror_text(&app, &format!("Profiles/{id}.json"), &json);
    Ok(())
}

/// Writes an exported avatar settings file to a path the user picked in the save dialog.
#[tauri::command]
pub async fn write_settings_file(app: tauri::AppHandle, path: String, contents: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    // The app's own folders hold files only the backend may write (the allowlist of files the
    // asset protocol serves, the storage locations); a page cannot put a .json there.
    if crate::app_storage::is_protected(&app, &target) {
        return Err("Settings cannot be exported into the app's own folders.".into());
    }
    let is_json = target
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"));
    if !is_json {
        return Err("Settings can only be exported as a .json file.".into());
    }
    if contents.len() > 16 * 1024 * 1024 {
        return Err("Settings file is too large.".into());
    }
    fs::write(&target, contents).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn delete_avatar_profile_json(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if !valid_profile_id(&id) {
        return Err("Invalid avatar profile id.".into());
    }
    let path = crate::app_storage::data_dir(&app)?
        .join("avatar-profiles")
        .join(format!("{id}.json"));
    if path.exists() {
        fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    crate::public_storage::mirror_delete(&app, &format!("Profiles/{id}.json"));
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionManifest {
    id: String,
    name: String,
    version: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    capabilities: Vec<String>,
    #[serde(default = "default_extension_type", rename = "type")]
    extension_type: String,
    #[serde(default = "default_extension_entry")]
    entry: String,
    #[serde(default)]
    dependencies: Vec<String>,
    #[serde(default)]
    locales: Option<String>,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    install_path: Option<String>,
    #[serde(default)]
    bundled: bool,
    /// Runtime contract version the extension was built against (`SDK_VERSION`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sdk_version: Option<String>,
    /// Hostnames beyond the local network that `api.network` may reach once the user approves them.
    #[serde(default)]
    network: Vec<String>,
    /// Consent the host shows before the first activation; checked in detail by the frontend.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    consent: Option<serde_json::Value>,
}

fn default_extension_type() -> String {
    "plugin".into()
}
fn default_extension_entry() -> String {
    "index.js".into()
}

const KNOWN_CAPABILITIES: &[&str] = &[
    "tracking",
    "controls",
    "avatar-loader",
    "integration",
    "expressions",
    "network",
    "hotkeys",
    "overlay",
];
/// Largest ZIP accepted through `install_extension_zip_data` (Android file picker).
const MAX_ZIP_BYTES: usize = 100 * 1024 * 1024;

#[tauri::command]
pub async fn install_extension_zip(
    app: tauri::AppHandle,
    zip_path: String,
) -> Result<ExtensionManifest, String> {
    let source = PathBuf::from(&zip_path);
    if source
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("zip"))
        != Some(true)
    {
        return Err("The extension must be a .zip file.".into());
    }
    let file =
        fs::File::open(&source).map_err(|error| format!("Could not open the ZIP: {error}"))?;
    install_archive(&app, file)
}

/// Same as `install_extension_zip`, for a ZIP whose bytes arrive as the raw
/// request body. Android's file picker hands the WebView a `content://` file
/// with no filesystem path, so the frontend reads it and sends the bytes.
#[tauri::command]
pub async fn install_extension_zip_data(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<ExtensionManifest, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the ZIP bytes as the request body.".into());
    };
    if bytes.len() > MAX_ZIP_BYTES {
        return Err("The ZIP exceeds 100 MB.".into());
    }
    install_archive(&app, std::io::Cursor::new(bytes.clone()))
}

fn install_archive<R: Read + std::io::Seek>(
    app: &tauri::AppHandle,
    reader: R,
) -> Result<ExtensionManifest, String> {
    let mut archive = ZipArchive::new(reader).map_err(|error| format!("Invalid ZIP: {error}"))?;
    let manifest_index = (0..archive.len())
        .find(|index| {
            archive
                .by_index(*index)
                .ok()
                .and_then(|entry| {
                    entry
                        .enclosed_name()
                        .map(|path| path.file_name() == Some(std::ffi::OsStr::new("manifest.json")))
                })
                .unwrap_or(false)
        })
        .ok_or_else(|| "The ZIP does not contain manifest.json.".to_string())?;

    let mut manifest_text = String::new();
    {
        let mut entry = archive
            .by_index(manifest_index)
            .map_err(|error| error.to_string())?;
        if entry.size() > MAX_MANIFEST_BYTES {
            return Err("manifest.json exceeds 1 MB.".into());
        }
        entry
            .read_to_string(&mut manifest_text)
            .map_err(|error| format!("Could not read manifest.json: {error}"))?;
    }
    let mut manifest: ExtensionManifest = serde_json::from_str(&manifest_text)
        .map_err(|error| format!("Invalid manifest: {error}"))?;
    if manifest.id.is_empty()
        || !manifest.id.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
    {
        return Err(
            "The id may only contain letters, numbers, dots, dashes, and underscores.".into(),
        );
    }
    if manifest.name.trim().is_empty() || manifest.version.trim().is_empty() {
        return Err("The manifest requires name and version.".into());
    }
    if manifest.extension_type != "plugin" {
        return Err("External ZIP files must declare type: plugin.".into());
    }
    if manifest.entry.is_empty()
        || manifest.entry.starts_with('/')
        || manifest.entry.contains("..")
        || !manifest.entry.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-' | '/')
        })
        || !(manifest.entry.ends_with(".js") || manifest.entry.ends_with(".mjs"))
    {
        return Err("entry must be a safe relative JavaScript path.".into());
    }
    if !manifest.dependencies.iter().all(|dependency| {
        !dependency.is_empty()
            && dependency.chars().all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
            })
    }) {
        return Err("The manifest contains an invalid dependency.".into());
    }
    if let Some(locales) = &manifest.locales {
        if locales.is_empty()
            || locales.starts_with('/')
            || locales.contains("..")
            || !locales.chars().all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-' | '/')
            })
        {
            return Err("locales must be a safe relative directory.".into());
        }
    } else {
        return Err("Extensions must declare their locales directory.".into());
    }
    if archive.by_name(&manifest.entry).is_err() {
        return Err(format!(
            "The ZIP does not contain the declared entry: {}",
            manifest.entry
        ));
    }
    let english_locale = format!(
        "{}/en.json",
        manifest
            .locales
            .as_deref()
            .unwrap_or("locales")
            .trim_end_matches('/')
    );
    if archive.by_name(&english_locale).is_err() {
        return Err(format!(
            "The ZIP must include the English fallback: {english_locale}"
        ));
    }
    if !manifest
        .capabilities
        .iter()
        .all(|capability| KNOWN_CAPABILITIES.contains(&capability.as_str()))
    {
        return Err("The manifest contains an unknown capability.".into());
    }
    if let Some(pattern) = manifest
        .network
        .iter()
        .find(|pattern| !crate::extension_net::valid_host_pattern(pattern))
    {
        return Err(format!("Invalid network host in the manifest: {pattern}"));
    }

    let extensions_root = crate::public_storage::extensions_dir(app)?;
    let target = extensions_root.join(&manifest.id);
    fs::create_dir_all(&extensions_root).map_err(|error| error.to_string())?;
    if target.exists() {
        fs::remove_dir_all(&target)
            .map_err(|error| format!("Could not replace the previous version: {error}"))?;
    }
    fs::create_dir_all(&target).map_err(|error| error.to_string())?;

    let mut extracted_bytes = 0_u64;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        let Some(relative) = entry.enclosed_name().map(|path| path.to_owned()) else {
            continue;
        };
        extracted_bytes = extracted_bytes.saturating_add(entry.size());
        if extracted_bytes > MAX_EXTRACTED_BYTES {
            let _ = fs::remove_dir_all(&target);
            return Err("The extracted extension exceeds 100 MB.".into());
        }
        let output = target.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&output).map_err(|error| error.to_string())?;
        } else {
            if let Some(parent) = output.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let mut destination = fs::File::create(&output).map_err(|error| error.to_string())?;
            std::io::copy(&mut entry, &mut destination).map_err(|error| error.to_string())?;
        }
    }
    manifest.enabled = false;
    manifest.bundled = false;
    manifest.install_path = Some(target.to_string_lossy().into_owned());
    Ok(manifest)
}

#[tauri::command]
pub async fn remove_extension_files(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if id.is_empty()
        || !id.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
    {
        return Err("Invalid extension id.".into());
    }
    let target = crate::public_storage::extensions_dir(&app)?.join(id);
    if target.exists() {
        fs::remove_dir_all(target).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_app_paths(app: tauri::AppHandle) -> Result<AppPaths, String> {
    let data_dir = crate::app_storage::data_dir(&app)?;
    let installation_dir = std::env::current_exe()
        .map_err(|error| error.to_string())?
        .parent()
        .map(PathBuf::from)
        .ok_or_else(|| "The application installation directory is unavailable.".to_string())?;
    // The folder may only now be known (Android asks Kotlin for it).
    crate::file_library::allow_extensions_dir(&app);
    Ok(AppPaths {
        installation_dir: installation_dir.to_string_lossy().into_owned(),
        extensions_dir: crate::public_storage::extensions_dir(&app)?.to_string_lossy().into_owned(),
        data_dir: data_dir.to_string_lossy().into_owned(),
        storage: crate::app_storage::status(),
    })
}

/// Opens one of the app's own folders (Settings → Storage) in the system file manager. Only these
/// three, named by kind: the page cannot open any other path.
#[tauri::command]
pub async fn open_app_folder(app: tauri::AppHandle, kind: String) -> Result<(), String> {
    let folder = match kind.as_str() {
        "installation" => std::env::current_exe().map_err(|error| error.to_string())?.parent().map(PathBuf::from).ok_or("unavailable")?,
        "data" => crate::app_storage::data_dir(&app)?,
        "extensions" => crate::public_storage::extensions_dir(&app)?,
        _ => return Err("Unknown folder.".into()),
    };
    #[cfg(desktop)]
    return tauri_plugin_opener::open_path(folder, None::<&str>).map_err(|error| error.to_string());
    #[cfg(not(desktop))]
    {
        let _ = folder;
        Err("unsupported".into())
    }
}

/// Runs on a worker thread: a sync command would run on the main thread, and a cold PowerShell
/// start takes seconds on slower machines, freezing the window during the first-run tutorial.
#[tauri::command]
pub async fn list_hardware_devices() -> Vec<HardwareDevice> {
    tauri::async_runtime::spawn_blocking(hardware_devices)
        .await
        .unwrap_or_default()
}

fn hardware_devices() -> Vec<HardwareDevice> {
    #[cfg(target_os = "windows")]
    {
        // The probe is shared with the hardware survey and kept for the run (hardware_survey.rs).
        let probe = crate::hardware_survey::probe();
        let mut devices = Vec::new();
        if !probe.cpu.is_empty() {
            devices.push(HardwareDevice {
                name: probe.cpu,
                device_type: "cpu".into(),
            });
        }
        for name in probe.gpus {
            let integrated = crate::hardware_survey::gpu_integrated(&name);
            devices.push(HardwareDevice {
                name,
                device_type: if integrated {
                    "integratedGpu"
                } else {
                    "dedicatedGpu"
                }
                .into(),
            });
        }
        return devices;
    }
    #[cfg(not(target_os = "windows"))]
    Vec::new()
}

#[cfg(target_os = "windows")]
pub(crate) fn powershell_lines(script: &str) -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevExtension {
    path: String,
    manifest: serde_json::Value,
    /// Newest modification time of the entry and locale folders, so the app can reload on rebuilds.
    stamp: u64,
}

/// Unpacked extensions loaded straight from their project folder: the ones listed in
/// `VTUBER_LITHING_DEV_EXTENSIONS` (folders separated like PATH), while an extension is being
/// developed, and every folder in this checkout's git-ignored `personal/extensions` (the owner's
/// own tweaks, kept out of the app everyone gets). Debug builds and the `personal` feature
/// (`pnpm tauri streaming`) only, so an installed release reads neither.
#[tauri::command]
pub fn dev_extensions(app: tauri::AppHandle) -> Vec<DevExtension> {
    if !cfg!(any(debug_assertions, feature = "personal")) {
        return Vec::new();
    }
    let mut roots: Vec<PathBuf> = std::env::var_os("VTUBER_LITHING_DEV_EXTENSIONS")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    roots.extend(personal_extension_folders());
    roots
        .into_iter()
        .filter_map(|root| {
            let text = fs::read_to_string(root.join("manifest.json")).ok()?;
            let manifest: serde_json::Value = serde_json::from_str(&text).ok()?;
            let entry = manifest.get("entry").and_then(|value| value.as_str()).unwrap_or("index.js");
            let locales = manifest.get("locales").and_then(|value| value.as_str()).unwrap_or("locales");
            let entry_dir = root.join(entry).parent().map(Path::to_path_buf).unwrap_or_else(|| root.clone());
            let stamp = newest_modification(&entry_dir).max(newest_modification(&root.join(locales)));
            // The page loads these through the asset protocol; the folders are chosen here, in Rust.
            let _ = tauri::Manager::asset_protocol_scope(&app).allow_directory(&root, true);
            Some(DevExtension {
                path: root.to_string_lossy().into_owned(),
                manifest,
                stamp,
            })
        })
        .collect()
}

/// The folders in `personal/extensions` next to this checkout's `src-tauri`, each one an
/// unpacked extension. The path is fixed at compile time and only compiled into debug builds
/// and the `personal` feature; a missing folder is simply no extensions.
#[cfg(any(debug_assertions, feature = "personal"))]
fn personal_extension_folders() -> Vec<PathBuf> {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("personal").join("extensions");
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut folders: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.join("manifest.json").is_file())
        .collect();
    folders.sort();
    folders
}

#[cfg(not(any(debug_assertions, feature = "personal")))]
fn personal_extension_folders() -> Vec<PathBuf> {
    Vec::new()
}

fn newest_modification(path: &Path) -> u64 {
    let Ok(metadata) = fs::metadata(path) else {
        return 0;
    };
    let own = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    if !metadata.is_dir() {
        return own;
    }
    fs::read_dir(path)
        .map(|entries| entries.flatten().map(|entry| newest_modification(&entry.path())).max().unwrap_or(0))
        .unwrap_or(0)
        .max(own)
}
