use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    let native = native_tracking();
    match env("CARGO_CFG_TARGET_OS").as_str() {
        "windows" => stage_native_runtime(native, Platform::Windows),
        "linux" => stage_native_runtime(native, Platform::Linux),
        // Only the models (APK assets, see tauri.android.conf.json): ONNX Runtime is linked
        // into the app's library, and the Tauri CLI adds the libc++_shared.so it needs to jniLibs.
        "android" => stage_native_runtime(native, Platform::Android),
        _ => {}
    }
    // The native tracking capability lives in its own folder so a build without the
    // plugin (`--no-default-features`, Android) does not ask for permissions nobody defines.
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-changed=capabilities-native");
    let pattern = if native { "./capabilities*/**/*" } else { "./capabilities/**/*" };
    if let Err(error) = tauri_build::try_build(tauri_build::Attributes::new().capabilities_path_pattern(pattern)) {
        panic!("error found during tauri-build: {error:#?}");
    }
    // Test executables link tauri, which imports Common Controls v6 functions; the app's
    // manifest goes to the binary only, and without one Windows refuses to start them.
    if env("TARGET").contains("windows-msvc") {
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Platform {
    Windows,
    Linux,
    Android,
}

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_default()
}

/// The `native-tracking` feature on a platform the plugin is built for (see Cargo.toml).
fn native_tracking() -> bool {
    std::env::var_os("CARGO_FEATURE_NATIVE_TRACKING").is_some() && matches!(env("CARGO_CFG_TARGET_OS").as_str(), "windows" | "linux" | "android")
}

/// Fills `native-runtime/` (git-ignored), which tauri.windows.conf.json and
/// tauri.linux.conf.json bundle: the ONNX models under `models/` (the plugin reads
/// `<resources>/models`) and, on Windows, DirectML.dll next to the executable (ONNX
/// Runtime itself is linked statically there). On Linux the plugin loads ONNX Runtime at
/// run time (feature `load-dynamic`) from `<resources>/libonnxruntime.so`: Microsoft's
/// build, which Dockerfile.linux unpacks into `LITHING_ONNXRUNTIME_DIR`, staged here with
/// its licence and notices. tauri-build checks those resources before the `ort` crate
/// has necessarily downloaded anything, so the folder always holds the notices and the
/// globs never come up empty; without the feature it holds nothing else.
fn stage_native_runtime(native: bool, platform: Platform) {
    let windows = platform == Platform::Windows;
    let linux = platform == Platform::Linux;
    let manifest = PathBuf::from(env("CARGO_MANIFEST_DIR"));
    let staged = manifest.join("native-runtime");
    let staged_models = staged.join("models");
    fs::create_dir_all(&staged_models).expect("create native-runtime/models");
    let checkout = manifest.join("../vtuber-lithing-rust-native");
    // LITHING_MODELS_DIR: a folder with the .onnx models (e.g. the engine release's models zip,
    // unpacked), for builds without the sibling checkout such as the public repository.
    let source_models = std::env::var_os("LITHING_MODELS_DIR").map(std::path::PathBuf::from).unwrap_or_else(|| checkout.join("models"));
    println!("cargo:rerun-if-env-changed=LITHING_MODELS_DIR");
    println!("cargo:rerun-if-changed={}", source_models.display());
    println!("cargo:rerun-if-env-changed=LITHING_DIRECTML_DLL");

    let licences = fs::read_to_string(source_models.join("MODELS.md")).or_else(|_| fs::read_to_string(checkout.join("MODELS.md"))).unwrap_or_else(|_| "MediaPipe face and hand models (Apache-2.0), converted to ONNX.\n".into());
    write_if_changed(&staged_models.join("MODELS.md"), licences.as_bytes());
    let notice = match platform {
        Platform::Windows => format!("{NOTICE}{NOTICE_DIRECTML}"),
        Platform::Linux => format!("{NOTICE}{NOTICE_LINUX}"),
        Platform::Android => format!("{NOTICE}{NOTICE_ANDROID}"),
    };
    write_if_changed(&staged.join("THIRD-PARTY-NATIVE-TRACKING.txt"), notice.as_bytes());

    let mut wanted_models = Vec::new();
    if native {
        if let Ok(entries) = fs::read_dir(&source_models) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|extension| extension == "onnx") {
                    let name = entry.file_name();
                    copy_if_changed(&path, &staged_models.join(&name));
                    wanted_models.push(name);
                }
            }
        }
        if wanted_models.is_empty() {
            println!("cargo:warning=native tracking: no models in {} (run scripts/fetch_models.ps1 there); the app falls back to the web tracker", source_models.display());
        }
    }
    // Models from an earlier build that the checkout no longer has, or all of them without the feature.
    if let Ok(entries) = fs::read_dir(&staged_models) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if Path::new(&name).extension().is_some_and(|extension| extension == "onnx") && !wanted_models.contains(&name) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    let dll = staged.join("DirectML.dll");
    match (native && windows).then(|| directml_dll(&checkout)).flatten() {
        Some(source) => copy_if_changed(&source, &dll),
        None => {
            let _ = fs::remove_file(&dll);
            if native && windows {
                println!("cargo:warning=native tracking: DirectML.dll not found yet (the ort crate downloads it during this build); build again to bundle it");
            }
        }
    }

    // Linux: ONNX Runtime as a shared library, with its licence and third-party notices.
    println!("cargo:rerun-if-env-changed=LITHING_ONNXRUNTIME_DIR");
    let source_runtime = std::env::var_os("LITHING_ONNXRUNTIME_DIR").map(PathBuf::from);
    if let Some(dir) = &source_runtime {
        println!("cargo:rerun-if-changed={}", dir.display());
    }
    let mut runtime_found = false;
    for (source_name, staged_name) in ONNXRUNTIME_FILES {
        let target = staged.join(staged_name);
        let source = source_runtime.as_ref().map(|dir| dir.join(source_name)).filter(|path| native && linux && is_real_file(path));
        match source {
            Some(source) => {
                copy_if_changed(&source, &target);
                runtime_found |= staged_name == "libonnxruntime.so";
            }
            None => {
                let _ = fs::remove_file(&target);
            }
        }
    }
    if native && linux && !runtime_found {
        println!("cargo:warning=native tracking: no libonnxruntime.so in LITHING_ONNXRUNTIME_DIR (see Dockerfile.linux); the packages would need the system's ONNX Runtime, else the app falls back to the web tracker");
    }
}

/// Files of Microsoft's ONNX Runtime package (`LITHING_ONNXRUNTIME_DIR`) and their names in the bundle.
const ONNXRUNTIME_FILES: [(&str, &str); 3] = [("libonnxruntime.so", "libonnxruntime.so"), ("LICENSE", "ONNXRUNTIME-LICENSE.txt"), ("ThirdPartyNotices.txt", "ONNXRUNTIME-THIRD-PARTY-NOTICES.txt")];

/// DirectML.dll as the `ort` crate placed it: next to this build's executable once a
/// build has run, else in ort's download cache, else in the native checkout's builds.
fn directml_dll(checkout: &Path) -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("LITHING_DIRECTML_DLL").map(PathBuf::from).filter(|path| path.is_file()) {
        return Some(path);
    }
    // OUT_DIR is <target>/<profile>/build/<package>-<hash>/out.
    let profile_dir = PathBuf::from(env("OUT_DIR")).ancestors().nth(3).map(Path::to_path_buf);
    if let Some(path) = profile_dir.map(|dir| dir.join("DirectML.dll")).filter(|path| is_real_file(path)) {
        return Some(path);
    }
    let cache = PathBuf::from(env("LOCALAPPDATA")).join("ort.pyke.io/dfbin").join(env("TARGET"));
    let newest = fs::read_dir(cache)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path().join("DirectML.dll"))
        .filter(|path| is_real_file(path))
        .max_by_key(|path| fs::metadata(path).and_then(|meta| meta.modified()).ok());
    newest.or_else(|| ["target/release/DirectML.dll", "target/debug/DirectML.dll"].iter().map(|relative| checkout.join(relative)).find(|path| is_real_file(path)))
}

/// A file with content (`metadata` follows the symbolic links `ort` may leave).
fn is_real_file(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

fn copy_if_changed(source: &Path, target: &Path) {
    let same = match (fs::metadata(source), fs::metadata(target)) {
        (Ok(a), Ok(b)) => a.len() == b.len() && a.modified().ok() <= b.modified().ok(),
        _ => false,
    };
    if !same {
        fs::copy(source, target).unwrap_or_else(|error| panic!("copy {} to {}: {error}", source.display(), target.display()));
    }
}

fn write_if_changed(path: &Path, content: &[u8]) {
    if fs::read(path).ok().as_deref() != Some(content) {
        fs::write(path, content).unwrap_or_else(|error| panic!("write {}: {error}", path.display()));
    }
}

const NOTICE: &str = "Native face and hand tracking (Beta) in Vtuber-Lithing uses:\n\
\n\
* MediaPipe Face Landmarker and Hand Landmarker models by Google, Apache License 2.0,\n\
  converted to ONNX (see models/MODELS.md for sources and checksums).\n\
* ONNX Runtime by Microsoft, MIT License, used through the `ort` crate.\n";

const NOTICE_LINUX: &str = "  On Linux it is Microsoft's libonnxruntime.so (NuGet package Microsoft.ML.OnnxRuntime),\n\
  loaded at run time; see ONNXRUNTIME-LICENSE.txt and ONNXRUNTIME-THIRD-PARTY-NOTICES.txt.\n";

const NOTICE_ANDROID: &str = "  On Android it is the build the `ort` crate downloads (pyke.io, with NNAPI), linked into the\n\
  app's library, with the Android NDK's C++ runtime (libc++_shared.so, Apache-2.0 with LLVM exception).\n";

const NOTICE_DIRECTML: &str = "* DirectML (DirectML.dll) by Microsoft, redistributed under the DirectML license\n\
  (https://www.nuget.org/packages/Microsoft.AI.DirectML).\n";
