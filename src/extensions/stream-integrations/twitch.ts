import { deleteSecret, readSecret, writeSecret } from '../../app/secure-secrets';
import type { ConnectionCallbacks, StreamEvent } from './types';

interface StoredTokens { clientId: string; accessToken: string; refreshToken: string; }
interface TwitchUser { id: string; login: string; }
interface EventSubMessage {
  metadata: { message_id: string; message_type: string; subscription_type?: string };
  payload: { session?: { id: string; keepalive_timeout_seconds: number | null; reconnect_url: string | null }; subscription?: { type: string; status: string }; event?: Record<string, unknown> };
}

const eventSubUrl = 'wss://eventsub.wss.twitch.tv/ws';
const scopes = ['channel:read:redemptions', 'bits:read', 'channel:read:subscriptions', 'moderator:read:followers', 'user:read:chat'];

/**
 * Twitch integration without a backend: authorises with the OAuth Device Code flow (public client, no
 * redirect or secret) and receives events through an EventSub WebSocket session.
 */
export class TwitchConnection {
  private tokens?: StoredTokens;
  private user?: TwitchUser;
  private socket?: WebSocket;
  private keepaliveTimer?: number;
  private reconnectTimer?: number;
  private reconnectDelay = 1000;
  private keepaliveSeconds = 10;
  private pendingRefresh?: Promise<void>;
  private generation = 0;
  /** Counts Logouts: a token that arrives after one (a refresh or sign-in in flight) is not saved again. */
  private logouts = 0;
  private readonly seenMessages: string[] = [];

  constructor(private readonly callbacks: ConnectionCallbacks) {}

  /** Connects with the stored token. With `interactive` it falls back to a new device authorisation. */
  async connect(clientId: string, interactive: boolean): Promise<void> {
    this.disconnect();
    const generation = ++this.generation;
    clientId = clientId.trim();
    if (!clientId) throw new Error('Client ID');
    this.callbacks.onStatus({ state: 'connecting' });
    try {
      const stored = await loadTokens();
      this.tokens = stored?.clientId === clientId ? stored : undefined;
      this.user = this.tokens ? await this.validate().catch(() => undefined) : undefined;
      if (!this.user && this.tokens) this.user = await this.refresh().then(() => this.validate()).catch(() => undefined);
      if (!this.user) {
        if (!interactive) { this.callbacks.onStatus({ state: 'idle' }); return; }
        await this.authorize(clientId, generation);
        this.user = await this.validate();
      }
      if (generation !== this.generation) return;
      this.openSocket(eventSubUrl, generation);
    } catch (error) {
      if (generation !== this.generation) return;
      this.callbacks.onStatus({ state: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }

  disconnect(): void {
    this.generation++;
    window.clearTimeout(this.keepaliveTimer);
    window.clearTimeout(this.reconnectTimer);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.callbacks.onStatus({ state: 'idle' });
  }

  /** Forgets the stored token so the next connection asks for authorisation again. */
  logout(): void {
    this.disconnect();
    this.logouts++;
    void deleteSecret('twitch-auth');
    this.tokens = undefined;
    this.user = undefined;
  }

  private async authorize(clientId: string, generation: number): Promise<void> {
    const device = await postForm<{ device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number }>('https://id.twitch.tv/oauth2/device', { client_id: clientId, scopes: scopes.join(' ') });
    this.callbacks.onStatus({ state: 'authorizing', userCode: device.user_code, verificationUri: device.verification_uri });
    const deadline = Date.now() + device.expires_in * 1000;
    let interval = Math.max(1, device.interval) * 1000;
    while (Date.now() < deadline) {
      await wait(interval);
      if (generation !== this.generation) throw new Error('cancelled');
      try {
        const token = await postForm<{ access_token: string; refresh_token: string }>('https://id.twitch.tv/oauth2/token', { client_id: clientId, scopes: scopes.join(' '), device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
        if (generation !== this.generation) throw new Error('cancelled');
        this.tokens = { clientId, accessToken: token.access_token, refreshToken: token.refresh_token };
        void saveTokens(this.tokens);
        this.callbacks.onStatus({ state: 'connecting' });
        return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        if (reason === 'slow_down') interval += 1000;
        else if (reason !== 'authorization_pending') throw error;
      }
    }
    throw new Error('Device code expired');
  }

  private async validate(): Promise<TwitchUser> {
    const response = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: `OAuth ${this.tokens?.accessToken ?? ''}` } });
    if (!response.ok) throw new Error(`validate ${response.status}`);
    const body = await response.json() as { user_id: string; login: string };
    return { id: body.user_id, login: body.login };
  }

  /** Public-client refresh tokens are single use, so concurrent 401s must share one refresh. */
  private refresh(): Promise<void> {
    this.pendingRefresh ??= this.refreshNow().finally(() => { this.pendingRefresh = undefined; });
    return this.pendingRefresh;
  }

  private async refreshNow(): Promise<void> {
    if (!this.tokens) throw new Error('No token');
    const logouts = this.logouts;
    const token = await postForm<{ access_token: string; refresh_token: string }>('https://id.twitch.tv/oauth2/token', { client_id: this.tokens.clientId, grant_type: 'refresh_token', refresh_token: this.tokens.refreshToken });
    if (logouts !== this.logouts || !this.tokens) throw new Error('Logged out');
    this.tokens = { ...this.tokens, accessToken: token.access_token, refreshToken: token.refresh_token };
    void saveTokens(this.tokens);
  }

  private openSocket(url: string, generation: number): void {
    const previous = this.socket;
    const socket = new WebSocket(url);
    socket.addEventListener('message', (message) => {
      if (generation !== this.generation) return;
      try { void this.onMessage(socket, previous, JSON.parse(String(message.data)) as EventSubMessage, generation); } catch { /* Ignore malformed frames. */ }
    });
    socket.addEventListener('close', () => {
      if (generation !== this.generation || socket !== this.socket) return;
      // Unexpected loss: a fresh session needs every subscription again.
      this.socket = undefined;
      window.clearTimeout(this.keepaliveTimer);
      this.callbacks.onStatus({ state: 'connecting' });
      this.reconnectTimer = window.setTimeout(() => this.openSocket(eventSubUrl, generation), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60000);
    });
    // A reconnect URL keeps the old socket alive until the new session is welcomed.
    if (!previous) this.socket = socket;
  }

  private async onMessage(socket: WebSocket, previous: WebSocket | undefined, message: EventSubMessage, generation: number): Promise<void> {
    const { metadata, payload } = message;
    if (metadata.message_type === 'session_welcome' && payload.session) {
      const migrated = Boolean(previous) && previous === this.socket;
      this.socket = socket;
      this.reconnectDelay = 1000;
      this.armKeepalive(socket, payload.session.keepalive_timeout_seconds);
      if (migrated) previous?.close();
      else await this.subscribeAll(payload.session.id);
      if (generation === this.generation) this.callbacks.onStatus({ state: 'connected', account: this.user?.login ?? '' });
      return;
    }
    if (socket !== this.socket) return;
    this.armKeepalive(socket);
    if (metadata.message_type === 'session_reconnect' && payload.session?.reconnect_url) this.openSocket(payload.session.reconnect_url, generation);
    if (metadata.message_type === 'revocation') this.callbacks.onWarning(`${payload.subscription?.type}: ${payload.subscription?.status}`);
    if (metadata.message_type !== 'notification' || !payload.event || !metadata.subscription_type) return;
    // Twitch may deliver a notification more than once.
    if (this.seenMessages.includes(metadata.message_id)) return;
    this.seenMessages.push(metadata.message_id);
    if (this.seenMessages.length > 200) this.seenMessages.shift();
    const event = normalize(metadata.subscription_type, payload.event);
    if (event) this.callbacks.onEvent(event);
  }

  private armKeepalive(socket: WebSocket, seconds?: number | null): void {
    if (seconds) this.keepaliveSeconds = seconds;
    window.clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = window.setTimeout(() => socket.close(), (this.keepaliveSeconds + 5) * 1000);
  }

  private async subscribeAll(sessionId: string): Promise<void> {
    const broadcaster = this.user?.id ?? '';
    const subscriptions: Array<[string, string, Record<string, string>]> = [
      ['channel.channel_points_custom_reward_redemption.add', '1', { broadcaster_user_id: broadcaster }],
      ['channel.cheer', '1', { broadcaster_user_id: broadcaster }],
      ['channel.subscribe', '1', { broadcaster_user_id: broadcaster }],
      ['channel.subscription.message', '1', { broadcaster_user_id: broadcaster }],
      ['channel.subscription.gift', '1', { broadcaster_user_id: broadcaster }],
      ['channel.follow', '2', { broadcaster_user_id: broadcaster, moderator_user_id: broadcaster }],
      ['channel.raid', '1', { to_broadcaster_user_id: broadcaster }],
      ['channel.chat.message', '1', { broadcaster_user_id: broadcaster, user_id: broadcaster }]
    ];
    const results = await Promise.allSettled(subscriptions.map(([type, version, condition]) => this.helix('eventsub/subscriptions', { method: 'POST', body: JSON.stringify({ type, version, condition, transport: { method: 'websocket', session_id: sessionId } }) })));
    // Channel points and bits need Affiliate/Partner status; a failure there must not block the rest.
    results.forEach((result, index) => { if (result.status === 'rejected') this.callbacks.onWarning(`${subscriptions[index][0]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`); });
  }

  private async helix(path: string, init: RequestInit, retried = false): Promise<unknown> {
    const response = await fetch(`https://api.twitch.tv/helix/${path}`, { ...init, headers: { Authorization: `Bearer ${this.tokens?.accessToken ?? ''}`, 'Client-Id': this.tokens?.clientId ?? '', 'Content-Type': 'application/json' } });
    if (response.status === 401 && !retried) {
      await this.refresh();
      return this.helix(path, init, true);
    }
    const body = await response.json().catch(() => ({})) as { message?: string };
    if (!response.ok) throw new Error(body.message ?? String(response.status));
    return body;
  }
}

function normalize(type: string, event: Record<string, unknown>): StreamEvent | undefined {
  const text = (key: string): string => typeof event[key] === 'string' ? event[key] as string : '';
  const number = (key: string): number => Number(event[key]) || 0;
  const user = text('user_name') || 'Anonymous';
  switch (type) {
    case 'channel.channel_points_custom_reward_redemption.add': {
      const reward = event.reward as { title?: string; cost?: number } | undefined;
      return { platform: 'twitch', type: 'redemption', user, amount: reward?.cost ?? 0, reward: reward?.title ?? '', message: text('user_input') };
    }
    case 'channel.cheer': return { platform: 'twitch', type: 'bits', user: event.is_anonymous ? 'Anonymous' : user, amount: number('bits'), message: text('message') };
    // Gifted subs arrive once as channel.subscription.gift and again per recipient; only the gift counts.
    case 'channel.subscribe': return event.is_gift ? undefined : { platform: 'twitch', type: 'subscription', user, amount: 1 };
    case 'channel.subscription.message': return { platform: 'twitch', type: 'subscription', user, amount: number('cumulative_months') || 1, message: (event.message as { text?: string } | undefined)?.text };
    case 'channel.subscription.gift': return { platform: 'twitch', type: 'gift', user: event.is_anonymous ? 'Anonymous' : user, amount: number('total') };
    case 'channel.follow': return { platform: 'twitch', type: 'follow', user, amount: 1 };
    case 'channel.raid': return { platform: 'twitch', type: 'raid', user: text('from_broadcaster_user_name'), amount: number('viewers') };
    case 'channel.chat.message': return { platform: 'twitch', type: 'chat', user: text('chatter_user_name'), amount: 0, message: (event.message as { text?: string } | undefined)?.text ?? '' };
    default: return undefined;
  }
}

async function postForm<T>(url: string, fields: Record<string, string>): Promise<T> {
  const response = await fetch(url, { method: 'POST', body: new URLSearchParams(fields) });
  const body = await response.json().catch(() => ({})) as T & { message?: string };
  if (!response.ok) throw new Error(body.message ?? String(response.status));
  return body;
}

/** The tokens live in the system's credential store where there is one (app/secure-secrets.ts). */
async function loadTokens(): Promise<StoredTokens | undefined> {
  try { return JSON.parse(await readSecret('twitch-auth') ?? 'null') ?? undefined; } catch { return undefined; }
}

function saveTokens(tokens: StoredTokens): Promise<unknown> { return writeSecret('twitch-auth', JSON.stringify(tokens)); }
function wait(milliseconds: number): Promise<void> { return new Promise((resolve) => window.setTimeout(resolve, milliseconds)); }
