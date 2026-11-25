import './sdk-ui.css';
import type { ModalAction, ModalHandle, ModalOptions, ModalResult, OverlayHandle, OverlayOptions, OverlayPosition } from '../sdk/types';

/**
 * Host-rendered UI for extensions: floating overlays on the stage and
 * full-screen modals. Extensions fill the containers they are given; the host
 * owns placement, stream-mode visibility, focus handling and removal.
 */

const positions: readonly OverlayPosition[] = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];

function overlayLayer(): HTMLElement {
  let layer = document.querySelector<HTMLElement>('.sdk-overlay-layer');
  // The stage is rebuilt with the rest of the UI on a language change.
  if (layer?.isConnected) return layer;
  layer = document.createElement('div');
  layer.className = 'sdk-overlay-layer';
  for (const position of positions) {
    const slot = document.createElement('div');
    slot.className = 'sdk-overlay-slot';
    slot.dataset.position = position;
    layer.append(slot);
  }
  (document.querySelector('.stage') ?? document.body).append(layer);
  return layer;
}

export function createOverlay(owner: string, options: OverlayOptions = {}): OverlayHandle {
  const element = document.createElement('div');
  element.className = 'sdk-overlay';
  element.dataset.extension = owner;
  let current: Required<OverlayOptions> = { position: 'bottom-right', showInStreamMode: false, visible: true };
  const apply = (next: OverlayOptions) => {
    const position = next.position && positions.includes(next.position) ? next.position : current.position;
    current = { position, showInStreamMode: next.showInStreamMode ?? current.showInStreamMode, visible: next.visible ?? current.visible };
    element.classList.toggle('sdk-show-in-stream', current.showInStreamMode);
    element.hidden = !current.visible;
    const slot = overlayLayer().querySelector<HTMLElement>(`[data-position="${current.position}"]`)!;
    if (element.parentElement !== slot) slot.append(element);
  };
  apply(options);
  return {
    element,
    update: (next) => { if (element.isConnected) apply(next); },
    setVisible: (visible) => { if (element.isConnected) apply({ visible }); },
    remove: () => element.remove()
  };
}

/** Removes every overlay an extension created. */
export function removeOverlays(owner: string): void {
  document.querySelectorAll<HTMLElement>('.sdk-overlay').forEach((element) => {
    if (element.dataset.extension === owner) element.remove();
  });
}

export interface HostModalLabels {
  ok: string;
}

/**
 * A full-screen dialog. Keyboard focus stays inside it and no shortcut reaches
 * the application behind it while it is open. Text is always set as text, never
 * parsed as HTML.
 */
export function openModal(options: ModalOptions, labels: HostModalLabels, owner?: string): ModalHandle {
  const backdrop = document.createElement('section');
  backdrop.className = 'sdk-modal';
  if (owner) backdrop.dataset.extension = owner;
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  const dialog = document.createElement('div');
  dialog.className = 'sdk-modal-dialog';
  backdrop.append(dialog);

  if (options.badge) {
    const badge = document.createElement('span');
    badge.className = 'sdk-modal-badge';
    badge.textContent = options.badge;
    dialog.append(badge);
  }
  const title = document.createElement('h1');
  title.id = `sdk-modal-${crypto.randomUUID()}`;
  title.textContent = options.title;
  backdrop.setAttribute('aria-labelledby', title.id);
  dialog.append(title);
  if (options.text) dialog.append(renderText(options.text));
  if (options.content) dialog.append(options.content);

  const checks = (options.confirmations ?? []).map((confirmation) => {
    const label = document.createElement('label');
    label.className = 'check sdk-modal-check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.confirmation = confirmation.id;
    label.append(input, document.createTextNode(` ${confirmation.label}`));
    dialog.append(label);
    return input;
  });

  const actions: ModalAction[] = options.actions?.length ? options.actions : [{ id: 'ok', label: labels.ok, kind: 'primary' }];
  const footer = document.createElement('div');
  footer.className = 'sdk-modal-actions';
  const buttons = actions.map((action) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = action.kind === 'primary' ? 'primary' : action.kind === 'danger' ? 'sdk-danger' : 'secondary';
    button.textContent = action.label;
    button.dataset.action = action.id;
    footer.append(button);
    return { button, action };
  });
  dialog.append(footer);

  const syncButtons = () => {
    const confirmed = checks.every((input) => input.checked);
    for (const { button, action } of buttons) if (action.kind === 'primary') button.disabled = !confirmed;
  };
  syncButtons();
  for (const input of checks) input.addEventListener('change', syncButtons);

  let resolveResult!: (result: ModalResult) => void;
  const result = new Promise<ModalResult>((resolve) => { resolveResult = resolve; });
  let closed = false;
  const previousFocus = document.activeElement as HTMLElement | null;
  const finish = (action: string | null) => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', trapKeys, true);
    backdrop.remove();
    previousFocus?.focus?.();
    resolveResult({ action, confirmations: Object.fromEntries(checks.map((input) => [input.dataset.confirmation!, input.checked])) });
  };
  const trapKeys = (event: KeyboardEvent) => {
    // Only the topmost modal handles keys.
    const modals = document.querySelectorAll('.sdk-modal');
    if (modals[modals.length - 1] !== backdrop) return;
    if (event.key === 'Tab') {
      const focusable = [...dialog.querySelectorAll<HTMLElement>('input, select, textarea, a[href], button:not([disabled])')];
      const index = focusable.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      focusable[(index + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length]?.focus();
      return;
    }
    if (event.key === 'Escape' && options.dismissible !== false) { event.preventDefault(); finish(null); return; }
    if (!backdrop.contains(event.target as Node)) event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener('keydown', trapKeys, true);
  for (const { button, action } of buttons) button.addEventListener('click', () => { if (!button.disabled) finish(action.id); });

  document.body.append(backdrop);
  (checks[0] ?? buttons.find(({ action }) => action.kind !== 'primary')?.button ?? buttons[0]?.button)?.focus();
  return { result, close: () => finish(null) };
}

/** Closes every modal an extension opened; their results resolve with `action: null`. */
export function closeModals(owner: string, handles: Iterable<ModalHandle>): void {
  for (const handle of handles) handle.close();
  document.querySelectorAll<HTMLElement>('.sdk-modal').forEach((element) => {
    if (element.dataset.extension === owner) element.remove();
  });
}

/** Paragraphs split on blank lines; consecutive `- ` lines become a list. */
export function renderText(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const block of text.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    let paragraph: string[] = [];
    let list: HTMLUListElement | undefined;
    const flush = () => {
      if (!paragraph.length) return;
      const element = document.createElement('p');
      element.textContent = paragraph.join(' ');
      fragment.append(element);
      paragraph = [];
    };
    for (const line of lines) {
      if (line.startsWith('- ')) {
        flush();
        if (!list) { list = document.createElement('ul'); fragment.append(list); }
        const item = document.createElement('li');
        item.textContent = line.slice(2);
        list.append(item);
      } else {
        list = undefined;
        paragraph.push(line);
      }
    }
    flush();
  }
  return fragment;
}
