import { reducedMotion } from '../app/accessibility';

/**
 * A short vibration on the actions that matter (Settings → Accessibility → Vibrate
 * on key actions): tracking, recording, saving and switching profile. Nothing on
 * ordinary taps, nothing when the switch is off or motion is reduced, and nothing
 * where the web view has no vibrator (navigator.vibrate is a no-op or missing).
 */
export type HapticKind = 'tap' | 'confirm' | 'start' | 'stop';

const patterns: Record<HapticKind, number | number[]> = {
  tap: 8,
  confirm: 14,
  start: [10, 40, 18],
  stop: 22
};

export function haptic(kind: HapticKind): void {
  if (document.documentElement.hasAttribute('data-haptics-off') || reducedMotion()) return;
  try { navigator.vibrate?.(patterns[kind]); } catch { /* not allowed here */ }
}

/** The editor's key actions, found by the controls the user taps; returns the remover. */
export function installHaptics(): () => void {
  const onClick = (event: Event) => {
    const target = event.target instanceof Element ? event.target : undefined;
    if (!target) return;
    const control = target.closest<HTMLElement>('#start-camera, .m-scene-record, .m-record-now, #save-profile, #hud-save, [data-profile-id], #select-avatar-preview, #stream-mode, .m-phone-cam-connect, .m-menu-item[data-action="save"]');
    if (!control || (control as HTMLButtonElement).disabled) return;
    if (control.matches('#save-profile, #hud-save, .m-menu-item[data-action="save"]')) haptic('confirm');
    else if (control.matches('[data-profile-id], #select-avatar-preview')) haptic('tap');
    else {
      // Start/stop buttons: the state before the click tells which way it goes.
      const running = control.classList.contains('m-recording') || control.classList.contains('m-phone-cam-stop') || control.classList.contains('active') || document.body.classList.contains('stream-mode') && control.id === 'stream-mode';
      haptic(running ? 'stop' : 'start');
    }
  };
  const onChange = (event: Event) => {
    if (event.target instanceof HTMLSelectElement && event.target.closest('#calibration-profiles')) haptic('tap');
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
  return () => { document.removeEventListener('click', onClick, true); document.removeEventListener('change', onChange, true); };
}
