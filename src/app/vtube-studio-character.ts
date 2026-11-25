/**
 * The preview character of the VTube Studio screen: an anime girl drawn on a
 * 2D canvas from the values that go to VTube Studio (same ids, same ranges),
 * so what she does is what the Live2D model is being told to do.
 *
 * Head: FaceAngleX/Y/Z in degrees. Eyes: EyeOpenLeft/Right 0..1 and
 * EyeLeftX/Y -1..1. Mouth: MouthOpen 0..1, MouthSmile 0..1 (0.5 neutral).
 * Brows: BrowLeftY/RightY 0..1 (0.5 relaxed). The model's left is the
 * viewer's right.
 */

const SKIN = '#ffe6d6';
const SKIN_SHADE = '#f4c9b4';
const HAIR = '#3a3152';
const HAIR_LIGHT = '#6a5c8f';
const LINE = '#2a2238';

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

export function drawCharacter(context: CanvasRenderingContext2D, canvas: HTMLCanvasElement, values: ReadonlyMap<string, number>, faceSeen: boolean): void {
  const value = (id: string, fallback = 0) => values.get(id) ?? fallback;
  const accent = getComputedStyle(canvas).getPropertyValue('--accent-hover').trim() || '#22b8d6';
  const width = canvas.width;
  const height = canvas.height;
  const r = width * 0.25;
  const turn = clamp(value('FaceAngleX') / 30, -1, 1);
  const nod = clamp(value('FaceAngleY') / 30, -1, 1);
  const tilt = value('FaceAngleZ') * Math.PI / 180;
  const shiftX = turn * r * 0.26;
  const shiftY = -nod * r * 0.16;

  context.clearRect(0, 0, width, height);
  context.save();
  context.globalAlpha = faceSeen ? 1 : 0.45;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.translate(width / 2, height * 0.46);

  // ---- Behind the head: long hair and twin tails, swaying half as much as the head tilts ----
  context.save();
  context.translate(turn * r * 0.06, 0);
  context.rotate(tilt * 0.5);
  context.fillStyle = HAIR;
  context.beginPath();
  context.moveTo(-r * 1.08, -r * 0.3);
  context.bezierCurveTo(-r * 1.3, r * 0.9, -r * 1.2, r * 1.9, -r * 0.85, r * 2.3);
  context.lineTo(r * 0.85, r * 2.3);
  context.bezierCurveTo(r * 1.2, r * 1.9, r * 1.3, r * 0.9, r * 1.08, -r * 0.3);
  context.closePath();
  context.fill();
  for (const side of [-1, 1]) {
    // Twin tail with its ribbon.
    context.fillStyle = HAIR;
    context.beginPath();
    context.moveTo(side * r * 1.0, -r * 0.55);
    context.bezierCurveTo(side * r * 1.75, -r * 0.5, side * r * 1.85, r * 0.9, side * r * 1.45, r * 1.75);
    context.bezierCurveTo(side * r * 1.35, r * 1.0, side * r * 1.2, r * 0.3, side * r * 0.95, -r * 0.1);
    context.closePath();
    context.fill();
    context.fillStyle = accent;
    ellipse(context, side * r * 1.08, -r * 0.5, r * 0.13, r * 0.2, side * 0.5);
    ellipse(context, side * r * 1.2, -r * 0.3, r * 0.11, r * 0.17, side * -0.9);
  }
  context.restore();

  // ---- Body: neck, shoulders and a sailor collar (it does not turn with the head) ----
  context.fillStyle = SKIN_SHADE;
  context.fillRect(-r * 0.2, r * 0.75, r * 0.4, r * 0.6);
  context.fillStyle = '#f5f7fb';
  context.beginPath();
  context.moveTo(-r * 1.25, r * 2.3);
  context.bezierCurveTo(-r * 1.2, r * 1.45, -r * 0.6, r * 1.2, -r * 0.22, r * 1.18);
  context.lineTo(r * 0.22, r * 1.18);
  context.bezierCurveTo(r * 0.6, r * 1.2, r * 1.2, r * 1.45, r * 1.25, r * 2.3);
  context.closePath();
  context.fill();
  context.fillStyle = accent;
  context.beginPath();
  context.moveTo(-r * 0.62, r * 1.24);
  context.lineTo(-r * 0.22, r * 1.16);
  context.lineTo(0, r * 1.85);
  context.lineTo(r * 0.22, r * 1.16);
  context.lineTo(r * 0.62, r * 1.24);
  context.lineTo(r * 0.12, r * 2.3);
  context.lineTo(-r * 0.12, r * 2.3);
  context.closePath();
  context.fill();
  context.fillStyle = SKIN;
  context.beginPath();
  context.moveTo(-r * 0.22, r * 1.16);
  context.lineTo(0, r * 1.7);
  context.lineTo(r * 0.22, r * 1.16);
  context.closePath();
  context.fill();

  // ---- Head ----
  context.translate(turn * r * 0.12, -nod * r * 0.07);
  context.rotate(tilt);

  // Face: round on top, narrowing to a small chin.
  context.fillStyle = SKIN;
  context.beginPath();
  context.moveTo(-r * 0.92, -r * 0.12);
  context.bezierCurveTo(-r * 0.94, r * 0.5, -r * 0.42, r * 0.98, shiftX * 0.25, r * 1.04);
  context.bezierCurveTo(r * 0.42, r * 0.98, r * 0.94, r * 0.5, r * 0.92, -r * 0.12);
  context.ellipse(0, -r * 0.12, r * 0.92, r * 0.9, 0, 0, Math.PI, true);
  context.closePath();
  context.fill();

  // Eyes. The far eye narrows a little when the head turns.
  const lookX = clamp(value('EyeLeftX'), -1, 1);
  const lookY = clamp(value('EyeLeftY'), -1, 1);
  const smile = (clamp(value('MouthSmile', 0.5), 0, 1) - 0.5) * 2;
  const eyeY = r * 0.2 + shiftY;
  const eyes = [
    { side: -1, open: value('EyeOpenRight', 1), brow: value('BrowRightY', 0.5), scale: 1 - Math.max(0, turn) * 0.25 },
    { side: 1, open: value('EyeOpenLeft', 1), brow: value('BrowLeftY', 0.5), scale: 1 - Math.max(0, -turn) * 0.25 }
  ];
  for (const eye of eyes) {
    const x = eye.side * r * 0.42 + shiftX;
    const w = r * 0.25 * eye.scale;
    const open = clamp(eye.open, 0, 1);
    const h = r * 0.31 * open;
    context.strokeStyle = LINE;
    if (open > 0.14) {
      context.fillStyle = '#ffffff';
      ellipse(context, x, eyeY, w, h);
      context.save();
      context.beginPath();
      context.ellipse(x, eyeY, w, h, 0, 0, Math.PI * 2);
      context.clip();
      const irisX = x + lookX * w * 0.38;
      const irisY = eyeY - lookY * r * 0.09;
      const iris = context.createLinearGradient(0, irisY - r * 0.28, 0, irisY + r * 0.28);
      iris.addColorStop(0, LINE);
      iris.addColorStop(0.45, accent);
      iris.addColorStop(1, '#ffffff');
      context.fillStyle = iris;
      ellipse(context, irisX, irisY, w * 0.78, r * 0.28);
      context.fillStyle = LINE;
      ellipse(context, irisX, irisY - r * 0.02, w * 0.3, r * 0.12);
      context.fillStyle = '#ffffff';
      ellipse(context, irisX - w * 0.3, irisY - r * 0.12, w * 0.24, w * 0.24);
      ellipse(context, irisX + w * 0.3, irisY + r * 0.1, w * 0.12, w * 0.12);
      // The lid's shadow on the eye.
      context.fillStyle = 'rgba(42, 34, 56, 0.18)';
      context.fillRect(x - w, eyeY - h, w * 2, h * 0.3);
      context.restore();
      // Upper lash with a flick at the outer corner.
      context.lineWidth = r * 0.05;
      context.beginPath();
      context.moveTo(x - w * 1.08, eyeY - h * 0.25);
      context.quadraticCurveTo(x, eyeY - h * 1.22, x + w * 1.08, eyeY - h * 0.25);
      context.stroke();
      context.lineWidth = r * 0.04;
      context.beginPath();
      context.moveTo(x + eye.side * w * 1.05, eyeY - h * 0.3);
      context.lineTo(x + eye.side * w * 1.3, eyeY - h * 0.62);
      context.stroke();
    } else {
      // Closed: a lash line, curved up when smiling.
      context.lineWidth = r * 0.06;
      const bend = smile > 0.3 ? -r * 0.12 : r * 0.1;
      context.beginPath();
      context.moveTo(x - w, eyeY + r * 0.04);
      context.quadraticCurveTo(x, eyeY + r * 0.04 + bend, x + w, eyeY + r * 0.04);
      context.stroke();
    }
    // Brow: 0.5 is relaxed; higher raises it.
    const browY = eyeY - r * 0.38 - (eye.brow - 0.5) * r * 0.28;
    context.strokeStyle = HAIR;
    context.lineWidth = r * 0.035;
    context.beginPath();
    context.moveTo(x - w * 0.9, browY + r * 0.03);
    context.quadraticCurveTo(x, browY - r * 0.05, x + w * 0.9, browY + r * 0.03);
    context.stroke();
  }

  // Blush, nose, mouth.
  context.fillStyle = 'rgba(255, 120, 150, 0.32)';
  ellipse(context, -r * 0.56 + shiftX, r * 0.5 + shiftY, r * 0.16, r * 0.08);
  ellipse(context, r * 0.56 + shiftX, r * 0.5 + shiftY, r * 0.16, r * 0.08);
  context.strokeStyle = SKIN_SHADE;
  context.lineWidth = r * 0.03;
  context.beginPath();
  context.moveTo(shiftX * 1.15, r * 0.46 + shiftY);
  context.lineTo(shiftX * 1.15 + r * 0.02, r * 0.5 + shiftY);
  context.stroke();
  const mouthX = shiftX * 0.95;
  const mouthY = r * 0.68 + shiftY;
  const open = clamp(value('MouthOpen'), 0, 1);
  const mouthWidth = r * (0.13 + Math.max(0, smile) * 0.08 + open * 0.04);
  context.strokeStyle = '#8a3246';
  context.lineWidth = r * 0.03;
  context.beginPath();
  context.moveTo(mouthX - mouthWidth, mouthY - smile * r * 0.05);
  context.quadraticCurveTo(mouthX, mouthY + smile * r * 0.09 + open * r * 0.34, mouthX + mouthWidth, mouthY - smile * r * 0.05);
  if (open > 0.06) {
    context.quadraticCurveTo(mouthX, mouthY - open * r * 0.05, mouthX - mouthWidth, mouthY - smile * r * 0.05);
    context.fillStyle = '#c2485f';
    context.fill();
  }
  context.stroke();

  // Hair in front: the cap, the fringe and the two side locks.
  const hairX = shiftX * 0.35;
  context.fillStyle = HAIR;
  context.beginPath();
  context.ellipse(0, -r * 0.14, r * 1.04, r * 1.02, 0, Math.PI, 0);
  context.lineTo(r * 1.04, r * 0.05);
  context.quadraticCurveTo(r * 0.82 + hairX, -r * 0.4, r * 0.7 + hairX, -r * 0.18);
  context.quadraticCurveTo(r * 0.52 + hairX, -r * 0.5, r * 0.36 + hairX, -r * 0.22);
  context.quadraticCurveTo(r * 0.2 + hairX, -r * 0.52, r * 0.02 + hairX, -r * 0.2);
  context.quadraticCurveTo(-r * 0.16 + hairX, -r * 0.52, -r * 0.34 + hairX, -r * 0.22);
  context.quadraticCurveTo(-r * 0.52 + hairX, -r * 0.5, -r * 0.7 + hairX, -r * 0.18);
  context.quadraticCurveTo(-r * 0.82 + hairX, -r * 0.4, -r * 1.04, r * 0.05);
  context.closePath();
  context.fill();
  for (const side of [-1, 1]) {
    context.beginPath();
    context.moveTo(side * r * 1.04, -r * 0.2);
    context.bezierCurveTo(side * r * 1.1, r * 0.4, side * r * 0.98, r * 0.9, side * r * 0.86, r * 1.2);
    context.bezierCurveTo(side * r * 0.84, r * 0.7, side * r * 0.8, r * 0.3, side * r * 0.82, -r * 0.1);
    context.closePath();
    context.fill();
  }
  // A loose strand on top and the shine across the fringe.
  context.strokeStyle = HAIR;
  context.lineWidth = r * 0.07;
  context.beginPath();
  context.moveTo(-r * 0.05, -r * 1.1);
  context.quadraticCurveTo(r * 0.1, -r * 1.5, r * 0.38, -r * 1.3);
  context.stroke();
  context.strokeStyle = HAIR_LIGHT;
  context.globalAlpha *= 0.7;
  context.lineWidth = r * 0.06;
  context.beginPath();
  context.arc(hairX * 0.5, -r * 0.1, r * 0.72, Math.PI * 1.2, Math.PI * 1.8);
  context.stroke();
  context.restore();
}

function ellipse(context: CanvasRenderingContext2D, x: number, y: number, radiusX: number, radiusY: number, rotation = 0): void {
  context.beginPath();
  context.ellipse(x, y, Math.max(0.1, radiusX), Math.max(0.1, radiusY), rotation, 0, Math.PI * 2);
  context.fill();
}
