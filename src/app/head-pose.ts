/**
 * The head's pose from the face mesh, before any filter: measured in the
 * face's own 2D frame and read against the forward pose of the calibration.
 * The web tracker uses it for every face; NativeHeadTurns for the landmarks the
 * native engine sends while Fast head turns is on (the engine's own copy of
 * these formulas is face_post.rs in lithing-tracking; keep them in step).
 */
type Point = { x: number; y: number };

/** The head in image units, before the baseline. */
export interface RawHeadPose { yaw: number; pitch: number; roll: number; x: number; y: number; size: number }

/** What measureHeadPose found on the way, for the readings that build on the same frame of reference. */
export interface FaceFrame {
  eyeCenter: Point;
  eyeDelta: Point;
  eyeDistance: number;
  eyeAxis: Point;
  noseOffset: Point;
  /** The yaw before its clamp. */
  yaw: number;
  pose: RawHeadPose;
}

export type HeadChannels = { headYaw: number; headPitch: number; headRoll: number; headX: number; headY: number; headZ: number };
export const HEAD_CHANNELS = ['headYaw', 'headPitch', 'headRoll', 'headX', 'headY', 'headZ'] as const;

export function measureHeadPose(points: ArrayLike<Point>): FaceFrame {
  const averagePoint = (...indices: number[]): Point => ({
    x: indices.reduce((sum, index) => sum + points[index].x, 0) / indices.length,
    y: indices.reduce((sum, index) => sum + points[index].y, 0) / indices.length
  });
  const leftEye = averagePoint(33, 133, 159, 145);
  const rightEye = averagePoint(263, 362, 386, 374);
  const nose = averagePoint(1, 4, 5, 195);
  const eyeCenter = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
  const eyeDelta = { x: rightEye.x - leftEye.x, y: rightEye.y - leftEye.y };
  const eyeDistance = Math.max(0.001, Math.hypot(eyeDelta.x, eyeDelta.y));
  const eyeAxis = { x: eyeDelta.x / eyeDistance, y: eyeDelta.y / eyeDistance };
  const faceDownAxis = { x: -eyeAxis.y, y: eyeAxis.x };
  const noseOffset = { x: nose.x - eyeCenter.x, y: nose.y - eyeCenter.y };
  const yaw = -(noseOffset.x * eyeAxis.x + noseOffset.y * eyeAxis.y) / eyeDistance * 1.3;
  return {
    eyeCenter, eyeDelta, eyeDistance, eyeAxis, noseOffset, yaw,
    pose: {
      // Measure yaw and pitch in the face's own 2D reference frame. Using the
      // screen X/Y axes made a head roll look like a large pitch movement.
      yaw: clamp(yaw, -0.7, 0.7),
      pitch: clamp(-(noseOffset.x * faceDownAxis.x + noseOffset.y * faceDownAxis.y) / eyeDistance * 1.1, -0.5, 0.5),
      roll: Math.atan2(eyeDelta.y, eyeDelta.x),
      x: eyeCenter.x,
      y: eyeCenter.y,
      // The projected eye distance shrinks as the head turns; undo that so a
      // head turn is not read as leaning away from the camera.
      size: eyeDistance / Math.max(0.6, Math.cos(Math.asin(clamp(yaw, -0.8, 0.8))))
    }
  };
}

/** The head channels of TrackingData: the raw pose against the calibrated forward pose. */
export function headFromBaseline(raw: RawHeadPose, baseline: RawHeadPose): HeadChannels {
  return {
    headYaw: softDeadzone(clamp(raw.yaw - baseline.yaw, -0.7, 0.7), 0.006),
    headPitch: softDeadzone(clamp(raw.pitch - baseline.pitch, -0.5, 0.5), 0.006),
    headRoll: softDeadzone(clamp(raw.roll - baseline.roll, -0.5, 0.5), 0.008),
    // Raw camera X grows toward the user's left, which is the avatar's +X
    // when it mirrors the user (same convention as headYaw).
    headX: softDeadzone(clamp(-(raw.x - baseline.x) / 0.22, -1, 1), 0.02),
    headY: softDeadzone(clamp(-(raw.y - baseline.y) / 0.2, -1, 1), 0.02),
    headZ: baseline.size <= 0 ? 0 : softDeadzone(clamp((raw.size / baseline.size - 1) / 0.35, -1, 1), 0.03)
  };
}

function clamp(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
export function softDeadzone(value: number, threshold: number): number {
  const magnitude = Math.abs(value);
  return magnitude <= threshold ? 0 : Math.sign(value) * (magnitude - threshold);
}
