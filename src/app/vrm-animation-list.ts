/**
 * The VRM Animation (.vrma) clips saved with an avatar profile (AppSettings.vrmAnimations).
 * Kept apart from the player so settings.ts does not pull in three.js.
 */
export interface VrmAnimationEntry {
  id: string;
  /** Shown in the list and used by extensions (`avatar.playAnimation(name)`). */
  name: string;
  /** A `library://` path, a file on disk, or Android's `idb://` path. */
  path: string;
  /** Plays it when pressed (see vrm-animations-ui.ts); empty when unassigned. */
  hotkey: string;
  /** Repeats until stopped instead of playing once. */
  loop: boolean;
}

export function normalizeVrmAnimations(value: unknown): VrmAnimationEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: VrmAnimationEntry[] = [];
  for (const item of value as Array<Partial<VrmAnimationEntry> | null>) {
    if (!item || typeof item.path !== 'string' || !item.path) continue;
    entries.push({
      id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : animationNameFromPath(item.path),
      path: item.path,
      hotkey: typeof item.hotkey === 'string' ? item.hotkey : '',
      loop: item.loop === true
    });
  }
  return entries.slice(0, 100);
}

/** "C:/Motions/Wave_01.vrma" → "Wave_01". */
export function animationNameFromPath(path: string): string {
  const file = path.split(/[\\/]/).pop() ?? path;
  return file.replace(/\.vrma$/i, '').slice(0, 80) || 'Animation';
}
