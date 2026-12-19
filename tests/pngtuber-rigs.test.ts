import { beforeEach, describe, expect, it } from 'vitest';
import { installMemoryStorage } from './helpers';
import { cleanVowels, configFilePaths, emptyConfig, loadConfig, newAccessory, saveConfig, type PngTuberConfig } from '../src/pngtuber/sprite-set';
import { defaultPngTuberOptions } from '../src/pngtuber/pngtuber-stage';

const key = (id: string) => 'vtuber-lite-pngtuber:' + id;
let store: Map<string, string>;
beforeEach(() => { store = installMemoryStorage(); });

/** A rig as 1.1.x saved it: paths and options only (no expressions, accessories, head follow or vowels). */
const old = { paths: { idle: 'C:/a/idle.png', talk: 'C:/a/talk.png' }, options: { threshold: 0.2, bounce: 0.05, autoBlink: false, blinkEvery: 4, scale: 0.9, offsetX: 0.1, offsetY: 0 } };

describe('PNGTuber rigs: older rigs', () => {
  it('a 1.1.x rig loads with its values and every 1.2.0 feature off', () => {
    store.set(key('old'), JSON.stringify(old));
    const c = loadConfig('old');
    expect(c.paths).toEqual(old.paths);
    expect(c.options).toMatchObject(old.options);
    expect(c.options.headFollow).toBe(false);
    expect(c.options.vowelMouths).toBe(false);
    expect(c.options.vowelHold).toBe(defaultPngTuberOptions.vowelHold);
    expect(c.options.vowelVoice).toBe(defaultPngTuberOptions.vowelVoice);
    expect(c.options.vowelVoiceAuto).toBe(true);
    expect(c.expressions).toEqual({});
    expect(c.accessories).toEqual([]);
    expect(c.vowels).toEqual({});
  });

  it('a rig with only some options gets defaults for the rest', () => {
    store.set(key('partial'), JSON.stringify({ paths: { idle: 'C:/a.png', talk: 'C:/b.png' }, options: { scale: 0.7 } }));
    const c = loadConfig('partial');
    expect(c.options.scale).toBe(0.7);
    expect(c.options.threshold).toBe(defaultPngTuberOptions.threshold);
  });

  it('the files of an older rig are unchanged', () => {
    expect(configFilePaths(old as Partial<PngTuberConfig>).sort()).toEqual(['C:/a/idle.png', 'C:/a/talk.png']);
  });

  it('a missing or damaged rig falls back to an empty one', () => {
    expect(loadConfig('none')).toEqual(emptyConfig());
    store.set(key('bad'), '{oops');
    expect(loadConfig('bad')).toEqual(emptyConfig());
    store.set(key('null'), 'null');
    expect(loadConfig('null')).toEqual(emptyConfig());
  });
});

describe('PNGTuber rigs: 1.2.0 fields', () => {
  it('vowels and their options are kept; junk dropped; values clamped', () => {
    store.set(key('new'), JSON.stringify({ ...old, options: { ...old.options, vowelMouths: true, vowelHold: 9, vowelVoice: 0.1 }, vowels: { a: { talk: 'a.png', talkBlink: 'ab.png' }, o: { talkBlink: 'ob.png' }, i: { talk: '' }, x: { talk: 'x.png' }, u: 'u.png', e: { talk: 5 } } }));
    const c = loadConfig('new');
    expect(c.options.vowelMouths).toBe(true);
    expect(c.options.vowelHold).toBe(0.4);
    expect(c.options.vowelVoice).toBe(0.8);
    expect(c.vowels).toEqual({ a: { talk: 'a.png', talkBlink: 'ab.png' }, o: { talkBlink: 'ob.png' } });
  });

  it('Auto voice: on for rigs that kept Voice at 1, off for a Voice set by hand, a saved choice kept', () => {
    store.set(key('untouched'), JSON.stringify({ ...old, options: { ...old.options, vowelMouths: true, vowelVoice: 1 } }));
    expect(loadConfig('untouched').options.vowelVoiceAuto).toBe(true);
    store.set(key('manual'), JSON.stringify({ ...old, options: { ...old.options, vowelMouths: true, vowelVoice: 1.15 } }));
    expect(loadConfig('manual').options.vowelVoiceAuto).toBe(false);
    expect(loadConfig('manual').options.vowelVoice).toBe(1.15);
    store.set(key('autoSaved'), JSON.stringify({ ...old, options: { ...old.options, vowelVoice: 1.17, vowelVoiceAuto: true } }));
    expect(loadConfig('autoSaved').options).toMatchObject({ vowelVoice: 1.17, vowelVoiceAuto: true });
    store.set(key('autoOff'), JSON.stringify({ ...old, options: { ...old.options, vowelVoiceAuto: false } }));
    expect(loadConfig('autoOff').options.vowelVoiceAuto).toBe(false);
    store.set(key('junk'), JSON.stringify({ ...old, options: { ...old.options, vowelVoiceAuto: 'yes' } }));
    expect(loadConfig('junk').options.vowelVoiceAuto).toBe(true);
  });

  it('switches are on only when exactly true; bad numbers get defaults', () => {
    store.set(key('t'), JSON.stringify({ options: { vowelMouths: 'yes', headFollow: 1, vowelHold: 'x', vowelVoice: NaN, headTilt: 99, headShift: -1, headSmoothing: null } }));
    const c = loadConfig('t');
    expect(c.options.vowelMouths).toBe(false);
    expect(c.options.headFollow).toBe(false);
    expect(c.options.vowelHold).toBe(0.08);
    expect(c.options.vowelVoice).toBe(1);
    expect(c.options.headTilt).toBe(30);
    expect(c.options.headShift).toBe(0);
    expect(c.options.headSmoothing).toBe(defaultPngTuberOptions.headSmoothing);
  });

  it('expressions and accessories round-trip; junk is dropped and values clamped', () => {
    store.set(key('old'), JSON.stringify(old));
    const cfg = loadConfig('old');
    cfg.expressions.happy = { paths: { idle: 'C:/h.png' }, key: 'H' };
    cfg.accessories.push(newAccessory('C:/hat.png', 'hat'));
    saveConfig('new', cfg);
    const raw = JSON.parse(store.get(key('new'))!);
    raw.expressions.bogus = { paths: { idle: 'x' } };
    raw.expressions.sad = { paths: {}, key: 5 };
    raw.accessories.push({ name: 'no path' }, null, { path: 'C:/g.png', x: 99, scale: 'big', rotation: -999 });
    store.set(key('new'), JSON.stringify(raw));
    const back = loadConfig('new');
    expect(Object.keys(back.expressions)).toEqual(['happy']);
    expect(back.expressions.happy?.key).toBe('H');
    expect(back.accessories).toHaveLength(2);
    expect(back.accessories[0].name).toBe('hat');
    expect(back.accessories[1]).toMatchObject({ x: 1.5, scale: 0.5, rotation: -180, visible: true, behind: false, key: '' });
    expect(typeof back.accessories[1].id).toBe('string');
    expect(configFilePaths(raw).sort()).toEqual(['C:/a/idle.png', 'C:/a/talk.png', 'C:/g.png', 'C:/h.png', 'C:/hat.png']);
  });

  it('a full rig round-trips unchanged', () => {
    const c = emptyConfig();
    c.paths.idle = 'i.png';
    c.vowels.e = { talk: 'e.png' };
    c.options.vowelMouths = true;
    c.options.headFollow = true;
    saveConfig('rt', c);
    expect(loadConfig('rt')).toEqual(c);
  });

  it('configFilePaths includes vowel frames', () => {
    expect(configFilePaths({ paths: { idle: 'i.png' }, vowels: { a: { talk: 'a.png', talkBlink: 'ab.png' } } }).sort()).toEqual(['a.png', 'ab.png', 'i.png']);
  });

  it('cleanVowels drops junk', () => {
    expect(cleanVowels(null)).toEqual({});
    expect(cleanVowels([{ talk: 'a' }])).toEqual({});
    expect(cleanVowels('a')).toEqual({});
  });
});
