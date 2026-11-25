import type { Translate } from '../locales';
import { shortNavLabel } from './mobile-home';
import type { TouchControls } from './touch-controls';
import { setAppState } from '../app/host-state';
import {
  isSceneActive, loadRecordingPreferences, recordingBitrate, recordingFrameSize, recordingSupported, saveRecording, saveRecordingPreferences,
  setSceneMode, startSceneRecording, type RecordingPreferences, type SceneRecording
} from './scene-mode';

const icons: Record<string, string> = {
  tracking: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/></svg>',
  expressions: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>',
  avatar: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>',
  modules: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>',
  stream: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 11l5-3v8l-5-3z"/></svg>'
};

/** Panels whose controls only exist on a desktop window. */
const desktopOnlySelectors = [
  '#virtual-camera-controls',
  // The phone's own storage section (index.ts, .m-public-storage) stays visible.
  '.storage-paths:not(.m-public-storage)',
  '.control-guide:not(.virtual-camera-refresh)'
];

/** Controls hidden with their wrapping label and the hint right after it. */
const desktopOnlyControlIds = [
  'always-on-top',
  'stream-resolution',
  'tracking-device',
  'graphics-adapter',
  // A phone always detects on the main thread (main.ts detectionThread), with hands alongside.
  'detection-thread',
  'detection-worker-fallback',
  'hand-tracking-worker'
];

/**
 * Elements that are themselves the control, with no wrapping label. (Plugins
 * install on phones too: the button opens the system file picker.)
 */
const desktopOnlyNodeIds: string[] = [];

function labelFor(root: ParentNode, id: string): HTMLElement | undefined {
  const control = root.querySelector<HTMLElement>(`#${id}`);
  return control?.closest<HTMLElement>('label') ?? undefined;
}

/**
 * Hides desktop-only features. They used to show locked with a "PC only" badge,
 * which filled the phone panels with controls nobody could use.
 */
function lockDesktopOnly(root: ParentNode): void {
  const lock = (node: Element | null | undefined) => {
    if (!(node instanceof HTMLElement) || node.classList.contains('m-pc-only')) return;
    node.classList.add('m-pc-only');
    if (node instanceof HTMLButtonElement) node.disabled = true;
    for (const control of node.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button, textarea')) {
      control.disabled = true;
    }
  };

  for (const selector of desktopOnlySelectors) {
    root.querySelectorAll<HTMLElement>(selector).forEach((node) => lock(node));
  }
  for (const id of desktopOnlyControlIds) {
    const label = labelFor(root, id);
    lock(label);
    // The hint that explains a hidden control would be left describing nothing.
    const hint = label?.nextElementSibling;
    if (hint?.classList.contains('hint')) hint.classList.add('m-hidden');
  }
  for (const id of desktopOnlyNodeIds) lock(root.querySelector<HTMLElement>(`#${id}`));

  // Hotkeys need a physical keyboard.
  root.querySelectorAll<HTMLElement>('.hotkey-capture').forEach((node) => lock(node));

  // Settings → Controls and hardware holds only hotkeys, adapters and the window
  // size, all hidden above: drop the whole card (with its "restart" hint) rather
  // than leave an empty one. mobile-settings.ts has already grouped it by then.
  lock(root.querySelector('#settings-modal .hotkey-capture')?.closest('.m-group'));

  // Tracking → Experimental is left with only its warning once the hand worker
  // is gone (the native engine is never offered on a phone).
  const experimental = root.querySelector('#hand-tracking-worker')?.closest('details');
  if (experimental && !experimental.querySelector('#tracking-engine')) lock(experimental);

  // The virtual camera tab has no entry in the bottom nav, so it stays hidden.
  root.querySelector<HTMLElement>('#virtual-camera-tab')?.setAttribute('hidden', '');
}

function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export interface MobileShell {
  /** For the Back button: closes the overflow menu, when it is open. */
  menuCloser(): (() => void) | undefined;
  /** For the Back button: closes the bottom sheet, when it is open. */
  sheetCloser(): (() => void) | undefined;
  dispose(): void;
}

export function createMobileShell(root: HTMLElement, t: Translate, touch?: TouchControls, openPhoneCamera?: () => void): MobileShell {
  document.documentElement.dataset.platform = 'mobile';
  const disposers: Array<() => void> = [];
  const on = <K extends keyof HTMLElementEventMap>(target: EventTarget, type: K | string, handler: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) => {
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  };

  const sidebar = root.querySelector<HTMLElement>('.sidebar');
  const stage = root.querySelector<HTMLElement>('.stage');
  if (!sidebar || !stage) return { menuCloser: () => undefined, sheetCloser: () => undefined, dispose: () => undefined };

  lockDesktopOnly(root);

  // ---- Top app bar: back, title and an overflow menu for the editor actions.
  const appBar = document.createElement('header');
  appBar.className = 'm-appbar';
  const backButton = root.querySelector<HTMLElement>('#back-home');
  const title = document.createElement('strong');
  title.className = 'm-appbar-title';
  title.textContent = 'Vtuber-Lithing';
  if (backButton) appBar.append(backButton);
  appBar.append(title);
  const saveState = root.querySelector<HTMLElement>('#save-state');
  if (saveState) appBar.append(saveState);
  const burger = document.createElement('button');
  burger.type = 'button';
  burger.className = 'm-burger';
  burger.setAttribute('aria-label', t('menu'));
  burger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  appBar.append(burger);
  root.append(appBar);

  // ---- Bottom sheet
  sidebar.classList.add('m-sheet');
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'm-sheet-handle';
  handle.setAttribute('aria-label', t('close'));
  sidebar.prepend(handle);

  const scrim = document.createElement('div');
  scrim.className = 'm-scrim';
  root.append(scrim);

  // Three positions rather than two: at `peek` the avatar stays visible while a
  // slider is being dragged, which is the whole point of a sheet on a phone.
  type SheetState = 'closed' | 'peek' | 'full';
  let sheetState: SheetState = 'closed';
  const sheetOpen = () => sheetState !== 'closed';
  const setSheet = (state: SheetState | boolean) => {
    sheetState = state === true ? 'peek' : state === false ? 'closed' : state;
    sidebar.classList.toggle('m-sheet-peek', sheetState === 'peek');
    sidebar.classList.toggle('m-sheet-open', sheetState === 'full');
    // Only the full sheet takes over the screen, so only it gets a scrim.
    scrim.classList.toggle('m-scrim-visible', sheetState === 'full');
    document.body.classList.toggle('m-sheet-locked', sheetState === 'full');
  };
  setSheet('closed');

  on(scrim, 'click', () => setSheet('peek'));
  on(handle, 'click', () => setSheet(sheetState === 'full' ? 'peek' : 'closed'));

  // Drag the handle to dismiss -- downwards for the bottom sheet, sideways once
  // landscape has turned it into a right-hand panel.
  const sidePanel = () => matchMedia('(orientation: landscape) and (max-height: 560px)').matches;
  let dragStart: number | undefined;
  let dragAxis: 'x' | 'y' = 'y';
  const dragPosition = (event: PointerEvent) => (dragAxis === 'x' ? event.clientX : event.clientY);
  on(handle, 'pointerdown', (event) => {
    dragAxis = sidePanel() ? 'x' : 'y';
    dragStart = dragPosition(event as PointerEvent);
    handle.setPointerCapture((event as PointerEvent).pointerId);
  });
  on(handle, 'pointermove', (event) => {
    if (dragStart === undefined) return;
    const raw = dragPosition(event as PointerEvent) - dragStart;
    // Sideways can only close; vertically the sheet can also be pulled up to full.
    const delta = dragAxis === 'x' ? Math.max(0, raw) : raw;
    sidebar.style.transform = dragAxis === 'x' ? `translateX(${delta}px)` : `translateY(${delta}px)`;
  });
  const endDrag = (event: Event) => {
    if (dragStart === undefined) return;
    const delta = dragPosition(event as PointerEvent) - dragStart;
    dragStart = undefined;
    sidebar.style.transform = '';
    if (sidePanel()) {
      if (delta > 90) setSheet('closed');
      return;
    }
    if (delta < -50) { setSheet('full'); return; }
    if (delta > 50) setSheet(sheetState === 'full' ? 'peek' : 'closed');
  };
  on(handle, 'pointerup', endDrag);
  on(handle, 'pointercancel', endDrag);

  // The desktop HUD labels this button with its keyboard shortcut, meaningless on a phone.
  const centerButton = root.querySelector<HTMLButtonElement>('#hud-center');
  if (centerButton) centerButton.textContent = t('centerShort');

  // ---- Bottom navigation, proxying the existing sidebar tabs.
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-sidebar-tab]')]
    .filter((tab) => tab.id !== 'virtual-camera-tab' && tab.id !== 'plugins-tab' && tab.id !== 'debug-tab');
  const nav = document.createElement('nav');
  nav.className = 'm-nav';
  for (const tab of tabs) {
    const key = tab.dataset.sidebarTab ?? '';
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'm-nav-item';
    item.dataset.navTab = key;
    // "Avatar expressions" would shorten to the same word as the Avatar tab.
    const caption = key === 'stream' ? t('sceneTab') : key === 'expressions' ? t('expressionsTab') : shortNavLabel(tab.textContent ?? '');
    item.innerHTML = `${icons[key] ?? icons.modules}<span>${caption}</span>`;
    on(item, 'click', () => {
      // Tapping the tab you are already on closes the sheet, the way a bottom
      // bar normally toggles.
      if (item.classList.contains('m-nav-active') && sheetOpen()) {
        setSheet(sheetState === 'peek' ? 'full' : 'closed');
        return;
      }
      tab.click();
      root.querySelectorAll('.m-nav-item').forEach((node) => node.classList.toggle('m-nav-active', node === item));
      setSheet('peek');
      sidebar.scrollTop = 0;
    });
    nav.append(item);
  }
  root.append(nav);
  nav.querySelector('.m-nav-item')?.classList.add('m-nav-active');

  // ---- Scene mode: reuse the existing stream toggle, add wake lock + recording.
  const streamButton = root.querySelector<HTMLButtonElement>('#stream-mode');
  if (streamButton) streamButton.textContent = t('enterScene');

  const sceneBar = document.createElement('div');
  sceneBar.className = 'm-scene-bar';
  sceneBar.innerHTML = `
    <button type="button" class="m-scene-exit">${t('exitScene')}</button>
    <button type="button" class="m-scene-background"></button>
    <button type="button" class="m-scene-record"><span class="m-rec-dot"></span><span class="m-rec-label">${t('startRecording')}</span></button>
    <span class="m-scene-timer" hidden>00:00</span>`;
  root.append(sceneBar);

  const exitButton = sceneBar.querySelector<HTMLButtonElement>('.m-scene-exit')!;
  const recordButton = sceneBar.querySelector<HTMLButtonElement>('.m-scene-record')!;
  const recordLabel = sceneBar.querySelector<HTMLElement>('.m-rec-label')!;
  const timer = sceneBar.querySelector<HTMLElement>('.m-scene-timer')!;
  const backgroundButton = sceneBar.querySelector<HTMLButtonElement>('.m-scene-background')!;
  if (!recordingSupported()) { recordButton.classList.add('m-hidden'); backgroundButton.classList.add('m-hidden'); }
  // Recordings default to a transparent background; the choice is remembered.
  const backgroundKey = 'vtuber-lithing-recording-background';
  let recordBackground = false;
  try { recordBackground = localStorage.getItem(backgroundKey) === 'color'; } catch { /* private storage unavailable */ }
  const syncBackgroundButton = () => {
    backgroundButton.textContent = recordBackground ? t('recordingWithBackground') : t('recordingNoBackground');
    backgroundButton.classList.toggle('m-active', recordBackground);
    // A transparent take shows a checkerboard behind the avatar instead of the
    // stage colour, so what is on screen is what ends up in the file.
    document.body.classList.toggle('m-alpha-preview', recordingSupported() && !recordBackground);
  };
  syncBackgroundButton();
  disposers.push(() => document.body.classList.remove('m-alpha-preview'));

  let recordingPreferences = loadRecordingPreferences();
  const qualityChip = document.createElement('span');
  qualityChip.className = 'm-scene-quality';
  const syncQualityChip = () => {
    const { resolution, fps, orientation } = recordingPreferences;
    const size = resolution === 'native' ? t('recordingNativeShort') : `${resolution}p`;
    const turn = orientation === 'portrait' ? ' ▯' : orientation === 'landscape' ? ' ▭' : '';
    qualityChip.textContent = `${size} · ${fps}${turn}`;
  };
  syncQualityChip();
  if (recordingSupported()) sceneBar.insertBefore(qualityChip, timer);

  const toast = document.createElement('div');
  toast.className = 'm-toast';
  root.append(toast);
  let toastTimer: number | undefined;
  const showToast = (message: string, error = false) => {
    toast.textContent = message;
    toast.classList.toggle('m-toast-error', error);
    toast.classList.add('m-toast-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('m-toast-visible'), 3200);
  };

  // ---- Overflow menu: proxies the editor buttons that used to sit in the sheet.
  const menu = document.createElement('div');
  menu.className = 'm-menu';
  // The Debug tab has no room in the bottom nav either: open it in the sheet from here.
  const debugTab = root.querySelector<HTMLButtonElement>('#debug-tab');
  const openDebug = debugTab ? () => {
    if (document.body.classList.contains('debug-tools-off')) return;
    debugTab.click();
    root.querySelectorAll('.m-nav-item').forEach((node) => node.classList.remove('m-nav-active'));
    setSheet('peek');
    root.querySelector('#tracking-debug')?.scrollIntoView({ block: 'start' });
  } : undefined;
  // Each entry clicks an existing button, or runs an action of the mobile layer.
  const menuItems: Array<[string | (() => void) | undefined, string]> = [
    ['#load-model', t('loadAvatar')],
    ['#save-profile', t('save')],
    ['#update-preview', t('thumbnail')],
    ['#stream-mode', t('enterScene')],
    // The bottom nav is full; the phone camera page is reachable from here.
    [openPhoneCamera, t('phoneCamEntry')],
    [openDebug, t('debugMenuEntry')],
    ['#open-settings-editor', t('settings')]
  ];
  for (const [target, label] of menuItems) {
    const source = typeof target === 'string' ? root.querySelector<HTMLButtonElement>(target) : undefined;
    const action = typeof target === 'function' ? target : source ? () => source.click() : undefined;
    if (!action) continue;
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'm-menu-item';
    item.textContent = label;
    // Settings → Privacy → Show debugging tools hides it (body.debug-tools-off in style.css).
    if (target === openDebug) item.dataset.debugEntry = '';
    on(item, 'click', () => { closeMenu(); action(); });
    menu.append(item);
  }

  // One finger cannot do two things at once, so the gesture it performs is a
  // choice. Two fingers always zoom and rotate regardless.
  if (touch) {
    const separator = document.createElement('span');
    separator.className = 'm-menu-separator';
    separator.textContent = t('gestureMode');
    menu.append(separator);
    const modes: Array<[import('./touch-controls').GestureMode, string]> = [
      ['move', t('gestureMove')],
      ['rotate', t('gestureRotate')]
    ];
    const buttons = modes.map(([value, label]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'm-menu-item m-menu-choice';
      item.dataset.mode = value;
      item.textContent = label;
      on(item, 'click', () => {
        touch.setMode(value);
        for (const other of buttons) other.classList.toggle('m-menu-checked', other === item);
        closeMenu();
        showToast(value === 'rotate' ? t('gestureRotateHint') : t('gestureMoveHint'));
      });
      menu.append(item);
      return item;
    });
    buttons.find((item) => item.dataset.mode === touch.mode())?.classList.add('m-menu-checked');
  }

  root.append(menu);

  const closeMenu = () => {
    menu.classList.remove('m-menu-open');
    burger.classList.remove('m-burger-active');
  };
  on(burger, 'click', () => {
    const open = !menu.classList.contains('m-menu-open');
    menu.classList.toggle('m-menu-open', open);
    burger.classList.toggle('m-burger-active', open);
    if (open) setSheet('closed');
  });
  on(document, 'pointerdown', (event) => {
    const target = event.target as Node;
    if (!menu.classList.contains('m-menu-open')) return;
    if (!menu.contains(target) && !burger.contains(target)) closeMenu();
  }, { capture: true });

  // getUserMedia only exists in a secure context. `tauri android dev` points the
  // webview at http://<LAN IP>:1420, which is not one, so cameras and microphones
  // come back empty and every request is refused -- report that plainly instead
  // of surfacing a bare permission error.
  if (!window.isSecureContext || !navigator.mediaDevices) {
    window.setTimeout(() => showToast(t('insecureContextHint'), true), 1200);
  }

  let recording: SceneRecording | undefined;
  let timerHandle: number | undefined;

  const stopRecording = async () => {
    if (!recording) return;
    const current = recording;
    recording = undefined;
    setAppState({ recording: false });
    window.clearInterval(timerHandle);
    timer.hidden = true;
    recordButton.classList.remove('m-recording');
    recordLabel.textContent = t('startRecording');
    backgroundButton.disabled = false;
    try {
      const result = await current.stop();
      const outcome = await saveRecording(result);
      showToast(outcome === 'gallery' ? t('recordingSavedGallery') : outcome === 'shared' ? t('recordingShared') : t('recordingSaved'));
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return;
      showToast(t('recordingError'), true);
    }
  };

  const beginRecording = async () => {
    const canvas = root.querySelector<HTMLCanvasElement>('#canvas-host canvas');
    if (!canvas) { showToast(t('recordingError'), true); return; }
    const fpsSelect = root.querySelector<HTMLSelectElement>('#fps-limit');
    const configured = Number(fpsSelect?.value ?? 30);
    const microphone = root.querySelector<HTMLSelectElement>('#microphone')?.value || undefined;
    // Never ask for more frames than the avatar is rendered at; they would only be repeats.
    const fps = configured > 0 ? Math.min(configured, recordingPreferences.fps) : recordingPreferences.fps;
    const size = recordingFrameSize(canvas, recordingPreferences);
    try {
      recording = await startSceneRecording({
        canvas,
        fps,
        size,
        videoBitsPerSecond: recordingBitrate(size, fps, recordingPreferences.quality),
        microphoneId: microphone,
        withAudio: true,
        background: recordBackground ? stageColor(canvas) : undefined
      });
      setAppState({ recording: true });
      backgroundButton.disabled = true;
      recordButton.classList.add('m-recording');
      recordLabel.textContent = t('stopRecording');
      timer.hidden = false;
      timer.textContent = '00:00';
      timerHandle = window.setInterval(() => {
        if (recording) timer.textContent = formatDuration(Date.now() - recording.startedAt);
      }, 500);
    } catch {
      showToast(t('recordingError'), true);
    }
  };

  on(recordButton, 'click', () => void (recording ? stopRecording() : beginRecording()));
  on(backgroundButton, 'click', () => {
    if (recording) return;
    recordBackground = !recordBackground;
    try { localStorage.setItem(backgroundKey, recordBackground ? 'color' : 'transparent'); } catch { /* keep it for this session */ }
    syncBackgroundButton();
  });
  on(exitButton, 'click', () => streamButton?.click());

  // ---- On a phone the Stream / OBS panel is about recording instead: OBS,
  // window transparency and always-on-top have no meaning here.
  const streamPanel = root.querySelector<HTMLElement>('[data-panel="stream"]');
  if (streamPanel) {
    const summary = streamPanel.querySelector('summary');
    if (summary) summary.textContent = t('sceneRecordingTitle');
    streamPanel.querySelector('.hint')?.classList.add('m-hidden');
    // Alpha only helps a desktop window composited by OBS; a phone stage is always
    // a colour, so the mode select would offer a single choice.
    streamPanel.querySelector('#background-mode')?.closest('label')?.classList.add('m-hidden');
    if (recordingSupported()) {
      const recordRow = document.createElement('div');
      recordRow.className = 'm-record-panel';
      recordRow.innerHTML = `
        <label class="check"><input type="checkbox" class="m-record-with-background" /> ${t('recordWithBackgroundOption')}</label>
        <p class="hint m-alpha-hint">${t('recordingAlphaHint')}</p>
        <label class="m-row">${t('recordingResolution')} <select data-recording="resolution">
          <option value="720">720p</option><option value="1080">1080p</option><option value="native">${t('recordingNative')}</option></select></label>
        <label class="m-row">${t('recordingFrameRate')} <select data-recording="fps">
          <option value="30">30 FPS</option><option value="60">60 FPS</option></select></label>
        <label class="m-row">${t('recordingQuality')} <select data-recording="quality">
          <option value="low">${t('recordingQualityLow')}</option><option value="medium">${t('recordingQualityMedium')}</option><option value="high">${t('recordingQualityHigh')}</option></select></label>
        <label class="m-row">${t('recordingOrientation')} <select data-recording="orientation">
          <option value="auto">${t('recordingOrientationAuto')}</option><option value="portrait">${t('recordingOrientationPortrait')}</option><option value="landscape">${t('recordingOrientationLandscape')}</option></select></label>
        <p class="hint">${t('recordPanelHint')}</p>
        <button type="button" class="primary m-record-now"><span class="m-rec-dot"></span> ${t('startRecording')}</button>`;
      streamButton?.before(recordRow);
      const withBackground = recordRow.querySelector<HTMLInputElement>('.m-record-with-background')!;
      withBackground.checked = recordBackground;
      on(withBackground, 'change', () => { if (withBackground.checked !== recordBackground) backgroundButton.click(); });
      on(backgroundButton, 'click', () => { withBackground.checked = recordBackground; });
      for (const select of recordRow.querySelectorAll<HTMLSelectElement>('select[data-recording]')) {
        const key = select.dataset.recording as keyof RecordingPreferences;
        select.value = String(recordingPreferences[key]);
        // Read when a take starts, so a change mid-recording applies to the next one.
        on(select, 'change', () => {
          const value = key === 'fps' ? Number(select.value) : select.value;
          saveRecordingPreferences({ ...recordingPreferences, [key]: value } as RecordingPreferences);
          // Round-trip through the loader so an unexpected value falls back to a default.
          recordingPreferences = loadRecordingPreferences();
          syncQualityChip();
        });
      }
      on(recordRow.querySelector('.m-record-now')!, 'click', () => {
        if (!document.body.classList.contains('stream-mode')) streamButton?.click();
        window.setTimeout(() => { if (!recording) void beginRecording(); }, 350);
      });
    }
  }

  // body.stream-mode is owned by the desktop code path; mirror it into scene mode
  // so the wake lock follows whichever control toggled it.
  const observer = new MutationObserver(() => {
    const active = document.body.classList.contains('stream-mode');
    // ui.ts relabels this button "Enter/Exit Stream mode" on every toggle.
    if (streamButton) streamButton.textContent = active ? t('exitScene') : t('enterScene');
    if (active === isSceneActive()) return;
    void setSceneMode(active);
    if (!active && recording) void stopRecording();
    if (active) setSheet('closed');
  });
  on(window, 'orientationchange', () => { sidebar.style.transform = ''; dragStart = undefined; });

  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  disposers.push(() => observer.disconnect());

  return {
    menuCloser: () => (menu.classList.contains('m-menu-open') ? closeMenu : undefined),
    // The home screen covers the sheet; a state left over from the editor is not something to close.
    sheetCloser: () => (sheetOpen() && !document.body.classList.contains('home-mode') ? () => setSheet('closed') : undefined),
    dispose() {
      observer.disconnect();
      for (const dispose of disposers.splice(0)) dispose();
      window.clearInterval(timerHandle);
      window.clearTimeout(toastTimer);
      appBar.remove();
      nav.remove();
      scrim.remove();
      sceneBar.remove();
      menu.remove();
      toast.remove();
      handle.remove();
      sidebar.classList.remove('m-sheet', 'm-sheet-open');
      delete document.documentElement.dataset.platform;
      setSheet('closed');
    }
  };
}

/** The color behind the avatar, as the renderer paints it on `.stage`; chroma green if it is see-through. */
function stageColor(canvas: HTMLCanvasElement): string {
  const color = getComputedStyle(canvas.closest('.stage') ?? canvas).backgroundColor;
  return !color || color === 'transparent' || /rgba\(.*,\s*0\)$/.test(color) ? '#00ff00' : color;
}
