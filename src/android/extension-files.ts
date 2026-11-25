/**
 * Extension ZIPs on Android. Like avatars (see avatar-files.ts), the picker
 * hands the WebView a `content://` file with no filesystem path, so the bytes
 * are read here and sent to Rust, which unpacks them into
 * Documents/Vtuber-Lithing/Extensions.
 */

/** The WebView's native picker. Resolves undefined when the user backs out. */
export function pickExtensionZip(): Promise<File | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,application/zip,application/x-zip-compressed,application/octet-stream';
    input.style.display = 'none';
    document.body.append(input);

    let settled = false;
    const finish = (file: File | undefined) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0]));
    // Chromium fires `cancel` when the picker is dismissed.
    input.addEventListener('cancel', () => finish(undefined));
    input.click();
  });
}
