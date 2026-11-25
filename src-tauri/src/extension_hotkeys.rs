//! System-wide hotkeys for extensions (`api.hotkeys.register()` in the SDK).
//!
//! Desktop only, through tauri-plugin-global-shortcut. Presses are forwarded
//! to the WebView as `extension-hotkey` events; the extension host routes them
//! to the extension that registered the shortcut and releases every shortcut
//! an extension holds when it stops. On Android and iOS the commands answer
//! `unsupported`, which the SDK reports as a normal registration result.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyInfo {
    id: u32,
    accelerator: String,
}

#[cfg(desktop)]
mod desktop {
    use super::HotkeyInfo;
    use serde::Serialize;
    use tauri::{AppHandle, Emitter, Runtime};
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

    #[derive(Debug, Clone, Serialize)]
    struct HotkeyEvent {
        id: u32,
        state: &'static str,
    }

    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, shortcut, event| {
                let state = match event.state() {
                    ShortcutState::Pressed => "pressed",
                    ShortcutState::Released => "released",
                };
                let _ = app.emit("extension-hotkey", HotkeyEvent { id: shortcut.id(), state });
            })
            .build()
    }

    fn parse(accelerator: &str) -> Result<Shortcut, String> {
        accelerator
            .trim()
            .parse::<Shortcut>()
            .map_err(|error| format!("invalid: {error}"))
    }

    pub fn register<R: Runtime>(app: &AppHandle<R>, accelerator: &str) -> Result<HotkeyInfo, String> {
        let shortcut = parse(accelerator)?;
        let shortcuts = app.global_shortcut();
        if shortcuts.is_registered(shortcut) {
            return Err("taken: The shortcut is already registered by this application.".into());
        }
        shortcuts
            .register(shortcut)
            .map_err(|error| format!("taken: {error}"))?;
        Ok(HotkeyInfo {
            id: shortcut.id(),
            accelerator: shortcut.into_string(),
        })
    }

    pub fn unregister<R: Runtime>(app: &AppHandle<R>, accelerator: &str) -> Result<(), String> {
        let shortcut = parse(accelerator)?;
        let shortcuts = app.global_shortcut();
        if shortcuts.is_registered(shortcut) {
            shortcuts.unregister(shortcut).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

#[cfg(desktop)]
pub use desktop::plugin;

#[tauri::command]
pub fn extension_hotkey_register(app: tauri::AppHandle, accelerator: String) -> Result<HotkeyInfo, String> {
    #[cfg(desktop)]
    {
        desktop::register(&app, &accelerator)
    }
    #[cfg(mobile)]
    {
        let _ = (app, accelerator);
        Err("unsupported: Global hotkeys are not available on mobile.".into())
    }
}

#[tauri::command]
pub fn extension_hotkey_unregister(app: tauri::AppHandle, accelerator: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        desktop::unregister(&app, &accelerator)
    }
    #[cfg(mobile)]
    {
        let _ = (app, accelerator);
        Ok(())
    }
}
