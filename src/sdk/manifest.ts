import type { ExtensionCapability } from './types';
import { parseSdkVersion } from './version';

/*
 * The manifest format and the rules the application's installer applies to it.
 * This file is shared: `src/manifest.ts` in the vtuber-lithing-sdk package and
 * `src/sdk/manifest.ts` in the application. Keep both identical apart from the
 * `.js` suffix of the imports; a test in the application compares them.
 */

/**
 * Highest manifest format this package describes. Put it in your manifest as
 * `"manifestVersion"`. A manifest without `manifestVersion` is format 0.
 */
export const MANIFEST_VERSION = 1;

/** One manifest format: the fields it adds and the first SDK and application that read it. */
export interface ManifestFormat {
  readonly version: number;
  /** Lowest `sdkVersion` a manifest of this format may declare. */
  readonly sinceSdk: string;
  /** First Vtuber-Lithing version that reads this format. */
  readonly sinceApp: string;
  /** Fields this format adds to the previous one. */
  readonly fields: readonly string[];
}

/** Every manifest format, oldest first. A new format is one more line here. */
export const MANIFEST_FORMATS: readonly ManifestFormat[] = [
  { version: 0, sinceSdk: '1.0.0', sinceApp: '1.0.0', fields: ['id', 'name', 'version', 'type', 'sdkVersion', 'entry', 'locales', 'description', 'capabilities', 'network', 'consent', 'dependencies'] },
  { version: 1, sinceSdk: '1.2.0', sinceApp: '1.2.0', fields: ['author', 'homepage', 'license', 'icon', 'minAppVersion', 'permissions'] }
];

/** Fields valid in every format: `$schema` is for editors, `manifestVersion` names the format. */
export const MANIFEST_META_FIELDS: readonly string[] = ['$schema', 'manifestVersion'];

/** Largest icon file accepted, in bytes. */
export const MANIFEST_ICON_MAX_BYTES = 256 * 1024;

/** Every capability the application knows. */
export const MANIFEST_CAPABILITIES: readonly ExtensionCapability[] = ['tracking', 'controls', 'avatar-loader', 'integration', 'expressions', 'network', 'hotkeys', 'overlay'];

/** `author`: a name, or a name with a link and an e-mail address. */
export type ManifestAuthor = string | { name: string; url?: string; email?: string };

/** `consent`: locale keys of the text shown before the first activation. */
export interface ManifestConsent {
  version: number;
  title: string;
  text: string;
  confirmations?: string[];
}

/** `permissions` (format 1). */
export interface ManifestPermissions {
  /** Locale key, by capability, of why the extension needs it; shown in the approval dialog. */
  reasons?: Partial<Record<ExtensionCapability, string>>;
}

/** What `manifest.json` may contain. */
export interface ExtensionManifestFile {
  /** For editors only: the JSON Schema that describes this file. */
  $schema?: string;
  /** Manifest format (0 when missing). */
  manifestVersion?: number;
  id: string;
  name: string;
  version: string;
  type?: 'plugin';
  sdkVersion?: string;
  entry?: string;
  locales: string;
  description?: string;
  capabilities?: ExtensionCapability[];
  network?: string[];
  consent?: ManifestConsent;
  dependencies?: string[];
  /** Format 1. */
  author?: ManifestAuthor;
  /** Format 1: `https://` address of the extension's page. */
  homepage?: string;
  /** Format 1: SPDX identifier or expression, such as `MIT`. */
  license?: string;
  /** Format 1: relative path to a PNG or SVG inside the ZIP. */
  icon?: string;
  /** Format 1: oldest Vtuber-Lithing version the extension runs on. */
  minAppVersion?: string;
  /** Format 1. */
  permissions?: ManifestPermissions;
}

/** A manifest after the checks: defaults filled in, `author` always an object. */
export interface CheckedManifest extends Omit<ExtensionManifestFile, '$schema' | 'author' | 'manifestVersion'> {
  manifestVersion: number;
  type: 'plugin';
  entry: string;
  capabilities: ExtensionCapability[];
  network: string[];
  dependencies: string[];
  author?: { name: string; url?: string; email?: string };
}

/**
 * Why a manifest is refused:
 * - `manifest-too-new`: its format is newer than the reader knows (update the application).
 * - `app-too-old`: `minAppVersion` is newer than the application (update the application).
 * - `field-needs-format`: a field of a newer format than the manifest declares.
 * - `format-needs-sdk`: the format needs a newer `sdkVersion` than the manifest declares.
 * - `invalid`: anything else.
 */
export type ManifestIssueCode = 'manifest-too-new' | 'app-too-old' | 'field-needs-format' | 'format-needs-sdk' | 'invalid';

export interface ManifestIssue {
  code: ManifestIssueCode;
  /** English description. */
  message: string;
  /** Values for a translated message: `field`, `required`, `declared`, `available`. */
  params: Record<string, string>;
}

export interface ManifestCheck {
  /** Set when there are no errors. */
  manifest?: CheckedManifest;
  /** Format the manifest declares (0 when missing). */
  manifestVersion: number;
  errors: ManifestIssue[];
  /** Accepted but worth fixing: unknown fields, fields ignored in a manifest without `manifestVersion`. */
  warnings: string[];
}

export interface ManifestReader {
  /** Highest format the reader understands; `MANIFEST_VERSION` by default. */
  manifestVersion?: number;
  /** The application's version, to check `minAppVersion`. Left out, only its form is checked. */
  appVersion?: string;
}

const idPattern = /^[a-z0-9][a-z0-9._-]+$/i;
const dependencyPattern = /^[a-z0-9._-]+$/i;
const localeKeyPattern = /^[a-zA-Z0-9_.-]{1,120}$/;
const pathPattern = /^[a-zA-Z0-9_./-]+$/;
const semverPattern = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,40})?$/;
const licensePattern = /^[A-Za-z0-9.+:() -]{1,100}$/;

/** Format that introduced `field`, or undefined for an unknown field. */
export function manifestFieldFormat(field: string): number | undefined {
  if (MANIFEST_META_FIELDS.includes(field)) return 0;
  return MANIFEST_FORMATS.find((format) => format.fields.includes(field))?.version;
}

/** Fields a manifest of `version` may contain. */
export function manifestFields(version: number): string[] {
  return [...MANIFEST_META_FIELDS, ...MANIFEST_FORMATS.filter((format) => format.version <= version).flatMap((format) => format.fields)];
}

/**
 * Compares two application versions (`1.2.0`, `1.2.0-beta.1`): negative when
 * `a` is older, positive when newer, 0 when equal. A pre-release is older than
 * its release.
 */
export function compareAppVersions(a: string, b: string): number {
  const parse = (version: string) => {
    const plain = version.trim().replace(/^v/i, '').split('+')[0];
    const dash = plain.indexOf('-');
    const core = dash < 0 ? plain : plain.slice(0, dash);
    return { parts: core.split('.').map((part) => Number.parseInt(part, 10) || 0), pre: dash < 0 ? '' : plain.slice(dash + 1) };
  };
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < Math.max(left.parts.length, right.parts.length); index++) {
    const difference = (left.parts[index] ?? 0) - (right.parts[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const x = left.pre.split('.');
  const y = right.pre.split('.');
  for (let index = 0; index < Math.max(x.length, y.length); index++) {
    if (x[index] === undefined) return -1;
    if (y[index] === undefined) return 1;
    const xNumber = /^\d+$/.test(x[index]);
    const yNumber = /^\d+$/.test(y[index]);
    if (xNumber && yNumber) {
      const difference = Number(x[index]) - Number(y[index]);
      if (difference !== 0) return Math.sign(difference);
    } else if (xNumber !== yNumber) {
      return xNumber ? -1 : 1;
    } else if (x[index] !== y[index]) {
      return x[index] < y[index] ? -1 : 1;
    }
  }
  return 0;
}

/** Same rule as `valid_host_pattern` in the application's backend. */
export function isValidHostPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== 'string') return false;
  const host = pattern.startsWith('*.') ? pattern.slice(2) : pattern;
  const labels = host.split('.');
  return host.length <= 253 && labels.length >= 2 && !/^[\d.]+$/.test(host)
    && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

/** Relative path inside the extension: no absolute paths, `..` or backslashes. */
export function isSafeRelativePath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= 200 && pathPattern.test(path) && !path.startsWith('/') && !path.split('/').includes('..');
}

/** Why `icon` is not acceptable as a path, or undefined. */
export function iconPathProblem(icon: unknown): string | undefined {
  if (!isSafeRelativePath(icon)) return 'icon must be a relative path inside the ZIP (letters, numbers, ., _, - and /; no .. or leading /).';
  if (!/\.(png|svg)$/i.test(icon)) return 'icon must be a .png or .svg file.';
  return undefined;
}

/** Why the icon file's content is not acceptable, or undefined. */
export function iconFileProblem(icon: string, bytes: Uint8Array): string | undefined {
  if (bytes.byteLength > MANIFEST_ICON_MAX_BYTES) return `icon ${icon} is larger than ${MANIFEST_ICON_MAX_BYTES / 1024} KB.`;
  if (/\.png$/i.test(icon)) {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (!signature.every((byte, index) => bytes[index] === byte)) return `icon ${icon} is not a PNG image.`;
  } else if (!/<svg[\s>/]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096)))) {
    return `icon ${icon} is not an SVG image.`;
  }
  return undefined;
}

/**
 * Applies the installer's rules to a parsed `manifest.json`. The application
 * refuses a manifest with errors; warnings are only logged.
 *
 * Fields of a newer format than the manifest declares are errors, except in a
 * manifest without `manifestVersion` (written before formats existed), where
 * they are ignored with a warning. An explicit `"manifestVersion": 0` is the
 * original format, checked strictly. Unknown fields are ignored with a warning.
 */
export function checkManifest(value: unknown, reader: ManifestReader = {}): ManifestCheck {
  const errors: ManifestIssue[] = [];
  const warnings: string[] = [];
  const fail = (message: string, code: ManifestIssueCode = 'invalid', params: Record<string, string> = {}) => { errors.push({ code, message, params }); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('The manifest must be a JSON object.');
    return { manifestVersion: 0, errors, warnings };
  }
  const raw = value as Record<string, unknown>;
  const supported = reader.manifestVersion ?? MANIFEST_VERSION;

  const declared = raw.manifestVersion !== undefined;
  if (declared && (typeof raw.manifestVersion !== 'number' || !Number.isInteger(raw.manifestVersion) || raw.manifestVersion < 0)) {
    fail('manifestVersion must be a whole number, 0 or more.', 'invalid', { field: 'manifestVersion' });
    return { manifestVersion: 0, errors, warnings };
  }
  const manifestVersion = declared ? raw.manifestVersion as number : 0;
  if (manifestVersion > supported) {
    fail(`This manifest uses format ${manifestVersion}; this reader knows formats up to ${supported}. Update the application.`, 'manifest-too-new', { required: String(manifestVersion), available: String(supported) });
    return { manifestVersion, errors, warnings };
  }

  // Which fields this format allows, and what to do with the others.
  const allowed = new Set(manifestFields(manifestVersion));
  const fields: Record<string, unknown> = {};
  for (const [field, fieldValue] of Object.entries(raw)) {
    if (allowed.has(field)) { fields[field] = fieldValue; continue; }
    const format = manifestFieldFormat(field);
    if (format === undefined) warnings.push(`Unknown field "${field}" is ignored.`);
    else if (!declared) warnings.push(`"${field}" is ignored: it needs "manifestVersion": ${format} or later.`);
    else fail(`"${field}" needs "manifestVersion": ${format} or later; this manifest declares ${manifestVersion}.`, 'field-needs-format', { field, required: String(format), declared: String(manifestVersion) });
  }

  // The format's minimum sdkVersion.
  const format = MANIFEST_FORMATS.find((item) => item.version === manifestVersion);
  const sdkVersion = fields.sdkVersion;
  const parsedSdk = typeof sdkVersion === 'string' ? parseSdkVersion(sdkVersion) : undefined;
  if (sdkVersion !== undefined && !parsedSdk) fail('sdkVersion must look like 1.0.0.', 'invalid', { field: 'sdkVersion' });
  if (format && manifestVersion > 0 && (sdkVersion === undefined || (parsedSdk && compareSdk(parsedSdk, parseSdkVersion(format.sinceSdk)!) < 0))) {
    fail(`"manifestVersion": ${manifestVersion} needs "sdkVersion" ${format.sinceSdk} or later${sdkVersion === undefined ? '' : `; this manifest declares ${String(sdkVersion)}`}.`, 'format-needs-sdk', { required: format.sinceSdk, declared: sdkVersion === undefined ? '' : String(sdkVersion), format: String(manifestVersion) });
  }

  // Format 0 fields.
  const id = fields.id;
  if (typeof id !== 'string' || !idPattern.test(id)) fail('id is required: letters, numbers, ., _ and -.', 'invalid', { field: 'id' });
  const name = fields.name;
  if (typeof name !== 'string' || !name.trim()) fail('name is required.', 'invalid', { field: 'name' });
  const version = fields.version;
  if (typeof version !== 'string' || !version.trim()) fail('version is required.', 'invalid', { field: 'version' });
  if (fields.type !== undefined && fields.type !== 'plugin') fail('type must be "plugin".', 'invalid', { field: 'type' });
  const entry = fields.entry ?? 'index.js';
  if (!isSafeRelativePath(entry) || !/\.m?js$/.test(entry)) fail('entry must be a relative path to a .js or .mjs file.', 'invalid', { field: 'entry' });
  const locales = fields.locales;
  if (!isSafeRelativePath(locales)) fail('locales is required: a relative folder that contains en.json.', 'invalid', { field: 'locales' });
  const description = fields.description;
  if (description !== undefined && typeof description !== 'string') fail('description must be text.', 'invalid', { field: 'description' });
  const capabilities = fields.capabilities ?? [];
  if (!Array.isArray(capabilities) || !capabilities.every((capability) => typeof capability === 'string')) fail('capabilities must be a list.', 'invalid', { field: 'capabilities' });
  else {
    const unknown = capabilities.find((capability) => !MANIFEST_CAPABILITIES.includes(capability as ExtensionCapability));
    if (unknown !== undefined) fail(`Unknown capability: ${unknown}`, 'invalid', { field: 'capabilities' });
  }
  const capabilityList = Array.isArray(capabilities) ? capabilities as ExtensionCapability[] : [];
  const network = fields.network ?? [];
  if (!Array.isArray(network)) fail('network must be a list of hostnames.', 'invalid', { field: 'network' });
  else {
    const invalidHost = network.find((pattern) => !isValidHostPattern(pattern));
    if (invalidHost !== undefined) fail(`Invalid network host: ${String(invalidHost)}`, 'invalid', { field: 'network' });
    if (network.length && !capabilityList.includes('network')) fail('network hosts require the network capability.', 'invalid', { field: 'network' });
  }
  const dependencies = fields.dependencies ?? [];
  if (!Array.isArray(dependencies) || !dependencies.every((dependency) => typeof dependency === 'string' && dependencyPattern.test(dependency))) fail('dependencies must be a list of module ids.', 'invalid', { field: 'dependencies' });
  const consent = fields.consent === undefined ? undefined : checkConsent(fields.consent, fail);

  // Format 1 fields.
  const author = fields.author === undefined ? undefined : checkAuthor(fields.author, fail, warnings);
  const homepage = fields.homepage;
  if (homepage !== undefined && !isHttpsUrl(homepage)) fail('homepage must be an https:// address.', 'invalid', { field: 'homepage' });
  const license = fields.license;
  if (license !== undefined && (typeof license !== 'string' || !licensePattern.test(license))) fail('license must be an SPDX identifier or expression, such as MIT or Apache-2.0.', 'invalid', { field: 'license' });
  const icon = fields.icon;
  const iconProblem = icon === undefined ? undefined : iconPathProblem(icon);
  if (iconProblem) fail(iconProblem, 'invalid', { field: 'icon' });
  const minAppVersion = fields.minAppVersion;
  if (minAppVersion !== undefined) {
    if (typeof minAppVersion !== 'string' || !semverPattern.test(minAppVersion)) fail('minAppVersion must look like 1.2.0 or 1.2.0-beta.1.', 'invalid', { field: 'minAppVersion' });
    else if (reader.appVersion && compareAppVersions(reader.appVersion, minAppVersion) < 0) {
      fail(`This extension needs Vtuber-Lithing ${minAppVersion} or later; this is ${reader.appVersion}. Update the application.`, 'app-too-old', { required: minAppVersion, available: reader.appVersion });
    }
  }
  const permissions = fields.permissions === undefined ? undefined : checkPermissions(fields.permissions, capabilityList, fail, warnings);

  if (errors.length) return { manifestVersion, errors, warnings };
  const manifest: CheckedManifest = {
    manifestVersion, id: id as string, name: name as string, version: version as string, type: 'plugin', entry: entry as string, locales: locales as string,
    capabilities: capabilityList, network: network as string[], dependencies: dependencies as string[]
  };
  if (typeof sdkVersion === 'string') manifest.sdkVersion = sdkVersion;
  if (typeof description === 'string') manifest.description = description;
  if (consent) manifest.consent = consent;
  if (author) manifest.author = author;
  if (typeof homepage === 'string') manifest.homepage = homepage;
  if (typeof license === 'string') manifest.license = license;
  if (typeof icon === 'string') manifest.icon = icon;
  if (typeof minAppVersion === 'string') manifest.minAppVersion = minAppVersion;
  if (permissions) manifest.permissions = permissions;
  return { manifest, manifestVersion, errors, warnings };
}

function compareSdk(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

type Fail = (message: string, code?: ManifestIssueCode, params?: Record<string, string>) => void;

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}

function checkConsent(value: unknown, fail: Fail): ManifestConsent | undefined {
  const consent = value as Partial<ManifestConsent> | null;
  const key = (item: unknown) => typeof item === 'string' && localeKeyPattern.test(item);
  if (!consent || typeof consent !== 'object' || !Number.isInteger(consent.version) || (consent.version ?? 0) < 1 || !key(consent.title) || !key(consent.text)) {
    fail('consent needs a positive integer version and the locale keys title and text.', 'invalid', { field: 'consent' });
    return undefined;
  }
  const confirmations = consent.confirmations ?? [];
  if (!Array.isArray(confirmations) || confirmations.length > 8 || !confirmations.every(key)) {
    fail('consent.confirmations must be up to 8 locale keys.', 'invalid', { field: 'consent' });
    return undefined;
  }
  return { version: consent.version!, title: consent.title!, text: consent.text!, confirmations };
}

function checkAuthor(value: unknown, fail: Fail, warnings: string[]): CheckedManifest['author'] {
  const text = (item: unknown) => typeof item === 'string' && item.trim().length > 0 && item.length <= 100;
  if (typeof value === 'string') {
    if (text(value)) return { name: value.trim() };
  } else if (value && typeof value === 'object' && !Array.isArray(value)) {
    const author = value as Record<string, unknown>;
    const extra = Object.keys(author).filter((key) => !['name', 'url', 'email'].includes(key));
    if (extra.length) warnings.push(`Unknown author field "${extra[0]}" is ignored.`);
    const urlOk = author.url === undefined || isHttpsUrl(author.url);
    const emailOk = author.email === undefined || (typeof author.email === 'string' && author.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(author.email));
    if (text(author.name) && urlOk && emailOk) {
      const result: { name: string; url?: string; email?: string } = { name: (author.name as string).trim() };
      if (author.url !== undefined) result.url = author.url as string;
      if (author.email !== undefined) result.email = author.email as string;
      return result;
    }
  }
  fail('author must be a name (up to 100 characters) or { "name", "url" (https), "email" }.', 'invalid', { field: 'author' });
  return undefined;
}

function checkPermissions(value: unknown, capabilities: readonly ExtensionCapability[], fail: Fail, warnings: string[]): ManifestPermissions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('permissions must be an object, such as { "reasons": { "network": "reason.network" } }.', 'invalid', { field: 'permissions' });
    return undefined;
  }
  const permissions = value as Record<string, unknown>;
  for (const key of Object.keys(permissions)) if (key !== 'reasons') warnings.push(`Unknown permissions field "${key}" is ignored.`);
  if (permissions.reasons === undefined) return {};
  const reasons = permissions.reasons;
  if (!reasons || typeof reasons !== 'object' || Array.isArray(reasons)) {
    fail('permissions.reasons must map capabilities to locale keys.', 'invalid', { field: 'permissions' });
    return undefined;
  }
  const result: Partial<Record<ExtensionCapability, string>> = {};
  for (const [capability, key] of Object.entries(reasons)) {
    if (!capabilities.includes(capability as ExtensionCapability)) {
      fail(`permissions.reasons.${capability}: the manifest does not request the ${capability} capability.`, 'invalid', { field: 'permissions' });
    } else if (typeof key !== 'string' || !localeKeyPattern.test(key)) {
      fail(`permissions.reasons.${capability} must be a locale key.`, 'invalid', { field: 'permissions' });
    } else {
      result[capability as ExtensionCapability] = key;
    }
  }
  return { reasons: result };
}
