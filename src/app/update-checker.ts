import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Translate } from '../locales';
import type { UpdateChannel } from './app-settings';

/** The project's update server: stable releases, and pre-releases for the Beta channel. */
const updateManifest = 'https://updater.vtuber-lithing.happyuky7.com/latest.json';
const betaManifest = 'https://updater.vtuber-lithing.happyuky7.com/beta.json';
const releasesPage = 'https://github.com/Happyuky7/Vtuber-Lithing/releases';
/** Where users are sent when an update cannot be installed safely. */
export const officialDownloadPage = 'https://vtuber-lithing.happyuky7.com/download';

/** How often the automatic check may run. */
export const updateCheckInterval = 12 * 60 * 60 * 1000;

export interface UpdateInfo {
  version: string;
  url: string;
  notes: string;
  /** True when this build installs it itself (official desktop releases). */
  installable?: boolean;
  /** Older than this build: a beta on the Stable channel going back to the latest stable release. */
  downgrade?: boolean;
}

/**
 * Why a check or an install stopped (app_updates.rs): `paused` (the project stopped
 * updates for security), `verification` (a signature or version did not match, nothing
 * was installed), `unreachable` (the update server did not answer, no pause published).
 */
export class UpdateProblem extends Error {
  constructor(readonly code: 'paused' | 'verification' | 'unreachable' | 'permission' | 'downgrade' | 'other', detail: string) {
    super(detail);
  }
}

function problem(error: unknown): UpdateProblem {
  const text = String(error);
  const code = text.slice(0, text.indexOf(':'));
  return new UpdateProblem(code === 'paused' || code === 'verification' || code === 'unreachable' || code === 'permission' || code === 'downgrade' ? code : 'other', text);
}

/**
 * Looks for a newer official release on the update server. Resolves it when it is
 * newer than `currentVersion`, undefined when this build is up to date, and throws an
 * UpdateProblem otherwise. Together with the extension list (extension-updates.ts)
 * these are the only requests the application makes on its own, and both are turned
 * off with the same setting.
 *
 * Official desktop and Android builds ask the backend (app_updates.rs), which also
 * checks the project's security notices; Android then installs a signed APK through
 * the system installer. Other builds (dev, the streaming copy, forks built by hand)
 * read the same latest.json and only announce the release.
 */
export async function checkForUpdate(currentVersion: string, channel: UpdateChannel = 'stable'): Promise<UpdateInfo | undefined> {
  try {
    const update = await invoke<{ version: string; notes: string; downgrade?: boolean } | null>('update_check', { channel });
    if (!update) return undefined;
    return { version: update.version, url: `${releasesPage}/tag/v${update.version}`, notes: update.notes, installable: true, downgrade: Boolean(update.downgrade) };
  } catch (error) {
    // `manual`: this release is installed from the download page (latest.json says so, or it
    // has no signed installer for this platform). Same as a build that cannot install: announce it.
    if (!String(error).startsWith('unsupported') && !String(error).startsWith('manual')) throw problem(error);
    return announceOnly(currentVersion, channel);
  }
}

/**
 * Installs the update found by the last check: the backend downloads it, refuses it
 * unless its signature matches the trusted key, installs it and restarts the app. On
 * Android it resolves once the system installer is open (the user confirms there); a
 * `permission` problem means Android first opened "Install unknown apps".
 */
export async function installUpdate(onProgress: (percent: number) => void): Promise<void> {
  const stop = await listen<number>('update-progress', (event) => onProgress(event.payload));
  try {
    await invoke('update_install');
  } catch (error) {
    throw problem(error);
  } finally {
    stop();
  }
}

async function announceOnly(currentVersion: string, channel: UpdateChannel): Promise<UpdateInfo | undefined> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);
  const read = async (url: string) => {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new UpdateProblem('unreachable', `update server ${response.status}`);
    const release = await response.json() as { version?: string; notes?: string };
    const version = release.version?.replace(/^v/i, '').trim();
    return version ? { version, notes: release.notes ?? '' } : undefined;
  };
  try {
    // Beta keeps the newer of the two, like the backend; a missing beta.json is not an error.
    const [stable, beta] = await Promise.all([read(updateManifest), channel === 'beta' ? read(betaManifest).catch(() => undefined) : undefined]);
    const release = beta && (!stable || compareVersions(beta.version, stable.version) > 0) ? beta : stable;
    if (!release) return undefined;
    if (compareVersions(release.version, currentVersion) > 0) return { ...release, url: officialDownloadPage };
    // A beta on the Stable channel is offered the latest stable release even when it is older.
    const backToStable = channel === 'stable' && currentVersion.includes('-') && !release.version.includes('-') && compareVersions(release.version, currentVersion) !== 0;
    return backToStable ? { ...release, url: officialDownloadPage, downgrade: true } : undefined;
  } catch (error) {
    throw error instanceof UpdateProblem ? error : new UpdateProblem('unreachable', String(error));
  } finally {
    window.clearTimeout(timeout);
  }
}

/** A notice in the style of the update dialog: a title, a text and up to two buttons. */
export function showUpdateNotice(title: string, text: string, buttons: Array<{ label: string; primary?: boolean; action?: () => void }>): void {
  document.querySelector('.update-modal')?.remove();
  const modal = document.createElement('section');
  modal.className = 'notice-modal update-modal';
  const dialog = document.createElement('div');
  dialog.className = 'notice-dialog';
  const heading = document.createElement('h1');
  heading.textContent = title;
  const body = document.createElement('p');
  body.textContent = text;
  const row = document.createElement('div');
  row.className = 'update-actions';
  for (const item of buttons) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = item.primary ? 'primary' : 'secondary';
    element.textContent = item.label;
    element.addEventListener('click', () => { item.action?.(); modal.remove(); });
    row.append(element);
  }
  dialog.append(heading, body, row);
  modal.append(dialog);
  document.body.append(modal);
}

/**
 * Semantic version comparison; a pre-release sorts before its release, and its parts compare
 * numerically when they are numbers (1.1.0-beta.10 after 1.1.0-beta.2). Build metadata is ignored.
 */
export function compareVersions(a: string, b: string): number {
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
    } else if (xNumber !== yNumber) return xNumber ? -1 : 1;
    else if (x[index] !== y[index]) return x[index] < y[index] ? -1 : 1;
  }
  return 0;
}

/** Dialog announcing a new version, styled like the other notices. */
export function showUpdateDialog(t: Translate, currentVersion: string, update: UpdateInfo, actions: { download: () => void; install?: () => void; skip: () => void }): void {
  document.querySelector('.update-modal')?.remove();
  const modal = document.createElement('section');
  modal.className = 'notice-modal update-modal';
  const dialog = document.createElement('div');
  dialog.className = 'notice-dialog';
  const title = document.createElement('h1');
  title.textContent = t(update.downgrade ? 'updateBackToStableTitle' : 'updateAvailableTitle');
  const body = document.createElement('p');
  body.textContent = t(update.downgrade ? 'updateBackToStableBody' : 'updateAvailableBody').replace(/\{version\}/g, update.version).replace(/\{current\}/g, currentVersion);
  dialog.append(title, body);
  // Release notes come from GitHub; render them as plain text only.
  const notes = update.notes.trim();
  if (notes) {
    const pre = document.createElement('pre');
    pre.className = 'update-notes';
    pre.textContent = notes.length > 1200 ? `${notes.slice(0, 1200)}…` : notes;
    dialog.append(pre);
  }
  const buttons = document.createElement('div');
  buttons.className = 'update-actions';
  const button = (label: string, className: string, action: () => void) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.addEventListener('click', () => { action(); modal.remove(); });
    return element;
  };
  buttons.append(
    actions.install
      ? button(update.downgrade ? t('installStableVersion').replace('{version}', update.version) : t('installUpdate'), 'primary', actions.install)
      : button(t('downloadUpdate'), 'primary', actions.download),
    button(t('skipUpdate'), 'secondary', actions.skip),
    button(t('remindLater'), 'secondary', () => undefined)
  );
  dialog.append(buttons);
  modal.append(dialog);
  document.body.append(modal);
}
