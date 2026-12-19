import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { AvatarRenderer } from './renderer';
import type { VrmLoader } from './vrm-loader';
import type { AvatarController } from './avatar-controller';
import { ManifestError, describeManifestError, manifestIncompatibility, pendingApproval, sdkIncompatibility, type ExtensionGrants, type ExtensionManifest } from './extensions';
import { createNetworkApi } from './extension-network';
import { hotkeysSupported, registerHotkey, unregisterHotkeys } from './extension-hotkeys';
import { appState, emitHostEvent, hostBus, setAppState } from './host-state';
import { findOutfit } from './outfit-sets';
import { closeModals, createOverlay, openModal, removeOverlays } from './sdk-ui';
import { isMobile } from '../android/platform';
import { SDK_VERSION } from '../sdk/version';
import type { Translate, TranslationKey } from '../locales';
import type {
  AvatarExpressionInfo, AvatarOutfitInfo, AvatarSnapshot, CollisionSpawnOptions, ExtensionCapability, HostEventMap, ModalHandle, ModalOptions, ModelOptions,
  OverlayOptions, PrimitiveOptions, Transform3D, VtuberTrackingExtensionApi, VtuberTrackingExtensionModule
} from '../sdk/types';

interface RuntimeResources {
  /** False once deactivation starts: nothing new may be created. */
  active: boolean;
  /** True once the cleanup finished. Until then the cleanup itself may still talk to the network. */
  disposed: boolean;
  cleanup?: () => void | Promise<void>;
  panels: Set<HTMLElement>;
  objects: Map<string, THREE.Object3D>;
  listeners: Set<() => void>;
  assetUrls: Set<string>;
  modals: Set<ModalHandle>;
  suspendHandlers: Set<() => void | Promise<void>>;
  resumeHandlers: Set<() => void>;
}

interface LocaleBundle {
  locale: string;
  availableLocales: string[];
  strings: Record<string, string>;
}

export interface ExtensionHostDeps {
  renderer: AvatarRenderer;
  loader: VrmLoader;
  controller: AvatarController;
  report(message: string, error?: boolean): void;
  spawnProjectile(options: CollisionSpawnOptions): void;
  getLocale(): string;
  /** Translator for the host's own strings (consent dialog, status messages). */
  t(): Translate;
  /** Shortcuts the application itself uses; extensions may not take them as global hotkeys. */
  appHotkeys(): string[];
  /** The avatar's imported .vrma animations (see vrm-animations-ui.ts). */
  animations?: { names(): string[]; play(name: string, loop?: boolean): boolean; stop(): void };
  /** The loaded avatar's outfits (see outfits-ui.ts); `wear('')` takes the outfit off. */
  outfits?: { list(): AvatarOutfitInfo[]; current(): string; wear(id: string): boolean };
  /** Stores what the user approved for a plugin. */
  saveGrants(id: string, grants: ExtensionGrants): void;
  /** Turns a plugin off as if the user had unticked it, optionally forgetting its consent. */
  disable(id: string, message: string, options?: { revokeConsent?: boolean }): void;
}

/** How long one extension's cleanup may take when the application closes or goes to the background. */
const shutdownTimeoutMs = 3000;

const capabilityLabels: Record<ExtensionCapability, TranslationKey> = {
  tracking: 'sdkCapabilityTracking',
  controls: 'sdkCapabilityControls',
  integration: 'sdkCapabilityIntegration',
  expressions: 'sdkCapabilityExpressions',
  network: 'sdkCapabilityNetwork',
  hotkeys: 'sdkCapabilityHotkeys',
  overlay: 'sdkCapabilityOverlay',
  'avatar-loader': 'sdkCapabilityAvatarLoader'
};

export class ExtensionRuntimeHost {
  private readonly runtimes = new Map<string, RuntimeResources>();
  /** Activation, deactivation and reloads run one after another. */
  private queue: Promise<void> = Promise.resolve();
  private readonly approvals = new Set<ModalHandle>();
  private closing = false;

  constructor(private readonly deps: ExtensionHostDeps) {
  }

  sync(manifests: ExtensionManifest[], globallyEnabled: boolean): Promise<void> {
    return this.run(() => this.syncNow(manifests, globallyEnabled));
  }

  emit<K extends keyof HostEventMap>(name: K, detail: HostEventMap[K]): void {
    emitHostEvent(name, detail);
  }

  dispose(): Promise<void> {
    return this.run(() => this.deactivateAll());
  }

  reload(manifests: ExtensionManifest[], globallyEnabled: boolean): Promise<void> {
    return this.run(async () => {
      await this.deactivateAll();
      await this.syncNow(manifests, globallyEnabled);
    });
  }

  /**
   * Window close or application exit: every extension gets up to three
   * seconds to finish its cleanup. Never rejects and never takes much longer
   * than that, so the window always closes.
   */
  async shutdown(): Promise<void> {
    this.closing = true;
    // A consent dialog waiting for an answer must not hold the window open.
    for (const approval of this.approvals) approval.close();
    const done = this.run(() => this.deactivateAll(shutdownTimeoutMs));
    await Promise.race([done, delay(shutdownTimeoutMs + 1500)]);
  }

  /** The Android app went to the background. */
  async suspend(): Promise<void> {
    if (appState().suspended) return;
    setAppState({ suspended: true });
    emitHostEvent('app-suspend', {});
    const handlers = [...this.runtimes.entries()].flatMap(([id, resources]) => [...resources.suspendHandlers].map((handler) => ({ id, handler })));
    await Promise.all(handlers.map(({ id, handler }) => withTimeout(Promise.resolve().then(handler), shutdownTimeoutMs).catch((error) => {
      console.error(`[Vtuber-Lithing SDK] Suspend handler failed for ${id}`, error);
    })));
  }

  resume(): void {
    if (!appState().suspended) return;
    setAppState({ suspended: false });
    emitHostEvent('app-resume', {});
    for (const [id, resources] of this.runtimes) {
      for (const handler of resources.resumeHandlers) {
        try { handler(); } catch (error) { console.error(`[Vtuber-Lithing SDK] Resume handler failed for ${id}`, error); }
      }
    }
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async syncNow(manifests: ExtensionManifest[], globallyEnabled: boolean): Promise<void> {
    if (this.closing) return;
    const runnable = manifests.filter((manifest) => globallyEnabled && manifest.enabled && manifest.type === 'plugin' && !manifest.bundled && manifest.installPath);
    const runnableIds = new Set(runnable.map((manifest) => manifest.id));

    for (const id of [...this.runtimes.keys()]) {
      if (!runnableIds.has(id)) {
        await this.deactivate(id);
      }
    }

    for (const manifest of runnable) {
      if (!this.runtimes.has(manifest.id)) {
        await this.activate(manifest);
      }
    }
  }

  private async deactivateAll(timeoutMs?: number): Promise<void> {
    await Promise.all([...this.runtimes.keys()].map((id) => this.deactivate(id, timeoutMs)));
  }

  private async activate(manifest: ExtensionManifest): Promise<void> {
    const t = this.deps.t();
    const tooNew = manifestIncompatibility(manifest);
    if (tooNew) {
      this.deps.report(describeManifestError(new ManifestError(tooNew), t, manifest.name), true);
      return;
    }
    const incompatible = sdkIncompatibility(manifest);
    if (incompatible) {
      const key: TranslationKey = incompatible.kind === 'newer' ? 'sdkNeedsNewerApp' : 'sdkIncompatible';
      this.deps.report(fill(t(key), { name: manifest.name, required: manifest.sdkVersion ?? '', available: SDK_VERSION }), true);
      return;
    }
    if (!manifest.sdkVersion) {
      console.warn(`[Vtuber-Lithing SDK] ${manifest.id} does not declare sdkVersion in its manifest; assuming ${SDK_VERSION}.`);
    }

    const resources: RuntimeResources = {
      active: true,
      disposed: false,
      panels: new Set<HTMLElement>(),
      objects: new Map<string, THREE.Object3D>(),
      listeners: new Set<() => void>(),
      assetUrls: new Set<string>(),
      modals: new Set<ModalHandle>(),
      suspendHandlers: new Set(),
      resumeHandlers: new Set()
    };

    try {
      const locales = await this.loadLocales(manifest);
      const pending = pendingApproval(manifest);
      if (pending) {
        const grants = await this.requestApproval(manifest, pending, locales);
        if (!grants) {
          if (!this.closing) this.deps.disable(manifest.id, fill(t('sdkApprovalDeclined'), { name: manifest.name }));
          return;
        }
        manifest = { ...manifest, grants };
        this.deps.saveGrants(manifest.id, grants);
      }
      this.runtimes.set(manifest.id, resources);
      const entry = this.resolveEntry(manifest);
      // A dev extension is rebuilt in place, so its URL changes per load to skip the module cache.
      const url = convertFileSrc(entry) + (manifest.dev ? `?v=${Date.now()}` : '');
      const imported = await import(/* @vite-ignore */ url);
      const extension = (imported.extension ?? imported.default ?? imported) as Partial<VtuberTrackingExtensionModule>;
      if (typeof extension.activate !== 'function') {
        throw new Error('The entry file must export extension.activate(api).');
      }
      const cleanup = await extension.activate(this.createApi(manifest, resources, locales));
      if (typeof cleanup === 'function') {
        resources.cleanup = cleanup;
      }
      this.deps.report(fill(t('sdkExtensionActive'), { name: manifest.name, version: SDK_VERSION }));
    } catch (error) {
      await this.deactivate(manifest.id);
      this.deps.report(`${manifest.name}: ${error instanceof Error ? error.message : String(error)}`, true);
    }
  }

  private async deactivate(id: string, timeoutMs?: number): Promise<void> {
    const resources = this.runtimes.get(id);
    if (!resources) {
      return;
    }
    this.runtimes.delete(id);
    resources.active = false;
    try {
      const cleanup = Promise.resolve().then(() => resources.cleanup?.());
      await (timeoutMs ? withTimeout(cleanup, timeoutMs) : cleanup);
    } catch (error) {
      console.error(`[Vtuber-Lithing SDK] Cleanup failed for ${id}`, error);
    }
    resources.disposed = true;
    for (const unsubscribe of resources.listeners) {
      unsubscribe();
    }
    for (const panel of resources.panels) {
      panel.remove();
    }
    syncPluginsTab();
    removeOverlays(id);
    closeModals(id, resources.modals);
    this.deps.controller.clearExtensionExpressions(id);
    await unregisterHotkeys(id);
    for (const object of resources.objects.values()) {
      disposeObject(object);
      object.removeFromParent();
    }
  }

  /** The host's own dialog: consent text from the extension's locales, then the hosts it wants to reach. */
  private async requestApproval(manifest: ExtensionManifest, pending: NonNullable<ReturnType<typeof pendingApproval>>, locales: LocaleBundle): Promise<ExtensionGrants | undefined> {
    const t = this.deps.t();
    const translate = (key: string) => locales.strings[key] ?? key;
    const content = document.createElement('div');
    // System-wide shortcuts are never granted where they cannot exist (Android, a plain browser): don't list them.
    const capabilities = (manifest.capabilities ?? []).filter((capability) => capability !== 'avatar-loader' && (capability !== 'hotkeys' || hotkeysSupported()));
    if (capabilities.length) {
      const heading = document.createElement('h2');
      heading.textContent = t('sdkApprovalPermissions');
      const list = document.createElement('ul');
      list.className = 'sdk-permission-list';
      for (const capability of capabilities) {
        const item = document.createElement('li');
        item.textContent = t(capabilityLabels[capability]);
        // Manifest format 1: the plugin's own words on why it needs this, from its locale files.
        const reasonKey = manifest.permissions?.reasons?.[capability];
        const reason = reasonKey ? locales.strings[reasonKey] : undefined;
        if (reason) {
          const note = document.createElement('small');
          note.className = 'sdk-permission-reason';
          note.textContent = reason;
          item.append(note);
        }
        list.append(item);
      }
      content.append(heading, list);
    }
    const hosts = manifest.network ?? [];
    if (hosts.length) {
      const heading = document.createElement('h2');
      heading.textContent = t('sdkApprovalNetwork');
      const list = document.createElement('ul');
      list.className = 'sdk-permission-list';
      for (const host of hosts) {
        const item = document.createElement('li');
        const code = document.createElement('code');
        code.textContent = host;
        item.append(code);
        list.append(item);
      }
      const hint = document.createElement('p');
      hint.textContent = t('sdkApprovalNetworkHint');
      content.append(heading, list, hint);
    }
    const consent = pending.consent;
    const options: ModalOptions = {
      badge: manifest.name,
      title: consent ? translate(consent.title) : fill(t('sdkApprovalTitle'), { name: manifest.name }),
      text: consent ? translate(consent.text) : t('sdkApprovalIntro'),
      content,
      confirmations: (consent?.confirmations ?? []).map((key) => ({ id: key, label: translate(key) })),
      actions: [{ id: 'cancel', label: t('sdkApprovalCancel') }, { id: 'enable', label: t('sdkApprovalEnable'), kind: 'primary' }]
    };
    const handle = openModal(options, { ok: t('sdkModalOk') }, `approval:${manifest.id}`);
    this.approvals.add(handle);
    const { action } = await handle.result;
    this.approvals.delete(handle);
    if (action !== 'enable') return undefined;
    return {
      network: [...new Set([...(manifest.grants?.network ?? []), ...hosts])],
      consent: manifest.consent ? { version: manifest.consent.version, acceptedAt: new Date().toISOString() } : manifest.grants?.consent,
      capabilities: [...new Set([...(manifest.grants?.capabilities ?? []), ...(manifest.capabilities ?? [])])]
    };
  }

  private createApi(manifest: ExtensionManifest, resources: RuntimeResources, locales: LocaleBundle): VtuberTrackingExtensionApi {
    const capabilities = new Set<ExtensionCapability>(manifest.capabilities ?? []);
    const requireCapability = (capability: ExtensionCapability): void => {
      if (!capabilities.has(capability)) {
        throw new Error(`Capability '${capability}' is required.`);
      }
    };
    const requireReadOutfits = (): void => {
      if (!capabilities.has('tracking') && !capabilities.has('expressions')) throw new Error(`Capability 'expressions' is required.`);
    };
    const requireActive = (): void => {
      if (!resources.active) {
        throw new Error('The extension is no longer active.');
      }
    };
    const storagePrefix = `kyntrum-extension:${manifest.id}:`;
    const { loader, controller, renderer } = this.deps;
    const deps = this.deps;
    const approvedHosts = Object.freeze((manifest.network ?? []).filter((host) => manifest.grants?.network?.includes(host)));
    const network = createNetworkApi(() => approvedHosts);
    const t = (key: TranslationKey, variables: Record<string, string> = {}) => fill(deps.t()(key), { name: manifest.name, ...variables });
    const expressions = (): AvatarExpressionInfo[] => loader.getExpressions().map((expression) => ({ name: expression.name, kind: expression.type }));
    const translate = (key: string, variables: Record<string, string | number> = {}): string => {
      const template = locales.strings[key] ?? key;
      return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name: string) => {
        return Object.prototype.hasOwnProperty.call(variables, name) ? String(variables[name]) : match;
      });
    };
    const handler = <T extends (...args: never[]) => unknown>(set: Set<T>, callback: T): (() => void) => {
      if (typeof callback !== 'function') throw new Error('A handler function is required.');
      set.add(callback);
      return () => { set.delete(callback); };
    };

    return {
      sdkVersion: SDK_VERSION,
      extension: Object.freeze({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        capabilities: Object.freeze([...capabilities]),
        network: approvedHosts,
        consent: manifest.consent && manifest.grants?.consent ? Object.freeze({ ...manifest.grants.consent }) : undefined,
        disable(reason?: string): void {
          if (!resources.active) return;
          deps.disable(manifest.id, reason ? t('sdkDisabledReason', { reason: String(reason) }) : t('sdkDisabledSelf'));
        },
        revokeConsent(reason?: string): void {
          if (!resources.active) return;
          deps.disable(manifest.id, reason ? t('sdkConsentRevokedReason', { reason: String(reason) }) : t('sdkConsentRevoked'), { revokeConsent: true });
        }
      }),
      capabilities: {
        has(capability: ExtensionCapability): boolean {
          return capabilities.has(capability);
        },
        require(capability: ExtensionCapability): void {
          requireCapability(capability);
        }
      },
      i18n: {
        locale: locales.locale,
        availableLocales: locales.availableLocales,
        has(key: string): boolean {
          return Object.prototype.hasOwnProperty.call(locales.strings, key);
        },
        t: translate
      },
      app: {
        platform: isMobile() ? 'mobile' : 'desktop',
        state: () => appState(),
        onSuspend: (callback) => handler(resources.suspendHandlers, callback),
        onResume: (callback) => handler(resources.resumeHandlers, callback)
      },
      ui: {
        createPanel: (title: string): HTMLElement => {
          requireCapability('controls');
          requireActive();
          const panel = document.createElement('section');
          panel.className = 'sdk-extension-panel';
          // Third-party plugins get their own tab, apart from the bundled modules. The
          // phone's bottom bar has no room for it, so there they join the Modules tab.
          panel.dataset.panel = isMobile() ? 'modules' : 'plugins';
          panel.hidden = !document.querySelector(`[data-sidebar-tab="${panel.dataset.panel}"]`)?.classList.contains('active');
          const heading = document.createElement('h3');
          heading.textContent = title;
          panel.append(heading);
          document.querySelector('.sidebar')?.append(panel);
          resources.panels.add(panel);
          syncPluginsTab();
          return panel;
        },
        overlay: (options?: OverlayOptions) => {
          requireCapability('overlay');
          requireActive();
          return createOverlay(manifest.id, options);
        },
        modal: (options: ModalOptions) => {
          requireCapability('overlay');
          requireActive();
          if (!options || typeof options.title !== 'string') throw new Error('modal() needs a title.');
          const handle = openModal(options, { ok: deps.t()('sdkModalOk') }, manifest.id);
          resources.modals.add(handle);
          void handle.result.then(() => resources.modals.delete(handle));
          return handle;
        }
      },
      events: {
        emit<T>(name: string, detail?: T): void {
          requireCapability('integration');
          hostBus.dispatchEvent(new CustomEvent(name, { detail }));
        },
        on<T>(name: string, listener: (detail: T) => void): () => void {
          requireCapability('integration');
          const eventHandler = (event: Event): void => listener((event as CustomEvent<T>).detail);
          hostBus.addEventListener(name, eventHandler);
          const unsubscribe = (): void => {
            hostBus.removeEventListener(name, eventHandler);
            resources.listeners.delete(unsubscribe);
          };
          resources.listeners.add(unsubscribe);
          return unsubscribe;
        }
      },
      storage: {
        get<T>(key: string, fallback?: T): T | undefined {
          const value = localStorage.getItem(storagePrefix + safeKey(key));
          if (value === null) {
            return fallback;
          }
          try {
            return JSON.parse(value) as T;
          } catch {
            return fallback;
          }
        },
        set<T>(key: string, value: T): void {
          localStorage.setItem(storagePrefix + safeKey(key), JSON.stringify(value));
        },
        remove(key: string): void {
          localStorage.removeItem(storagePrefix + safeKey(key));
        }
      },
      assets: {
        url: (relativePath: string): string => {
          requireCapability('integration');
          const url = this.resolveAssetUrl(manifest, relativePath);
          resources.assetUrls.add(url);
          return url;
        }
      },
      avatar: {
        snapshot: (): AvatarSnapshot => {
          requireCapability('tracking');
          const vrm = loader.vrm;
          const meta = vrm?.meta as { name?: string; title?: string } | undefined;
          return {
            loaded: Boolean(vrm),
            name: meta?.name ?? meta?.title,
            expressions: loader.getExpressions().map((expression) => expression.name)
          };
        },
        expressions: (): AvatarExpressionInfo[] => {
          if (!capabilities.has('tracking') && !capabilities.has('expressions')) {
            throw new Error(`Capability 'expressions' is required.`);
          }
          return expressions();
        },
        setExpression: (name: string, weight = 1): boolean => {
          requireCapability('expressions');
          if (typeof name !== 'string' || !name || name === 'neutral') throw new Error('setExpression() needs an expression name.');
          if (typeof weight !== 'number' || !Number.isFinite(weight)) throw new Error('The weight must be a number between 0 and 1.');
          // Releasing (weight 0) stays allowed during the cleanup.
          if (weight > 0) requireActive();
          controller.setExtensionExpression(manifest.id, name, weight);
          return expressions().some((expression) => expression.name === name);
        },
        clearExpression: (name?: string): void => {
          requireCapability('expressions');
          controller.clearExtensionExpressions(manifest.id, name);
        },
        animations: (): string[] => {
          requireCapability('expressions');
          return deps.animations?.names() ?? [];
        },
        playAnimation: (name: string, options?: { loop?: boolean }): boolean => {
          requireCapability('expressions');
          requireActive();
          if (typeof name !== 'string' || !name) throw new Error('playAnimation() needs an animation name.');
          return deps.animations?.play(name, typeof options?.loop === 'boolean' ? options.loop : undefined) ?? false;
        },
        stopAnimation: (): void => {
          requireCapability('expressions');
          deps.animations?.stop();
        },
        outfits: (): AvatarOutfitInfo[] => {
          requireReadOutfits();
          return deps.outfits?.list().map((outfit) => ({ ...outfit })) ?? [];
        },
        outfit: (): AvatarOutfitInfo | null => {
          requireReadOutfits();
          const current = deps.outfits?.current();
          const worn = current ? deps.outfits?.list().find((outfit) => outfit.id === current) : undefined;
          return worn ? { ...worn } : null;
        },
        wearOutfit: (idOrName: string): boolean => {
          requireCapability('expressions');
          requireActive();
          if (typeof idOrName !== 'string' || !idOrName.trim()) throw new Error('wearOutfit() needs an outfit id or name.');
          const outfit = findOutfit(deps.outfits?.list() ?? [], idOrName);
          return outfit ? deps.outfits?.wear(outfit.id) ?? false : false;
        },
        takeOffOutfit: (): boolean => {
          requireCapability('expressions');
          requireActive();
          return deps.outfits?.wear('') ?? false;
        }
      },
      scene: {
        addPrimitive: (options: PrimitiveOptions): string => {
          requireCapability('integration');
          requireActive();
          const object = createPrimitive(options);
          const id = crypto.randomUUID();
          resources.objects.set(id, object);
          renderer.scene.add(object);
          return id;
        },
        addModel: async (assetUrl: string, options: ModelOptions = {}): Promise<string> => {
          requireCapability('integration');
          requireActive();
          if (!resources.assetUrls.has(assetUrl)) {
            throw new Error('Models must use a URL returned by api.assets.url().');
          }
          const model = (await new GLTFLoader().loadAsync(assetUrl)).scene;
          const object = new THREE.Group();
          object.add(model);
          if (options.normalize !== false) {
            normalizeObject(model);
          }
          applyObjectTransform(object, options);
          if (!resources.active) {
            disposeObject(object);
            throw new Error('The extension is no longer active.');
          }
          const id = crypto.randomUUID();
          resources.objects.set(id, object);
          renderer.scene.add(object);
          return id;
        },
        setTransform: (objectId: string, transform: Transform3D): void => {
          requireCapability('integration');
          const object = resources.objects.get(objectId);
          if (!object) {
            throw new Error(`Unknown scene object: ${objectId}`);
          }
          applyObjectTransform(object, transform);
        },
        setVisible: (objectId: string, visible: boolean): void => {
          requireCapability('integration');
          const object = resources.objects.get(objectId);
          if (!object) {
            throw new Error(`Unknown scene object: ${objectId}`);
          }
          object.visible = visible;
        },
        remove: (objectId: string): void => {
          const object = resources.objects.get(objectId);
          if (!object) {
            return;
          }
          resources.objects.delete(objectId);
          disposeObject(object);
          object.removeFromParent();
        }
      },
      collisions: {
        spawn(options): void {
          requireCapability('integration');
          deps.spawnProjectile(options ?? {});
        }
      },
      network: {
        request: (options) => {
          requireCapability('network');
          // Allowed during the cleanup, which typically tells a device to stop.
          if (resources.disposed) throw new Error('The extension is no longer active.');
          return network.request(options);
        },
        isAllowed: (url) => {
          requireCapability('network');
          return network.isAllowed(url);
        }
      },
      hotkeys: {
        supported: hotkeysSupported(),
        register: async (accelerator, callback, options) => {
          requireCapability('hotkeys');
          requireActive();
          const registration = await registerHotkey(manifest.id, accelerator, callback, options, deps.appHotkeys);
          // Deactivated while the OS was registering it: give it straight back.
          if (registration.ok && !resources.active) await registration.unregister();
          return registration;
        },
        unregisterAll: async () => {
          requireCapability('hotkeys');
          await unregisterHotkeys(manifest.id);
        }
      },
      log(message: string, data?: unknown): void {
        console.info(`[Vtuber-Lithing Extension: ${manifest.id}] ${message}`, data ?? '');
      }
    };
  }

  private resolveEntry(manifest: ExtensionManifest): string {
    const root = manifest.installPath;
    const entry = manifest.entry ?? 'index.js';
    if (!root || !/^[a-zA-Z0-9_./-]+\.(m?js)$/.test(entry) || entry.includes('..') || entry.startsWith('/')) {
      throw new Error('Invalid extension entry path.');
    }
    return `${root.replace(/[\\/]$/, '')}/${entry.replace(/\\/g, '/')}`;
  }

  private resolveAssetUrl(manifest: ExtensionManifest, relativePath: string): string {
    const root = manifest.installPath;
    if (!root || !/^[a-zA-Z0-9_./-]+$/.test(relativePath) || relativePath.includes('..') || relativePath.startsWith('/')) {
      throw new Error('Invalid extension asset path.');
    }
    return convertFileSrc(`${root.replace(/[\\/]$/, '')}/${relativePath}`);
  }

  private async loadLocales(manifest: ExtensionManifest): Promise<LocaleBundle> {
    const locale = this.deps.getLocale();
    const directory = manifest.locales;
    if (!directory || !manifest.installPath) {
      return { locale, availableLocales: [], strings: {} };
    }
    const availableLocales: string[] = [];
    const english = await this.fetchLocale(manifest.installPath, directory, 'en');
    if (english) {
      availableLocales.push('en');
    }
    const selected = locale === 'en' ? undefined : await this.fetchLocale(manifest.installPath, directory, locale);
    if (selected) {
      availableLocales.push(locale);
    }
    return {
      locale,
      availableLocales,
      strings: { ...(english ?? {}), ...(selected ?? {}) }
    };
  }

  private async fetchLocale(root: string, directory: string, locale: string): Promise<Record<string, string> | undefined> {
    if (!/^[a-zA-Z0-9_./-]+$/.test(directory) || directory.includes('..') || directory.startsWith('/')) {
      throw new Error('Invalid locales directory.');
    }
    try {
      const url = convertFileSrc(`${root.replace(/[\\/]$/, '')}/${directory}/${locale}.json`);
      const response = await fetch(url);
      if (!response.ok) {
        return undefined;
      }
      const parsed = await response.json() as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
      }
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    } catch {
      return undefined;
    }
  }
}

/** Shows the Plugins tab only while some plugin has a panel, leaving it if it empties. */
function syncPluginsTab(): void {
  const tab = document.querySelector<HTMLButtonElement>('#plugins-tab');
  if (!tab) return;
  const hasPanels = document.querySelector('.sdk-extension-panel[data-panel="plugins"]') !== null;
  tab.hidden = !hasPanels;
  if (!hasPanels && tab.classList.contains('active')) document.querySelector<HTMLButtonElement>('[data-sidebar-tab="modules"]')?.click();
}

function fill(template: string, variables: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z]+)\}/g, (match, name: string) => variables[name] ?? match);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([promise, delay(ms).then(() => {
    console.warn(`[Vtuber-Lithing SDK] An extension did not finish within ${ms} ms; continuing.`);
    return undefined;
  })]);
}

function safeKey(key: string): string {
  if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(key)) {
    throw new Error('Storage keys may only contain letters, numbers, dot, dash and underscore.');
  }
  return key;
}

function createPrimitive(options: PrimitiveOptions): THREE.Mesh {
  const geometry = options.kind === 'sphere' ? new THREE.SphereGeometry(0.1, 16, 12)
    : options.kind === 'cone' ? new THREE.ConeGeometry(0.1, 0.22, 16)
    : options.kind === 'torus' ? new THREE.TorusGeometry(0.11, 0.035, 10, 24)
    : new THREE.BoxGeometry(0.18, 0.18, 0.18);
  const color = /^#[0-9a-f]{6}$/i.test(options.color ?? '') ? options.color : '#806cf0';
  const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
  applyObjectTransform(object, { position: options.position ?? [0, 1, 0], rotation: options.rotation, scale: options.scale });
  return object;
}

function applyObjectTransform(object: THREE.Object3D, transform: Transform3D): void {
  if (transform.position) {
    object.position.fromArray(transform.position);
  }
  if (transform.rotation) {
    object.rotation.set(transform.rotation[0], transform.rotation[1], transform.rotation[2], 'XYZ');
  }
  if (typeof transform.scale === 'number') {
    object.scale.setScalar(THREE.MathUtils.clamp(transform.scale, 0.001, 100));
  } else if (transform.scale) {
    object.scale.fromArray(transform.scale);
  }
}

function normalizeObject(object: THREE.Object3D): void {
  object.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(object);
  if (bounds.isEmpty()) {
    return;
  }
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const largest = Math.max(size.x, size.y, size.z, 0.0001);
  object.position.copy(center).multiplyScalar(-1 / largest);
  object.scale.setScalar(1 / largest);
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) {
      return;
    }
    child.geometry.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) {
      material.dispose();
    }
  });
}
