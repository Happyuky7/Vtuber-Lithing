import type { Translate, TranslationKey } from '../locales';
import { isMobileDevice } from '../android/platform';
import type { HandPose } from './face-tracker';
import { HandCalibrationCapture, type HandCalibration, type HandCaptureIssue } from './hand-calibration';

/**
 * Calibrate hands (experimental): one guided step, modelled on the pupil
 * calibration (gaze-wizard.ts). The dialog explains the reference pose, shows
 * whether both hands are seen, and waits: the user presses Capture (or Space)
 * once in the pose, a moment to settle, then about two and a half seconds of
 * samples. A capture that did not come out says why and can be taken again.
 */

const ISSUE_TEXT: Record<HandCaptureIssue, TranslationKey> = { few: 'handWizardNoHands', still: 'handWizardStill', apart: 'handWizardApart' };

/** A moment to settle after the key press, then the samples (milliseconds). */
const SETTLE = 1000;
const SAMPLE = 2500;

export interface HandWizardOptions {
  t: Translate;
  /** The tracker's raw hands (before any hand calibration). */
  hands(): readonly HandPose[];
  tone(frequency: number): void;
  /** Aborted when the tracking screen is left: the dialog closes as if cancelled. */
  signal?: AbortSignal;
}

/** Resolves with the calibration, or undefined when the user cancelled. */
export function runHandWizard(options: HandWizardOptions): Promise<HandCalibration | undefined> {
  const { t } = options;
  return new Promise((resolve) => {
    const modal = document.createElement('section');
    // The pupil wizard's layout and colours fit this dialog as they are.
    modal.className = 'notice-modal gaze-wizard hand-wizard';
    modal.innerHTML = `
      <div class="notice-dialog" role="dialog" aria-modal="true">
        <h1>${t('handCalibrate')}</h1>
        <p class="gaze-wizard-hint">${t('handWizardPose')}</p>
        <p class="gaze-wizard-tip">${t(isMobileDevice() ? 'handWizardTipMobile' : 'handWizardTip')}</p>
        <p class="gaze-wizard-face" role="status" aria-live="polite"></p>
        <p class="gaze-wizard-issue" role="alert"></p>
        <div class="update-actions">
          <button type="button" class="primary hand-wizard-capture"></button>
          <button type="button" class="secondary hand-wizard-cancel">${t('cancel')}</button>
        </div>
      </div>`;
    document.body.append(modal);
    const $ = <T extends HTMLElement = HTMLElement>(selector: string) => modal.querySelector<T>(selector)!;
    const seenText = $('.gaze-wizard-face');
    const issue = $('.gaze-wizard-issue');
    const captureButton = $<HTMLButtonElement>('.hand-wizard-capture');

    const capture = new HandCalibrationCapture();
    /** When the running capture started, or undefined while waiting for the user. */
    let started: number | undefined;
    const last = { left: { x: NaN, y: NaN, at: 0 }, right: { x: NaN, y: NaN, at: 0 } };

    const ready = () => {
      captureButton.textContent = t('handWizardCapture');
      captureButton.disabled = false;
      captureButton.focus();
    };
    const finish = (result: HandCalibration | undefined) => {
      window.clearInterval(timer);
      document.removeEventListener('keydown', onKey, true);
      options.signal?.removeEventListener('abort', onAbort);
      modal.remove();
      resolve(result);
    };
    const begin = () => {
      if (started !== undefined) return;
      capture.clear();
      issue.textContent = '';
      started = performance.now();
      captureButton.disabled = true;
      options.tone(560);
    };
    const end = () => {
      started = undefined;
      const problem = capture.issue();
      const result = problem ? undefined : capture.result();
      if (!result) {
        capture.clear();
        issue.textContent = t(ISSUE_TEXT[problem ?? 'apart']);
        options.tone(330);
        ready();
        return;
      }
      options.tone(880);
      finish(result);
    };

    const timer = window.setInterval(() => {
      const now = performance.now();
      const sampling = started !== undefined && now - started >= SETTLE;
      for (const hand of options.hands()) {
        const side = hand.handedness;
        const previous = last[side];
        // The trackers keep a hand between detections: only a changed wrist is a new sample.
        if (hand.faceX === previous.x && hand.faceY === previous.y) continue;
        previous.x = hand.faceX;
        previous.y = hand.faceY;
        previous.at = now;
        if (sampling) capture.add(side, hand.faceX, hand.faceY, hand.wristDepth);
      }
      const seen = (['left', 'right'] as const).filter((side) => now - last[side].at < 700).length;
      seenText.textContent = t(seen === 2 ? 'handWizardBothSeen' : seen === 1 ? 'handWizardOneSeen' : 'handWizardNoneSeen');
      seenText.classList.toggle('missing', seen < 2);
      if (started === undefined) return;
      const elapsed = now - started;
      captureButton.textContent = t('handWizardCapturing').replace('{n}', String(Math.max(1, Math.ceil((SETTLE + SAMPLE - elapsed) / 1000))));
      if (elapsed >= SETTLE + SAMPLE) end();
    }, 30);

    // Keys stay in the dialog: the app's own hotkeys must not fire under it.
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); finish(undefined); return; }
      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
        if (document.activeElement === modal.querySelector('.hand-wizard-cancel')) return;
        event.preventDefault();
        begin();
      }
    };
    document.addEventListener('keydown', onKey, true);
    captureButton.addEventListener('click', begin);
    $('.hand-wizard-cancel').addEventListener('click', () => finish(undefined));
    const onAbort = () => finish(undefined);
    if (options.signal?.aborted) { finish(undefined); return; }
    options.signal?.addEventListener('abort', onAbort);
    ready();
  });
}
