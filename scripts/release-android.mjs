// Official Android release: builds the arm64 APK with VTL_OFFICIAL_BUILD (so it updates itself,
// see src-tauri/src/app_updates.rs), signs it with the Android release key and adds the updater
// signature. Then run pnpm release:collect, which puts it in latest.json as android-aarch64.
//
//   pnpm release:android
//
// Needs the Android SDK and NDK (ANDROID_HOME, NDK_HOME) and ../vtuber-lithing-keys with
// release-key.txt, release.jks and updater-primary.key.
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');

// Gradle 8.14 (the Android project's wrapper) cannot run on Java 25 or newer: it fails with just
// "> 25.0.3" while configuring :buildSrc. When JAVA_HOME is newer than 24, this build uses an
// installed JDK 21 or 17 instead (ANDROID_JAVA_HOME first); the system JAVA_HOME is not changed.
const javaMajor = (home) => {
  const result = spawnSync(join(home, 'bin', 'java'), ['-version'], { encoding: 'utf8' });
  const match = /version "(\d+)(?:\.(\d+))?/.exec(`${result.stderr}${result.stdout}`);
  if (!match) return 0;
  return match[1] === '1' ? Number(match[2]) : Number(match[1]);
};
const jdkCandidates = () => {
  const found = [];
  if (process.env.ANDROID_JAVA_HOME) found.push(process.env.ANDROID_JAVA_HOME);
  const parents = process.platform === 'win32'
    ? ['C:\\Program Files\\Zulu', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Microsoft', 'C:\\Program Files\\Java', join(os.homedir(), '.gradle', 'jdks'), join(os.homedir(), '.jdks')]
    : ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines', join(os.homedir(), '.gradle', 'jdks'), join(os.homedir(), '.jdks')];
  for (const parent of parents) {
    if (!existsSync(parent)) continue;
    for (const name of readdirSync(parent)) {
      const home = existsSync(join(parent, name, 'Contents', 'Home')) ? join(parent, name, 'Contents', 'Home') : join(parent, name);
      if (existsSync(join(home, 'bin'))) found.push(home);
    }
  }
  return found;
};
const buildEnv = { ...process.env };
const current = process.env.JAVA_HOME ? javaMajor(process.env.JAVA_HOME) : 0;
if (!current || current > 24) {
  const usable = jdkCandidates().map((home) => ({ home, major: javaMajor(home) })).filter(({ major }) => major >= 17 && major <= 24).sort((a, b) => b.major - a.major);
  if (usable.length) {
    console.log(`JAVA_HOME is ${current ? `Java ${current}` : 'not set'}; the Android build uses Java ${usable[0].major} at ${usable[0].home}.`);
    buildEnv.JAVA_HOME = usable[0].home;
  } else {
    console.warn(`JAVA_HOME is ${current ? `Java ${current}` : 'not set'} and no JDK 17-24 was found: Gradle 8.14 may fail. Install JDK 21 or set ANDROID_JAVA_HOME.`);
  }
}
const step = (args, env = process.env) => {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env, cwd: root });
  if (result.status !== 0) process.exit(result.status ?? 1);
};
step([join(root, 'scripts', 'tauri-dev.mjs'), 'android', 'build', '--apk', '--target', 'aarch64'], { ...buildEnv, VTL_OFFICIAL_BUILD: '1', ...(!process.argv.includes('--manual') ? { VTL_SELF_UPDATE: '1' } : {}) });
// The APK is also signed for the in-app updater (needs the updater keys); --manual skips it.
const selfUpdate = !process.argv.includes('--manual');
step([join(root, 'scripts', 'sign-android.mjs'), ...(selfUpdate ? ['--updater'] : [])]);
