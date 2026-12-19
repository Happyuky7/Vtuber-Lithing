# Third-party notices

Vtuber-Lithing itself is licensed under the Vtuber-Lithing Software Community
License (see [LICENSE](LICENSE)); that license does not cover the components
below. The application includes or redistributes the third-party components below, each under its own
license. The full license texts ship with each component's source (the npm
package, the crate on crates.io, or the linked project).

Versions are the ones in `pnpm-lock.yaml` and `src-tauri/Cargo.lock` for the
1.0.0 release.

## Bundled in the application

### Web application (JavaScript)

| Component | Version | License | Copyright / source |
|---|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | 0.174.0 | MIT | Copyright © 2010-2025 three.js authors |
| [@pixiv/three-vrm](https://github.com/pixiv/three-vrm) and its packages (three-vrm-core, -materials-mtoon, -materials-v0compat, -materials-hdr-emissive-multiplier, -node-constraint, -springbone) | 3.5.5 | MIT | Copyright (c) 2019-2026 pixiv Inc. |
| [@pixiv/three-vrm-animation](https://github.com/pixiv/three-vrm) (VRMA animation clips) | 3.5.5 | MIT | Copyright (c) 2019-2026 pixiv Inc. |
| [@mediapipe/tasks-vision](https://github.com/google-ai-edge/mediapipe) (JavaScript and WebAssembly runtime in `public/mediapipe/wasm`) | 0.10.x | Apache-2.0 | Copyright Google LLC |
| [@tauri-apps/api](https://github.com/tauri-apps/tauri), [@tauri-apps/plugin-dialog](https://github.com/tauri-apps/plugins-workspace), [@tauri-apps/plugin-opener](https://github.com/tauri-apps/plugins-workspace) | 2.x | MIT OR Apache-2.0 | Copyright (c) 2017 - Present Tauri Apps Contributors |

### Tracking models

| Component | License | Source |
|---|---|---|
| MediaPipe Face Landmarker model (`public/mediapipe/face_landmarker.task`) | Apache-2.0 | Google, https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker |
| MediaPipe Hand Landmarker model (`public/mediapipe/hand_landmarker.task`) | Apache-2.0 | Google, https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker |
| The same two models converted to ONNX for the native tracking engine (Beta, `models/*.onnx` next to the program) | Apache-2.0 | Converted from the files above without retraining; see `models/MODELS.md` |

### Desktop shell and native tracking (Rust)

| Component | License | Notes |
|---|---|---|
| [Tauri](https://github.com/tauri-apps/tauri) (tauri, wry, tao, muda, tauri-plugin-dialog, tauri-plugin-opener, tauri-plugin-global-shortcut) | MIT OR Apache-2.0 (tao: Apache-2.0) | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [Vtuber-Lithing native tracking engine](https://github.com/Happyuky7/lithing-native-tracking-rs) (lithing-tracking, lithing-tauri-plugin) | MPL-2.0 | Copyright (c) Happyuky7. Source code: https://github.com/Happyuky7/lithing-native-tracking-rs |
| [webview2-com](https://github.com/wravery/webview2-rs) | MIT | Bindings to the Microsoft Edge WebView2 runtime, which Windows provides (it is not part of this package) |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT | Copyright (c) Microsoft Corporation. Linked into the native tracking engine through the [ort](https://github.com/pykeio/ort) crate (MIT OR Apache-2.0). ONNX Runtime's own third-party notices: https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt. Windows: linked statically. Linux: Microsoft's official `libonnxruntime.so` (NuGet package Microsoft.ML.OnnxRuntime) ships unmodified next to the app and is loaded at run time, with its LICENSE and ThirdPartyNotices bundled beside it |
| DirectML (`DirectML.dll`, Windows) | Microsoft DirectML license | Copyright (c) Microsoft Corporation. Redistributed unmodified under the license of the [Microsoft.AI.DirectML](https://www.nuget.org/packages/Microsoft.AI.DirectML) package, which allows redistributing the DLL with an application |
| [nokhwa](https://github.com/l1npengtul/nokhwa) | Apache-2.0 | Camera capture for the native tracking engine |
| [mozjpeg](https://github.com/kornelski/mozjpeg-sys) | IJG, Zlib, BSD-3-Clause | This software is based in part on the work of the Independent JPEG Group. |
| [tokio](https://github.com/tokio-rs/tokio), [tokio-tungstenite](https://github.com/snapview/tokio-tungstenite) | MIT | Phone link server |
| [ureq](https://github.com/algesten/ureq), [rustls](https://github.com/rustls/rustls) | MIT OR Apache-2.0 (rustls also ISC) | Network requests made for extensions |
| [ring](https://github.com/briansmith/ring) | Apache-2.0 AND ISC | Cryptography for rustls |
| [webpki-roots](https://github.com/rustls/webpki-roots) | CDLA-Permissive-2.0 | Mozilla's root certificates |
| [zip](https://github.com/zip-rs/zip2) | MIT | Extension packages |
| [keyring](https://github.com/hwchen/keyring-rs), [dbus-secret-service](https://github.com/brotskydotcom/dbus-secret-service) | MIT OR Apache-2.0 | Twitch and YouTube secrets in the system's credential store (Windows and Linux) |
| [serde](https://github.com/serde-rs/serde), [serde_json](https://github.com/serde-rs/json), [base64](https://github.com/marshallpierce/rust-base64), [url](https://github.com/servo/rust-url), [image](https://github.com/image-rs/image), [windows-rs](https://github.com/microsoft/windows-rs) | MIT OR Apache-2.0 | |

The program also links about 340 smaller Rust crates. Almost all of them are
licensed under MIT and/or Apache-2.0; the others use permissive licenses:
Unicode-3.0 (the ICU4X crates), MPL-2.0 (cssparser, selectors, dtoa-short,
option-ext; used unmodified, source on crates.io), BSD-3-Clause, ISC, Zlib,
Unlicense and CC0-1.0. `cargo metadata` in `src-tauri` lists each crate with
its license.

## Not bundled

These are used by, or mentioned in, the app but are not part of this package:

- **Microsoft Edge WebView2 Runtime** (Windows) and **WebKitGTK** (Linux): the
  system web view the app runs in.
- **OBS Studio**: the virtual camera uses the virtual camera driver an OBS
  Studio installation provides. OBS Studio is GPL-2.0 software by the OBS
  Project; Vtuber-Lithing does not include any of it.
- **Live2D Cubism** and **VTube Studio**: Live2D models are animated by VTube
  Studio through its public API. Neither the Cubism SDK nor VTube Studio is
  included.
- Avatars, models and images you load stay under their own licenses and terms
  (see [AVATAR_AND_ASSET_POLICY.md](AVATAR_AND_ASSET_POLICY.md)).

## Apache License 2.0 notice

The MediaPipe runtime and models are distributed under the Apache License,
Version 2.0. You may obtain a copy of the License at
http://www.apache.org/licenses/LICENSE-2.0. Unless required by applicable law
or agreed to in writing, software distributed under the License is distributed
on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either
express or implied. The converted ONNX models are a modified form (format
conversion only) of the original MediaPipe models.
