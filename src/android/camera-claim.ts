/**
 * A phone has one camera user at a time. Before a page of the mobile layer opens the
 * camera in the WebView (Use as PC camera), it announces it; whoever holds the camera
 * natively (native tracking: Camera2 in the app) lets go and adds the promise of that
 * release to `waitFor`.
 */
export const CAMERA_CLAIM_EVENT = 'vtuber-lithing-camera-claim';

export interface CameraClaim {
  waitFor: Promise<unknown>[];
}

/** Announces that the WebView is about to open the camera and waits (up to 3 s) until it is free. */
export async function claimCamera(): Promise<void> {
  const detail: CameraClaim = { waitFor: [] };
  document.dispatchEvent(new CustomEvent<CameraClaim>(CAMERA_CLAIM_EVENT, { detail }));
  if (!detail.waitFor.length) return;
  const timeout = new Promise((resolve) => window.setTimeout(resolve, 3000));
  await Promise.race([Promise.allSettled(detail.waitFor), timeout]);
}
