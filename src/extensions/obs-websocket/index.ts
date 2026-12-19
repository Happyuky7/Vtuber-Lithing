import './obs-websocket.css';
import { keyTakenBy, keyTakenMessage, provideKeyUses } from '../../app/key-registry';
import { readSecret, secretLocation, writeSecret, type SecretLocation } from '../../app/secure-secrets';
import type { Translate, TranslationKey } from '../../locales';
import { pngExpressions, type PngExpression } from '../../pngtuber/sprite-set';
import { ObsConnection, type ObsStatus } from './connection';
import { hotkeyScene, OBS_DEFAULT_HOST, OBS_DEFAULT_PORT, reconnectTransition, sameScene, sceneTransition, type SceneRule } from './protocol';
import { OBS_STORAGE_KEY, obsConnectionSettings, obsRuleFields, storedObsConnection, type ObsAvatarKind, type ObsAvatarSettings, type ObsConnectionSettings } from './avatar-settings';
import { moduleButton, moduleHeading, moduleIconButton, moduleSummary, moduleSwitch } from '../module-ui';

export interface ObsWebSocketDeps {
  t: Translate;
  /** Expression names of the 3D avatar on screen (empty for a PNGTuber or no avatar). */
  expressions: () => string[];
  /** Turns a 3D expression on or off (no toggle: setting the state it has does nothing). */
  setExpression: (name: string, active: boolean) => void;
  /** Shows a PNGTuber emotion for a few seconds; ignored while no sprite is on screen. */
  pngReact: (emotion: string) => void;
  setStatus: (text: string, error?: boolean) => void;
  /** The avatar on stage: a 3D avatar's rules show its expressions, a PNGTuber's its emotions. */
  avatarKind: () => ObsAvatarKind;
  /** This avatar's scene rules, scene hotkeys and Stream mode scenes (kept in its profile). */
  avatarSettings: () => ObsAvatarSettings;
  saveAvatarSettings: (next: ObsAvatarSettings) => void;
}

const pngEmotionLabels: Record<PngExpression, TranslationKey> = { happy: 'pngExprHappy', angry: 'pngExprAngry', sad: 'pngExprSad', surprised: 'pngExprSurprised' };

/**
 * OBS WebSocket (experimental, 1.2.0): talks to the obs-websocket v5 server built into OBS 28+.
 * App → OBS: hotkeys and Stream mode put a chosen scene on program. OBS → app: while a chosen
 * scene is on program, a 3D expression stays on (and a PNGTuber shows an emotion).
 * Nothing connects until the user presses Connect; the module itself is off by default.
 */
export class ObsWebSocketModule {
  private readonly panel = document.createElement('details');
  /** App-wide: where OBS is. The rest of the setup belongs to the avatar (deps.avatarSettings). */
  private readonly connectionConfig = loadConnection();
  /** The avatar kind the panel was last drawn for. */
  private shownKind: ObsAvatarKind;
  private readonly connection: ObsConnection;
  private password = '';
  private passwordEdited = false;
  private scenes: string[] = [];
  private program: string | undefined;
  /** The program scene when the connection dropped: rules re-apply from OBS's program scene on reconnect. */
  private sceneBeforeDrop: string | undefined;
  /** 3D expressions this module turned on, released when their scene leaves program. */
  private readonly held = new Set<string>();
  /** Which list is waiting for a key: a hotkey row id. */
  private assigning?: number;
  private disposed = false;
  /** The stored password has been read (Connect before that waits for it: `loadPassword` connects). */
  private passwordReady = false;
  /** Takes the scene keys out of the shared key check (key-registry.ts). */
  private readonly unprovideKeys: () => void;

  constructor(private readonly deps: ObsWebSocketDeps) {
    this.shownKind = deps.avatarKind();
    this.connection = new ObsConnection({
      onStatus: (status) => this.showStatus(status),
      onScenes: (scenes, program) => {
        this.scenes = scenes;
        this.renderLists();
        if (program !== undefined && !sameScene(program, this.program)) this.programChanged(program);
      },
      onProgramScene: (scene) => this.programChanged(scene)
    });
    this.panel.className = 'integrations-panel obs-websocket-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = this.template();
    document.querySelector('.sidebar')?.append(this.panel);
    this.panel.addEventListener('click', (event) => this.onClick(event));
    this.panel.addEventListener('change', (event) => this.onChange(event));
    // The avatar (and so its expressions) may have changed while the panel was closed.
    this.panel.addEventListener('toggle', () => { if (this.panel.open) this.renderLists(); });
    window.addEventListener('keydown', this.captureKey, true);
    window.addEventListener('keydown', this.onKey);
    this.unprovideKeys = provideKeyUses('obs-websocket', () => this.avatar.hotkeys.map((hotkey) => ({ id: `obs:${hotkey.id}`, key: hotkey.key, name: `OBS: ${hotkey.scene || this.deps.t('obsSceneHotkeys')}` })));
    this.renderLists();
    this.showStatus(this.connection.status);
    void this.loadPassword();
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('keydown', this.captureKey, true);
    window.removeEventListener('keydown', this.onKey);
    this.unprovideKeys();
    this.connection.disconnect();
    this.releaseAll();
    this.panel.remove();
  }

  /** Stream mode was entered or left: switch OBS to the chosen scene, if any. */
  streamModeChanged(enabled: boolean): void {
    const scene = enabled ? this.avatar.streamEnterScene : this.avatar.streamLeaveScene;
    if (scene) void this.switchTo(scene);
  }

  /**
   * The avatar on stage changed (a 3D avatar loaded, a PNGTuber came on or left): the panel shows
   * the fields of that kind, and the scene on air holds what this avatar's rules ask for.
   */
  avatarChanged(): void {
    const kind = this.deps.avatarKind();
    const kindChanged = kind !== this.shownKind;
    this.shownKind = kind;
    // Expressions turned on for the previous avatar mean nothing on the new one.
    this.held.clear();
    if (kindChanged) this.panel.innerHTML = this.template();
    this.renderLists();
    this.showStatus(this.connection.status);
    if (kindChanged) {
      const input = this.panel.querySelector<HTMLInputElement>('[data-obs-field="password"]');
      if (input) input.value = this.password;
      this.showSecretLocation();
    }
    const program = this.panel.querySelector<HTMLElement>('[data-obs-program]');
    if (program && this.program !== undefined) program.textContent = this.program;
    this.reapplyRules();
  }

  private get avatar(): ObsAvatarSettings { return this.deps.avatarSettings(); }

  private async loadPassword(): Promise<void> {
    const stored = await readSecret('obs-websocket-password');
    if (this.disposed) return;
    if (!this.passwordEdited) {
      this.password = stored ?? '';
      const input = this.panel.querySelector<HTMLInputElement>('[data-obs-field="password"]');
      if (input) input.value = this.password;
    }
    this.showSecretLocation();
    this.passwordReady = true;
    if (this.connectionConfig.autoConnect) this.connect();
  }

  private connect(): void {
    // A Connect click waiting for the password must not open a socket on a module already gone.
    if (this.disposed) return;
    this.connection.connect(this.connectionConfig.host, this.connectionConfig.port, this.password);
  }

  private async switchTo(scene: string): Promise<void> {
    if (!this.connection.connected) { this.deps.setStatus(this.deps.t('obsNotConnected'), true); return; }
    if (!await this.connection.setProgramScene(scene)) this.deps.setStatus(this.deps.t('obsSwitchFailed').replace('{scene}', scene), true);
  }

  private programChanged(scene: string): void {
    const previous = this.program;
    this.program = scene;
    const reconnected = previous === undefined && this.sceneBeforeDrop !== undefined;
    const rules = this.avatar.rules;
    const change = reconnected ? reconnectTransition(rules, this.sceneBeforeDrop, scene) : sceneTransition(rules, previous, scene);
    this.sceneBeforeDrop = undefined;
    for (const name of change.release) {
      if (!this.held.delete(name)) continue;
      this.deps.setExpression(name, false);
    }
    const available = new Set(this.deps.expressions());
    for (const name of change.hold) {
      if (!available.has(name)) continue;
      this.held.add(name);
      this.deps.setExpression(name, true);
    }
    for (const emotion of change.pngEmotions) this.deps.pngReact(emotion);
    const current = this.panel.querySelector<HTMLElement>('[data-obs-program]');
    if (current) current.textContent = scene;
  }

  private releaseAll(): void {
    for (const name of this.held) this.deps.setExpression(name, false);
    this.held.clear();
  }

  private showSecretLocation(location?: SecretLocation): void {
    void (location ? Promise.resolve(location) : secretLocation()).then((where) => {
      const hint = this.panel.querySelector<HTMLElement>('[data-obs-secret-location]');
      if (hint) hint.textContent = this.deps.t(where === 'system' ? 'obsSecretsSystemStore' : 'obsSecretsLocal');
    });
  }

  private onClick(event: Event): void {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.hasAttribute('data-obs-connect')) {
      if (this.connection.status.state === 'connected' || this.connection.status.state === 'connecting' || (this.connection.status.state === 'failed' && this.connection.status.retryInSeconds !== undefined)) {
        this.connection.disconnect();
        this.releaseAll();
        this.program = undefined;
        this.sceneBeforeDrop = undefined;
        this.saveConnection({ autoConnect: false });
      } else {
        this.saveConnection({ autoConnect: true });
        // Before the password is read, loadPassword connects (autoConnect is on now): only one socket.
        if (this.passwordReady) this.connect();
      }
    }
    if (button.hasAttribute('data-obs-add-hotkey')) {
      this.save({ hotkeys: [...this.avatar.hotkeys, { id: nextId(this.avatar.hotkeys), key: '', scene: '' }] });
      this.renderLists();
    }
    if (button.hasAttribute('data-obs-add-rule')) {
      this.save({ rules: [...this.avatar.rules, { id: nextId(this.avatar.rules), enabled: true, scene: '', expression: '', pngEmotion: '' }] });
      this.renderLists();
    }
    if (button.dataset.obsRemoveHotkey) {
      this.save({ hotkeys: this.avatar.hotkeys.filter((hotkey) => hotkey.id !== Number(button.dataset.obsRemoveHotkey)) });
      this.renderLists();
    }
    if (button.dataset.obsRemoveRule) {
      const removed = this.avatar.rules.find((rule) => rule.id === Number(button.dataset.obsRemoveRule));
      this.save({ rules: this.avatar.rules.filter((rule) => rule !== removed) });
      if (removed) this.reapplyRules();
      this.renderLists();
    }
    if (button.dataset.obsAssign) {
      this.assigning = Number(button.dataset.obsAssign);
      this.renderLists();
    }
    if (button.dataset.obsTry) void this.switchTo(button.dataset.obsTry);
  }

  private onChange(event: Event): void {
    const input = event.target as HTMLInputElement | HTMLSelectElement;
    const field = input.dataset.obsField;
    if (field === 'host') this.saveConnection({ host: input.value.trim() || OBS_DEFAULT_HOST });
    if (field === 'port') {
      const port = Math.round(Number(input.value));
      this.saveConnection({ port: port > 0 && port < 65536 ? port : OBS_DEFAULT_PORT });
      input.value = String(this.connectionConfig.port);
    }
    if (field === 'password') {
      this.passwordEdited = true;
      this.password = input.value;
      void writeSecret('obs-websocket-password', this.password).then((where) => this.showSecretLocation(where));
    }
    if (field === 'streamEnterScene' || field === 'streamLeaveScene') this.save({ [field]: input.value });
    const row = input.closest<HTMLElement>('[data-obs-hotkey]');
    if (row && input.dataset.obsHotkeyField === 'scene') {
      this.save({ hotkeys: this.avatar.hotkeys.map((hotkey) => hotkey.id === Number(row.dataset.obsHotkey) ? { ...hotkey, scene: input.value } : hotkey) });
      this.renderLists();
    }
    const ruleRow = input.closest<HTMLElement>('[data-obs-rule]');
    const ruleField = input.dataset.obsRuleField as keyof SceneRule | undefined;
    if (ruleRow && ruleField) {
      const value = ruleField === 'enabled' ? (input as HTMLInputElement).checked : input.value;
      this.save({ rules: this.avatar.rules.map((rule) => rule.id === Number(ruleRow.dataset.obsRule) ? { ...rule, [ruleField]: value } : rule) });
      this.reapplyRules();
    }
  }

  /** After a rule edit: the scene on air holds exactly what its rules now ask for. */
  private reapplyRules(): void {
    const wanted = sceneTransition(this.avatar.rules, undefined, this.program).hold;
    for (const name of [...this.held]) {
      if (wanted.includes(name)) continue;
      this.held.delete(name);
      this.deps.setExpression(name, false);
    }
    const available = new Set(this.deps.expressions());
    for (const name of wanted) {
      if (this.held.has(name) || !available.has(name)) continue;
      this.held.add(name);
      this.deps.setExpression(name, true);
    }
  }

  // Capture phase, ahead of the app's own keys, only while a key is being assigned.
  private readonly captureKey = (event: KeyboardEvent): void => {
    if (this.assigning === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = this.assigning;
    this.assigning = undefined;
    const clear = event.key === 'Escape' || event.key === 'Delete' || event.key === 'Backspace';
    const key = clear ? '' : normalizeKey(event.key);
    const owner = keyTakenBy(key, `obs:${id}`);
    if (owner) this.deps.setStatus(keyTakenMessage(this.deps.t, owner), true);
    else this.save({ hotkeys: this.avatar.hotkeys.map((hotkey) => hotkey.id === id ? { ...hotkey, key } : hotkey) });
    this.renderLists();
  };

  // Bubble phase, like the expression keys: typing in a field never switches a scene.
  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.target as HTMLElement | null)?.closest('input, select, textarea, [contenteditable="true"]')) return;
    const scene = hotkeyScene(this.avatar.hotkeys, normalizeKey(event.key));
    if (!scene) return;
    event.preventDefault();
    void this.switchTo(scene);
  };

  /** This avatar's setup (its profile is saved with it). */
  private save(patch: Partial<ObsAvatarSettings>): void {
    this.deps.saveAvatarSettings({ ...this.avatar, ...patch });
  }

  private saveConnection(patch: Partial<ObsConnectionSettings>): void {
    Object.assign(this.connectionConfig, patch);
    try { localStorage.setItem(OBS_STORAGE_KEY, storedObsConnection(localStorage.getItem(OBS_STORAGE_KEY), this.connectionConfig)); } catch { /* storage full: kept for this session */ }
  }

  private showStatus(status: ObsStatus): void {
    // Lost (OBS closed, network gone, Disconnect): what the scene rules turned on is released,
    // and the program scene is asked again on reconnect (onScenes), so the rules re-apply.
    if (status.state !== 'connected' && this.program !== undefined) {
      this.sceneBeforeDrop = this.program;
      this.program = undefined;
      this.releaseAll();
    }
    const t = this.deps.t;
    const state = this.panel.querySelector<HTMLElement>('[data-obs-state]');
    const button = this.panel.querySelector<HTMLButtonElement>('[data-obs-connect]');
    if (!state || !button) return;
    const failure: Record<string, TranslationKey> = { unreachable: 'obsStateUnreachable', 'wrong-password': 'obsStateWrongPassword', 'password-needed': 'obsStatePasswordNeeded', unsupported: 'obsStateUnsupported', closed: 'obsStateLost' };
    state.className = `integration-state ${status.state === 'failed' ? 'error' : status.state === 'off' ? '' : status.state}`;
    state.textContent = status.state === 'connected' ? `${t('obsStateConnected')}${status.version ? ` · v${status.version}` : ''}`
      : status.state === 'connecting' ? t('obsStateConnecting')
      : status.state === 'failed' ? `${t(failure[status.failure])}${status.retryInSeconds !== undefined ? ` · ${t('obsRetryIn').replace('{n}', String(status.retryInSeconds))}` : ''}`
      : t('obsStateOff');
    const active = status.state === 'connected' || status.state === 'connecting' || (status.state === 'failed' && status.retryInSeconds !== undefined);
    button.textContent = t(active ? 'integrationDisconnect' : 'integrationConnect');
    // Re-rendering closes an open drop-down, so only when there is something to clear.
    if (status.state !== 'connected' && this.scenes.length) {
      this.scenes = [];
      this.renderLists();
    }
    const program = this.panel.querySelector<HTMLElement>('[data-obs-program]');
    if (program && status.state !== 'connected') program.textContent = '—';
  }

  private renderLists(): void {
    const t = this.deps.t;
    const option = (value: string, label: string, selected: boolean) => `<option value="${escapeHtml(value)}" ${selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    const sceneOptions = (selected: string, empty: string) => {
      const names = selected && !this.scenes.includes(selected) ? [...this.scenes, selected] : this.scenes;
      return option('', empty, !selected) + names.map((name) => option(name, this.scenes.includes(name) ? name : `${name} ${t('obsSceneMissing')}`, name === selected)).join('');
    };
    const avatar = this.avatar;
    const hotkeys = this.panel.querySelector<HTMLElement>('[data-obs-hotkeys]');
    if (hotkeys) {
      hotkeys.innerHTML = avatar.hotkeys.length ? avatar.hotkeys.map((hotkey) => `<div class="obs-hotkey-row" data-obs-hotkey="${hotkey.id}">
        <button class="hotkey ${this.assigning === hotkey.id ? 'listening' : ''}" data-obs-assign="${hotkey.id}" title="${escapeHtml(t('assignKeyTitle'))}">${escapeHtml(hotkey.key || t('unassignedKey'))}</button>
        <select data-obs-hotkey-field="scene" aria-label="${escapeHtml(t('obsScene'))}">${sceneOptions(hotkey.scene, t('obsChooseScene'))}</select>
        ${moduleIconButton('play', t('obsTryScene'), `data-obs-try="${escapeHtml(hotkey.scene)}" ${hotkey.scene ? '' : 'disabled'}`)}
        ${moduleIconButton('trash', t('delete'), `data-obs-remove-hotkey="${hotkey.id}"`, 'danger')}</div>`).join('') : `<p class="empty-state">${t('obsNoHotkeys')}</p>`;
    }
    const enter = this.panel.querySelector<HTMLSelectElement>('[data-obs-field="streamEnterScene"]');
    if (enter) enter.innerHTML = sceneOptions(avatar.streamEnterScene, t('obsNoScene'));
    const leave = this.panel.querySelector<HTMLSelectElement>('[data-obs-field="streamLeaveScene"]');
    if (leave) leave.innerHTML = sceneOptions(avatar.streamLeaveScene, t('obsNoScene'));
    const rules = this.panel.querySelector<HTMLElement>('[data-obs-rules]');
    if (rules) {
      const expressions = this.deps.expressions().filter((name) => name !== 'neutral');
      const expressionOptions = (selected: string) => {
        const names = selected && !expressions.includes(selected) ? [...expressions, selected] : expressions;
        return option('', t('obsNone'), !selected) + names.map((name) => option(name, expressionLabel(name), name === selected)).join('');
      };
      const fields = obsRuleFields(this.shownKind);
      rules.innerHTML = avatar.rules.length ? avatar.rules.map((rule) => `<div class="integration-rule" data-obs-rule="${rule.id}">
        <div class="integration-rule-head obs-rule-head">${moduleSwitch(t('active'), rule.enabled, 'data-obs-rule-field="enabled"')}
          <select data-obs-rule-field="scene" title="${escapeHtml(t('obsScene'))}" aria-label="${escapeHtml(t('obsScene'))}">${sceneOptions(rule.scene, t('obsChooseScene'))}</select>
          ${moduleIconButton('trash', t('delete'), `data-obs-remove-rule="${rule.id}"`, 'danger')}</div>
        <div class="integration-rule-grid">
          ${fields.expression ? `<label>${t('obsExpression')} <select data-obs-rule-field="expression">${expressionOptions(rule.expression)}</select></label>` : ''}
          ${fields.pngEmotion ? `<label>${t('obsPngEmotion')} <select data-obs-rule-field="pngEmotion">${option('', t('obsNone'), !rule.pngEmotion)}${pngExpressions.map((emotion) => option(emotion, t(pngEmotionLabels[emotion]), emotion === rule.pngEmotion)).join('')}</select></label>` : ''}
        </div></div>`).join('') : `<p class="empty-state">${t('obsNoRules')}</p>`;
    }
    const empty = this.panel.querySelector<HTMLElement>('[data-obs-no-scenes]');
    if (empty) empty.hidden = this.scenes.length > 0;
  }

  private template(): string {
    const t = this.deps.t;
    const config = this.connectionConfig;
    const kind = this.shownKind;
    return `${moduleSummary('OBS WebSocket', 'OBS 28+')}
      <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('obsExperimentalHint')}</span></div>
      <p class="hint">${t('obsInfo')}</p>
      <section class="integration-platform">
        <h4>OBS <span data-obs-state></span></h4>
        <label>${t('obsHost')} <input type="text" data-obs-field="host" value="${escapeHtml(config.host)}" spellcheck="false" autocomplete="off" /></label>
        <p class="hint">${t('obsHostHint')}</p>
        <div class="obs-connection-grid">
          <label>${t('obsPort')} <input type="number" min="1" max="65535" step="1" data-obs-field="port" value="${config.port}" /></label>
          <label>${t('obsPassword')} <input type="password" data-obs-field="password" value="" spellcheck="false" autocomplete="off" /></label>
        </div>
        <div class="integration-actions"><button type="button" class="primary" data-obs-connect>${t('integrationConnect')}</button></div>
        <p class="hint">${t('obsProgramScene')}: <strong data-obs-program>—</strong></p>
        <p class="hint" data-obs-secret-location></p>
      </section>
      <p class="hint" data-obs-no-scenes>${t('obsConnectFirst')}</p>
      <p class="hint" data-obs-per-avatar>${t('obsPerAvatarHint')}</p>
      ${moduleHeading(t('obsSceneHotkeys'))}
      <p class="hint">${t('obsSceneHotkeysHint')}</p>
      <div class="obs-hotkeys" data-obs-hotkeys></div>
      ${moduleButton('plus', t('obsAddHotkey'), 'data-obs-add-hotkey')}
      ${moduleHeading(t('obsStreamMode'))}
      <div class="integration-rule-grid">
        <label>${t('obsStreamEnter')} <select data-obs-field="streamEnterScene"></select></label>
        <label>${t('obsStreamLeave')} <select data-obs-field="streamLeaveScene"></select></label>
      </div>
      ${moduleHeading(t(kind === 'png' ? 'obsSceneRulesPng' : 'obsSceneRules'))}
      <p class="hint">${t(kind === 'vrm' ? 'obsSceneRulesHint3d' : kind === 'png' ? 'obsSceneRulesHintPng' : 'obsSceneRulesHint')}</p>
      <div class="integration-rules" data-obs-rules></div>
      ${moduleButton('plus', t('obsAddRule'), 'data-obs-add-rule')}`;
  }
}

function loadConnection(): ObsConnectionSettings {
  try { return obsConnectionSettings(localStorage.getItem(OBS_STORAGE_KEY)); }
  catch { return obsConnectionSettings(undefined); }
}

function nextId(items: ReadonlyArray<{ id: number }>): number { return Math.max(0, ...items.map((item) => item.id)) + 1; }
function normalizeKey(key: string): string { return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key; }
function expressionLabel(name: string): string { return name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '); }
function escapeHtml(text: string): string { const element = document.createElement('span'); element.textContent = text; return element.innerHTML.replace(/"/g, '&quot;'); }
