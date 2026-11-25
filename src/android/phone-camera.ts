/**
 * Sends this phone's camera to the desktop app over the LAN (Phone Link v1).
 *
 * The desktop backend serves one WebSocket at ws://<pc>:<port>/link for pairing
 * and signalling; the video itself goes peer to peer over WebRTC with host
 * candidates only. The phone is the WebSocket client *and* the WebRTC offerer.
 */

export type PhoneCameraFacing = 'user' | 'environment';

export interface PhoneCameraResolution { width: number; height: number; }

export const phoneCameraResolutions: PhoneCameraResolution[] = [
  { width: 640, height: 480 },
  { width: 1280, height: 720 }
];

export const PHONE_LINK_DEFAULT_PORT = 47830;
const PROTOCOL_VERSION = 1;
const APP_NAME = 'Vtuber-Lithing';

export type PhoneCameraState = 'idle' | 'connecting' | 'pairing' | 'negotiating' | 'linked' | 'unstable';

/** Why a session ended. `bye` is the PC hanging up on purpose. */
export type PhoneCameraFailure =
  | 'bad-code' | 'busy' | 'version'
  | 'unreachable' | 'timeout' | 'bye' | 'lost' | 'media' | 'camera' | 'unsupported';

export interface PhoneCameraTarget { host: string; port: number; code: string; }

export interface PhoneCameraEvents {
  state(state: PhoneCameraState): void;
  /** Called once per session when it ends for any reason other than stop(). */
  failed(reason: PhoneCameraFailure): void;
  /** The PC asked for another resolution (v1 optional `request` frame). */
  request?(resolution: PhoneCameraResolution): void;
}

type SignalMessage =
  | { type: 'welcome'; version: number }
  | { type: 'error'; reason: string }
  | { type: 'answer'; sdp: string }
  | { type: 'ice'; candidate: RTCIceCandidateInit }
  | { type: 'bye' }
  | { type: 'request'; width?: unknown; height?: unknown };

/** Opens the camera with the constraints the protocol asks for. */
export async function openPhoneCamera(facing: PhoneCameraFacing, resolution: PhoneCameraResolution, frameRate = 30): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia unavailable');
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: facing, width: { ideal: resolution.width }, height: { ideal: resolution.height }, frameRate: { ideal: frameRate } },
    audio: false
  });
}

export function phoneCameraSupported(): boolean {
  return typeof RTCPeerConnection === 'function' && typeof WebSocket === 'function' && !!navigator.mediaDevices?.getUserMedia;
}

/** IPv6 literals need brackets inside a URL. */
function linkUrl(host: string, port: number): string {
  const bare = host.replace(/^\[|\]$/g, '');
  return `ws://${bare.includes(':') ? `[${bare}]` : bare}:${port}/link`;
}

/**
 * Best human-readable model name. Chrome's reduced user agent says "Android 10; K",
 * so prefer the client hint when the webview exposes it.
 */
async function deviceName(): Promise<string> {
  const hints = (navigator as { userAgentData?: { getHighEntropyValues(keys: string[]): Promise<{ model?: string }> } }).userAgentData;
  try {
    const model = (await hints?.getHighEntropyValues(['model']))?.model?.trim();
    if (model) return model;
  } catch { /* hints refused */ }
  const match = /Android [\d.]+; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(navigator.userAgent);
  return match && match[1] !== 'K' ? match[1].trim() : 'Android';
}

/**
 * One pairing attempt. A new session is created for every Connect so no state
 * from a failed attempt leaks into the next one.
 */
export class PhoneCameraSession {
  private socket?: WebSocket;
  private peer?: RTCPeerConnection;
  private sender?: RTCRtpSender;
  private pendingIce: RTCIceCandidateInit[] = [];
  private timer?: number;
  private ended = false;
  private opened = false;
  private everLinked = false;

  constructor(private stream: MediaStream, private facing: PhoneCameraFacing, private readonly events: PhoneCameraEvents, private frameRate = 30) {}

  start(target: PhoneCameraTarget): void {
    this.events.state('connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(linkUrl(target.host, target.port));
    } catch {
      // A malformed host throws synchronously instead of firing `error`.
      this.fail('unreachable');
      return;
    }
    this.socket = socket;
    // An unroutable address can take a minute to fail on its own.
    this.arm(8000, 'unreachable');

    socket.addEventListener('open', async () => {
      this.opened = true;
      this.events.state('pairing');
      // The desktop closes a socket that stays silent for 10 s; answer well before.
      this.arm(10_000, 'timeout');
      this.send({ type: 'hello', version: PROTOCOL_VERSION, code: target.code, device: await deviceName(), app: APP_NAME });
    });
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      let message: SignalMessage;
      try { message = JSON.parse(event.data) as SignalMessage; } catch { return; }
      void this.handle(message);
    });
    socket.addEventListener('close', () => {
      if (this.ended) return;
      // Never opened: wrong address or port, a firewall, or another network.
      if (!this.opened) { this.fail('unreachable'); return; }
      // Once the video flows, signalling is no longer needed -- but `bye` travels
      // over it, so a dropped socket is how a crash or a stopped listener shows
      // up. Treat it as the end of the link.
      this.fail(this.everLinked || !this.peer ? 'lost' : 'media');
    });
  }

  /** Switches camera or resolution without renegotiating: the m-line stays the same. */
  async replaceStream(stream: MediaStream, facing: PhoneCameraFacing, frameRate = this.frameRate): Promise<void> {
    this.stream = stream;
    this.facing = facing;
    this.frameRate = frameRate;
    const track = stream.getVideoTracks()[0];
    if (this.sender && track) {
      await this.sender.replaceTrack(track);
      await this.tuneEncoder(track);
    }
    this.sendInfo();
  }

  /** Ends the session from this side. No `failed` event follows. */
  stop(): void {
    if (this.ended) return;
    this.send({ type: 'bye' });
    this.teardown();
    this.events.state('idle');
  }

  private async handle(message: SignalMessage): Promise<void> {
    if (this.ended) return;
    switch (message.type) {
      case 'welcome':
        if (message.version !== PROTOCOL_VERSION) { this.fail('version'); return; }
        await this.offer();
        return;
      case 'error': {
        const reason = message.reason === 'bad-code' || message.reason === 'busy' || message.reason === 'version' ? message.reason : 'lost';
        this.fail(reason);
        return;
      }
      case 'answer':
        if (!this.peer) return;
        try {
          await this.peer.setRemoteDescription({ type: 'answer', sdp: message.sdp });
          for (const candidate of this.pendingIce.splice(0)) await this.peer.addIceCandidate(candidate).catch(() => undefined);
        } catch { this.fail('media'); }
        return;
      case 'ice':
        if (!this.peer || !message.candidate) return;
        // Trickled candidates can overtake the answer.
        if (!this.peer.remoteDescription) { this.pendingIce.push(message.candidate); return; }
        await this.peer.addIceCandidate(message.candidate).catch(() => undefined);
        return;
      case 'bye':
        this.fail('bye');
        return;
      case 'request': {
        // Optional: the PC's preferred quality. Nonsense sizes are ignored.
        const { width, height } = message;
        if (typeof width !== 'number' || typeof height !== 'number' || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width > 7680 || height > 7680) return;
        this.events.request?.({ width, height });
        return;
      }
      // Any other type comes from a newer PC and is ignored.
    }
  }

  private async offer(): Promise<void> {
    const track = this.stream.getVideoTracks()[0];
    if (!track) { this.fail('camera'); return; }
    this.events.state('negotiating');
    // Same LAN only: host candidates are all that can work, and no STUN keeps
    // the phone from contacting anything but the PC.
    const peer = new RTCPeerConnection({ iceServers: [] });
    this.peer = peer;
    peer.addEventListener('icecandidate', (event) => {
      // A null candidate marks the end of gathering; the protocol has no frame for it.
      if (!event.candidate) return;
      const { candidate, sdpMid, sdpMLineIndex } = event.candidate;
      this.send({ type: 'ice', candidate: { candidate, sdpMid, sdpMLineIndex } });
    });
    peer.addEventListener('connectionstatechange', () => {
      if (this.ended) return;
      switch (peer.connectionState) {
        case 'connected':
          this.everLinked = true;
          window.clearTimeout(this.timer);
          this.events.state('linked');
          return;
        // Wi-Fi hiccups recover by themselves within a few seconds.
        case 'disconnected':
          if (this.everLinked) this.events.state('unstable');
          return;
        case 'failed':
          this.fail(this.everLinked ? 'lost' : 'media');
          return;
      }
    });
    this.sender = peer.addTrack(track, this.stream);
    // Video only: the PC tracks the face, it has no use for audio.
    try {
      const description = await peer.createOffer();
      await peer.setLocalDescription(description);
      this.send({ type: 'offer', sdp: peer.localDescription?.sdp ?? description.sdp ?? '' });
    } catch {
      this.fail('media');
      return;
    }
    this.sendInfo();
    void this.tuneEncoder(track);
    // ICE on a LAN settles in well under a second; 20 s means a firewall or AP isolation.
    this.arm(20_000, 'media');
  }

  /** Face tracking wants detail at a steady frame rate rather than the WebRTC default ramp. */
  private async tuneEncoder(track: MediaStreamTrack): Promise<void> {
    if (!this.sender) return;
    try {
      const parameters = this.sender.getParameters();
      if (!parameters.encodings?.length) return;
      const width = track.getSettings().width ?? 640;
      parameters.encodings[0].maxBitrate = width >= 1280 ? 3_000_000 : 1_500_000;
      parameters.encodings[0].maxFramerate = this.frameRate;
      await this.sender.setParameters(parameters);
    } catch { /* not every webview lets us tune the encoder */ }
  }

  private sendInfo(): void {
    const settings = this.stream.getVideoTracks()[0]?.getSettings();
    if (!settings) return;
    this.send({ type: 'info', width: settings.width ?? 0, height: settings.height ?? 0, facing: this.facing });
  }

  private send(message: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private arm(ms: number, reason: PhoneCameraFailure): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.fail(reason), ms);
  }

  private fail(reason: PhoneCameraFailure): void {
    if (this.ended) return;
    // Our own `bye` lets the desktop drop its peer at once instead of timing out.
    if (reason !== 'bye') this.send({ type: 'bye' });
    this.teardown();
    this.events.state('idle');
    this.events.failed(reason);
  }

  /** Stops signalling and the peer, never the camera: the preview outlives a session. */
  private teardown(): void {
    this.ended = true;
    window.clearTimeout(this.timer);
    try { this.peer?.close(); } catch { /* already closed */ }
    try { this.socket?.close(1000); } catch { /* already closed */ }
    this.peer = undefined;
    this.sender = undefined;
    this.socket = undefined;
    this.pendingIce = [];
  }
}
