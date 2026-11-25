type WorkerMessage =
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number; backgroundColor: string; mirror: boolean }
  | { type: 'options'; backgroundColor: string; mirror: boolean }
  | { type: 'background'; bitmap?: ImageBitmap }
  | { type: 'frame'; bitmap: ImageBitmap; timestamp: number };

type WorkerReply =
  | { type: 'frame'; nv12: ArrayBuffer; timestamp: number }
  | { type: 'ready' | 'dropped' };

interface GpuCompositor {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  avatarTexture: WebGLTexture;
  backgroundTexture: WebGLTexture;
  transformLocation: WebGLUniformLocation;
  avatarWidth: number;
  avatarHeight: number;
  backgroundWidth: number;
  backgroundHeight: number;
  hasBackground: boolean;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
  postMessage(message: WorkerReply, transfer?: Transferable[]): void;
};

let output: OffscreenCanvas | undefined;
let gpu: GpuCompositor | undefined;
let cpu: OffscreenCanvasRenderingContext2D | null = null;
let backgroundColor = '#505050';
let mirror = true;
let cpuBackground: ImageBitmap | undefined;
let encoding = false;
let queuedFrame: { bitmap: ImageBitmap; timestamp: number } | undefined;

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === 'init') {
    output = message.canvas;
    output.width = message.width;
    output.height = message.height;
    backgroundColor = message.backgroundColor;
    mirror = message.mirror;
    gpu = createGpuCompositor(output);
    if (!gpu) cpu = output.getContext('2d', { alpha: false });
    return;
  }
  if (message.type === 'options') {
    backgroundColor = message.backgroundColor;
    mirror = message.mirror;
    return;
  }
  if (message.type === 'background') {
    setBackground(message.bitmap);
    return;
  }
  if (!output || (!gpu && !cpu)) {
    message.bitmap.close();
    scope.postMessage({ type: 'dropped' });
    return;
  }
  scope.postMessage({ type: 'ready' });
  if (queuedFrame) queuedFrame.bitmap.close();
  queuedFrame = { bitmap: message.bitmap, timestamp: message.timestamp };
  if (!encoding) void processFrameQueue();
};

async function processFrameQueue(): Promise<void> {
  encoding = true;
  try {
    while (queuedFrame) {
      const frame = queuedFrame;
      queuedFrame = undefined;
      await encodeFrame(frame.bitmap, frame.timestamp);
    }
  } finally {
    encoding = false;
    if (queuedFrame) void processFrameQueue();
  }
}

async function encodeFrame(avatar: ImageBitmap, timestamp: number): Promise<void> {
  try {
    if (!output) return;
    if (gpu) composeGpu(gpu, avatar, output.width, output.height);
    else if (cpu) composeCpu(cpu, avatar, output.width, output.height);
    else return;
    const nv12 = await canvasToNv12(output, cpu, gpu);
    scope.postMessage({ type: 'frame', nv12: nv12.buffer, timestamp }, [nv12.buffer]);
  } catch {
    scope.postMessage({ type: 'dropped' });
  } finally {
    avatar.close();
  }
}

function createGpuCompositor(canvas: OffscreenCanvas): GpuCompositor | undefined {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    desynchronized: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
    stencil: false
  });
  if (!gl) return;
  const vertex = compileShader(gl, gl.VERTEX_SHADER, `#version 300 es
    precision highp float;
    out vec2 uv;
    const vec2 positions[4] = vec2[4](
      vec2(-1.0, -1.0), vec2(1.0, -1.0),
      vec2(-1.0, 1.0), vec2(1.0, 1.0)
    );
    void main() {
      vec2 position = positions[gl_VertexID];
      gl_Position = vec4(position, 0.0, 1.0);
      uv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
    }`);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, `#version 300 es
    precision mediump float;
    uniform sampler2D image;
    uniform vec4 uvTransform;
    in vec2 uv;
    out vec4 color;
    void main() {
      color = texture(image, uv * uvTransform.xy + uvTransform.zw);
    }`);
  if (!vertex || !fragment) return;
  const program = gl.createProgram();
  if (!program) return;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  const transformLocation = gl.getUniformLocation(program, 'uvTransform');
  const avatarTexture = createTexture(gl);
  const backgroundTexture = createTexture(gl);
  if (!transformLocation || !avatarTexture || !backgroundTexture) return;
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, 'image'), 0);
  gl.viewport(0, 0, canvas.width, canvas.height);
  return {
    gl,
    program,
    avatarTexture,
    backgroundTexture,
    transformLocation,
    avatarWidth: 0,
    avatarHeight: 0,
    backgroundWidth: 0,
    backgroundHeight: 0,
    hasBackground: false
  };
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | undefined {
  const shader = gl.createShader(type);
  if (!shader) return;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return;
  }
  return shader;
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function setBackground(bitmap?: ImageBitmap): void {
  cpuBackground?.close();
  cpuBackground = undefined;
  if (gpu) {
    gpu.hasBackground = Boolean(bitmap);
    if (bitmap) {
      gpu.backgroundWidth = bitmap.width;
      gpu.backgroundHeight = bitmap.height;
      uploadTexture(gpu.gl, gpu.backgroundTexture, bitmap, false);
      bitmap.close();
    }
  } else {
    cpuBackground = bitmap;
  }
}

function composeGpu(target: GpuCompositor, avatar: ImageBitmap, width: number, height: number): void {
  const { gl } = target;
  gl.viewport(0, 0, width, height);
  const [red, green, blue] = parseColor(backgroundColor);
  gl.disable(gl.BLEND);
  gl.clearColor(red, green, blue, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(target.program);
  gl.activeTexture(gl.TEXTURE0);
  if (target.hasBackground) {
    const imageAspect = target.backgroundWidth / target.backgroundHeight;
    const targetAspect = width / height;
    let scaleX = 1;
    let scaleY = 1;
    if (imageAspect > targetAspect) scaleX = targetAspect / imageAspect;
    else scaleY = imageAspect / targetAspect;
    drawTexture(target, target.backgroundTexture, scaleX, scaleY, (1 - scaleX) / 2, (1 - scaleY) / 2);
  }
  const sameSize = target.avatarWidth === avatar.width && target.avatarHeight === avatar.height;
  target.avatarWidth = avatar.width;
  target.avatarHeight = avatar.height;
  uploadTexture(gl, target.avatarTexture, avatar, sameSize);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  drawTexture(target, target.avatarTexture, mirror ? -1 : 1, 1, mirror ? 1 : 0, 0);
  gl.disable(gl.BLEND);
  gl.flush();
}

function uploadTexture(gl: WebGL2RenderingContext, texture: WebGLTexture, bitmap: ImageBitmap, reuse: boolean): void {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  if (reuse) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
}

function drawTexture(
  target: GpuCompositor,
  texture: WebGLTexture,
  scaleX: number,
  scaleY: number,
  offsetX: number,
  offsetY: number
): void {
  const { gl } = target;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform4f(target.transformLocation, scaleX, scaleY, offsetX, offsetY);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function composeCpu(
  target: OffscreenCanvasRenderingContext2D,
  avatar: ImageBitmap,
  width: number,
  height: number
): void {
  target.fillStyle = backgroundColor;
  target.fillRect(0, 0, width, height);
  if (cpuBackground) drawCover(target, cpuBackground, width, height);
  target.save();
  if (mirror) {
    target.translate(width, 0);
    target.scale(-1, 1);
  }
  target.drawImage(avatar, 0, 0, width, height);
  target.restore();
}

async function canvasToNv12(
  canvas: OffscreenCanvas,
  fallbackContext: OffscreenCanvasRenderingContext2D | null,
  gpuCompositor: GpuCompositor | undefined
): Promise<Uint8Array> {
  const ySize = canvas.width * canvas.height;
  if (typeof VideoFrame !== 'undefined') {
    const frame = new VideoFrame(canvas, { timestamp: 0, alpha: 'discard' });
    try {
      const options: VideoFrameCopyToOptions = {
        format: 'NV12',
        layout: [
          { offset: 0, stride: canvas.width },
          { offset: ySize, stride: canvas.width }
        ]
      };
      const nv12 = new Uint8Array(ySize + ySize / 2);
      await frame.copyTo(nv12, options);
      return nv12;
    } catch {
      // Keep a compatible CPU fallback for WebView2 builds without NV12 conversion.
    } finally {
      frame.close();
    }
  }
  if (fallbackContext) {
    return rgbaToNv12(
      fallbackContext.getImageData(0, 0, canvas.width, canvas.height).data,
      canvas.width,
      canvas.height
    );
  }
  if (gpuCompositor) {
    const rgba = new Uint8Array(canvas.width * canvas.height * 4);
    gpuCompositor.gl.readPixels(0, 0, canvas.width, canvas.height, gpuCompositor.gl.RGBA, gpuCompositor.gl.UNSIGNED_BYTE, rgba);
    return rgbaToNv12(rgba, canvas.width, canvas.height, true);
  }
  throw new Error('NV12 conversion is unavailable.');
}

function rgbaToNv12(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  bottomUp = false
): Uint8Array {
  const ySize = width * height;
  const frame = new Uint8Array(ySize + ySize / 2);
  for (let y = 0; y < height; y += 2) {
    const row0 = y * width;
    const row1 = row0 + width;
    const sourceRow0 = (bottomUp ? height - 1 - y : y) * width;
    const sourceRow1 = (bottomUp ? height - 2 - y : y + 1) * width;
    const uvRow = ySize + (y >> 1) * width;
    for (let x = 0; x < width; x += 2) {
      const p0 = (sourceRow0 + x) * 4;
      const p1 = p0 + 4;
      const p2 = (sourceRow1 + x) * 4;
      const p3 = p2 + 4;
      const r0 = rgba[p0]; const g0 = rgba[p0 + 1]; const b0 = rgba[p0 + 2];
      const r1 = rgba[p1]; const g1 = rgba[p1 + 1]; const b1 = rgba[p1 + 2];
      const r2 = rgba[p2]; const g2 = rgba[p2 + 1]; const b2 = rgba[p2 + 2];
      const r3 = rgba[p3]; const g3 = rgba[p3 + 1]; const b3 = rgba[p3 + 2];
      frame[row0 + x] = limitedY(r0, g0, b0);
      frame[row0 + x + 1] = limitedY(r1, g1, b1);
      frame[row1 + x] = limitedY(r2, g2, b2);
      frame[row1 + x + 1] = limitedY(r3, g3, b3);
      const red = (r0 + r1 + r2 + r3) >> 2;
      const green = (g0 + g1 + g2 + g3) >> 2;
      const blue = (b0 + b1 + b2 + b3) >> 2;
      frame[uvRow + x] = clampByte(((-38 * red - 74 * green + 112 * blue + 128) >> 8) + 128);
      frame[uvRow + x + 1] = clampByte(((112 * red - 94 * green - 18 * blue + 128) >> 8) + 128);
    }
  }
  return frame;
}

function limitedY(red: number, green: number, blue: number): number {
  return clampByte(((66 * red + 129 * green + 25 * blue + 128) >> 8) + 16);
}

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function parseColor(color: string): [number, number, number] {
  const value = /^#[0-9a-f]{6}$/i.test(color) ? color.slice(1) : '505050';
  return [
    Number.parseInt(value.slice(0, 2), 16) / 255,
    Number.parseInt(value.slice(2, 4), 16) / 255,
    Number.parseInt(value.slice(4, 6), 16) / 255
  ];
}

function drawCover(
  target: OffscreenCanvasRenderingContext2D,
  image: ImageBitmap,
  targetWidth: number,
  targetHeight: number
): void {
  const scale = Math.max(targetWidth / image.width, targetHeight / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  target.drawImage(image, (targetWidth - width) / 2, (targetHeight - height) / 2, width, height);
}

export {};