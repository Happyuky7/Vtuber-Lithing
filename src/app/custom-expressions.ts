import * as THREE from 'three';
import { VRMExpression, VRMExpressionMaterialColorBind, VRMExpressionMorphTargetBind, type VRM, type VRMExpressionBind } from '@pixiv/three-vrm';

/**
 * Expressions made in the Expression Studio. They are registered on the VRM as
 * ordinary custom expressions, so tracking, key bindings, hand gestures,
 * extensions and the automatic mapping all treat them like the VRM's own.
 */
export interface CustomExpressionDefinition {
  id: string;
  name: string;
  /** Morph targets by mesh key (see listMorphMeshes) and morph name, weight 0-1. */
  morphs: Array<{ mesh: string; morph: string; weight: number }>;
  /** Existing VRM expressions used as ingredients, weight 0-1. */
  expressions: Array<{ name: string; weight: number }>;
  /** Material base color the expression blends to at full weight. */
  materials: Array<{ material: string; color: string }>;
  /** Whether blinks, the mouth and the look-at presets are held off while this expression shows (VRM override). */
  overrideBlink: 'none' | 'blend' | 'block';
  overrideMouth: 'none' | 'blend' | 'block';
  overrideLookAt: 'none' | 'blend' | 'block';
}

/** Name of the expression the studio previews unsaved edits with. Never listed or saved. */
export const STUDIO_PREVIEW_EXPRESSION = '__expressionStudioPreview';
const STUDIO_FLAG = 'vtuberLithingStudioExpression';

export interface MorphMesh {
  /** Stable name for saving: the glTF mesh's name, numbered if several share it. */
  key: string;
  /** Every primitive of the mesh; they share one list of morph targets. */
  primitives: THREE.Mesh[];
  /** Morph names in index order. */
  morphs: string[];
}

/**
 * Meshes with morph targets. A glTF mesh with several primitives loads as a
 * group of THREE.Mesh siblings that share the morph list, so they are one entry.
 */
export function listMorphMeshes(vrm: VRM): MorphMesh[] {
  const result: MorphMesh[] = [];
  const byOwner = new Map<THREE.Object3D, MorphMesh>();
  const used = new Map<string, number>();
  vrm.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences?.length) return;
    const parent = mesh.parent;
    const grouped = parent && parent.type === 'Group' && parent.children.length > 1 && parent.children.every((child) => (child as THREE.Mesh).isMesh);
    const owner = grouped ? parent : mesh;
    const existing = byOwner.get(owner);
    if (existing) { existing.primitives.push(mesh); return; }
    const morphs: string[] = [];
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) morphs[index] = name;
    for (let index = 0; index < morphs.length; index++) morphs[index] ??= String(index);
    const base = owner.name || mesh.name || 'Mesh';
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const entry = { key: count > 1 ? `${base} #${count}` : base, primitives: [mesh], morphs };
    byOwner.set(owner, entry);
    result.push(entry);
  });
  return result;
}

/** Materials whose base color an expression can change, by unique name. */
export function listColorMaterials(vrm: VRM): Array<{ name: string; materials: THREE.Material[]; color: string }> {
  const byName = new Map<string, { name: string; materials: THREE.Material[]; color: string }>();
  vrm.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const color = (material as THREE.Material & { color?: THREE.Color }).color;
      if (!material?.name || !color?.isColor) continue;
      // Outline passes of MToon are copies of the same material.
      if ((material as THREE.Material & { isOutline?: boolean }).isOutline || /\(Outline\)$/.test(material.name)) continue;
      const entry = byName.get(material.name) ?? { name: material.name, materials: [], color: `#${color.clone().convertLinearToSRGB().getHexString()}` };
      if (!entry.materials.includes(material)) entry.materials.push(material);
      byName.set(material.name, entry);
    }
  });
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Plays another expression's binds at a fraction of its weight. */
class ScaledBind implements VRMExpressionBind {
  constructor(private readonly source: VRMExpressionBind, private readonly scale: number) {}
  applyWeight(weight: number): void { this.source.applyWeight(weight * this.scale); }
  clearAppliedWeight(): void { this.source.clearAppliedWeight(); }
}

/** Builds the expression for `definition`; returns undefined when it would drive nothing. */
export function buildExpression(vrm: VRM, definition: CustomExpressionDefinition, name = definition.name, meshes = listMorphMeshes(vrm)): VRMExpression {
  const expression = new VRMExpression(name);
  expression.userData[STUDIO_FLAG] = definition.id;
  expression.overrideBlink = definition.overrideBlink;
  expression.overrideMouth = definition.overrideMouth;
  expression.overrideLookAt = definition.overrideLookAt;
  const meshByKey = new Map(meshes.map((mesh) => [mesh.key, mesh]));
  for (const morph of definition.morphs) {
    const mesh = meshByKey.get(morph.mesh);
    const index = mesh?.morphs.indexOf(morph.morph) ?? -1;
    if (!mesh || index < 0 || !(morph.weight > 0)) continue;
    expression.addBind(new VRMExpressionMorphTargetBind({ primitives: mesh.primitives, index, weight: Math.min(1, morph.weight) }));
  }
  const manager = vrm.expressionManager;
  for (const ingredient of definition.expressions) {
    const source = manager?.getExpression(ingredient.name);
    // Studio expressions are not ingredients of each other: that could loop.
    if (!source || source.userData[STUDIO_FLAG] || !(ingredient.weight > 0)) continue;
    for (const bind of source.binds) expression.addBind(new ScaledBind(bind, Math.min(1, ingredient.weight)));
  }
  if (definition.materials.length) {
    const materials = new Map(listColorMaterials(vrm).map((entry) => [entry.name, entry.materials]));
    for (const change of definition.materials) {
      if (!/^#[0-9a-f]{6}$/i.test(change.color)) continue;
      for (const material of materials.get(change.material) ?? []) {
        expression.addBind(new VRMExpressionMaterialColorBind({ material, type: 'color', targetValue: new THREE.Color(change.color).convertSRGBToLinear() }));
      }
    }
  }
  return expression;
}

/**
 * Replaces the studio expressions on `vrm` with `definitions`. Expressions the
 * VRM ships with keep their names: a studio expression with the same name is skipped.
 */
export function applyCustomExpressions(vrm: VRM, definitions: readonly CustomExpressionDefinition[]): void {
  const manager = vrm.expressionManager;
  if (!manager) return;
  // Material color binds remember the color they start from, so every
  // expression has to be at rest while new ones are built.
  for (const expression of manager.expressions) expression.clearAppliedWeight();
  for (const expression of [...manager.expressions]) {
    if (expression.userData[STUDIO_FLAG] && expression.expressionName !== STUDIO_PREVIEW_EXPRESSION) unregister(vrm, expression);
  }
  const meshes = listMorphMeshes(vrm);
  for (const definition of definitions) {
    if (!definition.name || manager.getExpression(definition.name)) continue;
    register(vrm, buildExpression(vrm, definition, definition.name, meshes));
  }
}

/** Shows unsaved studio edits through a dedicated expression; `undefined` removes it. */
export function setPreviewExpression(vrm: VRM, definition: CustomExpressionDefinition | undefined): void {
  const manager = vrm.expressionManager;
  if (!manager) return;
  const previous = manager.getExpression(STUDIO_PREVIEW_EXPRESSION);
  if (previous) { previous.clearAppliedWeight(); unregister(vrm, previous); }
  if (!definition) return;
  for (const expression of manager.expressions) expression.clearAppliedWeight();
  register(vrm, buildExpression(vrm, definition, STUDIO_PREVIEW_EXPRESSION));
}

/** True for expressions made in the studio (not the preview). */
export function isStudioExpression(expression: VRMExpression): boolean {
  return Boolean(expression.userData[STUDIO_FLAG]) && expression.expressionName !== STUDIO_PREVIEW_EXPRESSION;
}

function register(vrm: VRM, expression: VRMExpression): void {
  vrm.expressionManager?.registerExpression(expression);
  // VRMExpression is an Object3D so that animation tracks can find it by name.
  vrm.scene.add(expression);
}

function unregister(vrm: VRM, expression: VRMExpression): void {
  expression.clearAppliedWeight();
  vrm.expressionManager?.unregisterExpression(expression);
  expression.removeFromParent();
}

/** Keeps only well-formed definitions with unique names, so an imported settings file cannot carry anything else. */
export function normalizeCustomExpressions(value: unknown): CustomExpressionDefinition[] {
  if (!Array.isArray(value)) return [];
  const names = new Set<string>();
  const result: CustomExpressionDefinition[] = [];
  const weight = (candidate: unknown) => typeof candidate === 'number' && Number.isFinite(candidate) ? Math.min(1, Math.max(0, candidate)) : 0;
  const override = (candidate: unknown) => candidate === 'blend' || candidate === 'block' ? candidate : 'none';
  for (const item of value.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<CustomExpressionDefinition>;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
    if (!name || names.has(name) || name === STUDIO_PREVIEW_EXPRESSION || name === 'neutral') continue;
    names.add(name);
    result.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 64) : crypto.randomUUID(),
      name,
      morphs: (Array.isArray(raw.morphs) ? raw.morphs : []).filter((morph) => morph && typeof morph.mesh === 'string' && typeof morph.morph === 'string').slice(0, 500).map((morph) => ({ mesh: morph.mesh, morph: morph.morph, weight: weight(morph.weight) })),
      expressions: (Array.isArray(raw.expressions) ? raw.expressions : []).filter((entry) => entry && typeof entry.name === 'string').slice(0, 100).map((entry) => ({ name: entry.name, weight: weight(entry.weight) })),
      materials: (Array.isArray(raw.materials) ? raw.materials : []).filter((entry) => entry && typeof entry.material === 'string' && typeof entry.color === 'string' && /^#[0-9a-f]{6}$/i.test(entry.color)).slice(0, 100).map((entry) => ({ material: entry.material, color: entry.color.toLowerCase() })),
      overrideBlink: override(raw.overrideBlink),
      overrideMouth: override(raw.overrideMouth),
      overrideLookAt: override(raw.overrideLookAt)
    });
  }
  return result;
}
