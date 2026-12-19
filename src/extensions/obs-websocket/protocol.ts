/**
 * obs-websocket v5 (built into OBS 28 and later): the pure parts of the protocol and of the
 * module's rules, without the socket or the page, so they can be tested on their own.
 *
 * Protocol reference: https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md
 */

export const OBS_DEFAULT_HOST = '127.0.0.1';
export const OBS_DEFAULT_PORT = 4455;
export const OBS_RPC_VERSION = 1;

/** Message op codes. */
export const ObsOp = { Hello: 0, Identify: 1, Identified: 2, Reidentify: 3, Event: 5, Request: 6, RequestResponse: 7 } as const;

/** Event subscription bits: General (ExitStarted) and Scenes (program scene, scene list). */
export const OBS_EVENT_SUBSCRIPTIONS = (1 << 0) | (1 << 2);

/** WebSocket close codes obs-websocket uses, and the ones a refused connection shows. */
export const ObsCloseCode = { AuthenticationFailed: 4009, UnsupportedRpcVersion: 4010, SessionInvalidated: 4011 } as const;

export interface ObsMessage { op: number; d: Record<string, unknown> }

export interface ObsHello { rpcVersion: number; obsWebSocketVersion: string; authentication?: { challenge: string; salt: string } }

/** Why a connection ended, as the status line says it. */
export type ObsFailure = 'unreachable' | 'wrong-password' | 'password-needed' | 'unsupported' | 'closed';

export function parseMessage(raw: unknown): ObsMessage | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return undefined;
    const { op, d } = value as { op?: unknown; d?: unknown };
    if (typeof op !== 'number' || !Number.isInteger(op) || !d || typeof d !== 'object' || Array.isArray(d)) return undefined;
    return { op, d: d as Record<string, unknown> };
  } catch { return undefined; }
}

export function parseHello(message: ObsMessage): ObsHello | undefined {
  if (message.op !== ObsOp.Hello) return undefined;
  const { rpcVersion, obsWebSocketVersion, authentication } = message.d;
  if (typeof rpcVersion !== 'number') return undefined;
  const auth = authentication && typeof authentication === 'object' ? authentication as Record<string, unknown> : undefined;
  return {
    rpcVersion,
    obsWebSocketVersion: typeof obsWebSocketVersion === 'string' ? obsWebSocketVersion : '',
    authentication: auth && typeof auth.challenge === 'string' && typeof auth.salt === 'string' ? { challenge: auth.challenge, salt: auth.salt } : undefined
  };
}

async function sha256Base64(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The v5 authentication string: base64(SHA-256(base64(SHA-256(password + salt)) + challenge)). */
export async function authenticationString(password: string, salt: string, challenge: string): Promise<string> {
  const secret = await sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

export function identifyMessage(authentication?: string): ObsMessage {
  const d: Record<string, unknown> = { rpcVersion: OBS_RPC_VERSION, eventSubscriptions: OBS_EVENT_SUBSCRIPTIONS };
  if (authentication) d.authentication = authentication;
  return { op: ObsOp.Identify, d };
}

export function requestMessage(requestType: string, requestId: string, requestData?: Record<string, unknown>): ObsMessage {
  const d: Record<string, unknown> = { requestType, requestId };
  if (requestData) d.requestData = requestData;
  return { op: ObsOp.Request, d };
}

export interface ObsResponse { requestId: string; ok: boolean; code: number; comment: string; data: Record<string, unknown> }

export function parseResponse(message: ObsMessage): ObsResponse | undefined {
  if (message.op !== ObsOp.RequestResponse || typeof message.d.requestId !== 'string') return undefined;
  const status = (message.d.requestStatus ?? {}) as Record<string, unknown>;
  const data = message.d.responseData;
  return {
    requestId: message.d.requestId,
    ok: status.result === true,
    code: typeof status.code === 'number' ? status.code : 0,
    comment: typeof status.comment === 'string' ? status.comment : '',
    data: data && typeof data === 'object' ? data as Record<string, unknown> : {}
  };
}

export interface ObsEvent { type: string; data: Record<string, unknown> }

export function parseEvent(message: ObsMessage): ObsEvent | undefined {
  if (message.op !== ObsOp.Event || typeof message.d.eventType !== 'string') return undefined;
  const data = message.d.eventData;
  return { type: message.d.eventType, data: data && typeof data === 'object' ? data as Record<string, unknown> : {} };
}

/** Scene names from a GetSceneList answer, in the order OBS's Scenes dock shows them (top first). */
export function sceneNames(data: Record<string, unknown>): string[] {
  const scenes = Array.isArray(data.scenes) ? data.scenes as Array<Record<string, unknown>> : [];
  return scenes
    .filter((scene) => scene && typeof scene.sceneName === 'string')
    .sort((a, b) => (Number(b.sceneIndex) || 0) - (Number(a.sceneIndex) || 0))
    .map((scene) => scene.sceneName as string);
}

/** The program scene from GetSceneList, GetCurrentProgramScene or a CurrentProgramSceneChanged event. */
export function programScene(data: Record<string, unknown>): string | undefined {
  const name = data.currentProgramSceneName ?? data.sceneName;
  return typeof name === 'string' ? name : undefined;
}

/**
 * What a closed connection means. `identified`: the handshake had finished. `askedPassword`: the
 * server's Hello wanted authentication, and `hadPassword` says whether one was sent.
 */
export function classifyClose(code: number, identified: boolean, askedPassword: boolean, hadPassword: boolean): ObsFailure {
  if (code === ObsCloseCode.AuthenticationFailed) return hadPassword ? 'wrong-password' : 'password-needed';
  if (code === ObsCloseCode.UnsupportedRpcVersion) return 'unsupported';
  if (!identified && askedPassword && !hadPassword) return 'password-needed';
  // 1006 before any Hello: nothing listens there (OBS closed, server off, wrong address or port).
  return identified ? 'closed' : 'unreachable';
}

/** Retry delays: 2 s, 4 s, 8 s… up to 30 s. A wrong password is not retried (it would only fail again). */
export function retryDelayMs(attempt: number): number {
  return Math.min(30_000, 2000 * 2 ** Math.max(0, Math.min(attempt, 10)));
}

export function shouldRetry(failure: ObsFailure): boolean {
  return failure === 'unreachable' || failure === 'closed';
}

/** ws:// address for a host typed by the user ("192.168.1.20", "pc.local", "[::1]", "::1"). */
export function socketUrl(host: string, port: number): string {
  let name = host.trim().replace(/^wss?:\/\//i, '').replace(/\/.*$/, '') || OBS_DEFAULT_HOST;
  // A port written in the address ("192.168.1.20:4455", "ws://pc.local:4455", "[::1]:4455") wins
  // over the Port field: it is what the user typed last, often pasted from OBS's connect info.
  let typedPort: number | undefined;
  const bracketed = /^(\[[^\]]+\])(?::(\d+))?$/.exec(name);
  const hostPort = /^([^:]+):(\d+)$/.exec(name);
  if (bracketed) { name = bracketed[1]; typedPort = bracketed[2] ? Number(bracketed[2]) : undefined; }
  else if (hostPort) { name = hostPort[1]; typedPort = Number(hostPort[2]); }
  else if (name.includes(':')) name = `[${name}]`; // a bare IPv6 address
  const valid = (value: number | undefined): value is number => value !== undefined && Number.isInteger(value) && value > 0 && value < 65536;
  const safePort = valid(typedPort) ? typedPort : valid(port) ? port : OBS_DEFAULT_PORT;
  return `ws://${name}:${safePort}`;
}

/** OBS scene → app reaction, held while that scene is on program. */
export interface SceneRule {
  id: number;
  enabled: boolean;
  scene: string;
  /** A 3D avatar expression name, or '' for none. */
  expression: string;
  /** A PNGTuber emotion ('happy', 'angry', 'sad', 'surprised'), or '' for none. */
  pngEmotion: string;
}

/** App hotkey → OBS scene. */
export interface SceneHotkey { id: number; key: string; scene: string }

export function sameScene(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase() && a.trim() !== '';
}

export interface SceneTransition {
  /** 3D expressions to turn off: their scene left program and no rule of the new scene keeps them. */
  release: string[];
  /** 3D expressions to turn on. */
  hold: string[];
  /** PNGTuber emotions to show. */
  pngEmotions: string[];
}

/** What changes when the program scene goes from `previous` (undefined on connect) to `next`. */
export function sceneTransition(rules: readonly SceneRule[], previous: string | undefined, next: string | undefined): SceneTransition {
  const active = rules.filter((rule) => rule.enabled);
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
  const hold = unique(active.filter((rule) => sameScene(rule.scene, next)).map((rule) => rule.expression));
  const release = unique(active.filter((rule) => sameScene(rule.scene, previous)).map((rule) => rule.expression)).filter((name) => !hold.includes(name));
  const pngEmotions = sameScene(previous, next) ? [] : unique(active.filter((rule) => sameScene(rule.scene, next)).map((rule) => rule.pngEmotion));
  return { release, hold, pngEmotions };
}

/**
 * When the connection comes back after a drop (or OBS restarted): the program scene holds its
 * expressions again, as on a first connect, but a PNGTuber emotion only shows when the scene is
 * not the one that was on air before the drop (reconnecting alone is no reason to react).
 */
export function reconnectTransition(rules: readonly SceneRule[], sceneBeforeDrop: string | undefined, next: string | undefined): SceneTransition {
  const change = sceneTransition(rules, undefined, next);
  return sameScene(sceneBeforeDrop, next) ? { ...change, pngEmotions: [] } : change;
}

/** The scene a pressed key switches to, if any (keys are compared case-insensitively). */
export function hotkeyScene(hotkeys: readonly SceneHotkey[], key: string): string | undefined {
  if (!key) return undefined;
  return hotkeys.find((hotkey) => hotkey.key && hotkey.scene && hotkey.key.toLowerCase() === key.toLowerCase())?.scene;
}
