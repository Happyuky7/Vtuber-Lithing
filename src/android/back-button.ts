/**
 * Android's Back button.
 *
 * WryActivity (src-tauri/gen/android) hands Back to the web view's history: it
 * calls goBack() while there is an entry to go back to, and only otherwise lets
 * Android leave the app. So while something can be closed, one extra history
 * entry (the "guard") is kept on top; Back pops it, `popstate` closes the topmost
 * thing, and the guard comes back if more is still open. With nothing open on
 * the home screen there is no guard, and Back leaves (backgrounds) the app.
 *
 * Every close goes through the same button or key the user would press, so each
 * screen's own clean-up (unsaved-changes questions, stopping a camera…) runs.
 */

const marker = 'vtuberLithingBack';

type Closer = () => void;

export interface BackButtonHooks {
  /** The mobile shell's overflow menu, when it is open. */
  menuCloser(): Closer | undefined;
  /** The bottom sheet, when it is open (it comes after the studios). */
  sheetCloser(): Closer | undefined;
}

function isGuard(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[marker] === true;
}

function shown(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && !element.hidden && !element.classList.contains('hidden');
}

const click = (element: Element | null | undefined): Closer | undefined =>
  element instanceof HTMLElement ? () => element.click() : undefined;

function escapeOn(target: EventTarget): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
}

/** The dialog on top: the most recently added one wins. */
function modalCloser(): Closer | undefined {
  const modals = document.querySelectorAll<HTMLElement>('.notice-modal, .sdk-modal');
  const modal = modals[modals.length - 1];
  if (!modal) return undefined;
  return () => {
    const button = modal.querySelector<HTMLButtonElement>('.notice-cancel, .gaze-wizard-cancel, .phone-link-close, .notice-close');
    if (button) { button.click(); return; }
    // askText, the extension SDK's dialogs and the rest map Escape to their cancel.
    escapeOn(document.activeElement && modal.contains(document.activeElement) ? document.activeElement : modal);
    // The update notices have no cancel and no Escape: their buttons only remove them.
    if (modal.isConnected && modal.classList.contains('update-modal')) modal.remove();
  };
}

function topCloser(root: HTMLElement, hooks: BackButtonHooks): Closer | undefined {
  const scanner = document.querySelector('.m-qr-scanner');
  if (scanner) return click(scanner.querySelector('.m-qr-cancel'));

  const modal = modalCloser();
  if (modal) return modal;

  // The first-run assistant: one step back, or closed from its first step.
  const assistant = document.querySelector('.fra-modal');
  if (shown(assistant)) {
    const previous = assistant.querySelector<HTMLButtonElement>('[data-fra-previous]');
    return click(previous && !previous.disabled ? previous : assistant.querySelector('[data-fra-close]'));
  }

  const popover = [...document.querySelectorAll('.gesture-popover')].find(shown);
  if (popover) return () => escapeOn(popover);

  const menu = hooks.menuCloser();
  if (menu) return menu;

  // Its own back chevron stops the camera and leaves the page the usual way.
  const phoneCamera = document.querySelector('.m-phone-cam');
  if (shown(phoneCamera)) return click(phoneCamera.querySelector('.m-back-chevron'));

  if (shown(root.querySelector('#settings-modal'))) return click(root.querySelector('#close-settings'));

  const body = document.body.classList;
  if (body.contains('expression-studio-open')) return click(document.querySelector('[data-studio-close]'));
  if (body.contains('props-studio-open')) return click(document.querySelector('[data-props-close]'));
  if (body.contains('accessory-editing')) return click(document.querySelector('.accessory-workspace [data-close-editor]'));

  if (shown(root.querySelector('#avatar-preview-toolbar'))) return click(root.querySelector('#close-avatar-preview'));
  if (body.contains('stream-mode')) return click(root.querySelector('#stream-mode'));

  const sheet = hooks.sheetCloser();
  if (sheet) return sheet;

  if (!body.contains('home-mode') && shown(root.querySelector('#back-home'))) return click(root.querySelector('#back-home'));
  return undefined;
}

export function installBackButton(root: HTMLElement, hooks: BackButtonHooks): () => void {
  // A reload (opening a profile reloads the page) keeps the history entry it was on.
  let guarded = isGuard(history.state);
  // Only a guard this page pushed is taken back on its own: going back past a
  // reload is left to the user's next press.
  let ownGuard = false;
  let ignorePops = 0;
  let frame = 0;
  // Some web views also send Back as a "GoBack" key, which the QR scanner closes
  // itself on; the popstate that follows must not close the page under it too.
  let scannerKeyAt = -Infinity;

  const sync = () => {
    frame = 0;
    const needed = topCloser(root, hooks) !== undefined;
    if (needed && !guarded) {
      history.pushState({ [marker]: true }, '');
      guarded = true;
      ownGuard = true;
    } else if (!needed && guarded && ownGuard && isGuard(history.state)) {
      guarded = false;
      ownGuard = false;
      ignorePops++;
      history.back();
    }
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };

  const onPopState = (event: PopStateEvent) => {
    if (ignorePops > 0) { ignorePops--; return; }
    if (isGuard(event.state)) { guarded = true; return; }
    guarded = false;
    ownGuard = false;
    if (performance.now() - scannerKeyAt > 600) topCloser(root, hooks)?.();
    schedule();
  };
  const onKey = (event: KeyboardEvent) => {
    if ((event.key === 'GoBack' || event.key === 'BrowserBack') && document.querySelector('.m-qr-scanner')) scannerKeyAt = performance.now();
  };

  window.addEventListener('popstate', onPopState);
  window.addEventListener('keydown', onKey, true);
  // Screens open and close through classes and `hidden`, dialogs by being added
  // to <body>. (Not every text change below it: the HUD rewrites its counters.)
  const screens = new MutationObserver(schedule);
  screens.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  const dialogs = new MutationObserver(schedule);
  dialogs.observe(document.body, { childList: true });
  schedule();

  return () => {
    screens.disconnect();
    dialogs.disconnect();
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('keydown', onKey, true);
    if (frame) cancelAnimationFrame(frame);
  };
}
