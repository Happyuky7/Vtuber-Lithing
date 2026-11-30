import type { Translate, TranslationKey } from '../locales';

/**
 * Purely informational modals close on Escape and on a click on the backdrop — one that both
 * starts and ends there, so dragging a text selection out of the dialog does not close it.
 * Returns a function that removes the listeners.
 */
export function dismissible(modal: HTMLElement, close: () => void): () => void {
  let downOnBackdrop = false;
  const onDown = (event: PointerEvent) => { downOnBackdrop = event.target === modal; };
  const onClick = (event: MouseEvent) => { if (downOnBackdrop && event.target === modal) close(); downOnBackdrop = false; };
  const onKey = (event: KeyboardEvent) => {
    // Only the top-most modal answers.
    if (event.key !== 'Escape' || [...document.querySelectorAll('.notice-modal')].pop() !== modal) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  modal.addEventListener('pointerdown', onDown);
  modal.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey, true);
  return () => document.removeEventListener('keydown', onKey, true);
}

/**
 * Dialogs that ask for a decision or hold input ignore a click outside; the dialog gives a
 * short nudge so the click is not silently lost.
 */
export function nudgeOnBackdrop(modal: HTMLElement): void {
  let downOnBackdrop = false;
  modal.addEventListener('pointerdown', (event) => { downOnBackdrop = event.target === modal; });
  modal.addEventListener('click', (event) => {
    if (!downOnBackdrop || event.target !== modal) return;
    const dialog = modal.firstElementChild as HTMLElement | null;
    dialog?.classList.remove('nudge');
    void dialog?.offsetWidth;
    dialog?.classList.add('nudge');
  });
}

/**
 * A one-shot informational dialog, for explaining why something is unavailable
 * rather than leaving a dead control with no feedback.
 */
export function showNotice(t: Translate, title: TranslationKey, body: TranslationKey, link?: { label: TranslationKey; url: string; open: (url: string) => void }): void {
  const modal = document.createElement('section');
  modal.className = 'notice-modal';
  modal.innerHTML = `
    <div class="notice-dialog">
      <h1>${t(title)}</h1>
      <p>${t(body)}</p>
      ${link ? `<a class="notice-link" href="${link.url}">${t(link.label)}</a>` : ''}
      <button type="button" class="primary notice-close">${t('close')}</button>
    </div>`;
  document.body.append(modal);

  const close = () => { release(); modal.remove(); };
  const release = dismissible(modal, close);
  modal.querySelector<HTMLButtonElement>('.notice-close')?.addEventListener('click', close);
  if (link) {
    modal.querySelector<HTMLAnchorElement>('.notice-link')?.addEventListener('click', (event) => {
      event.preventDefault();
      link.open(link.url);
    });
  }
}

/**
 * In-app replacement for window.confirm. Native JS dialogs are unreliable in the app's web views
 * (Android's WebView answers them without showing anything), so every confirmation goes through
 * this modal instead. Escape counts as cancel; a click outside does nothing.
 */
export function askConfirm(t: Translate, message: string, confirmLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = document.createElement('section');
    modal.className = 'notice-modal';
    modal.innerHTML = `
      <div class="notice-dialog" role="alertdialog" aria-modal="true">
        <p class="notice-message"></p>
        <div class="update-actions"><button type="button" class="secondary notice-cancel">${t('cancel')}</button><button type="button" class="${danger ? 'danger' : 'primary'} notice-confirm"></button></div>
      </div>`;
    // Messages carry user content such as avatar names, so they go in as text.
    modal.querySelector('.notice-message')!.textContent = message;
    modal.querySelector('.notice-confirm')!.textContent = confirmLabel;
    document.body.append(modal);
    nudgeOnBackdrop(modal);
    const finish = (answer: boolean) => {
      document.removeEventListener('keydown', onKey, true);
      modal.remove();
      resolve(answer);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      // Enter on Cancel cancels; Enter that commits IME text is not an answer.
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); finish(!modal.querySelector('.notice-cancel')?.matches(':focus')); }
    };
    document.addEventListener('keydown', onKey, true);
    modal.querySelector<HTMLButtonElement>('.notice-cancel')!.addEventListener('click', () => finish(false));
    modal.querySelector<HTMLButtonElement>('.notice-confirm')!.addEventListener('click', () => finish(true));
    modal.querySelector<HTMLButtonElement>('.notice-confirm')!.focus();
  });
}

/** In-app replacement for window.alert, for the same reason as askConfirm. */
export function showMessage(t: Translate, message: string): Promise<void> {
  return new Promise((resolve) => {
    const modal = document.createElement('section');
    modal.className = 'notice-modal';
    modal.innerHTML = `<div class="notice-dialog" role="alertdialog" aria-modal="true"><p class="notice-message"></p><button type="button" class="primary notice-close">${t('close')}</button></div>`;
    modal.querySelector('.notice-message')!.textContent = message;
    document.body.append(modal);
    const button = modal.querySelector<HTMLButtonElement>('.notice-close')!;
    const close = () => { release(); modal.remove(); resolve(); };
    const release = dismissible(modal, close);
    button.addEventListener('click', close);
    button.focus();
  });
}

/**
 * In-app replacement for window.prompt, for the same reason as askConfirm: a
 * line of text, or undefined when cancelled (Escape) or left empty.
 */
export function askText(t: Translate, message: string, initial: string, confirmLabel: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const modal = document.createElement('section');
    modal.className = 'notice-modal';
    modal.innerHTML = `
      <div class="notice-dialog" role="dialog" aria-modal="true">
        <p class="notice-message"></p>
        <input type="text" class="notice-input" maxlength="60" />
        <div class="update-actions"><button type="button" class="secondary notice-cancel">${t('cancel')}</button><button type="button" class="primary notice-confirm"></button></div>
      </div>`;
    modal.querySelector('.notice-message')!.textContent = message;
    modal.querySelector('.notice-confirm')!.textContent = confirmLabel;
    const input = modal.querySelector<HTMLInputElement>('.notice-input')!;
    input.value = initial;
    document.body.append(modal);
    nudgeOnBackdrop(modal);
    const finish = (answer: string | undefined) => {
      document.removeEventListener('keydown', onKey, true);
      modal.remove();
      resolve(answer?.trim() || undefined);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); finish(undefined); }
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); finish(modal.querySelector('.notice-cancel')?.matches(':focus') ? undefined : input.value); }
    };
    document.addEventListener('keydown', onKey, true);
    modal.querySelector<HTMLButtonElement>('.notice-cancel')!.addEventListener('click', () => finish(undefined));
    modal.querySelector<HTMLButtonElement>('.notice-confirm')!.addEventListener('click', () => finish(input.value));
    input.focus();
    input.select();
  });
}
