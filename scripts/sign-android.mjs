// Signs the Android release APK so it installs over the published app, and (for official
// releases) adds the updater signature the app's self-update checks.
//
//   node scripts/sign-android.mjs                 sign the newest app-*-release-unsigned.apk
//   node scripts/sign-android.mjs --updater       also write <apk>.sig with the primary updater key
//
// Reads ../vtuber-lithing-keys/release-key.txt (keystore, alias, password) and never prints the
// password: apksigner gets it through an environment variable. Output: the signed APK next to
// the unsigned one, named app-<abi>-release.apk (what scripts/collect-release.mjs picks up).
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const keys = resolve(root, '..', 'vtuber-lithing-keys');
const sdk = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');

const fields = Object.fromEntries(readFileSync(join(keys, 'release-key.txt'), 'utf8').split(/\r?\n/)
  .map((line) => line.match(/^\s*([^=:]+?)\s*[=:]\s*(.*?)\s*$/)).filter(Boolean).map((match) => [match[1].toLowerCase(), match[2]]));
for (const field of ['keystore', 'alias', 'password']) if (!fields[field]) throw new Error(`release-key.txt has no "${field}".`);
const keystore = isAbsolute(fields.keystore) ? fields.keystore : join(keys, fields.keystore);

const buildTools = join(sdk, 'build-tools');
const tools = readdirSync(buildTools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
const exe = (name) => join(buildTools, tools, process.platform === 'win32' ? (name === 'apksigner' ? 'apksigner.bat' : `${name}.exe`) : name);
const run = (command, args, env = process.env) => {
  const result = spawnSync(command, args, { stdio: 'inherit', env, shell: command.endsWith('.bat') });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const outputs = join(root, 'src-tauri', 'gen', 'android', 'app', 'build', 'outputs', 'apk');
const walk = (dir) => existsSync(dir) ? readdirSync(dir).flatMap((entry) => statSync(join(dir, entry)).isDirectory() ? walk(join(dir, entry)) : [join(dir, entry)]) : [];
const unsigned = walk(outputs).filter((path) => /-release-unsigned\.apk$/.test(path)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!unsigned) throw new Error('No release APK. Build it first: pnpm tauri android build --apk --target aarch64');

const aligned = unsigned.replace(/-unsigned\.apk$/, '-aligned.apk');
const signed = join(dirname(unsigned), basename(unsigned).replace(/-unsigned\.apk$/, '.apk'));
rmSync(aligned, { force: true });
run(exe('zipalign'), ['-p', '-f', '4', unsigned, aligned]);
run(exe('apksigner'), ['sign', '--ks', keystore, '--ks-key-alias', fields.alias, '--ks-pass', 'env:VTL_KS_PASS', '--key-pass', 'env:VTL_KS_PASS', '--out', signed, aligned],
  { ...process.env, VTL_KS_PASS: fields.password });
rmSync(aligned, { force: true });
run(exe('apksigner'), ['verify', '--print-certs', signed]);
console.log(`Signed: ${signed}`);

if (process.argv.includes('--updater')) {
  const updaterKey = join(keys, 'updater-primary.key');
  if (!existsSync(updaterKey)) throw new Error('No updater-primary.key. Run node scripts/updater-keys.mjs generate first.');
  // The key's password: TAURI_SIGNING_PRIVATE_KEY_PASSWORD, or updater-primary.password next to
  // the key (never printed), or the Tauri CLI asks for it.
  const passwordFile = join(keys, 'updater-primary.password');
  const env = { ...process.env };
  if (!env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD && existsSync(passwordFile)) env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = readFileSync(passwordFile, 'utf8').trim();
  // The apps require the version inside the signed comment (requireSignedVersion in tauri.conf.json).
  const { version } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  run(process.execPath, [join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'signer', 'sign', '--app-version', version, '-f', updaterKey, signed], env);
  // collect-release.mjs pairs app-*-release.apk with app-*-release.apk.sig.
  console.log(`Updater signature: ${signed}.sig`);
}
