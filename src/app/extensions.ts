import type { ExtensionCapability } from '../sdk/types';
import { SDK_VERSION, parseSdkVersion, sdkSatisfies } from '../sdk/version';

/** Manifest `consent`: locale keys of the text the host shows before the first activation. */
export interface ExtensionConsent {
  /** Bump to ask everyone again. */
  version: number;
  title: string;
  text: string;
  /** Checkboxes that must all be ticked before the extension can be enabled. */
  confirmations?: string[];
}

/** What the user approved for an installed plugin. Kept across updates of the same id. */
export interface ExtensionGrants {
  network?: string[];
  consent?: { version: number; acceptedAt: string };
}

export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  capabilities?: ExtensionCapability[];
  enabled: boolean;
  installPath?: string;
  bundled?: boolean;
  type?: 'module' | 'plugin';
  performanceCost?: 'none' | 'low' | 'high';
  dependencies?: string[];
  entry?: string;
  locales?: string;
  /** Runtime contract version the plugin was built against. */
  sdkVersion?: string;
  /** Hostnames beyond the local network that api.network may reach, once approved. */
  network?: string[];
  consent?: ExtensionConsent;
  grants?: ExtensionGrants;
  /** Loaded from its project folder through VTUBER_LITHING_DEV_EXTENSIONS; never persisted past the dev session. */
  dev?: boolean;
}

export const knownCapabilities: readonly ExtensionCapability[] = ['tracking', 'controls', 'avatar-loader', 'integration', 'expressions', 'network', 'hotkeys', 'overlay'];

const storageKey = 'vtuber-lite-extensions';
const registryVersionKey = 'vtuber-lite-extensions-version';
const registryVersion = 7;
const bundledExtensions: ExtensionManifest[] = [
  { id: 'vtuber-lite.accessory-studio', name: 'Accessory Studio', version: '0.0.1', description: 'Official multi-object module with anchors and an XYZ editor.', capabilities: ['controls', 'integration'], enabled: true, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/accessory-studio' },
  { id: 'vtuber-lite.avatar-collisions', name: 'Avatar Collisions', version: '0.0.1', description: 'Optimized 3D collision engine for integrations, objects, and APIs.', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/avatar-collisions' },
  { id: 'vtuber-lite.throwables', name: 'Throwables Playground', version: '0.0.1', description: 'Throwable object library for testing Avatar Collisions.', capabilities: ['controls', 'integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', dependencies: ['vtuber-lite.avatar-collisions'], installPath: 'bundled://extensions/throwables' },
  { id: 'vtuber-lite.stream-integrations', name: 'Stream Integrations', version: '0.0.1', description: 'Twitch and YouTube events that throw objects at the avatar.', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', dependencies: ['vtuber-lite.throwables'], installPath: 'bundled://extensions/stream-integrations' },
  { id: 'vtuber-lite.extension-sdk', name: 'Vtuber Tracking SDK Explorer', version: '0.0.1', description: 'Interactive documentation for this application-specific SDK.', capabilities: ['controls', 'integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'none', installPath: 'bundled://extensions/extension-sdk' },
  { id: 'vtuber-lite.virtual-camera', name: 'Virtual Camera', version: '0.1.0', description: 'On-demand virtual camera output with an independent background.', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/virtual-camera' },
  { id: 'vtuber-lite.hand-props', name: 'Hand Props', version: '0.1.0', description: 'Hold a water bottle, cup or picture with your own logo, and drink from it.', capabilities: ['controls'], enabled: true, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/hand-props' },
];

export function loadExtensions(): ExtensionManifest[] {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '[]') as ExtensionManifest[];
    const oldRegistry = Number(localStorage.getItem(registryVersionKey) ?? 0) < registryVersion;
    const result = [...bundledExtensions.map((bundled) => ({ ...bundled, enabled: oldRegistry ? bundled.id === 'vtuber-lite.accessory-studio' || bundled.id === 'vtuber-lite.hand-props' : stored.find((item) => item.id === bundled.id)?.enabled ?? bundled.enabled })), ...stored.filter((item) => !bundledExtensions.some((bundled) => bundled.id === item.id)).map((item) => ({ ...item, type: 'plugin' as const }))];
    if (oldRegistry) {
      localStorage.setItem(storageKey, JSON.stringify(result));
      localStorage.setItem(registryVersionKey, String(registryVersion));
    }
    return result;
  } catch { return bundledExtensions.map((extension) => ({ ...extension })); }
}

export function saveExtension(extension: ExtensionManifest): void {
  const extensions = loadExtensions();
  const index = extensions.findIndex((item) => item.id === extension.id);
  if (index >= 0) extensions[index] = extension; else extensions.push(extension);
  localStorage.setItem(storageKey, JSON.stringify(extensions));
}

export function deleteExtension(id: string): void {
  localStorage.setItem(storageKey, JSON.stringify(loadExtensions().filter((extension) => extension.id !== id && !extension.bundled)));
}

export function parseExtensionManifest(value: unknown): ExtensionManifest {
  if (!value || typeof value !== 'object') throw new Error('Invalid manifest.');
  const manifest = value as Partial<ExtensionManifest>;
  if (!manifest.id || !/^[a-z0-9][a-z0-9._-]+$/i.test(manifest.id) || !manifest.name || !manifest.version) throw new Error('The manifest requires a valid id, name, and version.');
  if (!manifest.locales || manifest.locales.includes('..') || manifest.locales.startsWith('/')) throw new Error('The manifest requires a relative locales directory.');
  const capabilities = manifest.capabilities ?? [];
  const unknown = capabilities.find((capability) => !knownCapabilities.includes(capability));
  if (unknown) throw new Error(`Unknown capability: ${unknown}`);
  const network = manifest.network ?? [];
  if (!Array.isArray(network)) throw new Error('network must be a list of hostnames.');
  const invalidHost = network.find((pattern) => !validHostPattern(pattern));
  if (invalidHost !== undefined) throw new Error(`Invalid network host: ${invalidHost}`);
  if (network.length && !capabilities.includes('network')) throw new Error('network hosts require the network capability.');
  if (manifest.sdkVersion !== undefined && (typeof manifest.sdkVersion !== 'string' || !parseSdkVersion(manifest.sdkVersion))) throw new Error('sdkVersion must look like 1.0.0.');
  return {
    id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description, capabilities, enabled: false,
    installPath: manifest.installPath, type: 'plugin', performanceCost: 'none', dependencies: manifest.dependencies ?? [], entry: manifest.entry ?? 'index.js',
    locales: manifest.locales, sdkVersion: manifest.sdkVersion, network, consent: parseConsent(manifest.consent)
  };
}

function parseConsent(value: unknown): ExtensionConsent | undefined {
  if (value === undefined) return undefined;
  const consent = value as Partial<ExtensionConsent> | null;
  const key = (item: unknown) => typeof item === 'string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(item);
  if (!consent || typeof consent !== 'object' || !Number.isInteger(consent.version) || (consent.version ?? 0) < 1 || !key(consent.title) || !key(consent.text)) {
    throw new Error('consent needs a positive integer version and the locale keys title and text.');
  }
  const confirmations = consent.confirmations ?? [];
  if (!Array.isArray(confirmations) || confirmations.length > 8 || !confirmations.every(key)) throw new Error('consent.confirmations must be up to 8 locale keys.');
  return { version: consent.version!, title: consent.title!, text: consent.text!, confirmations };
}

/** Same rule as `valid_host_pattern` in src-tauri/src/extension_net.rs. */
export function validHostPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== 'string') return false;
  const host = pattern.startsWith('*.') ? pattern.slice(2) : pattern;
  const labels = host.split('.');
  return host.length <= 253 && labels.length >= 2 && !/^[\d.]+$/.test(host)
    && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

/**
 * Why this application cannot run a plugin built for `sdkVersion`, or undefined
 * when it can: `newer` when it needs a later release of the same major contract
 * (updating the application helps), `major` when the major versions differ.
 */
export function sdkIncompatibility(manifest: Pick<ExtensionManifest, 'sdkVersion'>): { kind: 'newer' | 'major' } | undefined {
  if (!manifest.sdkVersion || sdkSatisfies(SDK_VERSION, manifest.sdkVersion)) return undefined;
  const required = parseSdkVersion(manifest.sdkVersion);
  const available = parseSdkVersion(SDK_VERSION)!;
  return { kind: required && required[0] === available[0] ? 'newer' : 'major' };
}

/** Network hosts and consent the user still has to approve before the plugin may start. */
export function pendingApproval(manifest: ExtensionManifest): { network: string[]; consent?: ExtensionConsent } | undefined {
  const granted = new Set(manifest.grants?.network ?? []);
  const network = (manifest.network ?? []).filter((host) => !granted.has(host));
  const consent = manifest.consent && (manifest.grants?.consent?.version ?? 0) < manifest.consent.version ? manifest.consent : undefined;
  return network.length || consent ? { network, consent } : undefined;
}
