import {
  authenticationString, classifyClose, identifyMessage, ObsOp, parseEvent, parseHello, parseMessage, parseResponse,
  programScene, requestMessage, retryDelayMs, sceneNames, shouldRetry, socketUrl, type ObsEvent, type ObsFailure, type ObsMessage
} from './protocol';

export type ObsStatus =
  | { state: 'off' }
  | { state: 'connecting' }
  | { state: 'connected'; version: string }
  | { state: 'failed'; failure: ObsFailure; retryInSeconds?: number };

export interface ObsConnectionEvents {
  onStatus(status: ObsStatus): void;
  /** The scene list and the program scene, on connect and whenever OBS changes them. */
  onScenes(scenes: string[], program: string | undefined): void;
  onProgramScene(scene: string): void;
}

/** How long OBS may take to answer one request. */
const REQUEST_TIMEOUT_MS = 5000;
/** A handshake that has not finished by then is given up (and retried). */
const HANDSHAKE_TIMEOUT_MS = 8000;

/**
 * One connection to obs-websocket v5, over the web view's own WebSocket. It never blocks: every
 * call returns at once and the state arrives through `onStatus`. While wanted, a lost connection
 * is retried with a growing delay; a wrong password waits for the user instead.
 */
export class ObsConnection {
  private socket?: WebSocket;
  private wanted = false;
  private url = '';
  private password = '';
  private attempt = 0;
  private retryTimer?: number;
  private handshakeTimer?: number;
  private requestCount = 0;
  private identified = false;
  private askedPassword = false;
  private version = '';
  private readonly pending = new Map<string, { resolve: (data: Record<string, unknown>) => void; reject: (error: Error) => void; timer: number }>();
  status: ObsStatus = { state: 'off' };

  constructor(private readonly events: ObsConnectionEvents) {}

  get connected(): boolean { return this.status.state === 'connected'; }

  /** Connects (or reconnects with new settings). */
  connect(host: string, port: number, password: string): void {
    this.wanted = true;
    this.url = socketUrl(host, port);
    this.password = password;
    this.attempt = 0;
    this.close();
    this.open();
  }

  disconnect(): void {
    this.wanted = false;
    this.close();
    this.setStatus({ state: 'off' });
  }

  /** Asks OBS to put a scene on program. Resolves false when not connected or OBS refused. */
  async setProgramScene(sceneName: string): Promise<boolean> {
    try {
      await this.request('SetCurrentProgramScene', { sceneName });
      return true;
    } catch { return false; }
  }

  async refreshScenes(): Promise<void> {
    try {
      const data = await this.request('GetSceneList');
      this.events.onScenes(sceneNames(data), programScene(data));
    } catch { /* the next connect lists them again */ }
  }

  /** `retry`: a timed retry keeps showing why the last attempt failed instead of flashing "connecting". */
  private open(retry = false): void {
    if (!retry) this.setStatus({ state: 'connecting' });
    this.identified = false;
    this.askedPassword = false;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.fail('unreachable');
      return;
    }
    this.socket = socket;
    window.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = window.setTimeout(() => { if (this.socket === socket && !this.identified) socket.close(); }, HANDSHAKE_TIMEOUT_MS);
    socket.onmessage = (event) => { if (this.socket === socket) void this.receive(socket, event.data); };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      window.clearTimeout(this.handshakeTimer);
      this.failPending();
      this.fail(classifyClose(event.code, this.identified, this.askedPassword, Boolean(this.password)));
    };
    socket.onerror = () => undefined;
  }

  private async receive(socket: WebSocket, raw: unknown): Promise<void> {
    const message = parseMessage(raw);
    if (!message) return;
    if (message.op === ObsOp.Hello) {
      const hello = parseHello(message);
      if (!hello) { socket.close(); return; }
      this.version = hello.obsWebSocketVersion;
      let authentication: string | undefined;
      if (hello.authentication) {
        this.askedPassword = true;
        // Without a password OBS would refuse anyway: say so at once rather than after a round trip.
        if (!this.password) { this.wanted = false; this.close(); this.setStatus({ state: 'failed', failure: 'password-needed' }); return; }
        authentication = await authenticationString(this.password, hello.authentication.salt, hello.authentication.challenge);
      }
      if (this.socket === socket) this.send(identifyMessage(authentication));
      return;
    }
    if (message.op === ObsOp.Identified) {
      this.identified = true;
      this.attempt = 0;
      window.clearTimeout(this.handshakeTimer);
      this.setStatus({ state: 'connected', version: this.version });
      void this.refreshScenes();
      return;
    }
    if (message.op === ObsOp.RequestResponse) {
      const response = parseResponse(message);
      const waiting = response && this.pending.get(response.requestId);
      if (!response || !waiting) return;
      this.pending.delete(response.requestId);
      window.clearTimeout(waiting.timer);
      if (response.ok) waiting.resolve(response.data);
      else waiting.reject(new Error(response.comment || `OBS error ${response.code}`));
      return;
    }
    if (message.op === ObsOp.Event) this.onEvent(parseEvent(message));
  }

  private onEvent(event: ObsEvent | undefined): void {
    if (!event) return;
    if (event.type === 'CurrentProgramSceneChanged') {
      const scene = programScene(event.data);
      if (scene !== undefined) this.events.onProgramScene(scene);
    } else if (event.type === 'SceneListChanged' || event.type === 'SceneNameChanged' || event.type === 'SceneCreated' || event.type === 'SceneRemoved') {
      void this.refreshScenes();
    } else if (event.type === 'ExitStarted') {
      // OBS is closing: it will drop the socket; the retry then waits for it to come back.
      this.socket?.close();
    }
  }

  private request(requestType: string, requestData?: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.identified || this.socket?.readyState !== WebSocket.OPEN) { reject(new Error('OBS is not connected')); return; }
      const requestId = `lithing-${++this.requestCount}`;
      const timer = window.setTimeout(() => { this.pending.delete(requestId); reject(new Error(`${requestType}: no answer`)); }, REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send(requestMessage(requestType, requestId, requestData));
    });
  }

  private send(message: ObsMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private fail(failure: ObsFailure): void {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (!this.wanted) return;
    if (!shouldRetry(failure)) {
      this.wanted = false;
      this.setStatus({ state: 'failed', failure });
      return;
    }
    const delay = retryDelayMs(this.attempt++);
    this.setStatus({ state: 'failed', failure, retryInSeconds: Math.round(delay / 1000) });
    this.retryTimer = window.setTimeout(() => { if (this.wanted && !this.socket) this.open(true); }, delay);
  }

  private close(): void {
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.handshakeTimer);
    this.retryTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.identified = false;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
    this.failPending();
  }

  private failPending(): void {
    for (const [id, waiting] of this.pending) {
      window.clearTimeout(waiting.timer);
      waiting.reject(new Error('OBS disconnected'));
      this.pending.delete(id);
    }
  }

  private setStatus(status: ObsStatus): void {
    this.status = status;
    this.events.onStatus(status);
  }
}
