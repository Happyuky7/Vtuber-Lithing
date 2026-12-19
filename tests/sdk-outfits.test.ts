import { describe, expect, it } from 'vitest';
import { findOutfit } from '../src/app/outfit-sets';
import { defaultOutfitSeconds, findRuleOutfit, maxOutfitSeconds, outfitSeconds, ruleOutfit, startTimedOutfit, timedOutfitReturn, type TimedOutfit } from '../src/extensions/stream-integrations/rule-outfit';
import { SDK_VERSION, sdkSatisfies } from '../src/sdk/version';

const outfits = [{ id: 'o1', name: 'Casual' }, { id: 'o2', name: ' No glasses ' }, { id: 'o3', name: '' }];

describe('Stream Integrations rules: outfit field', () => {
  it('rules saved before 1.2.0, or with a damaged value, wear no outfit', () => {
    expect(ruleOutfit({})).toBeUndefined();
    for (const value of [null, 0, 'o1', [], ['o1'], {}, { id: '', name: '  ' }, { id: 5, name: false }]) expect(ruleOutfit({ avatarOutfit: value })).toBeUndefined();
  });

  it('keeps id and name trimmed and the seconds whole and in range', () => {
    expect(ruleOutfit({ avatarOutfit: { id: ' o1 ', name: ' Casual ', seconds: 12.6 } })).toEqual({ id: 'o1', name: 'Casual', seconds: 13 });
    expect(ruleOutfit({ avatarOutfit: { name: 'Casual' } })).toEqual({ id: '', name: 'Casual', seconds: 0 });
    expect(ruleOutfit({ avatarOutfit: { id: 'x'.repeat(200), name: 'n', seconds: 1 } })?.id).toHaveLength(64);
  });

  it('seconds: 0 means until changed; negative, NaN and junk count as 0; the maximum caps it', () => {
    expect(outfitSeconds(0)).toBe(0);
    expect(outfitSeconds(-5)).toBe(0);
    expect(outfitSeconds(Number.NaN)).toBe(0);
    expect(outfitSeconds(Number.POSITIVE_INFINITY)).toBe(0);
    expect(outfitSeconds('abc')).toBe(0);
    expect(outfitSeconds('')).toBe(0);
    expect(outfitSeconds(undefined)).toBe(0);
    expect(outfitSeconds('45')).toBe(45);
    expect(outfitSeconds(0.4)).toBe(0);
    expect(outfitSeconds(99999)).toBe(maxOutfitSeconds);
    expect(defaultOutfitSeconds).toBeGreaterThan(0);
    expect(defaultOutfitSeconds).toBeLessThanOrEqual(maxOutfitSeconds);
  });

  it('finds the outfit by id first, then by name (case-insensitive), else nothing', () => {
    expect(findRuleOutfit({ id: 'o2', name: 'Casual' }, outfits)?.id).toBe('o2');
    expect(findRuleOutfit({ id: 'gone', name: 'no GLASSES' }, outfits)?.id).toBe('o2');
    expect(findRuleOutfit({ id: 'gone', name: '' }, outfits)).toBeUndefined();
    expect(findRuleOutfit({ id: 'gone', name: 'Formal' }, outfits)).toBeUndefined();
    expect(findRuleOutfit(undefined, outfits)).toBeUndefined();
    expect(findRuleOutfit({ id: 'o1', name: 'Casual' }, [])).toBeUndefined();
  });
});

describe('Stream Integrations rules: wear for N seconds, then go back', () => {
  it('"until changed" leaves nothing to undo and cancels an earlier timed outfit', () => {
    expect(startTimedOutfit(undefined, '', 'o1', 0, 1000)).toBeUndefined();
    const timed = startTimedOutfit(undefined, '', 'o1', 10, 0);
    expect(startTimedOutfit(timed, 'o1', 'o2', 0, 5000)).toBeUndefined();
  });

  it('goes back to what was worn once the time is up, not before', () => {
    const timed = startTimedOutfit(undefined, 'o1', 'o2', 10, 1000)!;
    expect(timed).toEqual({ returnTo: 'o1', wearing: 'o2', until: 11000 });
    expect(timedOutfitReturn(timed, 'o2', 10999)).toBeUndefined();
    expect(timedOutfitReturn(timed, 'o2', 11000)).toBe('o1');
  });

  it('goes back to the full model when no outfit was worn', () => {
    const timed = startTimedOutfit(undefined, '', 'o2', 5, 0);
    expect(timedOutfitReturn(timed, 'o2', 5000)).toBe('');
  });

  it('does not undo a change made meanwhile by the streamer, a key, an extension or another avatar', () => {
    const timed = startTimedOutfit(undefined, 'o1', 'o2', 10, 0);
    expect(timedOutfitReturn(timed, 'o3', 20000)).toBeUndefined();
    expect(timedOutfitReturn(timed, '', 20000)).toBeUndefined();
    expect(timedOutfitReturn(undefined, 'o2', 20000)).toBeUndefined();
  });

  it('timed rules in a row keep the first return point and the last rule\'s time', () => {
    let timed: TimedOutfit | undefined = startTimedOutfit(undefined, 'o1', 'o2', 10, 0);
    timed = startTimedOutfit(timed, 'o2', 'o3', 30, 4000);
    expect(timed).toEqual({ returnTo: 'o1', wearing: 'o3', until: 34000 });
    expect(timedOutfitReturn(timed, 'o3', 10000)).toBeUndefined();
    expect(timedOutfitReturn(timed, 'o3', 34000)).toBe('o1');
  });

  it('a new timed rule after the streamer changed outfit returns to the streamer\'s choice', () => {
    let timed: TimedOutfit | undefined = startTimedOutfit(undefined, 'o1', 'o2', 10, 0);
    // The streamer put on o3 by hand before the timer ran out; then another rule fires.
    timed = startTimedOutfit(timed, 'o3', 'o2', 10, 5000);
    expect(timed?.returnTo).toBe('o3');
  });

  it('a rule wearing the outfit already on has nothing to go back to', () => {
    const timed = startTimedOutfit(undefined, 'o2', 'o2', 10, 0);
    expect(timedOutfitReturn(timed, 'o2', 10000)).toBeUndefined();
  });
});

describe('SDK: outfits', () => {
  it('wearOutfit() finds an outfit by id, then by name (trimmed, case-insensitive)', () => {
    expect(findOutfit(outfits, 'o1')?.name).toBe('Casual');
    expect(findOutfit(outfits, 'casual')?.id).toBe('o1');
    expect(findOutfit(outfits, '  No Glasses ')?.id).toBe('o2');
    expect(findOutfit(outfits, 'Formal')).toBeUndefined();
    // An outfit without a name is only reachable by id.
    expect(findOutfit(outfits, '  ')).toBeUndefined();
    expect(findOutfit(outfits, 'o3')?.id).toBe('o3');
  });

  it('the contract is 1.2.0: extensions built for 1.0 and 1.1 still run, 1.2 needs this host', () => {
    expect(SDK_VERSION).toBe('1.2.0');
    expect(sdkSatisfies(SDK_VERSION, '1.0.0')).toBe(true);
    expect(sdkSatisfies(SDK_VERSION, '1.1.0')).toBe(true);
    expect(sdkSatisfies(SDK_VERSION, '1.2.0')).toBe(true);
    expect(sdkSatisfies('1.1.0', '1.2.0')).toBe(false);
    expect(sdkSatisfies(SDK_VERSION, '2.0.0')).toBe(false);
  });
});
