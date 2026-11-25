import type { Translate } from '../locales';

/**
 * Adapts the six-step tutorial for touch.
 *
 * Steps are rewritten in place, never removed: ui.ts captures
 * `tutorialStepCount` from the DOM when it builds the UI, so dropping an
 * <article> here would leave its stepper pointing at a step that no longer
 * exists.
 */
export function applyMobileTutorial(root: HTMLElement, t: Translate): void {
  const modal = root.querySelector<HTMLElement>('#tutorial-modal');
  if (!modal) return;
  modal.classList.add('m-tutorial');

  // Step 4 shows the calibration hotkey next to the tracking preview, and its
  // text tells the user to press that key.
  const trackingExample = modal.querySelector<HTMLElement>('.tracking-example');
  trackingExample?.querySelector('kbd')?.remove();
  const trackingText = trackingExample?.parentElement?.querySelector('p');
  if (trackingText) trackingText.textContent = t('tutorialTrackingTouchText');

  // Step 5 points at OBS and the F10 hotkey, neither of which a phone uses: it
  // is about the Scene tab, scene mode and recording instead.
  const streamExample = modal.querySelector<HTMLElement>('.tutorial-stream-example');
  if (streamExample) {
    const label = streamExample.querySelector<HTMLElement>(':scope > strong');
    if (label) label.textContent = t('sceneTab');
    const step = streamExample.parentElement;
    const heading = step?.querySelector('h1');
    if (heading) heading.textContent = t('sceneRecordingTitle');
    const text = step?.querySelector('p');
    if (text) text.textContent = t('tutorialStreamTouchText');
  }

  installSwipeNavigation(modal);

  // Step 6 is entirely a keyboard shortcut table.
  const keyGrid = modal.querySelector<HTMLElement>('.tutorial-key-grid');
  if (keyGrid) {
    keyGrid.classList.remove('tutorial-key-grid');
    keyGrid.classList.add('m-touch-grid');
    keyGrid.innerHTML = [
      [t('touchDrag'), t('touchMoveAvatar')],
      [t('touchNav'), t('touchOpenPanels')],
      [t('touchHud'), t('touchQuickActions')],
      [t('sceneTab'), t('touchScene')]
    ].map(([gesture, action]) => `<strong>${gesture}</strong><span>${action}</span>`).join('');

    const paragraph = keyGrid.parentElement?.querySelector('p');
    if (paragraph) paragraph.textContent = t('tutorialControlsTouchText');
  }
}

/**
 * Swiping between steps, which is how a phone expects a walkthrough to work.
 * The gesture drives the existing footer buttons, so the stepper in ui.ts stays
 * the single source of truth for which step is active.
 */
function installSwipeNavigation(modal: HTMLElement): void {
  const dialog = modal.querySelector<HTMLElement>('.tutorial-dialog');
  if (!dialog) return;

  let startX = 0;
  let startY = 0;
  let tracking = false;

  dialog.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1) { tracking = false; return; }
    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
    tracking = true;
  }, { passive: true });

  dialog.addEventListener('touchend', (event) => {
    if (!tracking) return;
    tracking = false;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;
    // Ignore anything that looks like a scroll rather than a page turn.
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    const target = dx < 0 ? '#tutorial-next' : '#tutorial-previous';
    const button = modal.querySelector<HTMLButtonElement>(target);
    if (button && !button.disabled) button.click();
  }, { passive: true });
}
