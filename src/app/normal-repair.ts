import * as THREE from 'three';

/**
 * Repair split, flat-exported surfaces; leave authored smooth meshes untouched.
 *
 * `extended` is the opt-in mode for meshes the standard checks protect: accessories driven by
 * shape keys (a hood or ears toggled by a custom expression) that also carry exported morph
 * normals. The caller only passes it for meshes no facial preset expression binds to, so faces
 * keep their authored shading.
 */
export function repairFacetedNormals(geometry: THREE.BufferGeometry, extended = false): boolean {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  if (!position || !normal || geometry.getAttribute('tangent')) return false;
  // Multi-expression meshes need their authored shading even when an exporter
  // supplied zero normal deltas. Limit automatic repair to simple surfaces.
  if (!extended && (geometry.morphAttributes.position?.length ?? 0) > 1) return false;
  // Real authored morph normals (especially facial expressions) must not be
  // replaced by a geometric approximation. Empty exported channels are safe.
  for (const morph of extended ? [] : geometry.morphAttributes.normal ?? []) {
    for (let i = 0; i < morph.count; i++) {
      if (Math.abs(morph.getX(i)) > 1e-6 || Math.abs(morph.getY(i)) > 1e-6 || Math.abs(morph.getZ(i)) > 1e-6) return false;
    }
  }
  const count = geometry.index?.count ?? position.count;
  const index = (i: number) => geometry.index?.getX(i) ?? i;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let flat = 0;
  for (let i = 0; i + 2 < count; i += 3) {
    a.fromBufferAttribute(normal, index(i));
    b.fromBufferAttribute(normal, index(i + 1));
    c.fromBufferAttribute(normal, index(i + 2));
    if (a.distanceToSquared(b) < 1e-10 && a.distanceToSquared(c) < 1e-10) flat++;
  }
  if (flat < 32 || flat / (count / 3) < 0.3) return false;

  const active = new Set<number>();
  for (let i = 0; i < count; i++) active.add(index(i));
  const joints = geometry.getAttribute('skinIndex');
  const weights = geometry.getAttribute('skinWeight');
  const morphs = geometry.morphAttributes.position ?? [];
  const groups = new Map<string, number>();
  const groupFor = new Map<number, number>();
  for (const i of active) {
    let key = [position.getX(i), position.getY(i), position.getZ(i)].map(v => Math.round(v * 100000)).join(',');
    if (joints && weights) {
      for (let k = 0; k < joints.itemSize; k++) key += `:${joints.getComponent(i, k)}:${weights.getComponent(i, k)}`;
    }
    for (const morph of morphs) key += `:${morph.getX(i)}:${morph.getY(i)}:${morph.getZ(i)}`;
    if (!groups.has(key)) groups.set(key, groups.size);
    groupFor.set(i, groups.get(key)!);
  }

  const calculate = (morph?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const sums = Array.from({ length: groups.size }, () => new THREE.Vector3());
    const point = (out: THREE.Vector3, i: number) => {
      out.fromBufferAttribute(position, i);
      if (morph) {
        const x = morph.getX(i), y = morph.getY(i), z = morph.getZ(i);
        if (geometry.morphTargetsRelative) out.add(new THREE.Vector3(x, y, z));
        else out.set(x, y, z);
      }
    };
    for (let i = 0; i + 2 < count; i += 3) {
      const ia = index(i), ib = index(i + 1), ic = index(i + 2);
      point(a, ia); point(b, ib); point(c, ic);
      b.sub(a).cross(c.sub(a));
      for (const vertex of [ia, ib, ic]) sums[groupFor.get(vertex)!].add(b);
    }
    const output = new THREE.Float32BufferAttribute(position.count * 3, 3);
    for (let i = 0; i < position.count; i++) output.setXYZ(i, normal.getX(i), normal.getY(i), normal.getZ(i));
    for (const i of active) {
      const sum = sums[groupFor.get(i)!];
      if (sum.lengthSq() > 1e-16) {
        sum.normalize();
        output.setXYZ(i, sum.x, sum.y, sum.z);
      }
    }
    return output;
  };
  const repaired = calculate();
  // A morph changes the surface as well as its position. Rebuild its normal
  // delta against the repaired base instead of keeping stale zero deltas.
  if (morphs.length) {
    geometry.morphAttributes.normal = morphs.map(morph => {
      const result = calculate(morph);
      if (geometry.morphTargetsRelative) {
        for (let i = 0; i < result.count; i++) result.setXYZ(i,
          result.getX(i) - repaired.getX(i), result.getY(i) - repaired.getY(i), result.getZ(i) - repaired.getZ(i));
      }
      return result;
    });
  }
  geometry.setAttribute('normal', repaired);
  return true;
}
