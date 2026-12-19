import { pngExpressions } from '../../pngtuber/sprite-set';
import type { RuleOutfit } from './rule-outfit';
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
  /**
   * PNGTuber reaction (experimental, 1.2.0): 'jump', 'particles' or an emotion name. Missing or
   * empty on rules saved before, which react as they always did (objects only).
   */
  pngReaction?: string;
  /**
   * 3D avatar animation (experimental, 1.2.0): one of the current avatar's imported VRMA clips, by id,
   * with its name kept for the log and as a fallback when the id is not found. Missing on rules saved
   * before, which play no animation.
   */
  avatarAnimation?: RuleAnimation;
  /**
   * 3D avatar outfit (experimental, 1.2.0): see rule-outfit.ts. Missing on rules saved before, which
   * leave the outfit alone.
   */
  avatarOutfit?: RuleOutfit;
}

export interface RuleAnimation {
  id: string;
  name: string;
}

/** The fields of a VRMA clip (app/vrm-animation-list.ts) a rule needs. */
export interface AnimationClip {
  id: string;
  name: string;
}

export const maxObjectsPerEvent = 50;
/** Objects waiting to be thrown, across all events: a burst of events never queues more than this. */
export const maxQueuedObjects = 200;
/** PNGTuber reactions a rule may ask for: a jump, particles or one of the expressions. */
export const pngReactions: readonly string[] = ['jump', 'particles', ...pngExpressions];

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

/** A rule's saved animation choice, or undefined when there is none or it is damaged. */
export function ruleAnimation(rule: Pick<ThrowRule, 'avatarAnimation'>): RuleAnimation | undefined {
  const value = rule.avatarAnimation as unknown;
  if (!value || typeof value !== 'object') return undefined;
  const { id, name } = value as Partial<RuleAnimation>;
  const cleanId = typeof id === 'string' ? id.trim() : '';
  const cleanName = typeof name === 'string' ? name.trim() : '';
  return cleanId || cleanName ? { id: cleanId, name: cleanName } : undefined;
}

/**
 * Finds a rule's clip among the current avatar's clips: by id first (survives renames), then by name
 * (case-insensitive; survives the clip being imported again or the rule being edited by hand).
 */
export function findRuleAnimation<T extends AnimationClip>(choice: RuleAnimation | undefined, clips: readonly T[]): T | undefined {
  if (!choice) return undefined;
  const byId = choice.id ? clips.find((clip) => clip.id === choice.id) : undefined;
  if (byId) return byId;
  const wanted = choice.name.toLowerCase();
  return wanted ? clips.find((clip) => clip.name.trim().toLowerCase() === wanted) : undefined;
}

/** What an event does once its rule is picked (StreamIntegrations.handle runs it and logs it). */
export interface RuleFiring {
  rule: ThrowRule;
  /** The rule fired less than its cooldown ago: nothing runs and the cooldown is not restarted. */
  onCooldown: boolean;
  /** Objects the rule asks for; 0 while on cooldown. */
  count: number;
  /** Objects to throw: `count`, or 0 while Throwables Playground is off (the reaction and animation still run). */
  thrown: number;
  /** A valid PNGTuber reaction, or '' for none. */
  reaction: string;
  animation?: RuleAnimation;
}

/**
 * Picks the event's rule and checks its cooldown (each rule has its own, in seconds, from the moment it
 * last fired). `cooldowns` maps rule id → time (ms, same clock as `now`) until which it stays cool;
 * firing restarts it. Undefined when no rule matches.
 */
export function fireRule(rules: readonly ThrowRule[], event: StreamEvent, cooldowns: Map<number, number>, now: number, throwablesOn: boolean): RuleFiring | undefined {
  const rule = selectRule(rules, event);
  if (!rule) return undefined;
  if (now < (cooldowns.get(rule.id) ?? 0)) return { rule, onCooldown: true, count: 0, thrown: 0, reaction: '' };
  cooldowns.set(rule.id, now + rule.cooldownSeconds * 1000);
  const count = objectCount(rule, event);
  const reaction = typeof rule.pngReaction === 'string' && pngReactions.includes(rule.pngReaction) ? rule.pngReaction : '';
  return { rule, onCooldown: false, count, thrown: throwablesOn ? count : 0, reaction, animation: ruleAnimation(rule) };
}

/** Adds `count` objects to the throw queue without letting it grow past maxQueuedObjects. */
export function enqueueObjects(queue: number[], objectId: number, count: number): void {
  for (let index = 0; index < count && queue.length < maxQueuedObjects; index++) queue.push(objectId);
}
