import { openUrl } from '@tauri-apps/plugin-opener';
import type { Translate, TranslationKey } from '../../locales';
import type { ThrowablesPlayground } from '../throwables';
import { defaultRules, maxObjectsPerEvent, objectCount, selectRule, type ThrowRule } from './rules';
import { TwitchConnection } from './twitch';
import { eventTypes, type ConnectionStatus, type StreamEvent, type StreamEventType } from './types';
import { YouTubeConnection } from './youtube';

export type { StreamEvent } from './types';

interface IntegrationConfig {
  twitchClientId: string;
  twitchAuto: boolean;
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
const maxQueuedObjects = 200;
const eventLabels: Record<StreamEventType, TranslationKey> = {
  redemption: 'integrationEventRedemption', bits: 'integrationEventBits', subscription: 'integrationEventSubscription', gift: 'integrationEventGift', follow: 'integrationEventFollow',
  raid: 'integrationEventRaid', superchat: 'integrationEventSuperchat', membership: 'integrationEventMembership', chat: 'integrationEventChat'
};
const platformNames = { twitch: 'Twitch', youtube: 'YouTube', test: 'Test' } as const;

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
  private readonly offLibrary: () => void;
  private launchTimer?: number;

  constructor(private readonly throwables: ThrowablesPlayground, private readonly t: Translate, private readonly emit: (event: StreamEvent) => void) {
    this.twitch = new TwitchConnection({ onEvent: (event) => this.handle(event), onStatus: (status) => this.setStatus('twitch', status), onWarning: (message) => this.log(`Twitch · ${message}`) });
    this.youtube = new YouTubeConnection({ onEvent: (event) => this.handle(event), onStatus: (status) => this.setStatus('youtube', status), onWarning: (message) => this.log(`YouTube · ${message}`) });
    this.panel.className = 'integrations-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = this.template();
    document.querySelector('.sidebar')?.append(this.panel);
    this.panel.addEventListener('click', (event) => void this.onClick(event));
    this.panel.addEventListener('change', (event) => this.onChange(event));
    this.offLibrary = throwables.onLibraryChange(() => this.renderRules());
    this.renderRules();
    this.renderActivity();
    this.setStatus('twitch', { state: 'idle' });
    this.setStatus('youtube', { state: 'idle' });
    if (this.config.twitchAuto && this.config.twitchClientId) void this.twitch.connect(this.config.twitchClientId, false);
    if (this.config.youtubeAuto) void this.youtube.connect(this.config.youtubeApiKey, this.config.youtubeVideo, this.config.youtubePollSeconds);
  }

  dispose(): void {
    this.offLibrary();
    this.twitch.disconnect();
    this.youtube.disconnect();
    window.clearInterval(this.launchTimer);
    this.panel.remove();
  }

  /** Entry point for any source, including the simulator and future platforms. */
  handle(event: StreamEvent): void {
    this.emit(event);
    const rule = selectRule(this.config.rules, event);
    // Plain chat is only worth logging when it triggers something.
    if (!rule && event.type === 'chat') return;
    let result = '';
    if (rule) {
      const now = performance.now();
      if (now < (this.cooldowns.get(rule.id) ?? 0)) result = ` → ${this.t('integrationOnCooldown')}`;
      else {
        const count = objectCount(rule, event);
        this.cooldowns.set(rule.id, now + rule.cooldownSeconds * 1000);
        this.enqueue(rule.objectId, count);
        result = ` → ×${count}`;
      }
    }
    const amount = event.type === 'chat' ? event.message ?? '' : event.type === 'redemption' ? `${event.reward} (${event.amount})` : `${event.amount}${event.currency ? ` ${event.currency}` : ''}`;
    this.log(`${platformNames[event.platform]} · ${event.user} · ${this.t(eventLabels[event.type])} ${amount}${result}`);
  }

  private enqueue(objectId: number, count: number): void {
    for (let index = 0; index < count && this.queue.length < maxQueuedObjects; index++) this.queue.push(objectId);
    if (this.launchTimer !== undefined || !this.queue.length) return;
    this.launchTimer = window.setInterval(() => {
      const next = this.queue.shift();
      if (next !== undefined) this.throwables.throwObject(next);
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
      else { this.save({ youtubeAuto: true }); await this.youtube.connect(this.config.youtubeApiKey, this.config.youtubeVideo, this.config.youtubePollSeconds); }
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
    if (field === 'youtubePollSeconds') this.save({ youtubePollSeconds: clamp((input as HTMLInputElement).valueAsNumber, 3, 120, 8) });
    else if (field) this.save({ [field]: input.value.trim() });
    const ruleField = input.dataset.ruleField as keyof ThrowRule | undefined;
    const ruleElement = input.closest<HTMLElement>('[data-rule]');
    if (!ruleField || !ruleElement) return;
    const rules = this.config.rules.map((rule) => {
      if (rule.id !== Number(ruleElement.dataset.rule)) return rule;
      const value = ruleField === 'enabled' ? (input as HTMLInputElement).checked
        : ruleField === 'trigger' || ruleField === 'platform' || ruleField === 'match' ? input.value
        : ruleField === 'count' ? clamp(Number(input.value), 0, maxObjectsPerEvent, 1)
        : clamp(Number(input.value), 0, 1_000_000, 0);
      return { ...rule, [ruleField]: value };
    });
    this.save({ rules });
    if (ruleField === 'trigger') this.renderRules();
  }

  private save(patch: Partial<IntegrationConfig>): void {
    Object.assign(this.config, patch);
    localStorage.setItem(storageKey, JSON.stringify(this.config));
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
    if (list) list.innerHTML = this.activity.length ? this.activity.map((line) => `<li>${escapeHtml(line)}</li>`).join('') : `<li class="hint">${this.t('integrationNoActivity')}</li>`;
  }

  private renderRules(): void {
    const list = this.panel.querySelector<HTMLElement>('[data-rule-list]');
    if (!list) return;
    const objects = [{ id: 0, name: this.t('integrationRandomObject') }, ...this.throwables.library()];
    const option = (value: string | number, label: string, selected: boolean) => `<option value="${escapeHtml(String(value))}" ${selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    list.innerHTML = this.config.rules.length ? this.config.rules.map((rule) => `<div class="integration-rule" data-rule="${rule.id}">
      <div class="integration-rule-head"><input type="checkbox" data-rule-field="enabled" ${rule.enabled ? 'checked' : ''} title="${this.t('active')}" />
        <select data-rule-field="trigger">${eventTypes.map((type) => option(type, this.t(eventLabels[type]), type === rule.trigger)).join('')}</select>
        <select data-rule-field="platform">${option('any', '*', rule.platform === 'any')}${option('twitch', 'Twitch', rule.platform === 'twitch')}${option('youtube', 'YouTube', rule.platform === 'youtube')}</select>
        <button data-remove-rule="${rule.id}" title="${this.t('delete')}">×</button></div>
      <div class="integration-rule-grid">
        ${rule.trigger === 'redemption' || rule.trigger === 'chat' ? `<label class="wide">${this.t(rule.trigger === 'chat' ? 'integrationCommand' : 'integrationReward')} <input type="text" data-rule-field="match" value="${escapeHtml(rule.match)}" placeholder="${rule.trigger === 'chat' ? '!throw' : this.t('integrationAnyReward')}" /></label>` : ''}
        <label class="wide">${this.t('integrationObject')} <select data-rule-field="objectId">${objects.map((object) => option(object.id, object.name, object.id === rule.objectId)).join('')}</select></label>
        <label>${this.t('integrationMinAmount')} <input type="number" min="0" step="1" data-rule-field="minAmount" value="${rule.minAmount}" /></label>
        <label>${this.t('integrationCount')} <input type="number" min="0" max="${maxObjectsPerEvent}" step="1" data-rule-field="count" value="${rule.count}" /></label>
        <label>${this.t('integrationPerAmount')} <input type="number" min="0" step="1" data-rule-field="perAmount" value="${rule.perAmount}" /></label>
        <label>${this.t('integrationCooldown')} <input type="number" min="0" step="1" data-rule-field="cooldownSeconds" value="${rule.cooldownSeconds}" /></label>
      </div></div>`).join('') : `<p class="hint">${this.t('integrationNoRules')}</p>`;
  }

  private template(): string {
    const t = this.t;
    return `<summary>Stream Integrations <span class="module-badge">Throwables</span></summary>
      <p class="hint">${t('integrationsInfo')}</p>
      <section class="integration-platform">
        <h4>Twitch <span data-twitch-state></span></h4>
        <label>${t('integrationTwitchClientId')} <input type="text" data-field="twitchClientId" value="${escapeHtml(this.config.twitchClientId)}" spellcheck="false" autocomplete="off" /></label>
        <p class="hint">${t('integrationTwitchClientIdHint')}</p>
        <div class="integration-code" data-twitch-code hidden></div>
        <div class="quick-row"><button data-twitch-connect>${t('integrationConnect')}</button><button class="secondary" data-twitch-logout>${t('integrationForgetAccount')}</button></div>
      </section>
      <section class="integration-platform">
        <h4>YouTube <span data-youtube-state></span></h4>
        <label>${t('integrationYoutubeApiKey')} <input type="password" data-field="youtubeApiKey" value="${escapeHtml(this.config.youtubeApiKey)}" spellcheck="false" autocomplete="off" /></label>
        <label>${t('integrationYoutubeVideo')} <input type="text" data-field="youtubeVideo" value="${escapeHtml(this.config.youtubeVideo)}" placeholder="https://youtube.com/live/…" spellcheck="false" /></label>
        <label>${t('integrationYoutubePoll')} <input type="number" min="3" max="120" step="1" data-field="youtubePollSeconds" value="${this.config.youtubePollSeconds}" /></label>
        <p class="hint">${t('integrationYoutubeHint')}</p>
        <button data-youtube-connect>${t('integrationConnect')}</button>
      </section>
      <h4>${t('integrationRules')}</h4>
      <p class="hint">${t('integrationRulesHint')}</p>
      <div class="integration-rules" data-rule-list></div>
      <button class="secondary" data-add-rule>${t('integrationAddRule')}</button>
      <h4>${t('integrationTest')}</h4>
      <div class="integration-test">
        <select data-test-type>${eventTypes.map((type) => `<option value="${type}">${t(eventLabels[type])}</option>`).join('')}</select>
        <input type="number" min="0" step="1" value="100" data-test-amount title="${t('integrationTestAmount')}" />
        <input type="text" data-test-text placeholder="${t('integrationTestText')}" />
        <button data-simulate>${t('integrationSimulate')}</button>
      </div>
      <h4>${t('integrationActivity')}</h4>
      <ol class="integration-activity" data-activity></ol>
      <p class="hint">${t('integrationTokenNotice')}</p>`;
  }
}

function loadConfig(): IntegrationConfig {
  const fallback: IntegrationConfig = { twitchClientId: defaultTwitchClientId, twitchAuto: false, youtubeApiKey: '', youtubeVideo: '', youtubePollSeconds: 8, youtubeAuto: false, rules: structuredClone(defaultRules) };
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<IntegrationConfig> | null;
    return stored ? { ...fallback, ...stored, twitchClientId: stored.twitchClientId || defaultTwitchClientId, rules: Array.isArray(stored.rules) ? stored.rules : fallback.rules } : fallback;
  } catch { return fallback; }
}

function clamp(value: number, min: number, max: number, fallback: number): number { return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback; }
function escapeHtml(text: string): string { const element = document.createElement('span'); element.textContent = text; return element.innerHTML.replace(/"/g, '&quot;'); }
