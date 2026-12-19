import * as THREE from 'three';
import { fileUrl } from '../app/file-access';
import { loadModelScene, pickModelFile } from './model-files';
import type { Translate, TranslationKey } from '../locales';
import type { AvatarCollisions, ProjectileOptions, ThrowableKind } from './avatar-collisions';
import { bindSliderRows, moduleButton, moduleHeading, moduleIconButton, moduleSlider, moduleSummary } from './module-ui';

type StoredEntry = Omit<ProjectileOptions, 'kind'> & { id: number; name: string; kind: ThrowableKind | 'custom'; path?: string };
type ThrowableEntry = StoredEntry & { template?: THREE.Object3D };
const storageKey = 'kyntrum-throwable-library';

const presets: Array<Omit<StoredEntry, 'id' | 'name'> & { label: TranslationKey }> = [
  { label: 'throwableBall', kind: 'ball', color: 0xff6577, speed: 2.8, size: 0.075 },
  { label: 'throwableCube', kind: 'cube', color: 0x806cf0, speed: 2.6, size: 0.07 },
  { label: 'throwableStar', kind: 'star', color: 0xffcf55, speed: 3.1, size: 0.09 },
  { label: 'throwableCan', kind: 'can', color: 0x55b8ff, speed: 3.4, size: 0.07 }
];

/** Dependent UI module used to build and launch collision test objects. */
export class ThrowablesPlayground {
  private readonly panel = document.createElement('details');
  private readonly entries: ThrowableEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private nextId = 1;

  constructor(private readonly collisions: AvatarCollisions, private readonly t: Translate) {
    this.panel.className = 'throwables-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = `${moduleSummary('Throwables Playground', 'Avatar Collisions')}
      <p class="hint">${t('throwablesModuleInfo')}</p>
      <div class="throwable-grid module-add-grid">${presets.map((preset, index) => moduleButton('plus', t(preset.label), `data-add-throwable="${index}"`)).join('')}${moduleButton('upload', 'GLB / GLTF', 'data-load-throwable', 'secondary wide')}</div>
      ${moduleHeading(t('throwablesLibrary'), '<span class="module-count" data-throwable-count></span>')}
      <div class="throwable-list module-card-list" data-throwable-list></div>
      ${moduleButton('play', t('launchAllObjects'), 'data-launch-all')}`;
    document.querySelector('.sidebar')?.append(this.panel);
    this.panel.addEventListener('click', (event) => void this.onClick(event));
    void this.restore();
  }

  /** Library entries for modules that launch objects on their own, such as Stream Integrations. */
  library(): Array<{ id: number; name: string }> {
    return this.entries.map(({ id, name }) => ({ id, name }));
  }

  onLibraryChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Launches an entry, a random one when the id is 0 or was deleted, or a default ball when the library is empty. */
  throwObject(id: number): void {
    const entry = this.entries.find((item) => item.id === id) ?? this.entries[Math.floor(Math.random() * this.entries.length)];
    if (entry) this.launch(entry.id);
    else this.collisions.spawnProjectile();
  }

  dispose(): void {
    this.listeners.clear();
    this.collisions.clearProjectiles();
    for (const entry of this.entries) this.disposeTemplate(entry.template);
    this.panel.remove();
  }

  private async onClick(event: Event): Promise<void> {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.dataset.addThrowable !== undefined) this.addPreset(Number(button.dataset.addThrowable));
    if (button.hasAttribute('data-load-throwable')) await this.loadCustom();
    if (button.dataset.launchThrowable) this.launch(Number(button.dataset.launchThrowable));
    if (button.dataset.removeThrowable) {
      const index = this.entries.findIndex((entry) => entry.id === Number(button.dataset.removeThrowable));
      if (index >= 0) {
        this.collisions.clearProjectiles();
        this.disposeTemplate(this.entries.splice(index, 1)[0].template);
      }
      this.persist();
      this.render();
    }
    if (button.hasAttribute('data-launch-all')) for (const entry of this.entries) this.launch(entry.id);
  }

  /** A preset keeps the name it had in the language active when it was added; it is the user's entry from then on. */
  private presetEntry({ label, ...preset }: (typeof presets)[number]): ThrowableEntry {
    return { ...preset, name: this.t(label), id: this.nextId++ };
  }

  private addPreset(index: number): void {
    const preset = presets[index];
    if (!preset || this.entries.length >= 16) return;
    this.entries.push(this.presetEntry(preset));
    this.persist();
    this.render();
  }

  private async loadCustom(): Promise<void> {
    if (this.entries.length >= 16) return;
    const path = await pickModelFile(this.t);
    if (!path) return;
    try {
      const template = await this.loadTemplate(path);
      this.entries.push({ id: this.nextId++, name: fileName(path) || this.t('customObject'), kind: 'custom', path, speed: 2.8, size: 0.085, template });
      this.persist();
      this.render();
    } catch { /* Keep the module usable if an unsupported GLTF is selected. */ }
  }

  private launch(id: number): void {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) return;
    if (entry.kind === 'custom' && entry.template) this.collisions.spawnObject(entry.template.clone(true), { speed: entry.speed, size: entry.size });
    else this.collisions.spawnProjectile(entry as ProjectileOptions);
  }

  private async restore(): Promise<void> {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? '[]') as StoredEntry[];
      for (const definition of stored.slice(0, 16)) {
        const entry: ThrowableEntry = { ...definition };
        this.nextId = Math.max(this.nextId, entry.id + 1);
        if (entry.kind === 'custom' && entry.path) {
          try { entry.template = await this.loadTemplate(entry.path); } catch { continue; }
        }
        this.entries.push(entry);
      }
    } catch { /* Ignore a damaged optional library. */ }
    if (!this.entries.length) this.entries.push(this.presetEntry(presets[0]));
    this.render();
    this.notify();
  }

  private async loadTemplate(path: string): Promise<THREE.Object3D> {
    const object = await loadModelScene(path, fileUrl);
    object.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(object);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const largest = Math.max(size.x, size.y, size.z, 0.0001);
    object.position.sub(center);
    object.scale.setScalar(2 / largest);
    object.updateMatrixWorld(true);
    return object;
  }

  private persist(): void {
    const stored: StoredEntry[] = this.entries.map(({ template: _template, ...entry }) => entry);
    localStorage.setItem(storageKey, JSON.stringify(stored));
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private render(): void {
    const list = this.panel.querySelector<HTMLElement>('[data-throwable-list]');
    if (!list) return;
    const t = this.t;
    list.innerHTML = this.entries.length ? this.entries.map((entry) => `<div class="throwable-item module-card-row"><div class="module-row-head"><span class="module-row-title" title="${escapeAttribute(entry.path ?? entry.name)}">${escapeHtml(entry.name)}</span>${entry.kind === 'custom' ? '<span class="module-tag">3D</span>' : ''}<div class="throwable-actions module-row-actions">${moduleIconButton('play', t('launchObject'), `data-launch-throwable="${entry.id}"`)}${moduleIconButton('trash', t('delete'), `data-remove-throwable="${entry.id}"`, 'danger')}</div></div><div class="throwable-settings">${moduleSlider({ label: t('objectSize'), value: entry.size ?? 0.075, min: 0.035, max: 0.35, step: 0.005, attributes: `data-throwable-size="${entry.id}"` })}${moduleSlider({ label: t('objectSpeed'), value: entry.speed ?? 2.8, min: 0.5, max: 7, step: 0.1, attributes: `data-throwable-speed="${entry.id}"` })}</div></div>`).join('') : `<p class="empty-state">${t('noThrowableObjects')}</p>`;
    const count = this.panel.querySelector<HTMLElement>('[data-throwable-count]');
    if (count) count.textContent = `${this.entries.length} / 16`;
    bindSliderRows(list);
    list.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((input) => input.addEventListener('change', () => {
      const id = Number(input.dataset.throwableSize ?? input.dataset.throwableSpeed);
      const entry = this.entries.find((item) => item.id === id);
      if (!entry || !Number.isFinite(input.valueAsNumber)) return;
      if (input.dataset.throwableSize) entry.size = THREE.MathUtils.clamp(input.valueAsNumber, 0.035, 0.35);
      else entry.speed = THREE.MathUtils.clamp(input.valueAsNumber, 0.5, 7);
      this.persist();
    }));
  }

  private disposeTemplate(template?: THREE.Object3D): void {
    template?.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => material.dispose());
    });
  }
}

function fileName(path: string): string { return path.split(/[\\/]/).pop()?.replace(/\.(glb|gltf)$/i, '') ?? ''; }
function escapeHtml(text: string): string { const element = document.createElement('span'); element.textContent = text; return element.innerHTML; }
function escapeAttribute(text: string): string { return escapeHtml(text).replace(/"/g, '&quot;'); }
