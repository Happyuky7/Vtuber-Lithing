# Changelog

## 1.1.1

- Updates: leaving the Beta channel really goes back. On a beta with the channel set to **Stable**, **Check for updates** offers the latest stable version even when it is older ("Back to the stable version"), and installs it keeping your avatars and settings. Android cannot install an older version over the app: there the app says so and stays on the beta until the next stable release. On the Beta channel nothing changes: you get the newer of the latest beta and the latest stable.
- Updates: when the app has found a newer version that is not installed yet (left with **Remind me later**, or the dialog just closed), it offers it again at the next start instead of waiting up to 12 hours for the next automatic check. A skipped version stays skipped.
- Security: the `zip` library is 9.9.0 (Dependabot: zip cloaking, symlink and AES alerts), and the updater no longer pulls in the old zip 4 it only needed for v1-style update bundles.

## 1.1.1-beta.2

Pre-release on the **Beta** update channel, to try going back from a beta to the stable version.

- Updates: leaving the Beta channel really goes back. On a beta with the channel set to **Stable**, **Check for updates** offers the latest stable version even when it is older ("Back to the stable version"), and installs it keeping your avatars and settings. Android cannot install an older version over the app: there the app says so and stays on the beta until the next stable release. On the Beta channel nothing changes: you get the newer of the latest beta and the latest stable.

## 1.1.1-beta.1

Pre-release on the **Beta** update channel, to try the Beta channel itself.

- Updates: when the app has found a newer version that is not installed yet (left with **Remind me later**, or the dialog just closed), it offers it again at the next start instead of waiting up to 12 hours for the next automatic check. A skipped version stays skipped.
- Security: the `zip` library is 9.9.0 (Dependabot: zip cloaking, symlink and AES alerts), and the updater no longer pulls in the old zip 4 it only needed for v1-style update bundles.

## 1.1.0

### New

- **Update channels**: **Settings → Updates → Channel** chooses **Stable** or **Beta**. Beta also offers pre-releases (such as 1.1.0-beta.1) and always takes the newer of the two.
- **Calibration profiles**: save the tracking calibration per situation (day, night, glasses…) and switch in one click. A built-in **Default** profile is always there.
- **VRMA animations**: import `.vrma` clips per avatar and play them over tracking from a hotkey. Extensions can play them too (SDK 1.1.0).
- **VRChat (OSC, Beta)**: **Editor → Stream → VRChat (OSC)** sends your webcam face tracking to VRChat on desktop as VRCFaceTracking parameters, without a headset or VRCFaceTracking.
  - With VRChat on the same PC, the app reads the worn avatar's own OSC config and sends exactly what it uses: float and binary parameters, VRCFury's renamed copies, and the eye/lip tracking switches face tracking avatars need. The worn avatar is found in VRChat's log and named in the status line.
  - An avatar without face tracking parameters gets a warning (nothing on it would move).
- **Android native tracking engine (Beta)**: face and hand tracking run natively on the phone, with the web tracker as fallback.
- **Accessibility**: a new **Settings → Accessibility** page with reduced motion and a global **Text size** (on Android it can follow the system).
- **Settings → About**: license, credits, third-party notices, links, stores and support. **Report a problem** opens the website's report page.

### Design

- Desktop: Settings in categories with a sidebar, styled drop-down lists (language flags, colour swatches), filled slider tracks, tooltips on icon buttons, HUD keycaps, a new tutorial, the Stream tab and the VTube Studio screen in the same design.
- Android: a native app structure with a bottom navigation bar, settings pages, line icons, touch feedback, a smoother bottom sheet, dark system bars and edge-to-edge layout. Sliders no longer move while scrolling, and PC-only options are hidden.
- **Center** straightens and re-centres the avatar and keeps the zoom.
- Long names in drop-downs (a microphone such as "Voicemeeter Out B1 (VB-Audio …)") end in an ellipsis instead of running past the panel.

### Tracking

- Eyes: a smile or a look to the side no longer reads as a wink; real winks work again in a dim room with glasses; looking down no longer reads as both eyes closing.
- Hands: no more phantom hands in a dim room; a real hand is picked up even when a dim camera delivers few frames. The Debug tab says why a hand is ignored.
- The native engine (desktop and Android) has the same eye and hand fixes, and its low light filter keeps the camera's proportions.
- The microphone mouth runs in real time, so a phone at 30 FPS opens the mouth as much as a PC at 60.

### PNGTuber

- Profiles are saved on desktop again (the thumbnail of a sprite failed before the save).
- The microphone selector is back, and changing it restarts the microphone.
- Only the settings a sprite uses are shown; no Debug tab.
- The sprite is placed with the position sliders only; it can no longer be dragged by accident, also while streaming.
- Android: a recording now shows the PNGTuber's picture.
- Switching from a VRM preview to a PNGTuber no longer shows both.

### Android

- The app asks for the microphone permission itself the first time the microphone mouth, a PNGTuber or a recording with sound needs it.

## 1.0.0

First stable release of Vtuber-Lithing.

### Native tracking engine (Beta)

- New optional engine under **Tracking → Experimental → Tracking engine**. Face and hand detection run in Rust with ONNX Runtime, outside the app's web view, so a game keeping the PC busy slows tracking down less. The web engine stays the default.
- On Windows it runs on the GPU with DirectML (any DirectX 12 graphics card) and moves to the CPU while a game keeps the GPU busy. The Linux packages include it too, running on the CPU.
- It opens the camera itself and applies the same low-light, overexposure and glasses filters as the web engine. Tongue and cheek calibration are captured in Rust; the phone camera keeps using the web engine.
- **Keep frame rate**: stops the webcam from lowering its frame rate in low light (many drop to 15 FPS in a dark room). The camera's own settings come back when tracking stops; virtual cameras are left alone.

### Tracking

- Body sway: the torso leans and the hips shift to follow where the face sits in the frame, and leaning towards the camera bends the torso forward.
- Eyes: winks are separated from blinks, the eye pairing is learned automatically, blink thresholds are calibrated to the user's open eyes (including with glasses), and gaze follows the more open eye.
- Hands: both hands are tracked at the same time, arms are placed with two-bone IK in front of the body relative to the user's face, the wrist follows the hand's orientation, and every finger joint bends from 3D landmarks.
- Motion prediction (on by default): the head, eyes and mouth carry on smoothly between camera detections and are followed by a spring instead of easing towards each detection, so there are no surges at the detection rate on high refresh displays and about 30 ms less delay.
- Face and hand detection run together on a worker thread on desktop (Tracking → Detection thread), so detections no longer pause the render; both still come from the same camera frame and are applied in the same frame. When a game keeps the GPU busy (the browser serves a worker's GPU work last, so detections there waited hundreds of milliseconds), detection moves back to the main thread and returns to the worker once it answers promptly again.
- **Calibrate pupils** (experimental): a guided dialog, one step at a time, where the user presses **Capture** (or Space) once looking at each dot, and a step that did not come out is asked for again. **Automatic pupils** (experimental) learns the gaze centre and range while the app is in use, with no steps. With either, the gaze holds still while an eye is closing.
- Leaving the tracking screen (**Back**) cancels any calibration still running: countdowns stop, the pupil dialog closes and late captures are dropped.
- Cheek puff calibration next to the tongue calibration. Both give three seconds (**Get ready…**) to get into the pose before capturing, and the cheek capture warns when the camera saw almost no difference between relaxed and puffed cheeks (usually low light). A wink or closed eyes no longer switch the cheek puff off.
- Perfect Sync: **Stabilise in low light or with glasses** (on by default) calms the jitter of the shapes and learns the face's resting level while low light or glasses mode is on, so a face at rest no longer twitches or holds half expressions.
- Perfect Sync: an ARKit avatar's per-side cheek puffs and tongue directions are driven too.
- The render FPS cap is exact on high refresh displays (60 FPS on a 320 Hz monitor was 53), and **Match display** replaces Unlimited.
- Adaptive performance now steps down render size, render FPS, spring bone rate, then hand and face rates when the PC is busy, and back up when there is room.
- Debug tab: frame time breakdown (p50 / p95 / max per stage), the camera's real frame rate with a hint when low light lowers it, render FPS against the display rate, detection thread and latency, and the automatic performance level. **Record a 20 s diagnostic** saves the face's numbers (no image) to a JSON file the user chooses, to attach to bug reports about winks, blinks, cheeks or the tongue.

### Privacy

- A warning comes up before any view shows the real camera image (the Debug tab's camera and the tongue detector's mouth crop, the Android phone-camera preview): your face would be visible on screen and in any stream or screen capture of the window. **Show camera** allows it until the app closes, **Cancel** keeps the image hidden while tracking carries on, and **Don't ask again** turns the warning off (**Settings → Privacy → Warn before showing my camera image** turns it back on). The phone-camera page now opens with its preview hidden.
- **Settings → Privacy → Show debugging tools** (on by default): off hides the Debug tab, the Android menu entry, the landmarks overlay on the stage and the HUD's FPS counters, and closes the Debug tab if it is open.

### Files and data

- Avatars, 3D models, images and backgrounds the user opens are copied into `library/` in the data folder (the original is never moved or changed). **Settings → Imported files** lists them, shows which ones a profile uses and frees their space (**Remove**, **Remove unused files**).
- With **Copy imported files into the app library** off, the app loads the original and records its path in `allowed-files.json`. Either way the app only reads files picked in its own file dialog; plugins and page code cannot read other files on disk.
- The first start after updating shows a one-time system confirmation listing the files saved profiles already used, so they keep loading once allowed.
- Windows: the uninstaller deletes `%APPDATA%\VtuberLithing` only when **Delete the application data** is ticked. A data or plugins folder moved elsewhere in Settings is kept; one moved inside the default folder is deleted with it.
- Linux: the WebKitGTK profile (preferences, profiles, cache) now lives in the data folder; the first start moves it there from the old identifier folder.

### Live2D with VTube Studio

- New avatar type **Live2D (via VTube Studio)** on desktop: VTube Studio draws the model and Vtuber-Lithing sends it the face tracking (head, eyes, gaze, mouth, brows) through VTube Studio's plugin API (port 8001 by default). Permission is asked once inside VTube Studio and remembered.
- Named Live2D profiles, one per model, each with its own tracking settings. A profile links to one of the models VTube Studio lists (the loaded one the first time) and loads it when the profile opens.
- A screen of its own instead of the avatar editor: an anime-girl preview drawn from the values sent, the camera, tracking engine, glasses and low-light modes, eye openness and the calibrations, a **Microphone** card that helps the mouth from the voice (the wider of the camera's and the microphone's opening is sent), and a gaze intensity slider.
- Connection states on screen; when VTube Studio is not found the app retries every few seconds, and **Try again** asks again after a refused permission.

### Devices

- Cyan is the new default accent color, matching the logo; purple stays available in Settings.
- The welcome tutorial waits on its permissions step until the camera or microphone has really opened, which also works on Android and WebView2, where device names stay hidden.
- Android: scene recordings have no background by default (WebM with transparency); the **With background** button records the stage color as MP4 instead.
- Android: recordings are saved in `Documents/Vtuber-Lithing/Recordings`, next to the rest of the app data.
- Android: hand tracking can be turned on in every performance preset and is on in the quality preset.
- Android: **Scan the PC's QR** on the phone-camera page reads the pairing QR the desktop shows, fills the address, port and code, and connects.
- Android: the hardware Back button closes dialogs, studios, settings and panels one at a time, then returns home.
- Android: Settings shows the public storage folders and **Restore backup** again; desktop-only options (virtual camera, hotkeys, detection thread) are hidden and PC wording is adapted for phones.
- Android: Accessory Studio and Throwables load your own GLB/GLTF models, and the eye diagnostic is saved to `Documents/Vtuber-Lithing/Diagnostics`.
- The WebView menu (reload, inspect) no longer opens on right click, and release builds ignore the reload and DevTools shortcuts.
- Permission buttons for the camera and microphone on the home screen and in the editor.
- The selected microphone is kept when tracking starts or the device list refreshes, falls back to the default device when it is missing, and no longer reads silence on first load.

### Avatars

- Export an avatar's settings to JSON and import them into another avatar or an updated model; **Export everything** also carries devices, performance and app-wide settings.
- Accessory Studio: adjustable chin strap length for the military helmet.

### Plugins and updates

- Third-party plugin panels have their own **Plugins** tab, shown only while a plugin with a panel is enabled; the **Modules** tab is now only for the built-in modules.
- Extension SDK 1.0.0 (runtime contract `1.0.0`, `api.sdkVersion`): plugins declare the `sdkVersion` they need and the app refuses ones built for a newer or a different major contract. New capabilities `expressions` (hold avatar expressions on top of tracking), `network` (native HTTP to localhost, the private LAN, `*.local` and hosts the user approves; free of CORS and of Android's cleartext block), `hotkeys` (system-wide shortcuts on desktop) and `overlay` (floating stage elements and modals drawn by the app). Plugins can ask for consent before they load, disable themselves, react to stream mode, scene mode, recording and the Android app going to the background, and get a few seconds to clean up when the window closes. Enabling a plugin shows its consent text, permissions and internet hosts first.
- Android: plugins install from **Settings → Plugins → Install .zip extension** through the system file picker (into `Documents/Vtuber-Lithing/Extensions`); their panels appear under **Modules**.
- Deleting an enabled plugin now stops it straight away.
- Self-updating: at startup (at most every 12 hours) and on demand from Settings, the app asks the project's update server for a newer official release (never a pre-release). On Windows (installer) and Linux (AppImage), **Update now** downloads it, checks its signature and restarts into the new version; on Android it downloads the signed APK, checks it and hands it to the system installer; elsewhere it opens the download page. An update without a valid signature is never installed, and the project can pause updates or replace its signing key in a security incident; the app then says so. A version can be skipped, and the check turned off.

### Project

- Unified the product name as Vtuber-Lithing across the documentation and license.
- Linux packages (AppImage, .deb and .rpm) built in Docker with `Dockerfile.linux`, so they can be produced from Windows.
- New app identifier `com.happyuky7.vtuber-lithing` (Android package `com.happyuky7.vtuber_lithing`). On Windows and Linux the data of earlier builds is moved to the new folder on first launch.
- Desktop data lives in one folder named `VtuberLithing` (`%APPDATA%\VtuberLithing` on Windows, `~/.local/share/VtuberLithing` on Linux) instead of folders named after the identifier; what earlier builds saved is moved there on first launch. Settings → Storage locations can move the data folder and the plugins folder elsewhere: the app restarts and moves the files, with no reinstall.
