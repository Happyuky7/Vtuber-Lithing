import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as p from '../src/extensions/obs-websocket/protocol';

/** An independent implementation with node:crypto. */
const reference = (password: string, salt: string, challenge: string) => {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
};

describe('OBS WebSocket: authentication', () => {
  it('matches the obs-websocket protocol docs example', async () => {
    expect(await p.authenticationString('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='))
      .toBe('1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=');
  });

  it('matches node:crypto for unicode, empty and long passwords', async () => {
    for (const [password, salt, challenge] of [['pässwörd 🎥', 'abc', 'def'], ['', 's', 'c'], ['a'.repeat(300), 'salt', 'challenge']]) {
      expect(await p.authenticationString(password, salt, challenge)).toBe(reference(password, salt, challenge));
    }
  });
});

describe('OBS WebSocket: messages', () => {
  it('Identify, with and without authentication', () => {
    expect(p.identifyMessage()).toEqual({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 5 } });
    expect(p.identifyMessage('xyz')).toEqual({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 5, authentication: 'xyz' } });
  });

  it('Request, with and without data', () => {
    expect(p.requestMessage('SetCurrentProgramScene', 'r1', { sceneName: 'A' })).toEqual({ op: 6, d: { requestType: 'SetCurrentProgramScene', requestId: 'r1', requestData: { sceneName: 'A' } } });
    expect(p.requestMessage('GetSceneList', 'r2')).toEqual({ op: 6, d: { requestType: 'GetSceneList', requestId: 'r2' } });
  });

  it('junk messages are rejected', () => {
    for (const raw of ['nope', '{"op":"0","d":{}}', '{"op":0,"d":[]}', '{"op":1.5,"d":{}}', 'null', '{"op":0}', 42, undefined]) expect(p.parseMessage(raw)).toBeUndefined();
  });

  it('Hello with and without authentication', () => {
    const hello = p.parseHello(p.parseMessage('{"op":0,"d":{"obsWebSocketVersion":"5.5.2","rpcVersion":1,"authentication":{"challenge":"c","salt":"s"}}}')!);
    expect(hello).toEqual({ rpcVersion: 1, obsWebSocketVersion: '5.5.2', authentication: { challenge: 'c', salt: 's' } });
    expect(p.parseHello(p.parseMessage('{"op":0,"d":{"obsWebSocketVersion":"5.0.0","rpcVersion":1}}')!)?.authentication).toBeUndefined();
    expect(p.parseHello(p.parseMessage('{"op":0,"d":{"rpcVersion":"1"}}')!)).toBeUndefined();
    expect(p.parseHello(p.parseMessage('{"op":2,"d":{"rpcVersion":1}}')!)).toBeUndefined();
  });

  it('responses: scene list in dock order, program scene, failures', () => {
    const ok = p.parseResponse(p.parseMessage('{"op":7,"d":{"requestType":"GetSceneList","requestId":"r2","requestStatus":{"result":true,"code":100},"responseData":{"currentProgramSceneName":"Main","scenes":[{"sceneIndex":0,"sceneName":"BRB"},{"sceneIndex":2,"sceneName":"Main"},{"sceneIndex":1,"sceneName":"Chat"}]}}}')!)!;
    expect(ok.ok).toBe(true);
    expect(p.sceneNames(ok.data)).toEqual(['Main', 'Chat', 'BRB']);
    expect(p.programScene(ok.data)).toBe('Main');
    const bad = p.parseResponse(p.parseMessage('{"op":7,"d":{"requestType":"SetCurrentProgramScene","requestId":"r3","requestStatus":{"result":false,"code":600,"comment":"No source was found by the name of `X`."}}}')!)!;
    expect([bad.ok, bad.code, bad.comment]).toEqual([false, 600, 'No source was found by the name of `X`.']);
    expect(bad.data).toEqual({});
    expect(p.parseResponse(p.parseMessage('{"op":7,"d":{"requestId":5}}')!)).toBeUndefined();
    expect(p.sceneNames({ scenes: 'x' })).toEqual([]);
    expect(p.sceneNames({ scenes: [null, { sceneName: 3 }, { sceneName: 'Only' }] })).toEqual(['Only']);
  });

  it('events', () => {
    const event = p.parseEvent(p.parseMessage('{"op":5,"d":{"eventType":"CurrentProgramSceneChanged","eventIntent":4,"eventData":{"sceneName":"Chat","sceneUuid":"u"}}}')!)!;
    expect(event.type).toBe('CurrentProgramSceneChanged');
    expect(p.programScene(event.data)).toBe('Chat');
    expect(p.parseEvent(p.parseMessage('{"op":5,"d":{"eventType":"ExitStarted"}}')!)).toEqual({ type: 'ExitStarted', data: {} });
  });
});

describe('OBS WebSocket: connection', () => {
  it('classifies closes', () => {
    expect(p.classifyClose(4009, false, true, true)).toBe('wrong-password');
    expect(p.classifyClose(4009, false, true, false)).toBe('password-needed');
    expect(p.classifyClose(4010, false, false, false)).toBe('unsupported');
    expect(p.classifyClose(1006, false, true, false)).toBe('password-needed');
    expect(p.classifyClose(1006, false, false, false)).toBe('unreachable');
    expect(p.classifyClose(1006, true, false, false)).toBe('closed');
  });

  it('retries only what can succeed, with backoff up to 30 s', () => {
    expect(p.shouldRetry('unreachable')).toBe(true);
    expect(p.shouldRetry('closed')).toBe(true);
    for (const failure of ['wrong-password', 'password-needed', 'unsupported'] as const) expect(p.shouldRetry(failure)).toBe(false);
    expect([-1, 0, 1, 2, 3, 4, 10, 99].map(p.retryDelayMs)).toEqual([2000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it('builds the socket address from what the user typed', () => {
    expect(p.socketUrl('', 4455)).toBe('ws://127.0.0.1:4455');
    expect(p.socketUrl(' 192.168.1.20 ', 4455)).toBe('ws://192.168.1.20:4455');
    expect(p.socketUrl('ws://pc.local/', 4444)).toBe('ws://pc.local:4444');
    expect(p.socketUrl('WSS://pc.local/path', 4444)).toBe('ws://pc.local:4444');
    expect(p.socketUrl('::1', 0)).toBe('ws://[::1]:4455');
    // A port typed in the address wins over the Port field.
    expect(p.socketUrl('192.168.1.20:4456', 4455)).toBe('ws://192.168.1.20:4456');
    expect(p.socketUrl('ws://pc.local:4460/', 4455)).toBe('ws://pc.local:4460');
    expect(p.socketUrl('[::1]:4461', 4455)).toBe('ws://[::1]:4461');
    expect(p.socketUrl('[fe80::1]', 4455)).toBe('ws://[fe80::1]:4455');
    expect(p.socketUrl('pc.local:99999', 4455)).toBe('ws://pc.local:4455');
    expect(p.socketUrl('[::1]', 70000)).toBe('ws://[::1]:4455');
    expect(p.socketUrl('pc', 4455.5)).toBe('ws://pc:4455');
  });
});

describe('OBS WebSocket: scene rules and hotkeys', () => {
  const rules: p.SceneRule[] = [
    { id: 1, enabled: true, scene: 'BRB', expression: 'sad', pngEmotion: 'sad' },
    { id: 2, enabled: true, scene: 'Hype', expression: 'happy', pngEmotion: 'happy' },
    { id: 3, enabled: true, scene: 'hype ', expression: 'surprised', pngEmotion: '' },
    { id: 4, enabled: false, scene: 'Main', expression: 'angry', pngEmotion: 'angry' },
    { id: 5, enabled: true, scene: 'Chat', expression: 'happy', pngEmotion: '' },
    { id: 6, enabled: true, scene: '', expression: 'angry', pngEmotion: 'angry' }
  ];

  it('holds and releases expressions per program scene', () => {
    expect(p.sceneTransition(rules, undefined, 'Main')).toEqual({ release: [], hold: [], pngEmotions: [] });
    expect(p.sceneTransition(rules, undefined, 'BRB')).toEqual({ release: [], hold: ['sad'], pngEmotions: ['sad'] });
    expect(p.sceneTransition(rules, 'BRB', 'Hype')).toEqual({ release: ['sad'], hold: ['happy', 'surprised'], pngEmotions: ['happy'] });
    expect(p.sceneTransition(rules, 'Hype', 'Chat')).toEqual({ release: ['surprised'], hold: ['happy'], pngEmotions: [] });
    expect(p.sceneTransition(rules, 'Chat', 'Chat')).toEqual({ release: [], hold: ['happy'], pngEmotions: [] });
    expect(p.sceneTransition(rules, 'Chat', '')).toEqual({ release: ['happy'], hold: [], pngEmotions: [] });
  });

  it('after a drop the program scene holds its expressions again; a PNG emotion only for a new scene', () => {
    // Same scene as before the drop: expressions come back, no reaction just for reconnecting.
    expect(p.reconnectTransition(rules, 'BRB', 'brb')).toEqual({ release: [], hold: ['sad'], pngEmotions: [] });
    // OBS came back on another scene: as a switch to it.
    expect(p.reconnectTransition(rules, 'BRB', 'Hype')).toEqual({ release: [], hold: ['happy', 'surprised'], pngEmotions: ['happy'] });
    // Nothing was on air before (first connect): as sceneTransition from nothing.
    expect(p.reconnectTransition(rules, undefined, 'BRB')).toEqual(p.sceneTransition(rules, undefined, 'BRB'));
    expect(p.reconnectTransition(rules, 'BRB', 'Main')).toEqual({ release: [], hold: [], pngEmotions: [] });
  });

  it('scene names compare trimmed and case-insensitively; empty never matches', () => {
    expect(p.sameScene(' Hype', 'hype ')).toBe(true);
    expect(p.sameScene('', '')).toBe(false);
    expect(p.sameScene(undefined, 'a')).toBe(false);
  });

  it('hotkeys pick a scene case-insensitively; unassigned ones do nothing', () => {
    const hotkeys = [{ id: 1, key: 'F9', scene: 'BRB' }, { id: 2, key: 'B', scene: '' }];
    expect(p.hotkeyScene(hotkeys, 'f9')).toBe('BRB');
    expect(p.hotkeyScene(hotkeys, 'B')).toBeUndefined();
    expect(p.hotkeyScene([{ id: 1, key: '', scene: 'BRB' }], '')).toBeUndefined();
  });
});
