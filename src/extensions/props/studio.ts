/**
 * Hand Props: an official module that lets the avatar hold a prop (a water
 * bottle, a can, a cup, a mug, a glass, a boba tea or a picture card, or an
 * imported .glb) and drink from it.
 *
 * Its own editor rather than more of the Accessory Studio: an accessory is a
 * free-standing object with a transform, while a prop is a parametric model
 * with a label image, a grip and a per-frame animation (arm IK, fingers,
 * drinking), so it gets its own data and runtime. The editor reuses the
 * Accessory Studio's workspace layout and styles (toolbar, list, dock).
 */
import * as THREE from 'three';
import type { AvatarController } from '../../app/avatar-controller';
import type { HandPose } from '../../app/face-tracker';
import type { HandGesture } from '../../app/hand-pose';
import type { AvatarRenderer } from '../../app/renderer';
import type { GestureBinding } from '../../app/settings';
import type { VrmLoader } from '../../app/vrm-loader';
import { createGesturePicker, gestureTriggerHtml, type GesturePicker } from '../../app/gesture-picker';
import type { Translate, TranslationKey } from '../../locales';
import { isMobile } from '../../android/platform';
import { keyTakenBy, keyTakenMessage, provideKeyUses } from '../../app/key-registry';
import { deletePropAssets, loadPropImage, pickPropImage, pickPropModel } from './assets';
import { buildProp, type BuiltProp } from './builder';
import { createProp, drinkTilt, propsKeyUses, PROP_TEMPLATES, referencedAssets, resetPropShape, type PropDefinition, type PropTemplate, type PropsSettings } from './model';
import { PropHolder } from './runtime';
import { moduleButton, moduleSummary } from '../module-ui';

export interface HandPropsDeps {
  renderer: AvatarRenderer;
  loader: VrmLoader;
  controller: AvatarController;
  t: Translate;
  settings: PropsSettings;
  onChange: (settings: PropsSettings) => void;
  setStatus: (message: string, error?: boolean) => void;
  /** Asset ids every saved profile still uses, so deleting a prop never removes another profile's image. */
  assetsInUse: () => Set<string>;
}

type Tab = 'shape' | 'look' | 'label' | 'grip' | 'use';
type Field = { path: string; label: TranslationKey; min: number; max: number; step: number; unit?: 'cm' | 'deg' | '%' | 'x' | 's' };

const TEMPLATE_LABELS: Record<PropTemplate, TranslationKey> = {
  bottle: 'propsTemplateBottle', can: 'propsTemplateCan', cup: 'propsTemplateCup', mug: 'propsTemplateMug',
  glass: 'propsTemplateGlass', boba: 'propsTemplateBoba', card: 'propsTemplateCard', model: 'propsTemplateModel'
};
const TEMPLATE_ICONS: Record<PropTemplate, string> = {
  bottle: '<path d="M10 3h4v3l2 3v12H8V9l2-3z"/>', can: '<rect x="7" y="4" width="10" height="16" rx="2"/>',
  cup: '<path d="M6 6h12l-2 15H8z"/><path d="M5 6h14"/>', mug: '<path d="M5 6h11v13H5z"/><path d="M16 9h2a2 2 0 0 1 0 6h-2"/>',
  glass: '<path d="M7 4h10l-1 16H8z"/><path d="M8 11h8"/>', boba: '<path d="M7 8h10l-1.5 13h-7z"/><path d="M13 8l2-6"/><circle cx="10" cy="18" r=".8"/><circle cx="13" cy="18.5" r=".8"/>',
  card: '<rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M8 15l3-3 2 2 2-3 1 4"/>', model: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'
};
const ACCENT_LABELS: Partial<Record<PropTemplate, TranslationKey>> = { bottle: 'propsCapColor', can: 'propsLidColor', cup: 'propsLidColor', mug: 'propsHandleColor', boba: 'propsStrawColor' };

/** Shape fields of each template; paths are in the definition. */
function shapeFields(template: PropTemplate): Field[] {
  const height: Field = { path: 'dimensions.height', label: 'propsHeight', min: 0.03, max: 0.5, step: 0.001, unit: 'cm' };
  const radius: Field = { path: 'dimensions.radius', label: 'propsRadius', min: 0.008, max: 0.12, step: 0.0005, unit: 'cm' };
  const top: Field = { path: 'dimensions.topRadius', label: 'propsTopRadius', min: 0.008, max: 0.12, step: 0.0005, unit: 'cm' };
  switch (template) {
    case 'bottle': return [height, radius,
      { path: 'dimensions.shoulderHeight', label: 'propsShoulderHeight', min: 0, max: 0.12, step: 0.001, unit: 'cm' },
      { path: 'dimensions.neckRadius', label: 'propsNeckRadius', min: 0.005, max: 0.06, step: 0.0005, unit: 'cm' },
      { path: 'dimensions.neckHeight', label: 'propsNeckHeight', min: 0, max: 0.1, step: 0.001, unit: 'cm' },
      { path: 'dimensions.capHeight', label: 'propsCapHeight', min: 0, max: 0.06, step: 0.001, unit: 'cm' }];
    case 'can': return [height, radius, top, { path: 'dimensions.shoulderHeight', label: 'propsShoulderHeight', min: 0, max: 0.04, step: 0.001, unit: 'cm' }];
    case 'cup': return [height, { ...radius, label: 'propsBottomRadius' }, top, { path: 'dimensions.capHeight', label: 'propsLidHeight', min: 0, max: 0.04, step: 0.001, unit: 'cm' }];
    case 'mug': return [height, radius];
    case 'glass': return [height, { ...radius, label: 'propsBottomRadius' }, top];
    case 'boba': return [height, { ...radius, label: 'propsBottomRadius' }, top,
      { path: 'dimensions.neckRadius', label: 'propsStrawRadius', min: 0.002, max: 0.012, step: 0.0002, unit: 'cm' },
      { path: 'dimensions.neckHeight', label: 'propsStrawLength', min: 0.01, max: 0.15, step: 0.001, unit: 'cm' }];
    case 'card': return [height, { path: 'dimensions.topRadius', label: 'propsCardWidth', min: 0.03, max: 0.5, step: 0.001, unit: 'cm' },
      { path: 'dimensions.radius', label: 'propsThickness', min: 0.0005, max: 0.02, step: 0.0005, unit: 'cm' }];
    case 'model': return [height];
  }
}

export class HandProps {
  private readonly holder: PropHolder;
  private props: PropsSettings;
  private readonly panel: HTMLDetailsElement;
  private readonly workspace: HTMLElement;
  private readonly picker: GesturePicker;
  private readonly panelPicker: GesturePicker;
  private editing = false;
  private tab: Tab = 'shape';
  private savedCamera?: { position: THREE.Vector3; quaternion: THREE.Quaternion; fov: number };
  private rebuildTimer = 0;
  private pendingHotkey?: 'toggleHotkey' | 'drinkHotkey';
  private gestureWasHeld = false;
  private gestureCooldown = 0;
  private preview?: Preview;
  private readonly keyHandler = (event: KeyboardEvent) => this.handleKey(event);
  /** Takes B / N (or the keys chosen) out of the shared key check (key-registry.ts). */
  private readonly unprovideKeys: () => void;

  constructor(private readonly deps: HandPropsDeps) {
    const { t } = deps;
    this.props = structuredClone(deps.settings);
    this.holder = new PropHolder(deps.controller);
    // The liquid's level surface is a clipping plane.
    deps.renderer.renderer.localClippingEnabled = true;

    this.panel = document.createElement('details');
    this.panel.className = 'accessory-panel props-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.open = true;
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    document.querySelector('.sidebar')?.append(this.panel);

    this.workspace = document.createElement('section');
    this.workspace.className = 'props-studio hidden';
    this.workspace.innerHTML = `
      <div class="scene-toolbar props-toolbar"><strong>${t('propsStudioTitle')}</strong>
        <button data-props-hold></button><button data-props-drink>${t('propsDrink')}</button>
        <button data-props-close title="${t('close')}" aria-label="${t('close')}">×</button></div>
      <aside class="scene-hierarchy props-list"><header><strong>${t('propsList')}</strong><span data-props-count>0</span></header>
        <div class="props-templates">${PROP_TEMPLATES.map((template) => `<button data-props-add="${template}" title="${t(TEMPLATE_LABELS[template])}">${icon(template)}<span>${t(TEMPLATE_LABELS[template])}</span></button>`).join('')}</div>
        <div data-props-items></div>
        <div class="props-preview"><canvas data-props-preview></canvas><small>${t('propsPreviewHint')}</small></div></aside>
      <aside class="transform-dock props-dock">
        <div data-props-empty class="expr-empty">${t('propsEmpty')}</div>
        <div data-props-editor hidden>
          <label class="props-name">${t('name')} <input class="text-input" data-props-name type="text" maxlength="40" /></label>
          <nav class="expr-tabs props-tabs">${(['shape', 'look', 'label', 'grip', 'use'] as const).map((tab) => `<button data-props-tab="${tab}">${t(tabLabel(tab))}</button>`).join('')}</nav>
          <div class="props-fields" data-props-fields></div>
        </div>
      </aside>`;
    document.querySelector('.stage')?.append(this.workspace);

    this.workspace.addEventListener('click', (event) => this.handleClick(event));
    this.workspace.addEventListener('input', (event) => this.handleInput(event, false));
    this.workspace.addEventListener('change', (event) => this.handleInput(event, true));
    this.panel.addEventListener('click', (event) => this.handleClick(event));
    this.panel.addEventListener('change', (event) => this.handleInput(event, true));
    const readGesture = () => this.props.gesture;
    const writeGesture = (_: string, binding: GestureBinding | undefined) => {
      if (binding) this.props.gesture = binding; else delete this.props.gesture;
      this.persist();
      this.renderPanel();
      if (this.editing && this.tab === 'use') this.renderFields();
    };
    this.picker = createGesturePicker(this.workspace, t, readGesture, writeGesture);
    this.panelPicker = createGesturePicker(this.panel, t, readGesture, writeGesture);
    // Capture phase: a hotkey being recorded must not also reach the app's own shortcuts.
    window.addEventListener('keydown', this.keyHandler, true);
    this.unprovideKeys = provideKeyUses('hand-props', () => propsKeyUses(this.props, { module: t('propsModuleName'), hold: t('propsHotkeyHold'), drink: t('propsHotkeyDrink') }));
    this.renderPanel();
    this.syncHolder();
  }

  private get t(): Translate { return this.deps.t; }
  private get active(): PropDefinition | undefined { return this.props.items.find((item) => item.id === this.props.activeId); }
  get isEditing(): boolean { return this.editing; }

  /** A different profile's settings (new avatar, imported file). */
  setSettings(settings: PropsSettings): void {
    this.props = structuredClone(settings);
    this.renderPanel();
    if (this.editing) this.renderEditor();
    this.syncHolder();
  }

  beforeAvatarLoad(): void { this.close(); this.holder.onAvatarChanged(); }
  onAvatarLoaded(): void { this.holder.onAvatarChanged(); this.syncHolder(); }

  /** One frame: after the hands are posed, before the VRM updates. */
  update(hands: readonly HandPose[], handsActive: boolean, restArmAngle: number, delta: number): void {
    const vrm = this.deps.loader.vrm;
    if (!vrm) return;
    if (handsActive) this.updateGesture(hands, delta);
    this.holder.update({ vrm, hands, handsActive, restArmAngle, delta }, this.props);
    if (this.editing) this.preview?.render(delta, this.active?.liquid.enabled ? this.holder.fillLevel : 0);
    this.syncButtons();
  }

  /** Shows or hides the active prop in the hand (button, hotkey). */
  toggleHolding(force?: boolean): void {
    if (!this.active) { this.deps.setStatus(this.t('propsNoProp'), true); return; }
    this.props.holding = force ?? !this.props.holding;
    this.holder.setShown(this.props.holding);
    this.persist();
    this.syncButtons();
  }

  drink(): void {
    const active = this.active;
    if (!active) { this.deps.setStatus(this.t('propsNoProp'), true); return; }
    if (!drinkTilt(active.template)) { this.deps.setStatus(this.t('propsCannotDrink'), true); return; }
    if (!this.props.holding) this.toggleHolding(true);
    this.holder.drink();
  }

  open(): void {
    if (this.editing) return;
    if (!this.deps.loader.vrm) { this.deps.setStatus(this.t('propsNoAvatar'), true); return; }
    this.editing = true;
    this.workspace.classList.remove('hidden');
    document.body.classList.add('props-studio-open');
    if (this.active && !this.props.holding) this.toggleHolding(true);
    this.preview ??= new Preview(this.workspace.querySelector<HTMLCanvasElement>('[data-props-preview]')!);
    this.preview.setDefinition(this.active);
    this.frameCamera();
    this.renderEditor();
    window.dispatchEvent(new Event('resize'));
  }

  close(): void {
    if (!this.editing) return;
    this.editing = false;
    this.pendingHotkey = undefined;
    this.picker.close();
    this.workspace.classList.add('hidden');
    document.body.classList.remove('props-studio-open');
    this.restoreCamera();
    this.preview?.dispose();
    this.preview = undefined;
    window.dispatchEvent(new Event('resize'));
  }

  dispose(): void {
    this.close();
    window.clearTimeout(this.rebuildTimer);
    window.removeEventListener('keydown', this.keyHandler, true);
    this.unprovideKeys();
    this.picker.dispose();
    this.panelPicker.dispose();
    this.holder.dispose();
    this.panel.remove();
    this.workspace.remove();
  }

  private syncHolder(): void {
    void this.holder.setDefinition(this.active);
    this.holder.setSide(this.props.hand);
    this.holder.setShown(this.props.holding);
  }

  private persist(): void { this.deps.onChange(structuredClone(this.props)); }

  /** Rebuilds the prop (avatar and preview) shortly after the last edit. */
  private scheduleRebuild(): void {
    window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => {
      void this.holder.setDefinition(this.active);
      this.preview?.setDefinition(this.active);
    }, 60);
  }

  private updateGesture(hands: readonly HandPose[], delta: number): void {
    const binding = this.props.gesture;
    this.gestureCooldown = Math.max(0, this.gestureCooldown - delta);
    if (!binding || !this.active) { this.gestureWasHeld = false; return; }
    let left: HandGesture = 'none';
    let right: HandGesture = 'none';
    for (const hand of hands) {
      if (hand.userHand === 'left') left = hand.gesture;
      else right = hand.gesture;
    }
    const held = gestureHeld(binding, left, right);
    if (held === this.gestureWasHeld) return;
    this.gestureWasHeld = held;
    if (this.props.gestureMode === 'hold') this.holder.setShown(held || this.props.holding);
    else if (held && this.gestureCooldown <= 0) {
      this.gestureCooldown = 0.6;
      this.toggleHolding();
    }
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.pendingHotkey) {
      event.preventDefault();
      event.stopPropagation();
      const field = this.pendingHotkey;
      this.pendingHotkey = undefined;
      if (event.key !== 'Escape') {
        const key = event.key === 'Backspace' || event.key === 'Delete' ? '' : normalizeHotkey(event.key);
        // A key something else already uses is refused (key-registry.ts); the old key stays.
        const owner = keyTakenBy(key, `props:${field}`);
        if (owner) this.deps.setStatus(keyTakenMessage(this.t, owner), true);
        else this.props[field] = key;
      }
      this.persist();
      this.renderFields();
      this.renderPanel();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.matches('input, select, textarea') || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (this.editing && event.key === 'Escape') { this.close(); return; }
    // The Accessory Studio uses single letters for its tools while it is open.
    if (document.body.classList.contains('accessory-editing')) return;
    const pressed = normalizeHotkey(event.key);
    if (this.props.toggleHotkey && pressed === this.props.toggleHotkey) this.toggleHolding();
    else if (this.props.drinkHotkey && pressed === this.props.drinkHotkey) this.drink();
  }

  private handleClick(event: Event): void {
    const target = event.target as HTMLElement;
    const button = target.closest<HTMLElement>('button');
    if (!button) return;
    if (button.matches('[data-props-hold]')) this.toggleHolding();
    else if (button.matches('[data-props-drink]')) this.drink();
    else if (button.matches('[data-props-open]')) this.open();
    else if (button.matches('[data-props-close]')) this.close();
    else if (button.dataset.propsAdd) this.addProp(button.dataset.propsAdd as PropTemplate);
    else if (button.dataset.propsSelect) this.select(button.dataset.propsSelect);
    else if (button.dataset.propsDuplicate) this.duplicate(button.dataset.propsDuplicate);
    else if (button.dataset.propsDelete) void this.remove(button.dataset.propsDelete);
    else if (button.dataset.propsTab) { this.tab = button.dataset.propsTab as Tab; this.renderEditor(); }
    else if (button.dataset.propsHand) this.setHand(button.dataset.propsHand === 'left' ? 'left' : 'right');
    else if (button.matches('[data-props-image]')) void this.chooseImage();
    else if (button.matches('[data-props-image-clear]')) this.editActive((prop) => { prop.label.imageId = ''; }, true);
    else if (button.matches('[data-props-model]')) void this.chooseModel();
    else if (button.matches('[data-props-reset-shape]')) this.editActive((prop) => Object.assign(prop, resetPropShape(prop, prop.template)), true);
    else if (button.matches('[data-props-reset-grip]')) this.editActive((prop) => { prop.grip = { ...createProp(prop.template, '').grip }; }, true);
    else if (button.matches('[data-props-refill]')) this.holder.refill();
    else if (button.dataset.propsHotkey) {
      this.pendingHotkey = button.dataset.propsHotkey as 'toggleHotkey' | 'drinkHotkey';
      button.querySelector('kbd')!.textContent = '…';
    }
  }

  private handleInput(event: Event, committed: boolean): void {
    const input = event.target as HTMLInputElement | HTMLSelectElement;
    if (input.matches('[data-props-active]')) { if (committed) this.select(input.value); return; }
    if (input.matches('[data-props-name]')) {
      if (!committed) return;
      this.editActive((prop) => { prop.name = input.value.trim().slice(0, 40) || prop.name; }, false);
      this.renderList();
      this.renderPanel();
      return;
    }
    const setting = input.dataset.propsSetting as keyof PropsSettings | undefined;
    if (setting) {
      const value = readInput(input);
      if (setting === 'mouthOffset') {
        const index = Number(input.dataset.index);
        this.props.mouthOffset[index] = Number(value) / 100;
      } else (this.props as unknown as Record<string, unknown>)[setting] = value;
      showOutput(input);
      if (committed) this.persist();
      return;
    }
    const path = input.dataset.propsField;
    if (!path) return;
    const prop = this.active;
    if (!prop) return;
    let value = readInput(input);
    if (typeof value === 'number' && input.dataset.unit === 'cm') value /= 100;
    if (path === 'template') {
      Object.assign(prop, resetPropShape(prop, value as PropTemplate));
      this.renderEditor();
      this.renderList();
    } else setPath(prop, path, value);
    showOutput(input);
    // Changing the label mode or switching parts on shows other fields.
    if (committed && (path === 'label.mode' || path.endsWith('.enabled') || path === 'label.transparentBackground')) this.renderFields();
    this.scheduleRebuild();
    if (committed) this.persist();
  }

  /** Edits the active prop, then rebuilds and saves it. */
  private editActive(edit: (prop: PropDefinition) => void, rerender: boolean): void {
    const prop = this.active;
    if (!prop) return;
    edit(prop);
    this.scheduleRebuild();
    this.persist();
    if (rerender) this.renderEditor();
  }

  private addProp(template: PropTemplate): void {
    if (template === 'model') { void this.chooseModel(true); return; }
    const count = this.props.items.filter((item) => item.template === template).length;
    const prop = createProp(template, `${this.t(TEMPLATE_LABELS[template])}${count ? ` ${count + 1}` : ''}`);
    this.props.items.push(prop);
    this.select(prop.id);
  }

  private select(id: string): void {
    if (!this.props.items.some((item) => item.id === id)) return;
    this.props.activeId = id;
    this.holder.stopDrinking();
    void this.holder.setDefinition(this.active);
    this.preview?.setDefinition(this.active);
    if (this.editing && !this.props.holding) this.toggleHolding(true);
    this.persist();
    this.renderPanel();
    if (this.editing) this.renderEditor();
  }

  private duplicate(id: string): void {
    const source = this.props.items.find((item) => item.id === id);
    if (!source) return;
    const copy = structuredClone(source);
    copy.id = crypto.randomUUID();
    copy.name = `${source.name} 2`.slice(0, 40);
    this.props.items.push(copy);
    this.select(copy.id);
  }

  private async remove(id: string): Promise<void> {
    const prop = this.props.items.find((item) => item.id === id);
    if (!prop || !window.confirm(`${this.t('propsDeleteConfirm')}\n${prop.name}`)) return;
    this.props.items = this.props.items.filter((item) => item.id !== id);
    if (this.props.activeId === id) {
      this.props.activeId = this.props.items[0]?.id ?? '';
      if (!this.props.activeId) this.props.holding = false;
    }
    this.syncHolder();
    this.preview?.setDefinition(this.active);
    this.persist();
    this.renderPanel();
    this.renderEditor();
    await this.collectAssets([prop.label.imageId, prop.modelId]);
  }

  /** Deletes stored images and models nothing refers to any more. */
  private async collectAssets(candidates: string[]): Promise<void> {
    const used = this.deps.assetsInUse();
    for (const id of referencedAssets(this.props)) used.add(id);
    await deletePropAssets(candidates.filter((id) => id && !used.has(id)));
  }

  private setHand(side: 'left' | 'right'): void {
    this.props.hand = side;
    this.holder.setSide(side);
    this.persist();
    this.renderPanel();
    if (this.editing) { this.renderFields(); this.frameCamera(); }
  }

  private async chooseImage(): Promise<void> {
    const prop = this.active;
    if (!prop) return;
    try {
      const id = await pickPropImage(this.t('propsImageFile'));
      if (!id) return;
      const previous = prop.label.imageId;
      prop.label.imageId = id;
      prop.label.enabled = true;
      this.scheduleRebuild();
      this.persist();
      this.renderFields();
      if (previous) await this.collectAssets([previous]);
    } catch (error) { this.deps.setStatus(`${this.t('propsImageError')}: ${error instanceof Error ? error.message : String(error)}`, true); }
  }

  private async chooseModel(create = false): Promise<void> {
    try {
      const id = await pickPropModel(this.t('propsModelFile'));
      if (!id) return;
      if (create || this.active?.template !== 'model') {
        const prop = createProp('model', this.t('propsTemplateModel'));
        prop.modelId = id;
        this.props.items.push(prop);
        this.select(prop.id);
        return;
      }
      const previous = this.active.modelId;
      this.editActive((prop) => { prop.modelId = id; }, true);
      if (previous) await this.collectAssets([previous]);
    } catch (error) { this.deps.setStatus(`${this.t('propsModelError')}: ${error instanceof Error ? error.message : String(error)}`, true); }
  }

  private syncButtons(): void {
    const shown = this.holder.isShown;
    const drinking = this.holder.isDrinking;
    for (const root of [this.panel, this.workspace]) {
      root.querySelectorAll<HTMLButtonElement>('[data-props-hold]').forEach((button) => {
        const text = shown ? this.t('propsPutAway') : this.t('propsHold');
        if (button.textContent !== text) button.textContent = text;
        button.classList.toggle('active', shown);
        button.disabled = !this.active;
      });
      root.querySelectorAll<HTMLButtonElement>('[data-props-drink]').forEach((button) => {
        button.classList.toggle('active', drinking);
        button.disabled = !this.active || !drinkTilt(this.active.template);
      });
    }
  }

  private renderPanel(): void {
    const t = this.t;
    const items = this.props.items;
    this.panel.innerHTML = `
      ${moduleSummary(t('propsModuleName'), t('official'))}
      <p class="hint">${t(isMobile() ? 'propsInfoMobile' : 'propsInfo')}</p>
      ${items.length ? `<label>${t('propsActive')} <select data-props-active>${items.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === this.props.activeId ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}</select></label>
      <div class="props-hand-switch module-segmented" role="group" aria-label="${t('propsHand')}">${(['left', 'right'] as const).map((side) => `<button data-props-hand="${side}" class="${this.props.hand === side ? 'active' : ''}" aria-pressed="${this.props.hand === side}">${t(side === 'left' ? 'leftHand' : 'rightHand')}</button>`).join('')}</div>
      <div class="props-actions"><button class="primary" data-props-hold></button><button data-props-drink>${t('propsDrink')}</button></div>
      <p class="props-keys module-keys">${!isMobile() && this.props.toggleHotkey ? `<kbd>${escapeHtml(this.props.toggleHotkey)}</kbd> ${t('propsHold')}` : ''} ${!isMobile() && this.props.drinkHotkey ? `<kbd>${escapeHtml(this.props.drinkHotkey)}</kbd> ${t('propsDrink')}` : ''} ${gestureTriggerHtml('props-hold', this.props.gesture, t, escapeHtml)}</p>` : `<p class="empty-state">${t('propsNoPropYet')}</p>`}
      ${moduleButton('settings', t('propsOpenStudio'), 'data-props-open')}`;
    this.syncButtons();
  }

  private renderEditor(): void {
    this.renderList();
    const prop = this.active;
    const editor = this.workspace.querySelector<HTMLElement>('[data-props-editor]')!;
    const empty = this.workspace.querySelector<HTMLElement>('[data-props-empty]')!;
    editor.hidden = !prop;
    empty.hidden = Boolean(prop);
    if (!prop) return;
    const name = this.workspace.querySelector<HTMLInputElement>('[data-props-name]')!;
    if (document.activeElement !== name) name.value = prop.name;
    this.workspace.querySelectorAll<HTMLButtonElement>('[data-props-tab]').forEach((button) => button.classList.toggle('active', button.dataset.propsTab === this.tab));
    this.renderFields();
  }

  private renderList(): void {
    const list = this.workspace.querySelector<HTMLElement>('[data-props-items]')!;
    list.innerHTML = this.props.items.map((item) => `<div class="hierarchy-row props-row ${item.id === this.props.activeId ? 'selected' : ''}">
      <button data-props-select="${escapeHtml(item.id)}"><span class="hierarchy-icon">${icon(item.template)}</span>${escapeHtml(item.name)}</button>
      <button data-props-duplicate="${escapeHtml(item.id)}" title="${this.t('duplicate')}">⧉</button><button class="danger" data-props-delete="${escapeHtml(item.id)}" title="${this.t('deleteObject')}">×</button></div>`).join('');
    this.workspace.querySelector('[data-props-count]')!.textContent = String(this.props.items.length);
  }

  private renderFields(): void {
    const prop = this.active;
    const container = this.workspace.querySelector<HTMLElement>('[data-props-fields]');
    if (!prop || !container || !this.editing) return;
    const t = this.t;
    let html = '';
    if (this.tab === 'shape') {
      html += `<label>${t('propsTemplate')} <select data-props-field="template">${PROP_TEMPLATES.map((template) => `<option value="${template}" ${template === prop.template ? 'selected' : ''}>${t(TEMPLATE_LABELS[template])}</option>`).join('')}</select></label>`;
      html += shapeFields(prop.template).map((field) => slider(prop, field, t)).join('');
      html += slider(prop, { path: 'scale', label: 'propsScale', min: 0.2, max: 4, step: 0.01, unit: 'x' }, t);
      if (prop.template === 'model') html += `<button data-props-model>${t('propsImportModel')}</button>${prop.modelId ? '' : `<p class="hint">${t('propsModelMissing')}</p>`}`;
      html += `<button data-props-reset-shape>${t('propsResetShape')}</button>`;
    } else if (this.tab === 'look') {
      html += color(prop, 'body.color', t('propsBodyColor'));
      html += slider(prop, { path: 'body.opacity', label: 'propsOpacity', min: 0.05, max: 1, step: 0.01, unit: '%' }, t);
      html += slider(prop, { path: 'body.roughness', label: 'propsRoughness', min: 0, max: 1, step: 0.01, unit: '%' }, t);
      html += slider(prop, { path: 'body.metalness', label: 'propsMetalness', min: 0, max: 1, step: 0.01, unit: '%' }, t);
      const accent = ACCENT_LABELS[prop.template];
      if (accent) html += color(prop, 'accent', t(accent));
      if (prop.template !== 'card' && prop.template !== 'model') {
        html += `<fieldset class="accessory-axis-group"><legend>${t('propsLiquid')}</legend>${check(prop, 'liquid.enabled', t('propsLiquidEnabled'))}`;
        if (prop.liquid.enabled) html += color(prop, 'liquid.color', t('propsLiquidColor')) + slider(prop, { path: 'liquid.fill', label: 'propsFill', min: 0, max: 1, step: 0.01, unit: '%' }, t) + `<button data-props-refill>${t('propsRefill')}</button>`;
        html += '</fieldset>';
      }
    } else if (this.tab === 'label') {
      const card = prop.template === 'card';
      if (!card) html += check(prop, 'label.enabled', t('propsLabelEnabled'));
      html += `<div class="props-image-row"><div class="props-thumb" data-props-thumb></div><div><button data-props-image>${t(prop.label.imageId ? 'propsChangeImage' : 'propsChooseImage')}</button>${prop.label.imageId ? `<button data-props-image-clear>${t('propsRemoveImage')}</button>` : ''}<small>${t('propsImageHint')}</small></div></div>`;
      if (card || prop.label.enabled) {
        if (!card) html += `<label>${t('propsLabelMode')} <select data-props-field="label.mode"><option value="wrap" ${prop.label.mode === 'wrap' ? 'selected' : ''}>${t('propsLabelWrap')}</option><option value="decal" ${prop.label.mode === 'decal' ? 'selected' : ''}>${t('propsLabelDecal')}</option></select></label>`;
        if (card || prop.label.mode === 'wrap') {
          html += check(prop, 'label.transparentBackground', t('propsTransparentBackground'));
          if (!prop.label.transparentBackground) html += color(prop, 'label.background', t('propsLabelBackground'));
        }
        if (!card) {
          if (prop.label.mode === 'wrap') html += slider(prop, { path: 'label.arc', label: 'propsLabelArc', min: 10, max: 360, step: 1, unit: 'deg' }, t);
          html += slider(prop, { path: 'label.height', label: 'propsLabelHeight', min: 0.02, max: 1, step: 0.01, unit: '%' }, t);
          html += slider(prop, { path: 'label.center', label: 'propsLabelPosition', min: 0, max: 1, step: 0.01, unit: '%' }, t);
          html += slider(prop, { path: 'label.turn', label: 'propsLabelTurn', min: -180, max: 180, step: 1, unit: 'deg' }, t);
        }
        html += slider(prop, { path: 'label.imageScale', label: 'propsImageScale', min: 0.05, max: card ? 1.5 : 3, step: 0.01, unit: 'x' }, t);
        if (card || prop.label.mode === 'wrap') {
          html += slider(prop, { path: 'label.imageX', label: 'propsImageX', min: -1, max: 1, step: 0.01, unit: '%' }, t);
          html += slider(prop, { path: 'label.imageY', label: 'propsImageY', min: -1, max: 1, step: 0.01, unit: '%' }, t);
          html += slider(prop, { path: 'label.imageRotation', label: 'propsImageRotation', min: -180, max: 180, step: 1, unit: 'deg' }, t);
        }
      }
    } else if (this.tab === 'grip') {
      html += `<div class="props-hand-switch">${(['left', 'right'] as const).map((side) => `<button data-props-hand="${side}" class="${this.props.hand === side ? 'active' : ''}">${t(side === 'left' ? 'leftHand' : 'rightHand')}</button>`).join('')}</div>`;
      html += slider(prop, { path: 'grip.height', label: 'propsGripHeight', min: 0, max: 1, step: 0.01, unit: '%' }, t);
      html += slider(prop, { path: 'grip.tightness', label: 'propsGripTightness', min: 0, max: 1, step: 0.01, unit: '%' }, t);
      html += `<fieldset class="accessory-axis-group"><legend>${t('propsGripOffset')}</legend>${(['propsAxisFingers', 'propsAxisThumb', 'propsAxisPalm'] as const).map((label, index) => slider(prop, { path: `grip.offset.${index}`, label, min: -0.15, max: 0.15, step: 0.001, unit: 'cm' }, t)).join('')}</fieldset>`;
      html += `<fieldset class="accessory-axis-group"><legend>${t('propsGripRotation')}</legend>${(['propsAxisFingers', 'propsAxisThumb', 'propsAxisPalm'] as const).map((label, index) => slider(prop, { path: `grip.rotation.${index}`, label, min: -180, max: 180, step: 1, unit: 'deg' }, t)).join('')}</fieldset>`;
      html += `<button data-props-reset-grip>${t('propsResetGrip')}</button><p class="hint">${t('propsGripHint')}</p>`;
    } else {
      const settings = this.props;
      // Hotkeys need a physical keyboard; a phone holds and drinks with the buttons and gestures.
      if (!isMobile()) html += `<div class="props-hotkeys">${(['toggleHotkey', 'drinkHotkey'] as const).map((field) => `<button class="hotkey-capture" data-props-hotkey="${field}"><span>${t(field === 'toggleHotkey' ? 'propsHotkeyHold' : 'propsHotkeyDrink')}</span><kbd>${escapeHtml(settings[field] || '—')}</kbd></button>`).join('')}</div>`;
      if (!isMobile()) html += `<p class="hint">${t('propsHotkeyHint')}</p>`;
      html += `<div class="props-gesture-row"><span>${t('propsGesture')}</span>${gestureTriggerHtml('props-hold', settings.gesture, t, escapeHtml)}<select data-props-setting="gestureMode"><option value="hold" ${settings.gestureMode === 'hold' ? 'selected' : ''}>${t('propsGestureWhileHeld')}</option><option value="toggle" ${settings.gestureMode === 'toggle' ? 'selected' : ''}>${t('propsGestureToggle')}</option></select></div>`;
      html += `<label class="check"><input type="checkbox" data-props-setting="autoDrink" ${settings.autoDrink ? 'checked' : ''} /> ${t('propsAutoDrink')}</label>`;
      html += settingSlider('mouthDistance', settings.mouthDistance, t('propsMouthDistance'), 0.6, 4, 0.05, '');
      html += settingSlider('mouthOffset', settings.mouthOffset[0] * 100, t('propsMouthUp'), -10, 10, 0.1, 'cm', 0);
      html += settingSlider('mouthOffset', settings.mouthOffset[1] * 100, t('propsMouthForward'), -10, 10, 0.1, 'cm', 1);
      html += settingSlider('sipRate', settings.sipRate, t('propsSipRate'), 0.01, 0.5, 0.01, '');
      html += settingSlider('refillSeconds', settings.refillSeconds, t('propsRefillSeconds'), 0, 60, 1, 's');
      html += `<label class="check"><input type="checkbox" data-props-setting="sway" ${settings.sway ? 'checked' : ''} /> ${t('propsSway')}</label>`;
      html += `<label class="check"><input type="checkbox" data-props-setting="fitToHand" ${settings.fitToHand ? 'checked' : ''} /> ${t('propsFitToHand')}</label>`;
    }
    container.innerHTML = html;
    container.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(showOutput);
    if (this.tab === 'label') void this.showThumbnail(prop.label.imageId);
  }

  private async showThumbnail(id: string): Promise<void> {
    const image = await loadPropImage(id);
    const thumb = this.workspace.querySelector<HTMLElement>('[data-props-thumb]');
    if (!thumb || this.active?.label.imageId !== id) return;
    thumb.replaceChildren();
    if (!image) return;
    // The decoded image's blob URL is already released, so draw it rather than reuse its src.
    const canvas = document.createElement('canvas');
    const fit = 128 / Math.max(image.naturalWidth, image.naturalHeight);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * fit));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * fit));
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    thumb.append(canvas);
  }

  /** Frames the upper body and the holding hand, leaving room for the panels. */
  private frameCamera(): void {
    const camera = this.deps.renderer.camera;
    const vrm = this.deps.loader.vrm;
    const neck = vrm?.humanoid?.getNormalizedBoneNode('neck');
    if (!neck) return;
    this.savedCamera ??= { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov };
    const scale = vrm?.scene.scale.y ?? 1;
    const center = neck.getWorldPosition(new THREE.Vector3());
    center.y -= 0.12 * scale;
    const direction = camera.getWorldDirection(new THREE.Vector3());
    direction.y = 0;
    if (direction.lengthSq() < 1e-6) direction.set(0, 0, -1);
    direction.normalize();
    const mobile = document.documentElement.dataset.platform === 'mobile';
    camera.fov = 30;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distance = 0.42 * scale / tan * (mobile ? 2.4 : 1);
    camera.position.copy(center).addScaledVector(direction, -distance);
    const viewHeight = 2 * distance * tan;
    const right = direction.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
    // The list sits on the left and the editor on the right; on a phone the panels cover the lower half.
    const target = center.clone().addScaledVector(right, mobile ? 0 : 0.05 * viewHeight * camera.aspect);
    camera.lookAt(target.add(new THREE.Vector3(0, mobile ? -0.2 * viewHeight : 0, 0)));
    camera.updateProjectionMatrix();
  }

  private restoreCamera(): void {
    const camera = this.deps.renderer.camera;
    if (!this.savedCamera) return;
    camera.position.copy(this.savedCamera.position);
    camera.quaternion.copy(this.savedCamera.quaternion);
    camera.fov = this.savedCamera.fov;
    camera.updateProjectionMatrix();
    this.savedCamera = undefined;
  }
}

/**
 * The editor's own small view of the prop, turning slowly; drag to turn it.
 * A separate renderer, created only while the editor is open.
 */
class Preview {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.01, 10);
  private readonly turntable = new THREE.Group();
  private built?: BuiltProp;
  private request = 0;
  private angle = 0.6;
  private dragging?: { x: number; angle: number };
  private idle = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(1, 2, 2);
    const rim = new THREE.DirectionalLight(0xffffff, 0.6);
    rim.position.set(-2, 1, -1.5);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x666a73, 1.1), key, rim, this.turntable);
    canvas.addEventListener('pointerdown', this.down);
    window.addEventListener('pointermove', this.move);
    window.addEventListener('pointerup', this.up);
  }

  private readonly down = (event: PointerEvent) => { this.dragging = { x: event.clientX, angle: this.angle }; };
  private readonly move = (event: PointerEvent) => { if (this.dragging) { this.angle = this.dragging.angle + (event.clientX - this.dragging.x) * 0.012; this.idle = 0; } };
  private readonly up = () => { this.dragging = undefined; };

  setDefinition(definition: PropDefinition | undefined): void {
    const request = ++this.request;
    void (definition ? buildProp(definition) : Promise.resolve(undefined)).then((built) => {
      if (request !== this.request) { built?.dispose(); return; }
      if (this.built) { this.built.root.removeFromParent(); this.built.dispose(); }
      this.built = built;
      if (!built) return;
      this.turntable.add(built.root);
      const size = new THREE.Box3().setFromObject(built.root).getSize(new THREE.Vector3());
      const extent = Math.max(size.y, size.x, size.z, 0.05);
      const distance = extent * 0.62 / Math.tan(THREE.MathUtils.degToRad(15));
      this.camera.position.set(0, size.y * 0.62, distance);
      this.camera.lookAt(0, size.y * 0.5, 0);
    }).catch(() => undefined);
  }

  render(delta: number, fill: number): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return;
    if (this.canvas.width !== Math.round(width * this.renderer.getPixelRatio())) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    this.idle += delta;
    if (!this.dragging && this.idle > 1.5) this.angle += delta * 0.5;
    this.turntable.rotation.y = this.angle;
    this.turntable.updateMatrixWorld(true);
    this.built?.setFill(fill);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.request++;
    this.canvas.removeEventListener('pointerdown', this.down);
    window.removeEventListener('pointermove', this.move);
    window.removeEventListener('pointerup', this.up);
    this.built?.dispose();
    this.renderer.dispose();
  }
}

function tabLabel(tab: Tab): TranslationKey {
  return tab === 'shape' ? 'propsTabShape' : tab === 'look' ? 'propsTabLook' : tab === 'label' ? 'propsTabLabel' : tab === 'grip' ? 'propsTabGrip' : 'propsTabUse';
}

function icon(template: PropTemplate): string {
  return `<svg class="props-icon" viewBox="0 0 24 24" aria-hidden="true">${TEMPLATE_ICONS[template]}</svg>`;
}

function getPath(target: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], target);
}

function setPath(target: object, path: string, value: unknown): void {
  const keys = path.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce<Record<string, unknown>>((object, key) => object[key] as Record<string, unknown>, target as Record<string, unknown>);
  parent[last] = value;
}

function readInput(input: HTMLInputElement | HTMLSelectElement): string | number | boolean {
  if (input instanceof HTMLInputElement && input.type === 'checkbox') return input.checked;
  if (input instanceof HTMLInputElement && (input.type === 'range' || input.type === 'number')) return input.valueAsNumber;
  return input.value;
}

function formatValue(value: number, unit: string | undefined): string {
  switch (unit) {
    case 'cm': return `${value.toFixed(1)} cm`;
    case 'deg': return `${Math.round(value)}°`;
    case '%': return `${Math.round(value * 100)}%`;
    case 'x': return `${value.toFixed(2)}×`;
    case 's': return value ? `${Math.round(value)} s` : '∞';
    case 'cmraw': return `${value.toFixed(1)} cm`;
    default: return value.toFixed(2);
  }
}

function showOutput(input: HTMLInputElement | HTMLSelectElement): void {
  if (!(input instanceof HTMLInputElement) || input.type !== 'range') return;
  const output = input.parentElement?.querySelector('output');
  if (output) output.textContent = formatValue(input.valueAsNumber, input.dataset.unit);
}

function slider(prop: PropDefinition, field: Field, t: Translate): string {
  const raw = Number(getPath(prop, field.path) ?? 0);
  const factor = field.unit === 'cm' ? 100 : 1;
  return `<label class="props-slider"><span>${t(field.label)}</span><input type="range" data-props-field="${field.path}" data-unit="${field.unit ?? ''}" min="${field.min * factor}" max="${field.max * factor}" step="${field.step * factor}" value="${raw * factor}" /><output></output></label>`;
}

function settingSlider(setting: keyof PropsSettings, value: number, label: string, min: number, max: number, step: number, unit: string, index?: number): string {
  return `<label class="props-slider"><span>${label}</span><input type="range" data-props-setting="${setting}" ${index === undefined ? '' : `data-index="${index}"`} data-unit="${unit === 'cm' ? 'cmraw' : unit}" min="${min}" max="${max}" step="${step}" value="${value}" /><output></output></label>`;
}

function color(prop: PropDefinition, path: string, label: string): string {
  return `<label class="props-color"><span>${label}</span><input type="color" data-props-field="${path}" value="${escapeHtml(String(getPath(prop, path)))}" /></label>`;
}

function check(prop: PropDefinition, path: string, label: string): string {
  return `<label class="check"><input type="checkbox" data-props-field="${path}" ${getPath(prop, path) ? 'checked' : ''} /> ${label}</label>`;
}

function gestureHeld(binding: GestureBinding, left: HandGesture, right: HandGesture): boolean {
  switch (binding.hand) {
    case 'left': return left === binding.gesture;
    case 'right': return right === binding.gesture;
    case 'both': return left === binding.gesture && right === (binding.rightGesture ?? binding.gesture);
    default: return left === binding.gesture || right === binding.gesture;
  }
}

function normalizeHotkey(key: string): string { return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key; }
function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
