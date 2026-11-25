/**
 * Builds the three.js object of a prop from its definition (see model.ts):
 * lathe-turned bodies for the drinks, a card for pictures and imported .glb
 * models, plus the label and the liquid. The same builder serves the avatar's
 * hand and the editor's preview, each with its own copy.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { loadPropImage, loadPropModel } from './assets';
import type { PropDefinition, PropLabel } from './model';

export interface BuiltProp {
  /** Origin at the bottom centre, +Y up the axis, +Z towards the mouth when drinking. */
  root: THREE.Group;
  height: number;
  /** Local point that meets the lips when drinking. */
  drinkPoint: THREE.Vector3;
  /** Radius the hand closes around at the grip height. */
  gripRadius: number;
  /** Shows the drink at `fill` (0-1) with a level surface, whatever the tilt. */
  setFill(fill: number): void;
  dispose(): void;
}

type Profile = Array<[number, number]>;

export async function buildProp(definition: PropDefinition): Promise<BuiltProp> {
  const root = new THREE.Group();
  root.name = `HandProp:${definition.name}`;
  const scale = definition.scale;
  const d = definition.dimensions;
  const H = d.height * scale;
  const R = d.radius * scale;
  const Rt = d.topRadius * scale;
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => { disposables.push(item); return item; };
  const body = track(bodyMaterial(definition));
  const accent = track(new THREE.MeshStandardMaterial({ color: definition.accent, roughness: 0.45, metalness: definition.template === 'can' ? 0.7 : 0.05 }));
  const image = definition.label.enabled && definition.label.imageId ? await loadPropImage(definition.label.imageId) : undefined;
  let outer: Profile = [];
  let liquidProfile: Profile | undefined;
  let drinkPoint = new THREE.Vector3(0, H, 0);
  let gripRadius = R;
  let height = H;
  const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[]) => {
    const item = new THREE.Mesh(track(geometry), material);
    root.add(item);
    return item;
  };

  switch (definition.template) {
    case 'bottle': {
      const Rn = Math.min(d.neckRadius * scale, R);
      const cap = d.capHeight * scale;
      const neckTop = H - cap;
      const neckBottom = neckTop - d.neckHeight * scale;
      const shoulderBottom = Math.max(0.01 * scale, neckBottom - d.shoulderHeight * scale);
      outer = [[0, 0], [R * 0.86, 0], [R * 0.97, 0.002 * scale], [R, 0.008 * scale], [R, shoulderBottom]];
      for (let step = 1; step <= 8; step++) {
        const t = step / 8;
        outer.push([Rn + (R - Rn) * Math.cos(t * Math.PI / 2), shoulderBottom + (neckBottom - shoulderBottom) * Math.sin(t * Math.PI / 2)]);
      }
      outer.push([Rn, neckTop - 0.004 * scale], [Rn * 1.12, neckTop - 0.003 * scale], [Rn * 1.12, neckTop - 0.001 * scale], [Rn * 0.9, neckTop]);
      mesh(new THREE.LatheGeometry(points(outer), 48), body);
      if (cap > 0) {
        const capMesh = mesh(new THREE.CylinderGeometry(Rn * 1.22, Rn * 1.25, cap, 32), accent);
        capMesh.position.y = neckTop + cap / 2 - 0.001 * scale;
        // Taken off while drinking (see PropHolder).
        capMesh.name = 'prop-cap';
      }
      liquidProfile = inset(outer.filter(([, y]) => y <= neckTop - 0.004 * scale), 0.9, 0.003 * scale);
      drinkPoint = new THREE.Vector3(0, H, Rn * 0.4);
      break;
    }
    case 'can': {
      const top = Math.min(Rt, R);
      outer = [[0, 0.006 * scale], [R * 0.78, 0], [R * 0.95, 0.002 * scale], [R, 0.01 * scale], [R, H - d.shoulderHeight * scale], [top, H - 0.003 * scale], [top * 1.03, H - 0.001 * scale], [top * 0.98, H], [top * 0.94, H - 0.004 * scale]];
      mesh(new THREE.LatheGeometry(points(outer), 48), body);
      const lid = mesh(new THREE.CircleGeometry(top * 0.95, 40), accent);
      lid.rotation.x = -Math.PI / 2;
      lid.position.y = H - 0.004 * scale;
      const tab = mesh(new THREE.BoxGeometry(top * 0.42, 0.0015 * scale, top * 0.75), accent);
      tab.position.set(0, H - 0.0028 * scale, -top * 0.15);
      const opening = mesh(new THREE.CircleGeometry(top * 0.22, 20), track(new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.9 })));
      opening.rotation.x = -Math.PI / 2;
      opening.scale.set(1.25, 0.8, 1);
      opening.position.set(0, H - 0.0035 * scale, top * 0.55);
      drinkPoint = new THREE.Vector3(0, H, top * 0.6);
      break;
    }
    case 'cup':
    case 'glass':
    case 'boba': {
      const wall = (definition.template === 'glass' ? 0.0025 : 0.0012) * scale;
      const base = (definition.template === 'glass' ? 0.012 : 0.003) * scale;
      outer = [[0, 0], [R, 0], [Rt, H]];
      const inner: Profile = [[Rt - wall, H], [R - wall * 1.5, base], [0, base]];
      mesh(new THREE.LatheGeometry(points([...outer, ...inner]), 48), body);
      const rim = mesh(new THREE.TorusGeometry(Rt - wall / 2, Math.max(wall, 0.0012 * scale), 6, 48), body);
      rim.rotation.x = Math.PI / 2;
      rim.position.y = H;
      liquidProfile = [[0, base + 0.0005 * scale], [R - wall * 2, base + 0.0005 * scale], [Rt - wall * 2, H * 0.97]].map(([x, y]) => [x, y]) as Profile;
      liquidProfile.push([0, H * 0.97]);
      drinkPoint = new THREE.Vector3(0, H, Rt * 0.92);
      const lidHeight = d.capHeight * scale;
      if (definition.template === 'cup' && lidHeight > 0) {
        const lid: Profile = [[Rt * 1.04, H - lidHeight * 0.3], [Rt * 1.06, H + lidHeight * 0.25], [Rt * 0.9, H + lidHeight * 0.45], [Rt * 0.82, H + lidHeight], [0, H + lidHeight]];
        mesh(new THREE.LatheGeometry(points(lid), 40), accent);
        height = H + lidHeight;
        drinkPoint = new THREE.Vector3(0, height, Rt * 0.62);
        const sip = mesh(new THREE.BoxGeometry(Rt * 0.3, 0.002 * scale, Rt * 0.1), track(new THREE.MeshStandardMaterial({ color: 0x111111 })));
        sip.position.set(0, height + 0.0005 * scale, Rt * 0.62);
      }
      if (definition.template === 'boba') {
        const seal = mesh(new THREE.CircleGeometry(Rt, 40), track(new THREE.MeshStandardMaterial({ color: definition.accent, transparent: true, opacity: 0.45, roughness: 0.3, side: THREE.DoubleSide, depthWrite: false })));
        seal.rotation.x = -Math.PI / 2;
        seal.position.y = H;
        const strawRadius = Math.max(0.002, d.neckRadius * scale);
        const strawTop = H + d.neckHeight * scale;
        const strawLength = strawTop - base;
        const straw = mesh(new THREE.CylinderGeometry(strawRadius, strawRadius, strawLength, 16, 1, true), track(new THREE.MeshStandardMaterial({ color: definition.accent, roughness: 0.35, transparent: true, opacity: 0.92, side: THREE.DoubleSide })));
        const lean = 0.09;
        straw.rotation.x = lean;
        straw.position.set(0, base + strawLength / 2, Rt * 0.3 - Math.sin(lean) * strawLength / 2);
        straw.renderOrder = 3;
        drinkPoint = new THREE.Vector3(0, base + Math.cos(lean) * strawLength, Rt * 0.3);
        height = strawTop;
        const pearlGeometry = track(new THREE.SphereGeometry(0.0055 * scale, 10, 8));
        const pearls = new THREE.InstancedMesh(pearlGeometry, track(new THREE.MeshStandardMaterial({ color: 0x24140c, roughness: 0.25, transparent: true, opacity: 0.97 })), 34);
        const matrix = new THREE.Matrix4();
        let seed = 7;
        const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        for (let index = 0; index < 34; index++) {
          const layer = Math.floor(index / 13);
          const angle = random() * Math.PI * 2;
          const radius = Math.sqrt(random()) * (R - 0.008 * scale);
          matrix.makeTranslation(Math.cos(angle) * radius, base + 0.006 * scale + layer * 0.0095 * scale, Math.sin(angle) * radius);
          pearls.setMatrixAt(index, matrix);
        }
        // Drawn after the tea (which writes no depth), so the pearls show through it.
        pearls.renderOrder = 1.5;
        root.add(pearls);
      }
      break;
    }
    case 'mug': {
      const wall = 0.004 * scale;
      outer = [[0, 0], [R * 0.94, 0], [R, 0.004 * scale], [R, H]];
      mesh(new THREE.LatheGeometry(points([...outer, [R - wall, H], [R - wall, 0.008 * scale], [0, 0.008 * scale]]), 48), body);
      const rim = mesh(new THREE.TorusGeometry(R - wall / 2, wall / 2, 6, 48), body);
      rim.rotation.x = Math.PI / 2;
      rim.position.y = H;
      const handle = mesh(new THREE.TorusGeometry(H * 0.28, 0.0065 * scale, 10, 24, Math.PI), track(bodyMaterial({ ...definition, body: { ...definition.body, color: definition.accent } })));
      handle.rotation.z = -Math.PI / 2;
      handle.position.set(R - 0.002 * scale, H * 0.52, 0);
      liquidProfile = [[0, 0.009 * scale], [R - wall - 0.0005 * scale, 0.009 * scale], [R - wall - 0.0005 * scale, H * 0.96], [0, H * 0.96]];
      drinkPoint = new THREE.Vector3(0, H, R * 0.92);
      break;
    }
    case 'card': {
      const thickness = Math.max(0.001, d.radius * 2 * scale);
      const width = image ? H * image.naturalWidth / Math.max(1, image.naturalHeight) : Rt;
      const face = image || definition.label.enabled ? labelMaterial(definition.label, image, width, H, track, definition.body.color) : undefined;
      const materials = [body, body, body, body, body, face ?? body];
      const card = mesh(new THREE.BoxGeometry(width, H, thickness), materials);
      card.position.y = H / 2;
      gripRadius = thickness / 2;
      drinkPoint = new THREE.Vector3(0, H, 0);
      break;
    }
    case 'model': {
      const data = await loadPropModel(definition.modelId);
      if (data) {
        const gltf = await new GLTFLoader().parseAsync(data, '');
        const model = gltf.scene;
        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        const fit = size.y > 1e-6 ? H / size.y : 1;
        model.scale.setScalar(fit);
        const center = bounds.getCenter(new THREE.Vector3()).multiplyScalar(fit);
        model.position.set(-center.x, -bounds.min.y * fit, -center.z);
        root.add(model);
        model.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          disposables.push(child.geometry);
          (Array.isArray(child.material) ? child.material : [child.material]).forEach((material: THREE.Material) => disposables.push(material));
        });
        gripRadius = Math.max(0.005, Math.min(size.x, size.z) * fit / 2);
      } else {
        // The model is gone from this device: a marker keeps the slot visible and editable.
        mesh(new THREE.BoxGeometry(R * 2, H, R * 2), body).position.y = H / 2;
      }
      break;
    }
  }

  if (outer.length && definition.label.enabled && (image || !definition.label.transparentBackground)) {
    addLabel(root, definition.label, image, outer, H, track);
  }
  if (outer.length) gripRadius = radiusAt(outer, definition.grip.height * H);

  // The liquid is cut by a level plane in world space, so it stays flat as
  // the prop tilts (renderer.localClippingEnabled must be on).
  const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  let liquidRange: [number, number] | undefined;
  if (liquidProfile && definition.liquid.enabled) {
    const material = track(new THREE.MeshStandardMaterial({ color: definition.liquid.color, roughness: 0.2, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false, clippingPlanes: [plane] }));
    const liquid = mesh(new THREE.LatheGeometry(points(liquidProfile), 40), material);
    liquid.renderOrder = 1;
    const ys = liquidProfile.map(([, y]) => y);
    liquidRange = [Math.min(...ys), Math.max(...ys)];
  }
  // Transparent bodies draw after what is inside them.
  root.traverse((child) => { if (child instanceof THREE.Mesh && child.material === body && body.transparent) child.renderOrder = 2; });

  const level = new THREE.Vector3();
  return {
    root, height, drinkPoint, gripRadius: Math.max(0.002, gripRadius),
    setFill(fill: number) {
      if (!liquidRange) return;
      root.updateWorldMatrix(true, false);
      const [bottom, top] = liquidRange;
      const amount = THREE.MathUtils.clamp(fill, 0, 1);
      if (amount >= 0.999) { plane.constant = 1e6; return; }
      if (amount <= 0.001) { plane.constant = -1e6; return; }
      // The level is the world height of the axis point at `fill`, and never
      // above the lowest end of the bottle when it is upside down and nearly empty.
      level.set(0, bottom + (top - bottom) * amount, 0).applyMatrix4(root.matrixWorld);
      plane.constant = level.y;
    },
    dispose() { for (const item of disposables) item.dispose(); }
  };
}

function bodyMaterial(definition: PropDefinition): THREE.MeshStandardMaterial {
  const see = definition.body.opacity < 0.999;
  return new THREE.MeshStandardMaterial({
    color: definition.body.color, roughness: definition.body.roughness, metalness: definition.body.metalness,
    transparent: see, opacity: definition.body.opacity, depthWrite: !see, side: see ? THREE.DoubleSide : THREE.FrontSide
  });
}

function points(profile: Profile): THREE.Vector2[] { return profile.map(([x, y]) => new THREE.Vector2(Math.max(0, x), y)); }

/** The profile shrunk towards the axis by `factor`, closed at both ends. */
function inset(profile: Profile, factor: number, lift: number): Profile {
  const result = profile.filter(([x]) => x > 0).map(([x, y]) => [x * factor, Math.max(lift, y)] as [number, number]);
  const top = result[result.length - 1]?.[1] ?? lift;
  return [[0, lift], ...result, [0, top]];
}

/** Outer radius of a lathe profile at height `y`. */
function radiusAt(profile: Profile, y: number): number {
  for (let index = 1; index < profile.length; index++) {
    const [x0, y0] = profile[index - 1];
    const [x1, y1] = profile[index];
    if (y1 === y0 || y < Math.min(y0, y1) || y > Math.max(y0, y1)) continue;
    return x0 + (x1 - x0) * (y - y0) / (y1 - y0);
  }
  return Math.max(...profile.map(([x]) => x));
}

/** A band of the body's surface carrying the label, slightly proud of it. */
function addLabel(root: THREE.Group, label: PropLabel, image: HTMLImageElement | undefined, outer: Profile, H: number, track: <T extends { dispose(): void }>(item: T) => T): void {
  const height = label.height * H;
  const center = THREE.MathUtils.clamp(label.center * H, height / 2, H - height / 2);
  const bottom = center - height / 2;
  const top = center + height / 2;
  const rBottom = radiusAt(outer, bottom) * 1.012 + 0.0004;
  const rTop = radiusAt(outer, top) * 1.012 + 0.0004;
  const meanRadius = (rBottom + rTop) / 2;
  let arc = THREE.MathUtils.degToRad(label.arc);
  if (label.mode === 'decal') {
    const aspect = image ? image.naturalWidth / Math.max(1, image.naturalHeight) : 1;
    arc = Math.min(Math.PI * 2, height * aspect * label.imageScale / meanRadius);
  }
  const width = arc * meanRadius;
  const material = labelMaterial(label.mode === 'decal' ? { ...label, imageScale: 1, transparentBackground: true } : label, image, width, height, track);
  const turn = THREE.MathUtils.degToRad(label.turn);
  // Theta 0 is +Z; the label is centred on -Z, away from the mouth.
  const geometry = track(new THREE.CylinderGeometry(rTop, rBottom, height, Math.max(8, Math.ceil(48 * arc / (Math.PI * 2))), 1, true, Math.PI - arc / 2 + turn, arc));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = center;
  mesh.renderOrder = 3;
  root.add(mesh);
}

/** The label's picture: background, then the image placed, scaled and turned inside it. */
function labelMaterial(label: PropLabel, image: HTMLImageElement | undefined, width: number, height: number, track: <T extends { dispose(): void }>(item: T) => T, background = label.background): THREE.MeshStandardMaterial {
  const aspect = width / Math.max(1e-6, height);
  const canvas = document.createElement('canvas');
  canvas.width = aspect >= 1 ? 1024 : Math.max(32, Math.round(1024 * aspect));
  canvas.height = aspect >= 1 ? Math.max(32, Math.round(1024 / aspect)) : 1024;
  const context = canvas.getContext('2d')!;
  if (!label.transparentBackground) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  if (image) {
    const drawHeight = canvas.height * label.imageScale;
    const drawWidth = drawHeight * image.naturalWidth / Math.max(1, image.naturalHeight);
    context.save();
    context.translate(canvas.width / 2 + label.imageX * canvas.width / 2, canvas.height / 2 - label.imageY * canvas.height / 2);
    context.rotate(THREE.MathUtils.degToRad(label.imageRotation));
    context.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    context.restore();
  }
  const texture = track(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const transparent = label.transparentBackground;
  return track(new THREE.MeshStandardMaterial({ map: texture, roughness: 0.55, transparent, alphaTest: transparent ? 0.05 : 0, depthWrite: !transparent, side: THREE.FrontSide }));
}
