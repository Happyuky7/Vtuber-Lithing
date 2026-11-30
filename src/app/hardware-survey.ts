import { invoke } from '@tauri-apps/api/core';
import type { Translate } from '../locales';
import type { ApplicationSettings } from './app-settings';
import { dismissible } from './notice';

/**
 * The optional, anonymous hardware survey (HARDWARE_SURVEY_POLICY.md). The report is
 * built and sent by Rust (hardware_survey.rs) so the page can neither add to it nor
 * change it; this module only asks, shows what would be sent and decides when to send.
 */
export const HARDWARE_SURVEY_POLICY_URL = 'https://vtuber-lithing.happyuky7.com/legal/hardware-survey';
/** At most one report a month, unless the hardware changes. */
const RESEND_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** True only in official releases on Windows and Linux; development builds and forks never send. */
export async function hardwareSurveyAvailable(): Promise<boolean> {
  try { return await invoke<boolean>('hardware_survey_available'); }
  catch { return false; }
}

/** The exact report, as indented JSON. */
export function hardwareSurveyPreview(): Promise<string> {
  return invoke<string>('hardware_survey_preview');
}

/** Builds the report in Rust and sends it; rejects with the backend's error code. */
export function sendHardwareSurvey(): Promise<void> {
  return invoke<void>('hardware_survey_send');
}

/**
 * Fingerprint of the hardware in a preview, to resend when it changes. The app version is
 * left out: an update is not new hardware. FNV-1a is enough, as this only detects change.
 */
export function hardwareHash(preview: string): string {
  const { appVersion: _ignored, ...hardware } = JSON.parse(preview) as Record<string, unknown>;
  const text = JSON.stringify(hardware);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, '0')}-${text.length}`;
}

/** A report is due when none was sent in the last 30 days or the hardware changed since. */
export function hardwareSurveyDue(settings: ApplicationSettings, hash: string, now = Date.now()): boolean {
  return hash !== settings.hardwareSurveyLastHash || now - settings.hardwareSurveyLastSent >= RESEND_AFTER_MS;
}

/** A modal in the style of the other notices; the caller fills `dialog`. */
function noticeModal(labelledBy: string): { modal: HTMLElement; dialog: HTMLElement } {
  const modal = document.createElement('section');
  modal.className = 'notice-modal hardware-survey-modal';
  const dialog = document.createElement('div');
  dialog.className = 'notice-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', labelledBy);
  modal.append(dialog);
  return { modal, dialog };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text: string, className: string): HTMLButtonElement {
  const node = element('button', text, className);
  node.type = 'button';
  return node;
}

/**
 * Keeps focus inside `dialog` and maps Escape to `onEscape`, as camera-privacy.ts does.
 * `paused()` lets a dialog opened on top (the preview) take the keyboard. Returns the cleanup.
 */
function trapFocus(dialog: HTMLElement, fallback: HTMLElement, onEscape: () => void, paused: () => boolean = () => false): () => void {
  const focusable = () => [...dialog.querySelectorAll<HTMLElement>('input, button, a[href]')];
  const onKey = (event: KeyboardEvent) => {
    if (paused()) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onEscape(); return; }
    if (event.key !== 'Tab') return;
    const items = focusable();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
    event.preventDefault();
    items[next].focus();
  };
  const onFocus = (event: FocusEvent) => { if (!paused() && !dialog.contains(event.target as Node)) fallback.focus(); };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocus, true);
  return () => {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', onFocus, true);
  };
}

/** "See what is sent": the report exactly as Rust builds it, as plain text. */
export function showHardwareSurveyPreview(t: Translate): Promise<void> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const { modal, dialog } = noticeModal('hardware-survey-preview-title');
    const title = element('h1', t('hardwareSurveyPreviewTitle'));
    title.id = 'hardware-survey-preview-title';
    const data = element('pre', t('loading'), 'update-notes hardware-survey-data');
    const close = button(t('close'), 'primary');
    const actions = document.createElement('div');
    actions.className = 'update-actions';
    actions.append(close);
    dialog.append(title, data, actions);
    document.body.append(modal);
    const finish = () => {
      release();
      modal.remove();
      previousFocus?.focus();
      resolve();
    };
    const release = trapFocus(dialog, close, finish);
    // Information only: a click on the backdrop closes it too.
    const releaseBackdrop = dismissible(modal, () => { releaseBackdrop(); finish(); });
    close.addEventListener('click', () => { releaseBackdrop(); finish(); });
    close.focus();
    hardwareSurveyPreview()
      .then((json) => { data.textContent = json; })
      .catch((error: unknown) => { data.textContent = `${t('hardwareSurveyPreviewError')}: ${error instanceof Error ? error.message : String(error)}`; });
  });
}

/**
 * The one-time question. Resolves `yes` only for Share; No, thanks, Escape and anything
 * else are `no`, since the survey is opt-in.
 */
export function askHardwareSurvey(t: Translate, openPolicy: () => void): Promise<'yes' | 'no'> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const { modal, dialog } = noticeModal('hardware-survey-title');
    dialog.classList.add('hardware-survey-dialog');
    dialog.setAttribute('role', 'alertdialog');
    const title = element('h1', t('hardwareSurveyTitle'));
    title.id = 'hardware-survey-title';
    const list = document.createElement('ul');
    list.className = 'hardware-survey-list';
    for (const key of ['hardwareSurveyItemCpu', 'hardwareSurveyItemRam', 'hardwareSurveyItemGpu', 'hardwareSurveyItemSystem'] as const) list.append(element('li', t(key)));
    const policy = element('a', t('hardwareSurveyPolicy'), 'notice-link');
    policy.href = HARDWARE_SURVEY_POLICY_URL;
    policy.addEventListener('click', (event) => { event.preventDefault(); openPolicy(); });
    const see = button(t('hardwareSurveySeeData'), 'secondary');
    const decline = button(t('hardwareSurveyDecline'), 'secondary');
    const accept = button(t('hardwareSurveyAccept'), 'primary');
    const actions = document.createElement('div');
    actions.className = 'update-actions';
    actions.append(accept, decline, see);
    dialog.append(
      title,
      element('p', t('hardwareSurveyIntro')),
      list,
      element('p', t('hardwareSurveyAnonymous')),
      element('p', t('hardwareSurveyUse')),
      element('p', t('hardwareSurveyOptional')),
      policy,
      actions
    );
    document.body.append(modal);

    let previewOpen = false;
    const finish = (answer: 'yes' | 'no') => {
      release();
      modal.remove();
      previousFocus?.focus();
      resolve(answer);
    };
    const release = trapFocus(dialog, decline, () => finish('no'), () => previewOpen);
    accept.addEventListener('click', () => finish('yes'));
    decline.addEventListener('click', () => finish('no'));
    see.addEventListener('click', () => {
      previewOpen = true;
      void showHardwareSurveyPreview(t).then(() => { previewOpen = false; see.focus(); });
    });
    // The safe answer has the focus, so Enter by habit does not opt in.
    decline.focus();
  });
}
