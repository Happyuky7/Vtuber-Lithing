// Gathers the built installers into otros/release/v<version>/ with the names the
// website links to, and writes SHA256SUMS.txt next to them. After a signed build
// (`pnpm release:build`) it also copies the updater signatures and writes
// latest.json, which installed apps read to update themselves.
//
//   pnpm release:collect               (bundles in src-tauri/target and the Android build)
//   pnpm release:collect <dir> [<dir>] (also scans folders, e.g. Linux packages from Docker)
//
// Upload everything in that folder to the GitHub release v<version>.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const name = 'Vtuber-Lithing';

// What the website expects for each package (public-release/website/src/config/site.ts).
// `updater`: the platform key in latest.json; the installer and its .sig are what the app updates from.
const targets = [
  { match: /_x64-setup\.exe$/i, out: `${name}_${version}_x64-setup.exe`, updater: 'windows-x86_64' },
  // tauri adds the WiX language (`_en-US`); the release drops it.
  { match: /_x64(_[a-z]{2}-[A-Z]{2})?\.msi$/, out: `${name}_${version}_x64.msi` },
  { match: /\.AppImage$/, out: `${name}_${version}_amd64.AppImage`, updater: 'linux-x86_64' },
  { match: /_amd64\.deb$/, out: `${name}_${version}_amd64.deb` },
  { match: /\.x86_64\.rpm$/, out: `${name}-${version}-1.x86_64.rpm` },
  // A signed release APK only; the debug and unsigned ones are never published.
  { match: /^app-(arm64|universal)-release\.apk$/, out: `${name}_${version}_arm64.apk`, updater: 'android-aarch64' }
];

const searchDirs = [
  join(root, 'src-tauri', 'target', 'release', 'bundle'),
  // `pnpm tauri build` / `pnpm release:build` build here (scripts/tauri-dev.mjs).
  join(process.env.CARGO_TARGET_DIR ?? join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'vtuber-lite', 'cargo-target'), 'release', 'bundle'),
  join(root, 'src-tauri', 'gen', 'android', 'app', 'build', 'outputs', 'apk'),
  ...process.argv.slice(2).filter((arg) => !arg.startsWith('--')).map((dir) => resolve(dir))
];

function walk(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, found);
    else found.push(path);
  }
  return found;
}

const files = searchDirs.flatMap((dir) => walk(dir));
const outDir = join(root, 'otros', 'release', `v${version}`);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const sums = [];
const platforms = {};
const repository = 'https://github.com/Happyuky7/Vtuber-Lithing';
for (const target of targets) {
  // Prefer files of this version; among them, the newest.
  const candidates = files
    .filter((path) => target.match.test(basename(path)))
    .filter((path) => basename(path).startsWith('app-') || basename(path).includes(version))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!candidates.length) {
    console.log(`  missing  ${target.out}`);
    continue;
  }
  const destination = join(outDir, target.out);
  copyFileSync(candidates[0], destination);
  const hash = createHash('sha256').update(readFileSync(destination)).digest('hex');
  sums.push(`${hash}  ${target.out}`);
  console.log(`  ok       ${target.out}  ←  ${candidates[0]}`);
  const signature = `${candidates[0]}.sig`;
  // The apps require the version inside the signed comment (requireSignedVersion): a signature
  // without `version:<version>` makes every installed app refuse the update as unverified.
  const signedFor = existsSync(signature) ? Buffer.from(readFileSync(signature, 'utf8').trim(), 'base64').toString('utf8').match(/\tversion:([^\t\r\n]+)/)?.[1] : undefined;
  if (target.updater && existsSync(signature) && signedFor !== version) {
    console.log(`  BAD .sig  ${target.out}: signed for ${signedFor ?? 'no version'}, not ${version}; re-sign with \`pnpm tauri signer sign --app-version ${version}\`. Left out of latest.json.`);
  } else if (target.updater && existsSync(signature) && statSync(signature).mtimeMs >= statSync(candidates[0]).mtimeMs) {
    copyFileSync(signature, `${destination}.sig`);
    platforms[target.updater] = {
      signature: readFileSync(signature, 'utf8').trim(),
      url: `${repository}/releases/download/v${version}/${target.out}`
    };
  } else if (target.updater) {
    console.log(`  no .sig   ${target.out}: not built with pnpm release:build, installed apps will not update to it`);
  }
}

// latest.json: installed apps read it only from the update server
// (updater.vtuber-lithing.happyuky7.com, src-tauri/src/app_updates.rs). Publish the GitHub
// release with the installers first, then commit this file as updater/latest.json of the website
// repository and git pull on the VPS. A pre-release (1.1.0-beta.1) writes beta.json instead, read
// only by apps on the Beta channel: publish its GitHub release as a pre-release and commit the file
// as updater/beta.json; latest.json stays on the last stable release.
// With manual updates (no .sig files) it only carries the version and notes: the app announces
// the new version and opens the download page.
{
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const section = changelog.split(/^## /m).find((part) => part.startsWith(version));
  const notes = section ? section.slice(section.indexOf('\n') + 1).trim() : '';
  // manual: the app only announces this version and opens the download page. Set by --manual, or
  // by itself when nothing is signed (so a release built without the keys can never be half-installed).
  const manual = process.argv.includes('--manual') || !Object.keys(platforms).length;
  const manifest = version.includes('-') ? 'beta.json' : 'latest.json';
  writeFileSync(join(outDir, manifest), `${JSON.stringify({ version, notes, pub_date: new Date().toISOString(), manual, platforms }, null, 2)}\n`);
  if (manual) console.log(`  manual   ${manifest}: installed apps will show the notice and open the download page`);
  console.log(`  ok       ${manifest} (${Object.keys(platforms).join(', ')}): after the GitHub release${manifest === 'beta.json' ? ' (as a pre-release)' : ''}, commit it as updater/${manifest} in the website repository (git pull on the VPS)`);
}

writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
console.log(`\n${sums.length} file(s) in ${outDir.slice(root.length + 1)}, with SHA256SUMS.txt`);
