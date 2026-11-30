/**
 * A styled drop-down in front of a real <select>. WebView2 draws a <select>'s open list
 * itself (grey highlight, square corners) and CSS cannot reach it, so on desktop the list is
 * our own. The <select> stays in the page, hidden, as the single source of truth: code keeps
 * reading and setting its value and listening for `change`, and picking here sets it and
 * fires `change` exactly as the native list does. On a phone (data-platform="mobile") the CSS
 * hides this and shows the <select>, whose native picker suits touch better.
 */
import { flagSvg } from './flags';
import { interfaceZoom } from './accessibility';

const enhanced = new WeakSet<HTMLSelectElement>();

/** An option's text, led by its flag when it names a language (`data-flag`). */
function fill(target: HTMLElement, option: HTMLOptionElement | undefined): void {
  target.textContent = '';
  if (!option) return;
  const flag = option.dataset.flag ? flagSvg(option.dataset.flag) : '';
  if (flag) target.insertAdjacentHTML('afterbegin', flag);
  // A colour choice shows the colour itself; "checker" stands for transparency.
  if (option.dataset.swatch && (option.dataset.swatch === 'checker' || /^#[0-9a-f]{3,8}$/i.test(option.dataset.swatch))) {
    const swatch = document.createElement('span');
    swatch.className = option.dataset.swatch === 'checker' ? 'swatch checker' : 'swatch';
    if (option.dataset.swatch !== 'checker') swatch.style.background = option.dataset.swatch;
    target.append(swatch);
  }
  target.append(document.createTextNode(option.textContent ?? ''));
}
let openMenu: { close: () => void } | undefined;

export function enhanceSelects(scope: ParentNode): void {
  scope.querySelectorAll<HTMLSelectElement>('select:not([multiple]):not([data-native])').forEach(enhance);
}

/** Enhances the drop-downs in `scope` now and any added to it later. */
export function watchSelects(scope: HTMLElement | null): void {
  if (!scope) return;
  enhanceSelects(scope);
  // Only additions that carry a <select> matter; the debug panel rewrites text every frame.
  new MutationObserver((records) => {
    const added = records.some((record) => [...record.addedNodes].some((node) => node instanceof Element && (node.tagName === 'SELECT' || !!node.querySelector('select'))));
    if (added) enhanceSelects(scope);
  }).observe(scope, { childList: true, subtree: true });
}

function enhance(select: HTMLSelectElement): void {
  if (enhanced.has(select)) return;
  enhanced.add(select);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'vs-select';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  const label = document.createElement('span');
  label.className = 'vs-select-label';
  button.append(label);
  select.classList.add('vs-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  select.after(button);
  // A <label> around the select names it; give the button the same name.
  const name = select.closest('label')?.firstChild?.textContent?.trim() || select.getAttribute('aria-label') || '';
  if (name) button.setAttribute('aria-label', name);

  const refresh = () => {
    fill(label, select.selectedOptions[0]);
    button.disabled = select.disabled;
    button.hidden = select.hidden;
    // State the page styles (a mapping target the avatar lacks) and the tooltip follow the select.
    button.classList.toggle('missing', select.classList.contains('missing'));
    if (select.title) button.title = select.title; else button.removeAttribute('title');
  };
  refresh();
  select.addEventListener('change', refresh);
  // Options are filled later (cameras, adapters) and values are set by code without an event.
  new MutationObserver(refresh).observe(select, { childList: true, subtree: true, attributes: true, characterData: true });
  for (const property of ['value', 'selectedIndex'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, property)!;
    Object.defineProperty(select, property, {
      configurable: true,
      get() { return descriptor.get!.call(this); },
      set(next) { descriptor.set!.call(this, next); refresh(); }
    });
  }

  button.addEventListener('click', () => (button.getAttribute('aria-expanded') === 'true' ? openMenu?.close() : open()));
  button.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      open();
    }
  });

  function open(): void {
    openMenu?.close();
    refresh();
    const options = [...select.options].filter((option) => !option.hidden);
    const list = document.createElement('div');
    list.className = 'vs-select-menu';
    list.setAttribute('role', 'listbox');
    let active = Math.max(0, options.findIndex((option) => option.selected));
    const items = options.map((option, index) => {
      const item = document.createElement('div');
      item.className = 'vs-select-option';
      item.setAttribute('role', 'option');
      fill(item, option);
      if (option.selected) item.setAttribute('aria-selected', 'true');
      if (option.disabled) item.setAttribute('aria-disabled', 'true');
      item.addEventListener('pointermove', () => mark(index));
      item.addEventListener('click', () => choose(index));
      list.append(item);
      return item;
    });
    const mark = (index: number) => {
      active = index;
      items.forEach((item, i) => item.classList.toggle('active', i === index));
      items[index]?.scrollIntoView({ block: 'nearest' });
    };
    const choose = (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      close();
      if (option.selected) return;
      select.value = option.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };

    // On <body> and fixed, so the dialog's scrolling pane never clips the list.
    document.body.append(list);
    const place = () => {
      // Measured in screen pixels; the list is zoomed with the interface size (theme.css), so
      // its own lengths are written divided by that zoom.
      const zoom = interfaceZoom();
      const px = (value: number) => `${value / zoom}px`;
      const box = button.getBoundingClientRect();
      const below = window.innerHeight - box.bottom - 8;
      const above = box.top - 8;
      const height = Math.min(list.scrollHeight * zoom, 380 * zoom);
      const up = below < Math.min(height, 200) && above > below;
      list.style.minWidth = px(box.width);
      list.style.left = px(Math.max(8, Math.min(box.left, window.innerWidth - Math.max(box.width, list.getBoundingClientRect().width) - 8)));
      list.style.maxHeight = px(Math.max(120, Math.min(380 * zoom, up ? above : below)));
      list.style.top = up ? '' : px(box.bottom + 4);
      list.style.bottom = up ? px(window.innerHeight - box.top + 4) : '';
    };
    place();
    mark(active);
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('open');

    let typed = '';
    let typedAt = 0;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); button.focus(); return; }
      if (event.key === 'ArrowDown') { event.preventDefault(); mark(Math.min(items.length - 1, active + 1)); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); mark(Math.max(0, active - 1)); return; }
      if (event.key === 'Home') { event.preventDefault(); mark(0); return; }
      if (event.key === 'End') { event.preventDefault(); mark(items.length - 1); return; }
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(active); button.focus(); return; }
      if (event.key === 'Tab') { close(); return; }
      // Type to jump, as in a native list.
      if (event.key.length === 1) {
        typed = Date.now() - typedAt > 700 ? event.key.toLowerCase() : typed + event.key.toLowerCase();
        typedAt = Date.now();
        const found = options.findIndex((option) => (option.textContent ?? '').toLowerCase().startsWith(typed));
        if (found >= 0) mark(found);
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!list.contains(event.target as Node) && !button.contains(event.target as Node)) close();
    };
    const onScroll = (event: Event) => { if (!list.contains(event.target as Node)) close(); };
    // Capture: the app's own key handlers (hotkeys, Escape closes Settings) must not see these.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);

    function close(): void {
      list.remove();
      button.setAttribute('aria-expanded', 'false');
      button.classList.remove('open');
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      if (openMenu?.close === close) openMenu = undefined;
    }
    openMenu = { close };
  }
}
