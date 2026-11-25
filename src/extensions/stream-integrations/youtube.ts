import type { ConnectionCallbacks, StreamEvent } from './types';

interface ChatMessage {
  snippet: {
    type: string;
    displayMessage?: string;
    superChatDetails?: { amountMicros: string; currency: string; userComment?: string };
    superStickerDetails?: { amountMicros: string; currency: string };
    membershipGiftingDetails?: { giftMembershipsCount: number };
    memberMilestoneChatDetails?: { memberMonth: number; userComment?: string };
  };
  authorDetails?: { displayName: string };
}

const api = 'https://www.googleapis.com/youtube/v3';

/**
 * YouTube live chat reader using a Data API v3 key. Every poll spends daily quota, so the interval is
 * never shorter than the one YouTube asks for nor the one chosen by the user.
 */
export class YouTubeConnection {
  private timer?: number;
  private generation = 0;

  constructor(private readonly callbacks: ConnectionCallbacks) {}

  async connect(apiKey: string, video: string, intervalSeconds: number): Promise<void> {
    this.disconnect();
    const generation = ++this.generation;
    this.callbacks.onStatus({ state: 'connecting' });
    try {
      const videoId = parseVideoId(video);
      if (!apiKey.trim() || !videoId) throw new Error('API key / video');
      const details = await request<{ items: Array<{ snippet?: { channelTitle: string }; liveStreamingDetails?: { activeLiveChatId?: string } }> }>(`videos?part=liveStreamingDetails,snippet&id=${encodeURIComponent(videoId)}`, apiKey);
      const item = details.items[0];
      const chatId = item?.liveStreamingDetails?.activeLiveChatId;
      if (!chatId) throw new Error('No active live chat');
      // The first page is backlog: remember its token so old Super Chats do not throw on connect.
      const first = await this.page(chatId, apiKey);
      if (generation !== this.generation) return;
      this.callbacks.onStatus({ state: 'connected', account: item.snippet?.channelTitle ?? videoId });
      this.schedule(chatId, apiKey, first.nextPageToken, Math.max(first.pollingIntervalMillis, intervalSeconds * 1000), intervalSeconds, generation);
    } catch (error) {
      if (generation === this.generation) this.callbacks.onStatus({ state: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }

  disconnect(): void {
    this.generation++;
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.callbacks.onStatus({ state: 'idle' });
  }

  private schedule(chatId: string, apiKey: string, pageToken: string, delay: number, intervalSeconds: number, generation: number): void {
    this.timer = window.setTimeout(async () => {
      if (generation !== this.generation) return;
      try {
        const page = await this.page(chatId, apiKey, pageToken);
        if (generation !== this.generation) return;
        for (const message of page.items) {
          const event = normalize(message);
          if (event) this.callbacks.onEvent(event);
        }
        this.schedule(chatId, apiKey, page.nextPageToken, Math.max(page.pollingIntervalMillis, intervalSeconds * 1000), intervalSeconds, generation);
      } catch (error) {
        if (generation !== this.generation) return;
        this.timer = undefined;
        this.callbacks.onStatus({ state: 'error', message: error instanceof Error ? error.message : String(error) });
      }
    }, delay);
  }

  private page(chatId: string, apiKey: string, pageToken?: string): Promise<{ items: ChatMessage[]; nextPageToken: string; pollingIntervalMillis: number }> {
    return request(`liveChat/messages?part=snippet,authorDetails&maxResults=2000&liveChatId=${encodeURIComponent(chatId)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, apiKey);
  }
}

function normalize(message: ChatMessage): StreamEvent | undefined {
  const { snippet } = message;
  const user = message.authorDetails?.displayName ?? 'YouTube';
  switch (snippet.type) {
    case 'superChatEvent': return { platform: 'youtube', type: 'superchat', user, amount: micros(snippet.superChatDetails?.amountMicros), currency: snippet.superChatDetails?.currency, message: snippet.superChatDetails?.userComment };
    case 'superStickerEvent': return { platform: 'youtube', type: 'superchat', user, amount: micros(snippet.superStickerDetails?.amountMicros), currency: snippet.superStickerDetails?.currency };
    case 'newSponsorEvent': return { platform: 'youtube', type: 'membership', user, amount: 1 };
    case 'memberMilestoneChatEvent': return { platform: 'youtube', type: 'membership', user, amount: snippet.memberMilestoneChatDetails?.memberMonth ?? 1, message: snippet.memberMilestoneChatDetails?.userComment };
    case 'membershipGiftingEvent': return { platform: 'youtube', type: 'gift', user, amount: snippet.membershipGiftingDetails?.giftMembershipsCount ?? 1 };
    case 'textMessageEvent': return { platform: 'youtube', type: 'chat', user, amount: 0, message: snippet.displayMessage ?? '' };
    default: return undefined;
  }
}

/** Accepts a bare 11-character id or any watch, live, shorts or youtu.be URL. */
export function parseVideoId(input: string): string | undefined {
  const value = input.trim();
  if (/^[\w-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const id = url.searchParams.get('v') ?? (url.hostname.endsWith('youtu.be') ? url.pathname.slice(1) : url.pathname.match(/\/(?:live|shorts|embed)\/([\w-]{11})/)?.[1]);
    return id && /^[\w-]{11}$/.test(id) ? id : undefined;
  } catch { return undefined; }
}

async function request<T>(path: string, apiKey: string): Promise<T> {
  const response = await fetch(`${api}/${path}&key=${encodeURIComponent(apiKey.trim())}`);
  const body = await response.json().catch(() => ({})) as T & { error?: { message?: string; errors?: Array<{ reason?: string }> } };
  if (!response.ok) throw new Error(body.error?.errors?.[0]?.reason ?? body.error?.message ?? String(response.status));
  return body;
}

function micros(value?: string): number { return Math.round(Number(value ?? 0) / 10000) / 100; }
