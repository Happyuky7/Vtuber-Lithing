import type { Translate, TranslationKey } from '../locales';
import { isMobileDevice } from '../android/platform';
import { GAZE_STEPS, GazeCalibrationCapture, type GazeCalibration, type GazeStep } from './gaze';

/**
 * The guided pupil calibration: one step at a time, each started by the user.
 *
 * The first version ran its five steps on a timer, which left no time to read
 * what to do (least of all in the middle of a stream). Here every step waits:
 * the dialog shows where to look, the user presses Capture (or Space) once
 * they are looking there, a three second count takes the samples, and a step
 * that did not come out is asked for again on the spot instead of failing the
 * whole calibration at the end.
 */

const STEP_HINTS: Record<GazeStep, TranslationKey> = { center: 'gazeStepCenterHint', left: 'gazeStepLeftHint', right: 'gazeStepRightHint', up: 'gazeStepUpHint', down: 'gazeStepDownHint' };
const ISSUE_TEXT: Record<'few' | 'still' | 'side', TranslationKey> = { few: 'gazeWizardNoFace', still: 'gazeWizardStill', side: 'gazeWizardSameSide' };

/** A moment for the eyes to settle after the key press, then the samples (milliseconds). */
const SETTLE = 900;
const SAMPLE = 2100;

export interface GazeWizardOptions {
  t: Translate;
  /** The tracker's raw gaze of the last face frame; `frame` only advances while a face is seen. */
  gaze(): { frame: number; x: number; y: number } | undefined;
  /** Glasses mode is on: the dialog adds what helps with reflections. */
  glasses: boolean;
  tone(frequency: number): void;
  /** Aborted when the tracking screen is left: the dialog closes as if cancelled. */
  signal?: AbortSignal;
}

/** Resolves with the calibration, or undefined when the user cancelled. */
export function runGazeWizard(options: GazeWizardOptions): Promise<GazeCalibration | undefined> {
  const { t } = options;
  return new Promise((resolve) => {
    const modal = document.createElement('section');
    modal.className = 'notice-modal gaze-wizard';
    modal.innerHTML = `
      <div class="notice-dialog" role="dialog" aria-modal="true">
        <h1>${t('gazeCalibrate')} · <span class="gaze-wizard-step"></span></h1>
        <div class="gaze-wizard-screen" aria-hidden="true"><i></i></div>
        <p class="gaze-wizard-hint"></p>
        <p class="gaze-wizard-tip">${t(isMobileDevice() ? 'gazeWizardTipMobile' : 'gazeWizardTip')}${options.glasses ? ` ${t('gazeWizardGlasses')}` : ''}</p>
        <p class="gaze-wizard-face" role="status" aria-live="polite"></p>
        <p class="gaze-wizard-issue" role="alert"></p>
        <div class="update-actions">
          <button type="button" class="primary gaze-wizard-capture"></button>
          <button type="button" class="secondary gaze-wizard-redo">${t('gazeWizardRedo')}</button>
          <button type="button" class="secondary gaze-wizard-cancel">${t('cancel')}</button>
        </div>
      </div>`;
    document.body.append(modal);
    const $ = <T extends HTMLElement = HTMLElement>(selector: string) => modal.querySelector<T>(selector)!;
    const stepText = $('.gaze-wizard-step');
    const screen = $('.gaze-wizard-screen');
    const hint = $('.gaze-wizard-hint');
    const face = $('.gaze-wizard-face');
    const issue = $('.gaze-wizard-issue');
    const captureButton = $<HTMLButtonElement>('.gaze-wizard-capture');
    const redo = $<HTMLButtonElement>('.gaze-wizard-redo');

    const capture = new GazeCalibrationCapture();
    let step = 0;
    /** When the running capture started, or undefined while waiting for the user. */
    let started: number | undefined;
    let lastFrame = options.gaze()?.frame ?? -1;
    let lastSeen = 0;

    const show = () => {
      const current = GAZE_STEPS[step];
      stepText.textContent = t('gazeWizardStep').replace('{n}', String(step + 1)).replace('{total}', String(GAZE_STEPS.length));
      screen.dataset.step = current;
      hint.textContent = t(STEP_HINTS[current]);
      captureButton.textContent = t('gazeWizardCapture');
      captureButton.disabled = false;
      redo.hidden = step === 0;
      redo.disabled = false;
      captureButton.focus();
    };
    const finish = (result: GazeCalibration | undefined) => {
      window.clearInterval(timer);
      document.removeEventListener('keydown', onKey, true);
      options.signal?.removeEventListener('abort', onAbort);
      modal.remove();
      resolve(result);
    };
    const begin = () => {
      if (started !== undefined) return;
      capture.clear(GAZE_STEPS[step]);
      issue.textContent = '';
      started = performance.now();
      captureButton.disabled = true;
      redo.disabled = true;
      options.tone(560);
    };
    const end = () => {
      started = undefined;
      const current = GAZE_STEPS[step];
      const problem = capture.issue(current);
      if (problem) {
        capture.clear(current);
        issue.textContent = t(ISSUE_TEXT[problem]);
        options.tone(330);
        show();
        return;
      }
      if (step < GAZE_STEPS.length - 1) {
        step++;
        options.tone(660);
        show();
        return;
      }
      const result = capture.result();
      if (!result) {
        // Every step passed on its own, so this is not expected; start over rather than save nothing silently.
        for (const each of GAZE_STEPS) capture.clear(each);
        step = 0;
        issue.textContent = t('gazeCalibrationFailed');
        show();
        return;
      }
      options.tone(880);
      finish(result);
    };

    const timer = window.setInterval(() => {
      const now = performance.now();
      const gaze = options.gaze();
      const fresh = Boolean(gaze && gaze.frame !== lastFrame);
      if (gaze && fresh) { lastFrame = gaze.frame; lastSeen = now; }
      const seen = now - lastSeen < 700;
      face.textContent = t(seen ? 'gazeWizardFaceOk' : 'gazeWizardNoFace');
      face.classList.toggle('missing', !seen);
      if (started === undefined) return;
      const elapsed = now - started;
      if (gaze && fresh && elapsed >= SETTLE) capture.add(GAZE_STEPS[step], gaze.x, gaze.y);
      captureButton.textContent = t('gazeWizardCapturing').replace('{n}', String(Math.max(1, Math.ceil((SETTLE + SAMPLE - elapsed) / 1000))));
      if (elapsed >= SETTLE + SAMPLE) end();
    }, 30);

    // Keys stay in the dialog: the app's own hotkeys (calibrate, Stream mode…) must not fire under it.
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); finish(undefined); return; }
      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
        const focused = document.activeElement;
        if (focused === redo || focused === modal.querySelector('.gaze-wizard-cancel')) return;
        event.preventDefault();
        begin();
      }
    };
    document.addEventListener('keydown', onKey, true);
    captureButton.addEventListener('click', begin);
    redo.addEventListener('click', () => {
      if (started !== undefined || step === 0) return;
      step--;
      issue.textContent = '';
      show();
    });
    $('.gaze-wizard-cancel').addEventListener('click', () => finish(undefined));
    const onAbort = () => finish(undefined);
    if (options.signal?.aborted) { finish(undefined); return; }
    options.signal?.addEventListener('abort', onAbort);
    show();
  });
}
