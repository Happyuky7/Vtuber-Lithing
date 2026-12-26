import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMExpressionMaterialColorBind, VRMLoaderPlugin, VRMUtils, type MToonMaterial, type VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { repairFacetedNormals } from './normal-repair';
import { isStudioExpression, STUDIO_PREVIEW_EXPRESSION } from './custom-expressions';
import type { LightingMode } from './lighting-presets';
import type { AvatarRenderer } from './renderer';
import { defaultSettings, type AvatarTransform, type CameraFraming, type LightingSettings } from './settings';
import { settleSpringBones } from './spring-bones';
import { normalizedAxisSign, relaxedArmPose } from './vrm-axes';

export interface AvatarExpressionInfo {
  name: string;
  type: 'preset' | 'custom';
  /** Made in the Expression Studio. */
  studio?: boolean;
}

export class VrmLoadCancelledError extends Error {
  override name = 'VrmLoadCancelledError';
}

interface OriginalMToonLighting {
  toony: number;
  giEqualization: number;
  color: THREE.Color;
  shade: THREE.Color;
}

const clothingMaterial = /cloth|clothes|outfit|dress|shirt|skirt|pants|shorts|coat|jacket|hood|sock|shoe|boot|glove|hair|accessory|髪|服|衣装|靴/i;
const skinMaterial = /skin|face|body|head|neck|arm|leg|hand|foot|ear|nose|肌|顔|素体|首|腕|脚|手/i;
const faceMaterial = /face|head|facial|顔|頭/i;

function isSkinLikeMaterial(mesh: THREE.Mesh, material: THREE.Material, color: THREE.Color): boolean {
  const label = `${mesh.name} ${material.name}`;
  if (clothingMaterial.test(label)) return false;
  if (skinMaterial.test(label)) return true;
  // Fallback for exports with generic material names. It intentionally accepts
  // only warm, reasonably bright colors so black clothes and colored hair stay
  // on the neutral path.
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  return max > 0.45 && color.r >= color.g && color.g >= color.b && max - min > 0.035;
}

/**
 * A face by its name, or (for exports whose face material has an unrelated name) a mesh
 * primitive that the avatar's preset expressions actually move (see expressionDrivenMeshes).
 */
function isFaceLikeMaterial(mesh: THREE.Mesh, material: THREE.Material, expressionDriven: ReadonlySet<THREE.Object3D>): boolean {
  const label = `${mesh.name} ${material.name}`;
  return (faceMaterial.test(label) || expressionDriven.has(mesh)) && !/eye|eyes|瞳|目/i.test(label);
}

interface HybridShaderState {
  value: number;
}

function installHybridSkinShader(material: MToonMaterial): HybridShaderState {
  const existing = material.userData.kyntrumHybridShaderState as HybridShaderState | undefined;
  if (existing) return existing;
  const state: HybridShaderState = { value: 0 };
  const originalCompile = material.onBeforeCompile.bind(material);
  const originalCacheKey = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    originalCompile(shader, renderer);
    shader.uniforms.kyntrumHybridSkin = state;
    shader.fragmentShader = `uniform float kyntrumHybridSkin;\n${shader.fragmentShader}`;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <colorspace_fragment>',
      `
      if (kyntrumHybridSkin > 0.5) {
        // Type 6 uses neutral scene lights for clothing. Compensate the skin's
        // lower illumination without the orange multiplier that made it look
        // bronzed, then apply the exact linear-output curve used by type 5.
        vec3 bodyGain = vec3(1.12, 1.10, 1.08);
        vec3 faceGain = vec3(1.24, 1.20, 1.17);
        vec3 hybridGain = mix(bodyGain, faceGain, step(1.5, kyntrumHybridSkin));
        vec3 hybridColor = clamp(gl_FragColor.rgb * hybridGain, 0.0, 1.0);
        vec3 lowPart = hybridColor / 12.92;
        vec3 highPart = pow((hybridColor + 0.055) / 1.055, vec3(2.4));
        gl_FragColor.rgb = mix(lowPart, highPart, step(vec3(0.04045), hybridColor));
      }
      #include <colorspace_fragment>`
    );
  };
  material.customProgramCacheKey = () => `${originalCacheKey()}:kyntrum-hybrid-skin-v1`;
  material.userData.kyntrumHybridShaderState = state;
  material.needsUpdate = true;
  return state;
}

export type ShadingRepair = 'standard' | 'extended';

export class VrmLoader {
  /** Read at load time; changing it takes effect when the avatar is loaded again. */
  shadingRepair: ShadingRepair = 'standard';

  private current?: VRM;
  /** Format correction supplied by three-vrm: PI for VRM 0.x, zero for VRM 1.x. */
  private formatFacingOffset = 0;
  /** Local head pivot. Root rotations around the feet otherwise push the avatar out of frame. */
  private headPivot = new THREE.Vector3(0, 1.5, 0);
  private readonly loader = new GLTFLoader();
  private restArmAngle = 68;
  private appliedLightingSignature = '';
  private loadRequestId = 0;
  private transform: AvatarTransform = {
    positionX: 0,
    positionY: -0.08,
    positionZ: 0,
    scale: 1,
    rotationX: defaultSettings.avatarTransform.rotationX,
    rotationY: 0
    , rotationZ: 0
  };

  constructor(private readonly avatarRenderer: AvatarRenderer) {
    this.loader.register((parser) => new VRMLoaderPlugin(parser));
  }

  get vrm(): VRM | undefined {
    return this.current;
  }

  async load(url: string): Promise<VRM> {
    const requestId = ++this.loadRequestId;
    if (this.current) {
      this.avatarRenderer.scene.remove(this.current.scene);
      VRMUtils.deepDispose(this.current.scene);
      this.current = undefined;
    }
    const gltf = await this.loader.loadAsync(url);
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (requestId !== this.loadRequestId) {
      VRMUtils.deepDispose(vrm?.scene ?? gltf.scene);
      throw new VrmLoadCancelledError();
    }
    if (!vrm) throw new Error('The selected file does not contain a valid VRM avatar.');
    VRMUtils.rotateVRM0(vrm);
    this.formatFacingOffset = vrm.scene.rotation.y;
    this.applyRelaxedPose(vrm);
    vrm.scene.updateMatrixWorld(true);
    const head = vrm.humanoid?.getRawBoneNode('head');
    if (head) this.headPivot.copy(vrm.scene.worldToLocal(head.getWorldPosition(new THREE.Vector3())));
    this.smoothGeometryNormals(vrm);
    if (this.shadingRepair === 'extended') linearizeVrm0ColorBinds(vrm);
    this.applyTransform(vrm);
    // The spring bones were set up before the VRM 0.x half turn and the transform above moved the
    // avatar: without this their tips swing back towards where it was (a shirt hem flipped up).
    settleSpringBones(vrm);
    this.springTime = 0;
    this.avatarRenderer.scene.add(vrm.scene);
    this.current = vrm;
    this.appliedLightingSignature = '';
    return vrm;
  }

  /**
   * Puts the spring bones back at rest where the avatar stands now. Call it after placing the avatar
   * somewhere else in one go (centering, the preview view and back), not during a drag.
   */
  settleSpringBones(): void {
    settleSpringBones(this.current);
  }

  cancelPendingLoad(): void {
    this.loadRequestId++;
  }

  setTransform(transform: AvatarTransform): void {
    this.transform = transform;
    if (this.current) {
      this.applyTransform(this.current);
    }
  }

  /**
   * Updates the avatar for this frame. With `springRate` (Hz) the spring bones (hair, clothes) step
   * at most that often, with the time since their last step; between steps they ride along with the
   * bones they hang from. On a heavy avatar they are the costliest part of the update.
   */
  update(delta: number, springBones = true, springRate = 0): void {
    const vrm = this.current;
    if (!vrm) return;
    this.springTime += delta;
    const springDue = springBones && (springRate <= 0 || this.springTime >= 1 / springRate - 0.0005);
    if (springDue) {
      vrm.update(Math.min(this.springTime, 0.1));
      this.springTime = 0;
      return;
    }
    vrm.humanoid?.update();
    // Everything vrm.update() does but the springs (without spring bones, as before: no look-at or constraints).
    if (springBones) vrm.lookAt?.update(delta);
    else this.springTime = 0;
    vrm.expressionManager?.update();
    if (springBones) vrm.nodeConstraintManager?.update();
    for (const material of vrm.materials ?? []) (material as THREE.Material & { update?: (delta: number) => void }).update?.(delta);
  }
  private springTime = 0;

  resetPose(): void {
    if (this.current) {
      this.applyRelaxedPose(this.current);
      this.applyTransform(this.current);
      this.current.scene.updateMatrixWorld(true);
    }
  }

  setRestArmAngle(angle: number): void {
    this.restArmAngle = THREE.MathUtils.clamp(angle, 15, 88);
    if (this.current) this.applyRelaxedPose(this.current);
  }

  getCenteredTransform(targetHeight: number): AvatarTransform {
    if (!this.current?.humanoid) return { ...this.transform, positionX: 0, positionY: -0.08, positionZ: 0 };
    this.current.scene.updateMatrixWorld(true);
    const head = this.current.humanoid.getRawBoneNode('head');
    if (!head) return { ...this.transform, positionX: 0, positionY: -0.08, positionZ: 0 };
    const headPosition = head.getWorldPosition(new THREE.Vector3());
    return {
      ...this.transform,
      positionX: this.transform.positionX - headPosition.x,
      positionY: this.transform.positionY + targetHeight - headPosition.y,
      // Centering is framing only: never alter depth, scale or orientation.
      positionZ: this.transform.positionZ
    };
  }

  getPreviewView(): { transform: AvatarTransform; framing: CameraFraming } {
    const transform: AvatarTransform = { ...defaultSettings.avatarTransform, positionX: 0, positionY: 0, positionZ: 0, scale: 1 };
    if (!this.current) return { transform, framing: { height: 0.9, distance: 2.8, fov: 30 } };
    this.setTransform(transform);
    this.current.scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(this.current.scene);
    if (bounds.isEmpty()) return { transform, framing: { height: 0.9, distance: 2.8, fov: 30 } };
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    transform.positionX = -center.x;
    transform.positionY = -center.y;
    this.setTransform(transform);
    const fov = 30;
    const halfFov = THREE.MathUtils.degToRad(fov / 2);
    const aspect = Math.max(0.35, this.avatarRenderer.camera.aspect);
    const verticalDistance = size.y * 0.5 / Math.tan(halfFov);
    const horizontalDistance = size.x * 0.5 / (Math.tan(halfFov) * aspect);
    const distance = THREE.MathUtils.clamp(Math.max(verticalDistance, horizontalDistance) * 1.18, 0.8, 8);
    return { transform, framing: { height: 0, distance, fov } };
  }

  getExpressions(): AvatarExpressionInfo[] {
    const manager = this.current?.expressionManager;
    if (!manager) return [];
    const presetNames = new Set(Object.keys(manager.presetExpressionMap));
    return manager.expressions.filter((expression) => expression.expressionName !== STUDIO_PREVIEW_EXPRESSION).map((expression) => ({
      name: expression.expressionName,
      type: presetNames.has(expression.expressionName) ? 'preset' : 'custom',
      ...(isStudioExpression(expression) ? { studio: true } : {})
    }));
  }

  setMaterialLighting(lighting: LightingSettings): void {
    const signature = `${lighting.mode ?? 'type1'}:${lighting.toonSoftness}:${lighting.darkClothesLift}`;
    if (signature === this.appliedLightingSignature) return;
    this.appliedLightingSignature = signature;
    const expressionDriven = this.current ? expressionDrivenMeshes(this.current) : new Set<THREE.Object3D>();
    this.current?.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!material || !('isMToonMaterial' in material)) continue;
        const mtoon = material as MToonMaterial;
        const storedOriginal = material.userData.kyntrumOriginalLighting as OriginalMToonLighting | undefined;
        const original = storedOriginal?.color ? storedOriginal : {
          toony: mtoon.shadingToonyFactor,
          giEqualization: mtoon.giEqualizationFactor,
          color: mtoon.color.clone(),
          shade: mtoon.shadeColorFactor.clone()
        };
        material.userData.kyntrumOriginalLighting = original;
        // Always restore authored colors first so switching presets never stacks
        // the hybrid adjustment frame after frame.
        mtoon.color.copy(original.color);
        const skinLike = isSkinLikeMaterial(object, material, original.color);
        const originalMap = material.userData.kyntrumOriginalMap as THREE.Texture | null | undefined ?? mtoon.map;
        material.userData.kyntrumOriginalMap = originalMap;
        if (mtoon.map !== originalMap) {
          mtoon.map = originalMap;
          mtoon.needsUpdate = true;
        }
        installHybridSkinShader(mtoon).value = lighting.mode === 'type6' && skinLike
          ? isFaceLikeMaterial(object, material, expressionDriven) ? 2 : 1
          : 0;
        // Never reinterpret the skin texture's color space here. Doing so clips
        // its midtones and makes pale avatars look like flat white paper.
        const map = mtoon.map;
        if (map) {
          const originalColorSpace = map.userData.kyntrumOriginalColorSpace as THREE.ColorSpace | undefined ?? map.colorSpace;
          map.userData.kyntrumOriginalColorSpace = originalColorSpace;
          if (map.colorSpace !== originalColorSpace) {
            map.colorSpace = originalColorSpace;
            map.needsUpdate = true;
          }
        }

        // The saved defaults are the neutral point. This keeps the MToon values
        // authored in the VRM while
        // still allowing the two UI sliders to deliberately alter the look.
        const neutralSoftness = defaultSettings.lighting.toonSoftness;
        const requestedSoftness = THREE.MathUtils.clamp(lighting.toonSoftness, 0, 1);
        const softnessTarget = requestedSoftness < neutralSoftness ? 1 : 0;
        const softnessAmount = requestedSoftness < neutralSoftness
          ? (neutralSoftness - requestedSoftness) / Math.max(0.001, neutralSoftness)
          : (requestedSoftness - neutralSoftness) / Math.max(0.001, 1 - neutralSoftness);
        const litLuminance = Math.max(0.001, colorLuminance(mtoon.color));
        const shadeRatio = THREE.MathUtils.clamp(colorLuminance(original.shade) / litLuminance, 0, 1);
        const excessiveShade = THREE.MathUtils.smoothstep(1 - shadeRatio, 0.38, 0.85);
        const neutralLift = defaultSettings.lighting.darkClothesLift;
        const requestedLift = THREE.MathUtils.clamp(
          (lighting.darkClothesLift - neutralLift) / Math.max(0.001, 0.8 - neutralLift),
          0,
          1
        );
        const adaptiveLift = requestedLift * THREE.MathUtils.lerp(0.25, 0.65, excessiveShade);

        mtoon.shadingToonyFactor = THREE.MathUtils.lerp(original.toony, softnessTarget, softnessAmount);
        mtoon.giEqualizationFactor = original.giEqualization;
        mtoon.shadeColorFactor.copy(original.shade).lerp(mtoon.color, adaptiveLift);
        // Some VRM0 exports author a bright shade factor over a dark lit factor.
        // This optional mode caps that inversion while retaining the shade hue.
        if (lighting.mode === 'type3') {
          const shadeLuminance = colorLuminance(mtoon.shadeColorFactor);
          const limit = colorLuminance(mtoon.color) * 0.95;
          if (shadeLuminance > limit && shadeLuminance > 0) mtoon.shadeColorFactor.multiplyScalar(limit / shadeLuminance);
        }
      }
    });
  }

  getLightingRecommendation(): LightingMode {
    let invertedShade = false;
    let deepShade = false;
    this.current?.scene.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (!material || !('isMToonMaterial' in material)) continue;
        const mtoon = material as MToonMaterial;
        const original = material.userData.kyntrumOriginalLighting as OriginalMToonLighting | undefined;
        const lit = colorLuminance(mtoon.color);
        const shade = colorLuminance(original?.shade ?? mtoon.shadeColorFactor);
        if (lit > 0.005 && shade > lit * 1.5) invertedShade = true;
        if (lit > 0.005 && shade < lit * 0.25) deepShade = true;
      }
    });
    return invertedShade ? 'type3' : deepShade ? 'type2' : 'type1';
  }

  private applyTransform(vrm: VRM): void {
    vrm.scene.scale.setScalar(this.transform.scale);
    // Preserve three-vrm's per-format correction. Overwriting this value makes
    // either VRM 0.x or VRM 1.x load backwards depending on the model version.
    const rotation = new THREE.Euler(
      THREE.MathUtils.degToRad(this.transform.rotationX),
      this.formatFacingOffset + THREE.MathUtils.degToRad(this.transform.rotationY),
      THREE.MathUtils.degToRad(this.transform.rotationZ),
      'YXZ'
    );
    vrm.scene.rotation.copy(rotation);

    // Keep the head in place while the user rotates the avatar, instead of
    // rotating the whole model around its feet.
    const scaledPivot = this.headPivot.clone().multiplyScalar(this.transform.scale);
    const neutralPivot = scaledPivot.clone().applyEuler(new THREE.Euler(0, this.formatFacingOffset, 0, 'YXZ'));
    const rotatedPivot = scaledPivot.clone().applyEuler(rotation);
    vrm.scene.position.set(
      this.transform.positionX + neutralPivot.x - rotatedPivot.x,
      this.transform.positionY + neutralPivot.y - rotatedPivot.y,
      this.transform.positionZ + neutralPivot.z - rotatedPivot.z
    );
  }

  private applyRelaxedPose(vrm: VRM): void {
    const humanoid = vrm.humanoid;
    if (!humanoid) return;
    humanoid.resetNormalizedPose();
    // A gentle A-pose avoids displaying the rig's authoring T-pose while keeping the model portable.
    // Written for VRM 0.x axes; VRM 1.0 rigs face the other way (see vrm-axes.ts), else the arms go up.
    humanoid.setNormalizedPose(relaxedArmPose(this.restArmAngle, normalizedAxisSign(vrm)));
  }

  private smoothGeometryNormals(vrm: VRM): void {
    const facial = this.shadingRepair === 'extended' ? facialMeshes(vrm) : new Set<THREE.Object3D>();
    vrm.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      try {
        const geometry = object.geometry.clone();
        smoothNormalsAcrossSeams(geometry, this.shadingRepair === 'extended' && !facial.has(object));
        object.geometry = geometry;
      } catch (error) {
        console.warn(`Could not smooth the normals for ${object.name || 'mesh'}.`, error);
      }
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!material || !('flatShading' in material)) continue;
        (material as THREE.MeshStandardMaterial).flatShading = false;
        material.needsUpdate = true;
      }
    });
  }

}

function colorLuminance(color: THREE.Color): number {
  return color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
}

/**
 * VRM 0.x stores the colors an expression applies to a material (`materialValues`, e.g. a hood
 * that a custom expression shows by setting its `_Color`) as sRGB, like every Unity color.
 * three-vrm converts the material's own colors to linear but builds these binds with
 * `Color.fromArray`, so the target lands too bright: 0.2 sRGB becomes 0.2 linear, a mid grey
 * instead of near black. Convert the targets and rebuild the deltas three-vrm precomputed.
 */
function linearizeVrm0ColorBinds(vrm: VRM): void {
  if (vrm.meta?.metaVersion !== '0') return;
  for (const expression of vrm.expressionManager?.expressions ?? []) {
    const binds = (expression as unknown as { _binds?: unknown[] })._binds ?? [];
    for (const bind of binds) {
      if (!(bind instanceof VRMExpressionMaterialColorBind)) continue;
      const state = (bind as unknown as { _state?: { color?: { initialValue: THREE.Color; deltaValue: THREE.Color } | null } })._state?.color;
      if (!state) continue;
      bind.targetValue.convertSRGBToLinear();
      state.deltaValue.copy(bind.targetValue).sub(state.initialValue);
    }
  }
}

/** Meshes a preset (facial) expression drives; extended shading repair never touches them. */
function facialMeshes(vrm: VRM): Set<THREE.Object3D> {
  const meshes = new Set<THREE.Object3D>();
  for (const expression of Object.values(vrm.expressionManager?.presetExpressionMap ?? {})) {
    // three-vrm keeps the binds private; each morph-target bind lists the primitives it drives.
    const binds = (expression as unknown as { _binds?: Array<{ primitives?: THREE.Object3D[] }> })._binds ?? [];
    for (const bind of binds) for (const primitive of bind.primitives ?? []) meshes.add(primitive);
  }
  return meshes;
}

/**
 * Mesh primitives whose vertices a preset expression's morph target really moves. glTF gives
 * every primitive of a mesh the same morph targets, so the body primitive of a one-mesh avatar
 * is bound too, with all-zero deltas: only the ones that move are the face. Cached per avatar.
 */
const expressionDrivenCache = new WeakMap<VRM, Set<THREE.Object3D>>();
function expressionDrivenMeshes(vrm: VRM): Set<THREE.Object3D> {
  const cached = expressionDrivenCache.get(vrm);
  if (cached) return cached;
  const meshes = new Set<THREE.Object3D>();
  for (const expression of Object.values(vrm.expressionManager?.presetExpressionMap ?? {})) {
    const binds = (expression as unknown as { _binds?: Array<{ primitives?: THREE.Mesh[]; index?: number }> })._binds ?? [];
    for (const bind of binds) {
      if (typeof bind.index !== 'number') continue;
      for (const primitive of bind.primitives ?? []) {
        if (meshes.has(primitive)) continue;
        const target = primitive.geometry?.morphAttributes.position?.[bind.index];
        if (target && morphMoves(target.array)) meshes.add(primitive);
      }
    }
  }
  expressionDrivenCache.set(vrm, meshes);
  return meshes;
}

function morphMoves(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i++) if (Math.abs(values[i]) > 1e-5) return true;
  return false;
}

function smoothNormalsAcrossSeams(geometry: THREE.BufferGeometry, extended: boolean): void {
  const positions = geometry.getAttribute('position');
  if (!positions) return;
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  if (repairFacetedNormals(geometry, extended)) return;
  // Morph normals and normal-map tangents were authored against these normals.
  // Keep that basis intact instead of changing only its base component.
  if (geometry.getAttribute('tangent') || geometry.morphAttributes.normal?.length) return;
  const authored = geometry.getAttribute('normal');
  const skinIndices = geometry.getAttribute('skinIndex');
  const skinWeights = geometry.getAttribute('skinWeight');
  const groups = new Map<string, number[]>();
  for (let i = 0; i < positions.count; i++) {
    let key = `${Math.round(positions.getX(i) * 100000)},${Math.round(positions.getY(i) * 100000)},${Math.round(positions.getZ(i) * 100000)}`;
    // Coincident vertices can belong to different moving surfaces.
    if (skinIndices && skinWeights) {
      for (let j = 0; j < 4; j++) key += `:${skinIndices.getComponent(i, j)}:${skinWeights.getComponent(i, j)}`;
    }
    for (const morph of geometry.morphAttributes.position ?? []) {
      key += `:${morph.getX(i)}:${morph.getY(i)}:${morph.getZ(i)}`;
    }
    const group = groups.get(key) ?? [];
    group.push(i);
    groups.set(key, group);
  }
  const normals = new Float32Array(positions.count * 3);
  const original = new THREE.Vector3();
  const candidate = new THREE.Vector3();
  const sum = new THREE.Vector3();
  for (const group of groups.values()) {
    for (const i of group) {
      original.fromBufferAttribute(authored, i).normalize();
      sum.copy(original);
      for (const j of group) {
        if (j === i) continue;
        candidate.fromBufferAttribute(authored, j).normalize();
        // Smooth shallow seams, preserving intentional folds and opposite sides.
        if (original.dot(candidate) > Math.cos(Math.PI / 6)) sum.add(candidate);
      }
      sum.normalize().toArray(normals, i * 3);
    }
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
}
