import type { AppState, HostEventMap } from '../sdk/types';

/**
 * The event bus shared by the application and every extension, and the bits of
 * application state extensions may observe. Mode changes are announced here so
 * no extension has to read body classes.
 */
export const hostBus = new EventTarget();

type MutableState = { -readonly [K in keyof AppState]: AppState[K] };
const state: MutableState = { platform: 'desktop', streamMode: false, sceneMode: false, recording: false, suspended: false };

const stateEvents: Partial<Record<keyof AppState, keyof HostEventMap>> = {
  streamMode: 'stream-mode',
  sceneMode: 'scene-mode',
  recording: 'recording'
};

export function emitHostEvent<K extends keyof HostEventMap>(name: K, detail: HostEventMap[K]): void {
  hostBus.dispatchEvent(new CustomEvent(name, { detail }));
}

export function appState(): AppState {
  return { ...state };
}

/** Updates the state and announces every mode that actually changed. */
export function setAppState(patch: Partial<AppState>): void {
  for (const key of Object.keys(patch) as Array<keyof AppState>) {
    const value = patch[key];
    if (value === undefined || state[key] === value) continue;
    (state as Record<string, unknown>)[key] = value;
    const event = stateEvents[key];
    if (event) emitHostEvent(event, { active: Boolean(value) } as never);
  }
}
