/** What a face detection gives the avatar, whichever engine made it. */
export interface TrackingData {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  /** Face position in the frame relative to calibration, roughly -1..1 (positive = avatar's +X / up / toward camera). */
  headX: number;
  headY: number;
  headZ: number;
  mouthOpen: number;
  blinkLeft: number;
  blinkRight: number;
  eyeLookX: number;
  eyeLookY: number;
  happy: number;
  angry: number;
  surprised: number;
}

export const neutralTracking: TrackingData = {
  headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, headZ: 0, mouthOpen: 0,
  blinkLeft: 0, blinkRight: 0, eyeLookX: 0, eyeLookY: 0, happy: 0, angry: 0, surprised: 0
};

/** TrackingData's keys in a fixed order, for the motion predictor's channels. */
export const TRACKING_KEYS = Object.keys(neutralTracking) as (keyof TrackingData)[];
