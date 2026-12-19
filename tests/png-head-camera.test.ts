import { describe, expect, it } from 'vitest';
import { pngHeadCameraStep, type PngHeadCameraState } from '../src/app/png-head-camera';

const base: PngHeadCameraState = { wanted: true, opening: false, lightSession: true, trackingActive: true, cameraFree: true, resume: false };
const step = (patch: Partial<PngHeadCameraState>) => pngHeadCameraStep({ ...base, ...patch });

describe('Follow the head: light camera session', () => {
  it('a running light session is left alone', () => {
    expect(step({})).toEqual({ dropSession: false, open: false, resume: false });
  });

  it('stopped by another path (phone link, PC camera page): forgotten and reopened when the camera is free', () => {
    expect(step({ trackingActive: false })).toEqual({ dropSession: true, open: true, resume: false });
  });

  it('stopped while the camera is busy: forgotten, reopened on a later check once free', () => {
    const first = step({ trackingActive: false, cameraFree: false });
    expect(first).toEqual({ dropSession: true, open: false, resume: true });
    const later = step({ lightSession: false, trackingActive: false, cameraFree: true, resume: first.resume });
    expect(later).toEqual({ dropSession: false, open: true, resume: false });
  });

  it('a full session (the user camera, the phone stream) took over: back to the light one when it ends', () => {
    const during = step({ lightSession: false, trackingActive: true });
    expect(during).toEqual({ dropSession: false, open: false, resume: true });
    expect(step({ lightSession: false, trackingActive: false, resume: during.resume })).toEqual({ dropSession: false, open: true, resume: false });
  });

  it('a light session that failed to open is not retried in a loop', () => {
    expect(step({ lightSession: false, trackingActive: false, resume: false })).toEqual({ dropSession: false, open: false, resume: false });
  });

  it('nothing happens while it is opening', () => {
    expect(step({ opening: true, trackingActive: false })).toEqual({ dropSession: false, open: false, resume: false });
  });

  it('with the option off nothing reopens, a dead session is still forgotten', () => {
    expect(step({ wanted: false, trackingActive: false, resume: true })).toEqual({ dropSession: true, open: false, resume: false });
    expect(step({ wanted: false, lightSession: false, trackingActive: false, resume: true })).toEqual({ dropSession: false, open: false, resume: false });
  });
});
