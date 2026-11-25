import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { HotkeyFailureReason, HotkeyOptions, HotkeyRegistration } from '../sdk/types';
import { isMobile } from '../android/platform';

/**
 * Global hotkeys for extensions (`api.hotkeys`). The shortcuts are registered
 * natively (src-tauri/src/extension_hotkeys.rs); presses come back as
 * `extension-hotkey` events and are routed to the owner here.
 */

interface Binding { owner: string; accelerator: string; key: string; id: number; handler: () => void; onRelease?: () => void; }

const bindings = new Map<number, Binding>();
let unlisten: Promise<UnlistenFn> | undefined;

export function hotkeysSupported(): boolean {
  return '__TAURI_INTERNALS__' in window && !isMobile();
}

/** Order-insensitive, case-insensitive form used to detect conflicts before asking the OS. */
export function acceleratorKey(accelerator: string): string {
  const aliases: Record<string, string> = { ctrl: 'control', cmd: 'super', command: 'super', option: 'alt', commandorcontrol: 'control', cmdorctrl: 'control', cmdorcontrol: 'control', commandorctrl: 'control' };
  const parts = accelerator.split('+').map((part) => part.trim().toLowerCase()).filter(Boolean).map((part) => aliases[part] ?? part);
  const key = parts.pop() ?? '';
  return [...new Set(parts)].sort().concat(key).join('+');
}

function ensureListener(): void {
  unlisten ??= listen<{ id: number; state: 'pressed' | 'released' }>('extension-hotkey', (event) => {
    const binding = bindings.get(event.payload.id);
    if (!binding) return;
    try {
      if (event.payload.state === 'pressed') binding.handler();
      else binding.onRelease?.();
    } catch (error) {
      console.error(`[Vtuber-Lithing SDK] Hotkey handler failed for ${binding.owner}`, error);
    }
  });
}

function failure(accelerator: string, reason: HotkeyFailureReason, message: string): HotkeyRegistration {
  return { ok: false, accelerator, reason, message };
}

export async function registerHotkey(owner: string, accelerator: string, handler: () => void, options: HotkeyOptions | undefined, appHotkeys: () => string[]): Promise<HotkeyRegistration> {
  if (typeof accelerator !== 'string' || !accelerator.trim() || typeof handler !== 'function') return failure(String(accelerator), 'invalid', 'An accelerator and a handler are required.');
  if (!hotkeysSupported()) return failure(accelerator, 'unsupported', 'Global hotkeys are only available in the desktop application.');
  const key = acceleratorKey(accelerator);
  const existing = [...bindings.values()].find((binding) => binding.key === key);
  if (existing) {
    return existing.owner === owner
      ? failure(accelerator, 'duplicate', 'This extension already registered the shortcut.')
      : failure(accelerator, 'extension', 'Another extension registered the shortcut.');
  }
  if (appHotkeys().some((hotkey) => acceleratorKey(hotkey) === key)) return failure(accelerator, 'app', 'The shortcut is one of the application\'s own shortcuts.');
  try {
    const info = await invoke<{ id: number; accelerator: string }>('extension_hotkey_register', { accelerator });
    ensureListener();
    const binding: Binding = { owner, accelerator: info.accelerator, key, id: info.id, handler, onRelease: options?.onRelease };
    bindings.set(info.id, binding);
    return {
      ok: true,
      accelerator: info.accelerator,
      unregister: async () => {
        if (bindings.get(binding.id) !== binding) return;
        bindings.delete(binding.id);
        await invoke('extension_hotkey_unregister', { accelerator: binding.accelerator }).catch(() => undefined);
      }
    };
  } catch (error) {
    const text = String(error);
    const match = /^(invalid|taken|unsupported): ([\s\S]*)$/.exec(text);
    return failure(accelerator, (match?.[1] as HotkeyFailureReason | undefined) ?? 'taken', match?.[2] ?? text);
  }
}

export async function unregisterHotkeys(owner: string): Promise<void> {
  const owned = [...bindings.values()].filter((binding) => binding.owner === owner);
  for (const binding of owned) bindings.delete(binding.id);
  await Promise.all(owned.map((binding) => invoke('extension_hotkey_unregister', { accelerator: binding.accelerator }).catch(() => undefined)));
}
