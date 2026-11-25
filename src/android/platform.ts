export type PlatformKind = 'desktop' | 'mobile';

const overrideKey = 'vtuber-lite-platform-override';

function readOverride(): PlatformKind | undefined {
  try {
    const stored = localStorage.getItem(overrideKey);
    return stored === 'mobile' || stored === 'desktop' ? stored : undefined;
  } catch { return undefined; }
}

/** What the hardware is, ignoring any override. */
function detectDevice(): PlatformKind {
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return 'mobile';
  // A touch laptop is still a desktop: require a coarse pointer *and* a phone-sized viewport.
  const coarse = matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0;
  return coarse && Math.min(window.innerWidth, window.innerHeight) <= 820 ? 'mobile' : 'desktop';
}

let cachedDevice: PlatformKind | undefined;

export function deviceKind(): PlatformKind {
  return (cachedDevice ??= detectDevice());
}

export function isMobileDevice(): boolean {
  return deviceKind() === 'mobile';
}

export function layoutOverride(): PlatformKind | undefined {
  return readOverride();
}

/**
 * The layout actually in use. Kept separate from deviceKind() so a phone forced
 * into the desktop layout still knows it is a phone -- otherwise the switch that
 * got it there would vanish and leave no way back.
 */
export function activeLayout(): PlatformKind {
  return readOverride() ?? deviceKind();
}

export function platformKind(): PlatformKind {
  return activeLayout();
}

export function isMobile(): boolean {
  return activeLayout() === 'mobile';
}

export function setPlatformOverride(kind: PlatformKind | 'auto'): void {
  try {
    if (kind === 'auto') localStorage.removeItem(overrideKey);
    else localStorage.setItem(overrideKey, kind);
  } catch { /* private mode */ }
  window.location.reload();
}
