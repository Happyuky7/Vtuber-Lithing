import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Translate } from '../locales';

/** The project's update server; official releases only, never pre-releases. */
const updateManifest = 'https://updater.vtuber-lithing.happyuky7.com/latest.json';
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
}

/**
 * Why a check or an install stopped (app_updates.rs): `paused` (the project stopped
 * updates for security), `verification` (a signature or version did not match, nothing
 * was installed), `unreachable` (the update server did not answer, no pause published).
 */
export class UpdateProblem extends Error {
  constructor(readonly code: 'paused' | 'verification' | 'unreachable' | 'permission' | 'other', detail: string) {
    super(detail);
  }
}

function problem(error: unknown): UpdateProblem {
  const text = String(error);
  const code = text.slice(0, text.indexOf(':'));
  return new UpdateProblem(code === 'paused' || code === 'verification' || code === 'unreachable' || code === 'permission' ? code : 'other', text);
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
export async function checkForUpdate(currentVersion: string): Promise<UpdateInfo | undefined> {
  try {
    const update = await invoke<{ version: string; notes: string } | null>('update_check');
    if (!update) return undefined;
    return { version: update.version, url: `${releasesPage}/tag/v${update.version}`, notes: update.notes, installable: true };
  } catch (error) {
    // `manual`: this release is installed from the download page (latest.json says so, or it
    // has no signed installer for this platform). Same as a build that cannot install: announce it.
    if (!String(error).startsWith('unsupported') && !String(error).startsWith('manual')) throw problem(error);
    return announceOnly(currentVersion);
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

async function announceOnly(currentVersion: string): Promise<UpdateInfo | undefined> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(updateManifest, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new UpdateProblem('unreachable', `update server ${response.status}`);
    const release = await response.json() as { version?: string; notes?: string };
    const version = release.version?.replace(/^v/i, '').trim();
    if (!version) return undefined;
    return compareVersions(version, currentVersion) > 0 ? { version, url: officialDownloadPage, notes: release.notes ?? '' } : undefined;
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

/** Semantic version comparison; a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (version: string) => {
    const [core, pre = ''] = version.split('-', 2);
    return { parts: core.split('.').map((part) => Number.parseInt(part, 10) || 0), pre };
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
  return left.pre < right.pre ? -1 : 1;
}

/** Dialog announcing a new version, styled like the other notices. */
export function showUpdateDialog(t: Translate, currentVersion: string, update: UpdateInfo, actions: { download: () => void; install?: () => void; skip: () => void }): void {
  document.querySelector('.update-modal')?.remove();
  const modal = document.createElement('section');
  modal.className = 'notice-modal update-modal';
  const dialog = document.createElement('div');
  dialog.className = 'notice-dialog';
  const title = document.createElement('h1');
  title.textContent = t('updateAvailableTitle');
  const body = document.createElement('p');
  body.textContent = t('updateAvailableBody').replace('{version}', update.version).replace('{current}', currentVersion);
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
      ? button(t('installUpdate'), 'primary', actions.install)
      : button(t('downloadUpdate'), 'primary', actions.download),
    button(t('skipUpdate'), 'secondary', actions.skip),
    button(t('remindLater'), 'secondary', () => undefined)
  );
  dialog.append(buttons);
  modal.append(dialog);
  document.body.append(modal);
}
