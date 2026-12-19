/**
 * Small HTML-string helpers shared by the bundled module panels (Modules tab), so they use the
 * editor's design language (theme.css + extensions/modules.css) instead of each one its own:
 * a section header per panel, subheadings, switches, slider rows with a value box, icon buttons
 * with a tooltip and an accessible name. The panels build their markup as template strings,
 * so these return strings too; `bindSliderRows` wires the value boxes once a panel is rendered.
 */
import { icon, type IconName } from '../app/icons';

/** Escapes text for HTML content and attribute values. */
export function escapeModuleHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The `<summary>` of a module panel: its name and an optional badge. */
export function moduleSummary(name: string, badge?: string, badgeAttributes = ''): string {
  return `<summary><span class="module-title">${escapeModuleHtml(name)}</span>${badge ? `<span class="module-badge" ${badgeAttributes}>${escapeModuleHtml(badge)}</span>` : ''}</summary>`;
}

/** A subheading inside a module panel (same look as the sidebar's `.subheading`). `aside` goes on the right. */
export function moduleHeading(title: string, aside = ''): string {
  return `<h4 class="module-heading"><span>${escapeModuleHtml(title)}</span>${aside}</h4>`;
}

/**
 * An icon-only button: the label is its tooltip and its accessible name.
 * `attributes` carries the data-* the panel's click handler looks for.
 */
export function moduleIconButton(name: IconName, label: string, attributes: string, className = ''): string {
  const text = escapeModuleHtml(label);
  return `<button type="button" class="module-icon-button${className ? ` ${className}` : ''}" title="${text}" aria-label="${text}" ${attributes}>${icon(name)}</button>`;
}

/** A button with a leading icon and a visible label. */
export function moduleButton(name: IconName, label: string, attributes: string, className = 'secondary'): string {
  return `<button type="button" class="module-button ${className}" ${attributes}>${icon(name)}<span>${escapeModuleHtml(label)}</span></button>`;
}

/**
 * A switch without a visible label (a rule's on/off in its header). The checkbox keeps
 * `attributes` (data-* for the change handler) and is named by `label` for screen readers.
 */
export function moduleSwitch(label: string, checked: boolean, attributes: string): string {
  const text = escapeModuleHtml(label);
  return `<label class="check module-switch" title="${text}"><input type="checkbox" aria-label="${text}" ${checked ? 'checked' : ''} ${attributes} /></label>`;
}

export interface SliderRow {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** data-* on the slider; the slider is what fires `change` for the panel's handler. */
  attributes: string;
}

/**
 * A slider row like the sidebar's: label and an editable value box on one line, the filled
 * slider below. Call `bindSliderRows` on the panel after rendering it.
 */
export function moduleSlider({ label, value, min, max, step, attributes }: SliderRow): string {
  const text = escapeModuleHtml(label);
  return `<label class="module-slider"><span>${text}</span><input type="number" class="range-number" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${text}" data-slider-number /><input type="range" min="${min}" max="${max}" step="${step}" value="${value}" ${attributes} /></label>`;
}

/**
 * Keeps each `moduleSlider` value box and slider in step. Typing a value (Enter or leaving the
 * box) clamps it, moves the slider and fires `change` on the slider, so panels only listen there.
 * Safe to call again after a re-render: rows already bound are skipped.
 */
export function bindSliderRows(root: ParentNode): void {
  root.querySelectorAll<HTMLLabelElement>('label.module-slider:not([data-bound])').forEach((row) => {
    row.dataset.bound = '';
    const slider = row.querySelector<HTMLInputElement>('input[type="range"]');
    const box = row.querySelector<HTMLInputElement>('input[data-slider-number]');
    if (!slider || !box) return;
    slider.addEventListener('input', () => { box.value = slider.value; });
    // The value box's own change must not reach the panel's handler: only the slider's does.
    box.addEventListener('change', (event) => {
      event.stopPropagation();
      const raw = Number(box.value);
      if (box.value.trim() === '' || !Number.isFinite(raw)) { box.value = slider.value; return; }
      slider.value = String(Math.min(Number(slider.max), Math.max(Number(slider.min), raw)));
      box.value = slider.value;
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    box.addEventListener('keydown', (event) => { if (event.key === 'Enter') box.blur(); });
  });
}
