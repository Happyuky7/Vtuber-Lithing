mod app_storage;
mod app_updates;
mod camera_users;
mod commands;
mod extension_hotkeys;
mod extension_net;
mod file_library;
mod handover;
mod hardware_survey;
mod public_storage;
mod secure_store;
mod legacy_data;
mod phone_link;
mod virtual_camera;
mod vrchat_osc;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    legacy_data::migrate();
    app_storage::prepare();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(public_storage::init());
    #[cfg(desktop)]
    let builder = builder.plugin(extension_hotkeys::plugin());
    // Self-update from the official GitHub releases; the checks and the keys are in app_updates.rs.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    // Android installs updates through the system installer (AppUpdatePlugin.kt).
    #[cfg(target_os = "android")]
    let builder = builder.plugin(app_updates::plugin());
    // Native tracking (Beta): face and hands on ONNX Runtime, off the web view. The page
    // picks it in Settings; the phone camera (a stream from the phone) keeps the web tracker.
    #[cfg(all(feature = "native-tracking", any(windows, target_os = "linux")))]
    let builder = {
        native_tracking_dev_models();
        builder.plugin(tauri_plugin_lithing_tracking::init())
    };
    // Android: the same plugin, fed by its own Camera2 capture (Kotlin) instead of nokhwa.
    #[cfg(all(feature = "native-tracking", target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_lithing_tracking::init());
    builder
        // The window is built here, not from the config (`create: false`), so the web view
        // profile can live in the data folder the user chose.
        .setup(|app| {
            // The asset protocol starts with only the bundled resources (tauri.conf.json); the
            // app's own folders and the files the user allowed are added before the page loads.
            file_library::restore_scope(app.handle());
            #[cfg(desktop)]
            app_updates::manage(app.handle());
            let config = app.config().app.windows.first().cloned().ok_or("The window configuration is missing.")?;
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
            let window = match app_storage::webview_dir() {
                Some(folder) => window.data_directory(folder),
                None => window,
            };
            window.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::install_extension_zip,
            commands::install_extension_zip_data,
            commands::remove_extension_files,
            commands::get_app_paths,
            commands::open_app_folder,
            app_storage::set_storage_location,
            app_storage::restart_app,
            commands::dev_extensions,
            commands::list_hardware_devices,
            camera_users::camera_users,
            commands::save_avatar_profile_json,
            commands::delete_avatar_profile_json,
            commands::write_settings_file,
            file_library::pick_user_file,
            file_library::file_access_status,
            file_library::confirm_file_access,
            file_library::library_list,
            file_library::library_root,
            file_library::library_remove,
            file_library::library_reveal,
            extension_net::extension_http_request,
            extension_net::extension_catalog,
            extension_hotkeys::extension_hotkey_register,
            extension_hotkeys::extension_hotkey_unregister,
            public_storage::public_storage_paths,
            public_storage::public_write_begin,
            public_storage::public_write_chunk,
            public_storage::public_write_finish,
            public_storage::public_write_abort,
            public_storage::public_write_text,
            secure_store::secure_store_available,
            secure_store::secure_secret_get,
            secure_store::secure_secret_set,
            secure_store::secure_secret_delete,
            virtual_camera::virtual_camera_driver_status,
            virtual_camera::install_virtual_camera_driver,
            virtual_camera::start_virtual_camera,
            virtual_camera::write_virtual_camera_frame,
            virtual_camera::stop_virtual_camera,
            phone_link::phone_link_start,
            phone_link::phone_link_stop,
            phone_link::phone_link_send,
            vrchat_osc::vrchat_osc_configure,
            vrchat_osc::vrchat_osc_send,
            vrchat_osc::vrchat_osc_avatar_parameters,
            vrchat_osc::vrchat_osc_send_parameters,
            app_updates::update_check,
            app_updates::update_install,
            handover::write_handover,
            hardware_survey::hardware_survey_available,
            hardware_survey::hardware_survey_preview,
            hardware_survey::hardware_survey_send
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vtuber-Lithing");
}

/// The plugin looks for its models in `<resources>/models` (bundled on Windows and Linux,
/// see tauri.windows.conf.json, tauri.linux.conf.json and build.rs), then in
/// `LITHING_MODELS`. A debug build without staged resources points that at the sibling
/// checkout's models.
#[cfg(all(feature = "native-tracking", any(windows, target_os = "linux")))]
fn native_tracking_dev_models() {
    #[cfg(debug_assertions)]
    if std::env::var_os("LITHING_MODELS").is_none() {
        let models = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../vtuber-lithing-rust-native/models");
        if models.is_dir() {
            std::env::set_var("LITHING_MODELS", models);
        }
    }
}
