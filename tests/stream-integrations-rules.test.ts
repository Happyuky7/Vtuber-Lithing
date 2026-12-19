import { describe, expect, it } from 'vitest';
import { defaultRules, enqueueObjects, findRuleAnimation, fireRule, maxObjectsPerEvent, maxQueuedObjects, objectCount, pngReactions, ruleAnimation, selectRule, type ThrowRule } from '../src/extensions/stream-integrations/rules';
import type { StreamEvent } from '../src/extensions/stream-integrations/types';

const base: Omit<ThrowRule, 'id'> = { enabled: true, trigger: 'redemption', platform: 'any', match: '', minAmount: 0, objectId: 0, count: 1, perAmount: 0, cooldownSeconds: 0 };
const event = (e: Partial<StreamEvent>): StreamEvent => ({ platform: 'twitch', type: 'redemption', user: 'u', amount: 0, ...e });
const clips = [{ id: 'a1', name: 'Wave' }, { id: 'b2', name: 'Dance' }];

describe('Stream Integrations rules: matching', () => {
  it('the default rules match their events', () => {
    expect(selectRule(defaultRules, event({ type: 'redemption', amount: 100 }))?.id).toBe(1);
    expect(selectRule(defaultRules, event({ type: 'bits', amount: 250 }))?.id).toBe(2);
    expect(selectRule(defaultRules, event({ type: 'superchat', platform: 'youtube', amount: 5 }))?.id).toBe(4);
    // A YouTube Super Chat rule does not fire for Twitch, but the test platform reaches every rule.
    expect(selectRule(defaultRules, event({ type: 'superchat', platform: 'twitch', amount: 5 }))).toBeUndefined();
    expect(selectRule(defaultRules, event({ type: 'superchat', platform: 'test', amount: 5 }))?.id).toBe(4);
  });

  it('disabled rules and amounts below the minimum never match', () => {
    const rules = [{ ...base, id: 1, enabled: false }, { ...base, id: 2, trigger: 'bits' as const, minAmount: 100 }];
    expect(selectRule(rules, event({}))).toBeUndefined();
    expect(selectRule(rules, event({ type: 'bits', amount: 99 }))).toBeUndefined();
    expect(selectRule(rules, event({ type: 'bits', amount: 100 }))?.id).toBe(2);
  });

  it('the most specific rule wins: match text first, then the highest minimum', () => {
    const rules = [
      { ...base, id: 1, trigger: 'bits' as const, minAmount: 1 },
      { ...base, id: 2, trigger: 'bits' as const, minAmount: 1000 },
      { ...base, id: 3, trigger: 'bits' as const, minAmount: 100 }
    ];
    expect(selectRule(rules, event({ type: 'bits', amount: 50 }))?.id).toBe(1);
    expect(selectRule(rules, event({ type: 'bits', amount: 500 }))?.id).toBe(3);
    expect(selectRule(rules, event({ type: 'bits', amount: 5000 }))?.id).toBe(2);
    const redeems = [{ ...base, id: 1, minAmount: 500 }, { ...base, id: 2, match: ' Hat! ' }];
    expect(selectRule(redeems, event({ amount: 1000, reward: 'hat!' }))?.id).toBe(2);
    expect(selectRule(redeems, event({ amount: 1000, reward: 'other' }))?.id).toBe(1);
  });

  it('chat commands need a match: exact or followed by a space, case-insensitive', () => {
    const rules = [{ ...base, id: 1, trigger: 'chat' as const }, { ...base, id: 2, trigger: 'chat' as const, match: '!throw' }];
    expect(selectRule(rules, event({ type: 'chat', message: '!THROW' }))?.id).toBe(2);
    expect(selectRule(rules, event({ type: 'chat', message: '!throw 3' }))?.id).toBe(2);
    expect(selectRule(rules, event({ type: 'chat', message: '!thrower' }))).toBeUndefined();
    expect(selectRule(rules, event({ type: 'chat', message: 'hello' }))).toBeUndefined();
  });

  it('object count scales with the amount and is capped', () => {
    expect(objectCount({ ...base, id: 1, count: 1, perAmount: 100 }, event({ amount: 350 }))).toBe(4);
    expect(objectCount({ ...base, id: 1, count: 0, perAmount: 0 }, event({ amount: 350 }))).toBe(0);
    expect(objectCount({ ...base, id: 1, count: -5, perAmount: 0 }, event({ amount: 0 }))).toBe(0);
    expect(objectCount({ ...base, id: 1, count: 1, perAmount: 1 }, event({ amount: 10_000 }))).toBe(maxObjectsPerEvent);
  });
});

describe('Stream Integrations rules: avatar animations (1.2.0)', () => {
  it('the default rules have no animation', () => {
    for (const rule of defaultRules) expect(ruleAnimation(rule)).toBeUndefined();
  });

  it('a rule saved by 1.1.x loads unchanged and plays no animation', () => {
    const saved = JSON.parse('{"id":7,"enabled":true,"trigger":"raid","platform":"twitch","match":"","minAmount":0,"objectId":0,"count":2,"perAmount":0,"cooldownSeconds":5,"pngReaction":"jump"}') as ThrowRule;
    const raid = event({ type: 'raid', amount: 10 });
    expect(ruleAnimation(saved)).toBeUndefined();
    expect(selectRule([saved], raid)?.id).toBe(7);
    expect(objectCount(saved, raid)).toBe(2);
  });

  it('damaged choices are ignored, good ones trimmed', () => {
    for (const value of [null, 'Wave', 42, [], {}, { id: 3 }, { id: '  ', name: '' }]) expect(ruleAnimation({ avatarAnimation: value as never })).toBeUndefined();
    expect(ruleAnimation({ avatarAnimation: { id: ' a1 ', name: ' Wave ' } })).toEqual({ id: 'a1', name: 'Wave' });
    expect(ruleAnimation({ avatarAnimation: { name: 'Wave' } as never })).toEqual({ id: '', name: 'Wave' });
  });

  it('finds the clip by id first (survives a rename), then by name case-insensitively', () => {
    expect(findRuleAnimation({ id: 'b2', name: 'Wave' }, clips)?.id).toBe('b2');
    expect(findRuleAnimation({ id: 'gone', name: 'dance' }, clips)?.id).toBe('b2');
  });

  it('a clip missing on this avatar, or no choice, finds nothing', () => {
    expect(findRuleAnimation({ id: 'x', name: 'Bow' }, clips)).toBeUndefined();
    expect(findRuleAnimation({ id: 'a1', name: 'Wave' }, [])).toBeUndefined();
    expect(findRuleAnimation(undefined, clips)).toBeUndefined();
    expect(findRuleAnimation({ id: '', name: '' }, clips)).toBeUndefined();
  });

  it('the most specific rule is still picked with animations', () => {
    const rules = [{ ...base, id: 1, avatarAnimation: { id: 'a1', name: 'Wave' } }, { ...base, id: 2, match: 'Dance!', avatarAnimation: { id: 'b2', name: 'Dance' } }];
    const rule = selectRule(rules, event({ amount: 100, reward: 'dance!' }));
    expect(rule?.id).toBe(2);
    expect(findRuleAnimation(ruleAnimation(rule!), clips)?.name).toBe('Dance');
    expect(selectRule(rules, event({ amount: 100, reward: 'other' }))?.id).toBe(1);
  });
});

describe('Stream Integrations rules: firing and cooldowns', () => {
  it('each rule has its own cooldown, counted from when it last fired', () => {
    const rules = [{ ...base, id: 1, cooldownSeconds: 10 }, { ...base, id: 2, trigger: 'bits' as const, cooldownSeconds: 0 }];
    const cooldowns = new Map<number, number>();
    const redeem = event({ amount: 10 });
    expect(fireRule(rules, redeem, cooldowns, 1000, true)?.onCooldown).toBe(false);
    expect(cooldowns.get(1)).toBe(11_000);
    // Inside the cooldown: nothing runs and the cooldown is not pushed further.
    const blocked = fireRule(rules, redeem, cooldowns, 5000, true)!;
    expect(blocked).toMatchObject({ onCooldown: true, count: 0, thrown: 0, reaction: '' });
    expect(blocked.animation).toBeUndefined();
    expect(cooldowns.get(1)).toBe(11_000);
    // Another rule is not affected; a rule without cooldown fires every time.
    expect(fireRule(rules, event({ type: 'bits', amount: 5 }), cooldowns, 5000, true)?.onCooldown).toBe(false);
    expect(fireRule(rules, event({ type: 'bits', amount: 5 }), cooldowns, 5000, true)?.onCooldown).toBe(false);
    // The cooldown ends exactly at its time.
    expect(fireRule(rules, redeem, cooldowns, 10_999, true)?.onCooldown).toBe(true);
    expect(fireRule(rules, redeem, cooldowns, 11_000, true)?.onCooldown).toBe(false);
    expect(cooldowns.get(1)).toBe(21_000);
  });

  it('the cooldown belongs to the most specific rule that matched', () => {
    const rules = [{ ...base, id: 1, trigger: 'bits' as const, minAmount: 1, cooldownSeconds: 60 }, { ...base, id: 2, trigger: 'bits' as const, minAmount: 1000, cooldownSeconds: 0 }];
    const cooldowns = new Map<number, number>();
    expect(fireRule(rules, event({ type: 'bits', amount: 5 }), cooldowns, 0, true)?.rule.id).toBe(1);
    // The big tier still fires while the small one is cooling down…
    expect(fireRule(rules, event({ type: 'bits', amount: 5000 }), cooldowns, 1000, true)).toMatchObject({ onCooldown: false, rule: { id: 2 } });
    // …and a small cheer does not fall back to the big tier.
    expect(fireRule(rules, event({ type: 'bits', amount: 5 }), cooldowns, 1000, true)).toMatchObject({ onCooldown: true, rule: { id: 1 } });
  });

  it('no matching rule: nothing fires and no cooldown starts', () => {
    const cooldowns = new Map<number, number>();
    expect(fireRule([{ ...base, id: 1, cooldownSeconds: 5 }], event({ type: 'follow' }), cooldowns, 0, true)).toBeUndefined();
    expect(fireRule([], event({}), cooldowns, 0, true)).toBeUndefined();
    expect(cooldowns.size).toBe(0);
  });

  it('objects, PNGTuber reaction and avatar animation fire together', () => {
    const rule = { ...base, id: 1, count: 2, perAmount: 100, pngReaction: 'jump', avatarAnimation: { id: 'a1', name: 'Wave' } };
    expect(fireRule([rule], event({ amount: 300 }), new Map(), 0, true)).toMatchObject({ onCooldown: false, count: 5, thrown: 5, reaction: 'jump', animation: { id: 'a1', name: 'Wave' } });
    // Only a reaction, only an animation, nothing at all.
    expect(fireRule([{ ...base, id: 1, count: 0, pngReaction: 'happy' }], event({}), new Map(), 0, true)).toMatchObject({ count: 0, thrown: 0, reaction: 'happy' });
    const animated = fireRule([{ ...base, id: 1, count: 0, avatarAnimation: { id: '', name: 'Dance' } }], event({}), new Map(), 0, true)!;
    expect(animated).toMatchObject({ count: 0, reaction: '', animation: { id: '', name: 'Dance' } });
    const empty = fireRule([{ ...base, id: 1, count: 0 }], event({}), new Map(), 0, true)!;
    expect(empty).toMatchObject({ onCooldown: false, count: 0, thrown: 0, reaction: '' });
    expect(empty.animation).toBeUndefined();
  });

  it('every listed PNGTuber reaction is kept; unknown or damaged ones are dropped', () => {
    expect(pngReactions).toEqual(['jump', 'particles', 'happy', 'angry', 'sad', 'surprised']);
    for (const reaction of pngReactions) expect(fireRule([{ ...base, id: 1, pngReaction: reaction }], event({}), new Map(), 0, true)?.reaction).toBe(reaction);
    for (const reaction of ['', 'Jump', 'dance', 'toString', 'constructor', 42, null]) {
      expect(fireRule([{ ...base, id: 1, pngReaction: reaction as never }], event({}), new Map(), 0, true)?.reaction).toBe('');
    }
  });

  it('with Throwables off the objects are skipped but the reaction, animation and cooldown still run', () => {
    const rule = { ...base, id: 1, count: 3, cooldownSeconds: 2, pngReaction: 'particles', avatarAnimation: { id: 'a1', name: 'Wave' } };
    const cooldowns = new Map<number, number>();
    expect(fireRule([rule], event({}), cooldowns, 0, false)).toMatchObject({ count: 3, thrown: 0, reaction: 'particles', animation: { id: 'a1' } });
    expect(fireRule([rule], event({}), cooldowns, 1000, false)?.onCooldown).toBe(true);
  });

  it('a rule saved by 1.1.x (no reaction, no animation) fires as before', () => {
    const saved = JSON.parse('{"id":3,"enabled":true,"trigger":"gift","platform":"twitch","match":"","minAmount":1,"objectId":4,"count":0,"perAmount":1,"cooldownSeconds":0}') as ThrowRule;
    const firing = fireRule([saved], event({ type: 'gift', amount: 5 }), new Map(), 0, true)!;
    expect(firing).toMatchObject({ onCooldown: false, count: 5, thrown: 5, reaction: '' });
    expect(firing.animation).toBeUndefined();
  });

  it('the throw queue never grows past its global limit', () => {
    const queue: number[] = [];
    enqueueObjects(queue, 7, maxObjectsPerEvent);
    expect(queue).toHaveLength(maxObjectsPerEvent);
    expect(queue.every((id) => id === 7)).toBe(true);
    for (let i = 0; i < 10; i++) enqueueObjects(queue, 1, maxObjectsPerEvent);
    expect(queue).toHaveLength(maxQueuedObjects);
    enqueueObjects(queue, 1, 0);
    expect(queue).toHaveLength(maxQueuedObjects);
    const small: number[] = [];
    enqueueObjects(small, 2, 0);
    enqueueObjects(small, 2, -3);
    expect(small).toEqual([]);
  });
});
