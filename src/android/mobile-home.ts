import type { Translate } from '../locales';

/**
 * Restructures the home screen for a phone.
 *
 * ui.ts builds a desktop header: brand, then a single row holding the external
 * links *and* the settings button. Mobile gets a real app bar instead: brand,
 * settings and an overflow menu. External links live in that menu, while the
 * frequently-used device options become a collapsible card above the library.
 */

const linkIcons: Array<[RegExp, string]> = [
  [/discord\./i, '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8z"/></svg>'],
  [/github\.com\/.+#readme|#readme|\/docs/i, '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/></svg>'],
  [/github\./i, '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l-3-3 3-3M15 6l3 3-3 3"/><path d="M13 4l-2 16"/></svg>'],
  [/#credits/i, '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>'],
  [/^/, '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 2.5 15 0 18M12 3c-2.5 2.5-2.5 15 0 18"/></svg>']
];

function iconFor(href: string): string {
  return linkIcons.find(([pattern]) => pattern.test(href))![1];
}

export function applyMobileHome(root: HTMLElement, t: Translate): void {
  const header = root.querySelector<HTMLElement>('.home-header');
  const shell = root.querySelector<HTMLElement>('.home-shell');
  const actions = root.querySelector<HTMLElement>('.home-header-actions');
  if (!header || !shell || !actions) return;

  const tools = document.createElement('div');
  tools.className = 'm-home-tools';

  // ---- Settings becomes an icon-only action beside the brand.
  const settingsButton = root.querySelector<HTMLElement>('#open-settings-home');
  if (settingsButton) {
    settingsButton.classList.add('m-home-settings');
    settingsButton.textContent = '⚙';
    settingsButton.setAttribute('aria-label', t('settings'));
    settingsButton.title = t('settings');
    tools.append(settingsButton);
  }
  header.classList.add('m-home-bar');

  // ---- Native details gives us an accessible overflow menu without another
  // global click listener that would survive a locale-driven UI rebuild.
  const overflow = document.createElement('details');
  overflow.className = 'm-home-overflow';
  const trigger = document.createElement('summary');
  trigger.className = 'm-home-more';
  trigger.textContent = '⋮';
  trigger.setAttribute('aria-label', t('links'));
  trigger.title = t('links');
  const content = document.createElement('div');
  content.className = 'm-home-overflow-content';

  const deviceSettings = root.querySelector<HTMLElement>('.home-settings');
  if (deviceSettings) {
    const quickConfig = document.createElement('details');
    quickConfig.className = 'm-quick-config';
    const summary = document.createElement('summary');
    summary.innerHTML = `<span class="m-quick-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h3m4 0h9M7 4v4M4 12h9m4 0h3m-7-2v4M4 18h5m4 0h7m-11-2v4"/></svg></span><span><strong>${t('settings')}</strong><small>${t('camera')}, ${t('microphone')}, ${t('performance')}…</small></span><i></i>`;
    quickConfig.append(summary, deviceSettings);
    shell.insertBefore(quickConfig, root.querySelector('.library-heading'));
  }

  const linksHeading = document.createElement('h2');
  linksHeading.textContent = t('links');
  content.append(linksHeading, actions);
  actions.classList.add('m-link-grid');

  for (const link of actions.querySelectorAll<HTMLAnchorElement>('a')) {
    const label = link.textContent ?? '';
    link.innerHTML = `${iconFor(link.getAttribute('href') ?? '')}<span>${label}</span>`;
  }

  overflow.append(trigger, content);
  tools.append(overflow);
  // It must precede the subtitle in DOM order; otherwise CSS grid places the
  // controls on a new row underneath the logo.
  header.insertBefore(tools, header.querySelector('p'));

  // A selected link closes the popover. Re-tapping the summary is handled by
  // native <details>, and the menu no longer overlaps its own trigger.
  actions.addEventListener('click', () => overflow.removeAttribute('open'));
}

/**
 * The sidebar tab captions are written for a 310px column, so they ellipsise in
 * a five-up bottom bar. The first word carries the meaning in every locale that
 * uses spaces, and locales that do not are left untouched.
 */
export function shortNavLabel(caption: string): string {
  const trimmed = caption.trim();
  const [first] = trimmed.split(/[\s·]+/);
  return first && first.length >= 3 ? first : trimmed;
}
