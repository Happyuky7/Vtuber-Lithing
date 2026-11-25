import type { Translate } from '../locales';

/**
 * Reshapes the desktop settings dialog into a full-screen, grouped mobile screen.
 * It only moves and tags existing nodes, so every listener bound in ui.ts survives.
 */
export function applyMobileSettings(root: HTMLElement, t: Translate): void {
  const modal = root.querySelector<HTMLElement>('#settings-modal');
  const dialog = modal?.querySelector<HTMLElement>('.settings-dialog');
  if (!modal || !dialog) return;

  modal.classList.add('m-settings');

  // ---- App bar with a back affordance instead of a floating × .
  const header = dialog.querySelector<HTMLElement>('header');
  const closeButton = dialog.querySelector<HTMLElement>('#close-settings');
  if (header && closeButton) {
    header.classList.add('m-settings-bar');
    closeButton.classList.add('m-back-chevron');
    closeButton.textContent = '‹';
    closeButton.setAttribute('aria-label', t('back'));
    header.prepend(closeButton);
  }

  // ---- Turn each h2 and the siblings that follow it into a card.
  for (const column of dialog.querySelectorAll<HTMLElement>('.settings-columns > div')) {
    const children = [...column.children];
    let group: HTMLElement | undefined;
    for (const child of children) {
      if (child.tagName === 'H2') {
        group = document.createElement('section');
        group.className = 'm-group';
        column.append(group);
        group.append(child);
        continue;
      }
      if (group) group.append(child);
    }
  }

  tagRows(dialog);
}

/** Rows with a slider need the control on its own line; everything else is a two-column row. */
export function tagRows(scope: ParentNode): void {
  for (const label of scope.querySelectorAll<HTMLElement>('label')) {
    if (label.classList.contains('m-row') || label.classList.contains('m-row-stack')) continue;
    const range = label.querySelector('input[type="range"]');
    const color = label.querySelector('input[type="color"]');
    label.classList.add(range || color ? 'm-row-stack' : 'm-row');
  }
}
