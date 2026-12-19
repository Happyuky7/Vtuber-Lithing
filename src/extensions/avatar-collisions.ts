import * as THREE from 'three';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import type { AvatarRenderer } from '../app/renderer';
import type { VrmLoader } from '../app/vrm-loader';
import type { Translate } from '../locales';
import { bindSliderRows, moduleButton, moduleSlider, moduleSummary } from './module-ui';

export type ThrowableKind = 'ball' | 'cube' | 'star' | 'can';
export interface ProjectileOptions { kind?: ThrowableKind; color?: number; speed?: number; size?: number; }
type Collider = { bone: VRMHumanBoneName; radius: number; worldRadius: number; position: THREE.Vector3; helper: THREE.Mesh };
type Projectile = { object: THREE.Object3D; velocity: THREE.Vector3; angularVelocity: THREE.Vector3; radius: number; life: number };

const colliderSpecs: Array<[VRMHumanBoneName, number]> = [
  ['head', 0.16], ['neck', 0.11], ['chest', 0.21], ['spine', 0.18], ['hips', 0.19],
  ['leftUpperArm', 0.09], ['rightUpperArm', 0.09], ['leftLowerArm', 0.075], ['rightLowerArm', 0.075],
  ['leftHand', 0.07], ['rightHand', 0.07], ['leftUpperLeg', 0.11], ['rightUpperLeg', 0.11],
  ['leftLowerLeg', 0.085], ['rightLowerLeg', 0.085], ['leftFoot', 0.08], ['rightFoot', 0.08]
];

/** Optimized collision service shared by dependent modules and future integrations. */
export class AvatarCollisions {
  private readonly panel: HTMLDetailsElement;
  private readonly helperRoot = new THREE.Group();
  private readonly colliders: Collider[] = [];
  private readonly projectiles: Projectile[] = [];
  private readonly geometryCache = new Map<ThrowableKind, THREE.BufferGeometry>();
  private readonly materialCache = new Map<number, THREE.MeshStandardMaterial>();
  private readonly difference = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly worldScale = new THREE.Vector3(1, 1, 1);
  private accumulator = 0;
  private colliderAccumulator = 0;
  private debugVisible = false;
  private maxProjectiles = THREE.MathUtils.clamp(Number(localStorage.getItem('kyntrum-collision-limit') ?? 32), 1, 100);

  constructor(private readonly renderer: AvatarRenderer, private readonly loader: VrmLoader, private readonly t: Translate) {
    this.helperRoot.name = 'VtuberLithingCollisionHelpers';
    renderer.scene.add(this.helperRoot);
    this.panel = document.createElement('details');
    this.panel.className = 'collision-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = `
      ${moduleSummary('Avatar Collisions', t('optimized'))}
      <p class="hint">${t('collisionModuleInfo')}</p>
      <label class="check"><input data-collision-debug type="checkbox" /> ${t('showCollisionZones')}</label>
      ${moduleSlider({ label: t('objectLimit'), value: this.maxProjectiles, min: 1, max: 100, step: 1, attributes: 'class="collision-limit" data-collision-limit' })}
      <div class="module-status-row"><span class="module-meter" data-collision-count>0 / ${this.maxProjectiles} ${t('objects')}</span>${moduleButton('trash', t('clearObjects'), 'data-collision-clear')}</div>`;
    bindSliderRows(this.panel);
    document.querySelector('.sidebar')?.append(this.panel);
    this.panel.querySelector<HTMLInputElement>('[data-collision-debug]')?.addEventListener('change', (event) => {
      this.debugVisible = (event.target as HTMLInputElement).checked;
      this.helperRoot.visible = this.debugVisible;
    });
    this.panel.querySelector('[data-collision-clear]')?.addEventListener('click', () => this.clearProjectiles());
    this.panel.querySelector<HTMLInputElement>('[data-collision-limit]')?.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      this.maxProjectiles = THREE.MathUtils.clamp(Math.round(input.valueAsNumber || 32), 1, 100);
      input.value = String(this.maxProjectiles);
      localStorage.setItem('kyntrum-collision-limit', String(this.maxProjectiles));
      while (this.projectiles.length > this.maxProjectiles) this.removeProjectile(0);
      this.updateCount();
    });
    this.helperRoot.visible = false;
    this.rebuildColliders();
  }

  onAvatarLoaded(): void { this.rebuildColliders(); }
  beforeAvatarLoad(): void { this.clearColliders(); }

  update(delta: number): void {
    if (!this.loader.vrm || this.projectiles.length === 0 && !this.debugVisible) return;
    this.accumulator = Math.min(this.accumulator + delta, 0.05);
    this.colliderAccumulator += delta;
    if (this.colliderAccumulator >= 1 / 30) {
      this.refreshColliders();
      this.colliderAccumulator %= 1 / 30;
    }
    const step = 1 / 60;
    while (this.accumulator >= step) {
      this.stepPhysics(step);
      this.accumulator -= step;
    }
  }

  /** Stable public API for Twitch, donation, bot, API and bundled test modules. */
  spawnProjectile(options: ProjectileOptions = {}): void {
    if (this.projectiles.length >= this.maxProjectiles) this.removeProjectile(0);
    const kind = options.kind ?? 'ball';
    const size = THREE.MathUtils.clamp(options.size ?? 0.075, 0.035, 0.22);
    const color = options.color ?? 0xff6b78;
    const mesh = new THREE.Mesh(this.geometry(kind), this.material(color));
    mesh.castShadow = false;
    this.spawnObject(mesh, { speed: options.speed, size }, kind === 'cube' ? 0.82 : 1);
  }

  /** Launches a caller-owned clone. Custom-model modules can use this without coupling to the physics internals. */
  spawnObject(object: THREE.Object3D, options: Omit<ProjectileOptions, 'kind' | 'color'> = {}, radiusScale = 1): void {
    if (this.projectiles.length >= this.maxProjectiles) this.removeProjectile(0);
    const size = THREE.MathUtils.clamp(options.size ?? 0.075, 0.035, 0.35);
    object.scale.multiplyScalar(size);
    object.position.set((Math.random() - 0.5) * 1.15, 0.85 + Math.random() * 0.9, 2.2);
    const speed = THREE.MathUtils.clamp(options.speed ?? 2.8, 0.5, 7);
    this.renderer.scene.add(object);
    this.projectiles.push({
      object,
      velocity: new THREE.Vector3((Math.random() - 0.5) * 0.45, 0.12 + Math.random() * 0.18, -speed),
      angularVelocity: new THREE.Vector3(Math.random() * 4, Math.random() * 5, Math.random() * 3),
      radius: size * radiusScale,
      life: 8
    });
    this.updateCount();
  }

  clearProjectiles(): void { while (this.projectiles.length) this.removeProjectile(this.projectiles.length - 1); }
  get activeProjectileCount(): number { return this.projectiles.length; }

  dispose(): void {
    this.clearProjectiles();
    this.clearColliders();
    this.geometryCache.forEach((geometry) => geometry.dispose());
    this.materialCache.forEach((material) => material.dispose());
    this.geometryCache.clear();
    this.materialCache.clear();
    this.helperRoot.removeFromParent();
    this.panel.remove();
  }

  private refreshColliders(): void {
    const vrm = this.loader.vrm;
    if (!vrm) return;
    vrm.scene.getWorldScale(this.worldScale);
    const scale = Math.max(Math.abs(this.worldScale.x), Math.abs(this.worldScale.y), Math.abs(this.worldScale.z));
    for (const collider of this.colliders) {
      const node = vrm.humanoid?.getNormalizedBoneNode(collider.bone);
      if (!node) continue;
      node.getWorldPosition(collider.position);
      collider.worldRadius = collider.radius * scale;
      if (this.debugVisible) {
        collider.helper.position.copy(collider.position);
        collider.helper.scale.setScalar(collider.worldRadius);
      }
    }
  }

  private stepPhysics(delta: number): void {
    for (let index = this.projectiles.length - 1; index >= 0; index--) {
      const projectile = this.projectiles[index];
      projectile.life -= delta;
      projectile.velocity.y -= 1.9 * delta;
      projectile.object.position.addScaledVector(projectile.velocity, delta);
      projectile.object.rotation.x += projectile.angularVelocity.x * delta;
      projectile.object.rotation.y += projectile.angularVelocity.y * delta;
      projectile.object.rotation.z += projectile.angularVelocity.z * delta;
      for (const collider of this.colliders) {
        this.difference.subVectors(projectile.object.position, collider.position);
        const minimum = collider.worldRadius + projectile.radius;
        const distanceSq = this.difference.lengthSq();
        if (distanceSq >= minimum * minimum) continue;
        this.normal.copy(distanceSq > 0.000001 ? this.difference : THREE.Object3D.DEFAULT_UP).normalize();
        projectile.object.position.copy(collider.position).addScaledVector(this.normal, minimum);
        if (projectile.velocity.dot(this.normal) < 0) projectile.velocity.reflect(this.normal).multiplyScalar(0.58);
        projectile.angularVelocity.multiplyScalar(0.88);
      }
      if (projectile.life <= 0 || projectile.object.position.y < -3 || Math.abs(projectile.object.position.z) > 8) this.removeProjectile(index);
    }
  }

  private geometry(kind: ThrowableKind): THREE.BufferGeometry {
    const cached = this.geometryCache.get(kind);
    if (cached) return cached;
    const geometry = kind === 'cube' ? new THREE.BoxGeometry(2, 2, 2)
      : kind === 'star' ? new THREE.OctahedronGeometry(1, 0)
      : kind === 'can' ? new THREE.CylinderGeometry(0.62, 0.62, 1.8, 10)
      : new THREE.IcosahedronGeometry(1, 1);
    this.geometryCache.set(kind, geometry);
    return geometry;
  }

  private material(color: number): THREE.MeshStandardMaterial {
    const cached = this.materialCache.get(color);
    if (cached) return cached;
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.08 });
    this.materialCache.set(color, material);
    return material;
  }

  private rebuildColliders(): void {
    this.clearColliders();
    const vrm = this.loader.vrm;
    if (!vrm) return;
    const geometry = new THREE.SphereGeometry(1, 8, 6);
    const material = new THREE.MeshBasicMaterial({ color: 0x50e3a4, wireframe: true, transparent: true, opacity: 0.42, depthTest: false });
    for (const [bone, radius] of colliderSpecs) {
      if (!vrm.humanoid?.getNormalizedBoneNode(bone)) continue;
      const helper = new THREE.Mesh(geometry, material);
      helper.renderOrder = 50;
      this.helperRoot.add(helper);
      this.colliders.push({ bone, radius, worldRadius: radius, position: new THREE.Vector3(), helper });
    }
    this.refreshColliders();
  }

  private clearColliders(): void {
    const geometry = this.colliders[0]?.helper.geometry;
    const material = this.colliders[0]?.helper.material as THREE.Material | undefined;
    for (const collider of this.colliders) collider.helper.removeFromParent();
    geometry?.dispose();
    material?.dispose();
    this.colliders.length = 0;
  }

  private removeProjectile(index: number): void {
    const [projectile] = this.projectiles.splice(index, 1);
    projectile?.object.removeFromParent();
    this.updateCount();
  }

  private updateCount(): void {
    const output = this.panel.querySelector<HTMLElement>('[data-collision-count]');
    if (output) output.textContent = `${this.projectiles.length} / ${this.maxProjectiles} ${this.t('objects')}`;
  }
}
