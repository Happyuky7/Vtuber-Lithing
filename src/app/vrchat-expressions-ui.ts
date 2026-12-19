/**
 * Editor → Stream → VRChat (OSC) → Expressions to avatar parameters (experimental):
 * one row per mapping, the app's expression → one of the worn avatar's own
 * parameters, with the values to send. Mappings are kept per VRChat avatar id.
 */
import type { Translate } from '../locales';
import type { AvatarExpressionInfo } from './vrm-loader';
import { clampParameterValue, defaultBinding, MAX_VRCHAT_BINDINGS, type VrchatAvatarParameter, type VrchatAvatarParameters, type VrchatExpressionBinding, type VrchatExpressionMappings } from './vrchat-expressions';

export interface VrchatExpressionPanel {
  /** The worn VRChat avatar and its parameters (null: none found). */
  setAvatar(avatar: VrchatAvatarParameters | null): void;
  /** The app avatar's expressions, to choose from. */
  setExpressions(expressions: AvatarExpressionInfo[]): void;
}

/** Expressions tracking drives on its own (mouth shapes, blinks, gaze): not offered. */
const HIDDEN = new Set(['neutral', 'aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkleft', 'blinkright', 'lookup', 'lookdown', 'lookleft', 'lookright']);

const label = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }

export function createVrchatExpressionPanel(container: HTMLElement, t: Translate, initial: VrchatExpressionMappings, onChange: (mappings: VrchatExpressionMappings) => void): VrchatExpressionPanel {
  let mappings = structuredClone(initial);
  let avatar: VrchatAvatarParameters | null = null;
  let expressions: string[] = [];
  const bindings = (): VrchatExpressionBinding[] => (avatar ? mappings[avatar.id] ?? [] : []);
  const commit = (next: VrchatExpressionBinding[]) => {
    if (!avatar) return;
    mappings = { ...mappings };
    if (next.length) mappings[avatar.id] = next;
    else delete mappings[avatar.id];
    onChange(structuredClone(mappings));
  };
  const kindLabel = (parameter: VrchatAvatarParameter) => `${parameter.name} (${parameter.kind})`;

  const row = (binding: VrchatExpressionBinding, index: number, parameters: VrchatAvatarParameter[]): string => {
    const expressionOptions = [...expressions.includes(binding.expression) ? [] : [binding.expression], ...expressions]
      .map((name) => `<option value="${escapeHtml(name)}" ${name === binding.expression ? 'selected' : ''}>${escapeHtml(label(name))}${expressions.includes(name) ? '' : ` ${t('vrchatExpressionsMissing')}`}</option>`).join('');
    const known = parameters.some((parameter) => parameter.name === binding.parameter);
    const parameterOptions = [...known ? [] : [{ name: binding.parameter, kind: binding.kind }], ...parameters]
      .map((parameter) => `<option value="${escapeHtml(parameter.name)}" ${parameter.name === binding.parameter ? 'selected' : ''}>${escapeHtml(kindLabel(parameter))}${known || parameter.name !== binding.parameter ? '' : ` ${t('vrchatExpressionsMissing')}`}</option>`).join('');
    const range = binding.kind === 'int' ? 'min="0" max="255" step="1"' : 'min="0" max="1" step="0.05"';
    const values = binding.kind === 'bool'
      ? `<p class="hint">${t('vrchatExpressionsBool')}</p>`
      : `<div class="vrc-expression-values"><label>${t(binding.kind === 'int' ? 'vrchatExpressionsOn' : 'vrchatExpressionsOnFloat')} <input type="number" data-field="on" ${range} value="${binding.on}" /></label><label>${t('vrchatExpressionsOff')} <input type="number" data-field="off" ${range} value="${binding.off}" /></label></div>`;
    return `<div class="mapping-row vrc-expression-row" data-index="${index}">
      <div class="vrc-expression-head"><label>${t('vrchatExpressionsExpression')} <select data-field="expression">${expressionOptions}</select></label><label>${t('vrchatExpressionsParameter')} <select data-field="parameter">${parameterOptions}</select></label><button type="button" class="secondary" data-remove title="${t('vrchatExpressionsRemove')}" aria-label="${t('vrchatExpressionsRemove')}">✕</button></div>
      ${values}
    </div>`;
  };

  const render = () => {
    if (!avatar) {
      container.innerHTML = `<p class="hint">${t('vrchatExpressionsNoAvatar')}</p>`;
      return;
    }
    const parameters = avatar.parameters;
    const list = bindings();
    let html = `<p class="hint">${t('vrchatOscAvatar')} <strong>${escapeHtml(avatar.name || avatar.id)}</strong></p>`;
    if (!parameters.length) html += `<p class="hint">${t('vrchatExpressionsNoParameters')}</p>`;
    if (!expressions.length) html += `<p class="hint">${t('vrchatExpressionsNoExpressions')}</p>`;
    html += list.map((binding, index) => row(binding, index, parameters)).join('');
    const canAdd = parameters.length > 0 && expressions.length > 0 && list.length < MAX_VRCHAT_BINDINGS;
    html += `<button type="button" class="secondary" data-add ${canAdd ? '' : 'disabled'}>${t('vrchatExpressionsAdd')}</button>`;
    container.innerHTML = html;
  };

  container.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (!avatar) return;
    if (target.closest('[data-add]')) {
      const list = bindings();
      const used = new Set(list.map((binding) => binding.expression));
      const expression = ['happy', 'angry', 'surprised', 'sad', 'relaxed'].find((name) => expressions.includes(name) && !used.has(name)) ?? expressions.find((name) => !used.has(name)) ?? expressions[0];
      const parameter = avatar.parameters[0];
      if (!expression || !parameter) return;
      commit([...list, defaultBinding(expression, parameter)]);
      render();
      return;
    }
    const remove = target.closest('[data-remove]');
    if (remove) {
      const index = Number(remove.closest<HTMLElement>('[data-index]')?.dataset.index);
      commit(bindings().filter((_, at) => at !== index));
      render();
    }
  });
  container.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement | HTMLSelectElement;
    const index = Number(input.closest<HTMLElement>('[data-index]')?.dataset.index);
    const list = bindings().map((binding) => ({ ...binding }));
    const binding = list[index];
    if (!avatar || !binding) return;
    switch (input.dataset.field) {
      case 'expression':
        binding.expression = input.value;
        break;
      case 'parameter': {
        const parameter = avatar.parameters.find((item) => item.name === input.value);
        if (!parameter) return;
        // Another type starts from its own defaults.
        list[index] = parameter.kind === binding.kind ? { ...binding, parameter: parameter.name } : defaultBinding(binding.expression, parameter);
        commit(list);
        render();
        return;
      }
      case 'on':
      case 'off': {
        const value = Number(input.value);
        const fallback = input.dataset.field === 'on' ? binding.on : binding.off;
        const clamped = Number.isFinite(value) && input.value !== '' ? clampParameterValue(binding.kind, binding.kind === 'float' ? Math.max(0, value) : value) : fallback;
        input.value = String(clamped);
        binding[input.dataset.field] = clamped;
        break;
      }
      default:
        return;
    }
    commit(list);
  });

  render();
  return {
    setAvatar(next) {
      if (JSON.stringify(next) === JSON.stringify(avatar)) return;
      avatar = next;
      render();
    },
    setExpressions(next) {
      const names = next.map((expression) => expression.name).filter((name) => !HIDDEN.has(name.toLowerCase()));
      if (names.join('\n') === expressions.join('\n')) return;
      expressions = names;
      render();
    }
  };
}
