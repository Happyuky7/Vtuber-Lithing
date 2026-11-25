/** Renderer-facing format boundary. Live2D and PNG adapters can implement this without loading their runtimes for VRM users. */
/** `vts`: no avatar of ours; the face tracking drives a Live2D model in VTube Studio (see vtube-studio-mode.ts). */
export type AvatarSourceKind = 'vrm' | 'live2d' | 'png' | 'vts';

export interface AvatarSourceDescriptor {
  kind: AvatarSourceKind;
  path: string;
  displayName: string;
}
