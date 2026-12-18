import gsap from 'gsap';
import {
  AddEquation,
  AdditiveBlending,
  AmbientLight,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CustomBlending,
  DirectionalLight,
  EdgesGeometry,
  Euler,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  LinearFilter,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  Path,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Quaternion,
  Raycaster,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import { type PopulatedProjectCategory, type Project } from '../projects';

export type SceneState =
  | 'shelf'
  | 'selecting'
  | 'selected'
  | 'opening'
  | 'reading'
  | 'throwing'
  | 'deselecting'
  | 'resetting';

export type CardStyle = 'simple' | 'layered';

export interface Projects3DCallbacks {
  readonly announce: (message: string) => void;
  readonly onHintChange: (hintText: string) => void;
  readonly onTrayLandDust: (point: { x: number; y: number; count: number }) => void;
  readonly onWebGLFallback: () => void;
}

export interface Projects3DHandle {
  setRevealProgress: (progress: number) => void;
  resize: () => void;
  destroy: () => void;
}

interface CardButtonHotspot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly url: string;
  readonly label: string;
  readonly kind: 'live' | 'repo';
}

interface CardKeySpec {
  readonly kind: 'live' | 'repo';
  readonly label: string;
  readonly url: string;
}

interface CardKeyRuntime {
  readonly index: number;
  readonly spec: CardKeySpec;
  readonly group: Group;
  readonly hitMesh: Mesh;
  readonly bodyMat: MeshStandardMaterial;
  readonly rimMat: LineBasicMaterial;
  readonly labelCanvas: HTMLCanvasElement;
  readonly labelTex: CanvasTexture;
  readonly baseX: number;
  readonly baseY: number;
  readonly baseZ: number;
  hoverAmount: number;
  pressAmount: number;
  lastHighlighted: boolean;
}

interface CardRuntime {
  readonly project: Project;
  readonly style: CardStyle;
  readonly root: Group;
  readonly hitMeshes: Mesh[];
  readonly homeBoxIndex: number;
  readonly homeFolderIndex: number;
  readonly baseDimensions: { readonly w: number; readonly h: number; readonly t: number };
  // Simple card style members (undefined when style === 'layered')
  readonly simpleFaceMesh: Mesh | null;
  readonly simpleCanvas: HTMLCanvasElement | null;
  readonly simpleTex: CanvasTexture | null;
  simpleButtons: CardButtonHotspot[];
  simpleDrawKey: string;
  // Layered card style members (undefined/empty when style === 'simple')
  readonly edgeLoopMat: LineBasicMaterial | null;
  readonly screenGroup: Group | null;
  readonly sheenMesh: Mesh | null;
  readonly tabGroup: Group | null;
  readonly tabShadowMesh: Mesh | null;
  readonly tabCanvas: HTMLCanvasElement | null;
  readonly tabTex: CanvasTexture | null;
  readonly screenCanvas: HTMLCanvasElement | null;
  readonly screenTex: CanvasTexture | null;
  readonly keys: CardKeyRuntime[];
  readonly keyHitMeshes: Mesh[];
  readonly tabBaseY: number;
  readonly tabBaseZ: number;
  tabDrawKey: string;
  // Shared runtime state
  location: 'box' | 'reading' | 'tray';
  busy: boolean;
  hoveredBtn: number;
  focusedBtn: number;
  pressedBtn: number;
  tabHovered: boolean;
  tabFocused: boolean;
  trayFocused: boolean;
  // Tray placement (local to tray group)
  trayOffX: number;
  trayOffZ: number;
  trayYaw: number;
}

interface BoxRuntime {
  readonly index: number;
  readonly groupData: PopulatedProjectCategory;
  readonly root: Group;
  readonly hinge: Group;
  readonly hitMeshes: Mesh[];
  readonly wallMaterials: MeshStandardMaterial[];
  readonly focusOutline: LineSegments;
  readonly lidUnderMesh: Mesh;
  readonly frontCanvas: HTMLCanvasElement;
  readonly frontTex: CanvasTexture;
  readonly cards: CardRuntime[];
  readonly phase: number;
  opacity: number;
  lastAppliedOpacity: number;
  lidTarget: number;
  lidCurrent: number;
  resetLidOpen: boolean;
  resetFastLid: boolean;
  openAtMs: number;
  hovered: boolean;
  focused: boolean;
  frontStateKey: string;
  currentLayer: 0 | 1;
}

interface ActiveFlight {
  readonly card: CardRuntime;
  readonly startMs: number;
  readonly durationMs: number;
  readonly update: (t: number) => void;
  readonly done: () => void;
}

type QueuedAction =
  | { readonly type: 'select-box'; readonly index: number }
  | { readonly type: 'open-card'; readonly card: CardRuntime; readonly fromTray: boolean }
  | { readonly type: 'throw-card'; readonly restoreFocus: boolean }
  | { readonly type: 'deselect-box'; readonly restoreFocus: boolean }
  | { readonly type: 'reset' }
  | null;

const LOGICAL_CARD_W = 512;
const LOGICAL_CARD_H = 336;
const COLOR_EDGE_FOCUS = new Color(0x3dff8a);
const COLOR_EDGE_NEUTRAL = new Color(0xd0d0d0);
const COLOR_KEY_RIM_LIVE = new Color(0x3dff8a);
const COLOR_KEY_RIM_REPO = new Color(0x6e6e6e);
const COLOR_KEY_RIM_REPO_HOVER = new Color(0x3dff8a);

const BLUR_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Separable 9-tap-equivalent Gaussian blur via 5 hardware-bilinear taps (premultiplied linear RGBA)
const BLUR_FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D tDiffuse;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec4 sum = texture2D(tDiffuse, vUv) * 0.20236;
  sum += (texture2D(tDiffuse, vUv + uStep * 1.409199) + texture2D(tDiffuse, vUv - uStep * 1.409199)) * 0.303053;
  sum += (texture2D(tDiffuse, vUv + uStep * 3.297934) + texture2D(tDiffuse, vUv - uStep * 3.297934)) * 0.095766;
  gl_FragColor = sum;
}
`;

// Composites blurred premultiplied linear RT onto sRGB screen canvas with exact alpha preservation
const COMPOSITE_FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  if (c.a <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec3 lin = clamp(c.rgb / c.a, 0.0, 1.0);
  vec3 srgb = mix(lin * 12.92, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, lin));
  gl_FragColor = vec4(srgb * c.a, c.a);
}
`;

function resolveCardStyle(): CardStyle {
  try {
    const param = new URLSearchParams(window.location.search).get('card')?.toLowerCase();
    if (param === 'simple' || param === 'layered') {
      return param;
    }
  } catch {
    // ignore URL parse errors
  }
  return CONFIG.projects.cardStyle;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function dampFactor(lambda: number, dtSec: number): number {
  return 1 - Math.exp(-lambda * dtSec);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function setLayerRecursive(obj: Object3D, layer: 0 | 1): void {
  obj.layers.set(layer);
  for (let i = 0; i < obj.children.length; i++) {
    const ch = obj.children[i];
    if (ch) setLayerRecursive(ch, layer);
  }
}

function createRoundedRectShape(width: number, height: number, radius: number): Shape {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const r = Math.min(radius, hw * 0.48, hh * 0.48);
  const shape = new Shape();
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return shape;
}

function createRoundedRectHolePath(width: number, height: number, radius: number): Path {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const r = Math.min(radius, hw * 0.48, hh * 0.48);
  const hole = new Path();
  hole.moveTo(-hw + r, -hh);
  hole.quadraticCurveTo(-hw, -hh, -hw, -hh + r);
  hole.lineTo(-hw, hh - r);
  hole.quadraticCurveTo(-hw, hh, -hw + r, hh);
  hole.lineTo(hw - r, hh);
  hole.quadraticCurveTo(hw, hh, hw, hh - r);
  hole.lineTo(hw, -hh + r);
  hole.quadraticCurveTo(hw, -hh, hw - r, -hh);
  hole.lineTo(-hw + r, -hh);
  return hole;
}

function createRoundedRectOutlineGeometry(
  width: number,
  height: number,
  radius: number,
  z: number,
  segments = 5,
): BufferGeometry {
  const shape = createRoundedRectShape(width, height, radius);
  const pts = shape.getPoints(segments);
  const positions = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    positions[i * 3] = p.x;
    positions[i * 3 + 1] = p.y;
    positions[i * 3 + 2] = z;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  return geo;
}

function normalizeShapeGeometryUVs(geo: ShapeGeometry, width: number, height: number): void {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  if (!pos || !uv) return;
  const invW = 1 / Math.max(0.0001, width);
  const invH = 1 / Math.max(0.0001, height);
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * invW + 0.5, pos.getY(i) * invH + 0.5);
  }
  uv.needsUpdate = true;
}

function drawSpacedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  trackingPx: number,
): void {
  const chars = Array.from(text);
  let totalW = 0;
  const widths: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] ?? '';
    const w = ctx.measureText(ch).width;
    widths.push(w);
    totalW += w + (i < chars.length - 1 ? trackingPx : 0);
  }
  let x = centerX - totalW * 0.5;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] ?? '';
    ctx.fillText(ch, x, y);
    x += (widths[i] ?? 0) + trackingPx;
  }
}

function drawCornerBracket(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  thick: number,
  corner: 'tl' | 'tr' | 'bl' | 'br',
  color: string,
): void {
  ctx.fillStyle = color;
  if (corner === 'tl') {
    ctx.fillRect(x, y, size, thick);
    ctx.fillRect(x, y, thick, size);
  } else if (corner === 'tr') {
    ctx.fillRect(x - size, y, size, thick);
    ctx.fillRect(x - thick, y, thick, size);
  } else if (corner === 'bl') {
    ctx.fillRect(x, y - thick, size, thick);
    ctx.fillRect(x, y - size, thick, size);
  } else {
    ctx.fillRect(x - size, y - thick, size, thick);
    ctx.fillRect(x - thick, y - size, thick, size);
  }
}

function measureWrappedLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? '';
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width > maxW && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Baseline box front wall texture (exact pixel-for-pixel match to CSS box & baseline):
 * #1d1d1d -> #121212 vertical gradient, bright top rim, white pixel-notched top corners,
 * dark recessed horizontal slot notch, and thin wide-tracked sans category label.
 */
function paintBoxFrontWall(
  canvas: HTMLCanvasElement,
  label: string,
  hovered: boolean,
  focused: boolean,
): void {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, w, h);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, hovered ? '#232323' : '#1d1d1d');
  grad.addColorStop(1, hovered ? '#161616' : '#121212');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const borderCol = focused
    ? '#3DFF8A'
    : hovered
      ? 'rgba(242, 242, 242, 0.56)'
      : 'rgba(242, 242, 242, 0.24)';
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = focused ? 4 : 2.5;
  ctx.strokeRect(1.5, 1.5, w - 3, h - 3);

  ctx.fillStyle = focused
    ? '#3DFF8A'
    : hovered
      ? 'rgba(242, 242, 242, 0.86)'
      : 'rgba(242, 242, 242, 0.56)';
  ctx.fillRect(0, 0, w, 5);

  ctx.fillStyle = hovered ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(3, 5, w - 6, 2);

  const bracketCol = focused ? '#3DFF8A' : '#F2F2F2';
  drawCornerBracket(ctx, 0, 0, 22, 5, 'tl', bracketCol);
  drawCornerBracket(ctx, w, 0, 22, 5, 'tr', bracketCol);

  const slotW = Math.round(w * (48 / 209));
  const slotH = Math.round(h * (4.5 / 126));
  const slotX = Math.round((w - slotW) * 0.5);
  const slotY = Math.round(h * (12 / 126));
  ctx.fillStyle = '#090909';
  ctx.fillRect(slotX, slotY, slotW, slotH);
  ctx.strokeStyle = 'rgba(242, 242, 242, 0.22)';
  ctx.lineWidth = 2;
  ctx.strokeRect(slotX, slotY, slotW, slotH);

  const fontSize = Math.round(h * (13 / 126));
  ctx.font = `300 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = focused ? '#3DFF8A' : hovered ? '#D6D6D6' : '#A6A6A6';
  drawSpacedText(ctx, label.toUpperCase(), w * 0.5, Math.round(h * 0.85), Math.round(fontSize * 0.34));
}

function createLidTexture(maxAnisotropy: number, underside = false): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 364;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, c.height);
    if (underside) {
      grad.addColorStop(0, '#1c1c1c');
      grad.addColorStop(1, '#101010');
    } else {
      grad.addColorStop(0, '#101010');
      grad.addColorStop(1, '#1c1c1c');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.fillStyle = 'rgba(242, 242, 242, 0.08)';
    const step = 24;
    for (let y = 14; y < c.height - 10; y += step) {
      for (let x = 14; x < c.width - 10; x += step) {
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }

    ctx.strokeStyle = 'rgba(242, 242, 242, 0.24)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);

    if (underside) {
      ctx.fillStyle = 'rgba(242, 242, 242, 0.60)';
      ctx.fillRect(0, 0, c.width, 5);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.fillRect(3, 5, c.width - 6, 2);
      drawCornerBracket(ctx, 0, 0, 22, 5, 'tl', '#F2F2F2');
      drawCornerBracket(ctx, c.width, 0, 22, 5, 'tr', '#F2F2F2');
    } else {
      ctx.fillStyle = 'rgba(242, 242, 242, 0.60)';
      ctx.fillRect(0, c.height - 5, c.width, 5);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.fillRect(3, c.height - 7, c.width - 6, 2);
      drawCornerBracket(ctx, 0, c.height, 22, 5, 'bl', '#F2F2F2');
      drawCornerBracket(ctx, c.width, c.height, 22, 5, 'br', '#F2F2F2');
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createSideWallTexture(
  topColor: string,
  bottomColor: string,
  rimAlpha: number,
  withBackBrackets: boolean,
  maxAnisotropy: number,
): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 310;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, topColor);
    grad.addColorStop(1, bottomColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = 'rgba(242, 242, 242, 0.16)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);

    ctx.fillStyle = `rgba(242, 242, 242, ${rimAlpha})`;
    ctx.fillRect(0, 0, c.width, 4);

    if (withBackBrackets) {
      drawCornerBracket(ctx, 0, 0, 17, 4, 'tl', 'rgba(242, 242, 242, 0.55)');
      drawCornerBracket(ctx, c.width, 0, 17, 4, 'tr', 'rgba(242, 242, 242, 0.55)');
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createFloorDotTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 364;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#060606';
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.fillStyle = 'rgba(242, 242, 242, 0.08)';
    const step = 24;
    for (let y = 12; y < c.height - 8; y += step) {
      for (let x = 12; x < c.width - 8; x += step) {
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }

    ctx.strokeStyle = 'rgba(242, 242, 242, 0.14)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createTrayPlateTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 336;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, '#121212');
    grad.addColorStop(1, '#090909');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.fillStyle = 'rgba(242, 242, 242, 0.08)';
    const step = 24;
    for (let y = 16; y < c.height - 12; y += step) {
      for (let x = 16; x < c.width - 12; x += step) {
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }

    ctx.strokeStyle = '#3c3c3c';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);

    drawCornerBracket(ctx, 0, 0, 22, 4.5, 'tl', 'rgba(242, 242, 242, 0.56)');
    drawCornerBracket(ctx, c.width, c.height, 22, 4.5, 'br', 'rgba(242, 242, 242, 0.56)');
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createCardBackTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 336;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0c0c0c';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = 'rgba(242, 242, 242, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, c.width - 2, c.height - 2);
    ctx.strokeStyle = 'rgba(242, 242, 242, 0.08)';
    ctx.strokeRect(18, 18, c.width - 36, c.height - 36);
    ctx.fillStyle = 'rgba(242, 242, 242, 0.1)';
    for (let y = 30; y < c.height - 26; y += 20) {
      for (let x = 30; x < c.width - 26; x += 20) {
        ctx.fillRect(x, y, 2, 2);
      }
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createScreenSheenTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 256);
    const grad = ctx.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
    grad.addColorStop(0.36, 'rgba(255, 255, 255, 0)');
    grad.addColorStop(0.48, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(0.54, 'rgba(255, 255, 255, 0.06)');
    grad.addColorStop(0.66, 'rgba(255, 255, 255, 0)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

function createSoftDropShadowTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 128);
    ctx.save();
    ctx.filter = 'blur(12px)';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillRect(24, 22, 208, 84);
    ctx.restore();
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * Paints the 'simple' style card face (single texture on beveled 0.08 slab):
 * green name band, description up to 4 lines, and Live/GitHub hotspot buttons with hover redraw.
 */
function drawSimpleCardFace(card: CardRuntime, force = false): void {
  if (!card.simpleCanvas || !card.simpleTex) return;

  const isReading = card.location === 'reading';
  const isFocused = card.tabFocused || card.trayFocused;
  const isTabHighlight = card.tabHovered || card.tabFocused;
  const activeBtn = card.hoveredBtn >= 0 ? card.hoveredBtn : card.focusedBtn;
  const nextKey = `${card.location}|${isTabHighlight ? 1 : 0}|${isFocused ? 1 : 0}|${activeBtn}`;
  if (!force && card.simpleDrawKey === nextKey) return;
  card.simpleDrawKey = nextKey;

  const canvas = card.simpleCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const scaleX = canvas.width / LOGICAL_CARD_W;
  const scaleY = canvas.height / LOGICAL_CARD_H;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const p = card.project;
  const copy = CONTENT.projectsSection;

  const bg = ctx.createLinearGradient(0, 0, 0, LOGICAL_CARD_H);
  bg.addColorStop(0, '#0e0e0f');
  bg.addColorStop(1, '#080809');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, LOGICAL_CARD_W, LOGICAL_CARD_H);

  // Top folder name band
  const tabH = 62;
  ctx.fillStyle = isTabHighlight ? '#212221' : isReading ? '#131414' : '#151616';
  ctx.fillRect(0, 0, LOGICAL_CARD_W, tabH);

  ctx.fillStyle = isTabHighlight ? 'rgba(242, 242, 242, 0.34)' : 'rgba(242, 242, 242, 0.15)';
  ctx.fillRect(0, tabH, LOGICAL_CARD_W, 1.2);

  // Subtle perimeter frame
  const borderCol = isFocused
    ? '#3DFF8A'
    : isTabHighlight
      ? 'rgba(242, 242, 242, 0.65)'
      : isReading
        ? 'rgba(242, 242, 242, 0.34)'
        : 'rgba(242, 242, 242, 0.24)';
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = isFocused ? 2.5 : 1.6;
  ctx.strokeRect(1, 1, LOGICAL_CARD_W - 2, LOGICAL_CARD_H - 2);

  // Crisp top rim
  ctx.fillStyle = isFocused || isTabHighlight ? '#3DFF8A' : isReading ? '#8c8c8c' : 'rgba(242, 242, 242, 0.56)';
  ctx.fillRect(0, 0, LOGICAL_CARD_W, 3);

  // Pixel corner notches
  const bracketCol = isFocused ? '#3DFF8A' : isReading ? '#b4b4b4' : 'rgba(242, 242, 242, 0.45)';
  drawCornerBracket(ctx, 0, 0, 12, 2.5, 'tl', bracketCol);
  drawCornerBracket(ctx, LOGICAL_CARD_W, LOGICAL_CARD_H, 12, 2.5, 'br', bracketCol);

  let titleX = 28;
  if (isTabHighlight && card.location === 'box') {
    ctx.fillStyle = '#3DFF8A';
    ctx.fillRect(24, Math.round(tabH * 0.5 - 2), 14, 4);
    titleX = 46;
  }

  // Green #3DFF8A uppercase mono project title
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isTabHighlight ? '#7EFFB2' : '#3DFF8A';
  ctx.font = '600 20px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const titleUpper = p.title.toUpperCase();
  let cursorX = titleX;
  const tracking = 1.1;
  for (const ch of titleUpper) {
    ctx.fillText(ch, cursorX, tabH * 0.5 + 1);
    cursorX += ctx.measureText(ch).width + tracking;
  }

  // Description up to 4 lines with generous padding
  const padX = 28;
  const maxW = LOGICAL_CARD_W - padX * 2;
  const hasLinks = Boolean(p.links.live || p.links.repo);
  let descFont = 17;
  let lines: string[] = [];
  while (descFont >= 13.5) {
    ctx.font = `400 ${descFont}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
    lines = measureWrappedLines(ctx, p.description, maxW);
    if (lines.length <= 4) break;
    descFont -= 0.75;
  }
  const lineH = Math.round(descFont * 1.54);
  const blockH = lines.length * lineH;
  const bandTop = 86;
  const bandBottom = hasLinks ? 248 : 304;
  const startY = Math.round(bandTop + Math.max(0, (bandBottom - bandTop - blockH) * 0.35));

  ctx.fillStyle = '#D8D8D8';
  ctx.textBaseline = 'top';
  const count = Math.min(4, lines.length);
  for (let i = 0; i < count; i++) {
    ctx.fillText(lines[i] ?? '', padX, startY + i * lineH);
  }

  // Buttons drawn on the face as raycast hotspots
  const buttons: CardButtonHotspot[] = [];
  if (hasLinks) {
    ctx.fillStyle = 'rgba(242, 242, 242, 0.13)';
    ctx.fillRect(padX, 260, maxW, 1);

    let bx = padX;
    const by = 274;
    const bh = 38;

    const drawBtn = (label: string, url: string, kind: 'live' | 'repo'): void => {
      const idx = buttons.length;
      const isBtnHover = isReading && activeBtn === idx;
      const isLive = kind === 'live';

      ctx.font = '500 14.5px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
      const labelW = ctx.measureText(label).width;
      const bw = Math.ceil(labelW + 30);

      if (isBtnHover) {
        ctx.fillStyle = isLive ? '#3DFF8A' : 'rgba(61, 255, 138, 0.14)';
        ctx.fillRect(bx, by, bw, bh);
      }

      ctx.strokeStyle = isLive || isBtnHover ? '#3DFF8A' : 'rgba(242, 242, 242, 0.42)';
      ctx.lineWidth = isBtnHover ? 2 : 1.5;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);

      ctx.fillStyle = isBtnHover
        ? isLive
          ? '#050505'
          : '#3DFF8A'
        : isLive
          ? '#3DFF8A'
          : '#F2F2F2';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + bw * 0.5, by + bh * 0.5 + 1);

      buttons.push({ x: bx, y: by, w: bw, h: bh, url, label, kind });
      bx += bw + 12;
    };

    if (p.links.live) {
      drawBtn(copy.desktopLiveLabel, p.links.live, 'live');
    }
    if (p.links.repo) {
      drawBtn(copy.desktopGithubLabel, p.links.repo, 'repo');
    }
  }

  card.simpleButtons = buttons;
  card.simpleTex.needsUpdate = true;
}

/**
 * Paints the 'layered' style recessed OLED screen texture.
 */
function paintLayeredScreen(card: CardRuntime): void {
  if (!card.screenCanvas || !card.screenTex) return;
  const canvas = card.screenCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0a0b0c');
  bg.addColorStop(0.55, '#08090a');
  bg.addColorStop(1, '#060708');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const topShade = ctx.createLinearGradient(0, 0, 0, 96);
  topShade.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
  topShade.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, 0, w, 96);

  ctx.fillStyle = 'rgba(242, 242, 242, 0.028)';
  for (let y = 32; y < h - 24; y += 28) {
    for (let x = 32; x < w - 24; x += 28) {
      ctx.fillRect(x, y, 2, 2);
    }
  }

  ctx.strokeStyle = 'rgba(242, 242, 242, 0.075)';
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  const padX = 76;
  const maxW = w - padX * 2;
  const hasLinks = card.keys.length > 0;

  let fontSize = 37;
  let lines: string[] = [];
  while (fontSize >= 28) {
    ctx.font = `400 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
    lines = measureWrappedLines(ctx, card.project.description, maxW);
    if (lines.length <= 4) break;
    fontSize -= 2;
  }

  const lineH = Math.round(fontSize * 1.52);
  const blockH = lines.length * lineH;
  const bandTop = hasLinks ? 228 : 244;
  const bandBottom = hasLinks ? 536 : 644;
  const startY = Math.round(bandTop + Math.max(0, (bandBottom - bandTop - blockH) * 0.42));

  ctx.fillStyle = '#D8D8D8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const count = Math.min(4, lines.length);
  for (let i = 0; i < count; i++) {
    ctx.fillText(lines[i] ?? '', padX, startY + i * lineH);
  }

  if (hasLinks) {
    ctx.fillStyle = 'rgba(242, 242, 242, 0.085)';
    ctx.fillRect(padX, 558, maxW, 1.5);
  }

  card.screenTex.needsUpdate = true;
}

/**
 * Paints the 'layered' style raised Name Tab plate.
 */
function paintLayeredTab(card: CardRuntime, force = false): void {
  if (!card.tabCanvas || !card.tabTex) return;
  const isTabHighlight = card.tabHovered || card.tabFocused;
  const isFocused = card.tabFocused || card.trayFocused;
  const nextKey = `${card.location}|${isTabHighlight ? 1 : 0}|${isFocused ? 1 : 0}`;
  if (!force && card.tabDrawKey === nextKey) return;
  card.tabDrawKey = nextKey;

  const canvas = card.tabCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, isTabHighlight ? '#262928' : '#1d1f1e');
  bg.addColorStop(1, isTabHighlight ? '#191b1a' : '#141515');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = isFocused || isTabHighlight ? '#3DFF8A' : 'rgba(242, 242, 242, 0.34)';
  ctx.fillRect(0, 0, w, 4);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(0, h - 2, w, 2);

  const barW = isTabHighlight ? 14 : 7;
  ctx.fillStyle = '#3DFF8A';
  ctx.fillRect(30, Math.round(h * 0.28), barW, Math.round(h * 0.44));

  const titleUpper = card.project.title.toUpperCase();
  const titleX = 30 + barW + 22;
  const maxTitleW = w - titleX - 36;
  let fontSize = 46;
  let tracking = 3.2;

  const measureSpaced = (text: string, tr: number): number => {
    let total = 0;
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i++) {
      total += ctx.measureText(chars[i] ?? '').width + (i < chars.length - 1 ? tr : 0);
    }
    return total;
  };

  while (fontSize >= 30) {
    ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
    if (measureSpaced(titleUpper, tracking) <= maxTitleW) break;
    fontSize -= 2;
    tracking = Math.max(1.4, tracking - 0.25);
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isTabHighlight ? '#7EFFB2' : '#3DFF8A';

  let cursorX = titleX;
  const midY = h * 0.52;
  for (const ch of titleUpper) {
    ctx.fillText(ch, cursorX, midY);
    cursorX += ctx.measureText(ch).width + tracking;
  }

  card.tabTex.needsUpdate = true;
}

function paintKeyCapLabel(key: CardKeyRuntime, highlighted: boolean, force = false): void {
  if (!force && key.lastHighlighted === highlighted) return;
  key.lastHighlighted = highlighted;

  const canvas = key.labelCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const isLive = key.spec.kind === 'live';

  if (isLive && highlighted) {
    ctx.fillStyle = '#3DFF8A';
  } else if (isLive) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#16241c');
    grad.addColorStop(1, '#101a14');
    ctx.fillStyle = grad;
  } else if (highlighted) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#222a25');
    grad.addColorStop(1, '#171d19');
    ctx.fillStyle = grad;
  } else {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#202020');
    grad.addColorStop(1, '#151515');
    ctx.fillStyle = grad;
  }
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = highlighted ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(0, 0, w, 5);

  ctx.font = '600 54px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = highlighted
    ? isLive
      ? '#050505'
      : '#3DFF8A'
    : isLive
      ? '#3DFF8A'
      : '#F2F2F2';
  ctx.fillText(key.spec.label, w * 0.5, h * 0.53);

  key.labelTex.needsUpdate = true;
}

export function mountProjects3DScene(
  stageEl: HTMLElement,
  categories: readonly PopulatedProjectCategory[],
  callbacks: Projects3DCallbacks,
): Projects3DHandle | null {
  const cfg = CONFIG.cardDeck.scene3d;
  const copy = CONTENT.projectsSection;
  const cardStyle: CardStyle = resolveCardStyle();
  const isLayered = cardStyle === 'layered';

  const canvas = document.createElement('canvas');
  canvas.className = 'projects-3d-canvas';
  canvas.setAttribute('aria-hidden', 'true');

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    callbacks.onWebGLFallback();
    return null;
  }

  renderer.setPixelRatio(Math.min(cfg.maxPixelRatio, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new Scene();
  const camera = new PerspectiveCamera(cfg.fovDeg, 16 / 9, 0.1, 60);
  camera.position.set(0, cfg.camHeightAboveBoxes, cfg.camPosZ);
  camera.lookAt(0, 0, 0);

  // Exact baseline studio lighting (so boxes match baseline matte contrast pixel-for-pixel)
  // Lights illuminate BOTH layer 0 (sharp) and layer 1 (blurred non-selected boxes).
  const ambientLight = new AmbientLight(0xffffff, 0.48);
  ambientLight.layers.enable(1);
  scene.add(ambientLight);

  const keyLight = new DirectionalLight(0xffffff, 0.96);
  keyLight.position.set(4.2, 7.8, 6.8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(cfg.shadowMapSize, cfg.shadowMapSize);
  keyLight.shadow.camera.left = -9;
  keyLight.shadow.camera.right = 9;
  keyLight.shadow.camera.top = 9;
  keyLight.shadow.camera.bottom = -9;
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 28;
  keyLight.shadow.bias = -0.00045;
  keyLight.shadow.normalBias = 0.025;
  keyLight.layers.enable(1);
  scene.add(keyLight);

  const rimLight = new DirectionalLight(0xe4e8f0, 0.24);
  rimLight.position.set(-5.5, 3.6, -4.5);
  rimLight.layers.enable(1);
  scene.add(rimLight);

  // Reading-card pointer light (layer 0 only so it never washes out blurred background boxes)
  const pointerLight = new PointLight(0xffffff, 0, 14);
  scene.add(pointerLight);

  // Shared disposable assets tracker
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // ============================================================================
  // SELECTIVE SEPARABLE 9-TAP GAUSSIAN BLUR PIPELINE (D4)
  // Only active while a box is selected or transitioning (zero cost on shelf).
  // ============================================================================
  const makeRT = (w: number, h: number, depth: boolean): WebGLRenderTarget =>
    new WebGLRenderTarget(Math.max(2, w), Math.max(2, h), {
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      format: RGBAFormat,
      depthBuffer: depth,
      stencilBuffer: false,
    });

  let blurRtW = 480;
  let blurRtH = 270;
  const rtBlurScene = track(makeRT(blurRtW, blurRtH, true));
  const rtBlurH = track(makeRT(blurRtW, blurRtH, false));
  const rtBlurV = track(makeRT(blurRtW, blurRtH, false));

  const postCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postQuadGeo = track(new PlaneGeometry(2, 2));

  const blurHMat = track(
    new ShaderMaterial({
      uniforms: {
        tDiffuse: { value: rtBlurScene.texture },
        uStep: { value: new Vector2(1 / blurRtW, 0) },
      },
      vertexShader: BLUR_VERTEX_SHADER,
      fragmentShader: BLUR_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    }),
  );
  const blurVMat = track(
    new ShaderMaterial({
      uniforms: {
        tDiffuse: { value: rtBlurH.texture },
        uStep: { value: new Vector2(0, 1 / blurRtH) },
      },
      vertexShader: BLUR_VERTEX_SHADER,
      fragmentShader: BLUR_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    }),
  );
  const compositeMat = track(
    new ShaderMaterial({
      uniforms: {
        tDiffuse: { value: rtBlurV.texture },
      },
      vertexShader: BLUR_VERTEX_SHADER,
      fragmentShader: COMPOSITE_FRAGMENT_SHADER,
      transparent: true,
      premultipliedAlpha: true,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      depthTest: false,
      depthWrite: false,
    }),
  );

  const blurHScene = new Scene();
  blurHScene.add(new Mesh(postQuadGeo, blurHMat));
  const blurVScene = new Scene();
  blurVScene.add(new Mesh(postQuadGeo, blurVMat));
  const compositeScene = new Scene();
  compositeScene.add(new Mesh(postQuadGeo, compositeMat));

  // Shared box & tray textures (exact baseline)
  const lidTex = track(createLidTexture(maxAnisotropy, false));
  const lidUnderTex = track(createLidTexture(maxAnisotropy, true));
  const leftTex = track(createSideWallTexture('#131313', '#0b0b0b', 0.44, false, maxAnisotropy));
  const rightTex = track(createSideWallTexture('#101010', '#070707', 0.46, false, maxAnisotropy));
  const backTex = track(createSideWallTexture('#0a0a0a', '#050505', 0.36, true, maxAnisotropy));
  const floorTex = track(createFloorDotTexture(maxAnisotropy));
  const trayPlateTex = track(createTrayPlateTexture(maxAnisotropy));
  const cardBackTex = track(createCardBackTexture(maxAnisotropy));
  const sheenTex = track(createScreenSheenTexture());
  const dropShadowTex = track(createSoftDropShadowTexture());

  // Shared box geometries (exact baseline proportions: 209 : 126 : 148)
  const BW = cfg.boxW;
  const BH = cfg.boxH;
  const BD = cfg.boxD;
  const WT = cfg.wallThickness;
  const LT = cfg.lidThickness;

  const frontBackGeo = track(new BoxGeometry(BW, BH, WT));
  const sideWallGeo = track(new BoxGeometry(WT, BH, BD - WT * 2 - 0.004));
  const bottomGeo = track(new BoxGeometry(BW - WT * 2 - 0.004, WT, BD - WT * 2 - 0.004));
  const lidGeo = track(new BoxGeometry(BW + 0.006, LT, BD + 0.006));
  const lidUnderGeo = track(new PlaneGeometry(BW - 0.01, BD - 0.01));
  const focusOutlineGeo = track(
    new EdgesGeometry(track(new BoxGeometry(BW + 0.03, BH + 0.04, BD + 0.03))),
  );
  const focusOutlineMat = track(
    new LineBasicMaterial({
      color: COLOR_EDGE_FOCUS.clone(),
      transparent: true,
      opacity: 0.95,
    }),
  );

  // ============================================================================
  // SHARED CARD GEOMETRIES & MATERIALS (supports BOTH 'simple' and 'layered')
  // ============================================================================
  const CW = cfg.cardW;
  const CH = cfg.cardH;
  const ACTIVE_CARD_T = isLayered ? cfg.cardT : cfg.cardSimpleT;
  const HALF_ACTIVE_T = ACTIVE_CARD_T * 0.5;
  const ACTIVE_STACK_T = isLayered ? cfg.cardStackThickness : cfg.cardSimpleStackThickness;
  const ACTIVE_FOLDER_PEEK = isLayered ? cfg.folderFrontPeekLayered : cfg.folderFrontPeekSimple;
  const ACTIVE_FOLDER_STEP_Y = isLayered ? cfg.folderStepYLayered : cfg.folderStepYSimple;
  const ACTIVE_FOLDER_STEP_Z = isLayered ? cfg.folderStepZLayered : cfg.folderStepZSimple;

  // 'simple' beveled slab (~0.08 thickness, rounded bevel edge + crisp front/back faces)
  const simpleSlabShape = createRoundedRectShape(CW - 0.024, CH - 0.024, 0.032);
  const simpleSlabGeo = track(
    new ExtrudeGeometry(simpleSlabShape, {
      depth: cfg.cardSimpleT - 0.024,
      bevelEnabled: true,
      bevelThickness: 0.012,
      bevelSize: 0.012,
      bevelSegments: 2,
      curveSegments: 4,
    }),
  );
  simpleSlabGeo.translate(0, 0, -(cfg.cardSimpleT - 0.024) * 0.5);
  const simpleFaceGeo = track(new PlaneGeometry(CW - 0.028, CH - 0.028));
  const simpleEdgeMat = track(
    new MeshStandardMaterial({
      color: 0x2a2a2a,
      roughness: 0.44,
      metalness: 0.3,
    }),
  );

  // 'layered' 5-layer machined cartridge geometries
  const HALF_CT = cfg.cardT * 0.5;
  const SCREEN_RECESS_Z = HALF_CT - 0.019;
  const SW = cfg.cardScreenW;
  const SH = cfg.cardScreenH;

  const bodyShape = createRoundedRectShape(CW - 0.04, CH - 0.04, 0.075);
  const cardBodyGeo = track(
    new ExtrudeGeometry(bodyShape, {
      depth: 0.08,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 3,
      curveSegments: 6,
    }),
  );
  cardBodyGeo.translate(0, 0, -0.05);

  const bezelOuterShape = createRoundedRectShape(CW - 0.012, CH - 0.012, 0.08);
  bezelOuterShape.holes.push(createRoundedRectHolePath(SW, SH, 0.042));
  const cardBezelGeo = track(
    new ExtrudeGeometry(bezelOuterShape, {
      depth: 0.012,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.006,
      bevelSegments: 2,
      curveSegments: 6,
    }),
  );
  cardBezelGeo.translate(0, 0, 0.052);

  const cardEdgeLoopGeo = track(
    createRoundedRectOutlineGeometry(CW - 0.01, CH - 0.01, 0.082, HALF_CT + 0.001, 6),
  );
  const notchShape = createRoundedRectShape(0.135, 0.02, 0.009);
  const accentNotchGeo = track(
    new ExtrudeGeometry(notchShape, {
      depth: 0.01,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 1,
      curveSegments: 4,
    }),
  );
  const cardBackGeo = track(new PlaneGeometry(CW - 0.14, CH - 0.14));

  const screenShape = createRoundedRectShape(SW + 0.01, SH + 0.01, 0.042);
  const cardScreenGeo = track(new ShapeGeometry(screenShape, 6));
  normalizeShapeGeometryUVs(cardScreenGeo, SW + 0.01, SH + 0.01);
  const cardSheenGeo = track(new PlaneGeometry(SW - 0.04, SH - 0.04));

  const TAB_W = cfg.cardTabW;
  const TAB_H = cfg.cardTabH;
  const TAB_T = cfg.cardTabT;
  const tabShape = createRoundedRectShape(TAB_W - 0.012, TAB_H - 0.012, 0.036);
  const cardTabGeo = track(
    new ExtrudeGeometry(tabShape, {
      depth: TAB_T - 0.012,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.006,
      bevelSegments: 2,
      curveSegments: 5,
    }),
  );
  cardTabGeo.translate(0, 0, -(TAB_T - 0.012) * 0.5);
  const tabFaceGeo = track(new PlaneGeometry(TAB_W - 0.024, TAB_H - 0.024));
  const tabOutlineGeo = track(
    createRoundedRectOutlineGeometry(TAB_W - 0.006, TAB_H - 0.006, 0.038, TAB_T * 0.5 + 0.001, 5),
  );
  const tabShadowGeo = track(new PlaneGeometry(TAB_W + 0.08, TAB_H + 0.12));

  const KEY_H = 0.165;
  const KEY_THICK = cfg.cardKeyH;
  const KEY_W_LIVE = 0.49;
  const KEY_W_REPO = 0.59;

  const makeKeyCapGeos = (kw: number) => {
    const kShape = createRoundedRectShape(kw - 0.014, KEY_H - 0.014, 0.024);
    const bodyGeo = track(
      new ExtrudeGeometry(kShape, {
        depth: KEY_THICK - 0.014,
        bevelEnabled: true,
        bevelThickness: 0.007,
        bevelSize: 0.007,
        bevelSegments: 2,
        curveSegments: 4,
      }),
    );
    bodyGeo.translate(0, 0, 0.007);
    const faceGeo = track(new PlaneGeometry(kw - 0.028, KEY_H - 0.028));
    const rimGeo = track(
      createRoundedRectOutlineGeometry(kw - 0.01, KEY_H - 0.01, 0.026, KEY_THICK + 0.0008, 4),
    );
    const shadowGeo = track(new PlaneGeometry(kw + 0.07, KEY_H + 0.07));
    return { bodyGeo, faceGeo, rimGeo, shadowGeo };
  };
  const liveKeyGeos = makeKeyCapGeos(KEY_W_LIVE);
  const repoKeyGeos = makeKeyCapGeos(KEY_W_REPO);

  const cardMetalMat = track(
    new MeshStandardMaterial({ color: 0x1b1c1d, metalness: 0.36, roughness: 0.44 }),
  );
  const cardBezelMat = track(
    new MeshStandardMaterial({ color: 0x161718, metalness: 0.38, roughness: 0.4 }),
  );
  const cardTabBodyMat = track(
    new MeshStandardMaterial({ color: 0x1e201f, metalness: 0.42, roughness: 0.36 }),
  );
  const cardTabOutlineMat = track(
    new LineBasicMaterial({ color: 0x6c7570, transparent: true, opacity: 0.65 }),
  );
  const accentNotchMat = track(
    new MeshStandardMaterial({
      color: 0x3dff8a,
      emissive: 0x3dff8a,
      emissiveIntensity: 0.95,
      roughness: 0.3,
      metalness: 0.15,
    }),
  );
  const cardBackMat = track(
    new MeshStandardMaterial({
      map: cardBackTex,
      emissive: 0xffffff,
      emissiveMap: cardBackTex,
      emissiveIntensity: 0.32,
      roughness: 0.68,
      metalness: 0.14,
    }),
  );
  const sharedSheenMat = track(
    new MeshBasicMaterial({
      map: sheenTex,
      transparent: true,
      opacity: 0.18,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const sharedDropShadowMat = track(
    new MeshBasicMaterial({
      map: dropShadowTex,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    }),
  );

  const boxes: BoxRuntime[] = [];
  const allBoxHitMeshes: Mesh[] = [];
  const allCards: CardRuntime[] = [];
  const cardsById = new Map<string, CardRuntime>();

  const makeBoxMat = (tex?: CanvasTexture, baseHex = 0x141414): MeshStandardMaterial =>
    track(
      new MeshStandardMaterial({
        color: tex ? 0xffffff : baseHex,
        map: tex ?? null,
        emissive: tex ? 0xffffff : 0x000000,
        emissiveMap: tex ?? null,
        emissiveIntensity: tex ? 0.62 : 0,
        roughness: 0.68,
        metalness: 0.14,
      }),
    );

  // Build category boxes + ONE persistent card object per project (in active cardStyle)
  categories.forEach((groupData, boxIndex) => {
    const root = new Group();
    const wallMaterials: MeshStandardMaterial[] = [];
    const hitMeshes: Mesh[] = [];

    const focusOutline = new LineSegments(focusOutlineGeo, focusOutlineMat);
    focusOutline.visible = false;
    root.add(focusOutline);

    const frontCanvas = document.createElement('canvas');
    frontCanvas.width = 512;
    frontCanvas.height = 310;
    paintBoxFrontWall(frontCanvas, groupData.category.label, false, false);
    const frontTex = track(new CanvasTexture(frontCanvas));
    frontTex.colorSpace = SRGBColorSpace;
    frontTex.anisotropy = maxAnisotropy;

    const frontFaceMat = makeBoxMat(frontTex);
    const backFaceMat = makeBoxMat(backTex);
    const leftFaceMat = makeBoxMat(leftTex);
    const rightFaceMat = makeBoxMat(rightTex);
    const floorFaceMat = makeBoxMat(floorTex);
    const lidFaceMat = makeBoxMat(lidTex);
    const lidUnderMat = makeBoxMat(lidUnderTex);
    wallMaterials.push(
      frontFaceMat,
      backFaceMat,
      leftFaceMat,
      rightFaceMat,
      floorFaceMat,
      lidFaceMat,
      lidUnderMat,
    );

    const addWall = (
      geo: BoxGeometry,
      mat: MeshStandardMaterial,
      x: number,
      y: number,
      z: number,
      castShadow: boolean,
      receiveShadow: boolean,
      parent: Object3D = root,
    ): Mesh => {
      const m = new Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = castShadow;
      m.receiveShadow = receiveShadow;
      m.userData.boxIndex = boxIndex;
      parent.add(m);
      hitMeshes.push(m);
      allBoxHitMeshes.push(m);
      return m;
    };

    addWall(frontBackGeo, frontFaceMat, 0, 0, BD * 0.5 - WT * 0.5, false, false);
    addWall(frontBackGeo, backFaceMat, 0, 0, -BD * 0.5 + WT * 0.5, false, true);
    addWall(sideWallGeo, leftFaceMat, -BW * 0.5 + WT * 0.5, 0, 0, false, true);
    addWall(sideWallGeo, rightFaceMat, BW * 0.5 - WT * 0.5, 0, 0, false, true);
    addWall(bottomGeo, floorFaceMat, 0, -BH * 0.5 + WT * 0.5, 0, false, true);

    const hinge = new Group();
    hinge.position.set(0, BH * 0.5, -BD * 0.5);
    root.add(hinge);

    addWall(lidGeo, lidFaceMat, 0, LT * 0.5 + 0.002, BD * 0.5, true, true, hinge);

    const lidUnderMesh = new Mesh(lidUnderGeo, lidUnderMat);
    lidUnderMesh.rotation.x = Math.PI * 0.5;
    lidUnderMesh.position.set(0, 0.001, BD * 0.5);
    lidUnderMesh.visible = false;
    lidUnderMesh.userData.boxIndex = boxIndex;
    hinge.add(lidUnderMesh);

    const cards: CardRuntime[] = groupData.projects.map((project, folderIndex) => {
      const cardRoot = new Group();
      let runtime: CardRuntime;

      if (!isLayered) {
        // ---- SIMPLE STYLE: one beveled slab (~0.08 thick) + single high-res front face ----
        const slabMesh = new Mesh(simpleSlabGeo, simpleEdgeMat);
        slabMesh.castShadow = true;
        slabMesh.receiveShadow = true;
        cardRoot.add(slabMesh);

        const simpleCanvas = document.createElement('canvas');
        simpleCanvas.width = cfg.cardSimpleTextureW;
        simpleCanvas.height = cfg.cardSimpleTextureH;
        const simpleTex = track(new CanvasTexture(simpleCanvas));
        simpleTex.colorSpace = SRGBColorSpace;
        simpleTex.anisotropy = maxAnisotropy;

        const simpleFrontMat = track(
          new MeshStandardMaterial({
            map: simpleTex,
            emissive: 0xffffff,
            emissiveMap: simpleTex,
            emissiveIntensity: 0.52,
            roughness: 0.48,
            metalness: 0.08,
          }),
        );

        const simpleFaceMesh = new Mesh(simpleFaceGeo, simpleFrontMat);
        simpleFaceMesh.position.set(0, 0, cfg.cardSimpleT * 0.5 + 0.0008);
        simpleFaceMesh.receiveShadow = true;
        cardRoot.add(simpleFaceMesh);

        const simpleBackMesh = new Mesh(simpleFaceGeo, cardBackMat);
        simpleBackMesh.rotation.y = Math.PI;
        simpleBackMesh.position.set(0, 0, -cfg.cardSimpleT * 0.5 - 0.0008);
        cardRoot.add(simpleBackMesh);

        const cardHitMeshes: Mesh[] = [simpleFaceMesh, slabMesh];

        runtime = {
          project,
          style: 'simple',
          root: cardRoot,
          hitMeshes: cardHitMeshes,
          homeBoxIndex: boxIndex,
          homeFolderIndex: folderIndex,
          baseDimensions: { w: CW, h: CH, t: cfg.cardSimpleT },
          simpleFaceMesh,
          simpleCanvas,
          simpleTex,
          simpleButtons: [],
          simpleDrawKey: '',
          edgeLoopMat: null,
          screenGroup: null,
          sheenMesh: null,
          tabGroup: null,
          tabShadowMesh: null,
          tabCanvas: null,
          tabTex: null,
          screenCanvas: null,
          screenTex: null,
          keys: [],
          keyHitMeshes: [],
          tabBaseY: 0,
          tabBaseZ: 0,
          tabDrawKey: '',
          location: 'box',
          busy: false,
          hoveredBtn: -1,
          focusedBtn: -1,
          pressedBtn: -1,
          tabHovered: false,
          tabFocused: false,
          trayFocused: false,
          trayOffX: 0,
          trayOffZ: 0,
          trayYaw: 0,
        };

        for (const hm of cardHitMeshes) {
          hm.userData.runtime = runtime;
        }
        drawSimpleCardFace(runtime, true);
      } else {
        // ---- LAYERED STYLE: 5-layer machined 3D cartridge ----
        const bodyMesh = new Mesh(cardBodyGeo, cardMetalMat);
        bodyMesh.castShadow = true;
        bodyMesh.receiveShadow = true;
        cardRoot.add(bodyMesh);

        const bezelMesh = new Mesh(cardBezelGeo, cardBezelMat);
        bezelMesh.castShadow = true;
        bezelMesh.receiveShadow = true;
        cardRoot.add(bezelMesh);

        const edgeLoopMat = track(
          new LineBasicMaterial({
            color: COLOR_EDGE_NEUTRAL.clone(),
            transparent: true,
            opacity: 0.44,
          }),
        );
        cardRoot.add(new LineLoop(cardEdgeLoopGeo, edgeLoopMat));

        const notchMesh = new Mesh(accentNotchGeo, accentNotchMat);
        notchMesh.position.set(CW * 0.5 - 0.22, CH * 0.5 - 0.052, HALF_CT - 0.004);
        cardRoot.add(notchMesh);

        const backMesh = new Mesh(cardBackGeo, cardBackMat);
        backMesh.rotation.y = Math.PI;
        backMesh.position.set(0, 0, -HALF_CT - 0.0015);
        cardRoot.add(backMesh);

        const screenGroup = new Group();
        screenGroup.position.set(0, 0, SCREEN_RECESS_Z);
        cardRoot.add(screenGroup);

        const screenCanvas = document.createElement('canvas');
        screenCanvas.width = cfg.cardScreenTextureW;
        screenCanvas.height = cfg.cardScreenTextureH;
        const screenTex = track(new CanvasTexture(screenCanvas));
        screenTex.colorSpace = SRGBColorSpace;
        screenTex.anisotropy = maxAnisotropy;

        const screenMat = track(
          new MeshStandardMaterial({
            map: screenTex,
            emissive: 0xffffff,
            emissiveMap: screenTex,
            emissiveIntensity: 0.65,
            roughness: 0.42,
            metalness: 0.06,
          }),
        );

        const screenMesh = new Mesh(cardScreenGeo, screenMat);
        screenMesh.receiveShadow = true;
        screenGroup.add(screenMesh);

        const sheenMesh = new Mesh(cardSheenGeo, sharedSheenMat);
        sheenMesh.position.set(0, 0, 0.0022);
        sheenMesh.visible = false;
        screenGroup.add(sheenMesh);

        const tabBaseY = 0.365;
        const tabBaseZ = SCREEN_RECESS_Z + cfg.cardTabZOffset;

        const tabShadowMesh = new Mesh(tabShadowGeo, sharedDropShadowMat);
        tabShadowMesh.position.set(0, tabBaseY - 0.032, SCREEN_RECESS_Z + 0.0015);
        cardRoot.add(tabShadowMesh);

        const tabGroup = new Group();
        tabGroup.position.set(0, tabBaseY, tabBaseZ);
        cardRoot.add(tabGroup);

        const tabMesh = new Mesh(cardTabGeo, cardTabBodyMat);
        tabMesh.castShadow = true;
        tabMesh.receiveShadow = true;
        tabGroup.add(tabMesh);

        const tabCanvas = document.createElement('canvas');
        tabCanvas.width = 1024;
        tabCanvas.height = 144;
        const tabTex = track(new CanvasTexture(tabCanvas));
        tabTex.colorSpace = SRGBColorSpace;
        tabTex.anisotropy = maxAnisotropy;

        const tabFaceMat = track(
          new MeshStandardMaterial({
            map: tabTex,
            emissive: 0xffffff,
            emissiveMap: tabTex,
            emissiveIntensity: 0.75,
            roughness: 0.38,
            metalness: 0.14,
          }),
        );
        const tabFaceMesh = new Mesh(tabFaceGeo, tabFaceMat);
        tabFaceMesh.position.set(0, 0, TAB_T * 0.5 + 0.0008);
        tabGroup.add(tabFaceMesh);
        tabGroup.add(new LineLoop(tabOutlineGeo, cardTabOutlineMat));

        const keySpecs: CardKeySpec[] = [];
        if (project.links.live) {
          keySpecs.push({ kind: 'live', label: copy.desktopLiveLabel, url: project.links.live });
        }
        if (project.links.repo) {
          keySpecs.push({ kind: 'repo', label: copy.desktopGithubLabel, url: project.links.repo });
        }

        const keys: CardKeyRuntime[] = [];
        const keyHitMeshes: Mesh[] = [];
        let keyCursorX = -SW * 0.5 + 0.105;
        const keyBaseY = -0.345;
        const keyBaseZ = SCREEN_RECESS_Z + 0.003;

        keySpecs.forEach((spec, idx) => {
          const isLive = spec.kind === 'live';
          const kw = isLive ? KEY_W_LIVE : KEY_W_REPO;
          const geos = isLive ? liveKeyGeos : repoKeyGeos;
          const centerX = keyCursorX + kw * 0.5;
          keyCursorX += kw + 0.085;

          const keyGroup = new Group();
          keyGroup.position.set(centerX, keyBaseY, keyBaseZ);
          cardRoot.add(keyGroup);

          const keyShadow = new Mesh(geos.shadowGeo, sharedDropShadowMat);
          keyShadow.position.set(0, -0.014, -0.0012);
          keyGroup.add(keyShadow);

          const bodyMat = track(
            new MeshStandardMaterial({
              color: isLive ? 0x132018 : 0x1a1a1a,
              emissive: 0x3dff8a,
              emissiveIntensity: isLive ? 0.08 : 0,
              metalness: 0.34,
              roughness: 0.38,
            }),
          );
          const keyCapMesh = new Mesh(geos.bodyGeo, bodyMat);
          keyCapMesh.castShadow = true;
          keyCapMesh.receiveShadow = true;
          keyGroup.add(keyCapMesh);

          const rimMat = track(
            new LineBasicMaterial({
              color: isLive ? COLOR_KEY_RIM_LIVE.clone() : COLOR_KEY_RIM_REPO.clone(),
              transparent: true,
              opacity: isLive ? 0.92 : 0.72,
            }),
          );
          keyGroup.add(new LineLoop(geos.rimGeo, rimMat));

          const labelCanvas = document.createElement('canvas');
          labelCanvas.width = 512;
          labelCanvas.height = 160;
          const labelTex = track(new CanvasTexture(labelCanvas));
          labelTex.colorSpace = SRGBColorSpace;
          labelTex.anisotropy = maxAnisotropy;

          const labelMat = track(
            new MeshStandardMaterial({
              map: labelTex,
              emissive: 0xffffff,
              emissiveMap: labelTex,
              emissiveIntensity: 0.8,
              roughness: 0.34,
              metalness: 0.08,
            }),
          );
          const labelMesh = new Mesh(geos.faceGeo, labelMat);
          labelMesh.position.set(0, 0, KEY_THICK + 0.0012);
          keyGroup.add(labelMesh);

          const keyRuntime: CardKeyRuntime = {
            index: idx,
            spec,
            group: keyGroup,
            hitMesh: keyCapMesh,
            bodyMat,
            rimMat,
            labelCanvas,
            labelTex,
            baseX: centerX,
            baseY: keyBaseY,
            baseZ: keyBaseZ,
            hoverAmount: 0,
            pressAmount: 0,
            lastHighlighted: false,
          };
          paintKeyCapLabel(keyRuntime, false, true);
          keys.push(keyRuntime);
          keyHitMeshes.push(keyCapMesh, labelMesh);
        });

        const cardHitMeshes: Mesh[] = [bodyMesh, bezelMesh, screenMesh, tabMesh, tabFaceMesh];

        runtime = {
          project,
          style: 'layered',
          root: cardRoot,
          hitMeshes: cardHitMeshes,
          homeBoxIndex: boxIndex,
          homeFolderIndex: folderIndex,
          baseDimensions: { w: CW, h: CH, t: cfg.cardT },
          simpleFaceMesh: null,
          simpleCanvas: null,
          simpleTex: null,
          simpleButtons: [],
          simpleDrawKey: '',
          edgeLoopMat,
          screenGroup,
          sheenMesh,
          tabGroup,
          tabShadowMesh,
          tabCanvas,
          tabTex,
          screenCanvas,
          screenTex,
          keys,
          keyHitMeshes,
          tabBaseY,
          tabBaseZ,
          tabDrawKey: '',
          location: 'box',
          busy: false,
          hoveredBtn: -1,
          focusedBtn: -1,
          pressedBtn: -1,
          tabHovered: false,
          tabFocused: false,
          trayFocused: false,
          trayOffX: 0,
          trayOffZ: 0,
          trayYaw: 0,
        };

        for (const hm of cardHitMeshes) {
          hm.userData.runtime = runtime;
        }
        for (const k of keys) {
          k.hitMesh.userData.runtime = runtime;
          k.hitMesh.userData.btnIndex = k.index;
          for (const ch of k.group.children) {
            ch.userData.runtime = runtime;
            ch.userData.btnIndex = k.index;
          }
        }
        paintLayeredScreen(runtime);
        paintLayeredTab(runtime, true);
      }

      cardRoot.userData = {
        card: true,
        projectId: project.id,
        title: project.title,
        dimensions: runtime.baseDimensions,
        runtime,
      };

      cardRoot.position.set(0, -0.02, BD * 0.5 - 0.24 - folderIndex * ACTIVE_FOLDER_STEP_Z);
      cardRoot.visible = false;
      root.add(cardRoot);

      allCards.push(runtime);
      cardsById.set(project.id, runtime);
      return runtime;
    });

    root.position.set(boxIndex * cfg.carouselSpacing, cfg.carouselBaseY, 0);
    root.rotation.set(0.08, 0, 0);
    scene.add(root);

    boxes.push({
      index: boxIndex,
      groupData,
      root,
      hinge,
      hitMeshes,
      wallMaterials,
      focusOutline,
      lidUnderMesh,
      frontCanvas,
      frontTex,
      cards,
      phase: boxIndex * 1.57 + 0.4,
      opacity: 1,
      lastAppliedOpacity: -1,
      lidTarget: 0,
      lidCurrent: 0,
      resetLidOpen: false,
      resetFastLid: false,
      openAtMs: 0,
      hovered: false,
      focused: false,
      frontStateKey: '0|0',
      currentLayer: 0,
    });
  });

  // Tray at low-right (scales with scene, never overlaps boxes or reading card)
  const trayGroup = new Group();
  trayGroup.position.set(3.5, -1.5, cfg.trayZ);
  trayGroup.rotation.y = cfg.trayYawRad;

  const trayTopMat = track(
    new MeshStandardMaterial({
      map: trayPlateTex,
      emissive: 0xffffff,
      emissiveMap: trayPlateTex,
      emissiveIntensity: 0.55,
      roughness: 0.62,
      metalness: 0.18,
      transparent: true,
      opacity: 0,
    }),
  );
  const traySideMat = track(
    new MeshStandardMaterial({
      color: 0x181818,
      roughness: 0.65,
      metalness: 0.2,
      transparent: true,
      opacity: 0,
    }),
  );
  const trayEdgeMat = track(
    new LineBasicMaterial({ color: 0x7a7a7a, transparent: true, opacity: 0 }),
  );

  const trayBaseGeo = track(new BoxGeometry(cfg.trayW, cfg.trayH, cfg.trayD));
  const trayBaseMesh = new Mesh(trayBaseGeo, [
    traySideMat,
    traySideMat,
    trayTopMat,
    traySideMat,
    traySideMat,
    traySideMat,
  ]);
  trayBaseMesh.receiveShadow = true;
  trayBaseMesh.castShadow = true;
  trayBaseMesh.add(new LineSegments(track(new EdgesGeometry(trayBaseGeo)), trayEdgeMat));
  trayGroup.add(trayBaseMesh);

  const addLip = (w: number, d: number, x: number, z: number): void => {
    const g = track(new BoxGeometry(w, cfg.trayLipH, d));
    const m = new Mesh(g, traySideMat);
    m.position.set(x, cfg.trayH * 0.5 + cfg.trayLipH * 0.5, z);
    m.castShadow = true;
    m.receiveShadow = true;
    m.add(new LineSegments(track(new EdgesGeometry(g)), trayEdgeMat));
    trayGroup.add(m);
  };
  addLip(cfg.trayW, cfg.trayLipT, 0, cfg.trayD * 0.5 - cfg.trayLipT * 0.5);
  addLip(cfg.trayW, cfg.trayLipT, 0, -cfg.trayD * 0.5 + cfg.trayLipT * 0.5);
  addLip(cfg.trayLipT, cfg.trayD, cfg.trayW * 0.5 - cfg.trayLipT * 0.5, 0);
  addLip(cfg.trayLipT, cfg.trayD, -cfg.trayW * 0.5 + cfg.trayLipT * 0.5, 0);
  scene.add(trayGroup);

  // Visible stage chrome buttons (← back, Reset, carousel ‹ › arrows, dot indicators)
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'shelf-back-btn';
  backBtn.textContent = copy.backButtonLabel;
  backBtn.setAttribute('aria-label', copy.backButtonAriaLabel);

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'shelf-reset-btn';
  resetBtn.textContent = copy.resetButtonLabel;
  resetBtn.setAttribute('aria-label', copy.resetButtonAriaLabel);

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'carousel-arrow carousel-arrow--prev';
  prevBtn.setAttribute('aria-label', copy.prevBoxAriaLabel);
  prevBtn.textContent = '‹';

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'carousel-arrow carousel-arrow--next';
  nextBtn.setAttribute('aria-label', copy.nextBoxAriaLabel);
  nextBtn.textContent = '›';

  const dotsWrap = document.createElement('div');
  dotsWrap.className = 'carousel-dots';
  dotsWrap.setAttribute('role', 'group');
  dotsWrap.setAttribute('aria-label', copy.sceneControlsAriaLabel);

  const dotBtns: HTMLButtonElement[] = boxes.map((b, i) => {
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'carousel-dot';
    d.setAttribute('aria-label', `${copy.goToCategoryAriaPrefix} ${b.groupData.category.label}`);
    d.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (state === 'shelf' && revealProgress >= cfg.revealInteractiveThreshold) {
        carouselTarget = i;
        syncControlsAndA11y();
      }
    });
    dotsWrap.appendChild(d);
    return d;
  });

  // Visually hidden, focusable DOM control layer for full keyboard & screen-reader parity
  const a11yLayer = document.createElement('div');
  a11yLayer.className = 'projects-3d-a11y';
  a11yLayer.setAttribute('role', 'region');
  a11yLayer.setAttribute('aria-label', copy.sceneControlsAriaLabel);

  const boxA11yBtns: HTMLButtonElement[] = boxes.map((b, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sr-only projects-3d-a11y__btn';
    btn.dataset.boxIndex = String(i);
    btn.setAttribute(
      'aria-label',
      `${copy.openCategoryAriaPrefix} ${b.groupData.category.label} ${copy.openCategoryAriaSuffix}`,
    );
    btn.setAttribute('aria-expanded', 'false');

    btn.addEventListener('focus', () => {
      if (state === 'shelf') carouselTarget = i;
      b.focused = true;
      updateBoxFrontVisual(b);
    });
    btn.addEventListener('blur', () => {
      b.focused = false;
      updateBoxFrontVisual(b);
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (revealProgress < cfg.revealInteractiveThreshold) return;
      if (state === 'shelf') {
        carouselTarget = i;
        requestSelectBox(i);
      }
    });
    a11yLayer.appendChild(btn);
    return btn;
  });

  const projectA11yBtns = new Map<string, HTMLButtonElement>();
  for (const card of allCards) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sr-only projects-3d-a11y__btn';
    btn.dataset.projectId = card.project.id;
    btn.setAttribute('aria-label', `${copy.openProjectAriaPrefix} ${card.project.title}`);
    btn.addEventListener('focus', () => {
      card.tabFocused = true;
      syncCardFocusVisual(card);
    });
    btn.addEventListener('blur', () => {
      card.tabFocused = false;
      syncCardFocusVisual(card);
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (revealProgress < cfg.revealInteractiveThreshold) return;
      lastOpenerEl = btn;
      requestOpenCard(card, false);
    });
    a11yLayer.appendChild(btn);
    projectA11yBtns.set(card.project.id, btn);
  }

  const readingLinksWrap = document.createElement('div');
  readingLinksWrap.className = 'projects-3d-a11y__links';
  a11yLayer.appendChild(readingLinksWrap);

  const trayA11yWrap = document.createElement('div');
  trayA11yWrap.className = 'projects-3d-a11y__tray';
  a11yLayer.appendChild(trayA11yWrap);

  stageEl.append(canvas, backBtn, resetBtn, prevBtn, nextBtn, dotsWrap, a11yLayer);
  stageEl.dataset.cardStyle = cardStyle;

  // Explicit 8-state machine & runtime state (start on index 0 = API per D1)
  let state: SceneState = 'shelf';
  let selectedIndex: number | null = null;
  let blurFocusBoxIndex: number | null = null;
  let blurAmount = 0;
  let readingCard: CardRuntime | null = null;
  let trayCards: CardRuntime[] = [];
  let queuedAction: QueuedAction = null;
  let lastOpenerEl: HTMLElement | null = null;

  let carouselTarget = 0;
  let carouselPos = 0;
  let carouselVel = 0;
  let revealProgress = 1;
  let isNearViewport = true;
  let wasSectionVisibleEnough = false;
  let isTabHidden = document.hidden;
  let isDestroyed = false;
  let fidelityInspectMode = false;
  let canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  // Dynamic responsive layout metrics (recomputed on resize)
  let dynamicCarouselSpacing: number = cfg.carouselSpacing;
  let dynamicCarouselBaseY: number = cfg.carouselBaseY;
  let dynamicReadScale = 1.35;
  let dynamicTrayGroupScale = 0.92;
  let stageWidthPx = 1280;
  let stageHeightPx = 720;

  let stateTimerId: number | null = null;
  const resetTimers: number[] = [];
  const activeFlights: ActiveFlight[] = [];

  // Reusable scratch math objects & arrays (ZERO per-frame heap allocations in tickScene)
  const raycaster = new Raycaster();
  const pointerNdc = new Vector2();
  const ptrNorm = { x: 0, y: 0 };
  const tilt = { x: 0, y: 0 };
  let lastPointerMoveAtMs = -10000;
  let readingMotionFactor = 0;

  const readPos = new Vector3(0, 0.2, 5.5);
  const readQuat = new Quaternion();
  const identityQuat = new Quaternion();
  const tmpVec = new Vector3();
  const tmpVec2 = new Vector3();
  const tmpQuat = new Quaternion();
  const tmpQuat2 = new Quaternion();
  const tmpEuler = new Euler();
  const dummyObj = new Object3D();
  const camDir = new Vector3();
  const scratchInBoxCards: CardRuntime[] = [];
  const scratchHitList: Object3D[] = [];
  let trayOpacity = 0;
  let elapsedSec = 0;
  let lastHint = '';
  let traySpreadCount = 0;

  let downState: {
    x: number;
    lx: number;
    lastMs: number;
    pointerId: number;
    pressedKeyIdx: number;
  } | null = null;
  let isDraggingCarousel = false;

  function clearStateTimer(): void {
    if (stateTimerId !== null) {
      window.clearTimeout(stateTimerId);
      stateTimerId = null;
    }
  }

  function clearResetTimers(): void {
    while (resetTimers.length > 0) {
      const id = resetTimers.pop();
      if (id !== undefined) window.clearTimeout(id);
    }
  }

  function syncCardFocusVisual(card: CardRuntime): void {
    if (card.style === 'simple') {
      drawSimpleCardFace(card);
      return;
    }
    const isFocused = card.tabFocused || card.trayFocused;
    if (card.edgeLoopMat) {
      card.edgeLoopMat.color.copy(isFocused ? COLOR_EDGE_FOCUS : COLOR_EDGE_NEUTRAL);
      card.edgeLoopMat.opacity = isFocused ? 0.92 : 0.44;
    }
    paintLayeredTab(card);
  }

  function resetCardSublayers(card: CardRuntime): void {
    if (card.style === 'simple') {
      drawSimpleCardFace(card, true);
      return;
    }
    card.screenGroup?.position.set(0, 0, SCREEN_RECESS_Z);
    card.tabGroup?.position.set(0, card.tabBaseY, card.tabBaseZ);
    card.tabShadowMesh?.position.set(0, card.tabBaseY - 0.032, SCREEN_RECESS_Z + 0.0015);
    if (card.sheenMesh) card.sheenMesh.visible = false;
    for (let i = 0; i < card.keys.length; i++) {
      const k = card.keys[i]!;
      k.hoverAmount = 0;
      k.pressAmount = 0;
      k.group.position.set(k.baseX, k.baseY, k.baseZ);
      k.bodyMat.emissiveIntensity = k.spec.kind === 'live' ? 0.08 : 0;
      k.rimMat.color.copy(k.spec.kind === 'live' ? COLOR_KEY_RIM_LIVE : COLOR_KEY_RIM_REPO);
      k.rimMat.opacity = k.spec.kind === 'live' ? 0.92 : 0.72;
      paintKeyCapLabel(k, false);
    }
  }

  function updateBoxFrontVisual(box: BoxRuntime): void {
    const nextKey = `${box.hovered ? 1 : 0}|${box.focused ? 1 : 0}`;
    if (box.frontStateKey !== nextKey) {
      box.frontStateKey = nextKey;
      paintBoxFrontWall(box.frontCanvas, box.groupData.category.label, box.hovered, box.focused);
      box.frontTex.needsUpdate = true;
    }
    box.focusOutline.visible = box.focused;
  }

  function syncBoxLayersForBlur(useBlur: boolean): void {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      const wantLayer: 0 | 1 = useBlur && blurFocusBoxIndex !== null && b.index !== blurFocusBoxIndex ? 1 : 0;
      if (b.currentLayer !== wantLayer) {
        b.currentLayer = wantLayer;
        setLayerRecursive(b.root, wantLayer);
      }
    }
  }

  function getCardLinkSpecs(card: CardRuntime): Array<{ label: string; url: string; kind: 'live' | 'repo' }> {
    if (card.style === 'simple') {
      return card.simpleButtons.map((b) => ({ label: b.label, url: b.url, kind: b.kind }));
    }
    return card.keys.map((k) => ({ label: k.spec.label, url: k.spec.url, kind: k.spec.kind }));
  }

  function syncReadingLinksA11y(): void {
    readingLinksWrap.replaceChildren();
    if (!readingCard || state !== 'reading') return;
    const card = readingCard;
    const links = getCardLinkSpecs(card);

    links.forEach((btnSpec, idx) => {
      const a = document.createElement('a');
      a.className = 'sr-only projects-3d-a11y__link';
      a.href = btnSpec.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `${card.project.title} — ${btnSpec.label}`;
      a.addEventListener('focus', () => {
        card.focusedBtn = idx;
        if (card.style === 'simple') drawSimpleCardFace(card);
      });
      a.addEventListener('blur', () => {
        if (card.focusedBtn === idx) {
          card.focusedBtn = -1;
          if (card.style === 'simple') drawSimpleCardFace(card);
        }
      });
      readingLinksWrap.appendChild(a);
    });
  }

  function syncTrayA11y(): void {
    trayA11yWrap.replaceChildren();
    const canInteract = state !== 'resetting' && revealProgress >= cfg.revealInteractiveThreshold;
    for (let i = trayCards.length - 1; i >= 0; i--) {
      const card = trayCards[i];
      if (!card) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sr-only projects-3d-a11y__btn';
      btn.dataset.trayProjectId = card.project.id;
      btn.setAttribute('aria-label', `${copy.reopenTrayAriaPrefix} ${card.project.title}`);
      btn.disabled = !canInteract;
      btn.tabIndex = canInteract ? 0 : -1;
      btn.addEventListener('focus', () => {
        card.trayFocused = true;
        syncCardFocusVisual(card);
      });
      btn.addEventListener('blur', () => {
        card.trayFocused = false;
        syncCardFocusVisual(card);
      });
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        lastOpenerEl = btn;
        requestOpenCard(card, true);
      });
      trayA11yWrap.appendChild(btn);
    }
  }

  function syncControlsAndA11y(): void {
    const interactive = revealProgress >= cfg.revealInteractiveThreshold;
    const hasSingleCategory = boxes.length <= 1;
    const showCarouselNav =
      !hasSingleCategory && (state === 'shelf' || state === 'deselecting') && selectedIndex === null;
    const showBack =
      state !== 'shelf' &&
      state !== 'resetting' &&
      (selectedIndex !== null || readingCard !== null);
    const showReset =
      state !== 'resetting' &&
      (trayCards.length > 0 || selectedIndex !== null || readingCard !== null);

    backBtn.classList.toggle('shelf-back-btn--visible', showBack);
    backBtn.disabled = !showBack;
    backBtn.tabIndex = showBack ? 0 : -1;
    backBtn.setAttribute('aria-hidden', showBack ? 'false' : 'true');

    resetBtn.classList.toggle('shelf-reset-btn--visible', showReset);
    resetBtn.disabled = !showReset;
    resetBtn.tabIndex = showReset ? 0 : -1;
    resetBtn.setAttribute('aria-hidden', showReset ? 'false' : 'true');

    prevBtn.classList.toggle('carousel-arrow--hidden', !showCarouselNav);
    nextBtn.classList.toggle('carousel-arrow--hidden', !showCarouselNav);
    dotsWrap.classList.toggle('carousel-dots--hidden', !showCarouselNav);

    const activeIdx = clamp(Math.round(carouselTarget), 0, Math.max(0, boxes.length - 1));
    prevBtn.disabled = !showCarouselNav || !interactive || activeIdx <= 0;
    nextBtn.disabled = !showCarouselNav || !interactive || activeIdx >= boxes.length - 1;
    prevBtn.tabIndex = showCarouselNav ? 0 : -1;
    nextBtn.tabIndex = showCarouselNav ? 0 : -1;

    dotBtns.forEach((d, i) => {
      const on = i === activeIdx;
      d.classList.toggle('carousel-dot--active', on);
      d.setAttribute('aria-pressed', on ? 'true' : 'false');
      d.disabled = !showCarouselNav || !interactive;
      d.tabIndex = showCarouselNav ? 0 : -1;
    });

    boxA11yBtns.forEach((btn, i) => {
      const isSelected = selectedIndex === i && state !== 'shelf' && state !== 'resetting';
      const canOpen = state === 'shelf' && interactive;
      btn.setAttribute('aria-expanded', isSelected ? 'true' : 'false');
      btn.disabled = !canOpen;
      btn.tabIndex = canOpen ? 0 : -1;
    });

    for (const card of allCards) {
      const btn = projectA11yBtns.get(card.project.id);
      if (!btn) continue;
      const inSelectedBox =
        selectedIndex === card.homeBoxIndex &&
        card.location === 'box' &&
        (state === 'selected' || state === 'reading' || state === 'opening' || state === 'throwing');
      const isActiveReading = readingCard === card;
      btn.disabled = !inSelectedBox;
      btn.tabIndex = inSelectedBox ? 0 : -1;
      if (isActiveReading) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    syncReadingLinksA11y();
    syncTrayA11y();

    let hintText: string;
    if (state === 'opening' || state === 'reading') {
      hintText = copy.cardOpenHint;
    } else if (selectedIndex !== null && state !== 'shelf' && state !== 'deselecting') {
      hintText = copy.selectedHint;
    } else if (trayCards.length > 0) {
      hintText = `${copy.shelfHint}. ${copy.shelfHintTraySuffix}`;
    } else {
      hintText = copy.shelfHint;
    }
    if (hintText !== lastHint) {
      lastHint = hintText;
      callbacks.onHintChange(hintText);
    }

    stageEl.dataset.sceneState = state;
    stageEl.dataset.centeredBox = String(activeIdx);
    stageEl.dataset.selectedBox = selectedIndex === null ? '' : String(selectedIndex);
    stageEl.dataset.readingId = readingCard?.project.id ?? '';
    stageEl.dataset.trayIds = trayCards.map((c) => c.project.id).join(',');
  }

  function unprojectToZPlane(ndcX: number, ndcY: number, planeZ: number, out: Vector3): Vector3 {
    tmpVec.set(ndcX, ndcY, 0.5).unproject(camera);
    tmpVec2.copy(tmpVec).sub(camera.position).normalize();
    const denom = Math.abs(tmpVec2.z) < 0.0001 ? -0.0001 : tmpVec2.z;
    const t = (planeZ - camera.position.z) / denom;
    return out.copy(camera.position).addScaledVector(tmpVec2, t);
  }

  function computeCameraAndLayout(): void {
    const w = stageEl.clientWidth || 1280;
    const h = stageEl.clientHeight || cfg.stageMinHeightPx;
    if (w <= 0 || h <= 0) return;

    stageWidthPx = w;
    stageHeightPx = h;
    renderer.setSize(w, h, false);

    // Resize selective blur half-res render targets cleanly
    const nextRtW = Math.max(2, Math.round(w * cfg.unselectedBlurTargetScale));
    const nextRtH = Math.max(2, Math.round(h * cfg.unselectedBlurTargetScale));
    if (nextRtW !== blurRtW || nextRtH !== blurRtH) {
      blurRtW = nextRtW;
      blurRtH = nextRtH;
      rtBlurScene.setSize(blurRtW, blurRtH);
      rtBlurH.setSize(blurRtW, blurRtH);
      rtBlurV.setSize(blurRtW, blurRtH);
    }

    const aspect = w / h;
    camera.aspect = aspect;

    const narrowFactor = aspect < 1.55 ? lerp(1, 1.55 / Math.max(0.62, aspect), 0.62) : 1;
    const camZ = cfg.camPosZ * narrowFactor;
    const halfFovRad = (cfg.fovDeg * Math.PI) / 360;
    const tanHalfFov = Math.tan(halfFovRad);

    // 1. Vertical framing: preserve exact baseline downward viewing angle (~15deg onto box lids)
    //    while centering the row in the free band between heading/hint and dots.
    const headerEl = stageEl.parentElement?.querySelector<HTMLElement>('.projects__header--3d');
    const stageRect = stageEl.getBoundingClientRect();
    let freeTopPx = 86;
    if (headerEl && stageRect.height > 0) {
      const hr = headerEl.getBoundingClientRect();
      if (hr.height > 0) {
        freeTopPx = clamp(hr.bottom - stageRect.top + 12, 68, h * 0.24);
      }
    }
    const freeBottomPx = Math.max(freeTopPx + 220, h - 114);
    const freeCenterPx = (freeTopPx + freeBottomPx) * 0.5;
    const targetBoxNdcY = 1 - (2 * freeCenterPx) / h;

    // Rigidly translate camera & lookAt together so boxes sit at y = 0 with baseline lid pitch
    dynamicCarouselBaseY = cfg.carouselBaseY;
    const halfVisH = Math.hypot(camZ, cfg.camHeightAboveBoxes) * tanHalfFov;
    const lookY = -targetBoxNdcY * halfVisH;
    const camY = lookY + cfg.camHeightAboveBoxes * (0.92 + 0.08 * narrowFactor);

    camera.position.set(0, camY, camZ);
    camera.lookAt(0, lookY, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    // Align prev/next arrows vertically with the projected box visual center
    const visualCenterY = tmpVec.set(0, dynamicCarouselBaseY + 0.08, 0).project(camera).y;
    const arrowTopPx = clamp(
      Math.round((-visualCenterY * 0.5 + 0.5) * h),
      freeTopPx + 44,
      freeBottomPx - 44,
    );
    prevBtn.style.top = `${arrowTopPx}px`;
    nextBtn.style.top = `${arrowTopPx}px`;

    // 2. Cohesive prototype carousel spacing (gentle aspect scaling, keeps tight carousel rhythm)
    dynamicCarouselSpacing = clamp(
      cfg.carouselSpacing * Math.pow(Math.max(1, aspect) / 1.85, 0.35),
      cfg.carouselSpacingMin,
      cfg.carouselSpacingMax,
    );

    // 3. Reading card position & exact responsive reading scale (~30-34% viewport width, max ~560px)
    camera.getWorldDirection(camDir);
    const readDist = cfg.readDistanceFromCam * narrowFactor;
    readPos.copy(camera.position).addScaledVector(camDir, readDist);

    const readBandCenterPx = (freeTopPx + (h - 76)) * 0.5;
    const readTargetNdcY = 1 - (2 * readBandCenterPx) / h;
    const readVisH = 2 * readDist * tanHalfFov;
    const readVisW = readVisH * aspect;
    const readPlaneCenter = unprojectToZPlane(0, readTargetNdcY, readPos.z, tmpVec);
    readPos.y = readPlaneCenter.y;

    dummyObj.position.copy(readPos);
    dummyObj.lookAt(camera.position);
    readQuat.copy(dummyObj.quaternion);

    const targetCardPxW = clamp(w * cfg.readTargetWidthRatio, cfg.readMinWidthPx, cfg.readMaxWidthPx);
    const desiredCardWorldW = (targetCardPxW / w) * readVisW;
    const scaleByW = desiredCardWorldW / CW;
    const scaleByH = (readVisH * cfg.readMaxHeightRatio) / CH;
    dynamicReadScale = Math.min(scaleByW, scaleByH);

    // 4. Tray scales with scene, sits low-right, strictly below carousel row & right of reading card
    dynamicTrayGroupScale = clamp(Math.min(w / 1600, h / 780), 0.72, 1.0);
    trayGroup.scale.setScalar(dynamicTrayGroupScale);

    const trayDist = Math.max(2.5, camZ - cfg.trayZ);
    const trayHalfH = tanHalfFov * trayDist;
    const trayHalfW = trayHalfH * aspect;
    const trayHalfFootprintX = cfg.trayW * dynamicTrayGroupScale * 0.58;

    const rightMarginWorld = (36 / w) * (trayHalfW * 2);
    const readingCardHalfFrac = (targetCardPxW * 0.5 + 32) / w;
    const minTrayCenterNdcX = readingCardHalfFrac * 2 + trayHalfFootprintX / trayHalfW + 0.04;
    const maxTrayCenterNdcX = 1 - (trayHalfFootprintX + rightMarginWorld) / trayHalfW;
    const desiredTrayNdcX = clamp(
      Math.max(minTrayCenterNdcX, 0.76),
      Math.min(minTrayCenterNdcX, maxTrayCenterNdcX),
      maxTrayCenterNdcX,
    );

    const trayTargetPxY = clamp(h - 118, freeCenterPx + h * 0.27, h - 86);
    const trayNdcY = 1 - (2 * trayTargetPxY) / h;
    const trayWorld = unprojectToZPlane(desiredTrayNdcX, trayNdcY, cfg.trayZ, tmpVec);
    trayGroup.position.set(trayWorld.x, trayWorld.y, cfg.trayZ);
    trayGroup.updateMatrixWorld(true);
  }

  function startFlight(
    card: CardRuntime,
    durationSec: number,
    update: (t: number) => void,
    done: () => void,
  ): void {
    for (let i = activeFlights.length - 1; i >= 0; i--) {
      if (activeFlights[i]?.card === card) {
        activeFlights.splice(i, 1);
      }
    }
    card.busy = true;
    activeFlights.push({
      card,
      startMs: performance.now(),
      durationMs: Math.max(16, durationSec * 1000),
      update,
      done: () => {
        card.busy = false;
        done();
      },
    });
  }

  function getTrayLayerLocalY(layerIndex: number): number {
    const capped = Math.min(layerIndex, cfg.trayMaxLayers);
    const firstCardY = cfg.trayH * 0.5 + HALF_ACTIVE_T * cfg.trayScale + 0.004;
    const perLayerStep = ACTIVE_STACK_T * cfg.trayScale + 0.012;
    return firstCardY + capped * perLayerStep;
  }

  function projectWorldToViewport(worldPos: Vector3): { x: number; y: number } {
    const ndc = tmpVec2.copy(worldPos).project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (ndc.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-ndc.y * 0.5 + 0.5) * rect.height,
    };
  }

  function drainQueuedAction(): void {
    const next = queuedAction;
    queuedAction = null;
    if (!next) return;

    if (next.type === 'reset') {
      beginReset();
    } else if (next.type === 'select-box') {
      if (state === 'shelf') {
        beginSelectBox(next.index);
      }
    } else if (next.type === 'open-card') {
      if (state === 'selected' || state === 'shelf') {
        beginOpenCard(next.card, next.fromTray);
      } else if (state === 'reading') {
        queuedAction = next;
        beginThrowCardToTray(false);
      }
    } else if (next.type === 'throw-card') {
      if (state === 'reading') {
        beginThrowCardToTray(next.restoreFocus);
      }
    } else if (next.type === 'deselect-box') {
      if (state === 'selected') {
        beginDeselectBox(next.restoreFocus);
      } else if (state === 'reading') {
        queuedAction = next;
        beginThrowCardToTray(false);
      }
    }
  }

  function beginSelectBox(index: number): void {
    const box = boxes[index];
    if (!box) return;

    const shouldMoveFocus =
      document.activeElement !== null && stageEl.contains(document.activeElement);

    clearStateTimer();
    selectedIndex = index;
    blurFocusBoxIndex = index;
    carouselTarget = index;
    state = 'selecting';
    box.hovered = false;
    updateBoxFrontVisual(box);
    box.openAtMs = performance.now() + 360;

    for (const c of box.cards) {
      if (c.location === 'box') {
        c.root.visible = true;
      }
    }

    syncControlsAndA11y();
    if (shouldMoveFocus) {
      backBtn.focus({ preventScroll: true });
    }
    callbacks.announce(`${box.groupData.category.label} ${copy.openedAnnouncementSuffix}`);

    box.lidTarget = cfg.lidOpenOvershootRad;
    stateTimerId = window.setTimeout(() => {
      if (state !== 'selecting' || selectedIndex !== index) return;
      box.lidTarget = cfg.lidOpenRestRad;
      stateTimerId = window.setTimeout(() => {
        if (state !== 'selecting' || selectedIndex !== index) return;
        stateTimerId = null;
        state = 'selected';
        syncControlsAndA11y();
        if (shouldMoveFocus && queuedAction === null) {
          const firstInBox = box.cards.find((c) => c.location === 'box');
          if (firstInBox) {
            projectA11yBtns.get(firstInBox.project.id)?.focus({ preventScroll: true });
          } else {
            backBtn.focus({ preventScroll: true });
          }
        }
        drainQueuedAction();
      }, 240);
    }, Math.round(cfg.lidOpenDurationSec * 720));
  }

  function beginOpenCard(card: CardRuntime, fromTray: boolean): void {
    if (card.busy) return;
    const shouldMoveFocus =
      document.activeElement !== null && stageEl.contains(document.activeElement);
    clearStateTimer();

    if (fromTray) {
      trayCards = trayCards.filter((c) => c !== card);
      trayCards.forEach((tc, idx) => {
        if (!tc.busy) {
          tc.root.position.y = getTrayLayerLocalY(idx);
        }
      });
    }

    card.tabHovered = false;
    card.tabFocused = false;
    card.trayFocused = false;
    card.hoveredBtn = -1;
    card.focusedBtn = -1;
    card.pressedBtn = -1;
    card.location = 'reading';
    card.root.visible = true;
    setLayerRecursive(card.root, 0);
    resetCardSublayers(card);
    syncCardFocusVisual(card);

    readingCard = card;
    state = 'opening';
    syncControlsAndA11y();
    if (shouldMoveFocus) {
      backBtn.focus({ preventScroll: true });
    }
    callbacks.announce(`${card.project.title} ${copy.openedAnnouncementSuffix}`);

    scene.attach(card.root);
    const p0 = card.root.position.clone();
    const q0 = card.root.quaternion.clone();
    const s0 = card.root.scale.x;

    const restPitch = isLayered ? cfg.readRestPitchRad : cfg.readSimpleRestPitchRad;
    const restYaw = isLayered ? cfg.readRestYawRad : cfg.readSimpleRestYawRad;
    const targetQuat = readQuat
      .clone()
      .multiply(new Quaternion().setFromEuler(new Euler(restPitch, restYaw, 0)));
    const targetScale = dynamicReadScale;
    const dur = fromTray ? cfg.reopenDurationSec : cfg.openArcDurationSec;
    const arcH = fromTray ? cfg.openArcHeight * 1.15 : cfg.openArcHeight;

    tilt.x = 0;
    tilt.y = 0;
    readingMotionFactor = 0;

    startFlight(
      card,
      dur,
      (t) => {
        const e = easeInOutCubic(t);
        card.root.position.lerpVectors(p0, readPos, e);
        card.root.position.y += Math.sin(Math.PI * t) * arcH;
        card.root.quaternion.copy(q0).slerp(targetQuat, e);
        card.root.scale.setScalar(lerp(s0, targetScale, e));
      },
      () => {
        if (state !== 'opening' || readingCard !== card) return;
        card.root.position.copy(readPos);
        card.root.quaternion.copy(targetQuat);
        card.root.scale.setScalar(dynamicReadScale);
        if (card.sheenMesh) card.sheenMesh.visible = true;
        state = 'reading';
        syncControlsAndA11y();
        if (shouldMoveFocus && queuedAction === null) {
          const firstLink = readingLinksWrap.querySelector<HTMLAnchorElement>('a');
          if (firstLink) {
            firstLink.focus({ preventScroll: true });
          } else {
            backBtn.focus({ preventScroll: true });
          }
        }
        drainQueuedAction();
      },
    );
  }

  function beginThrowCardToTray(restoreFocus: boolean): void {
    const card = readingCard;
    if (!card) {
      state = selectedIndex !== null ? 'selected' : 'shelf';
      syncControlsAndA11y();
      return;
    }

    clearStateTimer();
    readingCard = null;
    card.hoveredBtn = -1;
    card.focusedBtn = -1;
    card.pressedBtn = -1;
    resetCardSublayers(card);
    setLayerRecursive(card.root, 0);
    state = 'throwing';
    syncControlsAndA11y();

    scene.attach(card.root);
    const p0 = card.root.position.clone();
    const q0 = card.root.quaternion.clone();
    const s0 = card.root.scale.x;

    const sign = traySpreadCount % 2 === 0 ? 1 : -1;
    traySpreadCount += 1;
    const layerIdx = trayCards.length;
    card.trayOffX = sign * (0.03 + Math.random() * 0.06);
    card.trayOffZ = (Math.random() - 0.5) * 0.09;
    card.trayYaw = sign * (0.045 + Math.random() * 0.11);
    const localY = getTrayLayerLocalY(layerIdx);

    trayGroup.updateMatrixWorld(true);
    const localLand = new Vector3(card.trayOffX, localY, card.trayOffZ);
    const worldLand = trayGroup.localToWorld(localLand.clone());
    const trayWorldQ = new Quaternion();
    trayGroup.getWorldQuaternion(trayWorldQ);
    const localFlatQ = new Quaternion().setFromEuler(new Euler(-Math.PI * 0.5, card.trayYaw, 0, 'YXZ'));
    const worldFlatQ = trayWorldQ.clone().multiply(localFlatQ);
    const worldTargetScale = cfg.trayScale * dynamicTrayGroupScale;

    const hopFrac = clamp(cfg.throwHopSec / cfg.throwDurationSec, 0.08, 0.2);
    const settleFrac = clamp(cfg.throwSettleSec / cfg.throwDurationSec, 0.12, 0.25);
    const arcEndFrac = 1 - settleFrac;
    const hopPos = p0.clone().lerp(worldLand, 0.1);
    hopPos.y += cfg.throwHopHeight;
    let dustFired = false;

    startFlight(
      card,
      cfg.throwDurationSec,
      (t) => {
        if (t <= hopFrac) {
          const u = easeOutCubic(t / hopFrac);
          card.root.position.lerpVectors(p0, hopPos, u);
          card.root.scale.setScalar(lerp(s0, s0 * 0.96, u));
        } else if (t <= arcEndFrac) {
          const u = (t - hopFrac) / (arcEndFrac - hopFrac);
          const e = easeInOutCubic(u);
          card.root.position.lerpVectors(hopPos, worldLand, e);
          card.root.position.y += Math.sin(Math.PI * u) * cfg.throwArcHeight;
          card.root.quaternion.copy(q0).slerp(worldFlatQ, e);
          card.root.scale.setScalar(lerp(s0 * 0.96, worldTargetScale, e));
        } else {
          if (!dustFired) {
            dustFired = true;
            if (cfg.landDust && !isTabHidden && isNearViewport) {
              const pt = projectWorldToViewport(worldLand);
              callbacks.onTrayLandDust({ x: pt.x, y: pt.y, count: cfg.landDustCount });
            }
          }
          const u = (t - arcEndFrac) / settleFrac;
          const bounce = Math.sin(u * Math.PI * 2) * Math.exp(-u * 3.8) * 0.04;
          card.root.position.copy(worldLand);
          card.root.position.y += Math.max(-0.008, bounce);
          card.root.quaternion.copy(worldFlatQ);
          card.root.scale.setScalar(worldTargetScale * (1 + bounce * 0.28));
        }
      },
      () => {
        card.location = 'tray';
        syncCardFocusVisual(card);
        trayGroup.attach(card.root);
        card.root.position.set(card.trayOffX, localY, card.trayOffZ);
        card.root.quaternion.copy(localFlatQ);
        card.root.scale.setScalar(cfg.trayScale);

        trayCards = trayCards.filter((c) => c !== card);
        trayCards.push(card);

        callbacks.announce(`${card.project.title} ${copy.movedToTrayAnnouncementSuffix}`);
        state = selectedIndex !== null ? 'selected' : 'shelf';
        syncControlsAndA11y();

        if (queuedAction !== null) {
          drainQueuedAction();
        } else if (restoreFocus) {
          restoreFocusAfterBack();
        }
      },
    );
  }

  function beginDeselectBox(restoreFocus: boolean): void {
    if (selectedIndex === null) {
      state = 'shelf';
      syncControlsAndA11y();
      return;
    }

    const closingIndex = selectedIndex;
    const box = boxes[closingIndex];
    clearStateTimer();
    state = 'deselecting';
    syncControlsAndA11y();
    callbacks.announce(copy.backToBoxesAnnouncement);

    if (box) {
      box.openAtMs = Number.POSITIVE_INFINITY;
      stateTimerId = window.setTimeout(() => {
        if (state !== 'deselecting') return;
        box.lidTarget = 0;
        stateTimerId = window.setTimeout(() => {
          if (state !== 'deselecting') return;
          stateTimerId = null;
          for (const c of box.cards) {
            if (c.location === 'box') {
              c.root.visible = false;
            }
          }
          selectedIndex = null;
          state = 'shelf';
          syncControlsAndA11y();

          if (queuedAction !== null) {
            drainQueuedAction();
          } else if (restoreFocus) {
            boxA11yBtns[closingIndex]?.focus({ preventScroll: true });
          }
        }, Math.round(cfg.lidCloseDurationSec * 1000));
      }, 150);
    }
  }

  /**
   * D5: Physical Reset sequence.
   * Groups cards by home box:
   * - On-screen receiving boxes open their lid BEFORE first card arrives, each card arcs
   *   above the open top then drops inside into its slot, and lid closes +0.25s after last card lands.
   * - Off-screen boxes skip lid opening & high arc; cards shrink straight into the box position.
   * - Total duration stays <= ~1.4s regardless of card count; rapid Reset clicks ignored while running.
   */
  function beginReset(): void {
    if (state === 'resetting') return;
    if (state === 'shelf' && trayCards.length === 0 && selectedIndex === null && !readingCard) {
      return;
    }

    clearStateTimer();
    clearResetTimers();
    queuedAction = null;

    const toReturn: CardRuntime[] = [];
    if (readingCard) {
      resetCardSublayers(readingCard);
      toReturn.push(readingCard);
      readingCard = null;
    }
    for (let i = trayCards.length - 1; i >= 0; i--) {
      const tc = trayCards[i];
      if (tc) toReturn.push(tc);
    }
    trayCards = [];

    const prevSelected = selectedIndex;
    selectedIndex = null;
    state = 'resetting';

    // Group out-of-box cards by their home box index
    const byBox = new Map<number, CardRuntime[]>();
    for (const card of toReturn) {
      const list = byBox.get(card.homeBoxIndex);
      if (list) {
        list.push(card);
      } else {
        byBox.set(card.homeBoxIndex, [card]);
      }
    }

    // Close any box that was open/hovered and is NOT receiving cards
    for (const box of boxes) {
      box.openAtMs = Number.POSITIVE_INFINITY;
      box.hovered = false;
      updateBoxFrontVisual(box);
      if (!byBox.has(box.index)) {
        box.resetLidOpen = false;
        box.resetFastLid = true;
        box.lidTarget = 0;
      }
    }

    syncControlsAndA11y();
    callbacks.announce(copy.resetAnnouncement);

    const finishReset = (): void => {
      if (state !== 'resetting') return;
      for (const box of boxes) {
        box.resetLidOpen = false;
        box.resetFastLid = false;
        box.lidTarget = 0;
        for (const c of box.cards) {
          c.location = 'box';
          c.busy = false;
          c.hoveredBtn = -1;
          c.focusedBtn = -1;
          c.pressedBtn = -1;
          c.tabHovered = false;
          c.tabFocused = false;
          c.trayFocused = false;
          resetCardSublayers(c);
          syncCardFocusVisual(c);
          setLayerRecursive(c.root, 0);
          box.root.attach(c.root);
          c.root.position.set(0, -0.02, BD * 0.5 - 0.24 - c.homeFolderIndex * ACTIVE_FOLDER_STEP_Z);
          c.root.quaternion.copy(identityQuat);
          c.root.scale.setScalar(1);
          c.root.visible = false;
        }
      }
      state = 'shelf';
      syncControlsAndA11y();
      if (prevSelected !== null) {
        boxA11yBtns[prevSelected]?.focus({ preventScroll: true });
      }
    };

    if (byBox.size === 0) {
      const tid = window.setTimeout(finishReset, 380);
      resetTimers.push(tid);
      return;
    }

    // Order receiving boxes closest-to-center first so on-screen animation reads cleanly
    const boxEntries = Array.from(byBox.entries()).sort(
      ([a], [b]) => Math.abs(a - carouselPos) - Math.abs(b - carouselPos),
    );

    let pendingBoxes = boxEntries.length;
    const markBoxDone = (): void => {
      pendingBoxes -= 1;
      if (pendingBoxes <= 0) {
        finishReset();
      }
    };

    let visibleBoxRank = 0;

    for (const [homeBoxIndex, boxCards] of boxEntries) {
      const homeBox = boxes[homeBoxIndex];
      if (!homeBox) {
        markBoxDone();
        continue;
      }

      // Check if home box is visible on screen (predict its shelf target NDC X)
      const shelfTargetX = (homeBoxIndex - carouselTarget) * dynamicCarouselSpacing;
      const shelfTargetZ = -Math.min(cfg.sideDepthMax, Math.abs(homeBoxIndex - carouselTarget)) * cfg.sideDepthPerStep;
      tmpVec.set(shelfTargetX, dynamicCarouselBaseY, shelfTargetZ).project(camera);
      const isBoxOnScreen = Math.abs(tmpVec.x) <= 1.06;

      if (!isBoxOnScreen) {
        // Off-screen box: skip lid opening and arc; shrink cards straight into the box position
        let remainingOff = boxCards.length;
        for (const card of boxCards) {
          setLayerRecursive(card.root, 0);
          scene.attach(card.root);
          const p0 = card.root.position.clone();
          const q0 = card.root.quaternion.clone();
          const s0 = card.root.scale.x;

          startFlight(
            card,
            0.28,
            (t) => {
              homeBox.root.updateMatrixWorld(true);
              const targetWorld = homeBox.root.getWorldPosition(tmpVec);
              const e = easeInOutCubic(t);
              card.root.position.lerpVectors(p0, targetWorld, e);
              card.root.quaternion.copy(q0).slerp(identityQuat, e);
              card.root.scale.setScalar(lerp(s0, 0.08, e));
            },
            () => {
              card.location = 'box';
              homeBox.root.attach(card.root);
              card.root.position.set(0, -0.02, BD * 0.5 - 0.24 - card.homeFolderIndex * ACTIVE_FOLDER_STEP_Z);
              card.root.quaternion.copy(identityQuat);
              card.root.scale.setScalar(1);
              card.root.visible = false;
              remainingOff -= 1;
              if (remainingOff <= 0) markBoxDone();
            },
          );
        }
        continue;
      }

      // On-screen receiving box: stagger boxes by ~120ms (capped so total <= ~1.4s)
      const boxDelayMs = Math.min(visibleBoxRank * cfg.resetBoxStaggerMs, 180);
      visibleBoxRank += 1;

      const cardCount = boxCards.length;
      const lidLeadMs = 115;
      const cardStaggerMs = cardCount <= 1 ? 0 : Math.min(60, Math.floor(110 / (cardCount - 1)));
      const flightDurSec = 0.44;
      const closeDelayMs = cfg.resetLidCloseDelayMs; // +250ms after last card lands
      const lidShutWaitMs = 200;

      // (a) Open this box's lid BEFORE its first card arrives
      const openTid = window.setTimeout(() => {
        if (isDestroyed || state !== 'resetting') return;
        homeBox.resetLidOpen = true;
        homeBox.resetFastLid = true;
        homeBox.lidTarget = cfg.lidOpenRestRad;
      }, boxDelayMs);
      resetTimers.push(openTid);

      let remainingInBox = cardCount;

      boxCards.forEach((card, cardRank) => {
        const launchMs = boxDelayMs + lidLeadMs + cardRank * cardStaggerMs;
        const launchTid = window.setTimeout(() => {
          if (isDestroyed || state !== 'resetting') return;
          setLayerRecursive(card.root, 0);
          card.root.visible = true;
          scene.attach(card.root);
          const p0 = card.root.position.clone();
          const q0 = card.root.quaternion.clone();
          const s0 = card.root.scale.x;
          const slotZ = BD * 0.5 - 0.24 - card.homeFolderIndex * ACTIVE_FOLDER_STEP_Z;

          // (b) Phase 1 (0..0.60): arc to point just above open top; Phase 2 (0.60..1): drop vertically inside
          const dropStart = 0.6;
          startFlight(
            card,
            flightDurSec,
            (t) => {
              homeBox.root.updateMatrixWorld(true);
              const boxQ = homeBox.root.getWorldQuaternion(tmpQuat);
              const boxScale = homeBox.root.scale.x;

              // Point just above the open box rim
              const hoverWorld = homeBox.root.localToWorld(
                tmpVec.set(0, BH * 0.5 + CH * 0.62, slotZ),
              );
              // Final slot inside the box (visible through the open top)
              const insideWorld = homeBox.root.localToWorld(
                tmpVec2.set(0, BH * 0.5 - CH * 0.5 + 0.06, slotZ),
              );

              if (t <= dropStart) {
                const u = t / dropStart;
                const e = easeInOutCubic(u);
                card.root.position.lerpVectors(p0, hoverWorld, e);
                card.root.position.y += Math.sin(Math.PI * u) * 0.58;
                card.root.quaternion.copy(q0).slerp(boxQ, e);
                card.root.scale.setScalar(lerp(s0, boxScale, e));
              } else {
                const u = (t - dropStart) / (1 - dropStart);
                const e = easeInOutCubic(u);
                card.root.position.lerpVectors(hoverWorld, insideWorld, e);
                card.root.quaternion.copy(boxQ);
                card.root.scale.setScalar(boxScale);
              }
            },
            () => {
              // Seated visibly inside the open box until lid shuts
              card.location = 'box';
              homeBox.root.attach(card.root);
              card.root.position.set(0, BH * 0.5 - CH * 0.5 + 0.04, slotZ);
              card.root.quaternion.copy(identityQuat);
              card.root.scale.setScalar(1);
              card.root.visible = true;

              remainingInBox -= 1;
              if (remainingInBox <= 0) {
                // (c) +0.25s after last card of this box lands -> close its lid
                const closeTid = window.setTimeout(() => {
                  if (isDestroyed || state !== 'resetting') return;
                  homeBox.lidTarget = 0;
                  const doneTid = window.setTimeout(() => {
                    if (isDestroyed || state !== 'resetting') return;
                    for (const c of homeBox.cards) {
                      if (c.location === 'box') {
                        c.root.position.y = -0.02;
                        c.root.visible = false;
                      }
                    }
                    homeBox.resetLidOpen = false;
                    homeBox.resetFastLid = false;
                    markBoxDone();
                  }, lidShutWaitMs);
                  resetTimers.push(doneTid);
                }, closeDelayMs);
                resetTimers.push(closeTid);
              }
            },
          );
        }, launchMs);
        resetTimers.push(launchTid);
      });
    }
  }

  function restoreFocusAfterBack(): void {
    if (
      lastOpenerEl &&
      document.contains(lastOpenerEl) &&
      !(lastOpenerEl as HTMLButtonElement).disabled
    ) {
      lastOpenerEl.focus({ preventScroll: true });
      return;
    }
    if (selectedIndex !== null) {
      const box = boxes[selectedIndex];
      const firstInBox = box?.cards.find((c) => c.location === 'box');
      if (firstInBox) {
        projectA11yBtns.get(firstInBox.project.id)?.focus({ preventScroll: true });
        return;
      }
      backBtn.focus({ preventScroll: true });
      return;
    }
    boxA11yBtns[Math.round(carouselTarget)]?.focus({ preventScroll: true });
  }

  function requestSelectBox(index: number): void {
    if (index < 0 || index >= boxes.length) return;
    if (revealProgress < cfg.revealInteractiveThreshold || state === 'resetting') return;

    if (state === 'shelf') {
      beginSelectBox(index);
    } else if (state === 'deselecting') {
      queuedAction = { type: 'select-box', index };
    }
  }

  function requestOpenCard(card: CardRuntime, fromTray: boolean): void {
    if (revealProgress < cfg.revealInteractiveThreshold || state === 'resetting') return;
    if (!fromTray && card.location !== 'box') return;
    if (fromTray && card.location !== 'tray') return;

    if (state === 'selected' || (fromTray && state === 'shelf')) {
      beginOpenCard(card, fromTray);
    } else if (state === 'reading') {
      if (readingCard === card) return;
      queuedAction = { type: 'open-card', card, fromTray };
      beginThrowCardToTray(false);
    } else if (
      state === 'selecting' ||
      state === 'opening' ||
      state === 'throwing' ||
      state === 'deselecting'
    ) {
      queuedAction = { type: 'open-card', card, fromTray };
    }
  }

  function requestStepBack(restoreFocus: boolean): void {
    if (state === 'shelf' || state === 'resetting') return;

    if (state === 'reading') {
      queuedAction = null;
      beginThrowCardToTray(restoreFocus);
    } else if (state === 'opening') {
      queuedAction = { type: 'throw-card', restoreFocus };
    } else if (state === 'throwing') {
      queuedAction = null;
    } else if (state === 'selected') {
      queuedAction = null;
      beginDeselectBox(restoreFocus);
    } else if (state === 'selecting') {
      queuedAction = { type: 'deselect-box', restoreFocus };
    }
  }

  /**
   * D4.2: When leaving the Projects section (< 35% visible), restore a clean shelf state
   * via the exact same state machine (throw reading card to tray -> deselect open box; tray keeps cards).
   */
  function requestLeaveRestore(): void {
    if (state === 'shelf' || state === 'resetting' || state === 'deselecting') return;

    clearHoverStates();
    if (state === 'reading') {
      queuedAction = selectedIndex !== null ? { type: 'deselect-box', restoreFocus: false } : null;
      beginThrowCardToTray(false);
    } else if (state === 'opening' || state === 'throwing') {
      queuedAction =
        selectedIndex !== null
          ? { type: 'deselect-box', restoreFocus: false }
          : { type: 'throw-card', restoreFocus: false };
    } else if (state === 'selected') {
      queuedAction = null;
      beginDeselectBox(false);
    } else if (state === 'selecting') {
      queuedAction = { type: 'deselect-box', restoreFocus: false };
    }
  }

  // Raycast picking
  function raycastList(clientX: number, clientY: number, objects: Object3D[]) {
    if (objects.length === 0) return null;
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    pointerNdc.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(objects, false);
    return hits[0] ?? null;
  }

  function getSimpleButtonHitIndex(
    card: CardRuntime,
    hit: ReturnType<typeof raycastList>,
  ): number {
    if (!hit || hit.object !== card.simpleFaceMesh || !hit.uv) return -1;
    const cx = hit.uv.x * LOGICAL_CARD_W;
    const cy = (1 - hit.uv.y) * LOGICAL_CARD_H;
    for (let i = 0; i < card.simpleButtons.length; i++) {
      const b = card.simpleButtons[i];
      if (b && cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        return i;
      }
    }
    return -1;
  }

  type HitResult =
    | { readonly type: 'reading'; readonly card: CardRuntime; readonly btnIdx: number }
    | { readonly type: 'folder'; readonly card: CardRuntime }
    | { readonly type: 'tray'; readonly card: CardRuntime }
    | { readonly type: 'box'; readonly boxIndex: number }
    | { readonly type: 'bg' };

  function hitTest(clientX: number, clientY: number): HitResult {
    if (readingCard && state === 'reading') {
      if (readingCard.style === 'layered' && readingCard.keyHitMeshes.length > 0) {
        const keyHit = raycastList(clientX, clientY, readingCard.keyHitMeshes);
        if (keyHit && typeof keyHit.object.userData.btnIndex === 'number') {
          return {
            type: 'reading',
            card: readingCard,
            btnIdx: keyHit.object.userData.btnIndex as number,
          };
        }
      }
      const bodyHit = raycastList(clientX, clientY, readingCard.hitMeshes);
      if (bodyHit) {
        const btnIdx =
          readingCard.style === 'simple' ? getSimpleButtonHitIndex(readingCard, bodyHit) : -1;
        return { type: 'reading', card: readingCard, btnIdx };
      }
    }

    if (
      selectedIndex !== null &&
      (state === 'selected' || state === 'reading' || state === 'opening' || state === 'throwing')
    ) {
      scratchHitList.length = 0;
      const selBox = boxes[selectedIndex];
      if (selBox) {
        for (let i = 0; i < selBox.cards.length; i++) {
          const c = selBox.cards[i]!;
          if (c.location === 'box' && c.root.visible) {
            for (let j = 0; j < c.hitMeshes.length; j++) {
              scratchHitList.push(c.hitMeshes[j]!);
            }
          }
        }
      }
      const h = raycastList(clientX, clientY, scratchHitList);
      if (h) {
        const rt = h.object.userData.runtime as CardRuntime | undefined;
        if (rt) return { type: 'folder', card: rt };
      }
    }

    if (trayCards.length > 0 && state !== 'resetting') {
      scratchHitList.length = 0;
      for (let i = 0; i < trayCards.length; i++) {
        const c = trayCards[i]!;
        if (!c.busy) {
          for (let j = 0; j < c.hitMeshes.length; j++) {
            scratchHitList.push(c.hitMeshes[j]!);
          }
        }
      }
      const h = raycastList(clientX, clientY, scratchHitList);
      if (h) {
        const rt = h.object.userData.runtime as CardRuntime | undefined;
        if (rt) return { type: 'tray', card: rt };
      }
    }

    if (state === 'shelf' && selectedIndex === null) {
      const h = raycastList(clientX, clientY, allBoxHitMeshes);
      if (h && typeof h.object.userData.boxIndex === 'number') {
        return { type: 'box', boxIndex: h.object.userData.boxIndex as number };
      }
    }

    return { type: 'bg' };
  }

  function clearHoverStates(): void {
    if (readingCard) {
      const prevBtn = readingCard.hoveredBtn;
      readingCard.hoveredBtn = -1;
      readingCard.pressedBtn = -1;
      if (readingCard.style === 'simple' && prevBtn !== -1) {
        drawSimpleCardFace(readingCard);
      }
    }
    for (const c of allCards) {
      if (c.tabHovered) {
        c.tabHovered = false;
        syncCardFocusVisual(c);
      }
    }
    for (const b of boxes) {
      if (b.hovered) {
        b.hovered = false;
        updateBoxFrontVisual(b);
      }
    }
    canvas.style.cursor = 'default';
  }

  // Pointer & drag interaction
  const handlePointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    if (revealProgress < cfg.revealInteractiveThreshold) return;

    let pressedKeyIdx = -1;
    if (readingCard && state === 'reading') {
      const hit = hitTest(ev.clientX, ev.clientY);
      if (hit.type === 'reading' && hit.btnIdx >= 0) {
        pressedKeyIdx = hit.btnIdx;
        readingCard.pressedBtn = pressedKeyIdx;
      }
    }

    downState = {
      x: ev.clientX,
      lx: ev.clientX,
      lastMs: performance.now(),
      pointerId: ev.pointerId,
      pressedKeyIdx,
    };
    isDraggingCarousel = false;
    carouselVel = 0;
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      // ignore synthetic events
    }
  };

  const handlePointerMove = (ev: PointerEvent): void => {
    const r = canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      ptrNorm.x = clamp(((ev.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      ptrNorm.y = clamp(((ev.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      lastPointerMoveAtMs = performance.now();
    }

    if (
      downState &&
      downState.pointerId === ev.pointerId &&
      state === 'shelf' &&
      selectedIndex === null &&
      boxes.length > 1
    ) {
      const totalDx = ev.clientX - downState.x;
      if (!isDraggingCarousel && Math.abs(totalDx) >= cfg.dragThresholdPx) {
        isDraggingCarousel = true;
        clearHoverStates();
        canvas.style.cursor = 'grabbing';
      }
      if (isDraggingCarousel) {
        const nowMs = performance.now();
        const dx = ev.clientX - downState.lx;
        const dtSec = Math.max(0.004, (nowMs - downState.lastMs) * 0.001);
        const deltaPos = -dx * cfg.dragSensitivity;
        carouselPos = clamp(carouselPos + deltaPos, -0.35, boxes.length - 0.65);
        carouselTarget = carouselPos;
        carouselVel = carouselVel * 0.4 + (deltaPos / dtSec) * 0.6;
        downState.lx = ev.clientX;
        downState.lastMs = nowMs;
        return;
      }
    }

    if (!canHover || ev.pointerType !== 'mouse' || revealProgress < cfg.revealInteractiveThreshold) {
      return;
    }

    const hit = hitTest(ev.clientX, ev.clientY);

    if (readingCard) {
      const nextBtn = hit.type === 'reading' ? hit.btnIdx : -1;
      if (nextBtn !== readingCard.hoveredBtn) {
        readingCard.hoveredBtn = nextBtn;
        if (readingCard.style === 'simple') {
          drawSimpleCardFace(readingCard);
        }
      }
      if (downState && downState.pressedKeyIdx >= 0) {
        readingCard.pressedBtn = nextBtn === downState.pressedKeyIdx ? downState.pressedKeyIdx : -1;
      }
    }

    const hoveredFolder = hit.type === 'folder' ? hit.card : null;
    for (const c of allCards) {
      const nextHov = c === hoveredFolder;
      if (c.tabHovered !== nextHov) {
        c.tabHovered = nextHov;
        syncCardFocusVisual(c);
      }
    }

    const centeredIdx = Math.round(carouselTarget);
    for (const b of boxes) {
      const nextBoxHov = hit.type === 'box' && hit.boxIndex === b.index && b.index === centeredIdx;
      if (b.hovered !== nextBoxHov) {
        b.hovered = nextBoxHov;
        updateBoxFrontVisual(b);
      }
    }

    if (hit.type === 'reading') {
      canvas.style.cursor = hit.btnIdx >= 0 ? 'pointer' : 'default';
    } else if (hit.type === 'folder' || hit.type === 'tray' || hit.type === 'box') {
      canvas.style.cursor = 'pointer';
    } else {
      canvas.style.cursor = 'default';
    }
  };

  const handlePointerUp = (ev: PointerEvent): void => {
    if (!downState || downState.pointerId !== ev.pointerId) return;
    const wasDrag = isDraggingCarousel;
    const staleMs = performance.now() - downState.lastMs;
    const startedKeyIdx = downState.pressedKeyIdx;
    downState = null;
    isDraggingCarousel = false;
    if (readingCard) {
      readingCard.pressedBtn = -1;
    }
    try {
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
    } catch {
      // ignore
    }

    if (wasDrag) {
      canvas.style.cursor = 'default';
      const inertiaOffset = staleMs < 85 ? clamp(carouselVel * 0.18, -1.1, 1.1) : 0;
      carouselTarget = clamp(
        Math.round(carouselPos + inertiaOffset),
        0,
        Math.max(0, boxes.length - 1),
      );
      carouselVel = 0;
      syncControlsAndA11y();
      return;
    }

    if (revealProgress < cfg.revealInteractiveThreshold) return;

    const hit = hitTest(ev.clientX, ev.clientY);
    if (hit.type === 'reading') {
      if (hit.btnIdx >= 0 && (startedKeyIdx === -1 || startedKeyIdx === hit.btnIdx)) {
        const links = getCardLinkSpecs(hit.card);
        const btn = links[hit.btnIdx];
        if (btn) {
          window.open(btn.url, '_blank', 'noopener,noreferrer');
        }
      }
      return;
    }

    if (hit.type === 'folder') {
      lastOpenerEl = projectA11yBtns.get(hit.card.project.id) ?? null;
      requestOpenCard(hit.card, false);
      return;
    }

    if (hit.type === 'tray') {
      lastOpenerEl = null;
      requestOpenCard(hit.card, true);
      return;
    }

    if (hit.type === 'box') {
      const centeredIdx = Math.round(carouselTarget);
      if (hit.boxIndex !== centeredIdx) {
        carouselTarget = hit.boxIndex;
        syncControlsAndA11y();
      } else {
        lastOpenerEl = boxA11yBtns[hit.boxIndex] ?? null;
        requestSelectBox(hit.boxIndex);
      }
      return;
    }

    if (hit.type === 'bg') {
      requestStepBack(false);
    }
  };

  const handlePointerLeave = (): void => {
    ptrNorm.x = 0;
    ptrNorm.y = 0;
    lastPointerMoveAtMs = -10000;
    clearHoverStates();
  };

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerUp);
  canvas.addEventListener('pointerleave', handlePointerLeave);

  const handleBackClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    requestStepBack(true);
  };
  const handleResetClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    beginReset();
  };
  const handlePrevClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    if (state === 'shelf' && revealProgress >= cfg.revealInteractiveThreshold) {
      carouselTarget = Math.max(0, Math.round(carouselTarget) - 1);
      syncControlsAndA11y();
    }
  };
  const handleNextClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    if (state === 'shelf' && revealProgress >= cfg.revealInteractiveThreshold) {
      carouselTarget = Math.min(boxes.length - 1, Math.round(carouselTarget) + 1);
      syncControlsAndA11y();
    }
  };

  backBtn.addEventListener('click', handleBackClick);
  resetBtn.addEventListener('click', handleResetClick);
  prevBtn.addEventListener('click', handlePrevClick);
  nextBtn.addEventListener('click', handleNextClick);

  const handleKeyDown = (ev: KeyboardEvent): void => {
    if (document.documentElement.classList.contains('is-modal-open')) return;
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if (!isNearViewport || revealProgress < cfg.revealInteractiveThreshold) return;

    if (ev.key === 'Escape') {
      if (state !== 'shelf' && state !== 'deselecting' && state !== 'resetting') {
        ev.preventDefault();
        requestStepBack(true);
      }
      return;
    }

    const focusInStage = target !== null && stageEl.contains(target);

    if (state === 'shelf' && selectedIndex === null && boxes.length > 1) {
      if (ev.key === 'ArrowLeft') {
        if (focusInStage || isNearViewport) {
          ev.preventDefault();
          carouselTarget = Math.max(0, Math.round(carouselTarget) - 1);
          syncControlsAndA11y();
          if (focusInStage && target?.classList.contains('projects-3d-a11y__btn')) {
            boxA11yBtns[Math.round(carouselTarget)]?.focus({ preventScroll: true });
          }
        }
      } else if (ev.key === 'ArrowRight') {
        if (focusInStage || isNearViewport) {
          ev.preventDefault();
          carouselTarget = Math.min(boxes.length - 1, Math.round(carouselTarget) + 1);
          syncControlsAndA11y();
          if (focusInStage && target?.classList.contains('projects-3d-a11y__btn')) {
            boxA11yBtns[Math.round(carouselTarget)]?.focus({ preventScroll: true });
          }
        }
      }
      return;
    }

    if (state === 'selected' && selectedIndex !== null) {
      const inBox = boxes[selectedIndex]!.cards.filter((c) => c.location === 'box');
      if (inBox.length === 0) return;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        const focusedCardIdx = inBox.findIndex(
          (c) => projectA11yBtns.get(c.project.id) === document.activeElement,
        );
        if (focusedCardIdx !== -1 || focusInStage || isNearViewport) {
          ev.preventDefault();
          const nextIdx =
            focusedCardIdx === -1
              ? 0
              : (focusedCardIdx + (ev.key === 'ArrowRight' ? 1 : -1) + inBox.length) % inBox.length;
          const nextCard = inBox[nextIdx];
          if (nextCard) {
            projectA11yBtns.get(nextCard.project.id)?.focus({ preventScroll: true });
          }
        }
      }
      return;
    }

    if ((state === 'reading' || state === 'opening') && readingCard && selectedIndex !== null) {
      const inBox = boxes[selectedIndex]!.cards.filter((c) => c.location === 'box');
      if (inBox.length === 0) return;
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        const next = inBox.find((c) => c.homeFolderIndex > readingCard!.homeFolderIndex) ?? inBox[0];
        if (next) requestOpenCard(next, false);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const prev =
          [...inBox].reverse().find((c) => c.homeFolderIndex < readingCard!.homeFolderIndex) ??
          inBox[inBox.length - 1];
        if (prev) requestOpenCard(prev, false);
      }
    }
  };
  document.addEventListener('keydown', handleKeyDown);

  const handleContextLost = (ev: Event): void => {
    ev.preventDefault();
    callbacks.onWebGLFallback();
  };
  canvas.addEventListener('webglcontextlost', handleContextLost);

  const handleVisibilityChange = (): void => {
    isTabHidden = document.hidden;
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const visibilityObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      isNearViewport = entry.isIntersecting;
    },
    { rootMargin: `${cfg.observerMarginPx}px 0px`, threshold: 0 },
  );
  visibilityObserver.observe(stageEl);

  // D4.2: Observe Projects section visibility to cleanly restore shelf state when leaving (< 35%)
  const leaveSectionTarget = stageEl.parentElement ?? stageEl;
  const leaveObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      const ratio = entry.isIntersecting ? entry.intersectionRatio : 0;
      if (ratio >= cfg.leaveVisibleThreshold) {
        wasSectionVisibleEnough = true;
      } else if (wasSectionVisibleEnough || state !== 'shelf') {
        wasSectionVisibleEnough = false;
        requestLeaveRestore();
      }
    },
    { threshold: [0, 0.15, cfg.leaveVisibleThreshold, 0.5] },
  );
  leaveObserver.observe(leaveSectionTarget);

  const handleWindowScrollLeaveCheck = (): void => {
    if (state === 'shelf' || state === 'resetting' || state === 'deselecting') return;
    const rect = leaveSectionTarget.getBoundingClientRect();
    if (rect.height <= 0) return;
    const visTop = Math.max(0, rect.top);
    const visBot = Math.min(window.innerHeight, rect.bottom);
    const liveRatio = Math.max(0, visBot - visTop) / rect.height;
    if (liveRatio < cfg.leaveVisibleThreshold) {
      wasSectionVisibleEnough = false;
      requestLeaveRestore();
    }
  };
  window.addEventListener('scroll', handleWindowScrollLeaveCheck, { passive: true });

  // Redraw typography textures once self-hosted fonts finish loading
  void document.fonts?.ready.then(() => {
    if (isDestroyed) return;
    for (const b of boxes) {
      paintBoxFrontWall(b.frontCanvas, b.groupData.category.label, b.hovered, b.focused);
      b.frontTex.needsUpdate = true;
    }
    for (const c of allCards) {
      if (c.style === 'simple') {
        drawSimpleCardFace(c, true);
      } else {
        paintLayeredScreen(c);
        paintLayeredTab(c, true);
        for (const k of c.keys) {
          paintKeyCapLabel(k, k.lastHighlighted, true);
        }
      }
    }
  });

  function setBoxOpacity(box: BoxRuntime, nextOp: number): void {
    const clamped = clamp(nextOp, 0, 1);
    if (Math.abs(clamped - box.lastAppliedOpacity) < 0.004) return;
    box.lastAppliedOpacity = clamped;
    const isOpaque = clamped >= 0.99;
    for (let i = 0; i < box.wallMaterials.length; i++) {
      const m = box.wallMaterials[i]!;
      m.transparent = !isOpaque;
      m.opacity = clamped;
      m.depthWrite = clamped > 0.1;
    }
  }

  let shadowFrameCounter = 0;
  let lastShadowState: SceneState | null = null;

  function renderSceneWithSelectiveBlur(): void {
    const useBlur = blurAmount > 0.005 && blurFocusBoxIndex !== null;
    syncBoxLayersForBlur(useBlur);

    // Avoid redundant shadow-map rebuilds: never rebuild for the blurred background pass,
    // and only update shadows on the sharp pass when lids/cards/boxes are actively moving or state changes.
    let anyLidMoving = false;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      const isSelBox = selectedIndex === b.index && state !== 'shelf' && state !== 'deselecting' && state !== 'resetting';
      const allowResetLid = state === 'resetting' && b.resetLidOpen;
      const desired =
        isSelBox || allowResetLid
          ? b.lidTarget
          : state === 'shelf' && (b.hovered || b.focused)
            ? cfg.lidHoverRad
            : 0;
      if (Math.abs(desired - b.lidCurrent) > 0.008) {
        anyLidMoving = true;
        break;
      }
    }
    const isTransitionState =
      state === 'selecting' ||
      state === 'opening' ||
      state === 'throwing' ||
      state === 'deselecting' ||
      state === 'resetting';
    const stateChanged = state !== lastShadowState;
    lastShadowState = state;
    const shouldRefreshShadow =
      shadowFrameCounter === 0 ||
      stateChanged ||
      isTransitionState ||
      activeFlights.length > 0 ||
      isDraggingCarousel ||
      Math.abs(carouselTarget - carouselPos) > 0.004 ||
      anyLidMoving;
    shadowFrameCounter += 1;

    if (!useBlur) {
      renderer.shadowMap.needsUpdate = shouldRefreshShadow;
      camera.layers.set(0);
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 0);
      renderer.render(scene, camera);
      return;
    }

    // Blur step matching ~4px Gaussian sigma at 1080p equivalent scaled to RT resolution
    const radiusRtTexels =
      blurAmount * cfg.unselectedBlurPx1080 * (stageHeightPx / 1080) * cfg.unselectedBlurTargetScale;

    // Pass 1: Render unselected boxes (layer 1) onto transparent RT (no shadow-map rebuild)
    renderer.shadowMap.needsUpdate = false;
    camera.layers.set(1);
    renderer.setRenderTarget(rtBlurScene);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);

    // Pass 2: Horizontal separable Gaussian blur (5 bilinear taps = exact 9-tap Gaussian)
    (blurHMat.uniforms.uStep!.value as Vector2).set(radiusRtTexels / blurRtW, 0);
    renderer.setRenderTarget(rtBlurH);
    renderer.clear(true, false, false);
    renderer.render(blurHScene, postCamera);

    // Pass 3: Vertical separable Gaussian blur (5 bilinear taps = exact 9-tap Gaussian)
    (blurVMat.uniforms.uStep!.value as Vector2).set(0, radiusRtTexels / blurRtH);
    renderer.setRenderTarget(rtBlurV);
    renderer.clear(true, false, false);
    renderer.render(blurVScene, postCamera);

    // Pass 4: Composite blurred unselected boxes under sharp layer (selected box, folders, cards, tray)
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.autoClear = false;
    renderer.render(compositeScene, postCamera);
    renderer.clearDepth();

    renderer.shadowMap.needsUpdate = shouldRefreshShadow;
    camera.layers.set(0);
    renderer.render(scene, camera);
    renderer.autoClear = true;
  }

  // Single frame-rate independent update & render tick driven from shared gsap.ticker
  // ZERO per-frame heap allocations inside this function.
  const tickScene = (_time: number, deltaMs: number): void => {
    if (isDestroyed || isTabHidden || fidelityInspectMode) return;
    // Keep ticking off-screen ONLY while a leave-restore / reset / blur transition finishes cleanly
    const hasPendingTransition =
      state !== 'shelf' || activeFlights.length > 0 || blurAmount > 0.005;
    if (!isNearViewport && !hasPendingTransition) return;

    const dt = Math.min(0.05, Math.max(0.001, deltaMs * 0.001));
    elapsedSec += dt;
    const nowMs = performance.now();

    // Update active card flights
    for (let i = activeFlights.length - 1; i >= 0; i--) {
      const fl = activeFlights[i];
      if (!fl) continue;
      const t = clamp((nowMs - fl.startMs) / fl.durationMs, 0, 1);
      fl.update(t);
      if (t >= 1) {
        activeFlights.splice(i, 1);
        fl.done();
      }
    }

    // Prototype carousel ease (~0.12 per 60fps frame, frame-rate independent)
    const kCarousel = dampFactor(cfg.carouselEaseLambda, dt);
    if (!isDraggingCarousel) {
      carouselPos += (carouselTarget - carouselPos) * kCarousel;
      if (Math.abs(carouselTarget - carouselPos) < 0.0005) {
        carouselPos = carouselTarget;
      }
    }

    const hasOpenBox =
      selectedIndex !== null && state !== 'shelf' && state !== 'deselecting' && state !== 'resetting';
    const isReadingMode = state === 'reading' || state === 'opening';
    const kBox = kCarousel;
    const kLidNormal = dampFactor(5.6, dt);
    const kLidReset = dampFactor(18.0, dt);
    const kFolder = dampFactor(8.2, dt);

    // Ease selective blur (~0.5s transition)
    const targetBlur = hasOpenBox ? 1 : 0;
    blurAmount += (targetBlur - blurAmount) * dampFactor(6.5, dt);
    if (Math.abs(targetBlur - blurAmount) < 0.004) {
      blurAmount = targetBlur;
      if (blurAmount === 0 && !hasOpenBox) {
        blurFocusBoxIndex = null;
      }
    }

    const selectedBaseScale = cfg.focusScale * cfg.selectedZoomMultiplier;

    // Update every category box & its in-box archive folders
    for (let bi = 0; bi < boxes.length; bi++) {
      const box = boxes[bi]!;
      const isSel = selectedIndex === box.index && hasOpenBox;
      const d = box.index - carouselPos;
      const absD = Math.abs(d);
      const ad = Math.min(1, absD);

      const parallaxDelay = Math.min(0.2, absD * 0.075);
      const localRev = clamp(
        (revealProgress - parallaxDelay) / Math.max(0.2, 1 - parallaxDelay),
        0,
        1,
      );
      const revEased = easeOutCubic(localRev);
      const revealOffsetY = -(1 - revEased) * cfg.revealTravelY;
      const revealOpMult = lerp(cfg.revealMinOpacity, 1, revEased);

      let tx: number;
      let ty: number;
      let tz: number;
      let rx: number;
      let ry: number;
      let ts: number;
      let targetOp: number;

      if (isSel) {
        tx = 0;
        ty =
          dynamicCarouselBaseY +
          (isReadingMode ? cfg.selectedReadingYOffset : cfg.selectedYOffset) +
          revealOffsetY;
        tz = isReadingMode ? cfg.selectedReadingZ : cfg.selectedZ;
        rx = cfg.selectedRotX;
        ry = 0;
        ts = isReadingMode ? selectedBaseScale * 0.92 : selectedBaseScale;
        targetOp = isReadingMode ? 0.78 : 1;
      } else {
        const spread = hasOpenBox ? cfg.unselectedSpreadMultiplier : 1;
        const bob = Math.sin(elapsedSec * 0.72 + box.phase) * cfg.idleBobAmp;
        tx = d * dynamicCarouselSpacing * spread;
        ty = dynamicCarouselBaseY + bob + revealOffsetY;
        tz =
          -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep - (hasOpenBox ? 0.85 : 0);
        rx = 0.08 + Math.sin(elapsedSec * 0.58 + box.phase) * 0.015;
        ry = clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp);
        const shelfScale = lerp(cfg.focusScale, cfg.sideScaleMin, ad);
        ts = hasOpenBox ? shelfScale * cfg.unselectedBlurScale : shelfScale;
        // NO fade-out beyond |d| > 2.15 — boxes simply continue smoothly off-screen
        targetOp = hasOpenBox ? cfg.unselectedBlurOpacity : lerp(1, cfg.sideOpacityMin, ad);
      }

      box.root.position.x += (tx - box.root.position.x) * kBox;
      box.root.position.y += (ty - box.root.position.y) * kBox;
      box.root.position.z += (tz - box.root.position.z) * kBox;
      box.root.rotation.x += (rx - box.root.rotation.x) * kBox;
      box.root.rotation.y += (ry - box.root.rotation.y) * kBox;
      box.root.scale.setScalar(box.root.scale.x + (ts - box.root.scale.x) * kBox);

      const allowResetLid = state === 'resetting' && box.resetLidOpen;
      const desiredLid =
        isSel || allowResetLid
          ? box.lidTarget
          : state === 'shelf' && (box.hovered || box.focused)
            ? cfg.lidHoverRad
            : 0;
      const kLid = box.resetFastLid ? kLidReset : kLidNormal;
      box.lidCurrent += (desiredLid - box.lidCurrent) * kLid;
      box.hinge.rotation.x = box.lidCurrent;
      box.lidUnderMesh.visible = box.lidCurrent < -0.05;

      const finalOp = targetOp * revealOpMult;
      box.opacity += (finalOp - box.opacity) * kBox;
      setBoxOpacity(box, box.opacity);

      // Update tightly packed archive folders inside the box (skip while closed & invisible or resetting)
      if (!allowResetLid && (isSel || box.lidCurrent < -0.02)) {
        scratchInBoxCards.length = 0;
        for (let ci = 0; ci < box.cards.length; ci++) {
          const c = box.cards[ci]!;
          if (c.location === 'box' && !c.busy) {
            scratchInBoxCards.push(c);
          }
        }
        const count = scratchInBoxCards.length;
        const maxDepthSpan = Math.max(0.24, BD - 0.44);
        const stepZ = count <= 1 ? 0 : Math.min(ACTIVE_FOLDER_STEP_Z, maxDepthSpan / (count - 1));
        const frontZ = BD * 0.5 - 0.24;

        for (let rank = 0; rank < count; rank++) {
          const card = scratchInBoxCards[rank]!;
          const shouldRise = isSel && nowMs >= box.openAtMs + rank * cfg.folderRiseStaggerMs;
          const hoverExtra =
            shouldRise && (card.tabHovered || card.tabFocused) ? cfg.folderHoverLift : 0;
          const peekY = shouldRise
            ? BH * 0.5 - CH * 0.5 + ACTIVE_FOLDER_PEEK + rank * ACTIVE_FOLDER_STEP_Y + hoverExtra
            : -0.02;
          const slotZ = frontZ - rank * stepZ;

          if (shouldRise) {
            card.root.visible = true;
          }

          card.root.position.x += (0 - card.root.position.x) * kFolder;
          card.root.position.y += (peekY - card.root.position.y) * kFolder;
          card.root.position.z += (slotZ - card.root.position.z) * kFolder;
          card.root.quaternion.slerp(identityQuat, kFolder);
          card.root.scale.setScalar(card.root.scale.x + (1 - card.root.scale.x) * kFolder);
        }
      }
    }

    // Active reading card pose (supports BOTH 'simple' living 3D pose and 'layered' parallax + stillness)
    if (readingCard && !readingCard.busy && state === 'reading') {
      const kTilt = dampFactor(6.0, dt);
      const targetTiltX = canHover ? ptrNorm.y * cfg.readMaxTiltPitchRad : 0;
      const targetTiltY = canHover ? ptrNorm.x * cfg.readMaxTiltYawRad : 0;
      tilt.x += (targetTiltX - tilt.x) * kTilt;
      tilt.y += (targetTiltY - tilt.y) * kTilt;

      if (readingCard.style === 'simple') {
        const breathPitch = Math.sin(elapsedSec * 0.8) * cfg.readSimpleBreathPitchAmp;
        const breathYaw = Math.cos(elapsedSec * 0.65) * cfg.readSimpleBreathYawAmp;
        const breathPosY = Math.sin(elapsedSec * 0.9) * cfg.readSimpleBreathPosAmp;

        tmpEuler.set(
          cfg.readSimpleRestPitchRad + tilt.x + breathPitch,
          cfg.readSimpleRestYawRad + tilt.y + breathYaw,
          0,
        );
        tmpQuat2.setFromEuler(tmpEuler);
        tmpQuat.copy(readQuat).multiply(tmpQuat2);

        const kRead = dampFactor(8.5, dt);
        readingCard.root.quaternion.slerp(tmpQuat, kRead);
        tmpVec.set(readPos.x, readPos.y + breathPosY, readPos.z);
        readingCard.root.position.lerp(tmpVec, kRead);
        readingCard.root.scale.setScalar(
          readingCard.root.scale.x + (dynamicReadScale - readingCard.root.scale.x) * kRead,
        );
      } else {
        const pointerActive =
          canHover &&
          (nowMs - lastPointerMoveAtMs < cfg.readIdleSettleSec * 1000 ||
            Math.abs(ptrNorm.x) > 0.02 ||
            Math.abs(ptrNorm.y) > 0.02);
        const targetMotion = pointerActive ? 1 : 0;
        readingMotionFactor += (targetMotion - readingMotionFactor) * dampFactor(3.8, dt);
        if (readingMotionFactor < 0.002) readingMotionFactor = 0;

        const breathPitch = Math.sin(elapsedSec * 0.75) * cfg.readBreathPitchAmp * readingMotionFactor;
        const breathYaw = Math.cos(elapsedSec * 0.6) * cfg.readBreathYawAmp * readingMotionFactor;
        const breathPosY = Math.sin(elapsedSec * 0.85) * cfg.readBreathPosAmp * readingMotionFactor;

        tmpEuler.set(
          cfg.readRestPitchRad + tilt.x + breathPitch,
          cfg.readRestYawRad + tilt.y + breathYaw,
          0,
        );
        tmpQuat2.setFromEuler(tmpEuler);
        tmpQuat.copy(readQuat).multiply(tmpQuat2);

        const kRead = dampFactor(8.5, dt);
        readingCard.root.quaternion.slerp(tmpQuat, kRead);
        tmpVec.set(readPos.x, readPos.y + breathPosY, readPos.z);
        readingCard.root.position.lerp(tmpVec, kRead);
        readingCard.root.scale.setScalar(
          readingCard.root.scale.x + (dynamicReadScale - readingCard.root.scale.x) * kRead,
        );

        const tiltMag = Math.abs(tilt.x) + Math.abs(tilt.y);
        readingCard.tabGroup?.position.set(
          tilt.y * 0.088,
          readingCard.tabBaseY - tilt.x * 0.068,
          readingCard.tabBaseZ + tiltMag * 0.012,
        );
        readingCard.tabShadowMesh?.position.set(
          -tilt.y * 0.048,
          readingCard.tabBaseY - 0.032 + tilt.x * 0.038,
          SCREEN_RECESS_Z + 0.0015,
        );
        readingCard.screenGroup?.position.set(
          -tilt.y * 0.016,
          tilt.x * 0.012,
          SCREEN_RECESS_Z,
        );

        if (readingCard.sheenMesh) {
          readingCard.sheenMesh.visible = true;
          sheenTex.offset.x = tilt.y * 0.55;
          sheenTex.offset.y = -tilt.x * 0.3;
          sharedSheenMat.opacity = 0.09 + Math.min(0.24, tiltMag * 0.5);
        }

        const activeBtn =
          readingCard.hoveredBtn >= 0 ? readingCard.hoveredBtn : readingCard.focusedBtn;
        const kKey = dampFactor(16.0, dt);
        for (let ki = 0; ki < readingCard.keys.length; ki++) {
          const keyRt = readingCard.keys[ki]!;
          const isHighlighted = activeBtn === ki;
          const isPressed = readingCard.pressedBtn === ki;

          keyRt.hoverAmount += ((isHighlighted ? 1 : 0) - keyRt.hoverAmount) * kKey;
          keyRt.pressAmount += ((isPressed ? 1 : 0) - keyRt.pressAmount) * kKey;

          const zLift = keyRt.hoverAmount * 0.004 - keyRt.pressAmount * cfg.cardKeyPressDepth;
          keyRt.group.position.set(
            keyRt.baseX + tilt.y * 0.048,
            keyRt.baseY - tilt.x * 0.038,
            keyRt.baseZ + zLift,
          );

          const isLive = keyRt.spec.kind === 'live';
          keyRt.bodyMat.emissiveIntensity = isLive
            ? lerp(0.08, 0.42, keyRt.hoverAmount)
            : lerp(0.0, 0.24, keyRt.hoverAmount);
          if (!isLive) {
            keyRt.rimMat.color.copy(isHighlighted ? COLOR_KEY_RIM_REPO_HOVER : COLOR_KEY_RIM_REPO);
            keyRt.rimMat.opacity = lerp(0.72, 0.98, keyRt.hoverAmount);
          } else {
            keyRt.rimMat.opacity = lerp(0.9, 1.0, keyRt.hoverAmount);
          }
          paintKeyCapLabel(keyRt, isHighlighted);
        }
      }

      const targetLightIntensity = isLayered ? 1.55 : 1.15;
      pointerLight.intensity += (targetLightIntensity - pointerLight.intensity) * dampFactor(6, dt);
      pointerLight.position.set(
        readPos.x + (canHover ? ptrNorm.x * 2.4 : 0.6),
        readPos.y - (canHover ? ptrNorm.y * 1.5 : 0) + 0.8,
        readPos.z + 2.2,
      );
    } else {
      pointerLight.intensity += (0 - pointerLight.intensity) * dampFactor(6, dt);
    }

    // Tray visibility fade
    const showTray =
      state !== 'resetting' &&
      (selectedIndex !== null || trayCards.length > 0 || readingCard !== null || state === 'throwing');
    const targetTrayOp = showTray ? 1 : 0;
    trayOpacity += (targetTrayOp - trayOpacity) * dampFactor(6, dt);
    if (Math.abs(targetTrayOp - trayOpacity) < 0.005) trayOpacity = targetTrayOp;
    trayGroup.visible = trayOpacity > 0.01;
    trayTopMat.opacity = trayOpacity;
    traySideMat.opacity = trayOpacity;
    trayEdgeMat.opacity = trayOpacity * 0.78;

    renderSceneWithSelectiveBlur();
  };

  gsap.ticker.add(tickScene);

  // Initial layout, snap boxes to exact index-0 positions & first render
  computeCameraAndLayout();
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    const d = i - carouselPos;
    const ad = Math.min(1, Math.abs(d));
    b.root.position.set(
      d * dynamicCarouselSpacing,
      dynamicCarouselBaseY,
      -Math.min(cfg.sideDepthMax, Math.abs(d)) * cfg.sideDepthPerStep,
    );
    b.root.rotation.set(0.08, clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp), 0);
    b.root.scale.setScalar(lerp(cfg.focusScale, cfg.sideScaleMin, ad));
  }
  syncControlsAndA11y();
  renderSceneWithSelectiveBlur();

  // Read-only test & identity verification handle (non-global, scoped on stageEl)
  const debugHandle = {
    getState: () => state,
    getCardStyle: () => cardStyle,
    getBlurAmount: () => Number(blurAmount.toFixed(3)),
    getCarouselPos: () => ({ target: carouselTarget, pos: carouselPos }),
    getBoxCount: () => boxes.length,
    getLayoutMetrics: () => ({
      spacing: dynamicCarouselSpacing,
      carouselBaseY: dynamicCarouselBaseY,
      readScale: dynamicReadScale,
      trayGroupScale: dynamicTrayGroupScale,
      stageW: stageWidthPx,
      stageH: stageHeightPx,
    }),
    getProjectedBounds: () => {
      const rect = canvas.getBoundingClientRect();
      const projectBox = (obj: Object3D, w: number, h: number, d: number) => {
        obj.updateMatrixWorld(true);
        const hw = w * 0.5;
        const hh = h * 0.5;
        const hd = d * 0.5;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let sx = -1; sx <= 1; sx += 2) {
          for (let sy = -1; sy <= 1; sy += 2) {
            for (let sz = -1; sz <= 1; sz += 2) {
              tmpVec.set(sx * hw, sy * hh, sz * hd).applyMatrix4(obj.matrixWorld).project(camera);
              const px = (tmpVec.x * 0.5 + 0.5) * rect.width;
              const py = (-tmpVec.y * 0.5 + 0.5) * rect.height;
              if (px < minX) minX = px;
              if (px > maxX) maxX = px;
              if (py < minY) minY = py;
              if (py > maxY) maxY = py;
            }
          }
        }
        return {
          left: Math.round(minX),
          right: Math.round(maxX),
          top: Math.round(minY),
          bottom: Math.round(maxY),
          width: Math.round(maxX - minX),
          height: Math.round(maxY - minY),
        };
      };
      return {
        stage: { width: Math.round(rect.width), height: Math.round(rect.height) },
        boxes: boxes.map((b) => ({
          index: b.index,
          label: b.groupData.category.label,
          visible: b.root.visible,
          opacity: Number(b.opacity.toFixed(2)),
          layer: b.currentLayer,
          lidRad: Number(b.lidCurrent.toFixed(3)),
          bounds: projectBox(b.root, BW, BH, BD),
        })),
        readingCard: readingCard
          ? {
              id: readingCard.project.id,
              bounds: projectBox(readingCard.root, CW, CH, ACTIVE_CARD_T),
            }
          : null,
        tray: {
          visible: trayGroup.visible,
          bounds: projectBox(trayGroup, cfg.trayW, cfg.trayH + cfg.trayLipH, cfg.trayD),
        },
      };
    },
    getReadingCard: () =>
      readingCard
        ? {
            mesh: readingCard.root,
            id: readingCard.project.id,
            title: readingCard.project.title,
            dimensions: readingCard.baseDimensions,
            scale: readingCard.root.scale.x,
            buttons: getCardLinkSpecs(readingCard),
          }
        : null,
    getTrayCards: () =>
      trayCards.map((c) => ({
        mesh: c.root,
        id: c.project.id,
        title: c.project.title,
        dimensions: c.baseDimensions,
        localY: c.root.position.y,
        scale: c.root.scale.x,
      })),
    getAllCardMeshes: () =>
      allCards.map((c) => ({
        mesh: c.root,
        id: c.project.id,
        title: c.project.title,
        location: c.location,
        dimensions: c.baseDimensions,
      })),
    focusBox: (index: number) => {
      carouselTarget = clamp(index, 0, Math.max(0, boxes.length - 1));
      syncControlsAndA11y();
    },
    selectBox: (index: number) => requestSelectBox(index),
    openProjectById: (id: string) => {
      const card = cardsById.get(id);
      if (card) requestOpenCard(card, card.location === 'tray');
    },
    stepBack: () => requestStepBack(false),
    reset: () => beginReset(),
    setPointerNorm: (nx: number, ny: number) => {
      canHover = true;
      ptrNorm.x = clamp(nx, -1, 1);
      ptrNorm.y = clamp(ny, -1, 1);
      lastPointerMoveAtMs =
        Math.abs(nx) > 0.01 || Math.abs(ny) > 0.01 ? performance.now() : -10000;
    },
    setButtonHover: (idx: number) => {
      if (readingCard) {
        readingCard.hoveredBtn = idx;
        if (readingCard.style === 'simple') {
          drawSimpleCardFace(readingCard, true);
          renderSceneWithSelectiveBlur();
        }
      }
    },
    setButtonPress: (idx: number) => {
      if (readingCard) {
        readingCard.pressedBtn = idx;
      }
    },
  };
  Reflect.set(stageEl, '__projects3d', debugHandle);

  return {
    setRevealProgress(progress: number): void {
      const prevInteractive = revealProgress >= cfg.revealInteractiveThreshold;
      revealProgress = clamp(progress, 0, 1);
      const nowInteractive = revealProgress >= cfg.revealInteractiveThreshold;
      if (prevInteractive !== nowInteractive) {
        if (!nowInteractive) clearHoverStates();
        syncControlsAndA11y();
      }
    },
    resize(): void {
      canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
      computeCameraAndLayout();
    },
    destroy(): void {
      isDestroyed = true;
      clearStateTimer();
      clearResetTimers();
      activeFlights.length = 0;
      gsap.ticker.remove(tickScene);
      visibilityObserver.disconnect();
      leaveObserver.disconnect();
      window.removeEventListener('scroll', handleWindowScrollLeaveCheck);

      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUp);
      canvas.removeEventListener('pointercancel', handlePointerUp);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      backBtn.removeEventListener('click', handleBackClick);
      resetBtn.removeEventListener('click', handleResetClick);
      prevBtn.removeEventListener('click', handlePrevClick);
      nextBtn.removeEventListener('click', handleNextClick);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      for (const item of disposables) {
        item.dispose();
      }
      disposables.length = 0;

      renderer.dispose();
      Reflect.deleteProperty(stageEl, '__projects3d');

      canvas.remove();
      backBtn.remove();
      resetBtn.remove();
      prevBtn.remove();
      nextBtn.remove();
      dotsWrap.remove();
      a11yLayer.remove();
    },
  };
}
