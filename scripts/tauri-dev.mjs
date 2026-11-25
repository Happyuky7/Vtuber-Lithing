import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const tauriArgs = args.length > 0 ? args : ['dev'];
const cargoTargetDir = process.env.CARGO_TARGET_DIR ?? join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'vtuber-lite', 'cargo-target');
const tauriCli = join(process.cwd(), 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

/**
 * The dev page's origin is http://127.0.0.1:<port>, and the web view keeps localStorage and
 * IndexedDB (profiles, avatars, settings) per origin. A new port every run therefore started dev
 * with no data at all. Reuse the port saved from the last run, else 1420, and only pick (and save)
 * a new free port when both are taken.
 */
function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function devPort() {
  const saved = join(process.cwd(), 'node_modules', '.vtuber-lithing-dev-port');
  const previous = existsSync(saved) ? Number(readFileSync(saved, 'utf8')) : 0;
  if (previous > 0 && await isPortFree(previous)) return previous;
  if (await isPortFree(1420)) { writeFileSync(saved, '1420'); return 1420; }
  const port = await freePort();
  writeFileSync(saved, String(port));
  console.warn(`Port 1420 is busy: dev uses ${port}. Its data (profiles, settings) is separate from the one on 1420.`);
  return port;
}

function loadMsvcEnvironment(env) {
  if (process.platform !== 'win32' || spawnSync('where.exe', ['link.exe'], { stdio: 'ignore' }).status === 0) return env;
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) throw new Error('Instala Visual Studio Build Tools con Desktop development with C++.');
  const installationPath = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
  const vcvars = join(installationPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
  if (!installationPath || !existsSync(vcvars)) throw new Error('No se encontraron MSVC x64 y Windows SDK.');
  const output = execSync(`call "${vcvars}" >nul && set`, { encoding: 'utf8', shell: process.env.ComSpec ?? 'cmd.exe' });
  const result = { ...env };
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator > 0) result[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return result;
}

mkdirSync(cargoTargetDir, { recursive: true });

/**
 * A dev app left running from an earlier session locks its exe, so cargo cannot replace it and
 * `tauri dev` dies with "Access is denied". Only the binary built in this cargo target is stopped.
 */
function stopStaleDevApp() {
  if (process.platform !== 'win32') return;
  const exe = join(cargoTargetDir, 'debug', 'vtuber-lithing.exe');
  spawnSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Get-Process vtuber-lithing -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${exe.replace(/'/g, "''")}' } | Stop-Process -Force`
  ], { stdio: 'ignore' });
}

/**
 * `pnpm tauri streaming`: a frozen copy of the current code for going live while development goes
 * on. The frontend is built into .streaming/dist and the binary into its own cargo target, then
 * copied to .streaming/ under a different exe name (so dev tooling never stops it) and started
 * with the regular app id, i.e. your normal avatars and settings. `--run` starts the last copy
 * without rebuilding. `--next` builds the next copy beside a running one (it is live on stream):
 * nothing is stopped or started, and `--swap` puts it in place once the app is closed.
 */
if (tauriArgs[0] === 'streaming') {
  const root = process.cwd();
  const folder = join(root, '.streaming');
  const exe = join(folder, 'Vtuber-Lithing-Streaming.exe');
  const nextExe = join(folder, 'Vtuber-Lithing-Streaming.next.exe');
  const next = tauriArgs.includes('--next');
  const isRunning = () => spawnSync('tasklist', ['/FI', 'IMAGENAME eq Vtuber-Lithing-Streaming.exe', '/NH'], { encoding: 'utf8' }).stdout.includes('Vtuber-Lithing-Streaming.exe');
  if (tauriArgs.includes('--swap')) {
    if (!existsSync(nextExe)) throw new Error('No next copy. Run `pnpm tauri streaming --next` first.');
    if (isRunning()) throw new Error('The streaming copy is running. Close it first.');
    copyFileSync(nextExe, exe);
    rmSync(nextExe);
  } else
  if (!tauriArgs.includes('--run')) {
    if (process.platform !== 'win32') throw new Error('pnpm tauri streaming is set up for Windows.');
    if (!next && isRunning()) throw new Error('The streaming copy is running. Close it first, or use `pnpm tauri streaming --run`.');
    mkdirSync(folder, { recursive: true });
    const env = loadMsvcEnvironment({ ...process.env, CARGO_TARGET_DIR: `${cargoTargetDir}-streaming` });
    const vite = join(root, 'node_modules', 'vite', 'bin', 'vite.js');
    const step = (command, commandArgs) => {
      const result = spawnSync(process.execPath, [command, ...commandArgs], { stdio: 'inherit', env });
      if (result.status !== 0) process.exit(result.status ?? 1);
    };
    // The frontend is embedded in the exe, so the next copy's dist can sit beside the live one's.
    const dist = next ? 'dist-next' : 'dist';
    step(vite, ['build', '--outDir', join(folder, dist), '--emptyOutDir']);
    const config = JSON.stringify({ build: { frontendDist: `../.streaming/${dist}`, beforeBuildCommand: '' } });
    // `personal`: also loads the git-ignored personal/extensions (your own tweaks; see personal/README.md).
    step(tauriCli, ['build', '--no-bundle', '--features', 'personal', '--config', config]);
    copyFileSync(join(`${cargoTargetDir}-streaming`, 'release', 'vtuber-lithing.exe'), next ? nextExe : exe);
    // The native tracking engine looks for its models and DirectML next to the exe; without them it
    // falls back to the web engine.
    const release = join(`${cargoTargetDir}-streaming`, 'release');
    // A running copy that tracks natively holds them open; the ones already there stay then.
    try {
      if (existsSync(join(release, 'models'))) cpSync(join(release, 'models'), join(folder, 'models'), { recursive: true });
      if (existsSync(join(release, 'DirectML.dll'))) copyFileSync(join(release, 'DirectML.dll'), join(folder, 'DirectML.dll'));
    } catch (error) {
      if (!next) throw error;
    }
    if (next) { console.log(`Next streaming copy ready: ${nextExe}`); process.exit(0); }
  }
  if (!existsSync(exe)) throw new Error('No streaming copy yet. Run `pnpm tauri streaming` first.');
  spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
  console.log(`Streaming copy started: ${exe}`);
  process.exit(0);
}

// `tauri dev` / `tauri android dev`: serve Vite on a free port and point the app at it. The token
// makes the dev server answer only the app (see devAppOnly in vite.config.ts), not a browser.
const devEnv = {};
const devIndex = tauriArgs.indexOf('dev');
if (devIndex >= 0 && devIndex <= 1) {
  if (devIndex === 0) stopStaleDevApp();
  const port = await devPort();
  const token = randomBytes(16).toString('hex');
  const host = process.env.TAURI_DEV_HOST || '127.0.0.1';
  devEnv.VTL_DEV_PORT = String(port);
  devEnv.VTL_DEV_TOKEN = token;
  const config = JSON.stringify({ build: { devUrl: `http://${host}:${port}/?app=${token}` } });
  tauriArgs.splice(devIndex + 1, 0, '--config', config);
  console.log(`Dev server: http://${host}:${port} (app only)`);
}

const child = spawn(process.execPath, [tauriCli, ...tauriArgs], {
  stdio: 'inherit',
  env: loadMsvcEnvironment({
    ...process.env,
    ...devEnv,
    CARGO_TARGET_DIR: cargoTargetDir
  })
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 1);
});
