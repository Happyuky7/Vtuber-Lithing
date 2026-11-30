//! Files the user picks for avatars, accessories, props and backgrounds, and what the asset
//! protocol may serve.
//!
//! The asset protocol scope used to be `**`: any code in the page, plugins included, could read
//! any file on disk. Now it covers the app's own folders, and a picked file only becomes
//! readable through a native dialog the user answers here, in Rust, where page code cannot
//! answer it for them:
//!
//! - [`pick_user_file`] opens the native file dialog itself. By default the picked file is
//!   copied into `<data>/library/<kind>/<id>/<name>` and the page gets a `library://` path
//!   (it survives moving the data folder). With copying off, the original path is written to
//!   `<data>/allowed-files.json` and allowed again at every start.
//! - [`confirm_file_access`] shows a native confirmation listing paths saved before this
//!   existed, so profiles that point elsewhere keep working once the user says yes.
//! - [`library_remove`] deletes library items, and only inside the library folder.
//!
//! Only this module writes the manifest and the allowlist.
//!
//! Android picks files in the web view and keeps them in IndexedDB; there only the scope part runs.
#![cfg_attr(not(desktop), allow(dead_code, unused_imports, unused_variables))]

use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const LIBRARY: &str = "library";
const MANIFEST: &str = "manifest.json";
const ALLOWLIST: &str = "allowed-files.json";
pub const SCHEME: &str = "library://";
/// Paths one confirmation may list: the dialog has to show every one of them.
const MAX_CONFIRM_PATHS: usize = 40;
const MAX_ALLOWLIST: usize = 2000;

/// One native dialog at a time: a plugin cannot queue up dialogs behind the user's back.
static DIALOG: Mutex<()> = Mutex::new(());
/// Manifest and allowlist writes.
static FILES: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Avatar,
    Model,
    Image,
    Background,
    /// VRM Animation clips (`.vrma`) played on the avatar.
    Animation,
}

impl Kind {
    const ALL: [Kind; 5] = [Kind::Avatar, Kind::Model, Kind::Image, Kind::Background, Kind::Animation];

    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "avatar" => Kind::Avatar,
            "model" => Kind::Model,
            "image" => Kind::Image,
            "background" => Kind::Background,
            "animation" => Kind::Animation,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Kind::Avatar => "avatar",
            Kind::Model => "model",
            Kind::Image => "image",
            Kind::Background => "background",
            Kind::Animation => "animation",
        }
    }

    fn folder(self) -> &'static str {
        match self {
            Kind::Avatar => "avatars",
            Kind::Model => "models",
            Kind::Image => "images",
            Kind::Background => "backgrounds",
            Kind::Animation => "animations",
        }
    }

    fn from_folder(folder: &str) -> Option<Self> {
        Kind::ALL.into_iter().find(|kind| kind.folder() == folder)
    }

    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Kind::Avatar => &["vrm"],
            Kind::Model => &["glb", "gltf"],
            Kind::Image => &["png", "webp", "jpg", "jpeg", "gif"],
            Kind::Background => &["png", "jpg", "jpeg", "webp"],
            Kind::Animation => &["vrma"],
        }
    }
}

/// Whether a file could be any of the kinds (the only files a confirmation can allow).
fn known_extension(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|extension| extension.to_str()) else { return false };
    let extension = extension.to_ascii_lowercase();
    Kind::ALL.iter().any(|kind| kind.extensions().contains(&extension.as_str()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub id: String,
    pub kind: String,
    pub name: String,
    /// Relative to the library folder: `<kind folder>/<id>/<name>`.
    pub file: String,
    pub original_path: String,
    pub size: u64,
    /// Milliseconds since the epoch.
    pub imported_at: u64,
    /// The source's modification time when it was copied, to reuse a copy of the same file.
    #[serde(default)]
    pub source_modified: u64,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Manifest {
    pub version: u32,
    pub items: Vec<LibraryItem>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Allowlist {
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    /// `library://…` for a copy, the file's own path otherwise.
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub path: String,
    pub original_path: String,
    pub size: u64,
    pub imported_at: u64,
    pub missing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryListing {
    pub root: String,
    pub items: Vec<LibraryEntry>,
    pub total_bytes: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportProgress {
    name: String,
    done: u64,
    total: u64,
}

// ---------------------------------------------------------------------------------------------
// Folders and files

pub fn library_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(crate::app_storage::data_dir(app)?.join(LIBRARY))
}

fn allowlist_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(crate::app_storage::data_dir(app)?.join(ALLOWLIST))
}

pub fn read_manifest(library: &Path) -> Manifest {
    fs::read_to_string(library.join(MANIFEST)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

pub fn write_manifest(library: &Path, manifest: &Manifest) -> Result<(), String> {
    fs::create_dir_all(library).map_err(|error| error.to_string())?;
    write_json(&library.join(MANIFEST), manifest)
}

pub fn read_allowlist(file: &Path) -> Allowlist {
    fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn write_allowlist(file: &Path, allowlist: &Allowlist) -> Result<(), String> {
    write_json(file, allowlist)
}

/// Writes next to the target and renames, so a crash never leaves half a file.
fn write_json<T: Serialize>(target: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    let temp = target.with_extension("json.tmp");
    fs::write(&temp, json).map_err(|error| error.to_string())?;
    fs::rename(&temp, target).map_err(|error| {
        let _ = fs::remove_file(&temp);
        error.to_string()
    })
}

// ---------------------------------------------------------------------------------------------
// Path checks

/// `candidate` resolved (symlinks, `..`), when it is strictly inside `root` and is not itself a
/// link. Both have to exist.
pub fn inside(root: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let root = dunce_canonicalize(root)?;
    let metadata = fs::symlink_metadata(candidate).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() {
        return Err("Links are not followed.".into());
    }
    let resolved = dunce_canonicalize(candidate)?;
    if resolved == root || !resolved.starts_with(&root) {
        return Err("That path is outside the library.".into());
    }
    Ok(resolved)
}

/// `fs::canonicalize` without the `\\?\` prefix Windows adds, so paths compare and display plainly.
fn dunce_canonicalize(path: &Path) -> Result<PathBuf, String> {
    let resolved = fs::canonicalize(path).map_err(|error| format!("{}: {error}", path.display()))?;
    #[cfg(windows)]
    {
        let text = resolved.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return Ok(PathBuf::from(rest));
            }
        }
    }
    Ok(resolved)
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|character| character.is_ascii_alphanumeric() || character == '-')
}

/// A file name safe on every system, keeping the extension; `fallback` when nothing is left.
pub fn safe_file_name(name: &str, fallback: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|character| !character.is_control())
        .map(|character| if matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { character })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).trim_start_matches('.');
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    if trimmed.chars().count() <= 100 {
        return trimmed.to_string();
    }
    // Keep the extension when shortening.
    let path = Path::new(trimmed);
    let extension = path.extension().and_then(|extension| extension.to_str()).filter(|extension| extension.len() <= 10).unwrap_or("");
    let stem: String = trimmed.chars().take(100 - extension.len() - 1).collect();
    if extension.is_empty() { stem } else { format!("{stem}.{extension}") }
}

/// The file a `library://<kind folder>/<id>/<name>` path names, when every part is one this
/// module could have written and the file is really inside the library.
pub fn resolve_virtual(library: &Path, path: &str) -> Option<PathBuf> {
    let relative = path.strip_prefix(SCHEME)?;
    let file = relative_file(relative)?;
    inside(library, &library.join(file)).ok()
}

/// Checks a manifest-style relative path (`<kind folder>/<id>/<name>`) without touching the disk.
fn relative_file(relative: &str) -> Option<PathBuf> {
    let mut parts = relative.split('/');
    let (folder, id, name) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || Kind::from_folder(folder).is_none() || !valid_id(id) || name != safe_file_name(name, "") || name.is_empty() {
        return None;
    }
    let path = PathBuf::from(folder).join(id).join(name);
    path.components().all(|component| matches!(component, Component::Normal(_))).then_some(path)
}

/// Comparable form of a path the page sent: separators and, on Windows, case.
fn normalized(path: &str) -> String {
    let text = path.replace('\\', "/");
    if cfg!(windows) { text.to_lowercase() } else { text }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or(0)
}

fn modified_ms(metadata: &fs::Metadata) -> u64 {
    metadata.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map(|time| time.as_millis() as u64).unwrap_or(0)
}

fn new_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    format!("{:x}-{:x}-{:x}", nanos, std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed))
}

// ---------------------------------------------------------------------------------------------
// Library operations (no Tauri types, so they can be tested)

/// Copies `source` into the library, or answers the copy already made of the same file.
pub fn import_copy(library: &Path, kind: Kind, source: &Path, mut progress: impl FnMut(u64, u64)) -> Result<LibraryItem, String> {
    let metadata = fs::metadata(source).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("That is not a file.".into());
    }
    let original = source.to_string_lossy().into_owned();
    let (size, modified) = (metadata.len(), modified_ms(&metadata));
    {
        let _lock = FILES.lock().map_err(|_| "The library is busy.".to_string())?;
        let manifest = read_manifest(library);
        if let Some(existing) = manifest.items.iter().find(|item| {
            item.kind == kind.name() && normalized(&item.original_path) == normalized(&original) && item.size == size && item.source_modified == modified
        }) {
            if relative_file(&existing.file).is_some_and(|file| library.join(file).is_file()) {
                return Ok(existing.clone());
            }
        }
    }

    let fallback = format!("file.{}", kind.extensions()[0]);
    let name = safe_file_name(&source.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default(), &fallback);
    let id = new_id();
    let folder = library.join(kind.folder()).join(&id);
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let target = folder.join(&name);
    let partial = folder.join(format!("{name}.part"));
    if let Err(error) = copy_with_progress(source, &partial, size, &mut progress).and_then(|()| fs::rename(&partial, &target).map_err(|error| error.to_string())) {
        let _ = fs::remove_dir_all(&folder);
        return Err(error);
    }
    let item = LibraryItem {
        id,
        kind: kind.name().into(),
        file: format!("{}/{}/{}", kind.folder(), folder.file_name().unwrap().to_string_lossy(), name),
        name,
        original_path: original,
        size,
        imported_at: now_ms(),
        source_modified: modified,
    };
    let _lock = FILES.lock().map_err(|_| "The library is busy.".to_string())?;
    let mut manifest = read_manifest(library);
    manifest.version = 1;
    manifest.items.push(item.clone());
    if let Err(error) = write_manifest(library, &manifest) {
        let _ = fs::remove_dir_all(&folder);
        return Err(error);
    }
    Ok(item)
}

fn copy_with_progress(source: &Path, target: &Path, total: u64, progress: &mut impl FnMut(u64, u64)) -> Result<(), String> {
    let mut input = fs::File::open(source).map_err(|error| error.to_string())?;
    let mut output = fs::File::create(target).map_err(|error| error.to_string())?;
    let mut buffer = vec![0u8; 1024 * 1024];
    let (mut done, mut last) = (0u64, Instant::now());
    progress(0, total);
    loop {
        let read = input.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        output.write_all(&buffer[..read]).map_err(|error| error.to_string())?;
        done += read as u64;
        if last.elapsed().as_millis() >= 150 {
            progress(done, total);
            last = Instant::now();
        }
    }
    output.sync_all().map_err(|error| error.to_string())?;
    progress(done, total);
    Ok(())
}

/// Removes items by id. Every folder is checked to be inside the library before it is deleted.
/// Answers the bytes freed.
pub fn remove_items(library: &Path, ids: &[String]) -> Result<u64, String> {
    let _lock = FILES.lock().map_err(|_| "The library is busy.".to_string())?;
    let mut manifest = read_manifest(library);
    let mut freed = 0;
    let mut errors = Vec::new();
    for id in ids {
        if !valid_id(id) {
            errors.push(format!("{id}: invalid id"));
            continue;
        }
        let Some(index) = manifest.items.iter().position(|item| &item.id == id) else { continue };
        let item = &manifest.items[index];
        let Some(folder) = Kind::parse(&item.kind).map(|kind| library.join(kind.folder()).join(id)) else {
            errors.push(format!("{id}: unknown kind"));
            continue;
        };
        if folder.exists() || fs::symlink_metadata(&folder).is_ok() {
            match inside(library, &folder) {
                Ok(resolved) => {
                    if let Err(error) = fs::remove_dir_all(&resolved) {
                        errors.push(format!("{}: {error}", item.name));
                        continue;
                    }
                }
                Err(error) => {
                    errors.push(format!("{}: {error}", item.name));
                    continue;
                }
            }
        }
        freed += item.size;
        manifest.items.remove(index);
    }
    write_manifest(library, &manifest)?;
    if errors.is_empty() { Ok(freed) } else { Err(errors.join("\n")) }
}

/// Adds paths to the allowlist file; answers the ones that were new.
fn add_to_allowlist(file: &Path, paths: &[PathBuf]) -> Result<(), String> {
    let _lock = FILES.lock().map_err(|_| "The library is busy.".to_string())?;
    let mut allowlist = read_allowlist(file);
    for path in paths {
        let text = path.to_string_lossy().into_owned();
        if !allowlist.files.iter().any(|known| normalized(known) == normalized(&text)) {
            allowlist.files.push(text);
        }
    }
    if allowlist.files.len() > MAX_ALLOWLIST {
        let excess = allowlist.files.len() - MAX_ALLOWLIST;
        allowlist.files.drain(..excess);
    }
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    write_allowlist(file, &allowlist)
}

/// Strips what could hide the list of paths in a dialog (control characters, huge text).
fn dialog_text(text: &str, limit: usize) -> String {
    let flat: String = text.chars().map(|character| if character.is_control() { ' ' } else { character }).collect();
    flat.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(limit).collect()
}

// ---------------------------------------------------------------------------------------------
// Scope

/// Allows the library, the extensions folder and every allowlisted file. Call from `setup`.
pub fn restore_scope<R: Runtime>(app: &AppHandle<R>) {
    let scope = app.asset_protocol_scope();
    if let Ok(library) = library_dir(app) {
        let _ = fs::create_dir_all(&library);
        let _ = scope.allow_directory(&library, true);
    }
    #[cfg(desktop)]
    if let Ok(extensions) = crate::app_storage::extensions_dir(app) {
        let _ = fs::create_dir_all(&extensions);
        let _ = scope.allow_directory(&extensions, true);
    }
    // Android's extensions live in the public Documents folder, which asks Kotlin: not from setup.
    #[cfg(not(desktop))]
    {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move { allow_extensions_dir(&handle) });
    }
    if let Ok(file) = allowlist_path(app) {
        for path in read_allowlist(&file).files {
            let _ = scope.allow_file(&path);
        }
    }
}

/// Lets the page load installed extensions (also called once the Android folder is known).
pub fn allow_extensions_dir<R: Runtime>(app: &AppHandle<R>) {
    if let Ok(extensions) = crate::public_storage::extensions_dir(app) {
        let _ = app.asset_protocol_scope().allow_directory(&extensions, true);
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

/// Opens the native file dialog for `kind` and makes the picked file loadable.
///
/// `mode`: `copy` imports it into the library, `reference` allows the file where it is and
/// remembers that, `once` allows it for this run only (props read the bytes once and keep them).
/// `label` only names the filter in the dialog; the extensions come from the kind.
#[tauri::command]
pub async fn pick_user_file(window: tauri::Window, app: AppHandle, kind: String, label: String, mode: String) -> Result<Option<PickedFile>, String> {
    let kind = Kind::parse(&kind).ok_or("Unknown file kind.")?;
    if !matches!(mode.as_str(), "copy" | "reference" | "once") {
        return Err("Unknown import mode.".into());
    }
    #[cfg(not(desktop))]
    {
        let _ = (window, app, label);
        return Err("Files are picked by the web view on this platform.".into());
    }
    #[cfg(desktop)]
    tauri::async_runtime::spawn_blocking(move || pick_blocking(&window, &app, kind, &label, &mode))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(desktop)]
fn pick_blocking(window: &tauri::Window, app: &AppHandle, kind: Kind, label: &str, mode: &str) -> Result<Option<PickedFile>, String> {
    use tauri_plugin_dialog::DialogExt;
    let _dialog = DIALOG.try_lock().map_err(|_| "Another file dialog is open.".to_string())?;
    let label = dialog_text(label, 80);
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .add_filter(if label.is_empty() { kind.name().to_string() } else { label }, kind.extensions())
        .blocking_pick_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(None) };
    let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    match mode {
        "copy" => {
            let library = library_dir(app)?;
            let emitter = app.clone();
            let shown = name.clone();
            let item = import_copy(&library, kind, &path, move |done, total| {
                let _ = emitter.emit("library-import-progress", ImportProgress { name: shown.clone(), done, total });
            })?;
            Ok(Some(PickedFile { path: format!("{SCHEME}{}", item.file), name: item.name }))
        }
        "reference" => {
            add_to_allowlist(&allowlist_path(app)?, std::slice::from_ref(&path))?;
            app.asset_protocol_scope().allow_file(&path).map_err(|error| error.to_string())?;
            Ok(Some(PickedFile { path: path.to_string_lossy().into_owned(), name }))
        }
        _ => {
            app.asset_protocol_scope().allow_file(&path).map_err(|error| error.to_string())?;
            Ok(Some(PickedFile { path: path.to_string_lossy().into_owned(), name }))
        }
    }
}

/// For each path, `ok` (in the library or allowed, and there), `missing` (it was allowed or
/// imported, but the file is gone) or `unknown` (never allowed: no file check is made, so this
/// cannot be used to probe the disk).
#[tauri::command]
pub async fn file_access_status(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    let library = library_dir(&app)?;
    let allowlist = read_allowlist(&allowlist_path(&app)?);
    let allowed: Vec<String> = allowlist.files.iter().map(|path| normalized(path)).collect();
    let canonical_library = dunce_canonicalize(&library).ok();
    let scope = app.asset_protocol_scope();
    Ok(paths
        .iter()
        .take(500)
        .map(|path| {
            if path.starts_with(SCHEME) {
                return if resolve_virtual(&library, path).is_some_and(|file| file.is_file()) { "ok" } else { "missing" };
            }
            if allowed.contains(&normalized(path)) {
                if Path::new(path).is_file() {
                    let _ = scope.allow_file(path);
                    return "ok";
                }
                return "missing";
            }
            if let Some(root) = &canonical_library {
                if inside(root, Path::new(path)).is_ok_and(|file| file.is_file()) {
                    return "ok";
                }
            }
            "unknown"
        })
        .map(String::from)
        .collect())
}

/// Asks the user, in a native dialog that lists every path, whether these files may be loaded.
/// Answers the paths that were allowed (all of them, or none). Only existing files of the kinds
/// above are listed; the page's `message` is flattened and shortened so it cannot hide the list.
#[tauri::command]
pub async fn confirm_file_access(
    window: tauri::Window,
    app: AppHandle,
    paths: Vec<String>,
    title: String,
    message: String,
    allow: String,
    deny: String,
) -> Result<Vec<String>, String> {
    #[cfg(not(desktop))]
    {
        let _ = (window, app, paths, title, message, allow, deny);
        return Err("Not available on this platform.".into());
    }
    #[cfg(desktop)]
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        let mut files: Vec<PathBuf> = Vec::new();
        for path in paths.iter().take(MAX_CONFIRM_PATHS) {
            let file = PathBuf::from(path);
            if file.is_absolute() && known_extension(&file) && file.is_file() && !files.iter().any(|known| normalized(&known.to_string_lossy()) == normalized(path)) {
                files.push(file);
            }
        }
        if files.is_empty() {
            return Ok(Vec::new());
        }
        let _dialog = DIALOG.try_lock().map_err(|_| "Another file dialog is open.".to_string())?;
        let list = files.iter().map(|file| format!("• {}", file.display())).collect::<Vec<_>>().join("\n");
        let text = format!("{}\n\n{list}", dialog_text(&message, 400));
        let (allow, deny) = (dialog_text(&allow, 40), dialog_text(&deny, 40));
        let accepted = app
            .dialog()
            .message(text)
            .title(dialog_text(&title, 80))
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(if allow.is_empty() { "OK".into() } else { allow }, if deny.is_empty() { "Cancel".into() } else { deny }))
            .parent(&window)
            .blocking_show();
        if !accepted {
            return Ok(Vec::new());
        }
        add_to_allowlist(&allowlist_path(&app)?, &files)?;
        let scope = app.asset_protocol_scope();
        for file in &files {
            let _ = scope.allow_file(file);
        }
        Ok(files.iter().map(|file| file.to_string_lossy().into_owned()).collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn library_list(app: AppHandle) -> Result<LibraryListing, String> {
    let library = library_dir(&app)?;
    let manifest = read_manifest(&library);
    let items: Vec<LibraryEntry> = manifest
        .items
        .iter()
        .map(|item| LibraryEntry {
            id: item.id.clone(),
            kind: item.kind.clone(),
            name: item.name.clone(),
            path: format!("{SCHEME}{}", item.file),
            original_path: item.original_path.clone(),
            size: item.size,
            imported_at: item.imported_at,
            missing: !relative_file(&item.file).is_some_and(|file| library.join(file).is_file()),
        })
        .collect();
    Ok(LibraryListing {
        root: library.to_string_lossy().into_owned(),
        total_bytes: items.iter().filter(|item| !item.missing).map(|item| item.size).sum(),
        items,
    })
}

/// The library folder, to turn `library://` paths into asset URLs.
#[tauri::command]
pub async fn library_root(app: AppHandle) -> Result<String, String> {
    Ok(library_dir(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn library_remove(app: AppHandle, ids: Vec<String>) -> Result<u64, String> {
    let library = library_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || remove_items(&library, &ids)).await.map_err(|error| error.to_string())?
}

/// Opens the system file manager with this library item selected. Only items of the library's
/// own manifest, by id: the page cannot point the file manager at any other path.
#[tauri::command]
pub async fn library_reveal(app: AppHandle, id: String) -> Result<(), String> {
    let library = library_dir(&app)?;
    let manifest = read_manifest(&library);
    let item = manifest.items.iter().find(|item| item.id == id).ok_or("Unknown library item.")?;
    let path = relative_file(&item.file).map(|file| library.join(file)).filter(|path| path.is_file()).ok_or("The file is missing.")?;
    #[cfg(desktop)]
    return tauri_plugin_opener::reveal_item_in_dir(path).map_err(|error| error.to_string());
    #[cfg(not(desktop))]
    {
        let _ = path;
        Err("unsupported".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("vtl-library-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn manifest_round_trips_and_a_damaged_one_reads_as_empty() {
        let library = scratch("manifest");
        assert_eq!(read_manifest(&library), Manifest::default());
        let manifest = Manifest {
            version: 1,
            items: vec![LibraryItem {
                id: "abc-1".into(),
                kind: "avatar".into(),
                name: "Me.vrm".into(),
                file: "avatars/abc-1/Me.vrm".into(),
                original_path: "C:/Models/Me.vrm".into(),
                size: 42,
                imported_at: 7,
                source_modified: 9,
            }],
        };
        write_manifest(&library, &manifest).unwrap();
        assert_eq!(read_manifest(&library), manifest);
        assert!(!library.join("manifest.json.tmp").exists());
        fs::write(library.join(MANIFEST), "{not json").unwrap();
        assert_eq!(read_manifest(&library), Manifest::default());
        let _ = fs::remove_dir_all(library);
    }

    #[test]
    fn import_copies_reuses_and_removes() {
        let base = scratch("import");
        let library = base.join("library");
        let source = base.join("Avatar One.vrm");
        fs::write(&source, vec![5u8; 3 * 1024 * 1024 + 17]).unwrap();
        let mut reports = 0;
        let item = import_copy(&library, Kind::Avatar, &source, |_, _| reports += 1).unwrap();
        assert!(reports >= 2);
        assert_eq!(item.name, "Avatar One.vrm");
        let copy = library.join(relative_file(&item.file).unwrap());
        assert_eq!(fs::read(&copy).unwrap().len(), 3 * 1024 * 1024 + 17);
        assert_eq!(resolve_virtual(&library, &format!("{SCHEME}{}", item.file)).unwrap(), dunce_canonicalize(&copy).unwrap());

        let again = import_copy(&library, Kind::Avatar, &source, |_, _| {}).unwrap();
        assert_eq!(again.id, item.id, "the same unchanged file is not copied twice");
        assert_eq!(read_manifest(&library).items.len(), 1);

        assert_eq!(remove_items(&library, &[item.id.clone()]).unwrap(), item.size);
        assert!(!copy.exists());
        assert!(read_manifest(&library).items.is_empty());
        assert!(source.is_file(), "the original is never touched");
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn paths_outside_the_library_are_refused() {
        let base = scratch("outside");
        let library = base.join("library");
        fs::create_dir_all(library.join("avatars/abc")).unwrap();
        fs::write(library.join("avatars/abc/a.vrm"), "x").unwrap();
        fs::write(base.join("secret.vrm"), "s").unwrap();

        assert!(inside(&library, &library.join("avatars/abc/a.vrm")).is_ok());
        assert!(inside(&library, &base.join("secret.vrm")).is_err());
        assert!(inside(&library, &library.join("avatars/../../secret.vrm")).is_err(), "`..` cannot climb out");
        assert!(inside(&library, &library).is_err(), "the library itself is not an item");
        assert!(inside(&library, &library.join("nothing-here")).is_err());

        assert!(resolve_virtual(&library, "library://avatars/abc/a.vrm").is_some());
        assert!(resolve_virtual(&library, "library://avatars/../secret.vrm").is_none());
        assert!(resolve_virtual(&library, "library://avatars/abc/../../../secret.vrm").is_none());
        assert!(resolve_virtual(&library, "library://elsewhere/abc/a.vrm").is_none());
        assert!(resolve_virtual(&library, "library://avatars/a%2Fb/a.vrm").is_none());
        assert!(resolve_virtual(&library, "C:/library/avatars/abc/a.vrm").is_none());
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn links_out_of_the_library_are_refused() {
        let base = scratch("links");
        let library = base.join("library");
        let outside = base.join("outside");
        fs::create_dir_all(library.join("avatars")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("a.vrm"), "x").unwrap();
        let link = library.join("avatars").join("linked");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&outside, &link).is_ok();
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(&outside, &link).is_ok();
        if made {
            assert!(inside(&library, &link).is_err(), "a link is never followed");
            assert!(inside(&library, &link.join("a.vrm")).is_err(), "a path through a link resolves outside");
            assert!(resolve_virtual(&library, "library://avatars/linked/a.vrm").is_none());
            // A manifest entry pointing at the link deletes nothing outside.
            write_manifest(&library, &Manifest { version: 1, items: vec![LibraryItem { id: "linked".into(), kind: "avatar".into(), name: "a.vrm".into(), file: "avatars/linked/a.vrm".into(), original_path: String::new(), size: 1, imported_at: 0, source_modified: 0 }] }).unwrap();
            assert!(remove_items(&library, &["linked".into()]).is_err());
            assert!(outside.join("a.vrm").is_file());
        } else {
            eprintln!("symlinks unavailable here (Windows without developer mode); skipped");
        }
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn removal_rejects_bad_ids() {
        let base = scratch("ids");
        let library = base.join("library");
        fs::create_dir_all(&library).unwrap();
        fs::write(base.join("keep.txt"), "k").unwrap();
        assert!(remove_items(&library, &["../keep.txt".into()]).is_err());
        assert!(remove_items(&library, &["..".into()]).is_err());
        assert!(base.join("keep.txt").is_file());
        assert!(!valid_id("a/b") && !valid_id("") && !valid_id("a.b") && valid_id("18c-2a-0"));
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(safe_file_name("Me.vrm", "x"), "Me.vrm");
        assert_eq!(safe_file_name("../../evil.vrm", "x"), "_.._evil.vrm");
        assert_eq!(safe_file_name("a:b?.png", "x"), "a_b_.png");
        assert_eq!(safe_file_name("...", "file.vrm"), "file.vrm");
        let long = format!("{}.vrm", "n".repeat(300));
        let short = safe_file_name(&long, "x");
        assert!(short.ends_with(".vrm") && short.chars().count() <= 100);
    }

    #[test]
    fn allowlist_dedupes() {
        let base = scratch("allow");
        let file = base.join(ALLOWLIST);
        add_to_allowlist(&file, &[PathBuf::from("/a/b.vrm"), PathBuf::from("/a/b.vrm")]).unwrap();
        add_to_allowlist(&file, &[PathBuf::from("/a/c.png")]).unwrap();
        assert_eq!(read_allowlist(&file).files, vec!["/a/b.vrm".to_string(), "/a/c.png".to_string()]);
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn dialog_text_cannot_push_the_list_away() {
        assert_eq!(dialog_text("Allow?\n\n\n\n\n\nhidden", 400), "Allow? hidden");
        assert_eq!(dialog_text(&"x".repeat(1000), 10).len(), 10);
    }
}
