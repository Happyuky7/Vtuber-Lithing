import { describe, expect, it } from 'vitest';
import type { HandPose } from '../src/app/face-tracker';
import { calibrateHandPosition, calibrationForMirror, HAND_REFERENCE, HandCalibrationCapture, handCalibrationFit, HandCalibrator, normalizeHandCalibration, stampHandCalibrationMirror, type HandCalibration } from '../src/app/hand-calibration';

/** A user whose pose matches the reference exactly. */
const reference: HandCalibration = { left: { x: HAND_REFERENCE.x, y: HAND_REFERENCE.y, depth: HAND_REFERENCE.depth }, right: { x: -HAND_REFERENCE.x, y: HAND_REFERENCE.y, depth: HAND_REFERENCE.depth }, capturedAt: 1 };

const position = (faceX: number, faceY: number, wristDepth: number) => {
  const out = { faceX: 0, faceY: 0, wristDepth: 0 };
  return { out, run: (fit: ReturnType<typeof handCalibrationFit>) => { calibrateHandPosition({ faceX, faceY, wristDepth }, fit, out); return out; } };
};

describe('Hand calibration: fit', () => {
  it('the reference pose is the identity', () => {
    const fit = handCalibrationFit(reference);
    expect(fit.centre).toBeCloseTo(0, 12);
    expect(fit.scale).toBeCloseTo(1, 12);
    expect(fit.depthShift).toBeCloseTo(0, 12);
    expect(fit.poseY).toBeCloseTo(HAND_REFERENCE.y, 12);
    const { run } = position(1.2, -0.5, 0.3);
    const out = run(fit);
    expect(out.faceX).toBeCloseTo(1.2, 12);
    expect(out.faceY).toBeCloseTo(-0.5, 12);
    expect(out.wristDepth).toBeCloseTo(0.3, 12);
  });

  it('the captured pose lands on the reference', () => {
    const user: HandCalibration = { left: { x: 2.2, y: 2, depth: 0.1 }, right: { x: -1.8, y: 2.4, depth: 0.3 }, capturedAt: 1 };
    const fit = handCalibrationFit(user);
    // centre 0.2, half span 2: scale 1.3; pose y 2.2; depth shift -0.15 - 0.2 = -0.35.
    expect(fit).toEqual({ centre: expect.closeTo(0.2, 12), poseY: expect.closeTo(2.2, 12), scale: expect.closeTo(1.3, 12), depthShift: expect.closeTo(-0.35, 12) });
    const left = position(user.left.x, user.left.y, user.left.depth).run(fit);
    expect(left.faceX).toBeCloseTo(HAND_REFERENCE.x, 12);
    expect(left.faceY).toBeCloseTo(HAND_REFERENCE.y - 0.2 * 1.3, 12);
    expect(left.wristDepth).toBeCloseTo(HAND_REFERENCE.depth - 0.1, 12);
    const right = position(user.right.x, user.right.y, user.right.depth).run(fit);
    expect(right.faceX).toBeCloseTo(-HAND_REFERENCE.x, 12);
  });

  it('a capture gone wrong is bounded: scale, centre and depth shift are clamped', () => {
    const narrow = handCalibrationFit({ left: { x: 0.5, y: 0, depth: 2 }, right: { x: -0.5, y: 0, depth: 2 }, capturedAt: 0 });
    expect(narrow.scale).toBe(1.7);
    expect(narrow.depthShift).toBe(-0.6);
    const wide = handCalibrationFit({ left: { x: 18, y: 0, depth: -2 }, right: { x: 4, y: 0, depth: -2 }, capturedAt: 0 });
    expect(wide.scale).toBe(0.6);
    expect(wide.centre).toBe(1.5);
    expect(wide.depthShift).toBe(0.6);
  });

  it('the calibrated depth stays in range', () => {
    const fit = { centre: 0, poseY: 0, scale: 1, depthShift: 0.6 };
    expect(position(0, 0, 1.2).run(fit).wristDepth).toBe(1.25);
    expect(position(0, 0, -2).run({ ...fit, depthShift: -0.6 }).wristDepth).toBe(-0.55);
  });
});

describe('Hand calibration: applied to the tracked hands', () => {
  const hand = (faceX: number) => ({ handedness: 'left', faceX, faceY: 1, wristDepth: 0 }) as unknown as HandPose;

  it('no calibration passes the hands through untouched', () => {
    const hands = [hand(1)];
    expect(new HandCalibrator().apply(hands, null)).toBe(hands);
  });

  it('copies the hands (the raw ones stay for the debug view) and reuses the answer for the same input', () => {
    const calibrator = new HandCalibrator();
    const calibration: HandCalibration = { left: { x: 2, y: 2, depth: 0 }, right: { x: -3, y: 2, depth: 0 }, capturedAt: 0 };
    const hands = [hand(1)];
    const out = calibrator.apply(hands, calibration);
    expect(out).not.toBe(hands);
    expect(hands[0].faceX).toBe(1);
    expect(out[0].faceX).toBeCloseTo((1 + 0.5) * (2.6 / 2.5), 12);
    expect((out[0] as unknown as { handedness: string }).handedness).toBe('left');
    expect(calibrator.apply(hands, calibration)).toBe(out);
    // A new calibration is used at once.
    const other = calibrator.apply(hands, { ...calibration, capturedAt: 1 });
    expect(other).not.toBe(out);
  });
});

describe('Hand calibration: stored values', () => {
  it('a good calibration is kept', () => {
    expect(normalizeHandCalibration(reference)).toEqual(reference);
    expect(normalizeHandCalibration({ left: reference.left, right: reference.right })?.capturedAt).toBe(0);
  });

  it('junk, out-of-range and crossed wrists are dropped', () => {
    for (const junk of [null, 1, 'x', [], {}, { left: reference.left }, { left: { x: 'a', y: 0, depth: 0 }, right: reference.right },
      { left: { x: 25, y: 0, depth: 0 }, right: reference.right }, { left: { x: 2, y: 0, depth: 3 }, right: reference.right },
      { left: reference.right, right: reference.left }, { left: { x: 0.5, y: 0, depth: 0 }, right: { x: -0.4, y: 0, depth: 0 } },
      { left: { x: NaN, y: 0, depth: 0 }, right: reference.right }]) {
      expect(normalizeHandCalibration(junk), JSON.stringify(junk)).toBeUndefined();
    }
  });
});

describe('Hand calibration: capture', () => {
  const feed = (capture: HandCalibrationCapture, count: number, left: [number, number, number], right: [number, number, number], jitter = 0) => {
    for (let i = 0; i < count; i++) {
      const wobble = jitter * ((i % 3) - 1);
      capture.add('left', left[0] + wobble, left[1] + wobble, left[2]);
      capture.add('right', right[0] + wobble, right[1] + wobble, right[2]);
    }
  };

  it('needs enough samples of both hands', () => {
    const capture = new HandCalibrationCapture();
    expect(capture.issue()).toBe('few');
    feed(capture, 5, [2.5, 2.8, 0], [-2.5, 2.8, 0]);
    expect(capture.issue()).toBe('few');
    expect(capture.result()).toBeUndefined();
  });

  it('a steady pose gives the medians', () => {
    const capture = new HandCalibrationCapture();
    feed(capture, 10, [2.5, 2.8, -0.1], [-2.4, 2.9, -0.2], 0.1);
    capture.add('left', 50, 50, 0); // one wild frame does not move the median
    capture.add('left', NaN, 0, 0); // ignored
    expect(capture.count('left')).toBe(11);
    expect(capture.issue()).toBeUndefined();
    const result = capture.result(42)!;
    expect(result.capturedAt).toBe(42);
    expect(result.left.x).toBeCloseTo(2.5, 9);
    expect(result.right).toEqual({ x: expect.closeTo(-2.4, 9), y: expect.closeTo(2.9, 9), depth: expect.closeTo(-0.2, 9) });
  });

  it('a hand that moved, or wrists not on their own sides, is refused', () => {
    const moving = new HandCalibrationCapture();
    feed(moving, 10, [2.5, 2.8, 0], [-2.5, 2.8, 0], 1.5);
    expect(moving.issue()).toBe('still');
    const crossed = new HandCalibrationCapture();
    feed(crossed, 10, [-2.5, 2.8, 0], [2.5, 2.8, 0]);
    expect(crossed.issue()).toBe('apart');
    crossed.clear();
    expect(crossed.count('left')).toBe(0);
  });
});

describe('Hand calibration: Mirror left and right', () => {
  // A user sitting off-centre: the pose's midline is 0.5 eye-widths to the avatar's left.
  const mirroredCapture: HandCalibration = { left: { x: 3, y: 2.5, depth: -0.1 }, right: { x: -2, y: 3.1, depth: -0.3 }, capturedAt: 7, mirrored: true };
  /** The same physical wrist as the tracker reports it with the other mirror setting: other side, x negated. */
  const flip = (pose: { faceX: number; faceY: number; wristDepth: number }) => ({ faceX: -pose.faceX, faceY: pose.faceY, wristDepth: pose.wristDepth });

  it('the other setting swaps the sides and negates x; same setting or unknown setting changes nothing', () => {
    const plain = calibrationForMirror(mirroredCapture, false);
    expect(plain).toEqual({ left: { x: 2, y: 3.1, depth: -0.3 }, right: { x: -3, y: 2.5, depth: -0.1 }, capturedAt: 7, mirrored: false });
    expect(calibrationForMirror(mirroredCapture, true)).toBe(mirroredCapture);
    const legacy = { ...mirroredCapture, mirrored: undefined };
    expect(calibrationForMirror(legacy, false)).toBe(legacy);
    // Converted back and forth: the same calibration.
    expect(calibrationForMirror(plain, true)).toEqual(mirroredCapture);
    // Still a valid pose (left towards +x).
    expect(normalizeHandCalibration(plain)).toEqual(plain);
  });

  it('a wrist lands on the same avatar spot whichever setting is on (the centre offset no longer flips)', () => {
    const wrist = { faceX: 1.2, faceY: 2.9, wristDepth: 0.2 };
    const mirroredOut = { faceX: 0, faceY: 0, wristDepth: 0 };
    calibrateHandPosition(wrist, handCalibrationFit(calibrationForMirror(mirroredCapture, true)), mirroredOut);
    const plainOut = { faceX: 0, faceY: 0, wristDepth: 0 };
    calibrateHandPosition(flip(wrist), handCalibrationFit(calibrationForMirror(mirroredCapture, false)), plainOut);
    expect(plainOut.faceX).toBeCloseTo(-mirroredOut.faceX, 12);
    expect(plainOut.faceY).toBeCloseTo(mirroredOut.faceY, 12);
    expect(plainOut.wristDepth).toBeCloseTo(mirroredOut.wristDepth, 12);
  });

  it('the calibrator follows the setting it is given', () => {
    const calibrator = new HandCalibrator();
    const hands = [{ handedness: 'left', userHand: 'left', faceX: 0.5, faceY: 2.8, wristDepth: 0 }] as unknown as HandPose[];
    const mirrored = calibrator.apply(hands, mirroredCapture, true)[0].faceX;
    const plain = calibrator.apply(hands, mirroredCapture, false)[0].faceX;
    expect(mirrored).toBeCloseTo((0.5 - 0.5) * (2.6 / 2.5), 12);
    expect(plain).toBeCloseTo((0.5 + 0.5) * (2.6 / 2.5), 12);
  });

  it('stored calibrations keep their setting; older ones load without it and are stamped when the setting changes', () => {
    expect(normalizeHandCalibration(mirroredCapture)?.mirrored).toBe(true);
    expect(normalizeHandCalibration({ ...mirroredCapture, mirrored: 'yes' })).not.toHaveProperty('mirrored');
    const legacy = normalizeHandCalibration({ left: mirroredCapture.left, right: mirroredCapture.right, capturedAt: 3 })!;
    expect(legacy.mirrored).toBeUndefined();
    expect(stampHandCalibrationMirror(legacy, true)).toEqual({ ...legacy, mirrored: true });
    expect(stampHandCalibrationMirror(mirroredCapture, false)).toBe(mirroredCapture);
    expect(stampHandCalibrationMirror(null, false)).toBeNull();
  });
});
