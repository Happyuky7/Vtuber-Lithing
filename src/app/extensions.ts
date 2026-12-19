import type { ExtensionCapability } from '../sdk/types';
import { SDK_VERSION, parseSdkVersion, sdkSatisfies } from '../sdk/version';
import { MANIFEST_CAPABILITIES, MANIFEST_VERSION, checkManifest, compareAppVersions, iconFileProblem, type ManifestIssue, type ManifestPermissions } from '../sdk/manifest';
import type { Translate, TranslationKey } from '../locales';
import { APP_VERSION } from './version';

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
  /** Capabilities the user saw with their reasons and approved (plugins that declare `permissions.reasons`). */
  capabilities?: string[];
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
  /** Manifest format the plugin declares (0 when missing). See MANIFEST_FORMATS in src/sdk/manifest.ts. */
  manifestVersion?: number;
  /** Format 1 and later: shown in Settings. */
  author?: { name: string; url?: string; email?: string };
  homepage?: string;
  license?: string;
  /** Relative path of a PNG or SVG inside the install folder. */
  icon?: string;
  minAppVersion?: string;
  /** Locale keys, by capability, of why the plugin needs it (approval dialog). */
  permissions?: ManifestPermissions;
}

export const knownCapabilities: readonly ExtensionCapability[] = MANIFEST_CAPABILITIES;

const storageKey = 'vtuber-lite-extensions';
const registryVersionKey = 'vtuber-lite-extensions-version';
const registryVersion = 7;
const bundledExtensions: ExtensionManifest[] = [
  { id: 'vtuber-lite.accessory-studio', name: 'Accessory Studio', version: '0.0.1', description: 'Official multi-object module with anchors and an XYZ editor.', capabilities: ['controls', 'integration'], enabled: true, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/accessory-studio' },
  { id: 'vtuber-lite.avatar-collisions', name: 'Avatar Collisions', version: '0.0.1', description: 'Optimized 3D collision engine for integrations, objects, and APIs.', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/avatar-collisions' },
  { id: 'vtuber-lite.throwables', name: 'Throwables Playground', version: '0.0.1', description: 'Throwable object library for testing Avatar Collisions.', capabilities: ['controls', 'integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', dependencies: ['vtuber-lite.avatar-collisions'], installPath: 'bundled://extensions/throwables' },
  { id: 'vtuber-lite.stream-integrations', name: 'Stream Integrations', version: '0.0.1', description: 'Twitch and YouTube events that throw objects at the avatar or make a PNGTuber react.', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/stream-integrations' },
  { id: 'vtuber-lite.extension-sdk', name: 'Vtuber Tracking SDK Explorer', version: '0.0.1', description: 'Interactive documentation for this application-specific SDK.', capabilities: ['controls', 'integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'none', installPath: 'bundled://extensions/extension-sdk' },
  { id: 'vtuber-lite.virtual-camera', name: 'Virtual Camera', version: '0.1.0', description: 'On-demand virtual camera output with an independent background.', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'low', installPath: 'bundled://extensions/virtual-camera' },
  { id: 'vtuber-lite.obs-websocket', name: 'OBS WebSocket', version: '0.1.0', description: 'Switch OBS scenes from the app and let an OBS scene change the expression (experimental).', capabilities: ['integration'], enabled: false, bundled: true, type: 'module', performanceCost: 'none', installPath: 'bundled://extensions/obs-websocket' },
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

/** A manifest the application refuses, with what a translated message needs. */
export class ManifestError extends Error {
  constructor(readonly issue: ManifestIssue) {
    super(issue.message);
    this.name = 'ManifestError';
  }
}

/** Keys the application adds to a stored manifest; not part of manifest.json. */
const hostFields = ['installPath', 'enabled', 'bundled', 'grants', 'dev', 'performanceCost'];

/**
 * Checks a plugin's manifest.json with the installer's rules (src/sdk/manifest.ts,
 * shared with the SDK's validator) and returns what the application stores.
 * Throws a ManifestError for the first problem; warnings go to the console.
 */
export function parseExtensionManifest(value: unknown): ExtensionManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ManifestError({ code: 'invalid', message: 'Invalid manifest.', params: {} });
  const source = value as Record<string, unknown>;
  // Missing optional values come back from the backend as null.
  const fields = Object.fromEntries(Object.entries(source).filter(([key, item]) => item !== null && !hostFields.includes(key)));
  const check = checkManifest(fields, { manifestVersion: MANIFEST_VERSION, appVersion: APP_VERSION });
  const label = typeof source.id === 'string' ? source.id : 'manifest';
  for (const warning of check.warnings) console.warn(`[Vtuber-Lithing SDK] ${label}: ${warning}`);
  if (!check.manifest) throw new ManifestError(check.errors[0]);
  const manifest = check.manifest;
  const result: ExtensionManifest = {
    id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description, capabilities: manifest.capabilities, enabled: false,
    installPath: typeof source.installPath === 'string' ? source.installPath : undefined, type: 'plugin', performanceCost: 'none', dependencies: manifest.dependencies, entry: manifest.entry,
    locales: manifest.locales, sdkVersion: manifest.sdkVersion, network: manifest.network, consent: manifest.consent, manifestVersion: manifest.manifestVersion
  };
  if (manifest.author) result.author = manifest.author;
  if (manifest.homepage) result.homepage = manifest.homepage;
  if (manifest.license) result.license = manifest.license;
  if (manifest.icon) result.icon = manifest.icon;
  if (manifest.minAppVersion) result.minAppVersion = manifest.minAppVersion;
  if (manifest.permissions) result.permissions = manifest.permissions;
  return result;
}

/**
 * Why an installed plugin cannot start on this version of the application
 * (a newer manifest format, or a newer `minAppVersion`), or undefined.
 */
export function manifestIncompatibility(manifest: Pick<ExtensionManifest, 'manifestVersion' | 'minAppVersion'>, appVersion = APP_VERSION): ManifestIssue | undefined {
  if ((manifest.manifestVersion ?? 0) > MANIFEST_VERSION) {
    return { code: 'manifest-too-new', message: `Manifest format ${manifest.manifestVersion} is newer than ${MANIFEST_VERSION}.`, params: { required: String(manifest.manifestVersion), available: String(MANIFEST_VERSION) } };
  }
  if (manifest.minAppVersion && compareAppVersions(appVersion, manifest.minAppVersion) < 0) {
    return { code: 'app-too-old', message: `Needs Vtuber-Lithing ${manifest.minAppVersion}.`, params: { required: manifest.minAppVersion, available: appVersion } };
  }
  return undefined;
}

const issueKeys: Partial<Record<ManifestIssue['code'], TranslationKey>> = {
  'manifest-too-new': 'extensionManifestTooNew',
  'app-too-old': 'extensionNeedsNewerApp',
  'field-needs-format': 'extensionFieldNeedsFormat',
  'format-needs-sdk': 'extensionFormatNeedsSdk'
};

/** The user's language for the manifest problems the user or the author can act on; English for the rest. */
export function describeManifestError(error: unknown, t: Translate, name: string): string {
  const issue = error instanceof ManifestError ? error.issue : undefined;
  const key = issue && issueKeys[issue.code];
  if (!issue || !key) return error instanceof Error ? error.message : String(error);
  return t(key).replace(/\{([a-zA-Z]+)\}/g, (match, variable: string) => variable === 'name' ? name : issue.params[variable] ?? match);
}

/**
 * Checks the files the manifest points at once the ZIP is extracted: the icon
 * must exist and be a real PNG or SVG within the size limit.
 */
export async function verifyInstalledFiles(manifest: Pick<ExtensionManifest, 'icon'>, readFile: (path: string) => Promise<Uint8Array | undefined>): Promise<void> {
  if (!manifest.icon) return;
  const bytes = await readFile(manifest.icon);
  const problem = bytes ? iconFileProblem(manifest.icon, bytes) : `The ZIP does not contain the declared icon: ${manifest.icon}`;
  if (problem) throw new ManifestError({ code: 'invalid', message: problem, params: { field: 'icon' } });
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

/**
 * Network hosts, consent and capabilities the user still has to approve before the plugin may start.
 * Capabilities are asked for only by plugins that explain them (`permissions.reasons`, manifest
 * format 1), once, and again when an update adds one.
 */
export function pendingApproval(manifest: ExtensionManifest): { network: string[]; consent?: ExtensionConsent; capabilities: ExtensionCapability[] } | undefined {
  const granted = new Set(manifest.grants?.network ?? []);
  const network = (manifest.network ?? []).filter((host) => !granted.has(host));
  const consent = manifest.consent && (manifest.grants?.consent?.version ?? 0) < manifest.consent.version ? manifest.consent : undefined;
  const explained = Object.keys(manifest.permissions?.reasons ?? {}).length > 0;
  const seen = new Set(manifest.grants?.capabilities ?? []);
  const capabilities = explained ? (manifest.capabilities ?? []).filter((capability) => capability !== 'avatar-loader' && !seen.has(capability)) : [];
  return network.length || consent || capabilities.length ? { network, consent, capabilities } : undefined;
}
