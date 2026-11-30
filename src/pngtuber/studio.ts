import type { Translate, TranslationKey } from '../locales';
import { loadSpriteImages, resolveSprite, spriteSlots, type SpriteImages, type SpritePaths, type SpriteSlot } from './sprite-set';
import type { PngTuberOptions } from './pngtuber-stage';

/**
 * Step-by-step creation flow in its own section.
 *
 * One image per step rather than four slots at once: each frame gets a large
 * preview and its own explanation, which is what makes the mouth/eyes crossing
 * obvious. Only the idle frame is required, so every other step can be skipped
 * and falls back to it.
 */

interface SlotCopy {
  name: TranslationKey;
  hint: TranslationKey;
  required: boolean;
}

const slotCopy: Record<SpriteSlot, SlotCopy> = {
  idle: { name: 'pngSlotIdle', hint: 'pngSlotIdleHint', required: true },
  talk: { name: 'pngSlotTalk', hint: 'pngSlotTalkHint', required: false },
  blink: { name: 'pngSlotBlink', hint: 'pngSlotBlinkHint', required: false },
  talkBlink: { name: 'pngSlotTalkBlink', hint: 'pngSlotTalkBlinkHint', required: false }
};

export interface StudioResult {
  name: string;
  paths: SpritePaths;
  options: PngTuberOptions;
}

export interface StudioInput {
  root: HTMLElement;
  t: Translate;
  name: string;
  paths: SpritePaths;
  options: PngTuberOptions;
  toUrl: (path: string) => Promise<string>;
  pickImage: () => Promise<string | undefined>;
}

const TUNE_STEP = spriteSlots.length;
const STEP_COUNT = spriteSlots.length + 1;

export function openPngTuberStudio(input: StudioInput): Promise<StudioResult | undefined> {
  const { t } = input;
  const paths: SpritePaths = { ...input.paths };
  const options: PngTuberOptions = { ...input.options };
  let name = input.name;

  return new Promise((resolve) => {
    const section = document.createElement('section');
    section.className = 'png-studio';
    section.innerHTML = `
      <div class="png-studio-shell">
        <header class="png-studio-bar">
          <button type="button" class="png-close" aria-label="${t('close')}" title="${t('close')}">‹</button>
          <span class="brand-dot"></span>
          <div>
            <strong>${t('pngStudioTitle')}</strong>
            <small class="png-step-count"></small>
          </div>
        </header>

        <div class="png-progress">${'<span></span>'.repeat(STEP_COUNT)}</div>

        <div class="png-step png-step-slot">
          <h1 class="png-slot-name"></h1>
          <p class="png-slot-hint"></p>
          <span class="png-badge"></span>
          <div class="png-canvas"><span class="png-empty">+</span></div>
          <div class="png-step-actions">
            <button type="button" class="primary png-pick"></button>
            <button type="button" class="secondary png-remove">${t('pngRemove')}</button>
          </div>
        </div>

        <div class="png-step png-step-tune" hidden>
          <h1>${t('pngStepTune')}</h1>
          <p>${t('pngStepTuneHint')}</p>
          <div class="png-live"><canvas class="png-live-canvas"></canvas><small>${t('pngLivePreview')}</small></div>
          <div class="png-summary"></div>
          <div class="png-tune-card">
            <label class="png-name-row"><span>${t('pngName')}</span>
              <input class="png-name" type="text" maxlength="48" spellcheck="false" />
            </label>
          </div>
          <p class="png-note">${t('pngMicNote')}</p>
        </div>

        <footer class="png-studio-footer">
          <button type="button" class="png-prev">${t('previous')}</button>
          <button type="button" class="png-skip">${t('pngSkip')}</button>
          <button type="button" class="primary png-next">${t('next')}</button>
        </footer>
      </div>`;
    input.root.append(section);

    const $ = <T extends HTMLElement>(selector: string) => section.querySelector<T>(selector)!;
    const slotStep = $('.png-step-slot');
    const tuneStep = $('.png-step-tune');
    const stepCount = $('.png-step-count');
    const slotName = $('.png-slot-name');
    const hint = $('.png-slot-hint');
    const badge = $('.png-badge');
    const canvas = $('.png-canvas');
    const pick = $<HTMLButtonElement>('.png-pick');
    const remove = $<HTMLButtonElement>('.png-remove');
    const prev = $<HTMLButtonElement>('.png-prev');
    const skip = $<HTMLButtonElement>('.png-skip');
    const next = $<HTMLButtonElement>('.png-next');
    const summary = $('.png-summary');
    const nameInput = $<HTMLInputElement>('.png-name');

    // The set can only really be judged in motion, and asking for a microphone
    // mid-wizard would be worse, so the voice is simulated here.
    const liveCanvas = $<HTMLCanvasElement>('.png-live-canvas');
    let liveImages: SpriteImages = {};
    let liveFrame = 0;
    let blinkUntil = 0;
    let nextBlink = 1.2;
    let elapsed = 0;

    const drawLive = (timestamp: number) => {
      liveFrame = requestAnimationFrame(drawLive);
      const context = liveCanvas.getContext('2d');
      if (!context) return;
      const seconds = timestamp / 1000;
      const delta = elapsed ? Math.min(0.05, seconds - elapsed) : 0;
      elapsed = seconds;

      // Two seconds of speech, one of silence, so both mouths get shown.
      const cycle = seconds % 3;
      const talking = cycle < 2 && Math.sin(seconds * 11) > -0.35;
      nextBlink -= delta;
      if (nextBlink <= 0) { blinkUntil = seconds + 0.12; nextBlink = options.blinkEvery * (0.6 + Math.random() * 0.8); }
      const blinking = options.autoBlink && seconds < blinkUntil;

      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = liveCanvas.clientWidth;
      const height = liveCanvas.clientHeight;
      if (liveCanvas.width !== Math.round(width * ratio)) {
        liveCanvas.width = Math.round(width * ratio);
        liveCanvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const sprite = resolveSprite(liveImages, talking, blinking);
      if (!sprite) return;
      const lift = talking ? 3 : 0;
      const fit = Math.min(width / sprite.naturalWidth, height / sprite.naturalHeight) * 0.92;
      const drawWidth = sprite.naturalWidth * fit;
      const drawHeight = sprite.naturalHeight * fit;
      context.drawImage(sprite, (width - drawWidth) / 2, (height - drawHeight) / 2 - lift, drawWidth, drawHeight);
    };

    const startLive = async () => {
      liveImages = await loadSpriteImages(paths, input.toUrl);
      if (!liveFrame) liveFrame = requestAnimationFrame(drawLive);
    };

    const stopLive = () => {
      if (liveFrame) cancelAnimationFrame(liveFrame);
      liveFrame = 0;
    };

    let step = 0;

    const preview = async (target: HTMLElement, path: string | undefined, fallback: string) => {
      if (!path) { target.innerHTML = `<span class="png-empty">${fallback}</span>`; return; }
      const image = document.createElement('img');
      image.alt = '';
      // A path that resolves but will not decode would otherwise leave a blank
      // box with nothing to explain it.
      image.addEventListener('error', () => { target.innerHTML = '<span class="png-empty">!</span>'; });
      try { image.src = await input.toUrl(path); }
      catch { target.innerHTML = `<span class="png-empty">${fallback}</span>`; return; }
      target.replaceChildren(image);
    };

    const renderSummary = () => {
      summary.replaceChildren(...spriteSlots.map((slot) => {
        const cell = document.createElement('div');
        cell.className = 'png-summary-cell';
        const box = document.createElement('span');
        box.className = 'png-summary-box';
        void preview(box, paths[slot] ?? paths.idle, '—');
        const caption = document.createElement('small');
        caption.textContent = t(slotCopy[slot].name);
        cell.append(box, caption);
        return cell;
      }));
    };

    const render = () => {
      const onTune = step === TUNE_STEP;
      slotStep.hidden = onTune;
      tuneStep.hidden = !onTune;
      stepCount.textContent = `${step + 1} / ${STEP_COUNT}`;
      section.querySelectorAll('.png-progress span').forEach((dot, index) => {
        dot.classList.toggle('active', index <= step);
      });
      // Disabled but visible on the first step was just clutter.
      prev.hidden = step === 0;

      if (onTune) {
        renderSummary();
        void startLive();
        skip.hidden = true;
        next.textContent = t('finish');
        next.disabled = !paths.idle;
        return;
      }

      stopLive();
      const slot = spriteSlots[step];
      const copy = slotCopy[slot];
      slotName.textContent = t(copy.name);
      hint.textContent = t(copy.hint);
      badge.textContent = copy.required ? t('pngRequired') : t('pngOptional');
      badge.classList.toggle('png-badge-required', copy.required);
      pick.textContent = paths[slot] ? t('pngChange') : t('pngPick');
      remove.hidden = !paths[slot];
      // The idle frame is what every other state falls back to, so it is the
      // only one that can block progress.
      skip.hidden = copy.required;
      next.textContent = t('next');
      next.disabled = copy.required && !paths[slot];
      void preview(canvas, paths[slot], '+');
    };

    nameInput.value = name;
    nameInput.placeholder = t('pngNamePlaceholder');
    nameInput.addEventListener('input', () => { name = nameInput.value; });
    render();

    pick.addEventListener('click', () => void (async () => {
      const picked = await input.pickImage();
      if (!picked) return;
      paths[spriteSlots[step]] = picked;
      render();
    })());

    remove.addEventListener('click', () => {
      delete paths[spriteSlots[step]];
      render();
    });

    const close = (result?: StudioResult) => {
      stopLive();
      section.remove();
      resolve(result);
    };

    prev.addEventListener('click', () => { step = Math.max(0, step - 1); render(); });
    skip.addEventListener('click', () => { step = Math.min(TUNE_STEP, step + 1); render(); });
    next.addEventListener('click', () => {
      if (step === TUNE_STEP) { close({ name: name.trim() || t('pngNamePlaceholder'), paths, options }); return; }
      step += 1;
      render();
    });
    $<HTMLButtonElement>('.png-close').addEventListener('click', () => close(undefined));
  });
}
