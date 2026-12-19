import { openUrl } from '@tauri-apps/plugin-opener';
import { adoptLegacySecrets, readSecret, secretLocation, writeSecret, type SecretLocation } from '../../app/secure-secrets';
import type { Translate, TranslationKey } from '../../locales';
import type { ThrowablesPlayground } from '../throwables';
import { pngExpressions, type PngExpression } from '../../pngtuber/sprite-set';
import { defaultOutfitSeconds, findRuleOutfit, maxOutfitSeconds, outfitSeconds, ruleOutfit, startTimedOutfit, timedOutfitReturn, type OutfitChoice, type TimedOutfit } from './rule-outfit';
import { defaultRules, enqueueObjects, findRuleAnimation, fireRule, maxObjectsPerEvent, ruleAnimation, type AnimationClip, type RuleFiring, type ThrowRule } from './rules';
import { TwitchConnection } from './twitch';
import { eventTypes, type ConnectionStatus, type StreamEvent, type StreamEventType } from './types';
import { YouTubeConnection } from './youtube';
import { moduleButton, moduleHeading, moduleIconButton, moduleSummary, moduleSwitch } from '../module-ui';

export type { StreamEvent } from './types';

/** The current avatar's VRMA clips (experimental rule action): see app/vrm-animations-ui.ts. */
export interface AvatarAnimations {
  clips(): AnimationClip[];
  /** False while no VRM is on stage (PNGTuber, VTube Studio, the home screen). */
  play(id: string): boolean;
  /** A 3D avatar is on stage now (not a PNGTuber, VTube Studio or the home screen): tells "no 3D avatar" from "not on this avatar". */
  onStage?(): boolean;
}

/** The current 3D avatar's outfits (experimental rule action): see app/outfits-ui.ts. */
export interface AvatarOutfits {
  /** Outfits of the avatar on stage, with the names shown on their buttons. */
  list(): OutfitChoice[];
  /** Id of the outfit being worn; '' for the avatar as authored. */
  current(): string;
  /** Wears `id` ('' takes the outfit off). False while no VRM is on stage or it has no such outfit. */
  wear(id: string): boolean;
  /** As AvatarAnimations.onStage. */
  onStage?(): boolean;
}

interface IntegrationConfig {
  twitchClientId: string;
  twitchAuto: boolean;
  /** Kept in memory only: saved through app/secure-secrets.ts, never in this config. */
  youtubeApiKey: string;
  youtubeVideo: string;
  youtubePollSeconds: number;
  youtubeAuto: boolean;
  rules: ThrowRule[];
}

/** Public client id of the official Vtuber-Lithing Twitch application. Users may replace it with their own. */
const defaultTwitchClientId = '';
const storageKey = 'kyntrum-stream-integrations';
const launchIntervalMs = 110;
/** A timed outfit due while no 3D avatar is on stage is put back once it is, checked this often. */
const outfitRetryMs = 5000;
const eventLabels: Record<StreamEventType, TranslationKey> = {
  redemption: 'integrationEventRedemption', bits: 'integrationEventBits', subscription: 'integrationEventSubscription', gift: 'integrationEventGift', follow: 'integrationEventFollow',
  raid: 'integrationEventRaid', superchat: 'integrationEventSuperchat', membership: 'integrationEventMembership', chat: 'integrationEventChat'
};
const platformNames = { twitch: 'Twitch', youtube: 'YouTube', test: 'Test' } as const;
const pngExpressionLabels: Record<PngExpression, TranslationKey> = { happy: 'pngExprHappy', angry: 'pngExprAngry', sad: 'pngExprSad', surprised: 'pngExprSurprised' };
const pngReactionLabels: Record<string, TranslationKey> = { jump: 'integrationPngJump', particles: 'integrationPngParticles', ...pngExpressionLabels };

/**
 * Turns platform events (channel points, bits, subs, Super Chats, chat commands…) into throwables through
 * user-defined rules. Connections live outside the panel, so they keep running in Stream mode.
 */
export class StreamIntegrations {
  private readonly panel = document.createElement('details');
  private readonly config = loadConfig();
  private readonly twitch: TwitchConnection;
  private readonly youtube: YouTubeConnection;
  private readonly cooldowns = new Map<number, number>();
  private readonly queue: number[] = [];
  private readonly activity: string[] = [];
  private readonly states: Record<'twitch' | 'youtube', ConnectionStatus['state']> = { twitch: 'idle', youtube: 'idle' };
  private offLibrary: () => void = () => undefined;
  /** Throwables Playground, when that module is on. Without it, rules only make the PNGTuber react. */
  private throwables?: ThrowablesPlayground;
  private launchTimer?: number;
  /** Set once the user edits the key, so the stored one loading late does not overwrite it. */
  private youtubeKeyEdited = false;
  private readonly youtubeKeyLoaded: Promise<void>;
  /** A rule's outfit worn for a few seconds, and the timer that takes it off. */
  private timedOutfit?: TimedOutfit;
  private outfitTimer?: number;
  /** True while a rule (or its timer) is changing the outfit, so `outfitChanged` knows the change is its own. */
  private wearingByRule = false;

  /**
   * `react` receives a rule's PNGTuber reaction (experimental); the PNGTuber ignores it while no sprite is on screen.
   * `animations` plays a rule's VRMA clip on the 3D avatar (experimental).
   * `outfits` wears a rule's outfit on the 3D avatar (experimental).
   */
  constructor(throwables: ThrowablesPlayground | undefined, private readonly t: Translate, private readonly emit: (event: StreamEvent) => void, private readonly react?: (reaction: string) => void, private readonly animations?: AvatarAnimations, private readonly outfits?: AvatarOutfits) {
    this.twitch = new TwitchConnection({ onEvent: (event) => this.handle(event), onStatus: (status) => this.setStatus('twitch', status), onWarning: (message) => this.log(`Twitch · ${message}`) });
    this.youtube = new YouTubeConnection({ onEvent: (event) => this.handle(event), onStatus: (status) => this.setStatus('youtube', status), onWarning: (message) => this.log(`YouTube · ${message}`) });
    this.panel.className = 'integrations-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = this.template();
    document.querySelector('.sidebar')?.append(this.panel);
    this.panel.addEventListener('click', (event) => void this.onClick(event));
    this.panel.addEventListener('change', (event) => this.onChange(event));
    this.setThrowables(throwables);
    this.renderActivity();
    this.setStatus('twitch', { state: 'idle' });
    this.setStatus('youtube', { state: 'idle' });
    if (this.config.twitchAuto && this.config.twitchClientId) void this.twitch.connect(this.config.twitchClientId, false);
    this.youtubeKeyLoaded = this.loadYoutubeKey();
  }

  private async loadYoutubeKey(): Promise<void> {
    const key = await readSecret('youtube-api-key');
    if (!this.panel.isConnected) return;
    if (!this.youtubeKeyEdited) {
      this.config.youtubeApiKey = key ?? '';
      const input = this.panel.querySelector<HTMLInputElement>('[data-field="youtubeApiKey"]');
      if (input) input.value = this.config.youtubeApiKey;
    }
    // Also moves an older Twitch sign-in into the store when the auto-connect is off.
    void readSecret('twitch-auth').then(() => this.showSecretLocation());
    if (this.config.youtubeAuto && !this.isActive('youtube')) void this.youtube.connect(this.config.youtubeApiKey, this.config.youtubeVideo, this.config.youtubePollSeconds);
  }

  /** Says where the tokens and the key are kept: the system's credential store or this app's own storage. */
  private showSecretLocation(location?: SecretLocation): void {
    void (location ? Promise.resolve(location) : secretLocation()).then((where) => {
      const hint = this.panel.querySelector<HTMLElement>('[data-secret-location]');
      if (hint) hint.textContent = this.t(where === 'system' ? 'integrationSecretsSystemStore' : 'integrationSecretsLocal');
    });
  }

  /**
   * Throwables Playground came or went (Modules tab). Stream Integrations keeps running either way:
   * without it, rules that throw objects do nothing and the panel says why.
   */
  setThrowables(throwables: ThrowablesPlayground | undefined): void {
    this.offLibrary();
    this.offLibrary = () => undefined;
    this.throwables = throwables;
    if (!throwables) {
      this.queue.length = 0;
      window.clearInterval(this.launchTimer);
      this.launchTimer = undefined;
    } else this.offLibrary = throwables.onLibraryChange(() => this.renderRules());
    const badge = this.panel.querySelector<HTMLElement>('[data-throwables-badge]');
    if (badge) badge.hidden = !throwables;
    const off = this.panel.querySelector<HTMLElement>('[data-throwables-off]');
    if (off) off.hidden = Boolean(throwables);
    this.renderRules();
  }

  /** The avatar or its VRMA clips changed: redraws the rules' animation lists. */
  refreshAnimations(): void {
    this.renderRules();
  }

  /** The avatar or its outfits changed: redraws the rules' outfit lists. */
  refreshOutfits(): void {
    this.renderRules();
  }

  /**
   * The worn outfit changed. A change that is not a rule's own (the streamer, a key, an extension,
   * another avatar) wins over a timed outfit: nothing is put back later, even if it lands on the
   * rule's outfit again (A → B → A by hand).
   */
  outfitChanged(): void {
    if (this.wearingByRule || !this.timedOutfit) return;
    this.timedOutfit = undefined;
    window.clearTimeout(this.outfitTimer);
    this.outfitTimer = undefined;
  }

  dispose(): void {
    window.clearTimeout(this.outfitTimer);
    // Closing the app, the module or the interface (language change) before the time is up: the outfit
    // worn before goes back now, so a reaction outfit is not saved as the avatar's outfit for good.
    const pending = this.timedOutfit;
    this.timedOutfit = undefined;
    if (pending && this.outfits) this.putBackOutfit(pending, pending.until);
    this.offLibrary();
    this.twitch.disconnect();
    this.youtube.disconnect();
    window.clearInterval(this.launchTimer);
    this.panel.remove();
  }

  /** Entry point for any source, including the simulator and future platforms. */
  handle(event: StreamEvent): void {
    this.emit(event);
    const firing = fireRule(this.config.rules, event, this.cooldowns, performance.now(), Boolean(this.throwables));
    // Plain chat is only worth logging when it triggers something.
    if (!firing && event.type === 'chat') return;
    let result = '';
    if (firing?.onCooldown) result = ` → ${this.t('integrationOnCooldown')}`;
    else if (firing) {
      const { rule, count, reaction } = firing;
      // Without Throwables Playground there is nothing to throw: the objects are skipped, the reaction still runs.
      if (this.throwables) this.enqueue(rule.objectId, firing.thrown);
      if (reaction) this.react?.(reaction);
      const thrown = !count ? '' : this.throwables ? `×${count}` : `×${count} (${this.t('integrationObjectsSkipped')})`;
      const reacted = reaction ? `PNGTuber: ${this.t(pngReactionLabels[reaction])}` : '';
      const animated = this.playAnimation(firing);
      const dressed = this.wearOutfit(rule);
      // A rule that only reacts or animates throws nothing, so "×0" would only confuse.
      result = ` → ${[thrown, reacted, animated, dressed].filter(Boolean).join(' · ') || '×0'}`;
    }
    const amount = event.type === 'chat' ? event.message ?? '' : event.type === 'redemption' ? `${event.reward} (${event.amount})` : `${event.amount}${event.currency ? ` ${event.currency}` : ''}`;
    this.log(`${platformNames[event.platform]} · ${event.user} · ${this.t(eventLabels[event.type])} ${amount}${result}`);
  }

  /** Plays the rule's VRMA clip; returns the activity-log text, saying why when it was skipped. */
  private playAnimation(firing: RuleFiring): string {
    const choice = firing.animation;
    if (!choice) return '';
    const label = `${this.t('integrationAnimationLog')}: `;
    if (this.animations?.onStage?.() === false) return `${label}${choice.name || choice.id} (${this.t('integrationAnimationNoAvatar')})`;
    const clip = findRuleAnimation(choice, this.animations?.clips() ?? []);
    if (!clip) return `${label}${choice.name || choice.id} (${this.t('integrationAnimationMissing')})`;
    if (!this.animations?.play(clip.id)) return `${label}${clip.name} (${this.t('integrationAnimationNoAvatar')})`;
    return `${label}${clip.name}`;
  }

  /** Wears the rule's outfit (for its seconds, or until changed); returns the activity-log text. */
  private wearOutfit(rule: ThrowRule): string {
    const choice = ruleOutfit(rule);
    if (!choice) return '';
    const label = `${this.t('integrationOutfit')}: `;
    const outfit = findRuleOutfit(choice, this.outfits?.list() ?? []);
    if (this.outfits?.onStage?.() === false) return `${label}${choice.name || choice.id} (${this.t('integrationAnimationNoAvatar')})`;
    if (!outfit || !this.outfits) return `${label}${choice.name || choice.id} (${this.t('integrationAnimationMissing')})`;
    const before = this.outfits.current();
    if (!this.ruleWear(outfit.id)) return `${label}${outfit.name} (${this.t('integrationAnimationNoAvatar')})`;
    this.timedOutfit = startTimedOutfit(this.timedOutfit, before, outfit.id, choice.seconds, performance.now());
    window.clearTimeout(this.outfitTimer);
    this.outfitTimer = this.timedOutfit ? window.setTimeout(() => this.endTimedOutfit(), choice.seconds * 1000) : undefined;
    return `${label}${outfit.name}${choice.seconds ? ` (${choice.seconds} s)` : ''}`;
  }

  /** A timed outfit is over: puts back the earlier one, unless something else changed the outfit meanwhile. */
  private endTimedOutfit(): void {
    const pending = this.timedOutfit;
    this.timedOutfit = undefined;
    this.outfitTimer = undefined;
    if (!pending || !this.outfits) return;
    const result = this.putBackOutfit(pending, Math.max(performance.now(), pending.until));
    if (result === 'back') this.log(`${this.t('integrationOutfit')}: ${this.t('integrationOutfitBack')}`);
    // No 3D avatar on stage right now (home screen, PNGTuber, VTube Studio): try again in a few seconds.
    else if (result === 'later') {
      this.timedOutfit = pending;
      this.outfitTimer = window.setTimeout(() => this.endTimedOutfit(), outfitRetryMs);
    }
  }

  /** Puts back what was worn before `pending`, if it is still the rule's outfit on. */
  private putBackOutfit(pending: TimedOutfit, now: number): 'back' | 'kept' | 'later' {
    if (!this.outfits) return 'kept';
    const back = timedOutfitReturn(pending, this.outfits.current(), now);
    if (back === undefined) return 'kept';
    // The outfit worn before may have been deleted meanwhile: then the avatar goes back to the full model.
    return this.ruleWear(back && this.outfits.list().some((outfit) => outfit.id === back) ? back : '') ? 'back' : 'later';
  }

  /** Wears an outfit for a rule; its own change does not cancel the timed outfit (see outfitChanged). */
  private ruleWear(id: string): boolean {
    this.wearingByRule = true;
    try { return this.outfits?.wear(id) ?? false; } finally { this.wearingByRule = false; }
  }

  private enqueue(objectId: number, count: number): void {
    enqueueObjects(this.queue, objectId, count);
    if (this.launchTimer !== undefined || !this.queue.length) return;
    this.launchTimer = window.setInterval(() => {
      const next = this.queue.shift();
      if (next !== undefined) this.throwables?.throwObject(next);
      if (!this.queue.length) { window.clearInterval(this.launchTimer); this.launchTimer = undefined; }
    }, launchIntervalMs);
  }

  private async onClick(event: Event): Promise<void> {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.hasAttribute('data-twitch-connect')) {
      if (this.isActive('twitch')) { this.twitch.disconnect(); this.save({ twitchAuto: false }); }
      else if (!this.config.twitchClientId) this.setStatus('twitch', { state: 'error', message: this.t('integrationMissingClientId') });
      else { this.save({ twitchAuto: true }); await this.twitch.connect(this.config.twitchClientId, true); }
    }
    if (button.hasAttribute('data-twitch-logout')) { this.twitch.logout(); this.save({ twitchAuto: false }); }
    if (button.dataset.openUrl) await openUrl(button.dataset.openUrl).catch(() => undefined);
    if (button.hasAttribute('data-youtube-connect')) {
      if (this.isActive('youtube')) { this.youtube.disconnect(); this.save({ youtubeAuto: false }); }
      else {
        this.save({ youtubeAuto: true });
        await this.youtubeKeyLoaded;
        // While the key was read the module may have been closed, or loadYoutubeKey connected already (youtubeAuto).
        if (this.panel.isConnected && !this.isActive('youtube')) await this.youtube.connect(this.config.youtubeApiKey, this.config.youtubeVideo, this.config.youtubePollSeconds);
      }
    }
    if (button.hasAttribute('data-add-rule')) {
      const id = Math.max(0, ...this.config.rules.map((rule) => rule.id)) + 1;
      this.save({ rules: [...this.config.rules, { id, enabled: true, trigger: 'redemption', platform: 'any', match: '', minAmount: 0, objectId: 0, count: 1, perAmount: 0, cooldownSeconds: 0 }] });
      this.renderRules();
    }
    if (button.dataset.removeRule) {
      this.save({ rules: this.config.rules.filter((rule) => rule.id !== Number(button.dataset.removeRule)) });
      this.renderRules();
    }
    if (button.hasAttribute('data-simulate')) {
      const type = this.panel.querySelector<HTMLSelectElement>('[data-test-type]')!.value as StreamEventType;
      const amount = Math.max(0, this.panel.querySelector<HTMLInputElement>('[data-test-amount]')!.valueAsNumber || 0);
      const text = this.panel.querySelector<HTMLInputElement>('[data-test-text]')!.value;
      this.handle({ platform: 'test', type, user: 'Test', amount, reward: text, message: text });
    }
  }

  private onChange(event: Event): void {
    const input = event.target as HTMLInputElement | HTMLSelectElement;
    const field = input.dataset.field as keyof IntegrationConfig | undefined;
    if (field === 'youtubeApiKey') {
      this.youtubeKeyEdited = true;
      this.config.youtubeApiKey = input.value.trim();
      void writeSecret('youtube-api-key', this.config.youtubeApiKey).then((where) => this.showSecretLocation(where));
    }
    else if (field === 'youtubePollSeconds') this.save({ youtubePollSeconds: clamp((input as HTMLInputElement).valueAsNumber, 3, 120, 8) });
    else if (field) this.save({ [field]: input.value.trim() });
    const ruleField = input.dataset.ruleField as keyof ThrowRule | undefined;
    const ruleElement = input.closest<HTMLElement>('[data-rule]');
    if (!ruleField || !ruleElement) return;
    const rules = this.config.rules.map((rule) => {
      if (rule.id !== Number(ruleElement.dataset.rule)) return rule;
      if (ruleField === 'avatarOutfit' || (ruleField as string) === 'avatarOutfitSeconds') return this.changeRuleOutfit(rule, ruleField, input.value);
      if (ruleField === 'avatarAnimation') {
        const clip = this.animations?.clips().find((candidate) => candidate.id === input.value);
        const kept = ruleAnimation(rule);
        // Picking the "missing" entry again keeps the old choice; "None" removes it.
        const choice = clip ? { id: clip.id, name: clip.name } : input.value && kept && (kept.id || kept.name) === input.value ? kept : undefined;
        const { avatarAnimation: _old, ...rest } = rule;
        return choice ? { ...rest, avatarAnimation: choice } : rest;
      }
      const value = ruleField === 'enabled' ? (input as HTMLInputElement).checked
        : ruleField === 'trigger' || ruleField === 'platform' || ruleField === 'match' || ruleField === 'pngReaction' ? input.value
        : ruleField === 'count' ? clamp(Number(input.value), 0, maxObjectsPerEvent, 1)
        : clamp(Number(input.value), 0, 1_000_000, 0);
      return { ...rule, [ruleField]: value };
    });
    this.save({ rules });
    if (ruleField === 'trigger' || ruleField === 'avatarOutfit') this.renderRules();
  }

  /** The rule's outfit select ("None", an outfit, or its missing one kept) or its seconds field changed. */
  private changeRuleOutfit(rule: ThrowRule, field: string, value: string): ThrowRule {
    const kept = ruleOutfit(rule);
    const { avatarOutfit: _old, ...rest } = rule;
    if (field !== 'avatarOutfit') return kept ? { ...rest, avatarOutfit: { ...kept, seconds: outfitSeconds(value) } } : rest;
    const outfit = this.outfits?.list().find((candidate) => candidate.id === value);
    const seconds = kept?.seconds ?? defaultOutfitSeconds;
    const choice = outfit ? { id: outfit.id, name: outfit.name, seconds } : value && kept && (kept.id || kept.name) === value ? kept : undefined;
    return choice ? { ...rest, avatarOutfit: choice } : rest;
  }

  private save(patch: Partial<IntegrationConfig>): void {
    Object.assign(this.config, patch);
    const { youtubeApiKey: _secret, ...saved } = this.config;
    localStorage.setItem(storageKey, JSON.stringify(saved));
  }

  private setStatus(platform: 'twitch' | 'youtube', status: ConnectionStatus): void {
    const state = this.panel.querySelector<HTMLElement>(`[data-${platform}-state]`);
    const button = this.panel.querySelector<HTMLButtonElement>(`[data-${platform}-connect]`);
    if (!state || !button) return;
    this.states[platform] = status.state;
    state.className = `integration-state ${status.state}`;
    state.textContent = status.state === 'connected' ? `${this.t('integrationConnected')} · ${status.account}`
      : status.state === 'connecting' ? this.t('integrationConnecting')
      : status.state === 'authorizing' ? this.t('integrationAuthorizing')
      : status.state === 'error' ? `${this.t('integrationError')}: ${status.message}`
      : this.t('integrationDisconnected');
    button.textContent = this.isActive(platform) ? this.t('integrationDisconnect') : this.t('integrationConnect');
    if (platform !== 'twitch') return;
    const code = this.panel.querySelector<HTMLElement>('[data-twitch-code]')!;
    code.hidden = status.state !== 'authorizing';
    if (status.state !== 'authorizing') return;
    code.innerHTML = `<span>${this.t('integrationEnterCode')}</span><strong>${escapeHtml(status.userCode)}</strong><button class="secondary" data-open-url="${escapeHtml(status.verificationUri)}">${this.t('integrationOpenActivation')}</button>`;
    void openUrl(status.verificationUri).catch(() => undefined);
  }

  private isActive(platform: 'twitch' | 'youtube'): boolean {
    return this.states[platform] !== 'idle' && this.states[platform] !== 'error';
  }

  private log(line: string): void {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    this.activity.unshift(`${time} ${line}`);
    this.activity.length = Math.min(this.activity.length, 10);
    this.renderActivity();
  }

  private renderActivity(): void {
    const list = this.panel.querySelector<HTMLElement>('[data-activity]');
    if (list) list.innerHTML = this.activity.length ? this.activity.map((line) => `<li>${escapeHtml(line)}</li>`).join('') : `<li class="empty-state">${this.t('integrationNoActivity')}</li>`;
  }

  private renderRules(): void {
    const list = this.panel.querySelector<HTMLElement>('[data-rule-list]');
    if (!list) return;
    const objects = [{ id: 0, name: this.t('integrationRandomObject') }, ...(this.throwables?.library() ?? [])];
    // A rule may point at an object of the library while Throwables is off: keep its choice.
    for (const rule of this.config.rules) if (!objects.some((object) => object.id === rule.objectId)) objects.push({ id: rule.objectId, name: `#${rule.objectId}` });
    const clips = this.animations?.clips() ?? [];
    const outfits = this.outfits?.list() ?? [];
    const option = (value: string | number, label: string, selected: boolean) => `<option value="${escapeHtml(String(value))}" ${selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    list.innerHTML = this.config.rules.length ? this.config.rules.map((rule) => `<div class="integration-rule" data-rule="${rule.id}">
      <div class="integration-rule-head">${moduleSwitch(this.t('active'), rule.enabled, 'data-rule-field="enabled"')}
        <select data-rule-field="trigger" aria-label="${escapeHtml(this.t('integrationEvent'))}">${eventTypes.map((type) => option(type, this.t(eventLabels[type]), type === rule.trigger)).join('')}</select>
        <select data-rule-field="platform" aria-label="${escapeHtml(this.t('integrationPlatform'))}">${option('any', this.t('integrationAnyPlatform'), rule.platform === 'any')}${option('twitch', 'Twitch', rule.platform === 'twitch')}${option('youtube', 'YouTube', rule.platform === 'youtube')}</select>
        ${moduleIconButton('trash', this.t('delete'), `data-remove-rule="${rule.id}"`, 'danger')}</div>
      <div class="integration-rule-grid">
        ${rule.trigger === 'redemption' || rule.trigger === 'chat' ? `<label class="wide">${this.t(rule.trigger === 'chat' ? 'integrationCommand' : 'integrationReward')} <input type="text" data-rule-field="match" value="${escapeHtml(rule.match)}" placeholder="${rule.trigger === 'chat' ? '!throw' : this.t('integrationAnyReward')}" /></label>` : ''}
        <label class="wide">${this.t('integrationObject')} <select data-rule-field="objectId">${objects.map((object) => option(object.id, object.name, object.id === rule.objectId)).join('')}</select></label>
        <label>${this.t('integrationMinAmount')} <input type="number" min="0" step="1" data-rule-field="minAmount" value="${rule.minAmount}" /></label>
        <label>${this.t('integrationCount')} <input type="number" min="0" max="${maxObjectsPerEvent}" step="1" data-rule-field="count" value="${rule.count}" /></label>
        <label>${this.t('integrationPerAmount')} <input type="number" min="0" step="1" data-rule-field="perAmount" value="${rule.perAmount}" /></label>
        <label>${this.t('integrationCooldown')} <input type="number" min="0" step="1" data-rule-field="cooldownSeconds" value="${rule.cooldownSeconds}" /></label>
        <label class="wide">${this.t('integrationPngReaction')} <select data-rule-field="pngReaction">${option('', this.t('integrationPngNone'), !rule.pngReaction)}${option('jump', this.t('integrationPngJump'), rule.pngReaction === 'jump')}${option('particles', this.t('integrationPngParticles'), rule.pngReaction === 'particles')}<optgroup label="${escapeHtml(this.t('pngExpressionsTitle'))}">${pngExpressions.map((expression) => option(expression, this.t(pngExpressionLabels[expression]), rule.pngReaction === expression)).join('')}</optgroup></select></label>
        ${this.animationSelect(rule, clips, option)}
        ${this.outfitSelect(rule, outfits, option)}
      </div></div>`).join('') : `<p class="empty-state">${this.t('integrationNoRules')}</p>`;
  }

  /** "None" or one of the current avatar's clips; a clip this avatar lacks stays listed as missing. */
  private animationSelect(rule: ThrowRule, clips: readonly AnimationClip[], option: (value: string, label: string, selected: boolean) => string): string {
    const choice = ruleAnimation(rule);
    const current = findRuleAnimation(choice, clips);
    const missing = choice && !current ? option(choice.id || choice.name, `${choice.name || choice.id} (${this.t('integrationAnimationMissing')})`, true) : '';
    return `<label class="wide">${this.t('integrationAvatarAnimation')} <select data-rule-field="avatarAnimation">${option('', this.t('integrationPngNone'), !choice)}${clips.map((clip) => option(clip.id, clip.name, clip.id === current?.id)).join('')}${missing}</select></label>`;
  }

  /** "None" or one of the current avatar's outfits, then how long it stays on (0: until changed). */
  private outfitSelect(rule: ThrowRule, outfits: readonly OutfitChoice[], option: (value: string, label: string, selected: boolean) => string): string {
    const choice = ruleOutfit(rule);
    const current = findRuleOutfit(choice, outfits);
    const missing = choice && !current ? option(choice.id || choice.name, `${choice.name || choice.id} (${this.t('integrationAnimationMissing')})`, true) : '';
    const select = `<label class="wide">${this.t('integrationOutfit')} <select data-rule-field="avatarOutfit">${option('', this.t('integrationPngNone'), !choice)}${outfits.map((outfit) => option(outfit.id, outfit.name, outfit.id === current?.id)).join('')}${missing}</select></label>`;
    if (!choice) return select;
    return `${select}<label class="wide">${this.t('integrationOutfitSeconds')} <input type="number" min="0" max="${maxOutfitSeconds}" step="1" data-rule-field="avatarOutfitSeconds" value="${choice.seconds}" title="${escapeHtml(this.t('integrationOutfitSecondsHint'))}" /></label>`;
  }

  private template(): string {
    const t = this.t;
    return `${moduleSummary('Stream Integrations', 'Throwables', 'data-throwables-badge')}
      <p class="hint">${t('integrationsInfo')}</p>
      <p class="hint integration-throwables-off" data-throwables-off hidden>${t('integrationThrowablesOff')}</p>
      <section class="integration-platform">
        <h4>Twitch <span data-twitch-state></span></h4>
        <label>${t('integrationTwitchClientId')} <input type="text" data-field="twitchClientId" value="${escapeHtml(this.config.twitchClientId)}" spellcheck="false" autocomplete="off" /></label>
        <p class="hint">${t('integrationTwitchClientIdHint')}</p>
        <div class="integration-code" data-twitch-code hidden></div>
        <div class="integration-actions"><button type="button" class="primary" data-twitch-connect>${t('integrationConnect')}</button><button type="button" class="secondary" data-twitch-logout>${t('integrationForgetAccount')}</button></div>
      </section>
      <section class="integration-platform">
        <h4>YouTube <span data-youtube-state></span></h4>
        <label>${t('integrationYoutubeApiKey')} <input type="password" data-field="youtubeApiKey" value="${escapeHtml(this.config.youtubeApiKey)}" spellcheck="false" autocomplete="off" /></label>
        <label>${t('integrationYoutubeVideo')} <input type="text" data-field="youtubeVideo" value="${escapeHtml(this.config.youtubeVideo)}" placeholder="https://youtube.com/live/…" spellcheck="false" /></label>
        <label>${t('integrationYoutubePoll')} <input type="number" min="3" max="120" step="1" data-field="youtubePollSeconds" value="${this.config.youtubePollSeconds}" /></label>
        <p class="hint">${t('integrationYoutubeHint')}</p>
        <div class="integration-actions"><button type="button" class="primary" data-youtube-connect>${t('integrationConnect')}</button></div>
      </section>
      ${moduleHeading(t('integrationRules'))}
      <p class="hint">${t('integrationRulesHint')}</p>
      <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('integrationPngHint')} ${t('integrationAnimationHint')} ${t('integrationOutfitHint')}</span></div>
      <div class="integration-rules" data-rule-list></div>
      ${moduleButton('plus', t('integrationNewRule'), 'data-add-rule')}
      ${moduleHeading(t('integrationTest'))}
      <div class="integration-test">
        <label class="wide">${t('integrationEvent')} <select data-test-type>${eventTypes.map((type) => `<option value="${type}">${t(eventLabels[type])}</option>`).join('')}</select></label>
        <label>${t('integrationTestAmount')} <input type="number" min="0" step="1" value="100" data-test-amount /></label>
        <label>${t('integrationTestText')} <input type="text" data-test-text /></label>
        ${moduleButton('play', t('integrationSimulate'), 'data-simulate', 'secondary wide')}
      </div>
      ${moduleHeading(t('integrationActivity'))}
      <ol class="integration-activity" data-activity></ol>
      <p class="hint">${t('integrationTokenNotice')}</p>
      <p class="hint" data-secret-location></p>`;
  }
}

function loadConfig(): IntegrationConfig {
  const fallback: IntegrationConfig = { twitchClientId: defaultTwitchClientId, twitchAuto: false, youtubeApiKey: '', youtubeVideo: '', youtubePollSeconds: 8, youtubeAuto: false, rules: structuredClone(defaultRules) };
  // The key itself is loaded later, from the credential store (app/secure-secrets.ts).
  adoptLegacySecrets();
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<IntegrationConfig> | null;
    return stored ? { ...fallback, ...stored, twitchClientId: stored.twitchClientId || defaultTwitchClientId, rules: Array.isArray(stored.rules) ? stored.rules : fallback.rules } : fallback;
  } catch { return fallback; }
}

function clamp(value: number, min: number, max: number, fallback: number): number { return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback; }
function escapeHtml(text: string): string { const element = document.createElement('span'); element.textContent = text; return element.innerHTML.replace(/"/g, '&quot;'); }
