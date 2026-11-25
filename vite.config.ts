import { defineConfig, type Plugin } from 'vite';

// The project has no @types/node; this is all the config reads from the environment.
declare const process: { env: Record<string, string | undefined>; cwd(): string };

const root = process.cwd().replace(/\\/g, '/').toLowerCase();

type DevRequest = { url?: string; headers: Record<string, string | string[] | undefined> };
type DevResponse = { statusCode: number; setHeader(name: string, value: string): void; end(body: string): void };

/**
 * scripts/tauri-dev.mjs starts Vite on a free port with a per-run token and opens the app at
 * `/?app=<token>`. The first request stores the token in a cookie; anything without it (a browser
 * pointed at the port) gets 403. Plain `vite` without the token stays open for browser testing.
 */
function devAppOnly(): Plugin {
  const token = process.env.VTL_DEV_TOKEN;
  return {
    name: 'vtuber-lithing-dev-app-only',
    configureServer(server) {
      if (!token) return;
      server.middlewares.use((rawRequest, rawResponse, next) => {
        const request = rawRequest as unknown as DevRequest;
        const response = rawResponse as unknown as DevResponse;
        const url = new URL(request.url ?? '/', 'http://localhost');
        if (url.searchParams.get('app') === token) {
          response.setHeader('Set-Cookie', `vtl-dev=${token}; Path=/; HttpOnly; SameSite=Strict`);
          return next();
        }
        if (String(request.headers.cookie ?? '').split(/;\s*/).includes(`vtl-dev=${token}`)) return next();
        response.statusCode = 403;
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.end('This development server only serves the Vtuber-Lithing app.');
      });
    }
  };
}

export default defineConfig({
  clearScreen: false,
  plugins: [devAppOnly()],
  server: {
    // tauri-dev.mjs picks a free port; 1420 is only the default for a bare `vite`.
    port: Number(process.env.VTL_DEV_PORT) || 1420,
    strictPort: Boolean(process.env.VTL_DEV_PORT),
    // Loopback unless `tauri android dev` asks for the LAN address the device can reach.
    host: process.env.TAURI_DEV_HOST || '127.0.0.1',
    watch: {
      // Cargo and Gradle continuously replace native libraries while Android
      // builds. Watching those outputs on Windows can throw EBUSY and kill Vite.
      ignored: [
        '**/src-tauri/target/**',
        '**/src-tauri/gen/android/.gradle/**',
        '**/src-tauri/gen/android/build/**',
        '**/src-tauri/gen/android/app/build/**',
        '**/src-tauri/gen/android/app/src/main/jniLibs/**',
        // Sibling checkouts and outputs that live in this folder but are not part of the app:
        // their rebuilds would otherwise reload the app page. A dev extension is reloaded by
        // the app itself (VTUBER_LITHING_DEV_EXTENSIONS), not by Vite.
        // Anchored to this checkout so a worktree under .claude/ still watches its own sources.
        (path: string) => /^(public-release|vtuber-lithing-nsfw|vtuber-lithing-rust-native|personal|\.claude|\.streaming|builds)(\/|$)/.test(path.toLowerCase().replace(/\\/g, '/').slice(root.length).replace(/^\//, ''))
      ]
    }
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: { target: 'es2022', sourcemap: true }
});
