import type { Translate, TranslationKey } from '../locales';
import { MAPPING_GROUPS, resolveExpressionName, type ExpressionMappingSettings, type MappingRule, type MappingSignal } from './expression-mapping';
import type { AvatarExpressionInfo } from './vrm-loader';
import { defaultShapeSettings, drivesGroup, EMPTY_DETECTION, FACE_SOURCES, suppressedSignals, type Convention, type FaceDriveMode, type PerfectSyncDetection, type PerfectSyncSettings, type PerfectSyncShapeSettings } from './perfect-sync';

const signalLabels: Record<MappingSignal, TranslationKey> = {
  mouthOpen: 'mappingSignalMouthOpen',
  visemeAa: 'mappingSignalVisemeAa', visemeIh: 'mappingSignalVisemeIh', visemeOu: 'mappingSignalVisemeOu', visemeEe: 'mappingSignalVisemeEe', visemeOh: 'mappingSignalVisemeOh',
  blinkLeft: 'mappingSignalBlinkLeft', blinkRight: 'mappingSignalBlinkRight', squintLeft: 'mappingSignalSquintLeft', squintRight: 'mappingSignalSquintRight',
  lookUp: 'mappingSignalLookUp', lookDown: 'mappingSignalLookDown', lookLeft: 'mappingSignalLookLeft', lookRight: 'mappingSignalLookRight',
  happy: 'mappingSignalHappy', angry: 'mappingSignalAngry', sad: 'mappingSignalSad', surprised: 'mappingSignalSurprised', relaxed: 'mappingSignalRelaxed',
  cheekPuff: 'perfectSyncSignalCheekPuff', cheekSquintLeft: 'perfectSyncSignalCheekSquintLeft', cheekSquintRight: 'perfectSyncSignalCheekSquintRight',
  tongueOut: 'tongueSignalOut', tongueLeft: 'tongueSignalLeft', tongueRight: 'tongueSignalRight', tongueUp: 'tongueSignalUp', tongueDown: 'tongueSignalDown'
};
const groupLabels: Record<typeof MAPPING_GROUPS[number]['id'], TranslationKey> = { mouth: 'mappingGroupMouth', eyes: 'mappingGroupEyes', emotions: 'mappingGroupEmotions', cheeksTongue: 'tongueMappingGroup' };
const conventionLabels: Record<Convention, TranslationKey> = { arkit: 'perfectSyncConventionArkit', unified: 'perfectSyncConventionUnified', sranipal: 'perfectSyncConventionSranipal' };
const modeLabels: Record<FaceDriveMode, TranslationKey> = { expressions: 'perfectSyncModeExpressions', perfectSync: 'perfectSyncModePerfectSync', hybrid: 'perfectSyncModeHybrid' };

/** Perfect Sync side of the panel: the face drive mode, the detected shapes and the tongue calibration. */
export interface PerfectSyncPanelEvents {
  initial: PerfectSyncSettings;
  onChange: (settings: PerfectSyncSettings) => void;
  /** Averages the tongue detector's raw level for "tongue in" or "tongue out". */
  onTongueCapture: (kind: 'in' | 'out') => void;
  /** Averages the cheek detector's raw width for "cheeks relaxed" or "cheeks puffed". */
  onCheekCapture: (kind: 'relaxed' | 'puffed') => void;
}
const visemeRows = new Set<MappingSignal>(['visemeAa', 'visemeIh', 'visemeOu', 'visemeEe', 'visemeOh']);

export interface MappingPanel {
  /** Rebuilds the rows, e.g. after the avatar's expressions changed. */
  render(): void;
  setExpressions(expressions: AvatarExpressionInfo[]): void;
  setMapping(mapping: ExpressionMappingSettings): void;
  /** Live meters: signal level (before threshold) and what reaches the target. */
  setLevels(signals: Readonly<Record<MappingSignal, number>>, outputs: Readonly<Record<MappingSignal, number>>): void;
  setNeutralCapturing(capturing: boolean): void;
  setPerfectSync(settings: PerfectSyncSettings): void;
  /** The face-tracking shapes found on the loaded avatar. */
  setDetection(detection: PerfectSyncDetection): void;
  /** Live meters of the shape table: tracked level and output per detected shape. */
  setDirectLevels(levels: Float32Array, outputs: Float32Array): void;
  setTongueCapturing(kind: 'in' | 'out' | undefined): void;
  setCheekCapturing(kind: 'relaxed' | 'puffed' | undefined): void;
}

/**
 * The "Automatic mapping" section of the Expressions tab: one row per tracked
 * signal with its switch, target expression, sensitivity, threshold and a live meter.
 */
export function createMappingPanel(container: HTMLElement, t: Translate, initial: ExpressionMappingSettings, onChange: (mapping: ExpressionMappingSettings) => void, onCaptureNeutral: () => void, perfectSyncEvents: PerfectSyncPanelEvents): MappingPanel {
  let mapping = structuredClone(initial);
  let expressions: AvatarExpressionInfo[] = [];
  let capturing = false;
  let perfectSync = structuredClone(perfectSyncEvents.initial);
  let detection: PerfectSyncDetection = EMPTY_DETECTION;
  let selectedShape = -1;
  let tongueCapturing: 'in' | 'out' | undefined;
  let cheekCapturing: 'relaxed' | 'puffed' | undefined;
  const suppressed = new Set<MappingSignal>();
  const commit = () => onChange(structuredClone(mapping));
  const commitPerfectSync = () => perfectSyncEvents.onChange(structuredClone(perfectSync));
  const shapeSettings = (index: number): PerfectSyncShapeSettings => {
    const shape = detection.shapes[index];
    return perfectSync.shapes[shape.morph] ?? defaultShapeSettings(shape.entry);
  };
  const editShape = (index: number, change: Partial<PerfectSyncShapeSettings>) => {
    const shape = detection.shapes[index];
    perfectSync.shapes[shape.morph] = { ...shapeSettings(index), ...change };
  };

  /** Mode, suggestion, the table of detected shapes and the tongue calibration. */
  const perfectSyncSection = () => {
    const shapes = detection.shapes;
    const trackable = shapes.map((shape, index) => ({ shape, index })).filter(({ shape }) => shape.trackable);
    const untracked = shapes.length - trackable.length;
    const convention = detection.convention;
    let html = `<section class="ps-section"><div class="ps-head"><strong>${t('perfectSyncTitle')}</strong>`;
    if (!convention) {
      html += `<small>${t('perfectSyncNone')}</small></div><p class="hint">${t('perfectSyncNoneHint')}</p>`;
    } else {
      html += `<small>${t('perfectSyncDetected').replace('{count}', String(detection.counts[convention])).replace('{convention}', t(conventionLabels[convention]))}</small></div>`;
      if (perfectSync.mode === 'expressions' && !perfectSync.suggestionDismissed) {
        // A full set (eyes and jaw) can replace the expressions; a few extra shapes are best added on top.
        const full = detection.groups.has('blink') && detection.groups.has('jaw');
        html += `<div class="ps-notice"><p>${t('perfectSyncSuggest')}</p><div><button class="secondary" data-ps-action="use" data-ps-mode="${full ? 'perfectSync' : 'hybrid'}">${t(full ? 'perfectSyncUseFull' : 'perfectSyncUseHybrid')}</button><button class="secondary" data-ps-action="dismiss">${t('perfectSyncDismiss')}</button></div></div>`;
      }
      html += `<label>${t('perfectSyncMode')} <select data-ps="mode">${(['expressions', 'perfectSync', 'hybrid'] as const).map((mode) => `<option value="${mode}" ${perfectSync.mode === mode ? 'selected' : ''}>${t(modeLabels[mode])}</option>`).join('')}</select></label>
        <p class="hint">${t('perfectSyncModeHint')}</p>`;
      if (perfectSync.mode !== 'expressions') {
        html += `<label>${t('perfectSyncSmoothing')} <input type="range" data-ps="smoothing" min="0" max="0.9" step="0.01" value="${perfectSync.smoothing}" /><output>${perfectSync.smoothing.toFixed(2)}</output></label>`;
        html += `<label>${t('perfectSyncStrength')} <input type="range" data-ps="strength" min="0.5" max="2" step="0.05" value="${perfectSync.strength}" /><output>${Math.round(perfectSync.strength * 100)}%</output></label><p class="hint">${t('perfectSyncStrengthHint')}</p>`;
        html += `<label class="check"><input type="checkbox" data-ps="steady" ${perfectSync.steady ? 'checked' : ''} /> ${t('perfectSyncSteady')}</label><p class="hint">${t('perfectSyncSteadyHint')}</p>`;
      }
      html += `<details class="ps-shapes" ${perfectSync.mode !== 'expressions' ? 'open' : ''}><summary>${t('perfectSyncShapes')} (${trackable.length})</summary><p class="hint">${t('perfectSyncShapeHint')}</p><div class="ps-table">`;
      for (const { shape, index } of trackable) {
        const settings = shapeSettings(index);
        const driven = drivesGroup(perfectSync.mode, shape.entry.group);
        const sources = shape.entry.terms.map(([source, weight]) => weight === 1 ? FACE_SOURCES[source] : `${FACE_SOURCES[source]}×${weight}`).join(' + ');
        html += `<div class="ps-row${settings.enabled ? '' : ' off'}${driven ? '' : ' idle'}${index === selectedShape ? ' selected' : ''}" data-ps-shape="${index}" title="${escapeHtml(sources)}${driven ? '' : ` · ${t('perfectSyncNotDriven')}`}">
          <input type="checkbox" data-ps-field="enabled" ${settings.enabled ? 'checked' : ''} aria-label="${escapeHtml(shape.morph)}" />
          <button class="ps-name" data-ps-action="select">${escapeHtml(shape.morph)}${shape.targets.length > 1 ? ` <small>×${shape.targets.length}</small>` : ''}</button>
          <span class="ps-meter"><span class="ps-level"></span><span class="ps-output"></span></span>
          <input type="range" data-ps-field="gain" min="0" max="4" step="0.05" value="${settings.gain}" title="${t('perfectSyncGain')}" /><output>${settings.gain.toFixed(2)}</output>
        </div>`;
        if (index === selectedShape) {
          html += `<div class="ps-editor" data-ps-shape="${index}">
            <label>${t('perfectSyncThreshold')} <input type="range" data-ps-field="threshold" min="0" max="0.9" step="0.01" value="${settings.threshold}" /><output>${settings.threshold.toFixed(2)}</output></label>
            <label>${t('perfectSyncCurve')} <input type="range" data-ps-field="curve" min="0.3" max="3" step="0.05" value="${settings.curve}" /><output>${settings.curve.toFixed(2)}</output></label>
            <button class="secondary" data-ps-action="reset">${t('perfectSyncReset')}</button>
          </div>`;
        }
      }
      html += `</div>${untracked ? `<p class="hint">${t('perfectSyncUntracked').replace('{count}', String(untracked))}</p>` : ''}</details>`;
    }
    const tongue = perfectSync.tongue;
    html += `<div class="ps-tongue"><strong>${t('tongueCalibration')}</strong>
      <div class="ps-tongue-buttons"><button class="secondary" data-ps-action="tongue-in" ${tongueCapturing ? 'disabled' : ''}>${tongueCapturing === 'in' ? t('tongueCapturing') : t('tongueCaptureIn')}</button><button class="secondary" data-ps-action="tongue-out" ${tongueCapturing ? 'disabled' : ''}>${tongueCapturing === 'out' ? t('tongueCapturing') : t('tongueCaptureOut')}</button><small>${tongue.inLevel.toFixed(2)} → ${tongue.outLevel.toFixed(2)}</small></div>
      <label>${t('tongueSensitivity')} <input type="range" data-ps="tongueSensitivity" min="0.2" max="3" step="0.05" value="${tongue.sensitivity}" /><output>${tongue.sensitivity.toFixed(2)}</output></label>
      <p class="hint">${t('tongueCalibrationHint')}</p>
      <label>${t('tongueFixLipDamping')} <input type="range" data-ps="tongueLipDamping" min="0" max="1" step="0.05" value="${tongue.lipDamping}" /><output>${Math.round(tongue.lipDamping * 100)}%</output></label>
      <p class="hint">${t('tongueFixLipDampingHint')}</p></div>`;
    const cheeks = perfectSync.cheeks;
    const cheekButton = (kind: 'relaxed' | 'puffed') => `<button class="secondary" data-ps-action="cheek-${kind}" ${cheekCapturing ? 'disabled' : ''}>${cheekCapturing === kind ? t('cheekCapturing') : t(kind === 'relaxed' ? 'cheekCaptureRelaxed' : 'cheekCapturePuffed')}</button>`;
    html += `<div class="ps-tongue"><strong>${t('cheekCalibration')}</strong>
      <div class="ps-tongue-buttons">${cheekButton('relaxed')}${cheekButton('puffed')}<small>${cheeks.relaxedLevel ? `${cheeks.relaxedLevel.toFixed(3)} → ${cheeks.puffedLevel ? cheeks.puffedLevel.toFixed(3) : '?'}` : '–'}</small></div>
      <label>${t('cheekSensitivity')} <input type="range" data-ps="cheekSensitivity" min="0.2" max="3" step="0.05" value="${cheeks.sensitivity}" /><output>${cheeks.sensitivity.toFixed(2)}</output></label>
      <p class="hint">${t('cheekCalibrationHint')}</p></div>`;
    return `${html}</section>`;
  };

  const targetOptions = (selected: string) => {
    const presets = expressions.filter((expression) => expression.type === 'preset');
    const custom = expressions.filter((expression) => expression.type === 'custom');
    const option = (name: string, label = name) => `<option value="${escapeHtml(name)}" ${name === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    let html = option('', t('mappingNone'));
    if (presets.length) html += `<optgroup label="VRM">${presets.map((expression) => option(expression.name)).join('')}</optgroup>`;
    if (custom.length) html += `<optgroup label="${escapeHtml(t('custom'))}">${custom.map((expression) => option(expression.name, expression.studio ? `★ ${expression.name}` : expression.name)).join('')}</optgroup>`;
    // A target this avatar lacks is kept (it may be another avatar's settings) and flagged.
    if (selected && !expressions.some((expression) => expression.name === selected)) {
      const resolved = resolveExpressionName(expressions.map((expression) => expression.name), selected);
      html += option(selected, resolved ? `${selected} → ${resolved}` : `${selected} ⚠`);
    }
    return html;
  };

  const row = (signal: MappingSignal, rule: MappingRule) => {
    const missing = rule.target && expressions.length > 0 && !resolveExpressionName(expressions.map((expression) => expression.name), rule.target);
    // The camera mouth is a switch (and, in single mode, a target): its level comes from the
    // mouth sliders in the Tracking tab, and in viseme mode the viseme rows pick the shapes.
    const mouthSwitch = signal === 'mouthOpen';
    const showTarget = !mouthSwitch || mapping.mouthMode === 'single';
    const handled = suppressed.has(signal);
    return `<div class="mapping-row${rule.enabled ? '' : ' off'}${visemeRows.has(signal) ? ' viseme' : ''}${handled ? ' handled' : ''}" data-signal="${signal}"${handled ? ` title="${t('perfectSyncSuppressed')}"` : ''}>
      <div class="mapping-head"><label class="check"><input type="checkbox" data-map-field="enabled" ${rule.enabled ? 'checked' : ''} /> ${t(signalLabels[signal])}</label>
      ${showTarget ? `<select data-map-field="target" title="${t('mappingTarget')}${missing ? ` · ${t('mappingMissingTarget')}` : ''}" class="${missing ? 'missing' : ''}">${targetOptions(rule.target)}</select>` : '<span></span>'}</div>
      <div class="mapping-meter" title="${t('mappingMeterHint')}"><span class="mapping-signal"></span><span class="mapping-output"></span>${mouthSwitch ? '' : `<i style="left:${Math.round(rule.threshold * 100)}%"></i>`}</div>
      ${mouthSwitch ? '' : `<div class="mapping-sliders"><label>${t('mappingSensitivity')} <input type="range" data-map-field="sensitivity" min="0" max="3" step="0.05" value="${rule.sensitivity}" /><output>${rule.sensitivity.toFixed(2)}</output></label>
      <label>${t('mappingThreshold')} <input type="range" data-map-field="threshold" min="0" max="0.9" step="0.01" value="${rule.threshold}" /><output>${rule.threshold.toFixed(2)}</output></label></div>`}
    </div>`;
  };

  const render = () => {
    // Keep the groups the user opened or closed across a rebuild.
    const openGroups = new Map([...container.querySelectorAll<HTMLDetailsElement>('details[data-mapping-group]')].map((group) => [group.dataset.mappingGroup, group.open]));
    const isOpen = (id: string) => openGroups.get(id) ?? (id !== 'eyes' && id !== 'cheeksTongue');
    const neutralCount = Object.keys(mapping.neutral).length;
    suppressedSignals(perfectSync.mode, detection.groups, suppressed);
    container.innerHTML = `
      ${perfectSyncSection()}
      <p class="hint">${t('mappingHint')}</p>
      ${suppressed.size ? `<p class="hint mapping-handled-hint">${t('perfectSyncHandledHint')}</p>` : ''}
      <div class="mapping-neutral"><div><strong>${t('mappingNeutral')}</strong><small>${capturing ? t('mappingNeutralCapturing') : neutralCount ? `${t('mappingNeutralCaptured')} · ${neutralCount}` : t('mappingNeutralNone')}</small></div>
        <button class="secondary" data-map-action="capture" ${capturing ? 'disabled' : ''}>${t('mappingNeutralCapture')}</button><button class="secondary" data-map-action="clear" ${neutralCount && !capturing ? '' : 'disabled'}>${t('mappingNeutralClear')}</button></div>
      <p class="hint">${t('mappingNeutralHint')}</p>
      <label class="check"><input type="checkbox" data-map-global="conflicts" ${mapping.conflicts ? 'checked' : ''} /> ${t('mappingConflicts')}</label>
      <label>${t('mappingSmoothing')} <input type="range" data-map-global="smoothing" min="0" max="0.95" step="0.01" value="${mapping.smoothing}" /><output>${mapping.smoothing.toFixed(2)}</output></label>
      ${MAPPING_GROUPS.map((group) => `<details class="mapping-group" data-mapping-group="${group.id}" ${isOpen(group.id) ? 'open' : ''}><summary>${t(groupLabels[group.id])}</summary>
        ${group.id === 'mouth' ? `<label>${t('mappingMouthMode')} <select data-map-global="mouthMode"><option value="visemes" ${mapping.mouthMode === 'visemes' ? 'selected' : ''}>${t('mappingModeVisemes')}</option><option value="single" ${mapping.mouthMode === 'single' ? 'selected' : ''}>${t('mappingModeSingle')}</option></select></label>
          <label class="check"><input type="checkbox" data-map-global="micVisemes" ${mapping.micVisemes ? 'checked' : ''} ${mapping.mouthMode === 'single' ? 'disabled' : ''} /> ${t('mappingMicVisemes')}</label>
          <p class="hint">${t('mappingMicHint')}</p>` : ''}
        ${group.id === 'eyes' ? `<p class="hint">${t('mappingGazeHint')}</p>` : ''}
        ${group.id === 'cheeksTongue' ? `<p class="hint">${t('tongueMappingHint')}</p>` : ''}
        ${group.signals.filter((signal) => mapping.mouthMode === 'visemes' || !visemeRows.has(signal)).map((signal) => row(signal, mapping.rules[signal])).join('')}
      </details>`).join('')}`;
  };

  container.addEventListener('input', (event) => {
    const input = event.target as HTMLInputElement;
    const output = input.nextElementSibling;
    if (input.type === 'range' && output instanceof HTMLOutputElement) output.value = Number(input.value).toFixed(2);
    const shapeIndex = Number(input.closest<HTMLElement>('[data-ps-shape]')?.dataset.psShape ?? NaN);
    const shapeField = input.dataset.psField;
    if (Number.isInteger(shapeIndex) && detection.shapes[shapeIndex] && (shapeField === 'gain' || shapeField === 'threshold' || shapeField === 'curve')) {
      editShape(shapeIndex, { [shapeField]: Number(input.value) });
      commitPerfectSync();
      return;
    }
    if (input.dataset.ps === 'smoothing') { perfectSync.smoothing = Number(input.value); commitPerfectSync(); return; }
    if (input.dataset.ps === 'strength') { perfectSync.strength = Number(input.value); commitPerfectSync(); return; }
    if (input.dataset.ps === 'tongueSensitivity') { perfectSync.tongue.sensitivity = Number(input.value); commitPerfectSync(); return; }
    if (input.dataset.ps === 'tongueLipDamping') { perfectSync.tongue.lipDamping = Number(input.value); commitPerfectSync(); return; }
    if (input.dataset.ps === 'cheekSensitivity') { perfectSync.cheeks.sensitivity = Number(input.value); commitPerfectSync(); return; }
    const signal = input.closest<HTMLElement>('[data-signal]')?.dataset.signal as MappingSignal | undefined;
    const field = input.dataset.mapField as keyof MappingRule | undefined;
    if (signal && (field === 'sensitivity' || field === 'threshold')) {
      mapping.rules[signal][field] = Number(input.value);
      if (field === 'threshold') {
        const mark = input.closest('.mapping-row')?.querySelector<HTMLElement>('.mapping-meter i');
        if (mark) mark.style.left = `${Math.round(Number(input.value) * 100)}%`;
      }
      commit();
    } else if (input.dataset.mapGlobal === 'smoothing') {
      mapping.smoothing = Number(input.value);
      commit();
    }
  });
  container.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement | HTMLSelectElement;
    const signal = input.closest<HTMLElement>('[data-signal]')?.dataset.signal as MappingSignal | undefined;
    const field = input.dataset.mapField;
    const shapeIndex = Number(input.closest<HTMLElement>('[data-ps-shape]')?.dataset.psShape ?? NaN);
    if (Number.isInteger(shapeIndex) && detection.shapes[shapeIndex] && input.dataset.psField === 'enabled') {
      editShape(shapeIndex, { enabled: (input as HTMLInputElement).checked });
      input.closest('.ps-row')?.classList.toggle('off', !(input as HTMLInputElement).checked);
      commitPerfectSync();
      return;
    }
    if (input.dataset.ps === 'steady') { perfectSync.steady = (input as HTMLInputElement).checked; commitPerfectSync(); return; }
    if (input.dataset.ps === 'mode') {
      perfectSync.mode = input.value === 'perfectSync' || input.value === 'hybrid' ? input.value : 'expressions';
      commitPerfectSync();
      render();
      return;
    }
    if (signal && field === 'enabled') {
      mapping.rules[signal].enabled = (input as HTMLInputElement).checked;
      input.closest('.mapping-row')?.classList.toggle('off', !mapping.rules[signal].enabled);
      commit();
    } else if (signal && field === 'target') {
      mapping.rules[signal].target = input.value;
      commit();
    } else if (input.dataset.mapGlobal === 'conflicts' || input.dataset.mapGlobal === 'micVisemes') {
      mapping[input.dataset.mapGlobal as 'conflicts' | 'micVisemes'] = (input as HTMLInputElement).checked;
      commit();
    } else if (input.dataset.mapGlobal === 'mouthMode') {
      mapping.mouthMode = input.value === 'single' ? 'single' : 'visemes';
      commit();
      render();
    }
  });
  container.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-map-action], [data-ps-action]');
    const action = button?.dataset.mapAction;
    if (action === 'capture') onCaptureNeutral();
    else if (action === 'clear') { mapping.neutral = {}; commit(); render(); }
    const psAction = button?.dataset.psAction;
    if (!button || !psAction) return;
    const shapeIndex = Number(button.closest<HTMLElement>('[data-ps-shape]')?.dataset.psShape ?? NaN);
    if (psAction === 'use') { perfectSync.mode = button.dataset.psMode === 'perfectSync' ? 'perfectSync' : 'hybrid'; commitPerfectSync(); render(); }
    else if (psAction === 'dismiss') { perfectSync.suggestionDismissed = true; commitPerfectSync(); render(); }
    else if (psAction === 'select') { selectedShape = selectedShape === shapeIndex ? -1 : shapeIndex; render(); }
    else if (psAction === 'reset' && detection.shapes[shapeIndex]) { delete perfectSync.shapes[detection.shapes[shapeIndex].morph]; commitPerfectSync(); render(); }
    else if (psAction === 'tongue-in' || psAction === 'tongue-out') perfectSyncEvents.onTongueCapture(psAction === 'tongue-in' ? 'in' : 'out');
    else if (psAction === 'cheek-relaxed' || psAction === 'cheek-puffed') perfectSyncEvents.onCheekCapture(psAction === 'cheek-relaxed' ? 'relaxed' : 'puffed');
  });

  render();
  return {
    render,
    setExpressions(next) { expressions = next; render(); },
    setMapping(next) { mapping = structuredClone(next); render(); },
    setLevels(signals, outputs) {
      if (container.offsetParent === null) return;
      for (const rowElement of container.querySelectorAll<HTMLElement>('.mapping-row')) {
        const signal = rowElement.dataset.signal as MappingSignal;
        const signalBar = rowElement.querySelector<HTMLElement>('.mapping-signal');
        const outputBar = rowElement.querySelector<HTMLElement>('.mapping-output');
        if (signalBar) signalBar.style.width = `${Math.round(Math.min(1, signals[signal] ?? 0) * 100)}%`;
        if (outputBar) outputBar.style.width = `${Math.round(Math.min(1, mapping.rules[signal].enabled ? outputs[signal] ?? 0 : 0) * 100)}%`;
      }
    },
    setNeutralCapturing(next) { capturing = next; render(); },
    setPerfectSync(next) { perfectSync = structuredClone(next); render(); },
    setDetection(next) { detection = next; selectedShape = -1; render(); },
    setDirectLevels(levels, outputs) {
      if (container.offsetParent === null || perfectSync.mode === 'expressions') return;
      for (const rowElement of container.querySelectorAll<HTMLElement>('.ps-row')) {
        const index = Number(rowElement.dataset.psShape);
        const level = rowElement.querySelector<HTMLElement>('.ps-level');
        const output = rowElement.querySelector<HTMLElement>('.ps-output');
        if (level) level.style.width = `${Math.round(Math.min(1, levels[index] ?? 0) * 100)}%`;
        if (output) output.style.width = `${Math.round(Math.min(1, outputs[index] ?? 0) * 100)}%`;
      }
    },
    setTongueCapturing(kind) { tongueCapturing = kind; render(); },
    setCheekCapturing(kind) { cheekCapturing = kind; render(); }
  };
}

function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
