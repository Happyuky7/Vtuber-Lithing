import type { StreamEvent, StreamEventType, StreamPlatform } from './types';

export interface ThrowRule {
  id: number;
  enabled: boolean;
  trigger: StreamEventType;
  platform: StreamPlatform | 'any';
  /** Reward title for redemptions, command for chat. Empty matches any. */
  match: string;
  minAmount: number;
  /** Throwables library entry id, or 0 for a random object. */
  objectId: number;
  count: number;
  /** Adds one extra object for every `perAmount` units of the event amount. 0 disables scaling. */
  perAmount: number;
  cooldownSeconds: number;
}

export const maxObjectsPerEvent = 50;

export const defaultRules: ThrowRule[] = [
  { id: 1, enabled: true, trigger: 'redemption', platform: 'twitch', match: '', minAmount: 0, objectId: 0, count: 1, perAmount: 0, cooldownSeconds: 0 },
  { id: 2, enabled: true, trigger: 'bits', platform: 'twitch', match: '', minAmount: 1, objectId: 0, count: 1, perAmount: 100, cooldownSeconds: 0 },
  { id: 3, enabled: true, trigger: 'gift', platform: 'twitch', match: '', minAmount: 1, objectId: 0, count: 0, perAmount: 1, cooldownSeconds: 0 },
  { id: 4, enabled: true, trigger: 'superchat', platform: 'youtube', match: '', minAmount: 0, objectId: 0, count: 3, perAmount: 5, cooldownSeconds: 0 }
];

/**
 * Picks the single most specific rule for an event, so tiered rules ("bits ≥ 100" and "bits ≥ 1000")
 * do not both fire. Rules with a match text win over catch-all rules, then the highest minimum wins.
 */
export function selectRule(rules: readonly ThrowRule[], event: StreamEvent): ThrowRule | undefined {
  return rules
    .filter((rule) => rule.enabled && rule.trigger === event.type && (rule.platform === 'any' || rule.platform === event.platform || event.platform === 'test') && event.amount >= rule.minAmount && matchesText(rule, event))
    .sort((a, b) => Number(Boolean(b.match.trim())) - Number(Boolean(a.match.trim())) || b.minAmount - a.minAmount)[0];
}

export function objectCount(rule: ThrowRule, event: StreamEvent): number {
  const scaled = rule.perAmount > 0 ? Math.floor(event.amount / rule.perAmount) : 0;
  return Math.max(0, Math.min(maxObjectsPerEvent, Math.round(rule.count) + scaled));
}

function matchesText(rule: ThrowRule, event: StreamEvent): boolean {
  const match = rule.match.trim().toLowerCase();
  if (!match) return event.type !== 'chat';
  if (event.type === 'chat') {
    const text = (event.message ?? '').trim().toLowerCase();
    return text === match || text.startsWith(`${match} `);
  }
  if (event.type === 'redemption') return (event.reward ?? '').trim().toLowerCase() === match;
  return true;
}
