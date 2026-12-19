import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { fileUrl, usableFilePath } from '../app/file-access';
import { isMobile } from '../android/platform';
import { loadModelScene, pickModelFile } from './model-files';
import { NEUTRAL_VIEWPORT_BACKGROUND, type AvatarRenderer } from '../app/renderer';
import type { VrmLoader } from '../app/vrm-loader';
import { normalizedAxisSign } from '../app/vrm-axes';
import type { AccessoryAnchor, AccessoryDefinition, AccessoryKind, AccessoryTransform } from '../app/settings';
import type { Translate } from '../locales';
import { moduleButton, moduleSummary } from './module-ui';

type Entry = { definition: AccessoryDefinition; object: THREE.Object3D };
type TransformPart = keyof AccessoryTransform;

export class AccessoryStudio {
  private readonly controls: TransformControls;
  private readonly orbit: OrbitControls;
  private readonly editorGrid: THREE.GridHelper;
  private readonly panel: HTMLDetailsElement;
  private readonly workspace: HTMLElement;
  private readonly entries = new Map<string, Entry>();
  private selectedId = '';
  private editing = false;
  private savedCamera?: { position: THREE.Vector3; quaternion: THREE.Quaternion; target: THREE.Vector3; fov: number };
  private savedBackground?: { color: THREE.Color; alpha: number };
  private readonly keyHandler = (event: KeyboardEvent) => this.handleEditorKey(event);

  constructor(
    private readonly renderer: AvatarRenderer,
    private readonly loader: VrmLoader,
    definitions: AccessoryDefinition[],
    private readonly onChange: (definitions: AccessoryDefinition[]) => void,
    private readonly t: Translate
  ) {
    this.removeStaleObjects();
    this.controls = new TransformControls(renderer.camera, renderer.renderer.domElement);
    this.controls.setSize(1.15);
    renderer.scene.add(this.controls.getHelper());
    this.controls.getHelper().visible = false;

    // OrbitControls points the camera at (0, 0, 0) from its constructor. Capture
    // the renderer's actual framing target first so merely loading this module
    // cannot move the normal avatar camera down to the feet.
    const cameraPosition = renderer.camera.position.clone();
    const cameraQuaternion = renderer.camera.quaternion.clone();
    const cameraDirection = renderer.camera.getWorldDirection(new THREE.Vector3());
    const distanceToStage = Math.abs(cameraDirection.z) > 0.0001
      ? Math.abs(renderer.camera.position.z / cameraDirection.z)
      : Math.max(1, renderer.camera.position.length());
    const cameraTarget = cameraPosition.clone().addScaledVector(cameraDirection, distanceToStage);
    this.orbit = new OrbitControls(renderer.camera, renderer.renderer.domElement);
    renderer.camera.position.copy(cameraPosition);
    renderer.camera.quaternion.copy(cameraQuaternion);
    this.orbit.target.copy(cameraTarget);
    this.orbit.enabled = false;
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.12;
    this.orbit.target.set(0, 1, 0);
    this.orbit.mouseButtons.LEFT = THREE.MOUSE.PAN;
    this.orbit.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
    this.orbit.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
    this.editorGrid = new THREE.GridHelper(12, 48, themeAccent('--accent-text', 0x9b8cff), 0x62666d);
    this.editorGrid.name = 'VTuberLiteAccessoryEditorGrid';
    this.editorGrid.visible = false;
    this.editorGrid.renderOrder = -1;
    const gridMaterials = Array.isArray(this.editorGrid.material) ? this.editorGrid.material : [this.editorGrid.material];
    gridMaterials.forEach((material) => {
      material.transparent = true;
      material.opacity = 0.72;
      material.depthWrite = false;
    });
    renderer.scene.add(this.editorGrid);

    this.panel = document.createElement('details');
    this.panel.className = 'accessory-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.open = true;
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = `
      ${moduleSummary('Accessory Studio', t('official'))}
      <p class="hint">${t('accessoryStudioInfo')}</p>
      <div class="accessory-add-grid module-add-grid">
        ${moduleButton('plus', t('sword'), 'data-add-kind="sword"')}${moduleButton('plus', t('militaryHelmet'), 'data-add-kind="helmet"')}
        ${moduleButton('plus', t('xyzMarker'), 'data-add-kind="marker"')}${moduleButton('upload', 'GLB / GLTF', 'data-accessory-load')}
      </div>
      <div class="module-status-row"><span class="accessory-count module-meter" data-accessory-count></span><button type="button" class="secondary" data-editor-toggle>${t('openSceneEditor')}</button></div>
      <div data-accessory-editor hidden>
        <label>${t('name')} <input class="text-input" data-accessory-name type="text" maxlength="40" /></label>
        <label>${t('anchor')} <select data-accessory-anchor>
          <option value="scene">${t('mainScene')}</option><option value="avatar">${t('fullAvatar')}</option>
          <option value="rightHand">${t('rightHand')}</option><option value="leftHand">${t('leftHand')}</option>
          <option value="head">${t('head')}</option><option value="chest">${t('chest')}</option>
        </select></label>
        <div class="accessory-actions"><button data-accessory-duplicate>${t('duplicate')}</button><button data-accessory-reset>${t('reset')}</button><button class="danger" data-accessory-delete>${t('deleteObject')}</button></div>
      </div>`;
    document.querySelector('.sidebar')?.append(this.panel);
    this.workspace = document.createElement('section');
    this.workspace.className = 'accessory-workspace hidden';
    // The tools' keyboard letters, left out on a phone where there is no keyboard to press them on.
    const key = (letter: string) => (isMobile() ? '' : `${letter} · `);
    const keyTitle = (letter: string, label = '') => ` title="${label}${isMobile() ? '' : label ? ` (${letter})` : letter}"`;
    this.workspace.innerHTML = `
      <div class="scene-toolbar"><strong>Accessory Studio</strong><button data-workspace-mode="translate" class="active"${keyTitle('W', t('move'))}>${key('W')}${t('move')}</button><button data-workspace-mode="rotate"${keyTitle('E', t('rotate'))}>${key('E')}${t('rotate')}</button><button data-workspace-mode="scale"${keyTitle('R', t('scaleAction'))}>${key('R')}${t('scaleAction')}</button><button data-focus-selected${keyTitle('F', t('focus'))}>${key('F')}${t('focus')}</button><button data-toggle-grid class="active"${keyTitle('G', t('grid'))}>${key('G')}${t('grid')}</button><button data-close-editor title="${t('closeSceneEditor')}" aria-label="${t('closeSceneEditor')}">×</button></div>
      <aside class="scene-hierarchy"><header><strong>${t('hierarchy')}</strong><span data-hierarchy-count>0</span></header><button class="scene-root active" data-select-accessory="">▾ ${t('mainScene')}</button><div data-hierarchy-list></div></aside>
      <aside class="transform-dock"><header><strong data-dock-title>${t('noObjectSelected')}</strong></header><div data-dock-empty>${t('selectHierarchyObject')}</div><div data-dock-fields hidden>${axisGroup('position', t('position'), '0.01')}${axisGroup('rotation', `${t('rotation')} °`, '1')}${axisGroup('scale', t('scaleAction'), '0.01')}<fieldset class="accessory-axis-group" data-helmet-fields hidden><legend>${t('helmetStrap')}</legend><label class="accessory-strap"><input data-helmet-strap type="range" min="${HELMET_STRAP_MIN}" max="${HELMET_STRAP_MAX}" step="0.005" /><output data-helmet-strap-output></output></label></fieldset></div></aside>
      <div class="scene-navigation-help"><strong>${t('editorControls')}</strong><span>${t('editorControlsText')}</span></div>`;
    document.querySelector('.stage')?.append(this.workspace);

    this.panel.querySelectorAll<HTMLButtonElement>('[data-add-kind]').forEach((button) => button.addEventListener('click', () => this.addBuiltIn(button.dataset.addKind as AccessoryKind)));
    this.panel.querySelector('[data-accessory-load]')?.addEventListener('click', () => void this.loadExternalModel());
    this.workspace.addEventListener('click', (event) => this.handleWorkspaceClick(event));
    this.panel.querySelector<HTMLInputElement>('[data-accessory-name]')?.addEventListener('change', (event) => {
      const entry = this.selected;
      if (!entry) return;
      entry.definition.name = (event.target as HTMLInputElement).value.trim() || entry.definition.name;
      this.refreshList();
      this.persist();
    });
    this.panel.querySelector<HTMLSelectElement>('[data-accessory-anchor]')?.addEventListener('change', (event) => {
      const entry = this.selected;
      if (!entry) return;
      entry.definition.anchor = (event.target as HTMLSelectElement).value as AccessoryAnchor;
      this.attach(entry);
      this.persist();
    });
    this.panel.querySelector('[data-editor-toggle]')?.addEventListener('click', () => this.setEditing(!this.editing));
    this.workspace.querySelectorAll<HTMLInputElement>('[data-transform-part]').forEach((input) => input.addEventListener('change', () => this.applyNumericInput(input)));
    const strapInput = this.workspace.querySelector<HTMLInputElement>('[data-helmet-strap]');
    strapInput?.addEventListener('input', () => {
      const entry = this.selected;
      if (entry?.definition.kind !== 'helmet') return;
      entry.definition.strapLength = Number(strapInput.value);
      setHelmetStrap(entry.object, entry.definition.strapLength);
      this.syncInputs();
    });
    strapInput?.addEventListener('change', () => this.persist());
    this.panel.querySelector('[data-accessory-reset]')?.addEventListener('click', () => this.resetSelected());
    this.panel.querySelector('[data-accessory-duplicate]')?.addEventListener('click', () => this.duplicateSelected());
    this.panel.querySelector('[data-accessory-delete]')?.addEventListener('click', () => this.deleteSelected());
    this.controls.addEventListener('objectChange', () => this.syncInputs());
    this.controls.addEventListener('mouseUp', () => { this.captureSelectedTransform(); this.persist(); });
    this.controls.addEventListener('dragging-changed', (event) => { this.orbit.enabled = this.editing && !(event as unknown as { value: boolean }).value; });
    window.addEventListener('keydown', this.keyHandler);

    void this.setDefinitions(definitions);
  }

  private get selected(): Entry | undefined { return this.entries.get(this.selectedId); }

  async setDefinitions(definitions: AccessoryDefinition[]): Promise<void> {
    this.setEditing(false);
    for (const entry of this.entries.values()) { entry.object.removeFromParent(); this.disposeObject(entry.object); }
    this.entries.clear();
    for (const definition of definitions) {
      try {
        const object = await this.createObject(definition);
        object.userData.vtuberLiteAccessoryRoot = true;
        const entry = { definition: structuredClone(definition), object };
        this.entries.set(definition.id, entry);
        this.applyTransform(entry);
        this.attach(entry);
      } catch { /* Keep loading the remaining saved objects if one external path is missing. */ }
    }
    this.selectedId = this.entries.has(this.selectedId) ? this.selectedId : '';
    this.refreshList();
    this.syncEditor();
  }

  onAvatarLoaded(): void { for (const entry of this.entries.values()) this.attach(entry); }
  update(): void { if (this.orbit.enabled) this.orbit.update(); }
  beforeAvatarLoad(): void {
    this.setEditing(false);
    for (const entry of this.entries.values()) entry.object.removeFromParent();
  }

  dispose(): void {
    this.setEditing(false);
    this.controls.getHelper().removeFromParent();
    this.controls.dispose();
    this.orbit.dispose();
    this.editorGrid.removeFromParent();
    this.editorGrid.geometry.dispose();
    (Array.isArray(this.editorGrid.material) ? this.editorGrid.material : [this.editorGrid.material]).forEach((material) => material.dispose());
    window.removeEventListener('keydown', this.keyHandler);
    for (const entry of this.entries.values()) { entry.object.removeFromParent(); this.disposeObject(entry.object); }
    this.entries.clear();
    this.panel.remove();
    this.workspace.remove();
  }

  private addBuiltIn(kind: AccessoryKind): void {
    const definition = this.newDefinition(kind, kind === 'helmet' ? this.t('militaryHelmet') : kind === 'sword' ? this.t('sword') : this.t('xyzMarker'));
    const entry = { definition, object: this.createBuiltIn(kind) };
    entry.object.userData.vtuberLiteAccessoryRoot = true;
    this.entries.set(definition.id, entry);
    this.applyTransform(entry);
    this.attach(entry);
    this.selectedId = definition.id;
    this.refreshList();
    this.syncEditor();
    this.persist();
  }

  private async loadExternalModel(): Promise<void> {
    const path = await pickModelFile(this.t);
    if (!path) return;
    const definition = this.newDefinition('external', fileName(path) || this.t('externalObject'));
    definition.path = path;
    const object = await this.createObject(definition);
    object.userData.vtuberLiteAccessoryRoot = true;
    const entry = { definition, object };
    this.entries.set(definition.id, entry);
    this.applyTransform(entry);
    this.attach(entry);
    this.selectedId = definition.id;
    this.refreshList();
    this.syncEditor();
    this.setEditing(true);
    this.persist();
  }

  private newDefinition(kind: AccessoryKind, name: string): AccessoryDefinition {
    const anchor: AccessoryAnchor = kind === 'helmet' ? 'head' : kind === 'sword' ? 'rightHand' : 'avatar';
    return { id: crypto.randomUUID(), name, kind, anchor, transform: defaultTransform(kind, anchor, normalizedAxisSign(this.loader.vrm)), visible: true };
  }

  private async createObject(definition: AccessoryDefinition): Promise<THREE.Object3D> {
    if (definition.kind !== 'external') return this.createBuiltIn(definition.kind, definition);
    if (!definition.path) throw new Error(this.t('missingModelPath'));
    return loadModelScene(definition.path, async (saved) => {
      // A path saved before files had to be allowed gets the native confirmation once.
      const path = await usableFilePath(saved, 'model', this.t, { repick: false });
      if (!path) throw new Error(this.t('fileAccessUnavailable'));
      return fileUrl(path);
    });
  }

  private createBuiltIn(kind: AccessoryKind, definition?: AccessoryDefinition): THREE.Object3D {
    return kind === 'sword' ? createPixelSword() : kind === 'helmet' ? createMilitaryHelmet(definition?.strapLength) : createMarker();
  }

  private select(id: string): void {
    this.selectedId = id;
    this.syncEditor();
    if (this.editing && this.selected) this.controls.attach(this.selected.object); else this.controls.detach();
  }

  private attach(entry: Entry): void {
    entry.object.removeFromParent();
    const vrm = this.loader.vrm;
    let parent: THREE.Object3D = this.renderer.scene;
    if (entry.definition.anchor === 'avatar' && vrm) parent = vrm.scene;
    else if (entry.definition.anchor !== 'scene' && entry.definition.anchor !== 'avatar' && vrm) parent = vrm.humanoid?.getNormalizedBoneNode(entry.definition.anchor) ?? vrm.scene;
    parent.add(entry.object);
    entry.object.visible = entry.definition.visible !== false;
    if (this.editing && entry === this.selected) this.controls.attach(entry.object);
  }

  private setEditing(enabled: boolean): void {
    if (enabled && !this.editing) {
      this.savedCamera = { position: this.renderer.camera.position.clone(), quaternion: this.renderer.camera.quaternion.clone(), target: this.orbit.target.clone(), fov: this.renderer.camera.fov };
      this.savedBackground = {
        color: this.renderer.renderer.getClearColor(new THREE.Color()).clone(),
        alpha: this.renderer.renderer.getClearAlpha()
      };
      this.renderer.renderer.setClearColor(NEUTRAL_VIEWPORT_BACKGROUND, 1);
      this.frameAvatar();
    }
    this.editing = enabled;
    document.body.classList.toggle('accessory-editing', this.editing);
    this.workspace.classList.toggle('hidden', !this.editing);
    this.controls.getHelper().visible = this.editing;
    this.editorGrid.visible = this.editing && this.workspace.querySelector('[data-toggle-grid]')?.classList.contains('active') === true;
    this.orbit.enabled = this.editing;
    if (this.editing && this.selected) this.controls.attach(this.selected.object); else this.controls.detach();
    if (!this.editing && this.savedCamera) {
      this.renderer.camera.position.copy(this.savedCamera.position);
      this.renderer.camera.quaternion.copy(this.savedCamera.quaternion);
      this.orbit.target.copy(this.savedCamera.target);
      this.renderer.camera.fov = this.savedCamera.fov;
      this.renderer.camera.updateProjectionMatrix();
      this.savedCamera = undefined;
    }
    if (!this.editing && this.savedBackground) {
      this.renderer.renderer.setClearColor(this.savedBackground.color, this.savedBackground.alpha);
      this.savedBackground = undefined;
    }
    const button = this.panel.querySelector<HTMLButtonElement>('[data-editor-toggle]');
    if (button) button.textContent = this.editing ? this.t('closeSceneEditor') : this.t('openSceneEditor');
  }

  private setMode(mode: 'translate' | 'rotate' | 'scale'): void {
    this.controls.setMode(mode);
    this.workspace.querySelectorAll('[data-workspace-mode]').forEach((item) => item.classList.toggle('active', (item as HTMLElement).dataset.workspaceMode === mode));
  }

  private applyNumericInput(input: HTMLInputElement): void {
    const entry = this.selected;
    const value = input.valueAsNumber;
    if (!entry || !Number.isFinite(value)) { this.syncInputs(); return; }
    const part = input.dataset.transformPart as TransformPart;
    const axis = Number(input.dataset.axisIndex) as 0 | 1 | 2;
    if (part === 'position') entry.object.position.setComponent(axis, value);
    else if (part === 'rotation') {
      const rotation = [entry.object.rotation.x, entry.object.rotation.y, entry.object.rotation.z];
      rotation[axis] = THREE.MathUtils.degToRad(value);
      entry.object.rotation.set(rotation[0], rotation[1], rotation[2]);
    }
    else entry.object.scale.setComponent(axis, Math.max(0.01, value));
    this.captureSelectedTransform();
    this.persist();
    this.syncInputs();
  }

  private captureSelectedTransform(): void {
    const entry = this.selected;
    if (!entry) return;
    entry.definition.transform = {
      position: entry.object.position.toArray(),
      rotation: [entry.object.rotation.x, entry.object.rotation.y, entry.object.rotation.z],
      scale: entry.object.scale.toArray()
    };
  }

  private applyTransform(entry: Entry): void {
    entry.object.position.fromArray(entry.definition.transform.position);
    entry.object.rotation.fromArray([...entry.definition.transform.rotation, entry.object.rotation.order]);
    entry.object.scale.fromArray(entry.definition.transform.scale);
  }

  private resetSelected(): void {
    const entry = this.selected;
    if (!entry) return;
    entry.definition.transform = defaultTransform(entry.definition.kind, entry.definition.anchor, normalizedAxisSign(this.loader.vrm));
    if (entry.definition.kind === 'helmet') {
      delete entry.definition.strapLength;
      setHelmetStrap(entry.object, HELMET_STRAP_DEFAULT);
    }
    this.applyTransform(entry);
    this.syncInputs();
    this.persist();
  }

  private duplicateSelected(): void {
    const source = this.selected;
    if (!source || source.definition.kind === 'external') return;
    const definition = structuredClone(source.definition);
    definition.id = crypto.randomUUID();
    definition.name = `${definition.name} copia`;
    definition.transform.position[0] += 0.08;
    const entry = { definition, object: this.createBuiltIn(definition.kind, definition) };
    entry.object.userData.vtuberLiteAccessoryRoot = true;
    this.entries.set(definition.id, entry);
    this.applyTransform(entry);
    this.attach(entry);
    this.selectedId = definition.id;
    this.refreshList();
    this.syncEditor();
    this.persist();
  }

  private deleteSelected(): void {
    const entry = this.selected;
    if (!entry) return;
    entry.object.removeFromParent();
    this.disposeObject(entry.object);
    this.entries.delete(entry.definition.id);
    this.selectedId = '';
    this.refreshList();
    this.syncEditor();
    this.persist();
  }

  private refreshList(): void {
    const list = this.workspace.querySelector<HTMLElement>('[data-hierarchy-list]');
    if (list) list.innerHTML = [...this.entries.values()].map(({ definition }) => `<div class="hierarchy-row ${definition.id === this.selectedId ? 'selected' : ''}"><button data-toggle-visible="${definition.id}" title="${this.t('toggleVisibility')}">${definition.visible === false ? '○' : '●'}</button><button data-select-accessory="${definition.id}"><span class="hierarchy-icon">◇</span>${escapeHtml(definition.name)}</button></div>`).join('');
    const count = this.workspace.querySelector<HTMLElement>('[data-hierarchy-count]');
    if (count) count.textContent = String(this.entries.size);
    const panelCount = this.panel.querySelector<HTMLElement>('[data-accessory-count]');
    if (panelCount) panelCount.textContent = `${this.entries.size} ${this.t(this.entries.size === 1 ? 'object' : 'objects')}`;
  }

  private syncEditor(): void {
    const editor = this.panel.querySelector<HTMLElement>('[data-accessory-editor]');
    const fields = this.workspace.querySelector<HTMLElement>('[data-dock-fields]');
    const empty = this.workspace.querySelector<HTMLElement>('[data-dock-empty]');
    const title = this.workspace.querySelector<HTMLElement>('[data-dock-title]');
    const entry = this.selected;
    if (editor) editor.hidden = !entry;
    if (fields) fields.hidden = !entry;
    if (empty) empty.hidden = Boolean(entry);
    if (title) title.textContent = entry?.definition.name ?? this.t('noObjectSelected');
    this.refreshList();
    if (!entry) { this.controls.detach(); return; }
    const name = this.panel.querySelector<HTMLInputElement>('[data-accessory-name]');
    const anchor = this.panel.querySelector<HTMLSelectElement>('[data-accessory-anchor]');
    if (name) name.value = entry.definition.name;
    if (anchor) anchor.value = entry.definition.anchor;
    const duplicate = this.panel.querySelector<HTMLButtonElement>('[data-accessory-duplicate]');
    if (duplicate) duplicate.disabled = entry.definition.kind === 'external';
    if (this.editing) this.controls.attach(entry.object);
    this.syncInputs();
  }

  private syncInputs(): void {
    const entry = this.selected;
    if (!entry) return;
    this.workspace.querySelectorAll<HTMLInputElement>('[data-transform-part]').forEach((input) => {
      const part = input.dataset.transformPart as TransformPart;
      const axis = Number(input.dataset.axisIndex);
      const value = part === 'position' ? entry.object.position.getComponent(axis) : part === 'rotation' ? THREE.MathUtils.radToDeg(entry.object.rotation.toArray()[axis] as number) : entry.object.scale.getComponent(axis);
      input.value = value.toFixed(part === 'rotation' ? 1 : 3);
    });
    const helmetFields = this.workspace.querySelector<HTMLElement>('[data-helmet-fields]');
    if (helmetFields) helmetFields.hidden = entry.definition.kind !== 'helmet';
    if (entry.definition.kind === 'helmet') {
      const strapLength = entry.definition.strapLength ?? HELMET_STRAP_DEFAULT;
      const strapInput = this.workspace.querySelector<HTMLInputElement>('[data-helmet-strap]');
      const strapOutput = this.workspace.querySelector<HTMLOutputElement>('[data-helmet-strap-output]');
      if (strapInput) strapInput.value = String(strapLength);
      if (strapOutput) strapOutput.value = strapLength.toFixed(3);
    }
  }

  private persist(): void {
    this.onChange([...this.entries.values()].map(({ definition }) => structuredClone(definition)));
  }

  private handleWorkspaceClick(event: Event): void {
    const target = event.target as HTMLElement;
    const select = target.closest<HTMLButtonElement>('[data-select-accessory]');
    if (select) { this.select(select.dataset.selectAccessory ?? ''); return; }
    const visibility = target.closest<HTMLButtonElement>('[data-toggle-visible]');
    if (visibility?.dataset.toggleVisible) {
      const entry = this.entries.get(visibility.dataset.toggleVisible);
      if (!entry) return;
      entry.definition.visible = entry.definition.visible === false;
      entry.object.visible = entry.definition.visible;
      this.refreshList();
      this.persist();
      return;
    }
    const mode = target.closest<HTMLButtonElement>('[data-workspace-mode]');
    if (mode?.dataset.workspaceMode) { this.setMode(mode.dataset.workspaceMode as 'translate' | 'rotate' | 'scale'); return; }
    const grid = target.closest<HTMLButtonElement>('[data-toggle-grid]');
    if (grid) { grid.classList.toggle('active'); this.editorGrid.visible = this.editing && grid.classList.contains('active'); return; }
    if (target.closest('[data-focus-selected]')) this.focusSelected();
    if (target.closest('[data-close-editor]')) this.setEditing(false);
  }

  private handleEditorKey(event: KeyboardEvent): void {
    if (!this.editing || (event.target as HTMLElement | null)?.matches('input, textarea, select')) return;
    if (event.key.toLowerCase() === 'w') this.setMode('translate');
    else if (event.key.toLowerCase() === 'e') this.setMode('rotate');
    else if (event.key.toLowerCase() === 'r') this.setMode('scale');
    else if (event.key.toLowerCase() === 'f') this.focusSelected();
    else if (event.key.toLowerCase() === 'g') {
      const grid = this.workspace.querySelector<HTMLButtonElement>('[data-toggle-grid]');
      grid?.classList.toggle('active');
      this.editorGrid.visible = this.editing && grid?.classList.contains('active') === true;
    }
    else if (event.key === 'Escape') this.setEditing(false);
  }

  private focusSelected(): void {
    const entry = this.selected;
    if (!entry) return;
    const position = entry.object.getWorldPosition(new THREE.Vector3());
    const direction = this.renderer.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(position);
    this.renderer.camera.position.copy(position).addScaledVector(direction, 1.4);
    this.orbit.update();
  }

  private frameAvatar(): void {
    const avatar = this.loader.vrm?.scene;
    if (!avatar) {
      this.orbit.target.set(0, 1, 0);
      this.renderer.camera.position.set(0, 1, 3);
      this.orbit.update();
      return;
    }
    avatar.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(avatar);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const halfFov = THREE.MathUtils.degToRad(this.renderer.camera.fov * 0.5);
    const verticalDistance = size.y * 0.5 / Math.tan(halfFov);
    const horizontalDistance = size.x * 0.5 / Math.max(0.01, Math.tan(halfFov) * this.renderer.camera.aspect);
    // Depth can include hair, spring-bone or malformed bounds and used to push
    // some VRMs extremely far away. Fit the visible height/width instead.
    const distance = Math.max(verticalDistance, horizontalDistance) * 1.15;
    this.orbit.target.copy(center);
    this.renderer.camera.position.set(center.x, center.y + size.y * 0.03, center.z + distance);
    this.renderer.camera.lookAt(center);
    this.orbit.update();
  }

  private removeStaleObjects(): void {
    const stale: THREE.Object3D[] = [];
    this.renderer.scene.traverse((object) => {
      if (object === this.renderer.scene) return;
      if (object.userData.vtuberLiteAccessoryRoot || object.children.some((child) => child instanceof THREE.AxesHelper)) stale.push(object);
    });
    for (const object of stale.filter((candidate) => !stale.some((parent) => parent !== candidate && isDescendant(candidate, parent)))) {
      object.removeFromParent();
      this.disposeObject(object);
    }
  }

  private disposeObject(root: THREE.Object3D): void {
    const materials = new Set<THREE.Material>();
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      (Array.isArray(object.material) ? object.material : [object.material]).forEach((material) => materials.add(material));
    });
    materials.forEach((material) => material.dispose());
  }
}

function axisGroup(part: TransformPart, title: string, step: string): string {
  return `<fieldset class="accessory-axis-group"><legend>${title}</legend><div class="accessory-xyz">${['X', 'Y', 'Z'].map((axis, index) => `<label>${axis}<input data-transform-part="${part}" data-axis-index="${index}" type="number" step="${step}" /></label>`).join('')}</div></fieldset>`;
}

/**
 * Where a new object starts. The values are written for VRM 0.x axes; on the avatar or a bone of a
 * VRM 1.0 avatar they are turned half a turn about Y (see vrm-axes.ts), so the sword leans the same way.
 */
function defaultTransform(kind: AccessoryKind, anchor: AccessoryAnchor, sign: 1 | -1 = 1): AccessoryTransform {
  const result: AccessoryTransform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  if (kind === 'sword' && (anchor === 'rightHand' || anchor === 'leftHand')) { result.position = [0, -0.08, 0]; result.rotation = [0, 0, -0.45]; }
  if (kind === 'helmet' && anchor === 'head') result.position = [0, 0.12, 0];
  if (kind === 'marker') result.position = [0.42, 0.2, 0];
  if (anchor !== 'scene' && sign < 0) {
    result.position = [-result.position[0], result.position[1], -result.position[2]];
    result.rotation = [-result.rotation[0], result.rotation[1], -result.rotation[2]];
  }
  return result;
}

function createPixelSword(): THREE.Group {
  const group = new THREE.Group();
  const bladeMaterial = new THREE.MeshStandardMaterial({ color: 0x66d9e8, metalness: 0.35, roughness: 0.35 });
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.34, 0.025), bladeMaterial);
  const tip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.07, 0.025), bladeMaterial);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.045, 0.045), new THREE.MeshStandardMaterial({ color: 0x73502c, roughness: 0.8 }));
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.16, 0.045), new THREE.MeshStandardMaterial({ color: 0x35261d, roughness: 1 }));
  blade.position.y = 0.14; tip.position.y = 0.345; tip.rotation.z = Math.PI / 4; guard.position.y = -0.055; handle.position.y = -0.15;
  group.add(blade, tip, guard, handle);
  return group;
}

const HELMET_STRAP_DEFAULT = 0.27;
const HELMET_STRAP_MIN = 0.12;
const HELMET_STRAP_MAX = 0.48;

function createMilitaryHelmet(strapLength = HELMET_STRAP_DEFAULT): THREE.Group {
  const group = new THREE.Group();
  const shell = new THREE.MeshStandardMaterial({ color: 0x46533b, roughness: 0.88, metalness: 0.04, side: THREE.DoubleSide });
  const edge = new THREE.MeshStandardMaterial({ color: 0x151a16, roughness: 0.82, metalness: 0.1 });
  const railMaterial = new THREE.MeshStandardMaterial({ color: 0x252c23, roughness: 0.72, metalness: 0.16 });
  const fabric = new THREE.MeshStandardMaterial({ color: 0x20261f, roughness: 1 });

  // High-cut tactical shell: wider at the temples and extended towards the back.
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.195, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.62), shell);
  dome.scale.set(1.04, 0.82, 1.12);
  dome.position.y = 0.012;

  const lowerBand = new THREE.Mesh(new THREE.TorusGeometry(0.194, 0.011, 8, 36), edge);
  lowerBand.scale.set(1.03, 1.11, 1);
  lowerBand.rotation.x = Math.PI / 2;
  lowerBand.position.y = -0.047;

  // Short front peak and rear shell extension give it a recognisable combat-helmet profile.
  const frontPeak = new THREE.Mesh(new THREE.BoxGeometry(0.245, 0.025, 0.07), shell);
  frontPeak.position.set(0, -0.045, 0.17);
  frontPeak.rotation.x = -0.08;
  const rearGuard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.045, 0.055), shell);
  rearGuard.position.set(0, -0.055, -0.172);
  rearGuard.rotation.x = 0.18;

  // Front NVG shroud. Positive Z is the face side of the avatar.
  const shroud = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.075, 0.018), railMaterial);
  shroud.position.set(0, 0.055, 0.213);
  shroud.rotation.x = -0.16;
  const shroudLock = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.027, 0.024), edge);
  shroudLock.position.set(0, 0.028, 0.228);
  shroudLock.rotation.x = -0.16;

  const topPatch = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.012, 0.115), fabric);
  topPatch.position.set(0, 0.166, 0.01);
  topPatch.rotation.x = -0.02;

  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.05, 0.12), railMaterial);
    rail.position.set(side * 0.196, 0.02, 0.018);
    rail.rotation.z = side * 0.12;
    rail.rotation.y = side * 0.08;

    const railSlot = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.018, 0.07), edge);
    railSlot.position.set(side * 0.211, 0.022, 0.025);
    railSlot.rotation.z = side * 0.12;

    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.008, 12), edge);
    bolt.position.set(side * 0.213, 0.055, 0.02);
    bolt.rotation.z = Math.PI / 2;
    group.add(rail, railSlot, bolt);
  }

  group.add(dome, lowerBand, frontPeak, rearGuard, shroud, shroudLock, topPatch);
  setHelmetStrap(group, strapLength);
  return group;
}

/**
 * Rebuilds the chin strap so it closes `strapLength` below the shell origin.
 * Faces differ a lot in height relative to the head, especially once the
 * helmet is scaled to fit, so a fixed strap ended up across the mouth.
 */
function setHelmetStrap(helmet: THREE.Object3D, strapLength: number): void {
  const previous = helmet.getObjectByName('helmet-chin-strap');
  if (previous) {
    previous.removeFromParent();
    previous.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    });
  }
  const drop = THREE.MathUtils.clamp(strapLength, HELMET_STRAP_MIN, HELMET_STRAP_MAX);
  const strapGroup = new THREE.Group();
  strapGroup.name = 'helmet-chin-strap';
  const fabric = new THREE.MeshStandardMaterial({ color: 0x20261f, roughness: 1 });
  const edge = new THREE.MeshStandardMaterial({ color: 0x151a16, roughness: 0.82, metalness: 0.1 });
  const top = -0.018;
  const chinEnds: THREE.Vector3[] = [];
  for (const side of [-1, 1]) {
    // Runs down beside the jaw and forwards under it to the chin.
    const chinEnd = new THREE.Vector3(side * 0.067, -drop + 0.015, 0.155);
    const strapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.172, top, -0.015),
      new THREE.Vector3(side * 0.16, top - (drop + top) * 0.4, 0.06),
      new THREE.Vector3(side * 0.12, top - (drop + top) * 0.78, 0.125),
      chinEnd
    ]);
    strapGroup.add(new THREE.Mesh(new THREE.TubeGeometry(strapCurve, 16, 0.007, 6, false), fabric));
    chinEnds.push(chinEnd);
  }
  const chinCurve = new THREE.CatmullRomCurve3([chinEnds[0], new THREE.Vector3(0, -drop, 0.165), chinEnds[1]]);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.024, 0.014), edge);
  buckle.position.set(0.055, -drop + 0.012, 0.162);
  buckle.rotation.z = -0.18;
  strapGroup.add(new THREE.Mesh(new THREE.TubeGeometry(chinCurve, 14, 0.009, 6, false), fabric), buckle);
  helmet.add(strapGroup);
}
/** A theme colour from style.css, so the editor follows the selected accent. */
function themeAccent(variable: string, fallback: number): THREE.Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  return new THREE.Color(value || fallback);
}
function createMarker(): THREE.Group {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.12), new THREE.MeshStandardMaterial({ color: 0x806cf0, roughness: 0.55 })), new THREE.AxesHelper(0.42));
  return group;
}

function fileName(path: string): string { return path.split(/[\\/]/).pop()?.replace(/\.(glb|gltf)$/i, '') || ''; }
function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
function isDescendant(object: THREE.Object3D, possibleParent: THREE.Object3D): boolean {
  let parent = object.parent;
  while (parent) { if (parent === possibleParent) return true; parent = parent.parent; }
  return false;
}
