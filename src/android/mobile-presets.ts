import type { AppSettings, PerformancePreset, Quality } from '../app/settings';

export type MobilePerformancePreset = 'mobile-battery' | 'mobile-balanced' | 'mobile-quality';

export const mobilePresetOrder: MobilePerformancePreset[] = ['mobile-battery', 'mobile-balanced', 'mobile-quality'];

export function isMobilePreset(preset: PerformancePreset): preset is MobilePerformancePreset {
  return (mobilePresetOrder as string[]).includes(preset);
}

/**
 * Tuned for sustained load on ARM rather than peak numbers: phones throttle within
 * a couple of minutes, so every tier starts with hand tracking off (two MediaPipe
 * graphs at once is what stalls the render loop) and leans on the GPU delegate.
 * Users can still turn hands on; the rate here caps what that costs.
 */
export function mobilePerformancePatch(preset: MobilePerformancePreset): Partial<AppSettings> {
  switch (preset) {
    case 'mobile-battery':
      return {
        performancePreset: preset,
        renderFpsLimit: 24,
        trackingFrameSkip: 2,
        faceTrackingFps: 12,
        quality: 'low',
        springBones: false,
        handTracking: false,
        handTrackingFps: 5,
        handTrackingQuality: 'performance',
        trackingDelegate: 'GPU',
        lowLightMode: false,
        highLightMode: false
      };
    case 'mobile-balanced':
      return {
        performancePreset: preset,
        renderFpsLimit: 30,
        trackingFrameSkip: 1,
        faceTrackingFps: 20,
        quality: 'low',
        springBones: true,
        handTracking: false,
        handTrackingFps: 8,
        handTrackingQuality: 'performance',
        trackingDelegate: 'GPU'
      };
    case 'mobile-quality':
      return {
        performancePreset: preset,
        // Flagship phones ship 120Hz panels, and requestAnimationFrame is capped
        // by the display anyway, so 60 here was throwing away every other frame.
        renderFpsLimit: 120,
        trackingFrameSkip: 0,
        faceTrackingFps: 30,
        quality: 'medium',
        springBones: true,
        handTracking: false,
        handTrackingFps: 15,
        handTrackingQuality: 'balanced',
        trackingDelegate: 'GPU'
      };
  }
}

/** Desktop presets are meaningless on a phone, so pick a mobile tier on first run. */
export function initialMobilePreset(): MobilePerformancePreset {
  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 0;
  if (cores >= 8 && memory >= 6) return 'mobile-quality';
  return cores >= 6 ? 'mobile-balanced' : 'mobile-battery';
}

/**
 * How much of the phone's devicePixelRatio each tier is allowed to use. Phones
 * report ~3, and rendering at 1 is what makes the avatar look soft; 2 is already
 * sharp on a 6-inch panel and far cheaper than the full ratio.
 */
export function mobilePixelRatio(quality: Quality): number {
  const available = window.devicePixelRatio || 1;
  const tier = quality === 'low' ? 1.5 : quality === 'high' ? 3 : 2;
  return Math.min(available, tier);
}
