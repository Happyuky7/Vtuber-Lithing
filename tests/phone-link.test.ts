import { beforeEach, describe, expect, it, vi } from 'vitest';
import { repoFile } from './helpers';

/** The PC's side of the phone camera, with the backend and WebRTC replaced by fakes. */
const invoke = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return () => { if (listeners.get(name) === handler) listeners.delete(name); };
  }
}));

import { PhoneLink, type PhoneLinkHandlers } from '../src/app/phone-link';

const info = { port: 47830, addresses: ['192.168.1.2'], code: '123456' };

class FakePeer {
  static all: FakePeer[] = [];
  remoteDescription?: { sdp: string };
  localDescription?: { sdp: string };
  connectionState = 'new';
  candidates: unknown[] = [];
  closed = false;
  ontrack?: (event: unknown) => void;
  onconnectionstatechange?: () => void;
  constructor() { FakePeer.all.push(this); }
  async setRemoteDescription(description: { sdp: string }): Promise<void> {
    if (description.sdp.startsWith('bad')) throw new Error(`Failed to parse SessionDescription. ${description.sdp}`);
    this.remoteDescription = description;
  }
  async setLocalDescription(description: { sdp: string }): Promise<void> { this.localDescription = description; }
  async createAnswer(): Promise<{ sdp: string }> { return { sdp: 'answer' }; }
  async addIceCandidate(candidate: unknown): Promise<void> { this.candidates.push(candidate); }
  close(): void { this.closed = true; }
  connect(): void {
    this.ontrack?.({ track: { kind: 'video' }, streams: [{ id: 'video' }] });
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
  }
}

const emit = (name: 'status' | 'message', payload: unknown) => listeners.get(`phone-link://${name}`)?.({ payload });
const message = async (value: unknown) => {
  emit('message', typeof value === 'string' ? value : JSON.stringify(value));
  await vi.waitFor(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const sent = () => invoke.mock.calls.filter(([command]) => command === 'phone_link_send').map(([, args]) => JSON.parse((args as { message: string }).message) as { type: string });

function handlers() {
  return { onState: vi.fn(), onStream: vi.fn(), onStreamEnded: vi.fn(), onStopped: vi.fn(), onError: vi.fn() } satisfies PhoneLinkHandlers;
}

beforeEach(() => {
  listeners.clear();
  FakePeer.all = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => command === 'phone_link_start' ? info : undefined);
  vi.stubGlobal('RTCPeerConnection', FakePeer);
});

describe('phone camera link, PC side', () => {
  it('the same phone drops and comes back: its video ends and starts again', async () => {
    const events = handlers();
    const link = new PhoneLink(events);
    await link.start();
    for (let round = 1; round <= 2; round++) {
      emit('status', { state: 'connected', device: 'Pixel 7' });
      await message({ type: 'offer', sdp: 'offer' });
      FakePeer.all[round - 1].connect();
      expect(events.onStream).toHaveBeenCalledTimes(round);
      expect(sent().filter(({ type }) => type === 'answer')).toHaveLength(round);
      emit('status', { state: 'disconnected', device: 'Pixel 7' });
      expect(FakePeer.all[round - 1].closed).toBe(true);
      expect(events.onStreamEnded).toHaveBeenCalledTimes(round);
      expect(link.info, 'still waiting, with the same code').toEqual(info);
    }
    expect(events.onStopped).not.toHaveBeenCalled();
  });

  it.each(['expired', 'lost', 'wrong-codes'] as const)('the backend closes the pairing (%s): the code is forgotten and a new one can start', async (reason) => {
    const events = handlers();
    const link = new PhoneLink(events);
    await link.start();
    emit('status', { state: 'stopped', reason });
    expect(events.onStopped).toHaveBeenCalledWith(reason);
    expect(link.state).toBe('stopped');
    expect(link.info).toBeUndefined();
    expect(listeners.size).toBe(0);
    await link.start();
    expect(link.state).toBe('waiting');
    expect(listeners.size).toBe(2);
  });

  it('a pairing that runs out while the next one opens does not leave it deaf', async () => {
    const link = new PhoneLink(handlers());
    await link.start();
    invoke.mockImplementation(async () => { emit('status', { state: 'stopped', reason: 'lost' }); return info; });
    await link.start();
    expect(link.state).toBe('waiting');
    expect(listeners.size).toBe(2);
  });

  it('ignores what is too long or not signalling', async () => {
    const events = handlers();
    await new PhoneLink(events).start();
    emit('status', { state: 'connected' });
    for (const junk of [JSON.stringify({ type: 'offer', sdp: 'x'.repeat(64 * 1024) }), 'null', '7', '{', '{"type":"offer"}']) await message(junk);
    expect(FakePeer.all).toHaveLength(0);
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('keeps few candidates that arrive before the offer', async () => {
    await new PhoneLink(handlers()).start();
    emit('status', { state: 'connected' });
    const link = new PhoneLink(handlers()) as unknown as { addCandidate(candidate: object): Promise<void>; pendingCandidates: object[] };
    for (let index = 0; index < 100; index++) await link.addCandidate({ candidate: `c${index}` });
    expect(link.pendingCandidates).toHaveLength(32);
  });

  it('an error never carries the SDP', async () => {
    const events = handlers();
    await new PhoneLink(events).start();
    emit('status', { state: 'connected' });
    await message({ type: 'offer', sdp: 'bad a=fingerprint:sha-256 AA:BB' });
    expect(events.onError).toHaveBeenCalledTimes(1);
    expect(String(events.onError.mock.calls[0][0])).not.toContain('fingerprint');
  });

  it('the limit is the backend\'s, and the backend waits longer than the phone retries', () => {
    const rust = repoFile('src-tauri/src/phone_link/server.rs');
    expect(rust).toContain('const MAX_FRAME_BYTES: usize = 64 * 1024;');
    expect(repoFile('src/app/phone-link.ts')).toContain('const MAX_SIGNAL_LENGTH = 64 * 1024;');
    const wait = Number(/reconnect: Duration::from_secs\((\d+)\)/.exec(rust)![1]) * 1000;
    const retry = Number(/const retryWindow = ([\d_]+);/.exec(repoFile('src/android/phone-camera-page.ts'))![1].replaceAll('_', ''));
    expect(wait).toBeGreaterThan(retry);
  });
});
