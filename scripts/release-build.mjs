// Official release build (VTL_OFFICIAL_BUILD + VTL_SELF_UPDATE): the hardware survey is active,
// the installers are signed (.sig) and the app offers new versions with "Update now" (the user
// decides; nothing is installed without pressing it).
//
//   pnpm release:build                  signed with the primary updater key
//   pnpm release:build --emergency      signed with the emergency key (after revoking the primary)
//   pnpm release:build --manual         no keys: the app only announces new versions and opens
//                                       the download page
//
// A pre-release (a version like 1.1.0-beta.1 in tauri.conf.json, Cargo.toml and package.json)
// goes to the Beta channel: release:collect writes beta.json instead of latest.json. On Windows
// only the NSIS installer is built for it: an MSI version has no room for "-beta.1".
//
// then   pnpm release:collect
//
// Self-update needs the updater keys in ../vtuber-lithing-keys (updater-primary.key,
// updater-emergency.key), never in this repository: see scripts/updater-keys.mjs. The key's
// password is read from TAURI_SIGNING_PRIVATE_KEY_PASSWORD or ../vtuber-lithing-keys/
// updater-<primary|emergency>.password, or else asked for by the Tauri CLI.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const selfUpdate = !args.includes('--manual');
const emergency = args.includes('--emergency');
const env = { ...process.env, VTL_OFFICIAL_BUILD: '1' };
const extra = [];
const { version } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
if (version.includes('-')) {
  console.log(`Pre-release ${version}: Beta channel (beta.json).`);
  if (process.platform === 'win32' && !args.includes('--bundles')) extra.push('--bundles', 'nsis');
}

if (selfUpdate) {
  const which = emergency ? 'emergency' : 'primary';
  const keyFile = join(resolve(root, '..', 'vtuber-lithing-keys'), `updater-${which}.key`);
  if (!existsSync(keyFile)) {
    console.error(`No ${which} updater key at ${keyFile}. Create the keys with: node scripts/updater-keys.mjs generate`);
    process.exit(1);
  }
  // The app must trust the key that signs: its public half is the one built into app_updates.rs.
  const shipped = readFileSync(join(root, 'src-tauri', 'updater-keys', `${which}.pub`), 'utf8').trim();
  if (readFileSync(`${keyFile}.pub`, 'utf8').trim() !== shipped) {
    console.error(`src-tauri/updater-keys/${which}.pub is not the public half of ${keyFile}. Run: node scripts/updater-keys.mjs install`);
    process.exit(1);
  }
  env.VTL_SELF_UPDATE = '1';
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyFile, 'utf8').trim();
  // Optional: updater-<which>.password next to the key, read here and never printed.
  const passwordFile = join(dirname(keyFile), `updater-${which}.password`);
  if (!env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD && existsSync(passwordFile)) env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = readFileSync(passwordFile, 'utf8').trim();
  extra.push('--config', join('src-tauri', 'tauri.release.conf.json'));
} else {
  console.log('Manual updates: the app announces new versions and opens the download page (no updater keys needed).');
}

const result = spawnSync(process.execPath, [
  join(root, 'scripts', 'tauri-dev.mjs'),
  'build',
  ...extra,
  ...args.filter((arg) => arg !== '--emergency' && arg !== '--manual')
], { stdio: 'inherit', env, cwd: root });
process.exit(result.status ?? 1);
