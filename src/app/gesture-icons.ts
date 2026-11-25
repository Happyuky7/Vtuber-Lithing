/**
 * Line icons for the hand gestures and for which hand a binding listens to,
 * drawn in the same 24-unit, round-stroke style as the app's other icons so
 * they read the same on every platform (gesture emoji differ per system font
 * and are missing on some). Each is an SVG string sized and coloured by CSS
 * (`currentColor`).
 */
import type { HandGesture } from './hand-pose';
import type { GestureHand } from './settings';

const PALM = '<rect x="6.5" y="11" width="11" height="9.5" rx="3.2"/>';
/** Index, middle, ring and little: x of each finger and how high its tip reaches. */
const FINGER_X = [8.4, 11, 13.6, 16];
const FINGER_TIP = [4.6, 3.6, 4.6, 6.4];
const THUMB_OUT = 'M6.8 15.4 3.6 11.6';
const THUMB_TUCKED = 'M8.7 16.8 13.2 14.4';

/** Palm with each finger extended (1) or curled into a knuckle (0), index..little. */
function hand(fingers: readonly number[], thumb: string, extra = ''): string {
  const strokes = fingers.map((extended, index) => extended ? `M${FINGER_X[index]} 12V${FINGER_TIP[index]}` : `M${FINGER_X[index]} 11.6V9.6`).join('');
  return `${PALM}<path d="${strokes}${thumb}"/>${extra}`;
}

/** A fist seen from the side with the thumb straight up. */
const THUMB_UP = '<rect x="7" y="11" width="11" height="9" rx="3"/><path d="M9.6 11.4V4.6M12.2 14.2h3.6M12.2 17.2h3.6"/>';

const SHAPES: Readonly<Record<HandGesture, string>> = {
  none: '<circle cx="12" cy="12" r="8"/><path d="M6.6 17.4 17.4 6.6"/>',
  open: hand([1, 1, 1, 1], THUMB_OUT),
  fist: hand([0, 0, 0, 0], THUMB_TUCKED),
  victory: `${PALM}<path d="M8.6 12 6.6 4.4M11.2 12l1.6-8.2M13.6 11.6V9.6M16 11.6V9.6${THUMB_TUCKED}"/>`,
  'thumbs-up': THUMB_UP,
  'thumbs-down': `<g transform="matrix(1 0 0 -1 0 24.4)">${THUMB_UP}</g>`,
  pointing: hand([1, 0, 0, 0], THUMB_TUCKED),
  ok: `${PALM}<circle cx="7.9" cy="8.4" r="2.5"/><path d="M11 12V4.4M13.6 12V4.8M16 12V6.4"/>`,
  rock: hand([1, 0, 0, 1], THUMB_TUCKED),
  'love-you': hand([1, 0, 0, 1], THUMB_OUT),
  'call-me': hand([0, 0, 0, 1], THUMB_OUT),
  'finger-heart': `${PALM}<path d="M8.4 12 9.8 6.6M6.8 15 11 8.4M13.6 11.6V9.6M16 11.6V9.6"/><path d="M17.2 8.4c-1.8-1.2-2.7-2.1-2.7-3.1a1.35 1.35 0 0 1 2.7-.5 1.35 1.35 0 0 1 2.7.5c0 1-.9 1.9-2.7 3.1z"/>`
};

/**
 * Two small open hands side by side, the user's left hand on the left as in a
 * mirror; each is the open-hand glyph scaled down (its thumb towards the middle).
 */
const SMALL_HAND = `<g stroke-width="2.6">${PALM}<path d="M8.4 12V4.6M11 12V3.6M13.6 12V4.6M16 12V6.4M17.2 15.4 20.4 11.6"/></g>`;
const LEFT_HAND = `<g transform="translate(-1.2 4.6) scale(.56)">${SMALL_HAND}</g>`;
const RIGHT_HAND = `<g transform="translate(25.2 4.6) scale(-.56 .56)">${SMALL_HAND}</g>`;
const filled = (shape: string) => `<g fill="currentColor" fill-opacity=".35">${shape}</g>`;
const faded = (shape: string) => `<g opacity=".3">${shape}</g>`;

const HAND_SHAPES: Readonly<Record<GestureHand, string>> = {
  any: LEFT_HAND + RIGHT_HAND,
  left: filled(LEFT_HAND) + faded(RIGHT_HAND),
  right: faded(LEFT_HAND) + filled(RIGHT_HAND),
  both: `${filled(LEFT_HAND)}${filled(RIGHT_HAND)}<path d="M10.6 21.4h2.8"/>`
};

function svg(content: string, className: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`;
}

export function gestureIcon(gesture: HandGesture, className = 'gesture-icon'): string { return svg(SHAPES[gesture], className); }

export function gestureHandIcon(hand: GestureHand, className = 'gesture-hand-icon'): string { return svg(HAND_SHAPES[hand], className); }
