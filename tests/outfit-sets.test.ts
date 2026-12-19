import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { describe, expect, it } from 'vitest';
import { defaultOutfits, isToggleShapeName, MAX_OUTFITS, meshPartId, meshPartLabel, newOutfit, normalizeOutfitKey, normalizeOutfits, outfitForKey, outfitKeyConflict, outfitState, readablePartName, toggledActive } from '../src/app/outfit-sets';
import { applyOutfit, indexOutfitParts } from '../src/app/outfit-parts';

describe('Outfit sets: stored data', () => {
  it('junk outfit data falls back to no outfits', () => {
    for (const junk of [undefined, null, 1, 'x', [], [1, 2], { sets: 'x' }, { sets: [null, 1, 'a', []] }]) expect(normalizeOutfits(junk)).toEqual(defaultOutfits());
  });

  it('valid outfits survive a round trip unchanged', () => {
    const stored = { sets: [{ id: 'a', name: 'Casual', key: 'G', hidden: ['mesh:Cap/Hood#0'], shapes: ['shape:Body/Glasses_off'] }], active: 'a' };
    expect(normalizeOutfits(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  it('malformed fields are cleaned: names cut, foreign ids dropped, dupes removed', () => {
    const result = normalizeOutfits({ sets: [
      { id: 'a', name: '  ' + 'x'.repeat(50) + '  ', key: 'g', hidden: ['mesh:A/B#0', 'mesh:A/B#0', 'shape:X/Y', 7, 'Cap', 'mesh:' + 'z'.repeat(400)], shapes: ['mesh:A/B#0', 'shape:X/Y'] },
      { id: 'a', name: 5, key: 'G', hidden: 'mesh:A/B#0' }
    ], active: 'nope' });
    expect(result.sets).toHaveLength(2);
    expect(result.sets[0].name).toBe('x'.repeat(32));
    expect(result.sets[0].key).toBe('G');
    expect(result.sets[0].hidden).toEqual(['mesh:A/B#0']);
    expect(result.sets[0].shapes).toEqual(['shape:X/Y']);
    expect(result.sets[1].id).not.toBe('a');
    expect(result.sets[1].name).toBe('');
    expect(result.sets[1].key).toBe('');
    expect(result.sets[1].hidden).toEqual([]);
    expect(result.active).toBe('');
  });

  it('the outfit count is capped', () => {
    const sets = Array.from({ length: 40 }, (_, i) => ({ id: `o${i}`, name: '', key: '', hidden: [], shapes: [] }));
    expect(normalizeOutfits({ sets, active: 'o39' }).sets).toHaveLength(MAX_OUTFITS);
    expect(normalizeOutfits({ sets, active: 'o39' }).active).toBe('');
  });
});

describe('Outfit sets: keys and wearing', () => {
  it('keys normalize like the expression keys', () => {
    expect(normalizeOutfitKey('a')).toBe('A');
    expect(normalizeOutfitKey(' ')).toBe('Space');
    expect(normalizeOutfitKey('F5')).toBe('F5');
  });

  it('key lookup, toggle and conflicts', () => {
    const outfits = normalizeOutfits({ sets: [{ id: 'a', name: 'A', key: 'G', hidden: [], shapes: [] }, { id: 'b', name: 'B', key: '', hidden: [], shapes: [] }], active: '' });
    expect(outfitForKey(outfits, 'g')?.id).toBe('a');
    expect(outfitForKey(outfits, 'h')).toBeUndefined();
    expect(outfitForKey(outfits, '')).toBeUndefined();
    expect(toggledActive(outfits, 'a')).toBe('a');
    expect(toggledActive({ ...outfits, active: 'a' }, 'a')).toBe('');
    expect(toggledActive(outfits, 'missing')).toBe('');
    expect(outfitKeyConflict(outfits, 'b', 'g', [])).toBe('taken');
    expect(outfitKeyConflict(outfits, 'a', 'g', [])).toBeUndefined();
    expect(outfitKeyConflict(outfits, 'b', 'r', ['R', '', 'C'])).toBe('reserved');
    expect(outfitKeyConflict(outfits, 'b', ' ', ['Space'])).toBe('reserved');
    expect(outfitKeyConflict(outfits, 'b', '', [''])).toBeUndefined();
  });

  it('a new outfit starts from what is worn, as a copy', () => {
    const outfits = normalizeOutfits({ sets: [{ id: 'a', name: 'A', key: 'G', hidden: ['mesh:Cap/Hood#0'], shapes: [] }], active: 'a' });
    const created = newOutfit(outfits, ' New ');
    expect(created.name).toBe('New');
    expect(created.key).toBe('');
    expect(created.hidden).toEqual(['mesh:Cap/Hood#0']);
    created.hidden.push('x');
    expect(outfits.sets[0].hidden).toEqual(['mesh:Cap/Hood#0']);
    expect(newOutfit(defaultOutfits(), '').hidden).toEqual([]);
  });

  it('the outfit state is empty without an active outfit', () => {
    const outfits = normalizeOutfits({ sets: [{ id: 'a', name: 'A', key: '', hidden: ['mesh:Cap/Hood#0'], shapes: [] }], active: '' });
    expect(outfitState(outfits).hidden.size).toBe(0);
    expect(outfitState({ ...outfits, active: 'a' }).hidden.has('mesh:Cap/Hood#0')).toBe(true);
  });
});

describe('Outfit sets: parts', () => {
  it('toggle-like shape names', () => {
    for (const yes of ['Glasses_off', 'HideHat', 'hat', 'Jacket', 'megane', 'メガネ', '帽子非表示', 'Acc_Ribbon', 'cap', 'toggle_hood']) expect(isToggleShapeName(yes), yes).toBe(true);
    for (const no of ['Fcl_EYE_Close', 'vrc.v_aa', 'eyeBlinkLeft', 'mouthSmileLeft', 'jawOpen', 'tongueOut', 'Morph.Smile', 'Capybara', 'Morph.Heart', 'browInnerUp', 'cheekPuff', '']) expect(isToggleShapeName(no), no).toBe(false);
  });

  it('readable labels', () => {
    expect(readablePartName('Hair.baked')).toBe('Hair');
    expect(readablePartName('Bodybaked_1')).toBe('Body');
    expect(readablePartName('Hair_Front')).toBe('Hair Front');
    expect(meshPartLabel('Skin', 'Hood', true)).toBe('Skin · Hood');
    expect(meshPartLabel('Cap', 'Hood', false)).toBe('Cap');
    expect(meshPartId('Cap', 'Hood', 0)).toBe('mesh:Cap/Hood#0');
  });

  it('meshes hide and come back; toggle shape keys not driven by an expression are switched and restored', () => {
    const scene = new THREE.Group();
    const face = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ name: 'Face' }));
    face.name = 'Face';
    face.morphTargetDictionary = { Glasses_off: 0, Hat_hide: 1, mouthSmileLeft: 2 };
    face.morphTargetInfluences = [0, 0.25, 0];
    const cap = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ name: 'Cap' }));
    cap.name = 'Cap';
    scene.add(face, cap);
    // Hat_hide is bound to an expression: it belongs to the expression, not to an outfit.
    const expression = { _binds: [{ primitives: [face], index: 1 }] };
    const fake = { scene, expressionManager: { expressions: [expression] } } as unknown as VRM;
    const parts = indexOutfitParts(fake);
    expect(parts.map((part) => part.id)).toEqual(['mesh:Face/Face#0', 'mesh:Cap/Cap#0', 'shape:Face/Glasses_off']);
    const before = cap.layers.mask;
    const outfits = normalizeOutfits({ sets: [{ id: 'a', name: '', key: '', hidden: ['mesh:Cap/Cap#0', 'mesh:NotInThisModel/X#0'], shapes: ['shape:Face/Glasses_off'] }], active: 'a' });
    applyOutfit(fake, outfits);
    expect(face.morphTargetInfluences).toEqual([1, 0.25, 0]);
    expect(cap.layers.mask).toBe(0);
    expect(face.layers.mask).toBe(before);
    applyOutfit(fake, { ...outfits, active: '' });
    expect(face.morphTargetInfluences).toEqual([0, 0.25, 0]);
    expect(cap.layers.mask).toBe(before);
    applyOutfit(fake, defaultOutfits());
    expect(cap.layers.mask).toBe(before);
  });
});
