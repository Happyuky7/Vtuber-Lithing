import { describe, expect, it } from 'vitest';
import { animationNameFromPath, normalizeVrmAnimations } from '../src/app/vrm-animation-list';

describe('VRMA animation list (saved with each avatar)', () => {
  it('saved entries are kept', () => {
    const saved = [{ id: 'anim-1', name: 'Wave', path: 'library://animations/wave.vrma', hotkey: 'W', loop: false }, { id: 'anim-2', name: 'Dance', path: 'C:/Motions/dance.vrma', hotkey: '', loop: true }];
    expect(normalizeVrmAnimations(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it('junk is dropped, missing fields are filled', () => {
    const result = normalizeVrmAnimations([null, { name: 'no path' }, { path: '' }, { path: 'C:/Motions/Wave_01.vrma', loop: 'yes', hotkey: 5 }, { id: '', name: '  ', path: 'idb://x/Bow.VRMA' }]);
    expect(result.map((entry) => [entry.name, entry.path, entry.hotkey, entry.loop])).toEqual([['Wave_01', 'C:/Motions/Wave_01.vrma', '', false], ['Bow', 'idb://x/Bow.VRMA', '', false]]);
    for (const entry of result) expect(entry.id).toMatch(/\S/);
    for (const junk of [undefined, null, 'x', {}]) expect(normalizeVrmAnimations(junk)).toEqual([]);
  });

  it('names are cut at 80 characters and the list at 100 entries', () => {
    expect(normalizeVrmAnimations([{ path: 'a.vrma', name: 'x'.repeat(200) }])[0].name).toHaveLength(80);
    expect(normalizeVrmAnimations(Array.from({ length: 150 }, (_, i) => ({ id: `a${i}`, path: `${i}.vrma` })))).toHaveLength(100);
  });

  it('a name from the file path', () => {
    expect(animationNameFromPath('C:\\Motions\\Wave_01.vrma')).toBe('Wave_01');
    expect(animationNameFromPath('.vrma')).toBe('Animation');
  });
});
