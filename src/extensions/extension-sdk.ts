import * as THREE from 'three';
import type { AvatarRenderer } from '../app/renderer';
import type { VrmLoader } from '../app/vrm-loader';
import type { Translate } from '../locales';
import { SDK_VERSION } from '../sdk/version';
import { moduleSummary } from './module-ui';

const counterKey = 'kyntrum-sdk-example-counter';

export class ExtensionSdkExplorer {
  private readonly panel = document.createElement('details');
  private demoObject?: THREE.Mesh;
  private eventCount = 0;
  private readonly exampleEvent = () => { this.eventCount++; this.updateOutput(`CustomEvent: ${this.eventCount}`); };

  constructor(private readonly renderer: AvatarRenderer, private readonly loader: VrmLoader, private readonly t: Translate) {
    this.panel.className = 'sdk-panel';
    this.panel.dataset.panel = 'modules';
    this.panel.hidden = !document.querySelector('[data-sidebar-tab="modules"]')?.classList.contains('active');
    this.panel.innerHTML = `${moduleSummary('Vtuber Tracking SDK Explorer', `SDK ${SDK_VERSION}`)}
      <p class="hint">${t('extensionSdkInfo')}</p>
      <div class="sdk-capabilities">
        <span>manifest.json</span><span>UI panels</span><span>i18n</span><span>Scene API</span><span>Avatar snapshot</span><span>Events</span><span>Storage</span><span>Expressions</span><span>Network</span><span>Hotkeys</span><span>Overlays</span><span>Dependencies</span><span>ESM entry</span>
      </div>
      <h4 class="module-heading">${t('sdkExampleStructure')}</h4><pre>my-extension/
├── manifest.json
├── dist/
│   └── index.js
├── src/
├── README.md
├── assets/
└── locales/
    ├── en.json
    ├── es.json
    ├── pt.json
    └── ja.json</pre>
      <h4 class="module-heading">${t('sdkLiveExamples')}</h4>
      <div class="sdk-actions module-add-grid"><button data-sdk-scene>${t('sdkSceneExample')}</button><button data-sdk-avatar>${t('sdkAvatarExample')}</button><button data-sdk-event>${t('sdkEventExample')}</button><button data-sdk-storage>${t('sdkStorageExample')}</button></div>
      <output class="module-output" data-sdk-output>${t('sdkReady')}</output>
      <h4 class="module-heading">manifest.json</h4><pre>{
  "$schema": "./node_modules/vtuber-lithing-sdk/manifest.schema.json",
  "manifestVersion": 1,
  "id": "com.example.my-module",
  "name": "My module",
  "version": "1.0.0",
  "type": "plugin",
  "sdkVersion": "1.2.0",
  "entry": "dist/index.js",
  "locales": "locales",
  "author": { "name": "Your Name", "url": "https://example.com" },
  "homepage": "https://example.com/my-module",
  "license": "MIT",
  "icon": "assets/icon.svg",
  "capabilities": ["controls", "integration"],
  "dependencies": []
}</pre>
      <h4 class="module-heading">Runtime</h4><pre>export const extension = {
  activate(api) {
    const panel = api.ui.createPanel('My module');
    const title = api.i18n.t('panel.title');
    const objectId = api.scene.addPrimitive({
      kind: 'box',
      position: [0, 1, 0]
    });
    const off = api.events.on('avatar-loaded', () =&gt; {
      api.log('Avatar loaded');
    });
    api.storage.set('enabled', true);
    return () =&gt; {
      off();
      api.scene.remove(objectId);
      panel.remove();
    };
  }
};</pre>
      <p class="sdk-warning hint">${t('sdkBundledNotice')}</p>`;
    document.querySelector('.sidebar')?.append(this.panel);
    window.addEventListener('kyntrum:sdk-example', this.exampleEvent);
    this.panel.addEventListener('click', (event) => this.onClick(event));
  }

  dispose(): void {
    window.removeEventListener('kyntrum:sdk-example', this.exampleEvent);
    this.demoObject?.geometry.dispose();
    (this.demoObject?.material as THREE.Material | undefined)?.dispose();
    this.demoObject?.removeFromParent();
    this.panel.remove();
  }

  private onClick(event: Event): void {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.hasAttribute('data-sdk-scene')) this.toggleSceneObject();
    if (button.hasAttribute('data-sdk-avatar')) this.inspectAvatar();
    if (button.hasAttribute('data-sdk-event')) window.dispatchEvent(new CustomEvent('kyntrum:sdk-example', { detail: { source: 'Extension SDK Explorer' } }));
    if (button.hasAttribute('data-sdk-storage')) {
      const count = Number(localStorage.getItem(counterKey) ?? 0) + 1;
      localStorage.setItem(counterKey, String(count));
      this.updateOutput(`Storage: ${count}`);
    }
  }

  private toggleSceneObject(): void {
    if (this.demoObject) {
      this.demoObject.visible = !this.demoObject.visible;
    } else {
      this.demoObject = new THREE.Mesh(new THREE.TorusKnotGeometry(0.11, 0.035, 48, 8), new THREE.MeshStandardMaterial({ color: 0x8a6dff, roughness: 0.38 }));
      this.demoObject.position.set(0.55, 1.25, 0.25);
      this.demoObject.name = 'SDKExampleObject';
      this.renderer.scene.add(this.demoObject);
    }
    this.updateOutput(`THREE.Scene: ${this.demoObject.visible ? 'ON' : 'OFF'}`);
  }

  private inspectAvatar(): void {
    const vrm = this.loader.vrm;
    const bones = vrm?.humanoid ? ['head', 'chest', 'hips', 'leftHand', 'rightHand'].filter((bone) => vrm.humanoid?.getNormalizedBoneNode(bone as 'head')).length : 0;
    const meta = vrm?.meta as { name?: string; title?: string } | undefined;
    this.updateOutput(vrm ? `VRM: ${meta?.name ?? meta?.title ?? 'Avatar'} · ${bones} API bones` : this.t('loadAvatarFirst'));
  }

  private updateOutput(message: string): void {
    const output = this.panel.querySelector<HTMLOutputElement>('[data-sdk-output]');
    if (output) output.textContent = message;
  }
}

