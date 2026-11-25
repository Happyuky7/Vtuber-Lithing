//! Where the desktop app keeps its data.
//!
//! Tauri names its folders after the bundle identifier (`com.happyuky7.vtuber-lithing`), which
//! says nothing to someone looking for their files. The desktop app keeps everything in one
//! folder named `VtuberLithing` instead, and the user can move it, or only the extensions, to
//! another place from Settings without reinstalling.
//!
//! `<default root>/locations.json` records where things are. It always stays in the default
//! root (`%APPDATA%\VtuberLithing`, `~/.local/share/VtuberLithing`), also when the data lives
//! elsewhere: it is the one file that has to be found before anything else.
//!
//! Folders are only moved in [`prepare`], before any window opens: the web view keeps its
//! profile open while it runs. Settings writes the wish into `locations.json` and restarts.
//!
//! Android keeps Tauri's own folders (see `public_storage`).

use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

const EXTENSIONS: &str = "extensions";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStatus {
    /// Whether the data and extensions folders can be changed on this platform.
    pub movable: bool,
    pub data_custom: bool,
    pub extensions_custom: bool,
    /// A move that failed at the last start, as the system reported it.
    pub error: Option<String>,
}

/// The folder for profiles and other app files.
pub fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    #[cfg(desktop)]
    if let Some(storage) = desktop::current() {
        return Ok(storage.data_dir.clone());
    }
    app.path().app_data_dir().map_err(|error| error.to_string())
}

/// The folder installed extensions are unpacked into (before Android's public folder is considered).
pub fn extensions_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    #[cfg(desktop)]
    if let Some(storage) = desktop::current() {
        return Ok(storage.extensions_dir.clone());
    }
    Ok(data_dir(app)?.join(EXTENSIONS))
}

/// The folder the web view keeps its profile in, when it is not Tauri's default.
pub fn webview_dir() -> Option<PathBuf> {
    #[cfg(desktop)]
    return desktop::current().and_then(|storage| storage.webview_dir.clone());
    #[cfg(not(desktop))]
    None
}

/// Whether `path` is inside one of the app's own folders (the data and extensions folders, and
/// the folder `locations.json` lives in). Commands that write where the page says check this.
pub fn is_protected<R: Runtime>(app: &AppHandle<R>, path: &std::path::Path) -> bool {
    let mut folders = Vec::new();
    folders.extend(data_dir(app).ok());
    folders.extend(extensions_dir(app).ok());
    #[cfg(desktop)]
    folders.extend(desktop::root());
    // Compare resolved paths: the file may not exist yet, its folder must.
    let parent = path.parent().and_then(|parent| std::fs::canonicalize(parent).ok());
    let Some(parent) = parent else { return false };
    folders.iter().filter_map(|folder| std::fs::canonicalize(folder).ok()).any(|folder| parent.starts_with(folder))
}

pub fn status() -> StorageStatus {
    #[cfg(desktop)]
    if let Some(storage) = desktop::current() {
        return StorageStatus {
            movable: storage.movable,
            data_custom: storage.data_custom,
            extensions_custom: storage.extensions_custom,
            error: desktop::last_error(),
        };
    }
    StorageStatus { movable: false, data_custom: false, extensions_custom: false, error: None }
}

/// Resolves the folders and carries out a move asked for in Settings. Call it once, before the builder.
pub fn prepare() {
    #[cfg(desktop)]
    desktop::prepare();
}

/// Checks a folder picked in Settings and answers the folder that would be used. With `apply`
/// the move is recorded, to be carried out at the next start. `path: None` goes back to the default.
#[tauri::command]
pub async fn set_storage_location(kind: String, path: Option<String>, apply: bool) -> Result<String, String> {
    #[cfg(desktop)]
    return desktop::request(&kind, path.as_deref(), apply);
    #[cfg(not(desktop))]
    {
        let _ = (kind, path, apply);
        Err("Storage locations cannot be changed on this platform.".into())
    }
}

#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart();
}

#[cfg(desktop)]
mod desktop {
    use super::EXTENSIONS;
    use serde::{Deserialize, Serialize};
    use std::{
        fs,
        path::{Path, PathBuf},
        sync::OnceLock,
    };

    const FOLDER: &str = "VtuberLithing";
    const IDENTIFIER: &str = "com.happyuky7.vtuber-lithing";
    const POINTER: &str = "locations.json";
    /// The WebKitGTK profile inside the data folder (Linux only; WebView2 makes its own `EBWebView`).
    const WEBKIT_FOLDER: &str = "WebKitGTK";

    pub struct Storage {
        root: PathBuf,
        pub data_dir: PathBuf,
        pub extensions_dir: PathBuf,
        pub webview_dir: Option<PathBuf>,
        pub data_custom: bool,
        pub extensions_custom: bool,
        pub movable: bool,
    }

    static STORAGE: OnceLock<Storage> = OnceLock::new();

    pub fn current() -> Option<&'static Storage> {
        STORAGE.get()
    }

    /// An empty string in a `pending_*` field means "back to the default".
    #[derive(Debug, Default, Clone, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase", default)]
    struct Locations {
        data_dir: Option<String>,
        extensions_dir: Option<String>,
        pending_data_dir: Option<String>,
        pending_extensions_dir: Option<String>,
        last_error: Option<String>,
    }

    fn read(pointer: &Path) -> Locations {
        fs::read_to_string(pointer).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    fn write(pointer: &Path, locations: &Locations) -> Result<(), String> {
        let json = serde_json::to_string_pretty(locations).map_err(|error| error.to_string())?;
        fs::write(pointer, json).map_err(|error| error.to_string())
    }

    pub fn root() -> Option<PathBuf> {
        current().map(|storage| storage.root.clone())
    }

    pub fn last_error() -> Option<String> {
        read(&current()?.root.join(POINTER)).last_error
    }

    #[cfg(target_os = "windows")]
    fn default_root() -> Option<PathBuf> {
        std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join(FOLDER))
    }

    #[cfg(target_os = "macos")]
    fn default_root() -> Option<PathBuf> {
        std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support").join(FOLDER))
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    fn default_root() -> Option<PathBuf> {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
            .map(|base| base.join(FOLDER))
    }

    /// The folder Tauri would use for app data (Roaming on Windows, the XDG data folder on Linux).
    fn identifier_data_dir() -> Option<PathBuf> {
        default_root().and_then(|root| root.parent().map(|base| base.join(IDENTIFIER)))
    }

    pub fn prepare() {
        let Some(root) = default_root() else { return };
        if fs::create_dir_all(&root).is_err() {
            return;
        }
        let pointer = root.join(POINTER);
        let first_run = !pointer.exists();
        let mut locations = read(&pointer);

        // The first start with this layout: bring over what earlier builds left in the
        // identifier folders. If the web view profile cannot be moved (another copy of the app
        // has it open), keep the old layout for this run and try again at the next start.
        if first_run && !adopt_identifier_folders(&root) {
            if let Some(legacy) = identifier_data_dir() {
                let _ = STORAGE.set(Storage {
                    extensions_dir: legacy.join(EXTENSIONS),
                    data_dir: legacy,
                    root,
                    webview_dir: None,
                    data_custom: false,
                    extensions_custom: false,
                    movable: false,
                });
            }
            return;
        }

        let mut data_dir = locations.data_dir.as_deref().map(PathBuf::from).unwrap_or_else(|| root.clone());
        if let Some(pending) = locations.pending_data_dir.take() {
            let target = if pending.is_empty() { root.clone() } else { PathBuf::from(pending) };
            if target != data_dir {
                match move_contents(&data_dir, &target) {
                    Ok(()) => {
                        // A custom extensions folder inside the data folder moved along with it.
                        if let Some(inside) = locations.extensions_dir.as_deref().and_then(|path| Path::new(path).strip_prefix(&data_dir).ok().map(Path::to_path_buf)) {
                            locations.extensions_dir = Some(text(&target.join(inside)));
                        }
                        if data_dir != root {
                            let _ = fs::remove_dir(&data_dir);
                        }
                        locations.data_dir = (target != root).then(|| text(&target));
                        locations.last_error = None;
                        data_dir = target;
                    }
                    Err(error) => locations.last_error = Some(error),
                }
            }
        }
        // A data folder on a drive that is not there: start in the default one, and say so.
        if fs::create_dir_all(&data_dir).is_err() {
            locations.last_error = Some(format!("{} is not available.", data_dir.display()));
            data_dir = root.clone();
        }

        let default_extensions = data_dir.join(EXTENSIONS);
        let mut extensions_dir = locations.extensions_dir.as_deref().map(PathBuf::from).unwrap_or_else(|| default_extensions.clone());
        if let Some(pending) = locations.pending_extensions_dir.take() {
            let target = if pending.is_empty() { default_extensions.clone() } else { PathBuf::from(pending) };
            if target != extensions_dir {
                let moved = if extensions_dir.is_dir() { move_contents(&extensions_dir, &target) } else { fs::create_dir_all(&target).map_err(|error| error.to_string()) };
                match moved {
                    Ok(()) => {
                        let _ = fs::remove_dir(&extensions_dir);
                        locations.extensions_dir = (target != default_extensions).then(|| text(&target));
                        locations.last_error = None;
                        extensions_dir = target;
                    }
                    Err(error) => locations.last_error = Some(error),
                }
            }
        }

        if let Err(error) = write(&pointer, &locations) {
            eprintln!("Could not write {}: {error}", pointer.display());
        }
        // WebView2 keeps its whole profile in an `EBWebView` folder inside the folder it is given.
        // WebKitGTK writes its files (local storage, IndexedDB, cookies, cache) straight into
        // it, so on Linux it gets a folder of its own inside the data folder.
        let webview_dir = if cfg!(target_os = "windows") {
            Some(data_dir.clone())
        } else if cfg!(target_os = "linux") {
            Some(webkit_dir(&data_dir))
        } else {
            None
        };
        let _ = STORAGE.set(Storage {
            data_custom: data_dir != root,
            extensions_custom: extensions_dir != default_extensions,
            webview_dir,
            data_dir,
            extensions_dir,
            root,
            movable: true,
        });
    }

    /// Moves what earlier builds kept under the identifier into `root`. False when the web view
    /// profile, which holds every setting, could not be moved; nothing of it is lost then.
    fn adopt_identifier_folders(root: &Path) -> bool {
        #[cfg(target_os = "windows")]
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join(IDENTIFIER)) {
            let profile = local.join("EBWebView");
            let target = root.join("EBWebView");
            if profile.is_dir() && !target.exists() {
                if let Err(error) = move_entry(&profile, &target) {
                    eprintln!("Could not move {} to {}: {error}", profile.display(), target.display());
                    return false;
                }
                let _ = fs::remove_dir(&local);
            }
        }
        // Only the folders this app wrote itself: on Linux the web view keeps its own files next
        // to them, and `webkit_dir` moves those into the data folder.
        if let Some(legacy) = identifier_data_dir() {
            for name in ["avatar-profiles", EXTENSIONS] {
                let (from, to) = (legacy.join(name), root.join(name));
                if from.is_dir() && !to.exists() {
                    if let Err(error) = move_entry(&from, &to) {
                        eprintln!("Could not move {} to {}: {error}", from.display(), to.display());
                    }
                }
            }
            let _ = fs::remove_dir(&legacy);
        }
        true
    }

    /// The WebKitGTK profile folder inside the data folder (Linux).
    ///
    /// Without a data directory Tauri points WebKitGTK at the identifier folder
    /// (`~/.local/share/com.happyuky7.vtuber-lithing`), where earlier builds kept every setting.
    /// The first start that uses this folder moves that profile over (the files the app wrote
    /// itself were already moved by `adopt_identifier_folders`). If it cannot be moved, this run
    /// keeps using the old folder, so no setting is lost, and the next start tries again.
    fn webkit_dir(data_dir: &Path) -> PathBuf {
        let target = data_dir.join(WEBKIT_FOLDER);
        if target.exists() {
            return target;
        }
        let Some(legacy) = identifier_data_dir().filter(|legacy| legacy.is_dir()) else { return target };
        let entries: Vec<_> = match fs::read_dir(&legacy) {
            Ok(entries) => entries.flatten().map(|entry| entry.file_name()).filter(|name| name != "avatar-profiles" && name != EXTENSIONS).collect(),
            Err(_) => return target,
        };
        if entries.is_empty() {
            return target;
        }
        if let Err(error) = fs::create_dir_all(&target) {
            eprintln!("Could not create {}: {error}", target.display());
            return legacy;
        }
        let mut moved = Vec::new();
        for name in entries {
            if let Err(error) = move_entry(&legacy.join(&name), &target.join(&name)) {
                eprintln!("Could not move {} to {}: {error}", legacy.join(&name).display(), target.display());
                for name in moved {
                    let _ = move_entry(&target.join(&name), &legacy.join(&name));
                }
                let _ = fs::remove_dir(&target);
                return legacy;
            }
            moved.push(name);
        }
        let _ = fs::remove_dir(&legacy);
        target
    }

    pub fn request(kind: &str, path: Option<&str>, apply: bool) -> Result<String, String> {
        let storage = current().filter(|storage| storage.movable).ok_or_else(|| "Storage locations cannot be changed right now.".to_string())?;
        let (current_dir, default_dir, subfolder) = match kind {
            "data" => (&storage.data_dir, storage.root.clone(), FOLDER),
            "extensions" => (&storage.extensions_dir, storage.data_dir.join(EXTENSIONS), EXTENSIONS),
            _ => return Err("Unknown storage location.".into()),
        };
        let target = match path {
            None => default_dir,
            Some(path) => {
                let picked = PathBuf::from(path);
                if !picked.is_absolute() || !picked.is_dir() {
                    return Err("That folder does not exist.".into());
                }
                // A folder with other things in it gets a folder of ours inside.
                if is_empty(&picked) || picked.file_name().is_some_and(|name| name == subfolder) { picked } else { picked.join(subfolder) }
            }
        };
        if &target == current_dir {
            return Err("That is already the folder in use.".into());
        }
        if target.starts_with(current_dir) {
            return Err("Pick a folder outside the current one.".into());
        }
        if kind == "data" && storage.extensions_dir != storage.data_dir.join(EXTENSIONS) && target.starts_with(&storage.extensions_dir) {
            return Err("Pick a folder outside the extensions folder.".into());
        }
        if target.exists() && !is_empty(&target) {
            return Err("That folder already has files in it. Pick an empty one.".into());
        }
        if apply {
            // Proves the folder can be written before the app restarts to move into it.
            fs::create_dir_all(&target).map_err(|error| error.to_string())?;
            let probe = target.join(".vtuber-lithing-write-test");
            fs::write(&probe, b"").map_err(|error| error.to_string())?;
            let _ = fs::remove_file(&probe);
            let pointer = storage.root.join(POINTER);
            let mut locations = read(&pointer);
            let pending = if path.is_none() { String::new() } else { text(&target) };
            match kind {
                "data" => locations.pending_data_dir = Some(pending),
                _ => locations.pending_extensions_dir = Some(pending),
            }
            locations.last_error = None;
            write(&pointer, &locations)?;
        }
        Ok(text(&target))
    }

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    /// Whether a folder holds nothing but (possibly) the locations file.
    fn is_empty(folder: &Path) -> bool {
        fs::read_dir(folder).is_ok_and(|entries| entries.flatten().all(|entry| entry.file_name() == POINTER))
    }

    /// Moves everything in `source` except the locations file into `target`, which must be empty.
    /// When one entry cannot be moved, the ones already moved are put back.
    fn move_contents(source: &Path, target: &Path) -> Result<(), String> {
        fs::create_dir_all(target).map_err(|error| format!("{}: {error}", target.display()))?;
        if !is_empty(target) {
            return Err(format!("{} already has files in it.", target.display()));
        }
        let entries: Vec<_> = fs::read_dir(source)
            .map_err(|error| format!("{}: {error}", source.display()))?
            .flatten()
            .map(|entry| entry.file_name())
            .filter(|name| name != POINTER)
            .collect();
        let mut moved = Vec::new();
        for name in entries {
            match move_entry(&source.join(&name), &target.join(&name)) {
                Ok(()) => moved.push(name),
                Err(error) => {
                    for name in moved {
                        let _ = move_entry(&target.join(&name), &source.join(&name));
                    }
                    return Err(format!("{}: {error}", source.join(&name).display()));
                }
            }
        }
        Ok(())
    }

    /// Renames, or copies and then deletes when the target is on another drive. The source is
    /// only deleted after a complete copy.
    fn move_entry(from: &Path, to: &Path) -> std::io::Result<()> {
        if fs::rename(from, to).is_ok() {
            return Ok(());
        }
        if from.is_dir() {
            if let Err(error) = copy_tree(from, to) {
                let _ = fs::remove_dir_all(to);
                return Err(error);
            }
            let _ = fs::remove_dir_all(from);
        } else {
            if let Err(error) = fs::copy(from, to) {
                let _ = fs::remove_file(to);
                return Err(error);
            }
            let _ = fs::remove_file(from);
        }
        Ok(())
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

    #[cfg(test)]
    mod tests {
        use super::*;

        fn scratch(name: &str) -> PathBuf {
            let folder = std::env::temp_dir().join(format!("vtl-storage-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            fs::create_dir_all(&folder).unwrap();
            folder
        }

        #[test]
        fn contents_move_and_the_locations_file_stays() {
            let base = scratch("move");
            let (source, target) = (base.join("a"), base.join("b"));
            fs::create_dir_all(source.join("avatar-profiles")).unwrap();
            fs::write(source.join("avatar-profiles/one.json"), "{}").unwrap();
            fs::write(source.join(POINTER), "{}").unwrap();
            move_contents(&source, &target).unwrap();
            assert!(target.join("avatar-profiles/one.json").is_file());
            assert!(source.join(POINTER).is_file());
            assert!(!source.join("avatar-profiles").exists());
            let _ = fs::remove_dir_all(base);
        }

        #[test]
        fn a_folder_with_files_is_refused_and_nothing_moves() {
            let base = scratch("refuse");
            let (source, target) = (base.join("a"), base.join("b"));
            fs::create_dir_all(&source).unwrap();
            fs::create_dir_all(&target).unwrap();
            fs::write(source.join("keep.txt"), "x").unwrap();
            fs::write(target.join("other.txt"), "y").unwrap();
            assert!(move_contents(&source, &target).is_err());
            assert!(source.join("keep.txt").is_file());
            let _ = fs::remove_dir_all(base);
        }

        #[test]
        fn a_copy_replaces_a_rename_that_cannot_happen() {
            let base = scratch("copy");
            let (from, to) = (base.join("from"), base.join("to"));
            fs::create_dir_all(from.join("deep")).unwrap();
            fs::write(from.join("deep/file.bin"), [1u8, 2, 3]).unwrap();
            copy_tree(&from, &to).unwrap();
            assert_eq!(fs::read(to.join("deep/file.bin")).unwrap(), [1u8, 2, 3]);
            let _ = fs::remove_dir_all(base);
        }
    }
}
