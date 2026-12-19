import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { isToggleShapeName, meshPartId, meshPartLabel, outfitState, readablePartName, shapePartId, type OutfitSettings } from './outfit-sets';

/**
 * The parts of a loaded VRM that outfits (outfit-sets.ts) can show or hide, and applying them.
 *
 * A mesh part is hidden by clearing its layer mask instead of `visible = false`: layers are not
 * inherited, so a mesh that (in an unusual export) parents bones or other meshes hides only
 * itself. Nodes, bones, spring bones and colliders are never touched, so hair and clothes of the
 * visible parts swing exactly as before. Every camera (the window, Stream mode, the virtual
 * camera and recordings, which all draw this renderer's canvas) skips a hidden part, and so do
 * raycasts (thrown objects never hit something invisible).
 */
export interface OutfitPart {
  id: string;
  kind: 'mesh' | 'shape';
  label: string;
  /** Mesh parts: the material name, shown as a hint. */
  detail?: string;
}

interface MeshEntry { part: OutfitPart; mesh: THREE.Mesh; mask: number }
interface ShapeEntry { part: OutfitPart; targets: Array<{ mesh: THREE.Mesh; index: number; weight: number }> }
interface PartIndex { meshes: MeshEntry[]; shapes: ShapeEntry[] }

/** Parts are read once per loaded avatar, before accessories or props are attached to it. */
const indexes = new WeakMap<VRM, PartIndex>();

/** Call right after the avatar is loaded (and its studio expressions applied). */
export function indexOutfitParts(vrm: VRM): OutfitPart[] {
  const meshes: MeshEntry[] = [];
  const shapes = new Map<string, ShapeEntry>();
  const occurrences = new Map<string, number>();
  const driven = expressionDrivenMorphs(vrm);
  vrm.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || isAddedObject(object)) return;
    const parent = object.parent;
    // GLTFLoader makes a mesh with several primitives a Group of meshes named after the node.
    const shared = Boolean(parent && parent !== vrm.scene && parent.type === 'Group');
    const node = nodeName(shared && parent ? parent : object);
    const material = materialName(object);
    const base = `${node}/${material}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    meshes.push({
      part: { id: meshPartId(node, material, occurrence), kind: 'mesh', label: meshPartLabel(node, material, shared), detail: readablePartName(material) || undefined },
      mesh: object,
      mask: object.layers.mask
    });
    const dictionary = object.morphTargetDictionary;
    const influences = object.morphTargetInfluences;
    if (!dictionary || !influences) return;
    for (const [shape, index] of Object.entries(dictionary)) {
      if (!isToggleShapeName(shape) || driven.get(object)?.has(index)) continue;
      const id = shapePartId(node, shape);
      const entry = shapes.get(id) ?? { part: { id, kind: 'shape', label: `${readablePartName(node)} · ${shape}` }, targets: [] };
      entry.targets.push({ mesh: object, index, weight: influences[index] ?? 0 });
      shapes.set(id, entry);
    }
  });
  const index = { meshes, shapes: [...shapes.values()] };
  indexes.set(vrm, index);
  return [...index.meshes.map((entry) => entry.part), ...index.shapes.map((entry) => entry.part)];
}

/** The parts indexed for this avatar (empty before indexOutfitParts). */
export function outfitParts(vrm: VRM | undefined): OutfitPart[] {
  const index = vrm ? indexes.get(vrm) : undefined;
  return index ? [...index.meshes.map((entry) => entry.part), ...index.shapes.map((entry) => entry.part)] : [];
}

/**
 * Shows the active outfit: its hidden parts get an empty layer mask, every other part its
 * original mask; its shapes weight 1, the others their authored weight. With no active outfit
 * every part is exactly as loaded.
 */
export function applyOutfit(vrm: VRM | undefined, outfits: OutfitSettings): void {
  const index = vrm ? indexes.get(vrm) : undefined;
  if (!index) return;
  const { hidden, shapes } = outfitState(outfits);
  for (const entry of index.meshes) entry.mesh.layers.mask = hidden.has(entry.part.id) ? 0 : entry.mask;
  for (const entry of index.shapes) {
    const on = shapes.has(entry.part.id);
    for (const target of entry.targets) {
      if (target.mesh.morphTargetInfluences) target.mesh.morphTargetInfluences[target.index] = on ? 1 : target.weight;
    }
  }
}

function nodeName(object: THREE.Object3D): string {
  // GLTFLoader keeps the original glTF name in userData.name and a sanitized one in name.
  const original = typeof object.userData?.name === 'string' ? object.userData.name as string : '';
  return original || object.name || 'Mesh';
}

function materialName(mesh: THREE.Mesh): string {
  const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return material?.name || '';
}

/**
 * Accessory Studio objects hang under the avatar too: never parts. (Parts are indexed before
 * accessories and hand props are attached; this only guards against an object left behind.)
 */
function isAddedObject(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (node.userData?.vtuberLiteAccessoryRoot) return true;
  }
  return false;
}

/** Morph targets that an expression (preset, custom or studio) drives: those are the face, not clothes. */
function expressionDrivenMorphs(vrm: VRM): Map<THREE.Object3D, Set<number>> {
  const driven = new Map<THREE.Object3D, Set<number>>();
  for (const expression of vrm.expressionManager?.expressions ?? []) {
    // three-vrm keeps the binds private; each morph-target bind lists its primitives and index.
    const binds = (expression as unknown as { _binds?: Array<{ primitives?: THREE.Object3D[]; index?: number }> })._binds ?? [];
    for (const bind of binds) {
      if (typeof bind.index !== 'number') continue;
      for (const primitive of bind.primitives ?? []) {
        const set = driven.get(primitive) ?? new Set<number>();
        set.add(bind.index);
        driven.set(primitive, set);
      }
    }
  }
  return driven;
}
