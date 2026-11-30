import { askConfirm } from '../app/notice';
import { icon } from '../app/icons';
import { scanQrCode } from './qr-scanner';
import { cameraImageAllowed, confirmCameraImage, onCameraImageRevoked } from '../app/camera-privacy';
import { claimCamera } from './camera-claim';
import type { Translate, TranslationKey } from '../locales';
import {
  openPhoneCamera, phoneCameraResolutions, phoneCameraSupported, PhoneCameraSession, PHONE_LINK_DEFAULT_PORT,
  type PhoneCameraFailure, type PhoneCameraResolution, type PhoneCameraState, type PhoneCameraTarget
} from './phone-camera';
import { loadPhoneCameraPrefs, onPhoneCameraPrefs, resolutionFromKey, resolutionKey, savePhoneCameraPrefs } from './phone-camera-prefs';
import { holdScreenAwake } from './scene-mode';

/**
 * "Use as PC camera": a full-screen page reached from the mobile home, the
 * editor menu and Settings that pairs with the desktop app and streams this
 * camera to it. Only the mobile layer installs it, so desktop never builds any
 * of this. Its preferences live in phone-camera-prefs.ts, shared with Settings.
 */

/** Waits between reconnection attempts after a working link drops. */
const retryDelays = [1000, 2000, 4000, 8000, 15_000];
/** Reconnection gives up once the link has been down this long. */
const retryWindow = 60_000;
/** Drops worth retrying; a wrong code, a busy PC or a PC that hung up are not. */
const retryable: ReadonlySet<PhoneCameraFailure> = new Set(['lost', 'unreachable', 'timeout', 'media']);

/** The supported resolution closest in pixel count to what the PC asked for. */
function closestResolution(wanted: PhoneCameraResolution): PhoneCameraResolution {
  const area = wanted.width * wanted.height;
  return phoneCameraResolutions.reduce((best, option) => Math.abs(option.width * option.height - area) < Math.abs(best.width * best.height - area) ? option : best);
}

const stateKeys: Record<PhoneCameraState, TranslationKey> = {
  idle: 'phoneCamStatusIdle',
  connecting: 'phoneCamStatusConnecting',
  pairing: 'phoneCamStatusPairing',
  negotiating: 'phoneCamStatusNegotiating',
  linked: 'phoneCamStatusLinked',
  unstable: 'phoneCamStatusUnstable'
};

const failureKeys: Record<PhoneCameraFailure, TranslationKey> = {
  'bad-code': 'phoneCamErrorBadCode',
  busy: 'phoneCamErrorBusy',
  version: 'phoneCamErrorVersion',
  unreachable: 'phoneCamErrorUnreachable',
  timeout: 'phoneCamErrorTimeout',
  bye: 'phoneCamErrorBye',
  lost: 'phoneCamErrorLost',
  media: 'phoneCamErrorMedia',
  camera: 'phoneCamErrorCamera',
  unsupported: 'phoneCamErrorUnsupported'
};

/** Reads `vtuberlithing://link?host=…&port=…&code=…`, the text of the desktop's QR. */
function parseLinkUrl(text: string): { host?: string; port?: string; code?: string } | undefined {
  const match = /vtuberlithing:\/\/link\?(\S+)/i.exec(text.trim());
  if (!match) return undefined;
  const params = new URLSearchParams(match[1]);
  return { host: params.get('host') ?? undefined, port: params.get('port') ?? undefined, code: params.get('code') ?? undefined };
}

let linkActive = false;

/** True from Connect until the link ends (reconnection included); the render loop sits idle meanwhile. */
export function isPhoneCameraActive(): boolean {
  return linkActive;
}

export interface PhoneCameraPage {
  /** Opens the full-screen page, from wherever the app is. */
  show(): void;
  dispose(): void;
}

export function installPhoneCameraPage(root: HTMLElement, t: Translate): PhoneCameraPage | undefined {
  const shell = root.querySelector<HTMLElement>('.home-shell');
  if (!shell) return undefined;

  // ---- Home entry, styled like the quick settings card above it.
  const entry = document.createElement('button');
  entry.type = 'button';
  // The bottom navigation's "PC camera" tab opens the page now (mobile-home.ts); the
  // card stays for anything that still clicks it, out of sight.
  entry.className = 'm-phone-cam-entry m-hidden';
  entry.innerHTML = `<span class="m-quick-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="7" height="14" rx="1.6"/><path d="M6.5 16h.01"/><rect x="13" y="6" width="8" height="6" rx="1"/><path d="M15.5 15h3M17 12v3"/><circle cx="6.5" cy="9.5" r="1.6"/></svg></span><span><strong>${t('phoneCamEntry')}</strong><small>${t('phoneCamEntryHint')}</small></span><i></i>`;
  const anchor = shell.querySelector('.m-quick-config') ?? shell.querySelector('.home-actions');
  if (anchor) anchor.after(entry);
  else shell.insertBefore(entry, shell.querySelector('.library-heading'));

  // ---- The page itself.
  let prefs = loadPhoneCameraPrefs();
  let facing = prefs.facing;
  let resolution = resolutionFromKey(prefs.resolution);
  let frameRate = prefs.frameRate;

  const page = document.createElement('section');
  page.className = 'm-phone-cam hidden';
  page.setAttribute('role', 'dialog');
  page.setAttribute('aria-modal', 'true');
  page.setAttribute('aria-labelledby', 'phone-cam-title');
  page.innerHTML = `
    <header class="m-settings-bar">
      <button type="button" class="m-back-chevron m-icon-button" aria-label="${t('back')}">${icon('back')}</button>
      <div><h1 id="phone-cam-title">${t('phoneCamTitle')}</h1><p>${t('phoneCamSubtitle')}</p></div>
    </header>
    <div class="m-phone-cam-body">
      <div class="m-phone-cam-preview" data-state="idle">
        <video muted playsinline autoplay></video>
        <p class="m-phone-cam-placeholder">${t('phoneCamPreviewOff')}</p>
        <button type="button" class="secondary m-phone-cam-reveal" hidden>${t('cameraPrivacyShow')}</button>
        <span class="m-phone-cam-badge"><i></i><span></span></span>
      </div>
      <p class="m-phone-cam-status" role="status" aria-live="polite"></p>
      <section class="m-group">
        <h2>${t('phoneCamConnection')}</h2>
        <button type="button" class="primary m-phone-cam-scan"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M8 8h3v3H8zM13 13h3v3h-3zM13 8h3M8 13v3"/></svg>${t('phoneCamScanQr')}</button>
        <label class="m-phone-cam-field">${t('phoneCamHost')}
          <input id="phone-cam-host" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="192.168.1.20" />
        </label>
        <div class="m-phone-cam-pair">
          <label class="m-phone-cam-field">${t('phoneCamPort')}
            <input id="phone-cam-port" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="${PHONE_LINK_DEFAULT_PORT}" />
          </label>
          <label class="m-phone-cam-field">${t('phoneCamCode')}
            <input id="phone-cam-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" />
          </label>
        </div>
        <p class="hint">${t('phoneCamPairHint')}</p>
      </section>
      <section class="m-group">
        <h2>${t('phoneCamCameraGroup')}</h2>
        <div class="m-row"><span>${t('phoneCamFacing')}</span>
          <div class="m-phone-cam-toggle" role="group" aria-label="${t('phoneCamFacing')}">
            <button type="button" data-facing="user">${t('phoneCamFront')}</button>
            <button type="button" data-facing="environment">${t('phoneCamBack')}</button>
          </div>
        </div>
        <label class="m-row">${t('phoneCamResolution')}
          <select id="phone-cam-resolution">${phoneCameraResolutions.map((option) => `<option value="${resolutionKey(option)}">${option.width} × ${option.height}</option>`).join('')}</select>
        </label>
      </section>
      <p class="hint m-phone-cam-note">${t('phoneCamKeepOpenHint')}</p>
    </div>
    <footer class="m-phone-cam-footer"><button type="button" class="primary m-phone-cam-connect"></button></footer>`;
  root.append(page);

  const $ = <T extends HTMLElement>(selector: string) => page.querySelector<T>(selector)!;
  const video = $<HTMLVideoElement>('video');
  const preview = $<HTMLElement>('.m-phone-cam-preview');
  const placeholder = $<HTMLElement>('.m-phone-cam-placeholder');
  const revealButton = $<HTMLButtonElement>('.m-phone-cam-reveal');
  const badge = $<HTMLElement>('.m-phone-cam-badge > span');
  const status = $<HTMLElement>('.m-phone-cam-status');
  const hostInput = $<HTMLInputElement>('#phone-cam-host');
  const portInput = $<HTMLInputElement>('#phone-cam-port');
  const codeInput = $<HTMLInputElement>('#phone-cam-code');
  const resolutionSelect = $<HTMLSelectElement>('#phone-cam-resolution');
  const connectButton = $<HTMLButtonElement>('.m-phone-cam-connect');
  const scanButton = $<HTMLButtonElement>('.m-phone-cam-scan');
  const facingButtons = [...page.querySelectorAll<HTMLButtonElement>('[data-facing]')];

  hostInput.value = prefs.host;
  portInput.value = String(prefs.port);
  resolutionSelect.value = resolutionKey(resolution);

  let stream: MediaStream | undefined;
  let session: PhoneCameraSession | undefined;
  let state: PhoneCameraState = 'idle';
  let failure: PhoneCameraFailure | undefined;
  // "Reconnect" only once a link has actually worked; a wrong code is not a drop.
  let hadLink = false;
  let cameraBusy = false;
  // A camera change asked for while the camera was being reopened.
  let reopenPending = false;
  let open = false;
  // The preview is the real camera image: shown only past the privacy warning
  // (camera-privacy.ts). Hidden, the camera still runs and still reaches the PC.
  let imageShown = false;
  // The target of the last Connect, kept in memory (code included) for reconnecting.
  let lastTarget: PhoneCameraTarget | undefined;
  // Set while a dropped link is being retried.
  let retry: { since: number; attempt: number; timer?: number } | undefined;

  const render = () => {
    const reconnecting = !!retry;
    preview.dataset.state = reconnecting ? 'unstable' : failure && state === 'idle' ? 'error' : state;
    preview.classList.toggle('m-phone-cam-live', !!stream && imageShown);
    placeholder.textContent = stream && !imageShown ? t('phoneCamPreviewHidden') : t('phoneCamPreviewOff');
    revealButton.hidden = !stream || imageShown;
    preview.classList.toggle('m-phone-cam-mirror', facing === 'user');
    badge.textContent = reconnecting ? t('phoneSettingsReconnecting') : t(stateKeys[state]);
    // The badge already names the state; the line below it is for what to do
    // about a failure, or what is actually being sent.
    const sent = stream?.getVideoTracks()[0]?.getSettings();
    status.textContent = reconnecting ? t('phoneCamErrorLost')
      : failure && state === 'idle' ? t(failureKeys[failure])
        : state === 'linked' ? `${sent?.width ?? resolution.width} × ${sent?.height ?? resolution.height} · ${Math.round(sent?.frameRate ?? frameRate)} FPS · ${t('phoneCamAvatarPaused')}`
          : '';
    status.classList.toggle('m-phone-cam-error', !reconnecting && !!failure && state === 'idle');
    const busy = !!session || reconnecting;
    connectButton.textContent = busy ? t('phoneCamDisconnect') : hadLink ? t('phoneCamReconnect') : t('phoneCamConnect');
    connectButton.classList.toggle('m-phone-cam-stop', busy);
    for (const input of [hostInput, portInput, codeInput]) input.disabled = busy;
    scanButton.disabled = busy || cameraBusy;
    for (const button of facingButtons) {
      button.classList.toggle('m-active', button.dataset.facing === facing);
      button.setAttribute('aria-pressed', String(button.dataset.facing === facing));
      button.disabled = cameraBusy;
    }
    resolutionSelect.disabled = cameraBusy;
  };

  const stopStream = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
    video.srcObject = null;
  };

  /**
   * Many phones can only open one camera at a time, so the old stream is
   * released before the new one is requested.
   */
  const startCamera = async (): Promise<boolean> => {
    cameraBusy = true;
    render();
    stopStream();
    try {
      // Native tracking holds the camera in the app; it lets go before the WebView opens it.
      await claimCamera();
      stream = await openPhoneCamera(facing, resolution, frameRate);
      video.srcObject = stream;
      void video.play().catch(() => undefined);
      // Android can take the camera away (another app, the app going to the
      // background); reopen it as soon as the page is visible again.
      stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (open && document.visibilityState === 'visible') void restoreCamera(); });
      if (session) await session.replaceStream(stream, facing, frameRate);
      return true;
    } catch {
      stopStream();
      failure = 'camera';
      return false;
    } finally {
      cameraBusy = false;
      render();
      if (reopenPending) { reopenPending = false; void reopenCamera(); }
    }
  };

  // A link whose camera cannot be reopened would only send a frozen frame.
  const reopenCamera = async () => {
    if (cameraBusy) { reopenPending = true; return; }
    if (await startCamera() || !session) return;
    const current = session;
    session = undefined;
    current.stop();
    cancelRetry();
    state = 'idle';
    failure = 'camera';
    void endLink();
  };

  const restoreCamera = async () => {
    const track = stream?.getVideoTracks()[0];
    if (track?.readyState !== 'live') await reopenCamera();
  };

  const remember = () => { prefs = savePhoneCameraPrefs({ host: hostInput.value.trim(), port: Number(portInput.value) || PHONE_LINK_DEFAULT_PORT }); };

  const endLink = async () => {
    linkActive = false;
    await holdScreenAwake('phone-camera', false);
    render();
  };

  const cancelRetry = () => {
    window.clearTimeout(retry?.timer);
    retry = undefined;
  };

  /** Plans the next attempt, or returns false once the minute is up. */
  const scheduleRetry = (): boolean => {
    const now = Date.now();
    retry ??= { since: now, attempt: 0 };
    const delay = retryDelays[Math.min(retry.attempt, retryDelays.length - 1)];
    if (now + delay - retry.since > retryWindow) { cancelRetry(); return false; }
    retry.attempt++;
    window.clearTimeout(retry.timer);
    retry.timer = window.setTimeout(() => { if (retry && lastTarget && !session) void openSession(lastTarget); }, delay);
    return true;
  };

  const openSession = async (target: PhoneCameraTarget) => {
    if (!stream && !(await startCamera())) { cancelRetry(); void endLink(); return; }
    linkActive = true;
    if (prefs.keepAwake) void holdScreenAwake('phone-camera', true);
    let linked = false;
    const current = new PhoneCameraSession(stream!, facing, {
      state: (next) => {
        if (session !== current) return;
        state = next;
        if (next === 'linked') { hadLink = true; linked = true; cancelRetry(); }
        render();
      },
      failed: (reason) => {
        if (session !== current) return;
        session = undefined;
        state = 'idle';
        // A link that worked and then dropped is retried for about a minute.
        if (prefs.autoReconnect && retryable.has(reason) && (linked || retry) && scheduleRetry()) { failure = undefined; render(); return; }
        cancelRetry();
        failure = reason;
        // A wrong code is the one thing to fix by hand; clear it and ask again.
        if (reason === 'bad-code') { codeInput.value = ''; window.setTimeout(() => codeInput.focus(), 0); }
        void endLink();
      },
      request: (wanted) => {
        if (session !== current) return;
        // For this link only: the saved choice stays what the user picked.
        const next = closestResolution(wanted);
        if (resolutionKey(next) === resolutionKey(resolution)) return;
        resolution = next;
        resolutionSelect.value = resolutionKey(next);
        void reopenCamera();
      }
    }, frameRate);
    session = current;
    render();
    current.start(target);
  };

  const connect = async () => {
    if (!phoneCameraSupported()) { failure = 'unsupported'; render(); return; }
    const host = hostInput.value.trim();
    const port = Number(portInput.value.trim());
    const code = codeInput.value.trim();
    const invalid = !host ? hostInput : !Number.isInteger(port) || port < 1 || port > 65535 ? portInput : !/^\d{6}$/.test(code) ? codeInput : undefined;
    if (invalid) {
      failure = undefined;
      status.textContent = t('phoneCamErrorInput');
      status.classList.add('m-phone-cam-error');
      invalid.focus();
      return;
    }
    remember();
    failure = undefined;
    cancelRetry();
    lastTarget = { host, port, code };
    await openSession(lastTarget);
  };

  const disconnect = () => {
    const current = session;
    session = undefined;
    cancelRetry();
    current?.stop();
    state = 'idle';
    failure = undefined;
    void endLink();
  };

  /**
   * Reads the desktop's pairing QR with the back camera, fills the three fields and connects.
   * The preview camera is released first (many phones open one camera at a time) and reopened after.
   */
  const scanQr = async () => {
    if (session || retry || cameraBusy) return;
    cameraBusy = true;
    render();
    stopStream();
    const text = await scanQrCode(t, (value) => !!parseLinkUrl(value));
    cameraBusy = false;
    if (open) void startCamera();
    const link = text ? parseLinkUrl(text) : undefined;
    if (!link) { render(); return; }
    hostInput.value = link.host ?? hostInput.value;
    portInput.value = link.port ?? portInput.value;
    codeInput.value = link.code ?? '';
    render();
    void connect();
  };

  /** Asks before the preview shows the camera; Cancel keeps it hidden behind the button. */
  const revealImage = async () => {
    if (!await confirmCameraImage(t) || !open) return;
    imageShown = true;
    render();
  };

  const show = () => {
    if (open) return;
    open = true;
    imageShown = cameraImageAllowed();
    page.classList.remove('hidden');
    document.body.classList.add('m-phone-cam-open');
    failure = phoneCameraSupported() ? undefined : 'unsupported';
    render();
    if (!stream) void startCamera();
    if (!imageShown) void revealImage();
  };

  const hide = async () => {
    if ((session || retry) && !await askConfirm(t, t('phoneCamLeaveConfirm'), t('phoneCamDisconnect'))) return;
    disconnect();
    open = false;
    imageShown = false;
    stopStream();
    page.classList.add('hidden');
    document.body.classList.remove('m-phone-cam-open');
  };

  // ---- Wiring
  const disposers: Array<() => void> = [];
  const on = (target: EventTarget, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    disposers.push(() => target.removeEventListener(type, handler));
  };

  on(entry, 'click', show);
  on(revealButton, 'click', () => void revealImage());
  // Settings → Privacy's warning switched back on: hide the preview until asked again.
  disposers.push(onCameraImageRevoked(() => { imageShown = false; render(); }));
  on($('.m-back-chevron'), 'click', hide);
  on(connectButton, 'click', () => { if (session || retry) disconnect(); else void connect(); });
  on(scanButton, 'click', () => void scanQr());

  // Pasting the desktop's QR link anywhere fills all three fields at once.
  for (const input of [hostInput, portInput, codeInput]) {
    on(input, 'input', () => {
      const link = parseLinkUrl(input.value);
      if (link) {
        hostInput.value = link.host ?? hostInput.value;
        portInput.value = link.port ?? portInput.value;
        codeInput.value = link.code ?? '';
        return;
      }
      if (input !== hostInput) input.value = input.value.replace(/\D/g, '');
    });
  }
  on(codeInput, 'keydown', (event) => { if ((event as KeyboardEvent).key === 'Enter') { codeInput.blur(); void connect(); } });

  for (const button of facingButtons) {
    on(button, 'click', () => {
      const next = button.dataset.facing === 'environment' ? 'environment' : 'user';
      if (next === facing || cameraBusy) return;
      facing = next;
      prefs = savePhoneCameraPrefs({ facing });
      void reopenCamera();
    });
  }
  on(resolutionSelect, 'change', () => {
    resolution = resolutionFromKey(resolutionSelect.value);
    prefs = savePhoneCameraPrefs({ resolution: resolutionKey(resolution) });
    void reopenCamera();
  });

  // Settings edits the same preferences; follow them here. The page's own saves
  // come back through this too and change nothing.
  disposers.push(onPhoneCameraPrefs((next) => {
    const previous = prefs;
    prefs = next;
    const linking = !!session || !!retry;
    if (!linking && next.host !== previous.host) hostInput.value = next.host;
    if (!linking && next.port !== previous.port) portInput.value = String(next.port);
    let reopen = false;
    if (next.facing !== previous.facing && next.facing !== facing) { facing = next.facing; reopen = true; }
    if (next.resolution !== previous.resolution && next.resolution !== resolutionKey(resolution)) {
      resolution = resolutionFromKey(next.resolution);
      resolutionSelect.value = resolutionKey(resolution);
      reopen = true;
    }
    if (next.frameRate !== previous.frameRate && next.frameRate !== frameRate) { frameRate = next.frameRate; reopen = true; }
    if (next.keepAwake !== previous.keepAwake && linkActive) void holdScreenAwake('phone-camera', next.keepAwake);
    if (reopen && stream) void reopenCamera();
    render();
  }));

  on(document, 'visibilitychange', () => { if (open && document.visibilityState === 'visible' && stream) void restoreCamera(); });

  render();

  return {
    show,
    dispose() {
      const current = session;
      session = undefined;
      cancelRetry();
      current?.stop();
      linkActive = false;
      void holdScreenAwake('phone-camera', false);
      stopStream();
      for (const dispose of disposers.splice(0)) dispose();
      document.body.classList.remove('m-phone-cam-open');
      entry.remove();
      page.remove();
    }
  };
}
