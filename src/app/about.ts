/**
 * Settings → About: the app, its license, credits, third-party notices, links, stores and
 * ways to support it. Every external link is an `<a target="_blank">`, which ui.ts opens in
 * the system browser. The third-party notices ship inside the app (Vite `?raw`), so the viewer
 * works offline.
 */
import type { Translate, TranslationInfo, TranslationKey } from '../locales';
import { APP_VERSION, APP_VERSION_LABEL } from './version';
import { dismissible } from './notice';
import thirdPartyNotices from '../../THIRD_PARTY_NOTICES.md?raw';

const site = 'https://vtuber-lithing.happyuky7.com';
const repo = 'https://github.com/Happyuky7/Vtuber-Lithing';
export const ABOUT_LINKS = {
  license: `${site}/legal/license`,
  privacy: `${site}/legal/privacy`,
  noticesOnGitHub: `${repo}/blob/master/THIRD_PARTY_NOTICES.md`,
  website: `${site}/`,
  docs: `${site}/docs`,
  source: repo,
  discord: 'https://discord.gg/shbsVYdBpJ',
  // The website page explains reporting through Discord (/report) and when to open a GitHub issue or PR.
  issues: `${site}/report`,
  changelog: `${site}/changelog`,
  booth: 'https://happyuky7.booth.pm/items/9225081',
  itch: 'https://happy7.itch.io/vtuber-lithing'
};
/** From the repository's .github/FUNDING.yml. */
const supportLinks = [
  { name: 'Patreon', url: 'https://www.patreon.com/Happyuky7' },
  { name: 'Ko-fi', url: 'https://ko-fi.com/Happyuky7' },
  { name: 'GitHub Sponsors', url: 'https://github.com/sponsors/Happyuky7' },
  { name: 'PayPal', url: 'https://paypal.me/Happygg' }
];

const stroke = (paths: string) => `<svg class="about-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const icons = {
  external: stroke('<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'),
  globe: stroke('<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.7 3.6 5.7 3.6 9s-1.1 6.3-3.6 9c-2.5-2.7-3.6-5.7-3.6-9S9.5 5.7 12 3z"/>'),
  book: stroke('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/>'),
  code: stroke('<path d="M8 8l-4 4 4 4"/><path d="M16 8l4 4-4 4"/><path d="M13.5 5l-3 14"/>'),
  chat: stroke('<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z"/>'),
  bug: stroke('<rect x="7" y="7" width="10" height="13" rx="5"/><path d="M12 11v9M7 12H3m18 0h-4M7.5 17.5 4 20m12.5-2.5L20 20M7.5 8.5 4.5 6m12 2.5 3-2.5M9.5 7a2.5 2.5 0 0 1 5 0"/>'),
  list: stroke('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>'),
  doc: stroke('<path d="M7 3.5h7l4 4v12a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19.5V5A1.5 1.5 0 0 1 7.5 3.5"/><path d="M14 3.5V8h4M9 12.5h6M9 16h6"/>'),
  heart: stroke('<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/>'),
  shield: stroke('<path d="M12 3l7 3v5.5c0 4.4-3 8-7 9.5-4-1.5-7-5.1-7-9.5V6z"/>')
};
/** itch.io mark from Simple Icons (CC0). */
const itchMark = '<svg class="about-icon" viewBox="0 0 24 24" aria-hidden="true" fill="#FA5C5C"><path d="M3.13 1.338C2.08 1.96.02 4.328 0 4.95v1.03c0 1.303 1.22 2.45 2.325 2.45 1.33 0 2.436-1.102 2.436-2.41 0 1.308 1.07 2.41 2.4 2.41 1.328 0 2.362-1.102 2.362-2.41 0 1.308 1.137 2.41 2.466 2.41h.024c1.33 0 2.466-1.102 2.466-2.41 0 1.308 1.034 2.41 2.363 2.41 1.33 0 2.4-1.102 2.4-2.41 0 1.308 1.106 2.41 2.435 2.41C22.78 8.43 24 7.282 24 5.98V4.95c-.02-.62-2.082-2.99-3.13-3.612-3.253-.114-5.508-.134-8.87-.133-3.362 0-7.945.053-8.87.133zm6.376 6.477a2.74 2.74 0 0 1-.468.602c-.5.49-1.19.795-1.947.795a2.786 2.786 0 0 1-1.95-.795c-.182-.178-.32-.37-.446-.59-.127.222-.303.412-.486.59a2.788 2.788 0 0 1-1.95.795c-.092 0-.187-.025-.264-.052-.107 1.113-.152 2.176-.168 2.95v.005l-.006 1.167c.02 2.334-.23 7.564 1.03 8.85 1.952.454 5.545.662 9.15.663 3.605 0 7.198-.21 9.15-.664 1.26-1.284 1.01-6.514 1.03-8.848l-.006-1.167v-.004c-.016-.775-.06-1.838-.168-2.95-.077.026-.172.052-.263.052a2.788 2.788 0 0 1-1.95-.795c-.184-.178-.36-.368-.486-.59-.127.22-.265.412-.447.59a2.786 2.786 0 0 1-1.95.794c-.76 0-1.446-.303-1.948-.793a2.74 2.74 0 0 1-.468-.602 2.738 2.738 0 0 1-.463.602 2.787 2.787 0 0 1-1.95.794h-.16a2.787 2.787 0 0 1-1.95-.793 2.738 2.738 0 0 1-.464-.602zm-2.004 2.59v.002c.795.002 1.5 0 2.373.953.687-.072 1.406-.108 2.125-.107.72 0 1.438.035 2.125.107.873-.953 1.578-.95 2.372-.953.376 0 1.876 0 2.92 2.934l1.123 4.028c.832 2.995-.266 3.068-1.636 3.07-2.03-.075-3.156-1.55-3.156-3.025-1.124.184-2.436.276-3.748.277-1.312 0-2.624-.093-3.748-.277 0 1.475-1.125 2.95-3.156 3.026-1.37-.004-2.468-.077-1.636-3.072l1.122-4.027c1.045-2.934 2.545-2.934 2.92-2.934zM12 12.714c-.002.002-2.14 1.964-2.523 2.662l1.4-.056v1.22c0 .056.56.033 1.123.007.562.026 1.124.05 1.124-.008v-1.22l1.4.055C14.138 14.677 12 12.713 12 12.713z"/></svg>';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

const link = (url: string, label: string, icon: string, className = 'about-chip') => `<a class="${className}" href="${url}" target="_blank" rel="noreferrer">${icon}<span>${label}</span></a>`;

export function aboutPaneHtml(t: Translate, localeInfo: TranslationInfo): string {
  return `
        <div class="about-hero"><img class="about-logo" src="/brand-logo.webp" alt="" /><div class="about-hero-text"><strong>Vtuber-Lithing</strong><span>${t('aboutVersion')} ${escapeHtml(APP_VERSION_LABEL)}</span><small>${t('aboutLicense')}: Vtuber-Lithing Software Community License</small><span class="about-hero-links">${link(ABOUT_LINKS.license, t('aboutReadLicense'), icons.doc, 'about-inline-link')}${link(ABOUT_LINKS.privacy, t('aboutPrivacy'), icons.shield, 'about-inline-link')}</span></div></div>
        <section id="credits-section" class="credits"><h2>${t('credits')}</h2><div class="settings-card"><div class="credit-group"><strong>${t('author')}</strong><span><a href="https://github.com/Happyuky7" target="_blank">Happyuky7</a></span></div><div class="credit-group"><strong>${t('translationCredits')} · ${escapeHtml(localeInfo.language)}</strong><span>${localeInfo.translators.map((translator) => `<a href="${escapeHtml(translator.url)}" target="_blank">${escapeHtml(translator.name)}</a>`).join('')}</span></div></div></section>
        <h2>${t('aboutThirdParty')}</h2>
        <div class="settings-card about-rows"><button type="button" class="about-row" id="open-third-party">${icons.list}<span><strong>${t('aboutThirdPartyNotices')}</strong><small>${t('aboutThirdPartyHint')}</small></span></button>${link(ABOUT_LINKS.noticesOnGitHub, t('aboutOnGitHub'), icons.code, 'about-row')}</div>
        <h2>${t('aboutLinks')}</h2>
        <div class="about-chips">${link(ABOUT_LINKS.website, t('website'), icons.globe)}${link(ABOUT_LINKS.docs, t('documentation'), icons.book)}${link(ABOUT_LINKS.source, t('sourceCode'), icons.code)}${link(ABOUT_LINKS.discord, 'Discord', icons.chat)}${link(ABOUT_LINKS.issues, t('aboutReportProblem'), icons.bug)}${link(ABOUT_LINKS.changelog, t('aboutChangelog'), icons.list)}</div>
        <h2>${t('aboutStores')}</h2>
        <div class="about-chips about-stores"><a class="about-chip about-store" href="${ABOUT_LINKS.booth}" target="_blank" rel="noreferrer"><img src="/brand/stores/booth.svg" alt="BOOTH" width="56" height="20" /></a>${link(ABOUT_LINKS.itch, 'itch.io', itchMark, 'about-chip about-store')}</div>
        <h2>${t('aboutSupport')}</h2>
        <p class="hint about-support-hint">${t('aboutSupportHint')}</p>
        <div class="about-chips about-support">${supportLinks.map((entry) => link(entry.url, entry.name, icons.heart)).join('')}${link(ABOUT_LINKS.booth, t('aboutBoothSupport'), icons.heart)}</div>`;
}

/** Inline Markdown: code spans, links and bold, on already-escaped text. */
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => /^https?:\/\//.test(url.replace(/&amp;/g, '&')) ? `<a href="${url}" target="_blank" rel="noreferrer">${label}</a>` : label)
    .replace(/(^|[\s(])(https?:\/\/[^\s<)|,]+[^\s<)|,.])/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');
}

/**
 * The viewer's wording. THIRD_PARTY_NOTICES.md is written for developers in English; the app
 * shows its own translated intro instead of the file's, translates the headings, the table
 * columns and the general explanations it knows, and keeps component names, licenses and
 * copyright lines as they are. Anything else is shown in English under a small note.
 */
const headingKeys: Record<string, TranslationKey> = {
  'Bundled in the application': 'noticesBundled',
  'Web application (JavaScript)': 'noticesWeb',
  'Tracking models': 'noticesModels',
  'Desktop shell and native tracking (Rust)': 'noticesRust',
  'Not bundled': 'noticesNotBundled',
  'Apache License 2.0 notice': 'noticesApache'
};
const columnKeys: Record<string, TranslationKey> = {
  Component: 'noticesColComponent',
  Version: 'noticesColVersion',
  License: 'noticesColLicense',
  'Copyright / source': 'noticesColCopyright',
  Source: 'noticesColSource',
  Notes: 'noticesColNotes'
};
const paragraphKeys: Array<[string, TranslationKey]> = [
  ['The program also links', 'noticesRustCrates'],
  ['These are used by, or mentioned in', 'noticesNotBundledIntro']
];

/** The small Markdown subset THIRD_PARTY_NOTICES.md uses: headings, paragraphs, lists and tables. */
export function renderNotices(markdown: string, t?: Translate, english = true): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  // The file's own intro (everything before the first section) is replaced by the app's.
  const first = lines.findIndex((line) => /^##\s/.test(line));
  const body = t && first > 0 ? lines.slice(first) : lines;
  const out: string[] = t ? [`<p>${escapeHtml(t('noticesIntro'))}</p>`, `<p class="notices-version">${escapeHtml(t('noticesVersions').replace('{version}', APP_VERSION))}</p>`] : [];
  const englishNote = !english && t ? `<p class="notices-english">${escapeHtml(t('noticesEnglish'))}</p>` : '';
  let notedSection = false;
  let paragraph: string[] = [];
  let list: string[] = [];
  const original = (html: string) => {
    // Text kept in English gets the note once per section.
    if (englishNote && !notedSection) { notedSection = true; return englishNote + html; }
    return html;
  };
  const flush = () => {
    if (paragraph.length) {
      const text = paragraph.join(' ');
      const known = t ? paragraphKeys.find(([start]) => text.startsWith(start)) : undefined;
      out.push(known ? `<p>${escapeHtml(t!(known[1]))}</p>` : original(`<p>${inline(text)}</p>`));
    }
    if (list.length) out.push(original(`<ul>${list.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`));
    paragraph = [];
    list = [];
  };
  for (let index = 0; index < body.length; index++) {
    const line = body[index];
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    // The dialog's own header already names the document.
    if (heading && heading[1] === '#' && index === body.findIndex((candidate) => candidate.trim())) continue;
    if (heading) {
      flush();
      notedSection = false;
      const level = Math.min(4, heading[1].length + 1);
      const key = t ? headingKeys[heading[2].trim()] : undefined;
      out.push(`<h${level}>${key ? escapeHtml(t!(key)) : inline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\s*\|/.test(line)) {
      flush();
      const rows: string[][] = [];
      while (index < body.length && /^\s*\|/.test(body[index])) {
        const cells = body[index].trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
        if (!cells.every((cell) => /^:?-{2,}:?$/.test(cell))) rows.push(cells);
        index++;
      }
      index--;
      const [head, ...rest] = rows;
      const column = (cell: string) => (t && columnKeys[cell] ? escapeHtml(t(columnKeys[cell])) : inline(cell));
      out.push(`<div class="notices-table"><table><thead><tr>${(head ?? []).map((cell) => `<th class="short">${column(cell)}</th>`).join('')}</tr></thead><tbody>${rest.map((row) => `<tr>${row.map((cell) => `<td${cell.length <= 14 ? ' class="short"' : ''}>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) { if (paragraph.length) { const keep = list; list = []; flush(); list = keep; } list.push(item[1]); continue; }
    if (!line.trim()) { flush(); continue; }
    if (list.length && /^\s+/.test(line)) { list[list.length - 1] += ` ${line.trim()}`; continue; }
    if (list.length) flush();
    paragraph.push(line.trim());
  }
  flush();
  return out.join('');
}

/** A scrolling viewer for THIRD_PARTY_NOTICES.md, in the notice-dialog style. */
export function showThirdPartyNotices(t: Translate, openExternal: (url: string) => void, locale = 'en'): void {
  document.querySelector('.notices-modal')?.remove();
  const modal = document.createElement('section');
  modal.className = 'notice-modal notices-modal';
  modal.innerHTML = `<div class="notice-dialog notices-dialog" role="dialog" aria-modal="true" aria-labelledby="notices-title">
      <header><h1 id="notices-title">${t('aboutThirdPartyNotices')}</h1><button type="button" class="notices-close" aria-label="${t('close')}" title="${t('close')}">×</button></header>
      <div class="notices-body" tabindex="0">${renderNotices(thirdPartyNotices, t, locale === 'en')}</div>
      <footer><a class="notice-link" href="${ABOUT_LINKS.noticesOnGitHub}" target="_blank" rel="noreferrer">${t('aboutOnGitHub')}</a><button type="button" class="primary notices-done">${t('close')}</button></footer>
    </div>`;
  // Information only: Escape and a click on the backdrop close it, as the buttons do.
  const close = () => { release(); modal.remove(); };
  const release = dismissible(modal, close);
  modal.addEventListener('click', (event) => {
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[target="_blank"]');
    if (anchor) { event.preventDefault(); openExternal(anchor.href); }
  });
  modal.querySelector('.notices-close')!.addEventListener('click', close);
  modal.querySelector('.notices-done')!.addEventListener('click', close);
  document.body.append(modal);
  modal.querySelector<HTMLElement>('.notices-done')!.focus();
}
