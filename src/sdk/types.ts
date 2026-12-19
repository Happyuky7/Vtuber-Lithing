/**
 * Runtime contract between Vtuber-Lithing and its extensions. It mirrors
 * `src/types.ts` of the vtuber-lithing-sdk package; keep both in sync.
 */

/**
 * Protected API areas an extension must request in its manifest.
 *
 * - `tracking`: read the avatar (`avatar.snapshot()`, `avatar.expressions()`).
 * - `controls`: sidebar panels (`ui.createPanel()`).
 * - `integration`: event bus, assets, scene objects, collisions.
 * - `expressions`: drive avatar expressions (`avatar.setExpression()`), animations and outfits (`avatar.wearOutfit()`).
 * - `network`: native HTTP to the local network and approved hosts (`network.request()`).
 * - `hotkeys`: system-wide keyboard shortcuts on desktop (`hotkeys.register()`).
 * - `overlay`: host-rendered floating elements and modals over the stage (`ui.overlay()`, `ui.modal()`).
 * - `avatar-loader`: reserved for avatar source adapters; grants nothing yet.
 */
export type ExtensionCapability =
  | 'tracking'
  | 'controls'
  | 'avatar-loader'
  | 'integration'
  | 'expressions'
  | 'network'
  | 'hotkeys'
  | 'overlay';
export type PrimitiveKind = 'box' | 'sphere' | 'cone' | 'torus';
export type ExtensionCleanup = () => void | Promise<void>;

export interface ExtensionMetadata {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly capabilities: readonly ExtensionCapability[];
}

/** When and which version of the manifest `consent` text the user accepted. */
export interface ConsentRecord {
  readonly version: number;
  /** ISO 8601 timestamp. */
  readonly acceptedAt: string;
}

/** `api.extension`: your manifest values plus control over your own lifecycle. */
export interface ExtensionHandle extends ExtensionMetadata {
  /** Host patterns from the manifest `network` field that the user approved. */
  readonly network: readonly string[];
  /** Present when the manifest declares `consent`; the host only activates after it was accepted. */
  readonly consent?: ConsentRecord;
  /**
   * Turns the extension off as if the user had unticked it in Settings, then
   * runs the normal cleanup. `reason` is shown to the user. Returns at once;
   * deactivation follows asynchronously.
   */
  disable(reason?: string): void;
  /**
   * Forgets the accepted consent and disables the extension. The host asks for
   * consent again the next time the user enables it.
   */
  revokeConsent(reason?: string): void;
}

export type AppPlatform = 'desktop' | 'mobile';

/** Live application state. Changes are also announced on the event bus. */
export interface AppState {
  readonly platform: AppPlatform;
  /** Desktop stream mode: the UI is hidden and the window is captured by OBS. */
  readonly streamMode: boolean;
  /** Android scene mode: the full-screen stage used for recording. */
  readonly sceneMode: boolean;
  /** A scene recording is in progress (Android). */
  readonly recording: boolean;
  /** The Android app is in the background (paused or stopped). */
  readonly suspended: boolean;
}

export interface AvatarSnapshot {
  readonly loaded: boolean;
  /** Name or title from the VRM metadata, when the model declares one. */
  readonly name?: string;
  /** Names of every expression the loaded avatar exposes. */
  readonly expressions: readonly string[];
}

export interface AvatarExpressionInfo {
  readonly name: string;
  /** `preset` for VRM presets (`happy`, `aa`, `blink`…), `custom` for model-specific ones. */
  readonly kind: 'preset' | 'custom';
}

/**
 * An outfit the user made for the loaded VRM avatar (Avatar → Outfits): a named set of parts to
 * hide or show. Outfits belong to one avatar; another avatar has its own.
 */
export interface AvatarOutfitInfo {
  /** Stable id, kept when the user renames the outfit. */
  readonly id: string;
  /** The name the user gave it; empty when they gave none (the app then shows "Outfit N"). */
  readonly name: string;
}

/** Positions in metres, rotations in radians (XYZ order). */
export interface Transform3D {
  position?: [number, number, number];
  rotation?: [number, number, number];
  /** A number scales uniformly and is clamped to 0.001–100. */
  scale?: number | [number, number, number];
}

export interface PrimitiveOptions extends Transform3D {
  kind: PrimitiveKind;
  /** `#rrggbb`. Anything else falls back to the default violet. */
  color?: string;
}

export interface ModelOptions extends Transform3D {
  /** Centre the model and fit its largest side to one unit first. Defaults to true. */
  normalize?: boolean;
}

export interface CollisionSpawnOptions {
  kind?: 'ball' | 'cube' | 'star' | 'can';
  /** Colour as a number, for example `0xff8844`. */
  color?: number;
  speed?: number;
  size?: number;
}

// ---- Network --------------------------------------------------------------

export type NetworkMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

export interface NetworkRequest {
  /** `http:` or `https:` URL. See `network.isAllowed()` for the rules. */
  url: string;
  /** Defaults to `GET`, or `POST` when a body is given. */
  method?: NetworkMethod;
  /** Forbidden: `host`, `content-length`, `connection`, `transfer-encoding`, `upgrade`, `te`, `trailer`, `keep-alive`, `proxy-*`. */
  headers?: Record<string, string>;
  /**
   * A string is sent as is, bytes as they are, and any other value as JSON
   * (with `Content-Type: application/json` unless you set one). Up to 1 MiB.
   */
  body?: string | Uint8Array | ArrayBuffer | object;
  /** Whole-request timeout, 100–30000 ms. Defaults to 10000. */
  timeoutMs?: number;
}

export interface NetworkResponse {
  /** The requested URL. Redirects are not followed. */
  readonly url: string;
  readonly status: number;
  /** True for 200–299. Other statuses do not throw. */
  readonly ok: boolean;
  /** Lower-case header names. Repeated headers are joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  /** Raw body, up to 8 MiB. */
  readonly body: Uint8Array;
  /** Body decoded as UTF-8. */
  text(): string;
  /** Body parsed as JSON. Throws on invalid JSON. */
  json<T = unknown>(): T;
}

/**
 * `code` of the errors `network.request()` rejects with:
 * `blocked` (URL not allowed), `invalid` (bad URL, method, header or body),
 * `too-large`, `timeout`, `unreachable` (DNS, TCP or TLS failure),
 * `busy` (too many requests in flight), `unsupported` (no native backend, e.g. a browser preview).
 */
export type NetworkErrorCode = 'blocked' | 'invalid' | 'too-large' | 'timeout' | 'unreachable' | 'busy' | 'unsupported';

export interface NetworkError extends Error {
  readonly code: NetworkErrorCode;
}

// ---- Hotkeys ----------------------------------------------------------------

export interface HotkeyOptions {
  /** Called when the keys are released. */
  onRelease?: () => void;
}

/**
 * Why a hotkey could not be registered:
 * `unsupported` (mobile, or no native backend), `invalid` (unparsable accelerator),
 * `taken` (another application or the system owns it), `app` (one of Vtuber-Lithing's
 * own shortcuts), `extension` (another extension registered it), `duplicate`
 * (you already registered it).
 */
export type HotkeyFailureReason = 'unsupported' | 'invalid' | 'taken' | 'app' | 'extension' | 'duplicate';

export type HotkeyRegistration =
  | { readonly ok: true; readonly accelerator: string; unregister(): Promise<void> }
  | { readonly ok: false; readonly accelerator: string; readonly reason: HotkeyFailureReason; readonly message: string };

// ---- Overlays and modals ------------------------------------------------------

export type OverlayPosition = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';

export interface OverlayOptions {
  /** Where the element floats over the stage. Defaults to `bottom-right`. */
  position?: OverlayPosition;
  /**
   * Keep it on screen in stream mode (desktop) and scene mode (Android). Off by
   * default: in stream mode the window is what OBS captures, so a visible
   * overlay ends up on stream. Scene recordings capture only the 3D canvas and
   * never contain overlays.
   */
  showInStreamMode?: boolean;
  /** Starts hidden when false. Defaults to true. */
  visible?: boolean;
}

export interface OverlayHandle {
  /** Empty container owned by your extension. Fill it with your own elements. */
  readonly element: HTMLElement;
  update(options: OverlayOptions): void;
  setVisible(visible: boolean): void;
  remove(): void;
}

export interface ModalAction {
  id: string;
  label: string;
  /** `primary` actions stay disabled until every confirmation is ticked. Defaults to `secondary`. */
  kind?: 'primary' | 'secondary' | 'danger';
}

export interface ModalOptions {
  title: string;
  /** Plain text. Blank lines separate paragraphs; lines starting with `- ` become a list. */
  text?: string;
  /** Short label shown above the title, for example `18+` or `Beta`. */
  badge?: string;
  /** Your own content, placed after `text`. */
  content?: HTMLElement;
  /** Checkboxes the user must tick before a `primary` action is enabled. */
  confirmations?: Array<{ id: string; label: string }>;
  /** Buttons, in order. Defaults to a single `OK`. */
  actions?: ModalAction[];
  /** Escape closes the modal with `action: null`. Defaults to true. */
  dismissible?: boolean;
}

export interface ModalResult {
  /** Id of the chosen action; null when dismissed, closed through the handle or by deactivation. */
  readonly action: string | null;
  readonly confirmations: Readonly<Record<string, boolean>>;
}

export interface ModalHandle {
  readonly result: Promise<ModalResult>;
  /** Closes the modal; `result` resolves with `action: null`. */
  close(): void;
}

// ---- The API object ----------------------------------------------------------

export interface VtuberTrackingExtensionApi {
  /** Version of this runtime contract (semver), for example `1.0.0`. See `SDK_VERSION`. */
  readonly sdkVersion: string;
  readonly extension: ExtensionHandle;
  readonly capabilities: {
    has(capability: ExtensionCapability): boolean;
    /** Throws when the manifest did not request `capability`. */
    require(capability: ExtensionCapability): void;
  };
  readonly i18n: {
    /** Current application language, for example `en`, `es`, `pt`, `ja` or `zh-CN`. */
    readonly locale: string;
    /** Locale files that were found for this extension. */
    readonly availableLocales: readonly string[];
    has(key: string): boolean;
    /** Translates `key`, replacing `{name}` placeholders. Missing keys return the key itself. */
    t(key: string, variables?: Record<string, string | number>): string;
  };
  /** No capability needed. */
  readonly app: {
    readonly platform: AppPlatform;
    state(): AppState;
    /**
     * Runs when the Android app goes to the background. The host waits for the
     * returned promise (up to 3 s). Stop anything that must not keep running unseen.
     */
    onSuspend(handler: () => void | Promise<void>): () => void;
    /** Runs when the Android app returns to the foreground. */
    onResume(handler: () => void): () => void;
  };
  readonly ui: {
    /** Requires `controls`. */
    createPanel(title: string): HTMLElement;
    /** Requires `overlay`. A floating element over the stage, removed when the extension stops. */
    overlay(options?: OverlayOptions): OverlayHandle;
    /** Requires `overlay`. A full-screen dialog with focus trap; closed when the extension stops. */
    modal(options: ModalOptions): ModalHandle;
  };
  /** Requires `integration`. The bus is shared by the host and every extension. */
  readonly events: {
    emit<T>(name: string, detail?: T): void;
    on<T>(name: string, listener: (detail: T) => void): () => void;
  };
  /** JSON storage namespaced by extension id. Keys: letters, numbers, `.`, `-`, `_`, up to 80 characters. */
  readonly storage: {
    get<T>(key: string, fallback?: T): T | undefined;
    set<T>(key: string, value: T): void;
    remove(key: string): void;
  };
  /** Requires `integration`. */
  readonly assets: {
    url(relativePath: string): string;
  };
  readonly avatar: {
    /** Requires `tracking`. */
    snapshot(): AvatarSnapshot;
    /** Requires `tracking` or `expressions`. Expressions of the loaded VRM avatar. */
    expressions(): AvatarExpressionInfo[];
    /**
     * Requires `expressions`. Holds `name` at `weight` (0–1) on top of tracking
     * and the user's own expressions: the avatar shows the highest of them, so
     * an extension never suppresses what the user does. Weight 0 releases it.
     * Returns false when the loaded avatar has no such expression (the request
     * is kept and applies to a later avatar that has it).
     */
    setExpression(name: string, weight?: number): boolean;
    /** Requires `expressions`. Releases one expression, or all of yours without a name. */
    clearExpression(name?: string): void;
    /** Requires `expressions`. Names of the VRM animations (.vrma) the user imported for this avatar. */
    animations(): string[];
    /**
     * Requires `expressions`. Plays the user's animation called `name` (case-insensitive) over
     * tracking, once unless `loop` (default: the user's choice for it). Returns false when
     * there is no such animation or no VRM avatar on the stage.
     */
    playAnimation(name: string, options?: { loop?: boolean }): boolean;
    /** Requires `expressions`. Fades the playing animation out. */
    stopAnimation(): void;
    /** Requires `tracking` or `expressions`. The loaded VRM avatar's outfits, in the user's order. Since SDK 1.2.0. */
    outfits(): AvatarOutfitInfo[];
    /** Requires `tracking` or `expressions`. The outfit being worn, or null for the avatar as authored. Since SDK 1.2.0. */
    outfit(): AvatarOutfitInfo | null;
    /**
     * Requires `expressions`. Wears an outfit, found by id or else by name (case-insensitive), as if
     * the user had clicked it (the choice is saved with the avatar, and wearing the outfit already
     * on changes nothing). Returns false when there is no such outfit or no VRM avatar on the stage.
     * Listen to `outfit-change` to learn when the user or anything else changes it. Since SDK 1.2.0.
     */
    wearOutfit(idOrName: string): boolean;
    /** Requires `expressions`. Takes the outfit off: the avatar as authored. False when no VRM avatar is on the stage. Since SDK 1.2.0. */
    takeOffOutfit(): boolean;
  };
  /** Requires `integration`. Objects are removed automatically when the extension stops. */
  readonly scene: {
    addPrimitive(options: PrimitiveOptions): string;
    addModel(assetUrl: string, options?: ModelOptions): Promise<string>;
    setTransform(objectId: string, transform: Transform3D): void;
    setVisible(objectId: string, visible: boolean): void;
    remove(objectId: string): void;
  };
  /** Requires `integration` and the `vtuber-lite.avatar-collisions` module. */
  readonly collisions: {
    spawn(options?: CollisionSpawnOptions): void;
  };
  /** Requires `network`. Native HTTP, free of CORS and Android cleartext limits. */
  readonly network: {
    request(options: NetworkRequest): Promise<NetworkResponse>;
    /** Whether `url` passes the rules: localhost, private LAN, `*.local`, or an approved manifest host. */
    isAllowed(url: string): boolean;
  };
  /** Requires `hotkeys`. System-wide shortcuts, desktop only. */
  readonly hotkeys: {
    /** False on Android and wherever the native backend is missing; `register()` then resolves with `unsupported`. */
    readonly supported: boolean;
    /** Accelerators like `CommandOrControl+Shift+Space`, `Alt+F9`. Never rejects. */
    register(accelerator: string, handler: () => void, options?: HotkeyOptions): Promise<HotkeyRegistration>;
    unregisterAll(): Promise<void>;
  };
  log(message: string, data?: unknown): void;
}

export interface VtuberTrackingExtensionModule {
  activate(api: VtuberTrackingExtensionApi): void | ExtensionCleanup | Promise<void | ExtensionCleanup>;
}

// ---- Host events --------------------------------------------------------

export interface AvatarLoadEvent {
  /** Path or URI of the avatar file. */
  path: string;
  /** True while the home screen only previews a profile. */
  preview?: boolean;
}

export type StreamPlatform = 'twitch' | 'youtube' | 'test';
export type StreamEventType = 'redemption' | 'bits' | 'subscription' | 'gift' | 'follow' | 'raid' | 'superchat' | 'membership' | 'chat';

/** A Twitch or YouTube event relayed by the Stream Integrations module. */
export interface StreamEvent {
  platform: StreamPlatform;
  type: StreamEventType;
  user: string;
  /** Point cost, bits, gifted subs, raid viewers, Super Chat amount or subscription months. */
  amount: number;
  /** Channel-point reward title. */
  reward?: string;
  message?: string;
  currency?: string;
}

/** Payload of `stream-mode`, `scene-mode` and `recording`. */
export interface ModeEvent {
  active: boolean;
}

/** Hand gestures the hand tracker recognises. `none` means no clear gesture (or no hand). */
export type HandGestureName = 'none' | 'open' | 'fist' | 'victory' | 'thumbs-up' | 'thumbs-down' | 'pointing' | 'ok' | 'rock' | 'love-you' | 'call-me' | 'finger-heart';

/**
 * Payload of `hand-gesture`: emitted when the gesture a hand holds steadily
 * changes, including back to `none` when it is released or the hand leaves.
 * `hand` is the avatar's hand (with mirrored tracking, the user's same hand).
 */
export interface HandGestureEvent {
  hand: 'left' | 'right';
  gesture: HandGestureName;
  /** 0-1, how clearly the fingers show the gesture. 0 for `none`. */
  confidence: number;
}

/**
 * Payload of `outfit-change` (since SDK 1.2.0): the worn outfit changed, by the user, a key, a
 * stream rule or an extension, or another avatar was loaded with a different one.
 */
export interface OutfitChangeEvent {
  /** The outfit now worn; null for the avatar as authored. */
  outfit: AvatarOutfitInfo | null;
  /** The outfit worn before; null for the avatar as authored. */
  previous: AvatarOutfitInfo | null;
}

/** Events the application emits on the shared bus, with their payloads. */
export interface HostEventMap {
  'avatar-before-load': AvatarLoadEvent;
  'avatar-loaded': AvatarLoadEvent;
  'stream-event': StreamEvent;
  'stream-mode': ModeEvent;
  'scene-mode': ModeEvent;
  'recording': ModeEvent;
  'app-suspend': Record<string, never>;
  'app-resume': Record<string, never>;
  'hand-gesture': HandGestureEvent;
  'outfit-change': OutfitChangeEvent;
}

export type HostEventName = keyof HostEventMap;
