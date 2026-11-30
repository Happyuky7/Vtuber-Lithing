<div align="center">

![Vtuber-Lithing — lightweight real-time VTuber tracking](.github/assets/banner.jpg)

# Vtuber-Lithing

**Lightweight real-time VTuber tracking for VRM avatars and PNGTubers.**

Your webcam and microphone drive your avatar's face, eyes, mouth and hands — on Windows, Linux and Android, with no account and no cloud.

[![Version](https://img.shields.io/badge/version-1.1.0-06b6d4.svg)](https://github.com/Happyuky7/Vtuber-Lithing/releases)
[![License](https://img.shields.io/badge/license-Community_License-06b6d4.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20Android-22d3ee.svg)](#download)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Three.js](https://img.shields.io/badge/three.js-three--vrm-000000?logo=threedotjs&logoColor=white)](https://threejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Rust](https://img.shields.io/badge/Rust-native_engine-orange?logo=rust)](https://www.rust-lang.org)
[![Languages](https://img.shields.io/badge/i18n-10_languages-22d3ee)](#features)
[![Discord](https://img.shields.io/badge/Discord-community-5865F2?logo=discord&logoColor=white)](https://discord.gg/shbsVYdBpJ)

[**Website**](https://vtuber-lithing.happyuky7.com/) · [**Download**](https://vtuber-lithing.happyuky7.com/download) · [**Documentation**](https://vtuber-lithing.happyuky7.com/docs/guide/installation) · [**Discord**](https://discord.gg/shbsVYdBpJ) · [**Author's website**](https://happyuky7.com/) · [**Official repository**](https://github.com/Happyuky7/Vtuber-Lithing)

</div>

---

Vtuber-Lithing is a lightweight VTuber application for webcam-driven VRM avatars and PNGTubers. It is built with Tauri, TypeScript, Three.js, three-vrm and MediaPipe — no Electron, no React, no cloud services. Created by **Happyuky7**.

## Download

Installers are published on the [Releases page](https://github.com/Happyuky7/Vtuber-Lithing/releases):

| Platform | File |
| --- | --- |
| Windows 10/11 (x64) | `Vtuber-Lithing_1.1.0_x64-setup.exe` |
| Windows 10/11 (x64), silent or managed installs | `Vtuber-Lithing_1.1.0_x64.msi` |
| Linux (x64), any distribution | `Vtuber-Lithing_1.1.0_amd64.AppImage` |
| Linux (x64), Debian/Ubuntu | `Vtuber-Lithing_1.1.0_amd64.deb` |
| Linux (x64), Fedora/openSUSE | `Vtuber-Lithing-1.1.0-1.x86_64.rpm` |
| Android (arm64) | `Vtuber-Lithing_1.1.0_arm64.apk` |

The same official installers are also on [itch.io](https://happy7.itch.io/vtuber-lithing) and [BOOTH](https://happyuky7.booth.pm/items/9225081).

The Windows installer is not code-signed yet, so SmartScreen may show an "unknown publisher" warning. Choose **More info → Run anyway** if you downloaded it from the official Releases page, itch.io or BOOTH.

**Linux status: preview.** The Linux packages are built and run, but get less testing than Windows. The native tracking engine (Beta) is included and runs on the CPU (DirectML GPU acceleration is Windows-only). The virtual camera is Windows-only.

## Screenshots

<p align="center">
  <img src=".github/assets/screenshots/avatar-studio.png" alt="Avatar studio: expressions, tracking and avatar settings next to the avatar" width="100%" />
</p>

<table>
  <tr>
    <td width="50%"><img src=".github/assets/screenshots/home.png" alt="Home screen with saved avatar profiles" /><br /><sub>Home: profiles for each avatar, camera, microphone and performance</sub></td>
    <td width="50%"><img src=".github/assets/screenshots/stream-mode.png" alt="Stream mode with a transparent background" /><br /><sub>Stream mode: transparent background for OBS Window Capture</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/assets/screenshots/stream-settings.png" alt="Stream and OBS settings" /><br /><sub>Stream / OBS settings: alpha or chroma background</sub></td>
    <td width="50%"><img src=".github/assets/screenshots/android.png" alt="The Android app" /><br /><sub>The Android app</sub></td>
  </tr>
</table>

<sub>Avatar in the screenshots: original 3D model 「響狐リク」(Liqu) © 2018 ラクリハウス ([BOOTH](https://kar.booth.pm/items/1148939)), #Liqu_vrc. It is not included with the app, and its creator is not affiliated with Vtuber-Lithing.</sub>

## Features

- **VRM 0.x and 1.0 avatars** with per-avatar profiles, thumbnails, framing, lighting and shortcuts.
- **PNGTuber mode** driven by the microphone and face tracking.
- **Face tracking**: head rotation, body sway that follows where you sit in the frame, gaze, blinks and independent winks (glasses mode included), mouth and expressions.
- **Perfect Sync**: avatars that ship face-tracking shape keys (ARKit / VRoid Perfect Sync, SRanipal or VRCFaceTracking Unified Expressions names) are detected and their shapes driven directly, including cheek puff, jaw sideways and the tongue, which is read from the camera image.
- **Microphone mouth** assistance, usable on its own in the ultra-light mouth-only mode.
- **Hand tracking** for one or two hands: arms placed with IK in front of the body, wrist orientation and per-joint finger bending.
- **Calibration profiles**: save the tracking calibration per situation (day, night, glasses…) and switch in one click.
- **VRM animations**: import `.vrma` clips per avatar and play them over tracking from a hotkey.
- **VRChat (OSC, Beta)**: send your webcam face tracking to VRChat on desktop as VRCFaceTracking parameters; with VRChat on the same PC the app follows the worn avatar's own parameters.
- **Accessory Studio**: attach props to the head, hands, chest or scene and edit them in a 3D scene view.
- **Stream ready**: transparent or chroma-key backgrounds for OBS, Stream mode, and an on-demand virtual camera for Discord and conferencing apps (Windows; requires the OBS virtual camera driver).
- **Camera privacy**: before any view shows your real camera image (the Debug tab's camera and mouth crop, the Android phone-camera preview), the app warns that your face will be visible on screen and in any capture of the window; tick **Don't ask again** or turn off **Settings → Privacy → Warn before showing my camera image** to skip it.
- **Hide debugging tools**: turn off **Settings → Privacy → Show debugging tools** to remove the Debug tab, its stage overlay and the HUD's FPS counters, so none of them can be opened by accident on stream.
- **Portable settings**: export an avatar's settings to JSON and import them into another avatar or a newer version of the model, or export everything, including devices and app-wide settings.
- **Performance presets** for low-end PCs, gaming streams, balanced use and high quality.
- **Modules and plugins**: official modules ship with the app and update with it (accessories, collisions, throwables, stream integrations, virtual camera, SDK explorer); third-party plugins built with the Vtuber-Lithing SDK install from ZIP files and get their own **Plugins** tab.
- **Accessibility**: reduced motion and a global text size (on Android it can follow the system).
- **Updates**: the app checks the project's update server for a newer official release (**Stable** or **Beta** channel); **Update now** downloads it, checks its signature and installs it (Windows installer, Linux AppImage and Android). Nothing is installed without asking, and the check can be turned off in Settings.
- **Languages**: English, Spanish, Portuguese (Brazil), French, German, Italian, Japanese, Korean, Russian and Simplified Chinese.

## Quick start

1. Choose the language, camera, microphone and performance profile. If the device lists are empty, use **Allow camera and microphone**.
2. Load a VRM avatar, create a PNGTuber, or open an existing profile.
3. Start **Tracking** and calibrate while looking forward with a neutral posture.
4. Adjust head, body, gaze, mouth, hands, lighting and framing.
5. Enter **Stream mode** and capture the window in OBS, or turn on the virtual camera.

Default shortcuts (configurable in Settings):

- `R`: reset avatar position and pose.
- `C`: center the avatar's face without resetting its orientation.
- `K`: start the three-second tracking calibration.
- `F9`: show or hide the application interface.
- `F10`: enter or leave Stream mode.

### Moving settings to an updated avatar

1. Open the old avatar and, under **Avatar → Copy settings to another avatar**, choose **Export JSON**.
2. Load the new VRM file.
3. Choose **Import JSON** and select the exported file.

**Export JSON** keeps the camera, microphone and performance choices of the PC that imports it. **Export everything** also carries those and the app-wide settings. Saved profile files from the `avatar-profiles` data folder can be imported the same way.

### Perfect Sync shapes (cheeks, tongue and more)

VRM expressions have no cheek or tongue shape. When an avatar carries its own face-tracking shape keys, the **Expressions** tab shows them under **Face tracking shapes (Perfect Sync)** and suggests a drive mode:

- **VRM expressions**: the classic mapping (default for every avatar).
- **Perfect Sync**: every recognised shape follows your face directly; mapping rows that would move the same parts are turned off.
- **Hybrid**: the VRM expressions keep the mouth and eyes, while the tongue, cheeks, jaw sideways, pout and brows are driven directly.

Recognised names: ARKit's 52 blendshapes (`eyeBlinkLeft`, `jawOpen`, `cheekPuff`, `tongueOut`…, also with prefixes such as `blendShape.cheekPuff` or `_L`/`_R` suffixes), SRanipal (`Eye_Left_Blink`, `Cheek_Puff_Left`, `Tongue_LongStep1`…) and Unified Expressions (`EyeClosedLeft`, `CheekPuffLeft`, `TongueOut`…). Each shape has its own gain, threshold and curve; the neutral-face capture applies to them too. The tongue is detected from the mouth area of the camera image (see **Tongue calibration**), since MediaPipe's own tongue score rarely moves.

#### Adding `cheekPuff` and `tongueOut` to a VRoid model in Blender

1. Install the [VRM Add-on for Blender](https://vrm-addon-for-blender.info/) and import the `.vrm` (**File → Import → VRM**).
2. Select the face mesh (on VRoid models `Face`, or the body mesh if the head is merged) and open **Object Data Properties → Shape Keys**. Make sure `Basis` exists.
3. Click **+** to add a shape key, rename it exactly `cheekPuff`, set its **Value** to 1, enter **Edit Mode** and push the cheek vertices outwards (Proportional Editing with a small radius helps). Leave Edit Mode.
4. Add another shape key named `tongueOut`. VRoid's tongue is part of the face mesh: select its vertices (**L** over the tongue in Edit Mode) and move them forward and slightly down out of the mouth. If the model has a separate tongue mesh, add the `tongueOut` key on that mesh instead (the same name on several meshes is driven together).
5. Optional: `jawLeft`, `jawRight`, `mouthPucker`, `tongueLeft`/`tongueRight`/`tongueUp`/`tongueDown` (Unified Expressions names) and the rest of the 52 ARKit names work the same way.
6. Set every new key's value back to 0 and export with **File → Export → VRM**. Shape keys do not need a VRM expression (BlendShape clip) to be picked up.
7. Load the exported VRM: the Expressions tab reports the shapes it found; choose **Hybrid** to keep your VRM expressions for the mouth and eyes.

Without Blender, a cheek or tongue expression made in the **Expression Studio** from existing shapes can be driven by the **Cheeks & tongue** mapping rows instead.

## OBS

Use Window Capture. Transparent mode is recommended when the operating system and OBS capture method preserve alpha; chroma presets remain available when transparency is not supported. The native title bar stays visible in Stream mode so the window can still be moved, minimized and closed.

## Performance

Tracking, hand detection, spring bones, collisions and optional modules can be disabled independently. The ultra-light mouth-only mode skips camera inference, hand tracking, secondary motion and collisions while keeping microphone-driven mouth movement.

Official modules are imported on demand and add no runtime work while disabled. Installed third-party plugins are also activated only when explicitly enabled.

## Application data

Installation and data paths are resolved at runtime by the operating system. **Settings → Storage locations** shows the exact paths on the current computer.

- Preferences and avatar profiles live in the application WebView storage (on Windows and Linux inside the data folder), with a JSON copy of each profile in the application data directory (`avatar-profiles/`).
- Installed plugins are extracted under the application data directory in `extensions/` (on Android, `Documents/Vtuber-Lithing/Extensions`).
- Avatars, models and images you open are copied into `library/` in the data folder (the original is never moved or changed); **Settings → Imported files** lists them and frees their space. With copying turned off, the app loads the original and records its path in `allowed-files.json`: the app only reads files you picked in its own file dialog.
- On Android, recordings are saved to `Documents/Vtuber-Lithing/Recordings` and app data is mirrored to `Documents/Vtuber-Lithing`.

On Windows the uninstaller removes the default data folder (`%APPDATA%\VtuberLithing`) only when **Delete the application data** is ticked; a data or plugins folder moved elsewhere in Settings is never deleted. On Linux and Android, uninstalling may leave user data behind.

On its own, the application only checks for updates (the project's update server and its security notices, at most every 12 hours) and the extension list on the website; installers are downloaded from GitHub Releases only after **Update now**. Turn off **Check for updates at startup** in Settings to disable it. Everything else (stream integrations, plugins with network access, the optional hardware survey) only happens when you turn it on. See [PRIVACY_POLICY.md](./PRIVACY_POLICY.md) for the full list.

## Building from source

Requirements:

- Node.js 20 or newer and pnpm 9 or newer.
- Stable Rust; on Windows also the MSVC Build Tools.
- For Android: Android SDK/NDK and a JDK, as required by Tauri 2.

```powershell
pnpm install          # also syncs the local MediaPipe assets
pnpm tauri dev        # run the desktop app
pnpm build            # type-check and build the frontend
pnpm tauri build      # native installers for the current OS
pnpm tauri android build
```

`pnpm dev` runs only the web interface, without native dialogs or other Tauri integrations.

Cargo output goes to the operating-system local application-data directory (`vtuber-lite/cargo-target/`) unless `CARGO_TARGET_DIR` is set. Linux packages (AppImage, .deb and .rpm) are built in Docker, so they can be produced from Windows or macOS:

```powershell
docker build -f Dockerfile.linux --output type=local,dest=builds/linux .
```

The packages are written to `builds/linux/`.

Face and hand tracking models are stored locally under `public/mediapipe` and refreshed with `pnpm sync:mediapipe`. The application never downloads tracking models during normal use.

The native tracking engine (Beta) is [Lithing Native Tracking](https://github.com/Happyuky7/lithing-native-tracking-rs), pulled in by Cargo. Its ONNX models are not in this repository: download `lithing-native-tracking-models-0.1.0.zip` from that [release](https://github.com/Happyuky7/lithing-native-tracking-rs/releases/tag/v0.1.0), unpack it and set `LITHING_MODELS_DIR` to that folder before `pnpm tauri build` (the Docker Linux build downloads and checks them by itself). Without the models the application uses the built-in web tracker.

### Project structure

```text
src/app/                    Application services and UI
src/android/                Android layout, storage and platform helpers
src/pngtuber/               PNGTuber mode
src/extensions/             Official dynamically loaded modules
src/locales/                Application translations
src/sdk/types.ts            Internal runtime contract mirror
src-tauri/                  Native Tauri backend and secure ZIP installer
public/mediapipe/           Local tracking models and WASM assets
scripts/                    Development and asset synchronization scripts
```

## Extension SDK

The application contains only the extension runtime. SDK source, documentation, TypeScript examples, locale templates and packaged samples are published in the [vtuber-lithing-sdk](https://github.com/Happyuky7/vtuber-lithing-sdk) repository as the `vtuber-lithing-sdk` package, with ready-to-build plugins on the [examples repository](https://github.com/Happyuky7/vtuber-lithing-sdk-examples) and the full guide on the website. Each third-party extension must provide its own `locales/en.json` fallback and may include additional languages. The runtime contract is versioned (`api.sdkVersion`, currently 1.1.0); plugins declare the version they need with `sdkVersion` in their manifest.

## Security notice

The installer validates extension identifiers, capabilities, dependencies, entry paths, locale paths, network hosts, the SDK version, archive traversal and extracted size. Before a plugin first runs, the app shows its consent text, permissions and the internet hosts it wants to reach; native HTTP for plugins only reaches localhost, the private LAN, `*.local` and those approved hosts. Extension JavaScript still runs inside the application webview with the same access as the application, so install plugins only from sources you trust. Third-party plugins are installed and used at the user's own risk; the Vtuber-Lithing project is not responsible for external plugin content or damage caused by it.

## License

Vtuber-Lithing ships with a software-specific community license and policy set:

- [LICENSE](./LICENSE): software license for the core application and official releases.
- [CONTENT_POLICY.md](./CONTENT_POLICY.md): allowed and prohibited content, including NSFW/R18 boundaries.
- [AVATAR_AND_ASSET_POLICY.md](./AVATAR_AND_ASSET_POLICY.md): ownership and license rules for avatars, VRM files, textures, props and other assets.
- [PLUGIN_POLICY.md](./PLUGIN_POLICY.md): rules for free and commercial third-party plugins.
- [BRANDING_POLICY.md](./BRANDING_POLICY.md): the name, logos and mascot character, and how you may use them in tutorials, reviews and fan art.
- [PRIVACY_POLICY.md](./PRIVACY_POLICY.md): what the app stores and sends, and what it does not.
- [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md): third-party components bundled with the app and their licenses.

Vtuber-Lithing is an independent project and is not affiliated with, endorsed by or sponsored by the owners of the products it works with. VRM is a trademark of the VRM Consortium; VRoid is a trademark of pixiv Inc.; Live2D and Cubism are trademarks of Live2D Inc.; VTube Studio is a product of DenchiSoft; OBS and OBS Studio are trademarks of the OBS Project; ARKit and iPhone are trademarks of Apple Inc.; Discord, Twitch, YouTube, Windows and Android are trademarks of their respective owners. These names are used only to describe compatibility.

## Contributors ✨

Thanks goes to these wonderful people ([emoji key](https://allcontributors.org/docs/en/emoji-key)):

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://happyuky7.com"><img src="https://avatars.githubusercontent.com/u/58347721?v=4?s=100" width="100px;" alt="Happyuky7"/><br /><sub><b>Happyuky7</b></sub></a><br /><a href="https://github.com/Happyuky7/Vtuber-Lithing/commits?author=Happyuky7" title="Code">💻</a> <a href="#design-Happyuky7" title="Design">🎨</a> <a href="#maintenance-Happyuky7" title="Maintenance">🚧</a> <a href="#translation-Happyuky7" title="Translation">🌍</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

This project follows the [all-contributors](https://github.com/all-contributors/all-contributors) specification. Contributions of any kind welcome!

---

© Copyright Happyuky7 2026 · [Vtuber-Lithing Software Community License](./LICENSE) · Name, logo and mascot covered by the [branding policy](./BRANDING_POLICY.md)

## Special Thanks To

[three.js](https://threejs.org) and [three-vrm](https://github.com/pixiv/three-vrm), the 3D engine and VRM support that draw every avatar.

[MediaPipe](https://ai.google.dev/edge/mediapipe), the face and hand landmark models behind the tracking.

[Tauri](https://tauri.app), the lightweight framework that runs the app on Windows, Linux and Android.

[ONNX Runtime](https://onnxruntime.ai), which powers the native tracking engine.

[VRM Consortium](https://vrm-consortium.org) and [VRoid](https://vroid.com), for the open avatar format and the tools so many VTubers start with.

## Star History

<a href="https://www.star-history.com/#Happyuky7/Vtuber-Lithing&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Happyuky7/Vtuber-Lithing&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=Happyuky7/Vtuber-Lithing&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=Happyuky7/Vtuber-Lithing&type=Date" />
  </picture>
</a>

---

<div align="center">

**Happy coding!** 💚

</div>
