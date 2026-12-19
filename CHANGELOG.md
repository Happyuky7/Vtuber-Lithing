# Changelog

## 1.2.0-beta.1

Pre-release on the **Beta** update channel, 2026-12-11.

- Fixed: **VRM 1.0 avatars** loaded with both arms raised straight up and stuck there, while the same avatar exported as VRM 0.x was fine. VRM 1.0 models are laid out facing the other way inside, and the app's own poses were only written for VRM 0.x. Now VRM 1.0 avatars stand in the same relaxed pose (the arm angle setting included) and follow you the same way as VRM 0.x ones: nodding, tilting the head, leaning and swaying no longer go the opposite way, the arms rest down again when a tracked hand is lost, a held prop's arm rests correctly without hand tracking, and a new sword accessory leans the same way. VRM 0.x avatars behave exactly as before.
- Modules: redesigned to match the app (Settings, the Stream tab and VTube Studio screen from 1.1.0). Every module panel in **Editor → Modules** now uses the same cards, uppercase section headers, switches, styled drop-down lists and sliders with a filled track and a value box: Throwables Playground's size and speed and Avatar Collisions' object limit are sliders, objects and rules sit in cards, and play/delete are icon buttons with a tooltip and a name for screen readers. Stream Integrations shows the Twitch and YouTube state as a coloured chip, its rules have a switch, a labelled event and platform ("Any platform" instead of "*"), and the test and activity log are tidied up; the OBS WebSocket panel shares that look (section headers, a named switch per scene rule, icon buttons to try a scene or delete, **Connect** as the main button, port and password side by side). Hand Props picks the hand with a segmented control. The Modules list says when the extension system is off and where to turn it on.
- Modules: changing the language while the app was still starting (for example in the welcome tutorial) could create Accessory Studio, Hand Props, Avatar Collisions and Throwables Playground twice; the extra copy stayed in **Editor → Modules** and kept running after the module or the whole extension system was turned off. Each module now runs once, and turning the extension system off removes them all. Works at narrow and wide sidebar widths and on Android; nothing changes in how the modules behave or what they save.
- **Experimental** (**Editor → Tracking → Experimental**, off by default):
  - **Axis lock when moving or rotating**: hold **X**, **Y** or **Z** while dragging the avatar to change that axis only, as in Blender. Moving (left drag): X moves it sideways with a horizontal drag, Y up and down with a vertical drag, Z in depth with a vertical drag (drag down to bring the avatar closer). Rotating (right drag): X turns it with a vertical drag, Y and Z with a horizontal one. A coloured badge next to the cursor shows the locked axis, and the axis can change mid-drag without a jump. During any drag, X, Y and Z only lock the axis: an expression, outfit or other key on the same letter does not fire. The normal drag and **Shift + right drag** work as before. Desktop only.
  - **Turn the head like me**: the avatar turns its head (and the body that follows it) the same way as you instead of mirroring you. Gaze/winks and hands keep their own mirror switches.
- Camera busy in another app: when the camera cannot start because another program holds it, the status (and the first-run assistant's camera step) names that program and says how to free it, for example "Zoom is using the camera: leave the call or turn off the camera in Zoom", or for OBS Studio to deactivate its Video Capture Device source or use this app's virtual camera instead. Known apps get their own advice (OBS, Streamlabs, XSplit, Zoom, Teams, Discord, Skype, Webex, browsers such as Chrome, Edge and Firefox, VTube Studio, VSeeFace, Warudo, Animaze, NVIDIA Broadcast, Camo...); others are shown by their program name. **Tracking → Experimental → Who is using my camera?** checks at any time. Windows reads what the system records for its camera privacy settings, Linux the processes that have a camera open; it only informs (nothing is closed) and nothing leaves the computer.
- Hand tracking: **Calibrate hands** (experimental, Tracking → Hand tracking). Hold both hands up beside your face at chin height, palms to the camera, and press Capture: the avatar's hand height, reach and depth are fitted to your body, camera and distance. Works with both tracking engines, is part of the calibration profiles, and can be forgotten at any time; without it hands move exactly as before.
- Security: the Twitch sign-in tokens and the YouTube API key move to the system's credential store (Windows Credential Manager, the Secret Service on Linux) instead of the app's web storage; a login saved by an older version moves there the first time it is used, and the old copy is deleted only once the store has it. Where no store is available (Android for now, or Linux without a Secret Service) they stay in the app's private storage as before, so no login is lost. Stream Integrations says where they are kept.
- PNGTuber expressions (experimental): **Avatar → PNGTuber → Expressions** takes a sprite set per emotion (happy, angry, sad, surprised; only the idle image is needed). Switch with its button or a key you assign (press again to go back to normal). Rigs without expressions behave as before.
- PNGTuber accessories (experimental): **Avatar → PNGTuber → Accessories** draws images over (or behind) the sprite, such as a hat, glasses or something in your hand. Each one has position, size and rotation, follows the bounce, and is shown or hidden with its own key; several can share a key.
- PNGTuber stream reactions (experimental): each **Stream Integrations** rule has a **PNGTuber reaction**: jump, particle burst or an emotion for a few seconds. A rule with **Count** 0 only makes the PNGTuber react. While a PNGTuber is on screen the **Modules** tab stays available for these rules.
- PNGTuber: **Follow the head** (experimental, off by default): **Avatar → PNGTuber → Follow the head** makes the sprite tilt and shift a little with your head, accessories included. It is optional and light: only when it is on does the camera open, at a small size (320×240 requested, 15 FPS) with about 12 face detections a second, head pose only (no hand tracking); the sprite's own smoothing fills the gaps. Tilt, shift and smoothing are set per PNGTuber; with no face in view the sprite settles back. Voice-only PNGTubers work exactly as before and never open the camera. Follows **Turn the head like me**.
- Stream Integrations works on its own: it no longer needs Avatar Collisions and Throwables Playground, so a PNGTuber-only setup can use stream reactions. Without Throwables, rules that throw objects skip the objects (the activity log and the panel say so) and still run their PNGTuber reaction; turning Throwables on or off no longer turns Stream Integrations off or disconnects it.
- VRChat (OSC): **Expressions to avatar parameters** (experimental, **Editor → Stream → VRChat (OSC)**). For avatars without face tracking, map the app's expressions (happy, angry, surprised, the ones on hotkeys or gestures) to the worn avatar's own parameters, picked from its OSC config: a menu toggle or bool (true while shown), an int (a number while shown, another when it ends) or a float (scaled by how strongly the expression shows). The off value is sent when the expression ends. A toggle or int turns on at half strength and off below about a third, so an expression hovering in between does not flicker it. Saved per VRChat avatar; needs VRChat on this PC. Without a mapping nothing changes, and face tracking avatars keep working (both can be used together).
- OBS WebSocket (experimental, new module, off by default): connects to the WebSocket server built into OBS 28 and later (**Tools → WebSocket Server Settings**; address, port and password in **Modules → OBS WebSocket**, OBS may run on another PC in your network, also from Android). Hotkeys put a chosen scene on air, Stream mode can switch to one scene when entered and another when left, and while a chosen OBS scene is on air a 3D expression stays on (a PNGTuber shows an emotion for a few seconds). The status line says whether it is connected, the password is wrong or OBS is not found, and it reconnects on its own. The password is kept in the system's credential store, like the Twitch and YouTube secrets. Nothing connects until you press **Connect**.
- Stream reactions → avatar animations (experimental): each **Stream Integrations** rule has an **Avatar animation**: none, or one of the current 3D avatar's VRMA clips (**Expressions → Animations**). A channel-point redeem, bits, a sub, a raid, a Super Chat or a chat command then plays that clip, with the rule's cooldown and the most specific rule winning as before; the activity log shows "→ Animation: <name>". If the current avatar does not have that clip, or no 3D avatar is on stage, the animation is skipped and the log says why. Rules saved before play no animation.
- PNGTuber: **Vowel mouths** (experimental, off by default): **Avatar → PNGTuber → Vowel mouths** gives the normal sprite set a talking frame per vowel (A, I, U, E, O, each with an optional blinking frame), picked from your voice on the microphone. Add only the vowels you have: a missing one uses the normal talking frame. A short hold keeps the mouth from flickering (**Shape hold**), and **Voice** adjusts it for deeper or higher voices; the panel shows the vowel it hears. Expressions keep their own talking frame. Light: a second analyser on the microphone already open, read about 30 times a second only while it is on; no camera. Rigs without it behave as before.
- PNGTuber vowel mouths: better with high voices. With a woman's voice and Voice at 1.0, O was taken for A about half the time; formants are now found from the voice's harmonics, so O, A and the rest hold up across low, adult and child-like voices. New **Auto (from my voice)** under **Voice**: each time the PNGTuber starts it listens to the pitch of your first couple of seconds of speech and sets Voice for it (the panel shows the pitch and the value); moving the slider turns Auto off. On for new rigs and for rigs whose Voice was never moved. It is a few thousand additions per analysis, only while you talk.
- **Camera assistant** (experimental, off by default; **Editor → Tracking → Experimental**): while tracking, a small hint in the corner of the stage warns about low light, a bright light behind you, a face too far from the camera, a camera delivering few frames a second or slow face detection, one problem at a time, and says what to change (turn on a light in front of you, move closer, choose a 30 FPS camera mode or a lower resolution, turn on **Improve low-light camera** or switch to a calibration profile saved for the dark). Some fixes have a one-click button. A problem must last a few seconds before the hint appears and be gone a few seconds before it leaves, so it does not flicker; **×** hides that hint for 15 minutes. It reads only what tracking already measures, about three times a second, and nothing while tracking is off. It is never shown in stream mode or with the interface hidden, so it never reaches OBS. The native engine supports the frame rate and detection checks only (its picture and landmarks stay in the native tracker).
- Outfit sets (experimental): **Avatar → Outfits** lists the parts of the VRM (each mesh, with its material when a mesh has several, plus shape keys that look like on/off toggles such as "Glasses_off" and that no expression uses). Make named outfits, untick the parts each one hides (glasses, jacket, hat…), and wear one with its button or a key you assign (in-window, like the expression keys; press it again for the full model). Saved per avatar, kept after a restart, and hidden parts are hidden in Stream mode, the virtual camera and recordings too; spring bones and colliders keep working. Avatars without outfits look exactly as before.
- **First-run assistant** (experimental): on a fresh install, once the welcome tutorial closes, an assistant sets things up step by step: avatar type (3D, PNGTuber or Live2D through VTube Studio on PC) → load or create the avatar (with a pointer to VRoid Studio / VRoid Hub when there is none yet) → camera (pick it, allow it on PC, start it and see the face being found while the avatar shows behind) → microphone (optional, with a level meter) → calibrate in one tap → ready for OBS: Window Capture with an Alpha or Chroma key background (chosen right there), the virtual camera on Windows, or on Android scene mode recording and using the phone as the PC's camera, then a button into Stream mode (scene mode on Android). PNGTubers and mouth-only mode skip the camera and calibration; VTube Studio ends with how to capture it in OBS. Every step can be skipped, **Do not show again** is on by default, and **Settings → General → Run the first-run assistant** opens it any time (with a language choice). People upgrading never see it pop up: only a start with no saved settings and no avatars counts as new. Keyboard: Tab stays inside, Enter goes on, Escape closes; it follows Reduce motion and Text size, and Android's Back goes one step back.
- Extension SDK 1.2.0 (runtime contract `1.2.0`): extensions can use the current avatar's outfits. `avatar.outfits()` lists them and `avatar.outfit()` gives the one worn (with `tracking` or `expressions`); `avatar.wearOutfit(idOrName)` wears one by id or name and `avatar.takeOffOutfit()` goes back to the full model (with `expressions`, which now reads "Change avatar expressions, animations and outfits" in the permission list). The new `outfit-change` event on the bus (heard with `integration`, like the other host events) says when the worn outfit changes, by the user, a key, a stream rule or an extension. Extensions built for SDK 1.0 and 1.1 keep working.
- Extension manifests have a format version (`manifestVersion`), so the app and plugin authors know which fields a manifest may use. Without it a manifest is format 0, the original format, exactly as before, so every installed plugin keeps working. Format 1 (SDK 1.2.0, needs `"sdkVersion": "1.2.0"` or later) adds `author`, `homepage`, `license`, an `icon` (PNG or SVG in the ZIP, up to 256 KB), `minAppVersion` and `permissions.reasons`, a line per capability saying why the plugin needs it. **Settings → Plugins** shows the icon, author and license, with a **Website** link that opens in the browser, and the approval dialog shows each reason under its permission; a plugin that gives reasons asks once for its permissions before it first starts, and again only if an update adds one. The installer refuses, with a message in your language, a plugin of a newer format or a newer `minAppVersion` than this app ("update the application"), a format 1 field in a manifest that declares `"manifestVersion": 0`, and format 1 with an older `sdkVersion`; a format 1 field in a manifest without `manifestVersion` is ignored and logged, and so are unknown fields. `$schema` is allowed, so editors can autocomplete manifests from the SDK's `manifest.schema.json`.
- Stream reactions → outfits (experimental): each **Stream Integrations** rule has an **Outfit**: none, or one of the current 3D avatar's outfits (**Avatar → Outfits**), worn for a number of seconds (30 by default) and then back to the outfit worn before, or with 0 until something else changes it. If the outfit is changed by hand (or by another rule, a key or an extension) before the time is up, that change wins and nothing is undone; timed rules in a row go back to what was worn before the first one. Closing the app or the module before the time is up puts the earlier outfit back at once, and if no 3D avatar is on stage when the time is up, it goes back once the avatar is. The activity log shows "→ Outfit: <name>" and when it goes back; if the current avatar does not have that outfit, or no 3D avatar is on stage, it is skipped and the log says why. Rules saved before change no outfit.
- First-run assistant: with the native tracking engine the camera step stayed on "Look at the screen until your face is found"; it now sees the face with either engine. The calibrate step uses the same check: **Calibrate** waits until your face is found.
- Keys: one check for every key you assign in the window (the app's own keys, expression, animation, outfit, PNGTuber emotion and accessory, OBS scene keys, and the Hand Props hold and drink keys). A key something else already uses is refused with a message naming who uses it, so one press no longer fires two things (an expression key could take an outfit's key). Keys saved before keep working; if two of them already share a key, the app warns once when the avatar loads.
- OBS WebSocket: when the connection drops or OBS closes, the expressions its scene rules turned on are released instead of staying on; when it reconnects, the rules apply again from the scene OBS has on air (a PNGTuber emotion shows only if that scene changed meanwhile).
- VRChat (OSC): an avatar without face tracking parameters no longer shows the "nothing on it moves" warning when its expressions are mapped to its own parameters; the status says that your mapped expressions are being sent instead.
- PNGTuber **Follow the head**: when something else stops or takes the camera (the phone link, Android's **Use as PC camera**, a camera you started yourself, a phone stream that ends, Mouth only), the head follow comes back by itself once the camera is free and the option is still on, instead of staying off until you toggle it.
- **Calibrate hands**: turning **Mirror left and right** on or off after calibrating no longer shifts the hands to the wrong side (the calibration's centre offset flipped). The calibration remembers the mirror setting it was taken with and follows the switch; calibrations taken before keep working.
- Performance: with VRChat (OSC) on, the app no longer asks every 3 seconds which avatar you wear unless some avatar has expression mappings or the mapping panel is open. A PNGTuber with **Follow the head** off and the axis lock off do no extra work per frame or per key press.
- OBS WebSocket: the rule fields match the avatar on stage: a 3D avatar shows only **3D expression**, a PNGTuber only **PNGTuber emotion** (the heading and hint follow), and the panel switches when the stage changes from one to the other.
- OBS WebSocket: scene rules, scene hotkeys and the Stream mode scenes now belong to each avatar (each 3D profile and each PNGTuber keeps its own); the connection (address, port, password in the credential store) stays app-wide. A setup saved by an earlier 1.2.0 test build is copied to every avatar you already had, so nothing is lost; a new avatar starts empty.
- PNGTuber **Follow the head**: a **Camera** list (the same cameras as 3D tracking, **Default** first) picks the webcam; changing it while the head follow runs reopens it on the new camera. It is the same choice as the home screen's camera.
- Home screen: with **PNGTuber** selected, the **Camera** list now shows, marked **(optional)**: it is only used by Follow the head, and a PNGTuber works without a camera.
- PNGTuber: the sidebar is wider while a PNGTuber is on stage (about 520 px on a 1300 px window, never more than 40 % of it; as before on small windows), and the PNGTuber controls, emotions, accessories and vowel mouths use two columns. The 3D layout is unchanged.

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
