/**
 * PNGTuber → Follow the head (experimental): when its light camera session should come back.
 *
 * Other paths stop or take the camera (the phone link, Android's "Use as PC camera", a full
 * tracking start, the phone's stream ending, the native engine failing…). The light session
 * then has to be forgotten, and opened again once the camera is free, as long as the option is
 * still on. A light session that failed to open is not retried (no error every few seconds
 * without a camera): only one that something else ended or took over comes back.
 */

export interface PngHeadCameraState {
  /** Follow the head is on for the rig on screen. */
  wanted: boolean;
  /** The light session is being opened right now. */
  opening: boolean;
  /** The app thinks the light session holds the camera (`pngHeadCamera` in main.ts). */
  lightSession: boolean;
  /** A camera session (light or full) is running. */
  trackingActive: boolean;
  /** Nothing else wants the camera now (editor with the rig on screen, no phone stream, no PC-camera page). */
  cameraFree: boolean;
  /** Something else ended or took over the light session earlier: open it again when possible. */
  resume: boolean;
}

export interface PngHeadCameraStep {
  /** Forget the light session (its camera was stopped by another path). */
  dropSession: boolean;
  /** Open the light session again now. */
  open: boolean;
  /** The `resume` flag to keep. */
  resume: boolean;
}

export function pngHeadCameraStep(state: PngHeadCameraState): PngHeadCameraStep {
  if (state.opening) return { dropSession: false, open: false, resume: state.resume };
  const dropSession = state.lightSession && !state.trackingActive;
  if (!state.wanted) return { dropSession, open: false, resume: false };
  // Stopped under it, or another session (the user's camera, the phone) holds the camera: come back after.
  const resume = state.resume || dropSession || (state.trackingActive && !state.lightSession);
  const open = resume && !state.trackingActive && state.cameraFree;
  return { dropSession, open, resume: open ? false : resume };
}
