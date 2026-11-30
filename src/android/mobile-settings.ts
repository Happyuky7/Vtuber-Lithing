import type { Translate } from '../locales';
import { icon, type IconName } from '../app/icons';

/**
 * Settings on the phone, the way Android and iOS lay them out: a list of categories
 * with icons, and a full-screen page for each one that slides in with a back arrow
 * in the top bar. It reuses the desktop categories (the panes ui.ts builds) and only
 * moves and tags existing nodes, so every listener bound in ui.ts survives.
 *
 * Two categories exist only here: "Camera and performance" (the device settings the
 * desktop shows on its home screen) and "Use as PC camera" (phone-camera-settings.ts).
 * "Controls and hardware" is left out: hotkeys, GPU adapters and the window size
 * have no meaning on a phone (mobile-shell.ts hides each of them too).
 */

interface MobileCategory { id: string; label: string; icon: IconName; after?: string; first?: boolean; }

/** Desktop categories with nothing left on a phone. */
const hiddenCategories = new Set(['controls', 'phone']);

export function applyMobileSettings(root: HTMLElement, t: Translate): void {
  const modal = root.querySelector<HTMLElement>('#settings-modal');
  const dialog = modal?.querySelector<HTMLElement>('.settings-dialog');
  const columns = dialog?.querySelector<HTMLElement>('.settings-columns');
  if (!modal || !dialog || !columns) return;

  modal.classList.add('m-settings');

  // ---- Top app bar: a back arrow instead of a floating ×, and the page title.
  const header = dialog.querySelector<HTMLElement>('header');
  const closeButton = dialog.querySelector<HTMLButtonElement>('#close-settings');
  const title = header?.querySelector<HTMLElement>('h1');
  const settingsTitle = title?.textContent ?? t('settings');
  if (header && closeButton) {
    header.classList.add('m-settings-bar');
    closeButton.classList.add('m-back-chevron', 'm-icon-button');
    closeButton.innerHTML = icon('back');
    closeButton.setAttribute('aria-label', t('back'));
    closeButton.removeAttribute('title');
    header.prepend(closeButton);
    header.querySelector('p')?.classList.add('m-hidden');
  }

  // ---- Categories only the phone has.
  const extra: MobileCategory[] = [
    { id: 'm-device', label: t('mSettingsCatDevice'), icon: 'device', first: true },
    { id: 'm-phone', label: t('phoneCamEntry'), icon: 'phoneCamera', after: 'accessibility' }
  ];
  for (const category of extra) {
    const pane = document.createElement('div');
    pane.className = 'settings-pane';
    pane.id = `settings-pane-${category.id}`;
    pane.dataset.settingsPane = category.id;
    pane.dataset.title = category.label;
    columns.append(pane);
  }

  // The device settings of the desktop home screen: camera, microphone, performance, frame rates.
  const devicePane = columns.querySelector<HTMLElement>('#settings-pane-m-device');
  const deviceSettings = root.querySelector<HTMLElement>('.home-settings');
  if (devicePane && deviceSettings) {
    const heading = document.createElement('h2');
    heading.className = 'settings-pane-dup';
    heading.textContent = t('mSettingsCatDevice');
    // General → Language already has the language, with the rest of the application settings.
    deviceSettings.querySelector('#language')?.closest('label')?.classList.add('m-hidden');
    devicePane.append(heading, ...deviceSettings.children);
    deviceSettings.remove();
  }

  // ---- The desktop groups rows into .settings-card boxes inside category panes;
  // the phone draws its own cards, so unwrap them (the rows keep their listeners).
  for (const card of dialog.querySelectorAll<HTMLElement>('.settings-columns div.settings-card')) card.replaceWith(...card.childNodes);

  // ---- Turn each h2 and the siblings that follow it into a card. A pane that
  // starts without a heading (storage, credits) still gets one.
  for (const column of dialog.querySelectorAll<HTMLElement>('.settings-columns > div')) {
    const children = [...column.children];
    let group: HTMLElement | undefined;
    for (const child of children) {
      if (child.tagName === 'H2' || !group) {
        group = document.createElement('section');
        group.className = 'm-group';
        column.append(group);
      }
      group.append(child);
    }
  }

  // ---- The category list.
  const nav = dialog.querySelector<HTMLElement>('.settings-nav');
  const tabs = [...(nav?.querySelectorAll<HTMLButtonElement>('[data-settings-category]') ?? [])];
  const list = document.createElement('div');
  list.className = 'm-settings-list';
  const item = (id: string, label: string, svg: string) => `<button type="button" class="m-list-item" data-open-category="${id}"><span class="m-list-icon">${svg}</span><span class="m-list-label">${label}</span>${icon('chevronRight', 'ui-icon m-list-chevron')}</button>`;
  const entries: string[] = [];
  for (const category of extra.filter((entry) => entry.first)) entries.push(item(category.id, category.label, icon(category.icon)));
  for (const tab of tabs) {
    const id = tab.dataset.settingsCategory ?? '';
    if (hiddenCategories.has(id)) continue;
    // The desktop sidebar's own icon, drawn with the shared stroke style.
    const paths = tab.querySelector('svg')?.innerHTML ?? '';
    const svg = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
    entries.push(item(id, tab.querySelector('span')?.textContent ?? id, svg));
    for (const category of extra.filter((entry) => entry.after === id)) entries.push(item(category.id, category.label, icon(category.icon)));
  }
  list.innerHTML = entries.join('');
  columns.before(list);

  const panes = () => [...columns.querySelectorAll<HTMLElement>('[data-settings-pane]')];
  // A category empty on this device (storage paths in a browser preview) is not listed.
  const syncListVisibility = () => {
    for (const entry of list.querySelectorAll<HTMLElement>('[data-open-category]')) {
      const pane = columns.querySelector<HTMLElement>(`[data-settings-pane="${entry.dataset.openCategory}"]`);
      const visible = !!pane && [...pane.querySelectorAll<HTMLElement>('.m-group')].some((group) =>
        [...group.children].some((child) => child.tagName !== 'H2' && !child.classList.contains('m-pc-only') && !child.classList.contains('m-hidden') && !(child as HTMLElement).hidden));
      entry.hidden = !visible;
    }
  };
  const showList = () => {
    modal.classList.remove('m-settings-detail');
    if (title) title.textContent = settingsTitle;
    syncListVisibility();
  };
  const openCategory = (id: string) => {
    const tab = tabs.find((candidate) => candidate.dataset.settingsCategory === id);
    // A desktop category goes through its own tab, which also remembers it.
    if (tab) tab.click();
    else for (const pane of panes()) pane.classList.toggle('active', pane.dataset.settingsPane === id);
    const label = list.querySelector<HTMLElement>(`[data-open-category="${id}"] .m-list-label`)?.textContent;
    if (title && label) title.textContent = label;
    modal.classList.add('m-settings-detail');
    columns.scrollTop = 0;
  };

  list.addEventListener('click', (event) => {
    const entry = (event.target as Element).closest<HTMLElement>('[data-open-category]');
    if (entry?.dataset.openCategory) openCategory(entry.dataset.openCategory);
  });

  // The bar's back arrow returns from a category to the list before it closes Settings
  // (the Android Back gesture presses the same button, see back-button.ts). Capturing on
  // the dialog runs before ui.ts's own listener on the button.
  dialog.addEventListener('click', (event) => {
    if (!modal.classList.contains('m-settings-detail')) return;
    if (!(event.target as Element).closest('#close-settings')) return;
    event.stopPropagation();
    event.preventDefault();
    showList();
  }, true);

  // Every opening starts at the list.
  let wasHidden = modal.classList.contains('hidden');
  new MutationObserver(() => {
    const hidden = modal.classList.contains('hidden');
    if (wasHidden && !hidden) showList();
    wasHidden = hidden;
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });
  showList();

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
