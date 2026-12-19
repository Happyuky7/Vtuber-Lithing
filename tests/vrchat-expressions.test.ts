import { describe, expect, it } from 'vitest';
import {
  bindingValue, clampParameterValue, defaultBinding, MAX_VRCHAT_BINDINGS, normalizeVrchatExpressionMappings, ParameterSendFilter, parameterTargets,
  VRCHAT_OFF_LEVEL, VRCHAT_ON_LEVEL, vrchatOscNotice, type VrchatExpressionBinding
} from '../src/app/vrchat-expressions';

const bool = (expression: string, parameter: string): VrchatExpressionBinding => ({ expression, parameter, kind: 'bool', on: 1, off: 0 });
const int = (expression: string, parameter: string, on: number, off = 0): VrchatExpressionBinding => ({ expression, parameter, kind: 'int', on, off });
const float = (expression: string, parameter: string, on = 1, off = 0): VrchatExpressionBinding => ({ expression, parameter, kind: 'float', on, off });
const levels = (map: Record<string, number>) => (expression: string) => map[expression] ?? 0;

describe('VRChat expressions: values', () => {
  it('values are kept in their kind\'s range', () => {
    expect(clampParameterValue('int', 3.6)).toBe(4);
    expect(clampParameterValue('int', 300)).toBe(255);
    expect(clampParameterValue('int', -2)).toBe(0);
    expect(clampParameterValue('float', 0.12345)).toBe(0.123);
    expect(clampParameterValue('float', 2)).toBe(1);
    expect(clampParameterValue('float', -2)).toBe(-1);
    expect(clampParameterValue('bool', 0.7)).toBe(1);
    expect(clampParameterValue('bool', 0.2)).toBe(0);
    for (const kind of ['int', 'float', 'bool'] as const) expect(clampParameterValue(kind, NaN)).toBe(0);
  });

  it('a new binding is on / off', () => {
    expect(defaultBinding('happy', { name: 'Smile', kind: 'int' })).toEqual({ expression: 'happy', parameter: 'Smile', kind: 'int', on: 1, off: 0 });
  });

  it('bool and int switch at the on level, float scales with the strength', () => {
    expect(bindingValue(bool('happy', 'A'), VRCHAT_ON_LEVEL - 0.01)).toBe(0);
    expect(bindingValue(bool('happy', 'A'), VRCHAT_ON_LEVEL)).toBe(1);
    expect(bindingValue(int('happy', 'Face', 3, 1), 0.2)).toBe(1);
    expect(bindingValue(int('happy', 'Face', 3, 1), 0.9)).toBe(3);
    expect(bindingValue(float('happy', 'F', 0.8, -0.2), 0.5)).toBeCloseTo(0.3, 9);
    expect(bindingValue(float('happy', 'F', 0.8, -0.2), 7)).toBeCloseTo(0.8, 9);
    expect(bindingValue(float('happy', 'F'), NaN)).toBe(0);
  });
});

describe('VRChat expressions: stored mappings', () => {
  it('valid mappings survive unchanged', () => {
    const stored = { avtr_123e4567: [bool('happy', 'Smile'), int('angry', 'Face', 2), float('surprised', 'Wow', 0.5, 0)] };
    expect(normalizeVrchatExpressionMappings(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  it('junk is dropped: bad avatar ids, bad bindings, values clamped, bool values fixed', () => {
    const result = normalizeVrchatExpressionMappings({
      'not-an-avatar': [bool('happy', 'A')],
      avtr_ok: [null, { expression: '', parameter: 'A', kind: 'bool' }, { expression: 'happy', parameter: 'A', kind: 'string' }, { expression: 'x'.repeat(129), parameter: 'A', kind: 'int' },
        { expression: 'happy', parameter: 'A', kind: 'bool', on: 7, off: 3 }, { expression: 'angry', parameter: 'B', kind: 'int', on: 999, off: 'x' }],
      avtr_empty: [],
      avtr_notalist: 'x',
      'avtr_../../x': [bool('happy', 'A')]
    });
    expect(result).toEqual({ avtr_ok: [bool('happy', 'A'), int('angry', 'B', 255, 0)] });
    for (const junk of [null, 'x', [1], 5]) expect(normalizeVrchatExpressionMappings(junk)).toEqual({});
  });

  it('at most MAX_VRCHAT_BINDINGS bindings per avatar and 64 avatars', () => {
    const many = Array.from({ length: 50 }, (_, i) => bool('happy', `P${i}`));
    expect(normalizeVrchatExpressionMappings({ avtr_a: many }).avtr_a).toHaveLength(MAX_VRCHAT_BINDINGS);
    const avatars = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`avtr_${i}`, [bool('happy', 'A')]]));
    expect(Object.keys(normalizeVrchatExpressionMappings(avatars))).toHaveLength(64);
  });
});

describe('VRChat expressions: what to send', () => {
  it('one value per parameter; the strongest expression decides a shared parameter', () => {
    const bindings = [int('happy', 'Face', 1), int('angry', 'Face', 2), bool('happy', 'Smile')];
    const targets = parameterTargets(bindings, levels({ happy: 0.6, angry: 0.9 }));
    expect(targets.get('Face')).toEqual({ value: 2, off: 0 });
    expect(targets.get('Smile')).toEqual({ value: 1, off: 0 });
    // Nothing showing: the first binding's off value.
    expect(parameterTargets([int('happy', 'Face', 1, 5), int('angry', 'Face', 2, 6)], levels({})).get('Face')).toEqual({ value: 5, off: 5 });
    // A tie keeps the first listed.
    expect(parameterTargets(bindings, levels({ happy: 1, angry: 1 })).get('Face')?.value).toBe(1);
  });

  it('sends only changes, leaves resting parameters alone, and repeats held ones every refresh', () => {
    const filter = new ParameterSendFilter();
    const bindings = [bool('happy', 'Smile'), float('surprised', 'Wow')];
    // At rest: nothing is sent (a menu toggle the user set stays as it is).
    expect(filter.changes(parameterTargets(bindings, levels({})), 0)).toEqual([]);
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 1 })), 100)).toEqual([['Smile', 1]]);
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 1 })), 200)).toEqual([]);
    // Tiny float changes are not worth a packet.
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 1, surprised: 0.5 })), 300)).toEqual([['Wow', 0.5]]);
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 1, surprised: 0.502 })), 400)).toEqual([]);
    // Refresh: everything held is sent again.
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 1, surprised: 0.5 })), 2500)).toEqual(expect.arrayContaining([['Smile', 1], ['Wow', 0.5]]));
    // The expression ends: its off value once.
    expect(filter.changes(parameterTargets(bindings, levels({ surprised: 0.5 })), 2600)).toEqual([['Smile', 0]]);
  });

  it('a parameter no longer mapped gets its off value once; release and reset', () => {
    const filter = new ParameterSendFilter();
    filter.changes(parameterTargets([int('happy', 'Face', 3, 1)], levels({ happy: 1 })), 0);
    expect(filter.changes(new Map(), 100)).toEqual([['Face', 1]]);
    expect(filter.changes(new Map(), 200)).toEqual([]);
    filter.changes(parameterTargets([bool('happy', 'Smile')], levels({ happy: 1 })), 300);
    expect(filter.release()).toEqual([['Smile', 0]]);
    expect(filter.release()).toEqual([]);
    filter.changes(parameterTargets([bool('happy', 'Smile')], levels({ happy: 1 })), 400);
    filter.reset();
    expect(filter.release()).toEqual([]);
  });
});

describe('VRChat expressions: on/off hysteresis', () => {
  it('a bool or int once on stays on down to the off level', () => {
    expect(bindingValue(bool('happy', 'A'), 0.4)).toBe(0);
    expect(bindingValue(bool('happy', 'A'), 0.4, true)).toBe(1);
    expect(bindingValue(bool('happy', 'A'), VRCHAT_OFF_LEVEL - 0.01, true)).toBe(0);
    expect(bindingValue(int('happy', 'Face', 3, 1), 0.4, true)).toBe(3);
    expect(bindingValue(float('happy', 'F'), 0.4, true)).toBeCloseTo(0.4, 9);
  });

  it('a smile hovering around 0.5 does not flicker a menu toggle', () => {
    const filter = new ParameterSendFilter();
    const sent = (name: string) => filter.sentValue(name);
    const step = (level: number, now: number) => filter.changes(parameterTargets([bool('happy', 'Smile')], levels({ happy: level }), undefined, sent), now);
    expect(step(0.45, 0)).toEqual([]);
    expect(step(0.52, 100)).toEqual([['Smile', 1]]);
    expect(step(0.47, 200)).toEqual([]);
    expect(step(0.51, 300)).toEqual([]);
    expect(step(0.3, 400)).toEqual([['Smile', 0]]);
    expect(step(0.45, 500)).toEqual([]);
    expect(filter.sentValue('Smile')).toBe(0);
  });

  it('an int shared by two expressions: only the one that turned it on keeps it', () => {
    const filter = new ParameterSendFilter();
    const sent = (name: string) => filter.sentValue(name);
    const bindings = [int('happy', 'Face', 1), int('angry', 'Face', 2)];
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 0.6 }), undefined, sent), 0)).toEqual([['Face', 1]]);
    expect(filter.changes(parameterTargets(bindings, levels({ happy: 0.4 }), undefined, sent), 100)).toEqual([]);
    expect(filter.changes(parameterTargets(bindings, levels({ angry: 0.4 }), undefined, sent), 200)).toEqual([['Face', 0]]);
  });
});

describe('vrchatOscNotice', () => {
  const binding = { expression: 'happy', parameter: 'Smile', kind: 'bool' as const, on: 1, off: 0 };
  const mappings = { avtr_mapped: [binding] };

  it('warns only while sending to a known avatar without face tracking and without mappings', () => {
    expect(vrchatOscNotice(true, { name: 'Plain', faceTracking: false, id: 'avtr_other' }, mappings)).toBe('no-face-tracking');
    expect(vrchatOscNotice(true, { name: 'Plain', faceTracking: false }, mappings)).toBe('no-face-tracking');
  });

  it('an avatar whose expressions are mapped gets the softer status instead', () => {
    expect(vrchatOscNotice(true, { name: 'Mapped', faceTracking: false, id: 'avtr_mapped' }, mappings)).toBe('expressions-only');
    // An empty list left behind is no mapping.
    expect(vrchatOscNotice(true, { name: 'Mapped', faceTracking: false, id: 'avtr_mapped' }, { avtr_mapped: [] })).toBe('no-face-tracking');
  });

  it('nothing to say when not sending, the avatar is unknown or it has face tracking', () => {
    expect(vrchatOscNotice(false, { name: 'Plain', faceTracking: false }, {})).toBe('none');
    expect(vrchatOscNotice(true, { name: '', faceTracking: false }, {})).toBe('none');
    expect(vrchatOscNotice(true, undefined, {})).toBe('none');
    expect(vrchatOscNotice(true, { name: 'FT', faceTracking: true, id: 'avtr_mapped' }, mappings)).toBe('none');
  });
});
