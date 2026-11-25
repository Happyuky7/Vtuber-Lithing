//! User-visible storage on Android.
//!
//! Everything the WebView keeps (localStorage, IndexedDB) and `app_data_dir()` live under
//! `/data/data/<package>`, which a phone owner cannot open without root. This module mirrors
//! app data into `Documents/Vtuber-Lithing` and saves recordings into
//! `Documents/Vtuber-Lithing/Recordings`, so everything sits in one folder any file manager can reach.
//!
//! Files arrive in base64 chunks: on Android the IPC bridge serialises binary payloads as JSON
//! number arrays, which is far too heavy for videos. Chunks are appended to a temporary file in
//! the app cache and only copied to the public folder when complete, so a half-written file never
//! shows up there.
//!
//! On desktop every command reports that public storage is unavailable, and the frontend keeps
//! its existing behaviour.

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Manager, Runtime,
};

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const FOLDER_NAME: &str = "Vtuber-Lithing";
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPaths {
    pub data_dir: String,
    pub recordings_dir: String,
}

struct PendingWrite {
    temp: PathBuf,
    file: fs::File,
    target: PathBuf,
    written: u64,
}

pub struct PublicStorage {
    /// Resolved lazily: asking Kotlin during setup or from a sync command would block the Android main thread.
    paths: Mutex<Option<Option<(PathBuf, PathBuf)>>>,
    cache_dir: PathBuf,
    writes: Mutex<HashMap<u32, PendingWrite>>,
    next_id: AtomicU32,
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<tauri::Wry>,
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeDirs {
    documents: String,
}

impl PublicStorage {
    fn paths(&self) -> Option<(PathBuf, PathBuf)> {
        let mut paths = self.paths.lock().ok()?;
        if paths.is_none() {
            #[cfg(target_os = "android")]
            let resolved = self
                .handle
                .run_mobile_plugin::<NativeDirs>("publicDirs", serde_json::json!({}))
                .ok()
                .map(|dirs| {
                    let data = PathBuf::from(dirs.documents).join(FOLDER_NAME);
                    let recordings = data.join("Recordings");
                    (data, recordings)
                });
            #[cfg(not(target_os = "android"))]
            let resolved = None;
            *paths = Some(resolved);
        }
        paths.clone().flatten()
    }

    fn root(&self, area: &str) -> Result<PathBuf, String> {
        let (data, recordings) = self
            .paths()
            .ok_or_else(|| "Public storage is only available on Android.".to_string())?;
        match area {
            "data" => Ok(data),
            "recordings" => Ok(recordings),
            _ => Err("Unknown storage area.".into()),
        }
    }

    fn resolve(&self, area: &str, relative_path: &str) -> Result<PathBuf, String> {
        let segments: Vec<&str> = relative_path.split('/').collect();
        let valid = !relative_path.is_empty()
            && relative_path.len() <= 240
            && segments.iter().all(|segment| {
                !segment.is_empty()
                    && *segment != "."
                    && *segment != ".."
                    && segment.chars().all(|character| {
                        character.is_alphanumeric() || matches!(character, ' ' | '.' | '_' | '-' | '(' | ')')
                    })
            });
        if !valid {
            return Err("Invalid file name.".into());
        }
        Ok(self.root(area)?.join(relative_path))
    }

    /// Makes a finished file visible to the gallery and to MTP right away.
    #[allow(unused_variables)]
    fn scan(&self, path: &Path) {
        #[cfg(target_os = "android")]
        {
            let _ = self.handle.run_mobile_plugin::<serde_json::Value>(
                "scanFile",
                serde_json::json!({ "path": path.to_string_lossy(), "mime": mime_for(path) }),
            );
        }
    }

    fn place(&self, temp: &Path, target: &Path) -> Result<(), String> {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        // The cache and shared storage are different filesystems, so rename would fail.
        fs::copy(temp, target).map_err(|error| error.to_string())?;
        let _ = fs::remove_file(temp);
        self.scan(target);
        Ok(())
    }
}

pub fn init() -> TauriPlugin<tauri::Wry> {
    Builder::<tauri::Wry>::new("public-storage")
        .setup(|app, _api| {
            let cache_dir = app.path().app_cache_dir()?.join("public-writes");
            let _ = fs::remove_dir_all(&cache_dir);
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("com.happyuky7.vtuber_lithing", "PublicStoragePlugin")?;
            app.manage(PublicStorage {
                paths: Mutex::new(None),
                cache_dir,
                writes: Mutex::new(HashMap::new()),
                next_id: AtomicU32::new(1),
                #[cfg(target_os = "android")]
                handle,
            });
            Ok(())
        })
        .build()
}

fn storage<R: Runtime>(app: &AppHandle<R>) -> Result<tauri::State<'_, PublicStorage>, String> {
    app.try_state::<PublicStorage>().ok_or_else(|| "Public storage is not initialised.".to_string())
}

/// Mirrors a small text file (profiles) when public storage exists. Failures are ignored on purpose:
/// the internal copy remains the source of truth. Call it from async commands only.
pub fn mirror_text<R: Runtime>(app: &AppHandle<R>, relative_path: &str, contents: &str) {
    if let Ok(state) = storage(app) {
        if let Ok(target) = state.resolve("data", relative_path) {
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::write(&target, contents).is_ok() {
                state.scan(&target);
            }
        }
    }
}

pub fn mirror_delete<R: Runtime>(app: &AppHandle<R>, relative_path: &str) {
    if let Ok(state) = storage(app) {
        if let Ok(target) = state.resolve("data", relative_path) {
            if fs::remove_file(&target).is_ok() {
                state.scan(&target);
            }
        }
    }
}

/// Where installed extensions live. On Android that is `Documents/Vtuber-Lithing/Extensions`, and
/// anything left in the old internal folder is moved there once; elsewhere it is the folder
/// `app_storage` resolves.
/// Resolving the public folder asks Kotlin, so call this from async commands only.
pub fn extensions_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let internal = crate::app_storage::extensions_dir(app)?;
    let Some(public) = storage(app).ok().and_then(|state| state.paths()).map(|(data, _)| data.join("Extensions")) else {
        return Ok(internal);
    };
    if internal.is_dir() {
        if copy_tree(&internal, &public).is_ok() {
            let _ = fs::remove_dir_all(&internal);
        }
    }
    // Created up front so the folder is there to find before the first install.
    let _ = fs::create_dir_all(&public);
    Ok(public)
}

fn copy_tree(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::create_dir_all(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let destination = target.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &destination)?;
        } else {
            fs::copy(entry.path(), destination)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn public_storage_paths(app: AppHandle) -> Option<PublicPaths> {
    let state = storage(&app).ok()?;
    let (data, recordings) = state.paths()?;
    Some(PublicPaths {
        data_dir: data.to_string_lossy().into_owned(),
        recordings_dir: recordings.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn public_write_begin(app: AppHandle, area: String, relative_path: String) -> Result<u32, String> {
    let state = storage(&app)?;
    let target = state.resolve(&area, &relative_path)?;
    fs::create_dir_all(&state.cache_dir).map_err(|error| error.to_string())?;
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let temp = state.cache_dir.join(format!("{id}.part"));
    let file = fs::File::create(&temp).map_err(|error| error.to_string())?;
    state
        .writes
        .lock()
        .map_err(|_| "Storage lock poisoned.".to_string())?
        .insert(id, PendingWrite { temp, file, target, written: 0 });
    Ok(id)
}

#[tauri::command]
pub async fn public_write_chunk(app: AppHandle, id: u32, data: String) -> Result<(), String> {
    let state = storage(&app)?;
    let bytes = STANDARD.decode(data.as_bytes()).map_err(|error| error.to_string())?;
    let mut writes = state.writes.lock().map_err(|_| "Storage lock poisoned.".to_string())?;
    let pending = writes.get_mut(&id).ok_or_else(|| "Unknown write.".to_string())?;
    pending.written += bytes.len() as u64;
    if pending.written > MAX_FILE_BYTES {
        return Err("File too large.".into());
    }
    pending.file.write_all(&bytes).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn public_write_finish(app: AppHandle, id: u32) -> Result<String, String> {
    let state = storage(&app)?;
    let pending = state
        .writes
        .lock()
        .map_err(|_| "Storage lock poisoned.".to_string())?
        .remove(&id)
        .ok_or_else(|| "Unknown write.".to_string())?;
    let PendingWrite { temp, mut file, target, .. } = pending;
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    let result = state.place(&temp, &target);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map(|_| target.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn public_write_abort(app: AppHandle, id: u32) {
    if let Ok(state) = storage(&app) {
        if let Some(pending) = state.writes.lock().ok().and_then(|mut writes| writes.remove(&id)) {
            drop(pending.file);
            let _ = fs::remove_file(pending.temp);
        }
    }
}

#[tauri::command]
pub async fn public_write_text(app: AppHandle, area: String, relative_path: String, contents: String) -> Result<String, String> {
    let state = storage(&app)?;
    let target = state.resolve(&area, &relative_path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(&target, contents).map_err(|error| error.to_string())?;
    state.scan(&target);
    Ok(target.to_string_lossy().into_owned())
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("json") => "application/json",
        Some("txt") => "text/plain",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "application/octet-stream",
    }
}
