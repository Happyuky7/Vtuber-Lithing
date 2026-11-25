import type { Translate } from '../locales';

/**
 * The warning before any view shows the real camera image (the Debug tab's
 * camera and mouth crop, the phone camera page's preview…). A VTuber must never
 * show their face by accident, and a capture of the window or a screen share
 * would carry it to the stream. Once confirmed, the image may be shown until
 * the app closes; "Don't ask again" turns the warning off in Settings.
 *
 * main.ts plugs in the application settings; the views only ask
 * cameraImageAllowed() before drawing and confirmCameraImage() before showing.
 */
export interface CameraPrivacyHooks {
  /** Settings → Privacy → Warn before showing my camera image. */
  warn(): boolean;
  /** "Don't ask again" was ticked: turn that setting off. */
  stopWarning(): void;
}

let hooks: CameraPrivacyHooks = { warn: () => true, stopWarning: () => undefined };
let confirmedThisRun = false;
let pending: Promise<boolean> | undefined;
const revokeListeners = new Set<() => void>();

export function configureCameraPrivacy(next: CameraPrivacyHooks): void {
  hooks = next;
}

/** True when the camera image may be drawn without asking. */
export function cameraImageAllowed(): boolean {
  return confirmedThisRun || !hooks.warn();
}

/** Called when the image is no longer allowed, so a view showing it hides it. */
export function onCameraImageRevoked(listener: () => void): () => void {
  revokeListeners.add(listener);
  return () => revokeListeners.delete(listener);
}

/** The warning was switched back on: forget this run's confirmation and hide what is shown. */
export function revokeCameraImage(): void {
  confirmedThisRun = false;
  for (const listener of [...revokeListeners]) listener();
}

/** Resolves true when the camera image may be shown, asking first when needed. */
export function confirmCameraImage(t: Translate): Promise<boolean> {
  if (cameraImageAllowed()) return Promise.resolve(true);
  // Two views asking at once share one dialog.
  pending ??= ask(t).finally(() => { pending = undefined; });
  return pending;
}

function ask(t: Translate): Promise<boolean> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const modal = document.createElement('section');
    modal.className = 'notice-modal camera-privacy-modal';
    modal.innerHTML = `
      <div class="notice-dialog" role="alertdialog" aria-modal="true" aria-labelledby="camera-privacy-title" aria-describedby="camera-privacy-body">
        <h1 id="camera-privacy-title">${t('cameraPrivacyTitle')}</h1>
        <p id="camera-privacy-body">${t('cameraPrivacyBody')}</p>
        <label class="check camera-privacy-dont-ask"><input type="checkbox" /> ${t('cameraPrivacyDontAsk')}</label>
        <div class="update-actions"><button type="button" class="secondary notice-cancel">${t('cancel')}</button><button type="button" class="primary notice-confirm">${t('cameraPrivacyShow')}</button></div>
      </div>`;
    document.body.append(modal);
    const dialog = modal.querySelector<HTMLElement>('.notice-dialog')!;
    const dontAsk = modal.querySelector<HTMLInputElement>('.camera-privacy-dont-ask input')!;
    const cancel = modal.querySelector<HTMLButtonElement>('.notice-cancel')!;
    const confirm = modal.querySelector<HTMLButtonElement>('.notice-confirm')!;

    const finish = (answer: boolean) => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
      modal.remove();
      if (answer) {
        confirmedThisRun = true;
        if (dontAsk.checked) hooks.stopWarning();
      }
      previousFocus?.focus();
      resolve(answer);
    };
    const focusable = () => [...dialog.querySelectorAll<HTMLElement>('input, button')];
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); return; }
      if (event.key !== 'Tab') return;
      // Focus stays in the dialog.
      const items = focusable();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
      event.preventDefault();
      items[next].focus();
    };
    // A click or a screen reader moving focus out puts it back on Cancel.
    const onFocus = (event: FocusEvent) => { if (!dialog.contains(event.target as Node)) cancel.focus(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    // The safe answer has the focus, so Enter by habit keeps the camera hidden.
    cancel.focus();
  });
}
