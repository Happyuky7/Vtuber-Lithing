import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { Translate } from '../locales';
import { encodeQr, qrSvg } from './qr-code';

/** Camera selector value meaning "the phone linked over the LAN". */
export const PHONE_LINK_CAMERA = 'phone-link';

export interface PhoneLinkInfo { port: number; addresses: string[]; code: string; }
export type PhoneLinkState = 'waiting' | 'connected' | 'disconnected';
/** Why a pairing ended by itself: no phone in ten minutes, the phone did not come back, or too many wrong codes. */
export type PhoneLinkEnd = 'expired' | 'lost' | 'wrong-codes';
/** What the Settings status block shows: the server's state as the user sees it. */
export interface PhoneServerStatus { state: 'stopped' | 'waiting' | 'connected' | 'receiving'; device?: string; info?: PhoneLinkInfo; }
export interface PhoneVideoInfo { width?: number; height?: number; facing?: 'user' | 'environment'; }

export interface PhoneLinkHandlers {
  onState(state: PhoneLinkState, device?: string): void;
  /** The phone's video is flowing and can be handed to the face tracker. */
  onStream(stream: MediaStream): void;
  /** The stream given to onStream is gone (bye, disconnect or a failed connection). */
  onStreamEnded(): void;
  /** The PC stopped listening by itself. The next start() has a new code. */
  onStopped?(reason: PhoneLinkEnd): void;
  onInfo?(info: PhoneVideoInfo): void;
  onError?(error: unknown): void;
}

type SignalMessage =
  | { type: 'offer'; sdp: string }
  | { type: 'ice'; candidate?: RTCIceCandidateInit | null }
  | { type: 'bye' }
  | ({ type: 'info' } & PhoneVideoInfo);

/** Longer texts are not signalling (the backend has the same limit). */
const MAX_SIGNAL_LENGTH = 64 * 1024;
/** Candidates that may wait for the offer; a phone has a handful. */
const MAX_PENDING_CANDIDATES = 32;

/**
 * Desktop side of the phone camera link. The Rust backend runs the LAN
 * signalling server and checks the pairing code; this answers the phone's
 * WebRTC offer and exposes the received video as a MediaStream. No STUN/TURN:
 * both devices are on the same network, so host candidates are enough.
 */
export class PhoneLink {
  private peer?: RTCPeerConnection;
  private pendingStream?: MediaStream;
  private liveStream?: MediaStream;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private unlisten: UnlistenFn[] = [];
  // Signalling is handled strictly in order, so ICE never races the offer.
  private queue: Promise<void> = Promise.resolve();
  private currentState: PhoneLinkState | 'stopped' = 'stopped';
  private currentDevice?: string;
  private currentInfo?: PhoneLinkInfo;

  constructor(private readonly handlers: PhoneLinkHandlers) {}

  get state(): PhoneLinkState | 'stopped' { return this.currentState; }
  get device(): string | undefined { return this.currentDevice; }
  get info(): PhoneLinkInfo | undefined { return this.currentInfo; }
  /** The phone's video once the connection is up. */
  get stream(): MediaStream | undefined { return this.liveStream; }

  /** `preferredPort` is only used when the server is not running yet; it falls back through the next nine ports. */
  async start(preferredPort?: number): Promise<PhoneLinkInfo> {
    await this.subscribe();
    try {
      const info = await invoke<PhoneLinkInfo>('phone_link_start', { preferredPort: preferredPort ?? null });
      // The previous pairing may have run out while this one was opening.
      await this.subscribe();
      this.currentInfo = info;
    } catch (error) {
      this.release();
      throw error;
    }
    if (this.currentState === 'stopped') this.currentState = 'waiting';
    return this.currentInfo;
  }

  private async subscribe(): Promise<void> {
    if (this.unlisten.length) return;
    this.unlisten = await Promise.all([
      listen<{ state: PhoneLinkState | 'stopped'; device?: string; reason?: PhoneLinkEnd }>('phone-link://status', ({ payload }) => this.handleStatus(payload.state, payload.device, payload.reason)),
      listen<string>('phone-link://message', (event) => { this.queue = this.queue.then(() => this.handleMessage(event.payload)).catch((error) => this.handlers.onError?.(error)); })
    ]);
  }

  async stop(): Promise<void> {
    if (this.currentState === 'connected') await this.send({ type: 'bye' }).catch(() => undefined);
    this.currentState = 'stopped';
    this.closePeer();
    try { await invoke('phone_link_stop'); }
    finally { this.release(); }
  }

  /**
   * Asks the phone to send this resolution (v1 optional extension). Phones that
   * predate it ignore the frame, so nothing may depend on it being honoured.
   */
  async request(width: number, height: number): Promise<void> {
    if (this.currentState !== 'connected') return;
    await this.send({ type: 'request', width, height }).catch(() => undefined);
  }

  private release(): void {
    this.unlisten.forEach((unlisten) => unlisten());
    this.unlisten = [];
    this.currentState = 'stopped';
    this.currentDevice = undefined;
    this.currentInfo = undefined;
  }

  private send(message: object): Promise<void> {
    return invoke('phone_link_send', { message: JSON.stringify(message) });
  }

  private handleStatus(state: PhoneLinkState | 'stopped', device?: string, reason: PhoneLinkEnd = 'lost'): void {
    if (this.currentState === 'stopped') return;
    if (state === 'stopped') {
      this.closePeer();
      this.release();
      this.handlers.onStopped?.(reason);
      return;
    }
    this.currentState = state;
    if (state === 'connected') this.currentDevice = device;
    // The server listens again for a little over a minute, so that the same phone can come back.
    if (state === 'disconnected') this.closePeer();
    this.handlers.onState(state, device ?? this.currentDevice);
  }

  private async handleMessage(raw: string): Promise<void> {
    if (raw.length > MAX_SIGNAL_LENGTH) return;
    let message: SignalMessage | null;
    try { message = JSON.parse(raw) as SignalMessage | null; } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (this.currentState === 'stopped') return;
    if (message.type === 'offer' && typeof message.sdp === 'string') await this.answer(message.sdp);
    else if (message.type === 'ice' && message.candidate) await this.addCandidate(message.candidate);
    else if (message.type === 'bye') this.closePeer();
    else if (message.type === 'info') this.handlers.onInfo?.({ width: message.width, height: message.height, facing: message.facing });
  }

  private async answer(sdp: string): Promise<void> {
    // A new offer (the phone switched cameras or reconnected) replaces the old call.
    this.closePeer();
    const peer = new RTCPeerConnection({ iceServers: [] });
    this.peer = peer;
    peer.ontrack = (event) => {
      if (this.peer !== peer || event.track.kind !== 'video') return;
      this.pendingStream = event.streams[0] ?? new MediaStream([event.track]);
      this.announceStream(peer);
    };
    peer.onicecandidate = ({ candidate }) => {
      if (!candidate || this.peer !== peer) return;
      void this.send({ type: 'ice', candidate: { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex } }).catch(() => undefined);
    };
    peer.onconnectionstatechange = () => {
      if (this.peer !== peer) return;
      if (peer.connectionState === 'connected') this.announceStream(peer);
      else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') this.closePeer();
    };
    // The browser's own error quotes the SDP, and errors are shown and logged.
    try { await peer.setRemoteDescription({ type: 'offer', sdp }); }
    catch { throw new Error('The phone sent a video offer this PC cannot use.'); }
    for (const candidate of this.pendingCandidates.splice(0)) await peer.addIceCandidate(candidate).catch(() => undefined);
    await peer.setLocalDescription(await peer.createAnswer());
    if (this.peer !== peer || !peer.localDescription) return;
    await this.send({ type: 'answer', sdp: peer.localDescription.sdp });
  }

  private async addCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    // Candidates that arrive before the offer wait for it.
    if (!this.peer?.remoteDescription) {
      if (this.pendingCandidates.length < MAX_PENDING_CANDIDATES) this.pendingCandidates.push(candidate);
      return;
    }
    await this.peer.addIceCandidate(candidate).catch(() => undefined);
  }

  /** The track arrives with the offer, but frames only flow once ICE connects. */
  private announceStream(peer: RTCPeerConnection): void {
    if (this.liveStream || !this.pendingStream || peer.connectionState !== 'connected') return;
    this.liveStream = this.pendingStream;
    this.handlers.onStream(this.liveStream);
  }

  private closePeer(): void {
    const hadStream = Boolean(this.liveStream);
    const peer = this.peer;
    this.peer = undefined;
    this.pendingStream = undefined;
    this.liveStream = undefined;
    this.pendingCandidates = [];
    peer?.close();
    if (hadStream) this.handlers.onStreamEnded();
  }
}

export interface PhoneLinkDialog {
  setState(state: PhoneLinkState | 'receiving', device?: string): void;
  close(): void;
  readonly open: boolean;
}

/**
 * Pairing details for the phone: address, port, code and the same as a QR link.
 * With `startTracking`, tracking waits for the user: a button for it is enabled
 * once the phone's video arrives.
 */
export function showPhoneLinkDialog(t: Translate, info: PhoneLinkInfo, actions: { disconnect: () => void; closed?: () => void; startTracking?: () => void }): PhoneLinkDialog {
  document.querySelector('.phone-link-modal')?.remove();
  const modal = document.createElement('section');
  modal.className = 'notice-modal phone-link-modal';
  modal.innerHTML = `
    <div class="notice-dialog phone-link-dialog" role="dialog" aria-modal="true">
      <h1>${t('phoneLinkTitle')}</h1>
      <p>${t('phoneLinkIntro')}</p>
      <div class="phone-link-body">
        <div class="phone-link-qr"></div>
        <dl class="phone-link-details">
          <div><dt>${t('phoneLinkAddress')}</dt><dd class="phone-link-addresses"></dd></div>
          <div><dt>${t('phoneLinkPort')}</dt><dd><code>${info.port}</code></dd></div>
          <div><dt>${t('phoneLinkCode')}</dt><dd class="phone-link-code">${escapeHtml(info.code)}</dd></div>
        </dl>
      </div>
      <p class="phone-link-state" data-state="waiting">${t('phoneLinkWaiting')}</p>
      <p class="hint phone-link-firewall">${t('phoneLinkFirewall')}</p>
      <div class="update-actions">${actions.startTracking ? `<button type="button" class="primary phone-link-start" disabled>${t('phoneSettingsStartTracking')}</button>` : ''}<button type="button" class="${actions.startTracking ? 'secondary' : 'primary'} phone-link-close">${t('close')}</button><button type="button" class="secondary phone-link-disconnect">${t('phoneLinkStop')}</button></div>
    </div>`;
  const addressList = modal.querySelector<HTMLElement>('.phone-link-addresses')!;
  const qr = modal.querySelector<HTMLElement>('.phone-link-qr')!;
  const showAddress = (host: string) => {
    addressList.querySelectorAll<HTMLButtonElement>('button').forEach((button) => button.classList.toggle('active', button.dataset.host === host));
    const link = `vtuberlithing://link?host=${encodeURIComponent(host)}&port=${info.port}&code=${encodeURIComponent(info.code)}`;
    qr.innerHTML = qrSvg(encodeQr(link), link);
    qr.title = link;
  };
  if (info.addresses.length) {
    // Several adapters (Wi-Fi plus Ethernet, VPNs) give several addresses; the
    // first is the best guess and any other one can be picked for the QR.
    addressList.innerHTML = info.addresses.map((host) => `<button type="button" data-host="${escapeHtml(host)}">${escapeHtml(host)}</button>`).join('');
    addressList.querySelectorAll<HTMLButtonElement>('button').forEach((button) => button.addEventListener('click', () => showAddress(button.dataset.host ?? '')));
    showAddress(info.addresses[0]);
  } else {
    addressList.innerHTML = `<span class="phone-link-warning">${t('phoneLinkNoAddress')}</span>`;
    qr.remove();
    modal.querySelector('.phone-link-body')?.classList.add('no-qr');
  }

  const stateLine = modal.querySelector<HTMLElement>('.phone-link-state')!;
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    modal.remove();
    actions.closed?.();
  };
  modal.querySelector('.phone-link-close')?.addEventListener('click', close);
  modal.querySelector('.phone-link-disconnect')?.addEventListener('click', () => { close(); actions.disconnect(); });
  const startButton = modal.querySelector<HTMLButtonElement>('.phone-link-start');
  startButton?.addEventListener('click', () => { close(); actions.startTracking?.(); });
  document.body.append(modal);

  return {
    get open() { return open; },
    setState(state, device) {
      stateLine.dataset.state = state;
      if (startButton) startButton.disabled = state !== 'receiving';
      const name = device ? ` · ${device}` : '';
      stateLine.textContent = state === 'waiting' ? t('phoneLinkWaiting')
        : state === 'connected' ? `${t('phoneLinkConnected')}${name}`
          : state === 'receiving' ? `${t('phoneLinkReceiving')}${name}`
            : t('phoneLinkDisconnected');
    },
    close
  };
}

function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
