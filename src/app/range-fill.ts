/**
 * Sliders draw the part before the thumb in the accent colour (theme.css). WebView2 has no
 * ::-moz-range-progress, so each `input[type=range]` carries `--fill: <percent>%`, kept current
 * when the user drags it, when code sets `.value` (resets, profile and preset switches), when
 * min/max change and for sliders added later.
 */
let installed = false;

function update(input: HTMLInputElement): void {
  const min = input.min === '' ? 0 : Number(input.min);
  const max = input.max === '' ? 100 : Number(input.max);
  const value = Number(input.value);
  const percent = max > min && Number.isFinite(value) ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  const next = `${Math.round(percent * 100) / 100}%`;
  if (input.style.getPropertyValue('--fill') !== next) input.style.setProperty('--fill', next);
}

const isRange = (node: unknown): node is HTMLInputElement => node instanceof HTMLInputElement && node.type === 'range';

function scan(scope: ParentNode): void {
  if (isRange(scope)) update(scope);
  scope.querySelectorAll?.<HTMLInputElement>('input[type="range"]').forEach(update);
}

export function installRangeFill(): void {
  if (installed) return;
  installed = true;
  // Values set by code fire no event: follow the setters themselves.
  for (const property of ['value', 'valueAsNumber'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, property);
    if (!descriptor?.set || !descriptor.get) continue;
    Object.defineProperty(HTMLInputElement.prototype, property, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get() { return descriptor.get!.call(this); },
      set(next) {
        descriptor.set!.call(this, next);
        if (this.type === 'range') update(this);
      }
    });
  }
  const onEvent = (event: Event) => { if (isRange(event.target)) update(event.target); };
  document.addEventListener('input', onEvent, true);
  document.addEventListener('change', onEvent, true);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') { if (isRange(record.target)) update(record.target); continue; }
      for (const node of record.addedNodes) if (node instanceof Element) scan(node);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['min', 'max', 'value', 'type'] });
  scan(document);
}
