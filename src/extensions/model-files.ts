import type * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { pickUserFile } from '../app/file-access';
import { isMobile } from '../android/platform';
import { pickAvatarFile, storedFileUrl } from '../android/avatar-files';
import type { Translate } from '../locales';

/**
 * GLB / GLTF models picked by the Accessory Studio and the Throwables Playground.
 *
 * Desktop: the native dialog, and the file is read through the asset protocol.
 * Android's backend refuses that dialog (file_library.rs), so there the web view's
 * own file input supplies the bytes, kept in IndexedDB like avatars (android/avatar-files.ts).
 */

const modelAccept = '.glb,.gltf,model/gltf-binary,model/gltf+json,application/octet-stream';

/** Resolves to the path to save in the settings, or undefined when the picker was cancelled. */
export function pickModelFile(t: Translate): Promise<string | undefined> {
  return isMobile() ? pickAvatarFile(modelAccept, 'Models') : pickUserFile('model', t('model3dFile'));
}

/**
 * Loads a model saved by pickModelFile. `desktopUrl` turns a desktop path into a URL the
 * web view can fetch (and may ask for access first); a phone only has its stored files.
 */
export async function loadModelScene(path: string, desktopUrl: (path: string) => Promise<string>): Promise<THREE.Group> {
  const stored = await storedFileUrl(path);
  if (stored) {
    // GLTFLoader resolves once the textures inside are decoded, so the URL can go then.
    try { return (await new GLTFLoader().loadAsync(stored)).scene; }
    finally { URL.revokeObjectURL(stored); }
  }
  // A path from a PC (a settings file made there): there is no such file on the phone.
  if (isMobile()) throw new Error('The model is not stored on this device.');
  return (await new GLTFLoader().loadAsync(await desktopUrl(path))).scene;
}
