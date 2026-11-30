import { icon, type IconName } from '../app/icons';

/**
 * Shared screens (the editor panels, the studios, the VRMA list…) still label some
 * buttons with a typographic glyph: × to close, ＋ to add, ▶ to play. They read as
 * emoji on a phone, so on the mobile layout the leading glyph of a button is swapped
 * for the matching line icon. Desktop keeps its markup untouched.
 *
 * Panels re-render often (setSaveState rewrites its text, the VRMA list its rows),
 * so a MutationObserver keeps doing it for whatever is added later.
 */
const glyphs: Record<string, IconName> = {
  '×': 'close',
  '✕': 'close',
  '✖': 'close',
  '＋': 'plus',
  '+': 'plus',
  '‹': 'back',
  '←': 'back',
  '⚙': 'settings',
  '✓': 'check',
  '✔': 'check',
  '▶': 'play',
  '■': 'stop',
  '⧉': 'duplicate',
  '★': 'star',
  '🔒': 'lock',
  '🔓': 'unlock',
  '●': 'dot',
  '⋮': 'more'
};

const scope = 'button, summary, .save-state, .m-add-avatar > span';

function leadingGlyph(text: string): [string, IconName] | undefined {
  const trimmed = text.trimStart();
  for (const glyph of Object.keys(glyphs)) {
    // A lone "+" only counts when it is the whole label; "+1" is a value.
    if (glyph === '+' ? trimmed.trim() === '+' : trimmed.startsWith(glyph)) return [glyph, glyphs[glyph]];
  }
  return undefined;
}

function iconize(element: Element): void {
  for (const node of [...element.childNodes]) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const text = node.textContent ?? '';
    if (!text.trim()) continue;
    const match = leadingGlyph(text);
    if (!match) return;
    const [glyph, name] = match;
    const holder = document.createElement('span');
    holder.className = 'm-glyph';
    holder.innerHTML = icon(name);
    node.textContent = text.trimStart().slice(glyph.length).replace(/^\s+/, '');
    element.insertBefore(holder, node);
    if (!node.textContent) {
      node.remove();
      element.classList.add('m-icon-only');
    }
    return;
  }
}

function scan(root: ParentNode): void {
  if (root instanceof Element && root.matches(scope)) iconize(root);
  root.querySelectorAll(scope).forEach(iconize);
}

export function installGlyphIcons(): () => void {
  scan(document.body);
  let queued = new Set<Element>();
  let frame = 0;
  const flush = () => {
    frame = 0;
    const batch = queued;
    queued = new Set();
    for (const element of batch) if (element.isConnected) scan(element);
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      // Counters and the debug panel rewrite their text every frame and hold no glyph buttons.
      if (!target || target.closest('.metrics, #tracking-debug, .tracking-debug-overlay')) continue;
      // A label rewritten in place (textContent) or a block of new rows.
      const owner = target.closest(scope) ?? target;
      queued.add(owner);
    }
    if (!frame && queued.size) frame = requestAnimationFrame(flush);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
}
