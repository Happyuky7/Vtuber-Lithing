// The two updater keys (see src-tauri/src/app_updates.rs).
//
//   node scripts/updater-keys.mjs generate   create both key pairs in ../vtuber-lithing-keys;
//                                            the Tauri CLI asks for a password for each
//   node scripts/updater-keys.mjs install    copy their public halves into the app
//   node scripts/updater-keys.mjs revoke     the primary key leaked: sign its revocation with
//                                            the emergency key (writes updater-revocation.sig)
//   node scripts/updater-keys.mjs pause      stop all updates for security (writes updater-paused.sig);
//                                            delete the published file to resume them
//
// primary:   signs every release (pnpm release:build).
// emergency: signs only the revocation, and releases after it (pnpm release:build --emergency).
//            Keep it offline (a USB stick, a password manager), not on this PC.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const keys = resolve(root, '..', 'vtuber-lithing-keys');
const shipped = join(root, 'src-tauri', 'updater-keys');
const tauri = (args, env = process.env) => {
  const result = spawnSync(process.execPath, [join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'signer', ...args], { stdio: 'inherit', env });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const command = process.argv[2];
if (command === 'generate') {
  for (const which of ['primary', 'emergency']) {
    const file = join(keys, `updater-${which}.key`);
    if (existsSync(file)) { console.log(`Kept the existing ${file}`); continue; }
    console.log(`\n${which} key: choose a long password (a passphrase of several words) and store it safely.`);
    tauri(['generate', '-w', file]);
  }
  console.log('\nNow run: node scripts/updater-keys.mjs install');
} else if (command === 'install') {
  for (const which of ['primary', 'emergency']) {
    const pub = join(keys, `updater-${which}.key.pub`);
    if (!existsSync(pub)) { console.error(`Missing ${pub}. Run generate first.`); process.exit(1); }
    copyFileSync(pub, join(shipped, `${which}.pub`));
  }
  // tauri.conf.json needs a pubkey to load the plugin; the app sets the one it trusts at runtime.
  const config = join(root, 'src-tauri', 'tauri.conf.json');
  const text = readFileSync(config, 'utf8');
  const primary = readFileSync(join(shipped, 'primary.pub'), 'utf8').trim();
  writeFileSync(config, text.replace(/("pubkey":\s*")[^"]*(")/, `$1${primary}$2`));
  console.log('Public keys installed in src-tauri/updater-keys and tauri.conf.json. Commit them.');
} else if (command === 'revoke') {
  const message = join(keys, 'updater-revocation.txt');
  // The emergency key signs the revoked public key itself (app_updates.rs, revocation_message).
  writeFileSync(message, readFileSync(join(shipped, 'primary.pub'), 'utf8').trim());
  tauri(['sign', '-f', join(keys, 'updater-emergency.key'), message]);
  copyFileSync(`${message}.sig`, join(keys, 'updater-revocation.sig'));
  console.log([
    '',
    `Revocation written to ${join(keys, 'updater-revocation.sig')}. Publish it at all three:`,
    '  VPS: /var/www/vtuber-lithing/updater/revocation.sig    -> updater.vtuber-lithing.happyuky7.com/revocation.sig',
    '  VPS: /var/www/vtuber-lithing/notices/updater-revocation.sig -> vtuber-lithing.happyuky7.com/updater-revocation.sig',
    '  repository root, branch master: updater-revocation.sig',
    'From then on apps refuse updates signed with the primary key. Sign the next release with',
    '`pnpm release:build --emergency`, and ship new keys in it (generate + install) to rotate.'
  ].join('\n'));
} else if (command === 'pause') {
  // The emergency key signs a fixed sentence (app_updates.rs, PAUSE_MESSAGE).
  const message = join(keys, 'updater-paused.txt');
  writeFileSync(message, 'Vtuber-Lithing: updates paused for security');
  tauri(['sign', '-f', join(keys, 'updater-emergency.key'), message]);
  copyFileSync(`${message}.sig`, join(keys, 'updater-paused.sig'));
  console.log([
    '',
    `Pause written to ${join(keys, 'updater-paused.sig')}. Publish it at both (never only on the update server):`,
    '  VPS: /var/www/vtuber-lithing/notices/updater-paused.sig -> vtuber-lithing.happyuky7.com/updater-paused.sig',
    '  repository root, branch master: updater-paused.sig',
    'Apps then install nothing and tell users updates are paused for security. Delete both files to resume.'
  ].join('\n'));
} else {
  console.log('Usage: node scripts/updater-keys.mjs generate | install | revoke | pause');
}
