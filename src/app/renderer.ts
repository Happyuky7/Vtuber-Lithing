import * as THREE from 'three';
import type { BackgroundMode, CameraFraming, LightingSettings, Quality } from './settings';

/** Neutral viewport gray shared by avatar previews and 3D editing tools. */
export const NEUTRAL_VIEWPORT_BACKGROUND = '#505050';

export class AvatarRenderer {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 100);
  readonly renderer: THREE.WebGLRenderer;
  private quality: Quality = 'medium';
  private pixelRatioCap = 1;
  /** Fraction of the quality's size actually rendered (the automatic performance level lowers it). */
  private renderScale = 1;
  private backgroundMode: BackgroundMode = 'chroma';
  private backgroundColor = '#00ff00';
  private readonly ambientLight: THREE.AmbientLight;
  private readonly hemisphereLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, powerPreference: WebGLPowerPreference = 'high-performance') {
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Keep the original tone mapping with the restored lighting preset.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1;
    // Keep the backing buffer predictable. DPI scaling above 1 made Medium silently render near 2K.
    this.renderer.setPixelRatio(this.pixelRatioCap);
    this.renderer.setSize(1280, 720, false);
    this.renderer.domElement.id = 'avatar-canvas';
    container.append(this.renderer.domElement);

    this.camera.position.set(0, 0.9, 2.55);
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
    // Neutral lights preserve the texture and MToon palette. The previous warm
    // key/sky shifted neutral black hair toward brown.
    this.hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x80838d, 0.85 * 0.38);
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
    this.fillLight = new THREE.DirectionalLight(0xffffff, 0.55);
    this.rimLight = new THREE.DirectionalLight(0xffffff, 0.34);
    this.keyLight.position.set(1.35, 2.35, 3.4);
    this.fillLight.position.set(-2.4, 1.35, 2.65);
    this.rimLight.position.set(0.2, 2.5, -2.8);
    this.scene.add(this.ambientLight, this.hemisphereLight, this.keyLight, this.fillLight, this.rimLight);
    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(container);
    this.resize();
  }

  setBackground(mode: BackgroundMode, color: string): void {
    this.backgroundMode = mode;
    this.backgroundColor = color;
    this.applyBackground();
  }

  attach(container: HTMLElement): void {
    container.append(this.renderer.domElement);
    this.resizeObserver.disconnect();
    this.resizeObserver.observe(container);
    this.applyBackground();
    this.resize();
  }

  setQuality(quality: Quality): void {
    if (this.quality === quality) return;
    this.quality = quality;
    this.renderer.setPixelRatio(this.pixelRatioCap);
    this.resize();
  }

  /**
   * Desktop keeps a 1:1 backing buffer, but a phone reports a devicePixelRatio
   * around 3, so rendering at CSS size and letting the compositor upscale is
   * what makes the avatar look soft there.
   */
  setPixelRatioCap(cap: number): void {
    const next = Math.max(1, Math.min(3, cap));
    if (this.pixelRatioCap === next) return;
    this.pixelRatioCap = next;
    this.renderer.setPixelRatio(next);
    this.resize();
  }

  /** Renders at `scale` (0.5-1) of the usual size and lets the page stretch it: the cheapest relief for a busy GPU. */
  setRenderScale(scale: number): void {
    const next = Math.max(0.5, Math.min(1, scale));
    if (this.renderScale === next) return;
    this.renderScale = next;
    this.resize();
  }

  setCameraFraming(framing: CameraFraming): void {
    this.camera.fov = framing.fov;
    this.camera.position.set(0, framing.height, framing.distance);
    this.camera.lookAt(0, framing.height, 0);
    this.camera.updateProjectionMatrix();
    this.resize();
  }

  setLighting(lighting: LightingSettings): void {
    const classicThumbnail = lighting.mode === 'type5';
    // Legacy thumbnails used a warm key and cool secondary lights. Recreating
    // the palette here matters more than copying the saved intensity sliders,
    // which were never the values used by that old capture path.
    this.hemisphereLight.color.set(classicThumbnail ? 0xfff7ed : 0xffffff);
    this.hemisphereLight.groundColor.set(classicThumbnail ? 0x6f7f9f : 0x80838d);
    this.keyLight.color.set(classicThumbnail ? 0xfff4e6 : 0xffffff);
    this.fillLight.color.set(classicThumbnail ? 0xd9e8ff : 0xffffff);
    this.rimLight.color.set(classicThumbnail ? 0xeaf2ff : 0xffffff);
    // The legacy capture copied a linear render target directly into an sRGB
    // image. That accidental conversion is the source of its noticeably deeper
    // blacks and stronger palette, so type 5 deliberately recreates it.
    this.renderer.outputColorSpace = classicThumbnail ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
    this.renderer.toneMappingExposure = classicThumbnail ? 1.08 : 1;
    this.ambientLight.intensity = lighting.ambient;
    this.hemisphereLight.intensity = classicThumbnail ? 0.5 : lighting.ambient * 0.38;
    this.keyLight.intensity = lighting.key;
    this.fillLight.intensity = lighting.fill;
    this.rimLight.intensity = lighting.rim;
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  captureThumbnail(width = 240, height = 180): string | undefined {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    // Copy the displayed output synchronously: it already includes tone mapping
    // and linear-to-sRGB conversion. Raw render-target bytes do not, and storing
    // them directly in ImageData caused dark thumbnails and lighting workarounds.
    const previous = this.renderer.getRenderTarget();
    try {
      this.renderer.setRenderTarget(null);
      this.render();
      const source = this.renderer.domElement;
      const scale = Math.min(width / source.width, height / source.height);
      const drawWidth = source.width * scale;
      const drawHeight = source.height * scale;
      context.drawImage(source, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
    } finally {
      this.renderer.setRenderTarget(previous);
    }
    return canvas.toDataURL('image/png');
  }

  dispose(): void {
    window.removeEventListener('resize', this.resize);
    this.resizeObserver.disconnect();
    this.renderer.dispose();
  }

  private applyBackground(): void {
    // The avatar remains transparent so secondary outputs can reuse this render.
    this.renderer.setClearColor(0x000000, 0);
    const stage = this.renderer.domElement.closest<HTMLElement>('.stage');
    if (stage) stage.style.background = this.backgroundMode === 'transparent' ? 'transparent' : this.backgroundColor;
  }

  private resize(): void {
    const parent = this.renderer.domElement.parentElement;
    if (!parent) return;
    const width = Math.max(1, parent.clientWidth);
    const height = Math.max(1, parent.clientHeight);
    const maxWidth = this.quality === 'low' ? 854 : this.quality === 'high' ? 1920 : 1280;
    const scale = Math.min(1, maxWidth / width) * this.renderScale;
    this.renderer.setSize(Math.round(width * scale), Math.round(height * scale), false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }
}
