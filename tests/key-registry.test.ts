import { afterEach, describe, expect, it } from 'vitest';
import { allKeyUses, canonicalKey, findKeyClashes, findKeyOwner, keyClashMessage, keyTakenBy, keyTakenMessage, newKeyClashes, provideKeyUses, resetKeyRegistry, type KeyUse } from '../src/app/key-registry';
import { pngKeyUses } from '../src/pngtuber/extras';
import type { PngTuberConfig } from '../src/pngtuber/sprite-set';
import { propsKeyUses } from '../src/extensions/props/model';

afterEach(() => resetKeyRegistry());

const use = (id: string, key: string, shareGroup?: string): KeyUse => ({ id, key, name: id, shareGroup });

describe('canonicalKey', () => {
  it('ignores case, modifier order and aliases', () => {
    expect(canonicalKey('h')).toBe(canonicalKey('H'));
    expect(canonicalKey('Shift+Ctrl+A')).toBe(canonicalKey('ctrl+shift+a'));
    expect(canonicalKey('Control+A')).toBe(canonicalKey('Ctrl+A'));
    expect(canonicalKey(' ')).toBe(canonicalKey('Space'));
    expect(canonicalKey('F10')).toBe('f10');
    expect(canonicalKey('+')).toBe('+');
    expect(canonicalKey('Ctrl++')).toBe('ctrl++');
    expect(canonicalKey('')).toBe('');
  });

  it('keeps a key with a modifier apart from the plain key', () => {
    expect(canonicalKey('Ctrl+A')).not.toBe(canonicalKey('A'));
  });
});

describe('findKeyOwner', () => {
  const uses = [use('app:resetHotkey', 'R'), use('expression:happy', 'H'), use('outfit:a', 'G'), use('png-accessory:1', 'X', 'png'), use('png-accessory:2', 'X', 'png')];

  it('names who uses the key, case-insensitive', () => {
    expect(findKeyOwner(uses, 'r', 'expression:sad')?.id).toBe('app:resetHotkey');
    expect(findKeyOwner(uses, 'h', 'outfit:b')?.id).toBe('expression:happy');
  });

  it('a thing may keep (re-press) its own key', () => {
    expect(findKeyOwner(uses, 'H', 'expression:happy')).toBeUndefined();
  });

  it('free and empty keys are free', () => {
    expect(findKeyOwner(uses, 'Q', 'outfit:a')).toBeUndefined();
    expect(findKeyOwner(uses, '', 'outfit:a')).toBeUndefined();
  });

  it('a share group may share its key, nobody else may take it', () => {
    expect(findKeyOwner(uses, 'X', 'png-accessory:3', 'png')).toBeUndefined();
    expect(findKeyOwner(uses, 'X', 'outfit:a')?.shareGroup).toBe('png');
    // A grouped use still may not take a key outside its group.
    expect(findKeyOwner(uses, 'G', 'png-accessory:3', 'png')?.id).toBe('outfit:a');
  });
});

describe('findKeyClashes', () => {
  it('finds keys saved twice before the check existed, ignoring wanted sharing', () => {
    const clashes = findKeyClashes([use('expression:happy', 'G'), use('outfit:a', 'g'), use('png-accessory:1', 'X', 'png'), use('png-accessory:2', 'X', 'png'), use('app:resetHotkey', 'R')]);
    expect(clashes).toHaveLength(1);
    expect(clashes[0].uses.map((item) => item.id)).toEqual(['expression:happy', 'outfit:a']);
  });

  it('a share group clashing with something else is one clash with two uses', () => {
    const clashes = findKeyClashes([use('png-accessory:1', 'X', 'png'), use('png-accessory:2', 'X', 'png'), use('obs:1', 'X')]);
    expect(clashes).toHaveLength(1);
    expect(clashes[0].uses.map((item) => item.id)).toEqual(['png-accessory:1', 'obs:1']);
  });
});

describe('registry', () => {
  it('collects every provider, skips empty keys and a provider that throws', () => {
    provideKeyUses('app', () => [use('app:resetHotkey', 'R'), use('app:calibrationProfileHotkey', '')]);
    provideKeyUses('outfits', () => [use('outfit:a', 'G')]);
    provideKeyUses('broken', () => { throw new Error('mid rebuild'); });
    expect(allKeyUses().map((item) => item.id)).toEqual(['app:resetHotkey', 'outfit:a']);
    expect(keyTakenBy('g', 'expression:happy')?.id).toBe('outfit:a');
  });

  it('a removed provider no longer holds its keys; a newer provider of the same source is kept', () => {
    const remove = provideKeyUses('obs-websocket', () => [use('obs:1', 'F1')]);
    const removeNewer = provideKeyUses('obs-websocket', () => [use('obs:2', 'F2')]);
    remove();
    expect(allKeyUses().map((item) => item.id)).toEqual(['obs:2']);
    removeNewer();
    expect(allKeyUses()).toEqual([]);
  });

  it('warns about each clash once', () => {
    provideKeyUses('a', () => [use('expression:happy', 'G')]);
    provideKeyUses('b', () => [use('outfit:a', 'G')]);
    expect(newKeyClashes()).toHaveLength(1);
    expect(newKeyClashes()).toHaveLength(0);
  });

  it('messages name who uses the key', () => {
    const t = ((key: string) => ({ keyUsedBy: 'Used by {name}.', keyClashWarning: '{key}: {names}' })[key] ?? key) as never;
    expect(keyTakenMessage(t, { id: 'x', key: 'R', name: 'Reset avatar' })).toBe('Used by Reset avatar.');
    expect(keyClashMessage(t, { key: 'G', uses: [use('a', 'G'), use('b', 'G')] })).toBe('G: a, b');
  });
});

describe('pngKeyUses', () => {
  it('lists the emotion keys and the accessory keys (which may share one)', () => {
    const config = { expressions: { happy: { paths: { idle: 'a.png' }, key: 'J' } }, accessories: [{ id: 'hat', name: 'Hat', key: 'K' }, { id: 'pipe', name: '', key: 'K' }] } as unknown as PngTuberConfig;
    const uses = pngKeyUses(config, ((key: string) => key) as never).filter((item) => item.key);
    expect(uses.map((item) => [item.id, item.key])).toEqual([['png-expression:happy', 'J'], ['png-accessory:hat', 'K'], ['png-accessory:pipe', 'K']]);
    expect(findKeyClashes(uses)).toEqual([]);
    expect(findKeyOwner(uses, 'K', 'png-expression:sad')?.id).toBe('png-accessory:hat');
  });
});

describe('Hand Props keys', () => {
  const names = { module: 'Hand Props', hold: 'Hold', drink: 'Drink' };

  it('lists B and N by default, leaving out an unassigned key', () => {
    expect(propsKeyUses({ toggleHotkey: 'B', drinkHotkey: 'N' }, names).map((item) => [item.id, item.key, item.name])).toEqual([
      ['props:toggleHotkey', 'B', 'Hand Props: Hold'], ['props:drinkHotkey', 'N', 'Hand Props: Drink']
    ]);
    expect(propsKeyUses({ toggleHotkey: '', drinkHotkey: 'N' }, names).map((item) => item.id)).toEqual(['props:drinkHotkey']);
  });

  it('makes an outfit key on B a taken key and reports an old clash', () => {
    provideKeyUses('hand-props', () => propsKeyUses({ toggleHotkey: 'B', drinkHotkey: 'N' }, names));
    provideKeyUses('outfits', () => [use('outfit:a', 'b')]);
    expect(keyTakenBy('b', 'outfit:a')?.id).toBe('props:toggleHotkey');
    expect(keyTakenBy('B', 'props:toggleHotkey')?.id).toBe('outfit:a');
    expect(keyTakenBy('B', 'expression:happy')?.id).toBe('props:toggleHotkey');
    expect(keyTakenBy('N', 'props:toggleHotkey')?.id).toBe('props:drinkHotkey');
    expect(findKeyClashes(allKeyUses()).map((clash) => clash.uses.map((item) => item.id).sort())).toEqual([['outfit:a', 'props:toggleHotkey']]);
  });
});
