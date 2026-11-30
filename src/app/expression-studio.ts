import * as THREE from 'three';
import type { Translate } from '../locales';
import type { AvatarController } from './avatar-controller';
import { isStudioExpression, listColorMaterials, listMorphMeshes, setPreviewExpression, STUDIO_PREVIEW_EXPRESSION, type CustomExpressionDefinition, type MorphMesh } from './custom-expressions';
import { lookupShape } from './perfect-sync';
import type { AvatarRenderer } from './renderer';
import type { VrmLoader } from './vrm-loader';

type Tab = 'morphs' | 'expressions' | 'colors';
type Override = CustomExpressionDefinition['overrideBlink'];

export interface ExpressionStudioChange {
  definitions: CustomExpressionDefinition[];
  /** Set when a saved expression changed name, so its bindings can follow. */
  renamed?: { from: string; to: string };
  /** Set when an expression was deleted. */
  deleted?: string;
}

export interface ExpressionStudioDeps {
  renderer: AvatarRenderer;
  loader: VrmLoader;
  controller: AvatarController;
  t: Translate;
  definitions: () => CustomExpressionDefinition[];
  onChange: (change: ExpressionStudioChange) => void;
  setStatus: (message: string, error?: boolean) => void;
}

/**
 * Expression Studio: builds custom expressions from the avatar's blendshapes,
 * its existing expressions and material colors, with a live preview on the
 * avatar. Laid out like the Accessory Studio workspace: a list on the left, an
 * editing dock on the right and the avatar's face framed in between. On a
 * phone the same panels stack under the face (see mobile.css).
 */
export class ExpressionStudio {
  private readonly workspace: HTMLElement;
  private opened = false;
  private selectedId = '';
  private draft?: CustomExpressionDefinition;
  private dirty = false;
  private tab: Tab = 'morphs';
  private search = '';
  private onlyUsed = false;
  /** Show only the face-tracking shapes (ARKit, SRanipal, Unified Expressions): cheek and tongue ingredients are easy to find among hundreds. */
  private onlyFaceTracking = false;
  private hasFaceTracking = false;
  private pauseTracking = true;
  private meshes: MorphMesh[] = [];
  private savedCamera?: { position: THREE.Vector3; quaternion: THREE.Quaternion; fov: number };
  private readonly keyHandler = (event: KeyboardEvent) => {
    if (this.opened && event.key === 'Escape' && !(event.target as HTMLElement | null)?.matches('input, select, textarea')) this.close();
  };

  constructor(private readonly deps: ExpressionStudioDeps) {
    const { t } = deps;
    this.workspace = document.createElement('section');
    this.workspace.className = 'expr-studio hidden';
    this.workspace.innerHTML = `
      <div class="scene-toolbar expr-toolbar"><strong>${t('exprStudioTitle')}</strong>
        <label class="expr-preview-mode">${t('exprStudioPreview')} <select data-preview-mode><option value="pause">${t('exprStudioPausePreview')}</option><option value="blend">${t('exprStudioBlendPreview')}</option></select></label>
        <button data-studio-close title="${t('exprStudioClose')}" aria-label="${t('exprStudioClose')}">×</button></div>
      <aside class="scene-hierarchy expr-list"><header><strong>${t('exprStudioList')}</strong><span data-studio-count>0</span></header>
        <button class="primary expr-new" data-studio-new>＋ ${t('exprStudioNew')}</button><div data-studio-list></div></aside>
      <aside class="transform-dock expr-dock">
        <div data-studio-empty class="expr-empty">${t('exprStudioEmpty')}</div>
        <div data-studio-editor hidden>
          <div class="expr-name-row"><label>${t('exprStudioName')} <input class="text-input" data-studio-name type="text" maxlength="40" /></label><span class="expr-dirty" data-studio-dirty hidden title="${t('exprStudioUnsaved')}">●</span></div>
          <div class="expr-actions"><button class="primary" data-studio-save>${t('exprStudioSave')}</button><button data-studio-revert>${t('exprStudioRevert')}</button><button data-studio-duplicate>${t('exprStudioDuplicate')}</button><button class="danger" data-studio-delete>${t('exprStudioDelete')}</button></div>
          <nav class="expr-tabs"><button data-studio-tab="morphs" class="active">${t('exprStudioMorphs')}</button><button data-studio-tab="expressions">${t('exprStudioIngredients')}</button><button data-studio-tab="colors">${t('exprStudioColors')}</button></nav>
          <div class="expr-filter"><input class="text-input" data-studio-search type="search" placeholder="${t('exprStudioSearch')}" /><label class="check"><input type="checkbox" data-studio-only-used /> ${t('exprStudioOnlyUsed')}</label><label class="check" data-studio-face-wrap hidden><input type="checkbox" data-studio-only-face /> ${t('perfectSyncStudioFilter')}</label><button data-studio-clear title="${t('exprStudioResetAll')}">${t('exprStudioResetAll')}</button></div>
          <div class="expr-items" data-studio-items></div>
          <details class="expr-overrides"><summary>${t('exprStudioOverrides')}</summary>
            ${(['overrideBlink', 'overrideMouth', 'overrideLookAt'] as const).map((field) => `<label>${t(field === 'overrideBlink' ? 'exprStudioOverrideBlink' : field === 'overrideMouth' ? 'exprStudioOverrideMouth' : 'exprStudioOverrideLook')} <select data-studio-override="${field}"><option value="none">${t('exprStudioOverrideNone')}</option><option value="blend">${t('exprStudioOverrideBlend')}</option><option value="block">${t('exprStudioOverrideBlock')}</option></select></label>`).join('')}
            <p class="hint">${t('exprStudioOverridesHint')}</p>
          </details>
        </div>
      </aside>`;
    document.querySelector('.stage')?.append(this.workspace);
    this.workspace.addEventListener('click', (event) => this.handleClick(event));
    this.workspace.addEventListener('input', (event) => this.handleInput(event));
    this.workspace.addEventListener('change', (event) => this.handleChange(event));
    window.addEventListener('keydown', this.keyHandler);
  }

  get isOpen(): boolean { return this.opened; }

  open(): void {
    const vrm = this.deps.loader.vrm;
    if (!vrm) { this.deps.setStatus(this.deps.t('exprStudioNoAvatar'), true); return; }
    if (this.opened) return;
    this.opened = true;
    this.meshes = listMorphMeshes(vrm);
    this.hasFaceTracking = this.meshes.some((mesh) => mesh.morphs.some((morph) => lookupShape(morph)));
    const faceFilter = this.workspace.querySelector<HTMLElement>('[data-studio-face-wrap]');
    if (faceFilter) faceFilter.hidden = !this.hasFaceTracking;
    if (!this.hasFaceTracking) this.onlyFaceTracking = false;
    this.workspace.classList.remove('hidden');
    document.body.classList.add('expression-studio-open');
    this.frameFace();
    const definitions = this.deps.definitions();
    if (!definitions.some((definition) => definition.id === this.selectedId)) this.selectedId = definitions[0]?.id ?? '';
    this.loadDraft();
    this.renderList();
    window.dispatchEvent(new Event('resize'));
  }

  /** Closes the studio. Unsaved edits are dropped (after asking, unless `force`). */
  close(force = false): boolean {
    if (!this.opened) return true;
    if (!force && this.dirty && !window.confirm(this.deps.t('exprStudioDiscardConfirm'))) return false;
    this.opened = false;
    this.dirty = false;
    this.draft = undefined;
    this.updatePreview();
    this.workspace.classList.add('hidden');
    document.body.classList.remove('expression-studio-open');
    this.restoreCamera();
    window.dispatchEvent(new Event('resize'));
    return true;
  }

  dispose(): void {
    this.close(true);
    window.removeEventListener('keydown', this.keyHandler);
    this.workspace.remove();
  }

  private get t(): Translate { return this.deps.t; }

  private loadDraft(): void {
    const saved = this.deps.definitions().find((definition) => definition.id === this.selectedId);
    this.draft = saved ? structuredClone(saved) : undefined;
    this.setDirty(false);
    this.renderEditor();
    this.updatePreview();
  }

  private setDirty(dirty: boolean): void {
    this.dirty = dirty;
    const marker = this.workspace.querySelector<HTMLElement>('[data-studio-dirty]');
    if (marker) marker.hidden = !dirty;
    this.workspace.querySelector<HTMLButtonElement>('[data-studio-save]')?.classList.toggle('attention', dirty);
  }

  private edited(): void {
    this.setDirty(true);
    this.updatePreview();
  }

  private updatePreview(): void {
    const vrm = this.deps.loader.vrm;
    if (vrm) setPreviewExpression(vrm, this.opened ? this.draft : undefined);
    this.deps.controller.setStudioPreview(this.opened && this.draft ? { pauseTracking: this.pauseTracking } : undefined);
  }

  private renderList(): void {
    const definitions = this.deps.definitions();
    const list = this.workspace.querySelector<HTMLElement>('[data-studio-list]');
    if (list) list.innerHTML = definitions.map((definition) => `<div class="hierarchy-row ${definition.id === this.selectedId ? 'selected' : ''}"><span class="hierarchy-icon">☺</span><button data-studio-select="${escapeHtml(definition.id)}">${escapeHtml(definition.name)}</button></div>`).join('');
    const count = this.workspace.querySelector<HTMLElement>('[data-studio-count]');
    if (count) count.textContent = String(definitions.length);
  }

  private renderEditor(): void {
    const draft = this.draft;
    const editor = this.workspace.querySelector<HTMLElement>('[data-studio-editor]')!;
    const empty = this.workspace.querySelector<HTMLElement>('[data-studio-empty]')!;
    editor.hidden = !draft;
    empty.hidden = Boolean(draft);
    if (!draft) return;
    this.workspace.querySelector<HTMLInputElement>('[data-studio-name]')!.value = draft.name;
    for (const field of ['overrideBlink', 'overrideMouth', 'overrideLookAt'] as const) {
      const select = this.workspace.querySelector<HTMLSelectElement>(`[data-studio-override="${field}"]`);
      if (select) select.value = draft[field];
    }
    this.workspace.querySelectorAll<HTMLButtonElement>('[data-studio-tab]').forEach((button) => button.classList.toggle('active', button.dataset.studioTab === this.tab));
    this.renderItems();
  }

  private renderItems(): void {
    const draft = this.draft;
    const container = this.workspace.querySelector<HTMLElement>('[data-studio-items]');
    if (!draft || !container) return;
    const query = this.search.trim().toLowerCase();
    const matches = (...labels: string[]) => !query || labels.some((label) => label.toLowerCase().includes(query));
    const slider = (attributes: string, label: string, weight: number) => `<label class="expr-slider${weight > 0 ? ' used' : ''}"><span title="${escapeHtml(label)}">${escapeHtml(label)}</span><input type="range" min="0" max="1" step="0.01" value="${weight}" ${attributes} /><output>${weight.toFixed(2)}</output></label>`;
    let html = '';
    if (this.tab === 'morphs') {
      const weights = new Map(draft.morphs.map((morph) => [`${morph.mesh}\u0000${morph.morph}`, morph.weight]));
      for (const mesh of this.meshes) {
        const rows = mesh.morphs.map((morph) => ({ morph, weight: weights.get(`${mesh.key}\u0000${morph}`) ?? 0 }))
          .filter(({ morph, weight }) => matches(morph, mesh.key) && (!this.onlyUsed || weight > 0) && (!this.onlyFaceTracking || lookupShape(morph)));
        if (!rows.length) continue;
        const used = rows.filter((row) => row.weight > 0).length;
        html += `<details class="expr-group" open><summary>${escapeHtml(mesh.key)} <small>${mesh.morphs.length} ${this.t('exprStudioMeshCount')}${used ? ` · ${used} ✓` : ''}</small></summary>${rows.map(({ morph, weight }) => slider(`data-morph-mesh="${escapeHtml(mesh.key)}" data-morph-name="${escapeHtml(morph)}"`, morph, weight)).join('')}</details>`;
      }
      if (!this.meshes.length) html = `<p class="hint">${this.t('exprStudioNoMorphs')}</p>`;
    } else if (this.tab === 'expressions') {
      const weights = new Map(draft.expressions.map((entry) => [entry.name, entry.weight]));
      const manager = this.deps.loader.vrm?.expressionManager;
      const sources = (manager?.expressions ?? []).filter((expression) => !isStudioExpression(expression) && expression.expressionName !== STUDIO_PREVIEW_EXPRESSION);
      html = sources.map((expression) => ({ name: expression.expressionName, weight: weights.get(expression.expressionName) ?? 0 }))
        .filter(({ name, weight }) => matches(name) && (!this.onlyUsed || weight > 0))
        .map(({ name, weight }) => slider(`data-ingredient="${escapeHtml(name)}"`, name, weight)).join('');
      html = `<p class="hint">${this.t('exprStudioIngredientsHint')}</p>${html}`;
    } else {
      const changes = new Map(draft.materials.map((entry) => [entry.material, entry.color]));
      const vrm = this.deps.loader.vrm;
      const materials = vrm ? listColorMaterials(vrm) : [];
      html = `<p class="hint">${this.t('exprStudioColorsHint')}</p>` + materials.filter((material) => matches(material.name) && (!this.onlyUsed || changes.has(material.name))).map((material) => {
        const color = changes.get(material.name);
        return `<div class="expr-color${color ? ' used' : ''}"><label class="check"><input type="checkbox" data-color-toggle="${escapeHtml(material.name)}" ${color ? 'checked' : ''} /> <span title="${escapeHtml(material.name)}">${escapeHtml(material.name)}</span></label><input type="color" data-color-material="${escapeHtml(material.name)}" value="${color ?? material.color}" ${color ? '' : 'disabled'} /></div>`;
      }).join('');
    }
    container.innerHTML = html;
  }

  private handleClick(event: Event): void {
    const target = event.target as HTMLElement;
    if (target.closest('[data-studio-close]')) { this.close(); return; }
    if (target.closest('[data-studio-new]')) { this.create(); return; }
    const select = target.closest<HTMLElement>('[data-studio-select]');
    if (select) {
      const id = select.dataset.studioSelect ?? '';
      if (id === this.selectedId || (this.dirty && !window.confirm(this.t('exprStudioDiscardConfirm')))) return;
      this.selectedId = id;
      this.loadDraft();
      this.renderList();
      return;
    }
    const tab = target.closest<HTMLElement>('[data-studio-tab]');
    if (tab) { this.tab = tab.dataset.studioTab as Tab; this.renderEditor(); return; }
    if (target.closest('[data-studio-save]')) { this.save(); return; }
    if (target.closest('[data-studio-revert]')) { this.loadDraft(); return; }
    if (target.closest('[data-studio-duplicate]')) { this.duplicate(); return; }
    if (target.closest('[data-studio-delete]')) { this.remove(); return; }
    if (target.closest('[data-studio-clear]') && this.draft) {
      if (this.tab === 'morphs') this.draft.morphs = [];
      else if (this.tab === 'expressions') this.draft.expressions = [];
      else this.draft.materials = [];
      this.renderItems();
      this.edited();
    }
  }

  private handleInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const draft = this.draft;
    if (input.matches('[data-studio-search]')) { this.search = input.value; this.renderItems(); return; }
    if (!draft) return;
    if (input.matches('[data-studio-name]')) { draft.name = input.value; this.setDirty(true); return; }
    if (input.type === 'range') {
      const weight = Number(input.value);
      const output = input.nextElementSibling;
      if (output instanceof HTMLOutputElement) output.value = weight.toFixed(2);
      input.closest('.expr-slider')?.classList.toggle('used', weight > 0);
      if (input.dataset.morphMesh !== undefined && input.dataset.morphName !== undefined) {
        const mesh = input.dataset.morphMesh;
        const morph = input.dataset.morphName;
        draft.morphs = draft.morphs.filter((entry) => entry.mesh !== mesh || entry.morph !== morph);
        if (weight > 0) draft.morphs.push({ mesh, morph, weight });
      } else if (input.dataset.ingredient !== undefined) {
        const name = input.dataset.ingredient;
        draft.expressions = draft.expressions.filter((entry) => entry.name !== name);
        if (weight > 0) draft.expressions.push({ name, weight });
      }
      this.edited();
    } else if (input.type === 'color' && input.dataset.colorMaterial) {
      const material = input.dataset.colorMaterial;
      draft.materials = draft.materials.filter((entry) => entry.material !== material);
      draft.materials.push({ material, color: input.value.toLowerCase() });
      this.edited();
    }
  }

  private handleChange(event: Event): void {
    const input = event.target as HTMLInputElement | HTMLSelectElement;
    if (input.matches('[data-preview-mode]')) { this.pauseTracking = input.value === 'pause'; this.updatePreview(); return; }
    if (input.matches('[data-studio-only-used]')) { this.onlyUsed = (input as HTMLInputElement).checked; this.renderItems(); return; }
    if (input.matches('[data-studio-only-face]')) { this.onlyFaceTracking = (input as HTMLInputElement).checked; this.renderItems(); return; }
    const draft = this.draft;
    if (!draft) return;
    const override = input.dataset.studioOverride as 'overrideBlink' | 'overrideMouth' | 'overrideLookAt' | undefined;
    if (override) { draft[override] = input.value as Override; this.edited(); return; }
    const colorToggle = input.dataset.colorToggle;
    if (colorToggle !== undefined) {
      const picker = [...this.workspace.querySelectorAll<HTMLInputElement>('[data-color-material]')].find((candidate) => candidate.dataset.colorMaterial === colorToggle);
      draft.materials = draft.materials.filter((entry) => entry.material !== colorToggle);
      if ((input as HTMLInputElement).checked) draft.materials.push({ material: colorToggle, color: (picker?.value ?? '#ffffff').toLowerCase() });
      if (picker) picker.disabled = !(input as HTMLInputElement).checked;
      input.closest('.expr-color')?.classList.toggle('used', (input as HTMLInputElement).checked);
      this.edited();
    }
  }

  /** Names the VRM itself uses, which a studio expression cannot take. */
  private reservedNames(): Set<string> {
    const manager = this.deps.loader.vrm?.expressionManager;
    return new Set((manager?.expressions ?? []).filter((expression) => !isStudioExpression(expression)).map((expression) => expression.expressionName).concat(['neutral', STUDIO_PREVIEW_EXPRESSION]));
  }

  private uniqueName(base: string, except?: string): string {
    const taken = new Set([...this.reservedNames(), ...this.deps.definitions().filter((definition) => definition.id !== except).map((definition) => definition.name)]);
    if (!taken.has(base)) return base;
    for (let index = 2; ; index++) if (!taken.has(`${base} ${index}`)) return `${base} ${index}`;
  }

  private create(): void {
    if (this.dirty && !window.confirm(this.t('exprStudioDiscardConfirm'))) return;
    const definition: CustomExpressionDefinition = { id: crypto.randomUUID(), name: this.uniqueName(this.t('exprStudioDefaultName')), morphs: [], expressions: [], materials: [], overrideBlink: 'none', overrideMouth: 'none', overrideLookAt: 'none' };
    this.deps.onChange({ definitions: [...this.deps.definitions(), definition] });
    this.selectedId = definition.id;
    this.tab = 'morphs';
    this.loadDraft();
    this.renderList();
    this.workspace.querySelector<HTMLInputElement>('[data-studio-name]')?.select();
  }

  private save(): void {
    const draft = this.draft;
    if (!draft) return;
    const name = draft.name.trim().slice(0, 40);
    const others = this.deps.definitions().filter((definition) => definition.id !== draft.id);
    if (!name || this.reservedNames().has(name) || others.some((definition) => definition.name === name)) {
      this.deps.setStatus(this.t('exprStudioNameTaken'), true);
      return;
    }
    draft.name = name;
    const previous = this.deps.definitions().find((definition) => definition.id === draft.id);
    const definitions = this.deps.definitions().map((definition) => definition.id === draft.id ? structuredClone(draft) : definition);
    if (!previous) definitions.push(structuredClone(draft));
    this.deps.onChange({ definitions, renamed: previous && previous.name !== name ? { from: previous.name, to: name } : undefined });
    this.setDirty(false);
    this.renderList();
    this.renderEditor();
    this.deps.setStatus(this.t('exprStudioSaved'));
  }

  private duplicate(): void {
    const source = this.draft;
    if (!source) return;
    const copy = { ...structuredClone(source), id: crypto.randomUUID(), name: this.uniqueName(`${source.name.trim() || this.t('exprStudioDefaultName')} ${this.t('exprStudioCopySuffix')}`) };
    this.deps.onChange({ definitions: [...this.deps.definitions(), copy] });
    this.selectedId = copy.id;
    this.loadDraft();
    this.renderList();
  }

  private remove(): void {
    const draft = this.draft;
    if (!draft) return;
    const saved = this.deps.definitions().find((definition) => definition.id === draft.id);
    if (!window.confirm(`${this.t('exprStudioDeleteConfirm')}\n${saved?.name ?? draft.name}`)) return;
    const definitions = this.deps.definitions().filter((definition) => definition.id !== draft.id);
    this.deps.onChange({ definitions, deleted: saved?.name });
    this.selectedId = definitions[0]?.id ?? '';
    this.loadDraft();
    this.renderList();
  }

  /** Brings the camera to the face, from the side it already looks at the avatar. */
  private frameFace(): void {
    const camera = this.deps.renderer.camera;
    const head = this.deps.loader.vrm?.humanoid?.getNormalizedBoneNode('head');
    if (!head) return;
    this.savedCamera = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov };
    const face = head.getWorldPosition(new THREE.Vector3());
    const scale = this.deps.loader.vrm?.scene.scale.y ?? 1;
    face.y += 0.06 * scale;
    const direction = camera.getWorldDirection(new THREE.Vector3());
    direction.y = 0;
    if (direction.lengthSq() < 1e-6) direction.set(0, 0, -1);
    direction.normalize();
    const mobile = document.documentElement.dataset.platform === 'mobile';
    camera.fov = 30;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distance = 0.2 * scale / tan * (mobile ? 2.6 : 2);
    camera.position.copy(face).addScaledVector(direction, -distance);
    // On a phone the panels cover the lower 60%, so the face goes to the top fifth of the view.
    const viewHeight = 2 * distance * tan;
    // On a desktop the list (left) and the editor (right) leave the middle a little left of centre.
    const right = direction.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
    const target = face.clone().addScaledVector(right, mobile ? 0 : 0.07 * viewHeight * camera.aspect);
    camera.lookAt(target.add(new THREE.Vector3(0, mobile ? -0.3 * viewHeight : 0, 0)));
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

function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
