// Official Android release: builds the arm64 APK with VTL_OFFICIAL_BUILD (so it updates itself,
// see src-tauri/src/app_updates.rs), signs it with the Android release key and adds the updater
// signature. Then run pnpm release:collect, which puts it in latest.json as android-aarch64.
//
//   pnpm release:android
//
// Needs the Android SDK and NDK (ANDROID_HOME, NDK_HOME) and ../vtuber-lithing-keys with
// release-key.txt, release.jks and updater-primary.key.
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const step = (args, env = process.env) => {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env, cwd: root });
  if (result.status !== 0) process.exit(result.status ?? 1);
};
step([join(root, 'scripts', 'tauri-dev.mjs'), 'android', 'build', '--apk', '--target', 'aarch64'], { ...process.env, VTL_OFFICIAL_BUILD: '1', ...(!process.argv.includes('--manual') ? { VTL_SELF_UPDATE: '1' } : {}) });
// The APK is also signed for the in-app updater (needs the updater keys); --manual skips it.
const selfUpdate = !process.argv.includes('--manual');
step([join(root, 'scripts', 'sign-android.mjs'), ...(selfUpdate ? ['--updater'] : [])]);
