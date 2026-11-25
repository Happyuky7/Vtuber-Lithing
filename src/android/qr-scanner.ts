import jsQR from 'jsqr';
import type { Translate } from '../locales';

/** Chromium's Shape Detection API; not in TypeScript's DOM types yet. */
interface DetectedBarcode { rawValue: string }
interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<DetectedBarcode[]> }
declare const BarcodeDetector: {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
} | undefined;

/** The system detector when the web view has it (fast, native), else jsQR on a canvas. */
async function makeDecoder(): Promise<(video: HTMLVideoElement, canvas: HTMLCanvasElement) => Promise<string | undefined>> {
  try {
    if (typeof BarcodeDetector !== 'undefined' && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      return async (video) => (await detector.detect(video))[0]?.rawValue;
    }
  } catch {
    // Fall through to jsQR.
  }
  return async (video, canvas) => {
    // Decoding a reduced copy keeps each pass quick on the phone; QR codes on a screen are large.
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context || !canvas.width || !canvas.height) return undefined;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data;
  };
}

/**
 * Full-screen scanner for the desktop's pairing QR. Opens the back camera (the caller must
 * have released its own camera: many phones open only one at a time) and resolves with the
 * first QR text `accept` takes, or undefined when cancelled or the camera fails. The image is
 * only of what the camera is pointed at (the PC screen) and never leaves the phone.
 */
export function scanQrCode(t: Translate, accept: (text: string) => boolean): Promise<string | undefined> {
  return new Promise((resolve) => {
    const overlay = document.createElement('section');
    overlay.className = 'm-qr-scanner';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', t('phoneCamScanQr'));
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    const frame = document.createElement('div');
    frame.className = 'm-qr-frame';
    const hint = document.createElement('p');
    hint.className = 'm-qr-hint';
    hint.setAttribute('role', 'status');
    hint.textContent = t('phoneCamScanHint');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'secondary m-qr-cancel';
    cancel.textContent = t('cancel');
    overlay.append(video, frame, hint, cancel);
    document.body.append(overlay);

    const canvas = document.createElement('canvas');
    let stream: MediaStream | undefined;
    let done = false;
    let timer: number | undefined;
    const finish = (text: string | undefined) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
      video.srcObject = null;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(text);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' || event.key === 'GoBack') finish(undefined); };
    document.addEventListener('keydown', onKey);
    cancel.addEventListener('click', () => finish(undefined));
    cancel.focus();

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      } catch {
        hint.textContent = t('phoneCamScanNoCamera');
        hint.classList.add('m-phone-cam-error');
        return;
      }
      if (done) { for (const track of stream.getTracks()) track.stop(); return; }
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      const decode = await makeDecoder();
      let warned = false;
      // About 8 scans a second: plenty for a code held still, light on the battery.
      const tick = async () => {
        if (done) return;
        if (video.readyState >= 2) {
          const text = await decode(video, canvas).catch(() => undefined);
          if (text && accept(text)) { finish(text); return; }
          if (text && !warned) { warned = true; hint.textContent = t('phoneCamScanWrongCode'); }
        }
        timer = window.setTimeout(() => void tick(), 125);
      };
      void tick();
    })();
  });
}
