import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ManifestError, describeManifestError, manifestIncompatibility, parseExtensionManifest, pendingApproval, verifyInstalledFiles } from '../src/app/extensions';
import { APP_VERSION } from '../src/app/version';
import { MANIFEST_FORMATS, MANIFEST_ICON_MAX_BYTES, MANIFEST_VERSION, checkManifest, compareAppVersions, iconFileProblem, iconPathProblem, manifestFieldFormat, manifestFields } from '../src/sdk/manifest';
import { SDK_VERSION } from '../src/sdk/version';
import { repoJson } from './helpers';

const f0 = { id: 'com.example.tool', name: 'Tool', version: '1.0.0', type: 'plugin', sdkVersion: '1.0.0', entry: 'dist/index.js', locales: 'locales', capabilities: ['controls', 'network'], network: ['api.example.com'] };
const f1 = { ...f0, manifestVersion: 1, sdkVersion: '1.2.0', author: { name: 'Your Name', url: 'https://example.com' }, homepage: 'https://example.com/tool', license: 'MIT', icon: 'assets/icon.svg', minAppVersion: '1.2.0-beta.1', permissions: { reasons: { network: 'reason.network' } } };
const codes = (value: unknown, reader?: Parameters<typeof checkManifest>[1]) => checkManifest(value, reader).errors.map((issue) => issue.code);
const t = ((key: string) => (repoJson<{ strings: Record<string, string> }>('src/locales/en.json').strings[key] ?? key)) as Parameters<typeof describeManifestError>[1];

describe('manifest formats table', () => {
  it('the application reads every format in the table, the newest is MANIFEST_VERSION, and each needs an SDK it provides', () => {
    expect(MANIFEST_FORMATS.map((format) => format.version)).toEqual(MANIFEST_FORMATS.map((_, index) => index));
    expect(MANIFEST_FORMATS.at(-1)!.version).toBe(MANIFEST_VERSION);
    expect(MANIFEST_VERSION).toBe(1);
    for (const format of MANIFEST_FORMATS) expect(compareAppVersions(SDK_VERSION, format.sinceSdk)).toBeGreaterThanOrEqual(0);
  });

  it('no field belongs to two formats; $schema and manifestVersion are valid everywhere', () => {
    const all = MANIFEST_FORMATS.flatMap((format) => format.fields);
    expect(new Set(all).size).toBe(all.length);
    expect(manifestFieldFormat('$schema')).toBe(0);
    expect(manifestFieldFormat('manifestVersion')).toBe(0);
    expect(manifestFieldFormat('icon')).toBe(1);
    expect(manifestFieldFormat('nope')).toBeUndefined();
    expect(manifestFields(0)).not.toContain('author');
    expect(manifestFields(1)).toContain('author');
  });
});

describe('manifestVersion', () => {
  it('missing means format 0: an existing plugin keeps working unchanged', () => {
    const check = checkManifest(f0);
    expect(check.errors).toEqual([]);
    expect(check.manifestVersion).toBe(0);
    expect(parseExtensionManifest(f0)).toMatchObject({ id: 'com.example.tool', manifestVersion: 0, entry: 'dist/index.js', network: ['api.example.com'] });
  });

  it('an explicit 0 is the original format, checked strictly', () => {
    expect(checkManifest({ ...f0, manifestVersion: 0 })).toMatchObject({ manifestVersion: 0, errors: [], warnings: [] });
    expect(parseExtensionManifest({ ...f0, manifestVersion: 0 })).toMatchObject({ manifestVersion: 0 });
  });

  it('$schema is allowed in any format and not stored', () => {
    expect(checkManifest({ ...f0, $schema: './node_modules/vtuber-lithing-sdk/manifest.schema.json' }).errors).toEqual([]);
    expect(parseExtensionManifest({ ...f0, $schema: 'x' })).not.toHaveProperty('$schema');
  });

  it('a format newer than the application knows is refused with "update the application"', () => {
    expect(codes({ ...f1, manifestVersion: 2 })).toEqual(['manifest-too-new']);
    expect(codes(f1, { manifestVersion: 0 })).toEqual(['manifest-too-new']);
    const error = (() => { try { parseExtensionManifest({ ...f1, manifestVersion: 2 }); } catch (caught) { return caught; } })();
    expect(error).toBeInstanceOf(ManifestError);
    expect(describeManifestError(error, t, 'Tool')).toBe(`Tool uses manifest format 2; this version of Vtuber-Lithing reads up to format ${MANIFEST_VERSION}. Update the application.`);
  });

  it('must be a whole number, 0 or more', () => {
    for (const value of [-1, 1.5, '1', null, true]) expect(codes({ ...f0, manifestVersion: value })).toEqual(['invalid']);
  });

  it('a stored plugin with a newer format does not start', () => {
    expect(manifestIncompatibility({ manifestVersion: MANIFEST_VERSION + 1 })?.code).toBe('manifest-too-new');
    expect(manifestIncompatibility({})).toBeUndefined();
    expect(manifestIncompatibility({ manifestVersion: 1 })).toBeUndefined();
    expect(manifestIncompatibility({ manifestVersion: 0 })).toBeUndefined();
  });
});

describe('fields and formats', () => {
  it('a full format 1 manifest is accepted and its new fields are stored', () => {
    expect(checkManifest(f1).errors).toEqual([]);
    expect(parseExtensionManifest(f1)).toMatchObject({ manifestVersion: 1, author: { name: 'Your Name', url: 'https://example.com' }, homepage: 'https://example.com/tool', license: 'MIT', icon: 'assets/icon.svg', minAppVersion: '1.2.0-beta.1', permissions: { reasons: { network: 'reason.network' } } });
  });

  it('a format 1 field in a manifest that declares format 0 is refused, naming the field and the format', () => {
    const check = checkManifest({ ...f0, manifestVersion: 0, author: 'Me' });
    expect(check.errors).toEqual([expect.objectContaining({ code: 'field-needs-format', params: { field: 'author', required: '1', declared: '0' } })]);
    const error = (() => { try { parseExtensionManifest({ ...f0, manifestVersion: 0, icon: 'icon.png' }); } catch (caught) { return caught; } })();
    expect(describeManifestError(error, t, 'Tool')).toBe('Tool: the manifest field "icon" needs "manifestVersion": 1 or later, but the manifest declares 0.');
  });

  it('without manifestVersion, newer fields are ignored with a warning (plugins written before formats existed)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const check = checkManifest({ ...f0, author: 'Me', license: 'MIT' });
    expect(check.errors).toEqual([]);
    expect(check.warnings).toHaveLength(2);
    expect(check.manifest).not.toHaveProperty('author');
    expect(parseExtensionManifest({ ...f0, author: 'Me' })).not.toHaveProperty('author');
    expect(warn).toHaveBeenCalled();
  });

  it('unknown fields are ignored with a warning in any format', () => {
    const check = checkManifest({ ...f1, futureThing: true });
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual(['Unknown field "futureThing" is ignored.']);
  });

  it('format 1 needs sdkVersion 1.2.0 or later', () => {
    expect(codes({ ...f1, sdkVersion: '1.1.0' })).toEqual(['format-needs-sdk']);
    expect(codes({ ...f1, sdkVersion: undefined })).toEqual(['format-needs-sdk']);
    expect(codes({ ...f1, sdkVersion: '1.2' })).toEqual([]);
    expect(codes({ ...f1, sdkVersion: '1.3.0' })).toEqual([]);
    const error = (() => { try { parseExtensionManifest({ ...f1, sdkVersion: '1.1.0' }); } catch (caught) { return caught; } })();
    expect(describeManifestError(error, t, 'Tool')).toBe('Tool: manifest format 1 needs "sdkVersion" 1.2.0 or later.');
  });

  it('values the backend sends as null are ignored, and the host\'s own keys are not unknown fields', () => {
    const check = parseExtensionManifest({ ...f0, description: null, enabled: true, bundled: false, installPath: 'C:/x' });
    expect(check.installPath).toBe('C:/x');
    expect(check.enabled).toBe(false);
  });
});

describe('minAppVersion', () => {
  it('accepts the current version and older, refuses a newer one with "update the application"', () => {
    expect(codes({ ...f1, minAppVersion: '1.0.0' }, { appVersion: '1.2.0-beta.1' })).toEqual([]);
    expect(codes({ ...f1, minAppVersion: '1.2.0-beta.1' }, { appVersion: '1.2.0-beta.1' })).toEqual([]);
    expect(codes({ ...f1, minAppVersion: '1.2.0-beta.2' }, { appVersion: '1.2.0-beta.1' })).toEqual(['app-too-old']);
    expect(codes({ ...f1, minAppVersion: '1.2.0' }, { appVersion: '1.2.0-beta.1' })).toEqual(['app-too-old']);
    expect(codes({ ...f1, minAppVersion: '1.2.0' }, { appVersion: '1.2.0' })).toEqual([]);
    expect(codes({ ...f1, minAppVersion: '9.0.0' })).toEqual([]);
  });

  it('must look like a version', () => {
    for (const value of ['1.2', 'latest', '1.2.0.0', 3]) expect(codes({ ...f1, minAppVersion: value })).toEqual(['invalid']);
  });

  it('the installer uses this application\'s version', () => {
    const error = (() => { try { parseExtensionManifest({ ...f1, minAppVersion: '99.0.0' }); } catch (caught) { return caught; } })();
    expect(describeManifestError(error, t, 'Tool')).toBe(`Tool needs Vtuber-Lithing 99.0.0 or later; this is ${APP_VERSION}. Update the application.`);
    expect(manifestIncompatibility({ minAppVersion: '99.0.0' })?.code).toBe('app-too-old');
    expect(manifestIncompatibility({ minAppVersion: '1.0.0' })).toBeUndefined();
  });
});

describe('icon', () => {
  it('path rules: relative, inside the ZIP, .png or .svg', () => {
    for (const good of ['icon.png', 'assets/icon.svg', 'a/b/c-1_2.PNG']) expect(iconPathProblem(good)).toBeUndefined();
    for (const bad of ['/icon.png', '../icon.png', 'assets/../../x.png', 'assets\\icon.png', 'C:/icon.png', 'icon.gif', 'icon.svg.js', '', 5, 'ícono.png']) expect(iconPathProblem(bad)).toBeDefined();
    expect(codes({ ...f1, icon: '../icon.png' })).toEqual(['invalid']);
  });

  it('file rules: size limit and real PNG or SVG content', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect(iconFileProblem('i.png', png)).toBeUndefined();
    expect(iconFileProblem('i.png', new TextEncoder().encode('<svg></svg>'))).toBeDefined();
    expect(iconFileProblem('i.svg', new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
    expect(iconFileProblem('i.svg', new TextEncoder().encode('hello'))).toBeDefined();
    const big = new Uint8Array(MANIFEST_ICON_MAX_BYTES + 1);
    big.set(png);
    expect(iconFileProblem('i.png', big)).toMatch(/larger/);
  });

  it('the installer refuses a declared icon missing from the ZIP', async () => {
    await expect(verifyInstalledFiles({ icon: 'icon.png' }, async () => undefined)).rejects.toBeInstanceOf(ManifestError);
    await expect(verifyInstalledFiles({ icon: 'icon.svg' }, async () => new TextEncoder().encode('<svg/>'))).resolves.toBeUndefined();
    await expect(verifyInstalledFiles({}, async () => undefined)).resolves.toBeUndefined();
  });
});

describe('other format 1 fields', () => {
  it('author: a name or { name, url, email }', () => {
    expect(checkManifest({ ...f1, author: 'Your Name' }).manifest?.author).toEqual({ name: 'Your Name' });
    for (const bad of ['', '   ', 'x'.repeat(101), {}, { name: 'A', url: 'http://x.com' }, { name: 'A', email: 'nope' }, ['A']]) expect(codes({ ...f1, author: bad })).toEqual(['invalid']);
  });

  it('homepage must be https, license SPDX-like', () => {
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'example.com', 5]) expect(codes({ ...f1, homepage: bad })).toEqual(['invalid']);
    for (const good of ['MIT', 'Apache-2.0', 'MIT OR Apache-2.0', 'LicenseRef-Proprietary']) expect(codes({ ...f1, license: good })).toEqual([]);
    for (const bad of ['', '<b>MIT</b>', 5]) expect(codes({ ...f1, license: bad })).toEqual(['invalid']);
  });

  it('permission reasons: only for requested capabilities, as locale keys', () => {
    expect(codes({ ...f1, permissions: { reasons: { hotkeys: 'reason.hotkeys' } } })).toEqual(['invalid']);
    expect(codes({ ...f1, permissions: { reasons: { network: 'has spaces' } } })).toEqual(['invalid']);
    expect(codes({ ...f1, permissions: [] })).toEqual(['invalid']);
    expect(checkManifest({ ...f1, permissions: { reasons: { controls: 'r.c' }, other: 1 } }).warnings).toEqual(['Unknown permissions field "other" is ignored.']);
  });
});

describe('format 0 rules are unchanged', () => {
  it('refuses what the installer always refused', () => {
    expect(() => parseExtensionManifest({ ...f0, id: '' })).toThrow();
    expect(() => parseExtensionManifest({ ...f0, locales: '../x' })).toThrow();
    expect(() => parseExtensionManifest({ ...f0, capabilities: ['root'] })).toThrow('Unknown capability: root');
    expect(() => parseExtensionManifest({ ...f0, capabilities: ['controls'] })).toThrow('network hosts require the network capability.');
    expect(() => parseExtensionManifest({ ...f0, network: ['*.com'] })).toThrow('Invalid network host');
    expect(() => parseExtensionManifest({ ...f0, sdkVersion: 'one' })).toThrow('sdkVersion must look like 1.0.0.');
    expect(() => parseExtensionManifest({ ...f0, consent: { version: 0, title: 'a', text: 'b' } })).toThrow(/consent/);
    expect(() => parseExtensionManifest({ ...f0, entry: '../index.js' })).toThrow(/entry/);
  });
});

describe('SDK package copy', () => {
  const candidates = ['public-release/sdk', '../public-release/sdk', '../../../public-release/sdk'].map((path) => fileURLToPath(new URL(`../${path}/src/manifest.ts`, import.meta.url)));
  const sdkFile = candidates.find((path) => existsSync(path));

  it.skipIf(!sdkFile)('src/sdk/manifest.ts is the same file as the SDK package\'s src/manifest.ts', () => {
    const normalize = (text: string) => text.replace(/\r\n/g, '\n').replace(/from '(\.\/[a-z]+)\.js'/g, "from '$1'");
    expect(normalize(readFileSync(new URL('../src/sdk/manifest.ts', import.meta.url), 'utf8'))).toBe(normalize(readFileSync(sdkFile!, 'utf8')));
  });

  it.skipIf(!sdkFile)('the SDK\'s JSON Schema lists exactly the fields of the formats', () => {
    const schema = JSON.parse(readFileSync(sdkFile!.replace(/src[\\/]manifest\.ts$/, 'manifest.schema.json'), 'utf8')) as { properties: Record<string, unknown>; additionalProperties: boolean };
    expect(Object.keys(schema.properties).sort()).toEqual(manifestFields(MANIFEST_VERSION).sort());
    expect((schema.properties.manifestVersion as { maximum: number }).maximum).toBe(MANIFEST_VERSION);
  });
});

describe('approval of explained capabilities', () => {
  const base = parseExtensionManifest({ ...f1, network: [], capabilities: ['controls', 'hotkeys'], permissions: { reasons: { hotkeys: 'reason.hotkeys' } } });

  it('a plugin with permission reasons asks once for its capabilities, and again for a new one', () => {
    expect(pendingApproval(base)).toEqual({ network: [], consent: undefined, capabilities: ['controls', 'hotkeys'] });
    expect(pendingApproval({ ...base, grants: { capabilities: ['controls', 'hotkeys'] } })).toBeUndefined();
    expect(pendingApproval({ ...base, capabilities: ['controls', 'hotkeys', 'overlay'], grants: { capabilities: ['controls', 'hotkeys'] } })?.capabilities).toEqual(['overlay']);
  });

  it('plugins without reasons are approved as before: only new hosts or a newer consent open the dialog', () => {
    expect(pendingApproval(parseExtensionManifest({ ...f0, network: [], capabilities: ['controls', 'hotkeys'] }))).toBeUndefined();
    expect(pendingApproval(parseExtensionManifest(f0))).toEqual({ network: ['api.example.com'], consent: undefined, capabilities: [] });
  });
});
