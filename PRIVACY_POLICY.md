# Vtuber-Lithing Privacy Policy

Last updated: 2026-12-24

This policy explains what the Vtuber-Lithing application and its website
(vtuber-lithing.happyuky7.com) do with your data. The short version: the app
has no account and no analytics, sends hardware data only if you agree to
the optional survey, and your camera and microphone never leave your device.

## Camera, microphone and tracking

- Face, hand and voice tracking run entirely on your own device. The tracking
  models ship with the app; camera frames and microphone audio are processed
  in memory and are never uploaded, recorded or sent anywhere by the app.
- Recordings you make are saved only on your device (on Android, in
  `Documents/Vtuber-Lithing/Recordings`).

## What is stored on your device

- Settings, profiles, avatar settings, calibration data and installed plugins
  are stored locally: on Windows in `%APPDATA%\VtuberLithing`, on Linux in
  `~/.local/share/VtuberLithing` (or wherever you moved them in
  **Settings → Storage locations**), and on Android in the app's private
  storage, mirrored to `Documents/Vtuber-Lithing`.
- Part of this data is kept in the app's web view storage (localStorage),
  inside the same folder.
- Avatars, models and images you open are copied into `library/` inside that
  folder (the original is never moved or changed). **Settings → Imported
  files** lists them and frees their space. If you turn copying off, the app
  keeps only the file's path, in `allowed-files.json`, and reads only files
  you picked in its own file dialog.
- On a computer, a copy of the settings, avatar names and file paths, and
  PNGTuber setups is kept in `handover.json`, for the future native version of
  the app to read if you ask it to: on Windows in
  `%APPDATA%\Vtuber-Lithing\native`, on Linux in
  `~/.config/Vtuber-Lithing/native`. It has no passwords, tokens or API keys,
  and you can delete it.
- Nothing of this is sent to us. On Windows, the uninstaller deletes this
  folder when you tick "delete app data"; otherwise it stays and you can
  delete it yourself.

## Network connections the app makes

The app only connects to the internet in the cases below.

- **Updates.** At startup (at most every 12 hours) and when you press
  **Check for updates**, the app reads the description of the latest official
  release from our update server (`updater.vtuber-lithing.happyuky7.com`) and
  checks for security notices from the project on this website and on GitHub
  (`raw.githubusercontent.com`). Nothing is installed unless you press
  **Update now**: the app then downloads that release's installer from GitHub
  (`github.com`), checks its signature and installs it. It also downloads the extension list from this
  website (`vtuber-lithing.happyuky7.com/extensions.json`) to see whether your
  installed extensions have newer versions. The comparison happens on your
  device; the list of your extensions is not sent. You can turn the automatic
  check off in **Settings**. GitHub and our servers see your IP address and
  app version as with any web request.
- **Hardware survey** (off unless you agree). If you press **Share** when
  asked, or turn it on in **Settings → Privacy**, the app sends an anonymous
  list of your main components (processor, memory, graphics cards, operating
  system family and app version) to this website, at most once every 30 days.
  It carries no identifier and no location. See the
  [hardware survey policy](HARDWARE_SURVEY_POLICY.md) for exactly what is sent
  and how it is used.
- **Phone as a camera.** When you turn it on, the desktop app opens a
  signalling server on your local network and the Android app connects to it
  with a pairing code. The video goes directly from the phone to the PC over
  an encrypted WebRTC connection on your LAN, with no relay or outside server.
- **VTube Studio.** When you turn it on, the app sends tracking values to
  VTube Studio's plugin API on your own PC (`127.0.0.1`).
- **Stream Integrations module** (off by default). If you connect Twitch or
  YouTube, the app talks directly to Twitch (`id.twitch.tv`, `api.twitch.tv`,
  EventSub) or to the YouTube Data API (`googleapis.com`) with the client ID,
  sign-in token or API key you provide. These credentials are stored only on
  your device: on Windows and Linux in the system's credential store (Windows
  Credential Manager, or the Secret Service such as GNOME Keyring or KWallet),
  and in the app's private storage on Android or when no such store is
  available. They are never part of a settings backup or export. Your use of
  those services is covered by their own privacy policies.
- **OBS WebSocket module** (off by default). When you press Connect, the app
  connects to the WebSocket server of OBS at the address you enter (your own
  PC, `127.0.0.1`, by default, or another computer on your local network). It
  only reads the scene list and the scene on air and asks OBS to switch scenes;
  nothing goes to any other server. The OBS password is stored like the
  Twitch and YouTube credentials above: in the system's credential store, or
  the app's private storage where there is none, and never in a backup.
- **Links** you click (Discord, GitHub, documentation) open in your browser.

## Plugins

Third-party plugins are made by other people, not by the Vtuber-Lithing
project. A plugin with the `network` permission can send requests to your own
PC, your local network and the internet hosts it lists, which the app shows
you before you enable it. Plugin code runs inside the app with the same access
as the app, so a plugin can handle data in its own way: read the plugin's own
privacy information and install plugins only from sources you trust.

## The website

- The website and the update server are static sites on our own server. As
  with any connection on the internet, the server receives your IP address
  and keeps standard web server logs (IP address, time, requested address and
  browser or app version). They are used only to keep the service working and
  secure, never sold or shared. The hardware survey is the exception: its
  requests are not logged.
- The site has no cookies, no analytics and no ads, and its fonts are served
  from the site itself. It stores two small preferences in your browser's
  local storage: the language you picked and whether you chose to show adult
  (18+) extensions.
- Downloads are served from GitHub Releases, and links to extensions take you
  to the sites where their authors publish them.

## Children

Vtuber-Lithing does not knowingly collect personal data from anyone,
including children: it has no accounts, and the optional hardware survey is
anonymous.

## Contact

For questions about this policy or your data, write to us on the
[Vtuber-Lithing Discord server](https://discord.gg/shbsVYdBpJ) or through
the contact details on [happyuky7.com](https://happyuky7.com).

## Changes

If this policy changes, the new version is published with the app and on the
website, with a new date above.
