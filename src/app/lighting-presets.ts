import type { LightingSettings } from './settings';

export type LightingMode = 'type1' | 'type2' | 'type3' | 'type4' | 'type5' | 'type6';

// Starting points, not reconstructions of old thumbnails or model-specific hacks.
export const lightingPresets: Record<LightingMode, LightingSettings> = {
  type1: { mode: 'type1', ambient: 0.85, key: 1.3, fill: 0.55, rim: 0.34, toonSoftness: 0.72, darkClothesLift: 0.18 },
  type2: { mode: 'type2', ambient: 0.95, key: 1.1, fill: 0.65, rim: 0.2, toonSoftness: 0.8, darkClothesLift: 0.24 },
  type3: { mode: 'type3', ambient: 0.85, key: 1.3, fill: 0.55, rim: 0.2, toonSoftness: 0.72, darkClothesLift: 0.18 },
  type4: { mode: 'type4', ambient: 1.55, key: 1.35, fill: 0.55, rim: 0.32, toonSoftness: 0.55, darkClothesLift: 0.18 },
  // Exact light intensities used by the legacy thumbnail render. Its warm key
  // and cool fill/rim colors are restored by AvatarRenderer for this mode.
  type5: { mode: 'type5', ambient: 1.65, key: 1.35, fill: 0.55, rim: 0.32, toonSoftness: 0.72, darkClothesLift: 0.18 },
  // Neutral lighting for clothing; VrmLoader applies the classic warm/saturated
  // treatment only to skin, face and body materials.
  type6: { mode: 'type6', ambient: 0.85, key: 1.3, fill: 0.55, rim: 0.34, toonSoftness: 0.72, darkClothesLift: 0.18 }
};

export function matchingLightingPreset(lighting: LightingSettings): LightingMode | 'custom' {
  if (lighting.custom) return 'custom';
  return (Object.keys(lightingPresets) as LightingMode[]).find(mode => {
    const preset = lightingPresets[mode];
    return (lighting.mode ?? 'type1') === mode &&
      (['ambient', 'key', 'fill', 'rim', 'toonSoftness', 'darkClothesLift'] as const)
        .every(key => Math.abs(lighting[key] - preset[key]) < 1e-6);
  }) ?? 'custom';
}
