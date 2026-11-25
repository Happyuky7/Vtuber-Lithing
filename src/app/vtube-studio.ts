/**
 * Sends our face tracking to VTube Studio through its public plugin API (a
 * WebSocket on this PC, port 8001 by default). VTube Studio draws the Live2D
 * model; this only fills its default tracking parameters (head, eyes, gaze,
 * mouth, brows), which every model made for it already uses.
 *
 * The first connection asks for permission inside VTube Studio; the token it
 * hands out is kept, so later connections go straight in.
 */
import type { TrackingData } from './face-tracker';

export type VTubeStudioState =
  /** Switched off. */
  | 'off'
  /** Trying to reach VTube Studio. */
  | 'connecting'
  /** VTube Studio is showing the permission prompt. */
  | 'permission'
  /** Sending tracking. */
  | 'connected'
  /** Nothing answers on the port (VTube Studio closed, or its API is off); retried every few seconds. */
  | 'unreachable'
  /** The permission was refused in VTube Studio; "Try again" asks once more. */
  | 'denied';

export interface VTubeStudioEvents {
  onState: (state: VTubeStudioState) => void;
  /** A new token to keep (or '' when VTube Studio no longer accepts the old one). */
  onToken: (token: string) => void;
}

export const VTUBE_STUDIO_DEFAULT_PORT = 8001;
const PLUGIN = { pluginName: 'Vtuber-Lithing', pluginDeveloper: 'Happyuky7' };
const RETRY_MS = 3000;
/** VTube Studio takes up to about 60 updates per second; more is wasted. */
const SEND_INTERVAL_MS = 1000 / 60;
/** Without a face, keep VTube Studio informed this often (it gives control back after a second of silence). */
const IDLE_INTERVAL_MS = 500;
const DEG = 180 / Math.PI;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

type Message = { messageType?: string; requestID?: string; data?: Record<string, unknown> };

/** A Live2D model VTube Studio has (AvailableModelsRequest / CurrentModelRequest). */
export interface VTubeStudioModel { id: string; name: string; loaded: boolean }

/** How long a question to VTube Studio may take before it counts as unanswered. */
const ASK_TIMEOUT_MS = 4000;

export class VTubeStudioLink {
  private socket?: WebSocket;
  private state: VTubeStudioState = 'off';
  private enabled = false;
  private port = VTUBE_STUDIO_DEFAULT_PORT;
  private token = '';
  private retryTimer?: number;
  private requestCount = 0;
  private lastSent = -Infinity;
  /** Values sent each frame, reused (id → value). */
  private readonly parameters = DEFAULT_PARAMETERS.map((id) => ({ id, value: 0 }));

  private readonly events: VTubeStudioEvents;

  constructor(events: VTubeStudioEvents) { this.events = events; }

  get current(): VTubeStudioState { return this.state; }

  /** The last values sent, by parameter id (for the live view). */
  readonly values = new Map<string, number>();
  /** Whether the last frame had a face. */
  faceFound = false;
  /** Questions waiting for VTube Studio's answer, by request id. */
  private readonly pending = new Map<string, { resolve: (data: Record<string, unknown>) => void; reject: (error: Error) => void; timer: number }>();

  /** Applies the settings: connects, reconnects on a new port, or disconnects. */
  configure(enabled: boolean, port: number, token: string): void {
    const portChanged = port !== this.port;
    this.token = token;
    this.port = port;
    if (enabled === this.enabled && !portChanged) return;
    this.enabled = enabled;
    this.close();
    if (enabled) this.connect();
    else this.setState('off');
  }

  /** "Try again" after a refusal: connects again and, without a token, shows the permission prompt once more. */
  retry(): void {
    if (!this.enabled) return;
    this.close();
    this.connect();
  }

  /**
   * Sends one frame of tracking. `blendshapes` are the ARKit-named scores
   * (sides as the avatar sees them, like `tracking`); `faceFound` false tells
   * VTube Studio the face is lost, so the model eases back on its own. The
   * values are worked out (for the live view) even while not connected.
   */
  /** `micLevel` (0..1): the mouth opening heard on the microphone; the wider of it and the camera's is sent. */
  send(tracking: TrackingData, blendshapes: Readonly<Record<string, number>>, faceFound: boolean, now: number, micLevel = 0, gazeGain = 1): void {
    if (now - this.lastSent < (faceFound ? SEND_INTERVAL_MS : IDLE_INTERVAL_MS)) return;
    this.lastSent = now;
    this.faceFound = faceFound;
    const shape = (name: string): number => blendshapes[name] ?? 0;
    const brow = (side: 'Left' | 'Right'): number => clamp(0.5 + 0.5 * (Math.max(shape('browInnerUp'), shape(`browOuterUp${side}`)) - shape(`browDown${side}`)), 0, 1);
    const browLeft = brow('Left');
    const browRight = brow('Right');
    const set: Record<DefaultParameter, number> = {
      // Degrees, as VTube Studio's own tracking reports them (about ±30 at a full turn).
      FaceAngleX: clamp(tracking.headYaw * DEG, -40, 40),
      FaceAngleY: clamp(-tracking.headPitch * DEG, -40, 40),
      FaceAngleZ: clamp(tracking.headRoll * DEG, -40, 40),
      FacePositionX: clamp(tracking.headX * 10, -10, 10),
      FacePositionY: clamp(tracking.headY * 10, -10, 10),
      FacePositionZ: clamp(tracking.headZ * 10, -10, 10),
      EyeOpenLeft: clamp(1 - tracking.blinkLeft, 0, 1),
      EyeOpenRight: clamp(1 - tracking.blinkRight, 0, 1),
      EyeLeftX: clamp(tracking.eyeLookX * gazeGain, -1, 1),
      EyeLeftY: clamp(tracking.eyeLookY * gazeGain, -1, 1),
      EyeRightX: clamp(tracking.eyeLookX * gazeGain, -1, 1),
      EyeRightY: clamp(tracking.eyeLookY, -1, 1),
      MouthOpen: clamp(Math.max(tracking.mouthOpen, micLevel), 0, 1),
      // 0.5 is a neutral mouth: smiling raises it, a frown lowers it.
      MouthSmile: clamp(0.5 + 0.5 * (tracking.happy - (shape('mouthFrownLeft') + shape('mouthFrownRight')) / 2), 0, 1),
      BrowLeftY: browLeft,
      BrowRightY: browRight,
      Brows: (browLeft + browRight) / 2
    };
    for (const entry of this.parameters) {
      entry.value = Math.round(set[entry.id] * 1000) / 1000;
      this.values.set(entry.id, entry.value);
    }
    if (this.state !== 'connected' || !this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    // A slow VTube Studio: skip frames rather than queue them up.
    if (this.socket.bufferedAmount > 64 * 1024) return;
    this.request('InjectParameterDataRequest', { faceFound, mode: 'set', parameterValues: this.parameters });
  }

  dispose(): void {
    this.enabled = false;
    this.close();
  }

  /** Every Live2D model in VTube Studio (connected only). */
  async models(): Promise<VTubeStudioModel[]> {
    const data = await this.ask('AvailableModelsRequest', {});
    const list = Array.isArray(data.availableModels) ? data.availableModels as Array<Record<string, unknown>> : [];
    return list.filter((item) => typeof item.modelID === 'string' && item.modelID)
      .map((item) => ({ id: String(item.modelID), name: String(item.modelName ?? item.modelID), loaded: item.modelLoaded === true }));
  }

  /** The model on screen in VTube Studio, or undefined when none is loaded. */
  async currentModel(): Promise<VTubeStudioModel | undefined> {
    const data = await this.ask('CurrentModelRequest', {});
    return data.modelLoaded === true && typeof data.modelID === 'string' ? { id: data.modelID, name: String(data.modelName ?? data.modelID), loaded: true } : undefined;
  }

  /** Asks VTube Studio to load a model (it refuses while another load is in progress or right after one). */
  async loadModel(id: string): Promise<void> {
    await this.ask('ModelLoadRequest', { modelID: id }, 10_000);
  }

  /** One request and its answer; rejects on an APIError for it, a timeout or a lost connection. */
  private ask(messageType: string, data: unknown, timeout = ASK_TIMEOUT_MS): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (this.state !== 'connected') { reject(new Error('VTube Studio is not connected')); return; }
      const id = this.request(messageType, data);
      if (!id) { reject(new Error('VTube Studio is not connected')); return; }
      const timer = window.setTimeout(() => { this.pending.delete(id); reject(new Error(`${messageType}: no answer`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  private connect(): void {
    // A retry while VTube Studio is closed keeps saying so instead of flashing "connecting" every few seconds.
    if (this.state !== 'unreachable') this.setState('connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(`ws://127.0.0.1:${this.port}`);
    } catch {
      this.unreachable();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.token) this.request('AuthenticationRequest', { ...PLUGIN, authenticationToken: this.token });
      else this.askPermission();
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      try { this.receive(JSON.parse(String(event.data)) as Message); } catch { /* not ours */ }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.failPending();
      if (this.enabled && this.state !== 'denied') this.unreachable();
    };
    socket.onerror = () => undefined;
  }

  private askPermission(): void {
    this.setState('permission');
    this.request('AuthenticationTokenRequest', PLUGIN);
  }

  private receive(message: Message): void {
    const data = message.data ?? {};
    const waiting = message.requestID ? this.pending.get(message.requestID) : undefined;
    if (waiting && message.requestID) {
      this.pending.delete(message.requestID);
      window.clearTimeout(waiting.timer);
      if (message.messageType === 'APIError') waiting.reject(new Error(String(data.message ?? 'VTube Studio error')));
      else waiting.resolve(data);
      return;
    }
    switch (message.messageType) {
      case 'AuthenticationTokenResponse': {
        const token = typeof data.authenticationToken === 'string' ? data.authenticationToken : '';
        if (!token) { this.setState('denied'); return; }
        this.token = token;
        this.events.onToken(token);
        this.request('AuthenticationRequest', { ...PLUGIN, authenticationToken: token });
        return;
      }
      case 'AuthenticationResponse':
        if (data.authenticated === true) { this.setState('connected'); return; }
        // The token was revoked in VTube Studio (or belongs to another install): ask again.
        this.token = '';
        this.events.onToken('');
        this.askPermission();
        return;
      case 'APIError':
        // 50: the user pressed "Deny" on the permission prompt.
        if (data.errorID === 50) { this.setState('denied'); this.close(); }
        return;
      default:
    }
  }

  /** Sends a request; returns its id, or undefined when not connected. */
  private request(messageType: string, data: unknown): string | undefined {
    if (this.socket?.readyState !== WebSocket.OPEN) return undefined;
    const requestID = `lithing-${++this.requestCount}`;
    this.socket.send(JSON.stringify({ apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID, messageType, data }));
    return requestID;
  }

  private unreachable(): void {
    this.setState('unreachable');
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => { if (this.enabled && !this.socket) this.connect(); }, RETRY_MS);
  }

  private close(): void {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
    this.failPending();
  }

  private failPending(): void {
    for (const [, waiting] of this.pending) { window.clearTimeout(waiting.timer); waiting.reject(new Error('VTube Studio disconnected')); }
    this.pending.clear();
  }

  private setState(state: VTubeStudioState): void {
    if (state === this.state) return;
    this.state = state;
    this.events.onState(state);
  }
}

/** VTube Studio's default input parameters we fill (the basics; no custom ones). */
const DEFAULT_PARAMETERS = [
  'FaceAngleX', 'FaceAngleY', 'FaceAngleZ', 'FacePositionX', 'FacePositionY', 'FacePositionZ',
  'EyeOpenLeft', 'EyeOpenRight', 'EyeLeftX', 'EyeLeftY', 'EyeRightX', 'EyeRightY',
  'MouthOpen', 'MouthSmile', 'BrowLeftY', 'BrowRightY', 'Brows'
] as const;
type DefaultParameter = typeof DEFAULT_PARAMETERS[number];
