import type { Translate } from '../locales';
import type { PngTuberConfig } from './sprite-set';
import { pngVowels, type PngVowel } from './vowel-mouth';

/**
 * Panel for the vowel mouths (experimental, 1.2.0), inside the PNGTuber panel: a switch, a talking
 * frame (and an optional talking-and-blinking frame) per vowel, and two tuning sliders. Off, or
 * with no images, the rig talks with its normal talking frame exactly as before.
 */

export interface VowelPanelDeps {
  t: Translate;
  config: () => PngTuberConfig;
  /** Saves the rig; `images` when an image was added or removed and has to be (re)loaded. */
  changed: (images: boolean) => void;
  /** The switch was flipped: start or stop listening for vowels. */
  enabledChanged: (enabled: boolean) => void;
  /** Auto voice was turned on (listen again) or off. */
  autoVoiceChanged: (auto: boolean) => void;
  toUrl: (path: string) => Promise<string>;
  pickImage: () => Promise<string | undefined>;
}

export interface VowelPanel {
  /** Redraws from the config (after a rig is opened). */
  render(): void;
  /** Shows which vowel is heard, for tuning ('' when none). */
  showHeard(vowel: PngVowel | undefined): void;
  /** Shows the Auto voice's state: still listening (0..1) or the pitch it settled on (Voice slider follows). */
  showAutoVoice(state: AutoVoiceState): void;
  dispose(): void;
}

export type AutoVoiceState = { progress: number; pitch?: undefined } | { progress: 1; pitch: number };

type FrameKind = 'talk' | 'talkBlink';

/** The Auto voice line: what it is doing, in words. */
export function autoVoiceText(t: Translate, auto: boolean, state: AutoVoiceState, factor: number): string {
  if (!auto) return '';
  if (state.pitch !== undefined) return t('pngVowelVoiceAutoDone').replace('{hz}', String(Math.round(state.pitch))).replace('{factor}', factor.toFixed(2));
  return t('pngVowelVoiceAutoListening').replace('{percent}', String(Math.round(Math.min(1, Math.max(0, state.progress)) * 100)));
}

export function vowelLabels(t: Translate): Record<PngVowel, string> {
  const [a, i, u, e, o] = t('pngVowelLetters').split(/\s+/);
  return { a: a || 'A', i: i || 'I', u: u || 'U', e: e || 'E', o: o || 'O' };
}

export function mountVowelPanel(section: HTMLElement, deps: VowelPanelDeps): VowelPanel {
  const { t } = deps;
  const host = document.createElement('details');
  host.className = 'png-extra png-vowels';
  host.innerHTML = `
    <summary>${t('pngVowelsTitle')} <span class="module-badge">${t('experimentalFeature')}</span></summary>
    <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('pngVowelsHint')}</span></div>
    <label class="check"><input class="png-vowels-enable" type="checkbox" /> ${t('pngVowelsEnable')}</label>
    <p class="png-vowels-heard">${t('pngVowelHeard')}: <output>–</output></p>
    <div class="png-vowel-list"></div>
    <label>${t('pngVowelHold')} <output class="png-vowel-hold-out"></output>
      <input class="png-vowel-hold" type="range" min="0" max="0.4" step="0.01" />
    </label>
    <label>${t('pngVowelVoice')} <output class="png-vowel-voice-out"></output>
      <input class="png-vowel-voice" type="range" min="0.8" max="1.3" step="0.01" />
    </label>
    <label class="check" title="${t('pngVowelVoiceAutoHint')}"><input class="png-vowel-voice-auto" type="checkbox" /> ${t('pngVowelVoiceAuto')}</label>
    <p class="hint png-vowel-voice-auto-state"></p>`;
  // Above the hint line that closes the panel.
  const hint = section.querySelector(':scope > .hint');
  if (hint) hint.before(host); else section.append(host);

  const enable = host.querySelector<HTMLInputElement>('.png-vowels-enable')!;
  const heard = host.querySelector<HTMLOutputElement>('.png-vowels-heard output')!;
  const list = host.querySelector<HTMLElement>('.png-vowel-list')!;
  const hold = host.querySelector<HTMLInputElement>('.png-vowel-hold')!;
  const holdOut = host.querySelector<HTMLElement>('.png-vowel-hold-out')!;
  const voice = host.querySelector<HTMLInputElement>('.png-vowel-voice')!;
  const voiceOut = host.querySelector<HTMLElement>('.png-vowel-voice-out')!;
  const auto = host.querySelector<HTMLInputElement>('.png-vowel-voice-auto')!;
  const autoState = host.querySelector<HTMLElement>('.png-vowel-voice-auto-state')!;
  const labels = vowelLabels(t);
  let lastHeard: PngVowel | undefined | null = null;
  let lastAuto: AutoVoiceState = { progress: 0 };

  const thumb = (target: HTMLElement, path: string | undefined) => {
    if (!path) { target.textContent = '+'; return; }
    const image = document.createElement('img');
    image.alt = '';
    image.addEventListener('error', () => { target.textContent = '!'; });
    deps.toUrl(path).then((url) => { image.src = url; target.replaceChildren(image); }, () => { target.textContent = '!'; });
  };

  const frameCell = (vowel: PngVowel, kind: FrameKind) => {
    const path = deps.config().vowels[vowel]?.[kind];
    const caption = t(kind === 'talk' ? 'pngSlotTalk' : 'pngSlotTalkBlink');
    const cell = document.createElement('div');
    cell.className = 'png-slot';
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'png-thumb';
    pick.title = `${labels[vowel]} · ${caption} · ${t(path ? 'pngChange' : 'pngPick')}`;
    thumb(pick, path);
    pick.addEventListener('click', () => void (async () => {
      const picked = await deps.pickImage();
      if (!picked) return;
      const config = deps.config();
      config.vowels[vowel] = { ...config.vowels[vowel], [kind]: picked };
      deps.changed(true);
      renderList();
    })());
    const small = document.createElement('small');
    small.textContent = caption;
    cell.append(pick, small);
    if (path) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'png-thumb-remove';
      remove.textContent = '×';
      remove.title = t('pngRemove');
      remove.addEventListener('click', () => {
        const config = deps.config();
        const frames = { ...config.vowels[vowel] };
        delete frames[kind];
        if (frames.talk || frames.talkBlink) config.vowels[vowel] = frames;
        else delete config.vowels[vowel];
        deps.changed(true);
        renderList();
      });
      cell.append(remove);
    }
    return cell;
  };

  const renderList = () => {
    list.replaceChildren(...pngVowels.map((vowel) => {
      const row = document.createElement('div');
      row.className = 'png-vowel';
      row.dataset.vowel = vowel;
      const name = document.createElement('strong');
      name.className = 'png-vowel-name';
      name.textContent = labels[vowel];
      row.append(name, frameCell(vowel, 'talk'), frameCell(vowel, 'talkBlink'));
      return row;
    }));
  };

  const syncSliders = () => {
    const options = deps.config().options;
    enable.checked = options.vowelMouths;
    host.classList.toggle('off', !options.vowelMouths);
    hold.value = String(options.vowelHold);
    holdOut.textContent = `${Math.round(options.vowelHold * 1000)} ms`;
    voice.value = String(options.vowelVoice);
    voiceOut.textContent = `×${options.vowelVoice.toFixed(2)}`;
    auto.checked = options.vowelVoiceAuto;
    const text = autoVoiceText(t, options.vowelVoiceAuto, lastAuto, options.vowelVoice);
    autoState.textContent = text;
    autoState.hidden = !text;
  };

  enable.addEventListener('change', () => {
    deps.config().options.vowelMouths = enable.checked;
    syncSliders();
    deps.changed(false);
    deps.enabledChanged(enable.checked);
  });
  hold.addEventListener('input', () => {
    deps.config().options.vowelHold = Number(hold.value);
    syncSliders();
    deps.changed(false);
  });
  voice.addEventListener('input', () => {
    const options = deps.config().options;
    options.vowelVoice = Number(voice.value);
    // Moving the slider by hand means the person knows best: Auto stops changing it.
    const wasAuto = options.vowelVoiceAuto;
    options.vowelVoiceAuto = false;
    syncSliders();
    deps.changed(false);
    if (wasAuto) deps.autoVoiceChanged(false);
  });
  auto.addEventListener('change', () => {
    deps.config().options.vowelVoiceAuto = auto.checked;
    lastAuto = { progress: 0 };
    syncSliders();
    deps.changed(false);
    deps.autoVoiceChanged(auto.checked);
  });

  return {
    render() {
      syncSliders();
      renderList();
      this.showHeard(undefined);
    },
    showAutoVoice(state) {
      if (state.pitch === lastAuto.pitch && Math.round(state.progress * 10) === Math.round(lastAuto.progress * 10)) return;
      lastAuto = state;
      syncSliders();
    },
    showHeard(vowel) {
      if (vowel === lastHeard) return;
      lastHeard = vowel;
      heard.textContent = vowel ? labels[vowel] : '–';
      for (const row of list.querySelectorAll<HTMLElement>('.png-vowel')) row.classList.toggle('active', row.dataset.vowel === vowel);
    },
    dispose() {
      host.remove();
    }
  };
}
