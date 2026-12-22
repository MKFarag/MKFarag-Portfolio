import gsap from 'gsap';
import {
  AdditiveBlending,
  AmbientLight,
  BoxGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Euler,
  ExtrudeGeometry,
  Group,
  type Intersection,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Quaternion,
  Raycaster,
  Scene,
  Shape,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import { getCategoryLabel, type PopulatedProjectCategory, type Project } from '../projects';

export type SceneState =
  | 'shelf'
  | 'selecting'
  | 'selected'
  | 'opening'
  | 'reading'
  | 'returning'
  | 'deselecting';

export interface Projects3DCallbacks {
  readonly announce: (message: string) => void;
  readonly onHintChange: (hintText: string) => void;
  readonly onWebGLFallback: () => void;
}

export interface Projects3DHandle {
  setRevealProgress: (progress: number) => void;
  setSceneMode: (enabled: boolean) => void;
  setSceneRunning: (running: boolean) => void;
  setSceneInteractive: (interactive: boolean) => void;
  isLoopRunning: () => boolean;
  prepareEmptyEntrance: () => void;
  startEntranceFlow: () => void;
  finishEntranceImmediate: () => void;
  hasOpenSelection: () => boolean;
  beginParallelCloseToShelf: (maxCloseSec: number) => void;
  estimateExitAccelerationDuration: () => number;
  startExitAcceleration: (fastInterrupt?: boolean) => number;
  resetToShelfImmediate: () => void;
  getBoxCount: () => number;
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

interface CardRuntime {
  readonly project: Project;
  readonly root: Group;
  readonly faceMesh: Mesh;
  readonly hitMeshes: Mesh[];
  readonly homeBoxIndex: number;
  readonly homeFolderIndex: number;
  readonly baseDimensions: { readonly w: number; readonly h: number; readonly t: number };
  readonly canvas: HTMLCanvasElement;
  readonly tex: CanvasTexture;
  readonly backCanvas: HTMLCanvasElement;
  readonly backTex: CanvasTexture;
  buttons: CardButtonHotspot[];
  drawKey: string;
  backDrawKey: string;
  location: 'box' | 'reading';
  busy: boolean;
  hoveredBtn: number;
  focusedBtn: number;
  tabHovered: boolean;
  tabFocused: boolean;
}

interface BoxRuntime {
  readonly index: number;
  readonly groupData: PopulatedProjectCategory;
  readonly root: Group;
  readonly hinge: Group;
  readonly hitMeshes: Mesh[];
  readonly wallMaterials: MeshStandardMaterial[];
  readonly focusOutline: LineSegments;
  readonly focusOutlineMat: LineBasicMaterial;
  readonly topEscapeMesh: Mesh;
  readonly leftSeamGlowMesh: Mesh;
  readonly rightSeamGlowMesh: Mesh;
  readonly topSeamGlowMat: MeshBasicMaterial;
  readonly sideSeamGlowMat: MeshBasicMaterial;
  readonly innerMouthGlowMesh: Mesh;
  readonly innerMouthGlowMat: MeshBasicMaterial;
  readonly slotGlowMesh: Mesh;
  readonly slotGlowMat: MeshBasicMaterial;
  readonly lidUnderMesh: Mesh;
  readonly frontCanvas: HTMLCanvasElement;
  readonly frontTex: CanvasTexture;
  readonly cards: CardRuntime[];
  readonly phase: number;
  inFrontScene: boolean;
  opacity: number;
  lastAppliedOpacity: number;
  topLeakCurrent: number;
  topLeakScaleCurrent: number;
  mouthGlowCurrent: number;
  slotGlowCurrent: number;
  lidTarget: number;
  lidCurrent: number;
  openAtMs: number;
  hovered: boolean;
  focused: boolean;
  frontStateKey: string;
  selectedTargetScale: number;
  returningToRow: boolean;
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
  | { readonly type: 'switch-box'; readonly index: number }
  | { readonly type: 'open-card'; readonly card: CardRuntime }
  | { readonly type: 'return-card'; readonly restoreFocus: boolean }
  | { readonly type: 'deselect-box'; readonly restoreFocus: boolean }
  | null;

const ACCENT = CONFIG.colors.accent;
const ACCENT_DIM = CONFIG.colors.accentDim;
const ACCENT_GRAD = CONFIG.colors.accentGradient;
const COLOR_EDGE_FOCUS = new Color(ACCENT);

function createAccentGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  alpha: number,
): CanvasGradient {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  const toRgba = (hex: string, a: number): string => {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255;
    const gr = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r}, ${gr}, ${b}, ${a})`;
  };
  g.addColorStop(0, toRgba(ACCENT_GRAD.start, alpha));
  g.addColorStop(0.52, toRgba(ACCENT_GRAD.mid, alpha));
  g.addColorStop(1, toRgba(ACCENT_GRAD.end, alpha));
  return g;
}
function drawGlowingAccentDivider(
  ctx: CanvasRenderingContext2D,
  y: number,
  width: number,
  height: number,
  alpha: number,
): void {
  const grad = createAccentGradient(ctx, 0, width, alpha);
  ctx.save();
  ctx.shadowColor = `rgba(180, 76, 255, ${0.58 * alpha})`;
  ctx.shadowBlur = 10;
  ctx.fillStyle = grad;
  ctx.fillRect(0, y, width, height);
  ctx.restore();
  ctx.fillStyle = grad;
  ctx.fillRect(0, y, width, height);
}

function createTitleGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  bright: boolean,
): CanvasGradient {
  const g = ctx.createLinearGradient(x0, 0, Math.max(x0 + 120, x1), 0);
  g.addColorStop(0, bright ? '#7FF7FF' : ACCENT_GRAD.start);
  g.addColorStop(0.62, bright ? '#DF9EFF' : ACCENT);
  g.addColorStop(1, bright ? '#FF88C8' : '#C95BFF');
  return g;
}

const Y_AXIS = new Vector3(0, 1, 0);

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

/**
 * Segment 1 rail curve (u in [0..1]): gentle start (f'(0)=0) into constant cruise (f'(1)=4/3)
 * so the handoff into the Cubic Hermite glide is strictly C1-continuous (zero mid-air pause/kink).
 */
function railExtractEase(u: number): number {
  return (u < 0.5 ? 2 * u * u : 2 * u - 0.5) / 1.5;
}

function evalCubicHermite(
  p0: Vector3,
  v0: Vector3,
  p1: Vector3,
  u: number,
  out: Vector3,
): Vector3 {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  return out.set(
    h00 * p0.x + h10 * v0.x + h01 * p1.x,
    h00 * p0.y + h10 * v0.y + h01 * p1.y,
    h00 * p0.z + h10 * v0.z + h01 * p1.z,
  );
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function alignQuaternionShortestPath(from: Quaternion, to: Quaternion, out: Quaternion): Quaternion {
  out.copy(to);
  if (from.dot(out) < 0) {
    out.set(-out.x, -out.y, -out.z, -out.w);
  }
  return out;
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

function measureTrackedTextWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  trackingPx: number,
): number {
  const chars = Array.from(text);
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    total += ctx.measureText(chars[i] ?? '').width + (i < chars.length - 1 ? trackingPx : 0);
  }
  return total;
}

function drawTrackedTextLeft(
  ctx: CanvasRenderingContext2D,
  text: string,
  startX: number,
  y: number,
  trackingPx: number,
): void {
  let cursorX = startX;
  for (const ch of text) {
    ctx.fillText(ch, cursorX, y);
    cursorX += ctx.measureText(ch).width + trackingPx;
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
 * Box front wall look — clean, calm dark slate finish with zero bottom tint,
 * neutral crisp top rim, and soft trapped light glowing subtly through the handle slot.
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

  const active = hovered || focused;
  ctx.clearRect(0, 0, w, h);

  // Subtle dark surface — calm neutral at rest, whisper of violet warmth when hovered
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, active ? '#1e1b27' : '#17161c');
  grad.addColorStop(1, active ? '#100f15' : '#0d0d10');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Very subtle dot-grid texture across the lower face
  ctx.fillStyle = active ? 'rgba(242, 242, 242, 0.055)' : 'rgba(242, 242, 242, 0.035)';
  const dotStep = 22;
  for (let y = 26; y < h - 22; y += dotStep) {
    for (let x = 22; x < w - 18; x += dotStep) {
      ctx.fillRect(x, y, 2, 2);
    }
  }

  // Handle slot coordinates (shared with localized light-spill halo)
  const slotW = Math.round(w * (48 / 209));
  const slotH = Math.round(h * (4.5 / 126));
  const slotX = Math.round((w - slotW) * 0.5);
  const slotY = Math.round(h * (13 / 126));
  const slotCx = slotX + slotW * 0.5;
  const slotCy = slotY + slotH * 0.5;

  // Subtle dark recessed handle slot notch (secondary whisper of light — star is the top opening seam)
  ctx.save();
  ctx.translate(slotCx, slotCy);
  ctx.scale(1.5, 0.7);
  const spillR = slotW * 0.42;
  const spillGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, spillR);
  spillGrad.addColorStop(0, active ? 'rgba(186, 130, 255, 0.14)' : 'rgba(176, 128, 255, 0.05)');
  spillGrad.addColorStop(1, 'rgba(13, 13, 16, 0)');
  ctx.fillStyle = spillGrad;
  ctx.beginPath();
  ctx.arc(0, 0, spillR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Clean subtle perimeter frame (no loud rainbow border)
  ctx.strokeStyle = focused
    ? ACCENT
    : hovered
      ? 'rgba(242, 242, 242, 0.38)'
      : 'rgba(242, 242, 242, 0.16)';
  ctx.lineWidth = focused ? 3.5 : 2;
  ctx.strokeRect(1.5, 1.5, w - 3, h - 3);

  // Clean neutral top rim edge (replaces the loud colored top line)
  ctx.fillStyle = focused
    ? 'rgba(188, 92, 255, 0.68)'
    : hovered
      ? 'rgba(242, 242, 242, 0.56)'
      : 'rgba(242, 242, 242, 0.34)';
  ctx.fillRect(0, 0, w, 3.5);

  // Subtle specular inner edge just under the top rim
  ctx.fillStyle = active ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(3, 3.5, w - 6, 1.5);

  // Minimal pixel-notched corner brackets
  const bracketCol = focused
    ? ACCENT
    : hovered
      ? 'rgba(242, 242, 242, 0.88)'
      : 'rgba(242, 242, 242, 0.56)';
  drawCornerBracket(ctx, 0, 0, 20, 4, 'tl', bracketCol);
  drawCornerBracket(ctx, w, 0, 20, 4, 'tr', bracketCol);

  // Recessed handle slot notch — dark and understated, faint reflected tint on hover only
  ctx.fillStyle = '#07070a';
  ctx.fillRect(slotX, slotY, slotW, slotH);
  if (active) {
    ctx.fillStyle = createAccentGradient(ctx, slotX, slotX + slotW, 0.24);
    ctx.fillRect(slotX + 3, slotY + 1.5, slotW - 6, slotH - 3);
  }
  ctx.strokeStyle = active ? 'rgba(242, 242, 242, 0.3)' : 'rgba(242, 242, 242, 0.18)';
  ctx.lineWidth = 1.75;
  ctx.strokeRect(slotX, slotY, slotW, slotH);

  // Category label (calm muted gray at rest, softly brightened on hover/focus)
  const fontSize = Math.round(w * (13 / 209));
  ctx.font = `${active ? '500' : '400'} ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textBaseline = 'middle';
  const upperLabel = label.toUpperCase();
  const trackPx = Math.round(fontSize * 0.34);
  ctx.fillStyle = focused ? '#DC9BFF' : hovered ? '#F2F2F2' : '#B8B5C2';
  drawSpacedText(ctx, upperLabel, w * 0.5, Math.round(h * 0.855), trackPx);
}

/**
 * Upward-only soft light escaping right through the top lid opening seam.
 * Brightest core sits directly in the seam crack (bottom edge) and feathers smoothly upward.
 */
function createTopEscapeGlowTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, c.width, c.height);
    const hGrad = ctx.createLinearGradient(0, 0, c.width, 0);
    hGrad.addColorStop(0, 'rgba(98, 216, 255, 0)');
    hGrad.addColorStop(0.08, 'rgba(98, 216, 255, 0.52)');
    hGrad.addColorStop(0.32, 'rgba(130, 196, 255, 0.72)');
    hGrad.addColorStop(0.54, 'rgba(186, 128, 255, 0.78)');
    hGrad.addColorStop(0.82, 'rgba(235, 118, 186, 0.68)');
    hGrad.addColorStop(0.94, 'rgba(235, 118, 186, 0.38)');
    hGrad.addColorStop(1, 'rgba(235, 118, 186, 0)');
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, c.width, c.height);

    // Bright delicate luminous core right inside the seam crack along the bottom edge
    const coreGrad = ctx.createLinearGradient(0, 0, c.width, 0);
    coreGrad.addColorStop(0.02, 'rgba(190, 236, 255, 0)');
    coreGrad.addColorStop(0.14, 'rgba(190, 236, 255, 0.55)');
    coreGrad.addColorStop(0.52, 'rgba(242, 234, 255, 0.72)');
    coreGrad.addColorStop(0.88, 'rgba(255, 200, 232, 0.52)');
    coreGrad.addColorStop(0.98, 'rgba(255, 200, 232, 0)');
    ctx.fillStyle = coreGrad;
    ctx.fillRect(0, c.height - 20, c.width, 16);

    // Vertical mask: sharp seam glow anchored right at bottom (y = height), soft mist rising upward
    ctx.globalCompositeOperation = 'destination-in';
    const vGrad = ctx.createLinearGradient(0, c.height, 0, 0);
    vGrad.addColorStop(0, 'rgba(255, 255, 255, 0.15)');
    vGrad.addColorStop(0.05, 'rgba(255, 255, 255, 1)');
    vGrad.addColorStop(0.18, 'rgba(255, 255, 255, 0.62)');
    vGrad.addColorStop(0.46, 'rgba(255, 255, 255, 0.24)');
    vGrad.addColorStop(0.78, 'rgba(255, 255, 255, 0.06)');
    vGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Side seam light plume tapering from bright at the front opening (+X -> +Z) down to 0 at the back hinge (-X -> -Z).
 */
function createSideSeamGlowTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, c.width, c.height);
    const hGrad = ctx.createLinearGradient(0, 0, c.width, 0);
    hGrad.addColorStop(0, 'rgba(98, 216, 255, 0)');
    hGrad.addColorStop(0.28, 'rgba(130, 190, 255, 0.24)');
    hGrad.addColorStop(0.68, 'rgba(186, 128, 255, 0.62)');
    hGrad.addColorStop(0.92, 'rgba(235, 118, 186, 0.72)');
    hGrad.addColorStop(1, 'rgba(235, 118, 186, 0)');
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, c.width, c.height);

    // Subtle crisp core along the side crack near the front opening
    const coreGrad = ctx.createLinearGradient(0, 0, c.width, 0);
    coreGrad.addColorStop(0.18, 'rgba(230, 238, 255, 0)');
    coreGrad.addColorStop(0.75, 'rgba(242, 234, 255, 0.56)');
    coreGrad.addColorStop(0.96, 'rgba(255, 200, 232, 0.35)');
    coreGrad.addColorStop(1, 'rgba(255, 200, 232, 0)');
    ctx.fillStyle = coreGrad;
    ctx.fillRect(0, c.height - 12, c.width, 9);

    ctx.globalCompositeOperation = 'destination-in';
    const vGrad = ctx.createLinearGradient(0, c.height, 0, 0);
    vGrad.addColorStop(0, 'rgba(255, 255, 255, 0.12)');
    vGrad.addColorStop(0.06, 'rgba(255, 255, 255, 1)');
    vGrad.addColorStop(0.24, 'rgba(255, 255, 255, 0.52)');
    vGrad.addColorStop(0.58, 'rgba(255, 255, 255, 0.16)');
    vGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Horizontal inner-mouth glow concentrated near the front opening (fades to 0 at walls and back hinge).
 */
function createInnerMouthGlowTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, c.width, c.height);
    const hGrad = ctx.createLinearGradient(0, 0, c.width, 0);
    hGrad.addColorStop(0, 'rgba(98, 216, 255, 0)');
    hGrad.addColorStop(0.24, 'rgba(98, 216, 255, 0.48)');
    hGrad.addColorStop(0.52, 'rgba(184, 124, 255, 0.54)');
    hGrad.addColorStop(0.78, 'rgba(232, 118, 186, 0.44)');
    hGrad.addColorStop(1, 'rgba(232, 118, 186, 0)');
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, c.width, c.height);

    // Mask so light peaks near the front edge (y = height) and vanishes toward the back hinge (y = 0)
    ctx.globalCompositeOperation = 'destination-in';
    const vGrad = ctx.createLinearGradient(0, c.height, 0, 0);
    vGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    vGrad.addColorStop(0.14, 'rgba(255, 255, 255, 0.92)');
    vGrad.addColorStop(0.48, 'rgba(255, 255, 255, 0.44)');
    vGrad.addColorStop(0.84, 'rgba(255, 255, 255, 0.08)');
    vGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Tight elliptical bloom radiating from the middle front handle slot cutout.
 */
function createSlotGlowTexture(maxAnisotropy: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, c.width, c.height);
    const hGrad = ctx.createLinearGradient(0, 0, c.width, 0);
    hGrad.addColorStop(0.12, 'rgba(98, 216, 255, 0)');
    hGrad.addColorStop(0.28, 'rgba(98, 216, 255, 0.72)');
    hGrad.addColorStop(0.5, 'rgba(184, 124, 255, 0.86)');
    hGrad.addColorStop(0.72, 'rgba(232, 118, 186, 0.68)');
    hGrad.addColorStop(0.88, 'rgba(232, 118, 186, 0)');
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, c.width, c.height);

    // Mask with smooth elliptical radial falloff
    ctx.globalCompositeOperation = 'destination-in';
    ctx.save();
    ctx.translate(c.width * 0.5, c.height * 0.5);
    ctx.scale(1, 0.5);
    const rad = ctx.createRadialGradient(0, 0, 2, 0, 0, c.width * 0.5);
    rad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    rad.addColorStop(0.35, 'rgba(255, 255, 255, 0.45)');
    rad.addColorStop(0.7, 'rgba(255, 255, 255, 0.1)');
    rad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.arc(0, 0, c.width * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Subtle tight horizontal slit core inside the handle cutout
    ctx.globalCompositeOperation = 'source-over';
    const coreGrad = ctx.createLinearGradient(c.width * 0.25, 0, c.width * 0.75, 0);
    coreGrad.addColorStop(0, 'rgba(160, 228, 255, 0)');
    coreGrad.addColorStop(0.22, 'rgba(190, 232, 255, 0.58)');
    coreGrad.addColorStop(0.5, 'rgba(242, 236, 255, 0.72)');
    coreGrad.addColorStop(0.78, 'rgba(242, 186, 224, 0.54)');
    coreGrad.addColorStop(1, 'rgba(242, 186, 224, 0)');
    ctx.fillStyle = coreGrad;
    ctx.fillRect(c.width * 0.25, c.height * 0.42, c.width * 0.5, c.height * 0.16);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createLidTexture(maxAnisotropy: number, underside = false): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 364;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, c.height);
    if (underside) {
      grad.addColorStop(0, '#1c1a24');
      grad.addColorStop(1, '#100f14');
    } else {
      grad.addColorStop(0, '#100f14');
      grad.addColorStop(1, '#1a1820');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.fillStyle = 'rgba(242, 242, 242, 0.065)';
    const step = 24;
    for (let y = 14; y < c.height - 10; y += step) {
      for (let x = 14; x < c.width - 10; x += step) {
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }

    ctx.strokeStyle = 'rgba(242, 242, 242, 0.18)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);

    if (underside) {
      ctx.fillStyle = 'rgba(242, 242, 242, 0.42)';
      ctx.fillRect(0, 0, c.width, 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(3, 4, c.width - 6, 1.5);
      drawCornerBracket(ctx, 0, 0, 20, 4, 'tl', 'rgba(242, 242, 242, 0.72)');
      drawCornerBracket(ctx, c.width, 0, 20, 4, 'tr', 'rgba(242, 242, 242, 0.72)');
    } else {
      ctx.fillStyle = 'rgba(242, 242, 242, 0.42)';
      ctx.fillRect(0, c.height - 4, c.width, 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(3, c.height - 5.5, c.width - 6, 1.5);
      drawCornerBracket(ctx, 0, c.height, 20, 4, 'bl', 'rgba(242, 242, 242, 0.72)');
      drawCornerBracket(ctx, c.width, c.height, 20, 4, 'br', 'rgba(242, 242, 242, 0.72)');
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
  c.height = 355;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, topColor);
    grad.addColorStop(1, bottomColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = 'rgba(242, 242, 242, 0.14)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);

    ctx.fillStyle = `rgba(242, 242, 242, ${rimAlpha})`;
    ctx.fillRect(0, 0, c.width, 3.5);

    if (withBackBrackets) {
      drawCornerBracket(ctx, 0, 0, 17, 4, 'tl', 'rgba(242, 242, 242, 0.48)');
      drawCornerBracket(ctx, c.width, 0, 17, 4, 'tr', 'rgba(242, 242, 242, 0.48)');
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
    ctx.fillStyle = '#060609';
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.fillStyle = 'rgba(242, 242, 242, 0.065)';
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

/**
 * Archival card BACK texture (visible when filed back-facing inside the open box and during initial lift):
 * - Same crisp top tab band (accent uppercase mono project title + right-aligned muted category + tri-color gradient hairline)
 * - Clean matte dark archival body with recessed inner frame & pixel dot-grid (no details leaked while filed)
 */
function drawCardBack(card: CardRuntime, force = false): void {
  const cfg = CONFIG.cardDeck.scene3d;
  const W = cfg.cardLogicalW;
  const H = cfg.cardLogicalH;

  const isFocused = card.tabFocused;
  const isTabHighlight = card.tabHovered || card.tabFocused;
  const nextKey = `${card.location}|${isTabHighlight ? 1 : 0}|${isFocused ? 1 : 0}`;
  if (!force && card.backDrawKey === nextKey) return;
  card.backDrawKey = nextKey;

  const ctx = card.backCanvas.getContext('2d');
  if (!ctx) return;

  const scaleX = card.backCanvas.width / W;
  const scaleY = card.backCanvas.height / H;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const p = card.project;
  const tabH = 54;

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#101112');
  bg.addColorStop(1, '#08090a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient glow under the header band matching the neon cyan->purple->pink card style
  const backGlow = ctx.createRadialGradient(W * 0.4, tabH + 8, 6, W * 0.4, tabH + 8, W * 0.48);
  backGlow.addColorStop(0, isTabHighlight ? 'rgba(45, 240, 255, 0.16)' : 'rgba(45, 240, 255, 0.09)');
  backGlow.addColorStop(
    0.48,
    isTabHighlight ? 'rgba(180, 76, 255, 0.12)' : 'rgba(180, 76, 255, 0.065)',
  );
  backGlow.addColorStop(1, 'rgba(8, 9, 10, 0)');
  ctx.fillStyle = backGlow;
  ctx.fillRect(0, tabH, W, H - tabH);

  // Recessed inner archival back panel + pixel dot-grid below the tab band
  const innerPad = 20;
  const innerTop = tabH + 16;
  const innerW = W - innerPad * 2;
  const innerH = H - innerTop - innerPad;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.014)';
  ctx.fillRect(innerPad, innerTop, innerW, innerH);
  ctx.strokeStyle = 'rgba(242, 242, 242, 0.1)';
  ctx.lineWidth = 1;
  ctx.strokeRect(innerPad + 0.5, innerTop + 0.5, innerW - 1, innerH - 1);

  ctx.fillStyle = 'rgba(242, 242, 242, 0.09)';
  for (let y = innerTop + 14; y < innerTop + innerH - 10; y += 16) {
    for (let x = innerPad + 14; x < innerPad + innerW - 10; x += 16) {
      ctx.fillRect(x, y, 1.8, 1.8);
    }
  }

  // Top tab band (visible above box rim when filed)
  const bandGrad = ctx.createLinearGradient(0, 0, 0, tabH);
  if (isTabHighlight) {
    bandGrad.addColorStop(0, '#261e33');
    bandGrad.addColorStop(1, '#181424');
  } else {
    bandGrad.addColorStop(0, '#181620');
    bandGrad.addColorStop(1, '#121118');
  }
  ctx.fillStyle = bandGrad;
  ctx.fillRect(0, 0, W, tabH);

  // Glowing neon tri-color gradient hairline (cyan -> neon purple -> magenta) under top band
  drawGlowingAccentDivider(ctx, tabH, W, 2, isTabHighlight ? 1 : 0.8);

  // Outer perimeter & corner notches
  const borderCol = isFocused
    ? ACCENT
    : isTabHighlight
      ? 'rgba(242, 242, 242, 0.62)'
      : 'rgba(242, 242, 242, 0.22)';
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = isFocused ? 2.5 : 1.5;
  ctx.strokeRect(0.75, 0.75, W - 1.5, H - 1.5);

  ctx.fillStyle = isFocused || isTabHighlight ? ACCENT : 'rgba(242, 242, 242, 0.56)';
  ctx.fillRect(0, 0, W, 2.5);

  const bracketCol = isFocused ? ACCENT : 'rgba(242, 242, 242, 0.45)';
  drawCornerBracket(ctx, 0, 0, 11, 2.5, 'tl', bracketCol);
  drawCornerBracket(ctx, W, H, 11, 2.5, 'br', bracketCol);

  const padX = 24;
  const catLabel = getCategoryLabel(p.category).toUpperCase();
  ctx.font = '500 11.5px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const catTrack = 1.4;
  const catW = measureTrackedTextWidth(ctx, catLabel, catTrack);
  const catStartX = W - padX - catW;
  ctx.fillStyle = '#949494';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  drawTrackedTextLeft(ctx, catLabel, catStartX, tabH * 0.5 + 1, catTrack);

  let titleX = padX;
  if (isTabHighlight && card.location === 'box') {
    ctx.fillStyle = ACCENT;
    ctx.fillRect(padX, Math.round(tabH * 0.5 - 2), 11, 4);
    titleX = padX + 18;
  }

  const titleUpper = p.title.toUpperCase();
  const maxTitleW = Math.max(120, catStartX - titleX - 16);
  let titleSize = 18;
  let titleTrack = 1.2;
  ctx.font = `600 ${titleSize}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
  while (titleSize > 13 && measureTrackedTextWidth(ctx, titleUpper, titleTrack) > maxTitleW) {
    titleSize -= 1;
    titleTrack = Math.max(0.5, titleTrack - 0.15);
    ctx.font = `600 ${titleSize}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
  }
  const backTitleW = measureTrackedTextWidth(ctx, titleUpper, titleTrack);
  ctx.fillStyle = createTitleGradient(ctx, titleX, titleX + backTitleW, isTabHighlight);
  drawTrackedTextLeft(ctx, titleUpper, titleX, tabH * 0.5 + 1, titleTrack);

  card.backTex.needsUpdate = true;
}

/**
 * S3.2 Card face texture drawn in 512x376 logical space (1024x752 base, 1536x1128 on high-DPR):
 * - Subtle dot-grid pattern on body
 * - Top band with project name in blue-violet accent (uppercase mono 600) and category tag right-aligned in muted gray
 * - Tri-color gradient hairline (cyan -> blue-violet -> pink) under top band
 * - Description (up to 4 lines, ~20px, #b8b8b8)
 * - Outlined tech chips (wrap to second row)
 * - Live ↗ (accent outline, first) and GitHub → (outlined) UV hotspots with hover redraw
 */
function drawCardFace(card: CardRuntime, force = false): void {
  const cfg = CONFIG.cardDeck.scene3d;
  const W = cfg.cardLogicalW;
  const H = cfg.cardLogicalH;

  const isReading = card.location === 'reading';
  const isFocused = card.tabFocused;
  const isTabHighlight = card.tabHovered || card.tabFocused;
  const activeBtn = card.hoveredBtn >= 0 ? card.hoveredBtn : card.focusedBtn;
  const nextKey = `${card.location}|${isTabHighlight ? 1 : 0}|${isFocused ? 1 : 0}|${activeBtn}`;
  if (!force && card.drawKey === nextKey) return;
  card.drawKey = nextKey;

  const ctx = card.canvas.getContext('2d');
  if (!ctx) return;

  const scaleX = card.canvas.width / W;
  const scaleY = card.canvas.height / H;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const p = card.project;
  const copy = CONTENT.projectsSection;

  // Body surface gradient
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#101112');
  bg.addColorStop(1, '#08090a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient neon glow spilling downward from the gradient divider
  const tabH = 54;
  const bodyGlowCyan = ctx.createRadialGradient(
    W * 0.34,
    tabH + 10,
    8,
    W * 0.34,
    tabH + 10,
    W * 0.5,
  );
  bodyGlowCyan.addColorStop(
    0,
    isReading || isTabHighlight ? 'rgba(45, 240, 255, 0.17)' : 'rgba(45, 240, 255, 0.1)',
  );
  bodyGlowCyan.addColorStop(
    0.5,
    isReading || isTabHighlight ? 'rgba(180, 76, 255, 0.12)' : 'rgba(180, 76, 255, 0.065)',
  );
  bodyGlowCyan.addColorStop(1, 'rgba(8, 9, 10, 0)');
  ctx.fillStyle = bodyGlowCyan;
  ctx.fillRect(0, tabH, W, H - tabH);

  const bodyGlowPink = ctx.createRadialGradient(W * 0.85, tabH + 4, 4, W * 0.85, tabH + 4, W * 0.34);
  bodyGlowPink.addColorStop(
    0,
    isReading || isTabHighlight ? 'rgba(255, 62, 165, 0.13)' : 'rgba(255, 62, 165, 0.065)',
  );
  bodyGlowPink.addColorStop(1, 'rgba(8, 9, 10, 0)');
  ctx.fillStyle = bodyGlowPink;
  ctx.fillRect(0, tabH, W, H - tabH);

  // Subtle dot-grid pattern across the body below the top band
  ctx.fillStyle = 'rgba(242, 242, 242, 0.045)';
  const dotStep = 14;
  for (let y = tabH + 12; y < H - 10; y += dotStep) {
    for (let x = 14; x < W - 10; x += dotStep) {
      ctx.fillRect(x, y, 1.3, 1.3);
    }
  }

  // Top band
  const bandGrad = ctx.createLinearGradient(0, 0, 0, tabH);
  if (isTabHighlight) {
    bandGrad.addColorStop(0, '#261e33');
    bandGrad.addColorStop(1, '#181424');
  } else {
    bandGrad.addColorStop(0, '#181620');
    bandGrad.addColorStop(1, '#121118');
  }
  ctx.fillStyle = bandGrad;
  ctx.fillRect(0, 0, W, tabH);

  // Glowing neon tri-color gradient hairline (cyan -> neon purple -> magenta) directly under top band
  drawGlowingAccentDivider(
    ctx,
    tabH,
    W,
    2,
    isTabHighlight ? 1 : isReading ? 0.96 : 0.78,
  );

  // Subtle perimeter frame
  const borderCol = isFocused
    ? ACCENT
    : isTabHighlight
      ? 'rgba(242, 242, 242, 0.62)'
      : isReading
        ? 'rgba(242, 242, 242, 0.32)'
        : 'rgba(242, 242, 242, 0.22)';
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = isFocused ? 2.5 : 1.5;
  ctx.strokeRect(0.75, 0.75, W - 1.5, H - 1.5);

  // Crisp top rim & corner notches
  ctx.fillStyle =
    isFocused || isTabHighlight
      ? ACCENT
      : isReading
        ? 'rgba(242, 242, 242, 0.68)'
        : 'rgba(242, 242, 242, 0.54)';
  ctx.fillRect(0, 0, W, 2.5);

  const bracketCol = isFocused ? ACCENT : isReading ? '#b8b8b8' : 'rgba(242, 242, 242, 0.45)';
  drawCornerBracket(ctx, 0, 0, 11, 2.5, 'tl', bracketCol);
  drawCornerBracket(ctx, W, H, 11, 2.5, 'br', bracketCol);

  const padX = 24;
  const maxW = W - padX * 2;

  // Category tag right-aligned in muted gray
  const catLabel = getCategoryLabel(p.category).toUpperCase();
  ctx.font = '500 11.5px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const catTrack = 1.4;
  const catW = measureTrackedTextWidth(ctx, catLabel, catTrack);
  const catStartX = W - padX - catW;
  ctx.fillStyle = '#949494';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  drawTrackedTextLeft(ctx, catLabel, catStartX, tabH * 0.5 + 1, catTrack);

  // Project name in blue-violet accent (uppercase mono 600)
  let titleX = padX;
  if (isTabHighlight && card.location === 'box') {
    ctx.fillStyle = ACCENT;
    ctx.fillRect(padX, Math.round(tabH * 0.5 - 2), 11, 4);
    titleX = padX + 18;
  }

  const titleUpper = p.title.toUpperCase();
  const maxTitleW = Math.max(120, catStartX - titleX - 16);
  let titleFont = 18.5;
  let titleTrack = 1.0;
  while (titleFont >= 13) {
    ctx.font = `600 ${titleFont}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
    if (measureTrackedTextWidth(ctx, titleUpper, titleTrack) <= maxTitleW) break;
    titleFont -= 0.75;
    titleTrack = Math.max(0.4, titleTrack - 0.12);
  }
  const faceTitleW = measureTrackedTextWidth(ctx, titleUpper, titleTrack);
  ctx.fillStyle = createTitleGradient(ctx, titleX, titleX + faceTitleW, isTabHighlight);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  drawTrackedTextLeft(ctx, titleUpper, titleX, tabH * 0.5 + 1, titleTrack);

  // Description (up to 4 lines, ~20px, #b8b8b8)
  const hasLinks = Boolean(p.links.live || p.links.repo);
  let descFont = 20;
  let lines: string[] = [];
  while (descFont >= 14) {
    ctx.font = `400 ${descFont}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
    lines = measureWrappedLines(ctx, p.description, maxW);
    if (lines.length <= 4) break;
    descFont -= 0.75;
  }
  const lineH = Math.round(descFont * 1.4);
  const visibleLineCount = Math.min(4, lines.length);
  const descBlockH = visibleLineCount * lineH;

  // Measure chip layout (outlined chips wrapping cleanly to a second row)
  const chips = p.stack.slice(0, 4);
  ctx.font = '500 11.5px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const chipH = 25;
  const chipPadX = 9;
  const chipGapX = 8;
  const chipGapY = 8;
  interface ChipLayout {
    readonly text: string;
    readonly x: number;
    readonly y: number;
    readonly w: number;
  }
  const chipPositions: ChipLayout[] = [];
  let cx = padX;
  let cy = 0;
  for (const label of chips) {
    const tw = ctx.measureText(label).width;
    const cw = Math.ceil(tw + chipPadX * 2);
    if (cx > padX && cx + cw > padX + maxW) {
      cx = padX;
      cy += chipH + chipGapY;
    }
    chipPositions.push({ text: label, x: cx, y: cy, w: cw });
    cx += cw + chipGapX;
  }
  const chipsBlockH = chipPositions.length > 0 ? cy + chipH : 0;

  const contentTop = tabH + 18;
  const contentBottom = hasLinks ? 298 : H - 24;
  const gapDescChips = chipPositions.length > 0 ? 16 : 0;
  const totalContentH = descBlockH + gapDescChips + chipsBlockH;
  const startY = Math.round(
    contentTop + Math.max(0, (contentBottom - contentTop - totalContentH) * 0.32),
  );

  // Draw description lines
  ctx.font = `400 ${descFont}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.fillStyle = '#b8b8b8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (let i = 0; i < visibleLineCount; i++) {
    ctx.fillText(lines[i] ?? '', padX, startY + i * lineH);
  }

  // Draw outlined chips
  if (chipPositions.length > 0) {
    const chipsTop = startY + descBlockH + gapDescChips;
    ctx.font = '500 11.5px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const ch of chipPositions) {
      const y = chipsTop + ch.y;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.fillRect(ch.x, y, ch.w, chipH);
      ctx.strokeStyle = 'rgba(242, 242, 242, 0.24)';
      ctx.lineWidth = 1;
      ctx.strokeRect(ch.x + 0.5, y + 0.5, ch.w - 1, chipH - 1);
      ctx.fillStyle = '#d4d4d4';
      ctx.fillText(ch.text, ch.x + ch.w * 0.5, y + chipH * 0.5 + 0.5);
    }
  }

  // Draw Live ↗ and GitHub → buttons as UV raycast hotspots
  const buttons: CardButtonHotspot[] = [];
  if (hasLinks) {
    ctx.fillStyle = 'rgba(242, 242, 242, 0.12)';
    ctx.fillRect(padX, 304, maxW, 1);

    let bx = padX;
    const by = 317;
    const bh = 38;

    const drawBtn = (label: string, url: string, kind: 'live' | 'repo'): void => {
      const idx = buttons.length;
      const isBtnHover = isReading && activeBtn === idx;
      const isLive = kind === 'live';

      ctx.font = '500 14px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
      const labelW = ctx.measureText(label).width;
      const bw = Math.ceil(labelW + 28);

      if (isBtnHover) {
        if (isLive) {
          const btnFill = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
          btnFill.addColorStop(0, '#6d28d9');
          btnFill.addColorStop(0.52, '#9333ea');
          btnFill.addColorStop(1, '#db2777');
          ctx.fillStyle = btnFill;
        } else {
          ctx.fillStyle = ACCENT_DIM;
        }
        ctx.fillRect(bx, by, bw, bh);
      }

      if (isLive || isBtnHover) {
        ctx.strokeStyle = createAccentGradient(ctx, bx, bx + bw, 1);
      } else {
        ctx.strokeStyle = 'rgba(242, 242, 242, 0.42)';
      }
      ctx.lineWidth = isBtnHover ? 2 : 1.5;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);

      if (isBtnHover && isLive) {
        ctx.fillStyle = '#FFFFFF';
      } else if (isLive || isBtnHover) {
        const textGrad = ctx.createLinearGradient(bx + 12, 0, bx + bw - 12, 0);
        textGrad.addColorStop(0, '#38e8ff');
        textGrad.addColorStop(0.52, '#8b8cff');
        textGrad.addColorStop(1, '#d05cff');
        ctx.fillStyle = textGrad;
      } else {
        ctx.fillStyle = '#F2F2F2';
      }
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

  card.buttons = buttons;
  card.tex.needsUpdate = true;
  drawCardBack(card, force);
}

export function mountProjects3DScene(
  stageEl: HTMLElement,
  categories: readonly PopulatedProjectCategory[],
  callbacks: Projects3DCallbacks,
): Projects3DHandle | null {
  const cfg = CONFIG.cardDeck.scene3d;
  const copy = CONTENT.projectsSection;

  // TWO stacked transparent canvases/renderers sharing ONE camera and identical studio lighting (S2.4)
  const backCanvas = document.createElement('canvas');
  backCanvas.className = 'projects-3d-canvas projects-3d-canvas--back';
  backCanvas.setAttribute('aria-hidden', 'true');

  const frontCanvas = document.createElement('canvas');
  frontCanvas.className = 'projects-3d-canvas projects-3d-canvas--front';
  frontCanvas.setAttribute('aria-hidden', 'true');

  let backRenderer: WebGLRenderer;
  let frontRenderer: WebGLRenderer;
  try {
    backRenderer = new WebGLRenderer({
      canvas: backCanvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    frontRenderer = new WebGLRenderer({
      canvas: frontCanvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    callbacks.onWebGLFallback();
    return null;
  }

  const deviceDpr = window.devicePixelRatio || 1;
  backRenderer.setPixelRatio(Math.min(cfg.backCanvasMaxPixelRatio, deviceDpr));
  backRenderer.setClearColor(0x000000, 0);
  backRenderer.outputColorSpace = SRGBColorSpace;
  backRenderer.shadowMap.enabled = false;

  frontRenderer.setPixelRatio(Math.min(cfg.maxPixelRatio, deviceDpr));
  frontRenderer.setClearColor(0x000000, 0);
  frontRenderer.outputColorSpace = SRGBColorSpace;
  frontRenderer.shadowMap.enabled = true;
  frontRenderer.shadowMap.type = PCFSoftShadowMap;
  frontRenderer.shadowMap.autoUpdate = false;
  frontRenderer.shadowMap.needsUpdate = true;

  const maxAnisotropy = Math.min(
    8,
    backRenderer.capabilities.getMaxAnisotropy(),
    frontRenderer.capabilities.getMaxAnisotropy(),
  );

  // Shared camera
  const camera = new PerspectiveCamera(cfg.fovDeg, 16 / 9, 0.1, 60);
  camera.position.set(0, cfg.camHeightAboveBoxes, cfg.camPosZ);
  camera.lookAt(0, 0, 0);

  // Back scene: non-selected boxes + matching studio lights with subtle soft rim separation
  const backScene = new Scene();
  backScene.add(new AmbientLight(0xffffff, 0.48));
  const backKeyLight = new DirectionalLight(0xfafaff, 0.96);
  backKeyLight.position.set(4.2, 7.8, 6.8);
  backScene.add(backKeyLight);
  const backRimLight = new DirectionalLight(0xaeeeff, 0.28);
  backRimLight.position.set(-5.5, 3.6, -4.5);
  backScene.add(backRimLight);
  const backAccentFill = new DirectionalLight(0xdca8ff, 0.14);
  backAccentFill.position.set(5.2, 1.8, 4.2);
  backScene.add(backAccentFill);

  // Front scene: selected box, its folders, reading card, matching studio lights (with shadow map), pointer light
  const frontScene = new Scene();
  frontScene.add(new AmbientLight(0xffffff, 0.48));
  const frontKeyLight = new DirectionalLight(0xfafaff, 0.96);
  frontKeyLight.position.set(4.2, 7.8, 6.8);
  frontKeyLight.castShadow = true;
  frontKeyLight.shadow.mapSize.set(cfg.shadowMapSize, cfg.shadowMapSize);
  frontKeyLight.shadow.camera.left = -7;
  frontKeyLight.shadow.camera.right = 7;
  frontKeyLight.shadow.camera.top = 7;
  frontKeyLight.shadow.camera.bottom = -7;
  frontKeyLight.shadow.camera.near = 1;
  frontKeyLight.shadow.camera.far = 28;
  frontKeyLight.shadow.bias = -0.00045;
  frontKeyLight.shadow.normalBias = 0.025;
  frontScene.add(frontKeyLight);

  const frontRimLight = new DirectionalLight(0xaeeeff, 0.28);
  frontRimLight.position.set(-5.5, 3.6, -4.5);
  frontScene.add(frontRimLight);
  const frontAccentFill = new DirectionalLight(0xdca8ff, 0.14);
  frontAccentFill.position.set(5.2, 1.8, 4.2);
  frontScene.add(frontAccentFill);

  const pointerLight = new PointLight(0xe9ddff, 0, 14);
  frontScene.add(pointerLight);

  // Disposable resource tracker (guarantees clean disposal in destroy())
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // Real 3D cavity lights strictly inside frontScene (illuminates open box walls/floor/lid physically)
  const openCavityLightL = track(new PointLight(0x52dcff, 0, 4.4, 1.4));
  const openCavityLightR = track(new PointLight(0xd46bff, 0, 4.4, 1.4));
  frontScene.add(openCavityLightL);
  frontScene.add(openCavityLightR);

  // Shared box textures (calm neutral slate finish)
  const lidTex = track(createLidTexture(maxAnisotropy, false));
  const lidUnderTex = track(createLidTexture(maxAnisotropy, true));
  const leftTex = track(createSideWallTexture('#141318', '#0a0a0d', 0.4, false, maxAnisotropy));
  const rightTex = track(createSideWallTexture('#111015', '#07070a', 0.42, false, maxAnisotropy));
  const backTex = track(createSideWallTexture('#0b0a0e', '#050507', 0.34, true, maxAnisotropy));
  const floorTex = track(createFloorDotTexture(maxAnisotropy));
  const topEscapeTex = track(createTopEscapeGlowTexture(maxAnisotropy));
  const sideSeamTex = track(createSideSeamGlowTexture(maxAnisotropy));
  const mouthGlowTex = track(createInnerMouthGlowTexture(maxAnisotropy));
  const slotGlowTex = track(createSlotGlowTexture(maxAnisotropy));

  // Box dimensions (width & depth unchanged, height +15% to fit taller chip card cleanly)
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
  // Bottom-pivoted upward-only seam plumes (zero downward bleed, clearly visible along the U-shaped opening)
  const topEscapeGeo = track(new PlaneGeometry(BW + 0.04, 0.52));
  topEscapeGeo.translate(0, 0.52 * 0.5, 0);
  const sideSeamGeo = track(new PlaneGeometry(BD + 0.01, 0.38));
  sideSeamGeo.translate(0, 0.38 * 0.5, 0);
  const innerMouthGlowGeo = track(new PlaneGeometry(BW - WT * 2.4, BD - WT * 2.8));
  const slotGlowGeo = track(new PlaneGeometry(BW * 0.38, BH * 0.22));
  const slotCenterY = BH * (0.5 - (13 + 2.25) / 126);

  // Single beveled card slab (~0.08 thickness, visible metallic beveled edge, crisp face texture)
  const CW = cfg.cardW;
  const CH = cfg.cardH;
  const CT = cfg.cardT;
  const cardSlabShape = createRoundedRectShape(CW - 0.024, CH - 0.024, 0.034);
  const cardSlabGeo = track(
    new ExtrudeGeometry(cardSlabShape, {
      depth: CT - 0.024,
      bevelEnabled: true,
      bevelThickness: 0.012,
      bevelSize: 0.012,
      bevelSegments: 2,
      curveSegments: 4,
    }),
  );
  cardSlabGeo.translate(0, 0, -(CT - 0.024) * 0.5);
  const cardFaceGeo = track(new PlaneGeometry(CW - 0.028, CH - 0.028));
  const cardEdgeMat = track(
    new MeshStandardMaterial({
      color: 0x303233,
      roughness: 0.36,
      metalness: 0.42,
    }),
  );

  // Crisp texture resolution: 1024x752 base (2x of 512x376), raised to 1536x1128 on high-DPR screens
  const cardTexScale = deviceDpr > 1.25 ? 3 : 2;
  const cardTexW = cfg.cardLogicalW * cardTexScale;
  const cardTexH = cfg.cardLogicalH * cardTexScale;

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

  function computeSlotLocalPos(
    rank: number,
    slotCount: number,
    risen: boolean,
    hoverLift: number,
    out: Vector3,
  ): Vector3 {
    const maxDepthSpan = Math.max(0.24, BD - 0.44);
    const stepZ = slotCount <= 1 ? 0 : Math.min(cfg.folderStepZ, maxDepthSpan / (slotCount - 1));
    const frontZ = BD * 0.5 - 0.24;
    const slotZ = frontZ - rank * stepZ;
    const slotY = risen
      ? BH * 0.5 - CH * 0.5 + cfg.folderFrontPeek + rank * cfg.folderStepY + hoverLift
      : -0.02;
    return out.set(0, slotY, slotZ);
  }

  // Build category boxes + ONE persistent card object per project (created once, identity preserved)
  categories.forEach((groupData, boxIndex) => {
    const root = new Group();
    const wallMaterials: MeshStandardMaterial[] = [];
    const hitMeshes: Mesh[] = [];

    const focusOutlineMat = track(
      new LineBasicMaterial({
        color: COLOR_EDGE_FOCUS.clone(),
        transparent: true,
        opacity: 0.92,
      }),
    );
    const focusOutline = new LineSegments(focusOutlineGeo, focusOutlineMat);
    focusOutline.visible = false;
    root.add(focusOutline);

    // Upward-only trapped light escaping from top lid seam + middle handle slot (zero bottom bleed)
    const makeGlowMat = (tex: CanvasTexture): MeshBasicMaterial =>
      track(
        new MeshBasicMaterial({
          map: tex,
          transparent: true,
          opacity: 0,
          blending: AdditiveBlending,
          depthWrite: false,
          side: DoubleSide,
        }),
      );

    const topSeamGlowMat = makeGlowMat(topEscapeTex);
    const sideSeamGlowMat = makeGlowMat(sideSeamTex);
    const innerMouthGlowMat = makeGlowMat(mouthGlowTex);
    const slotGlowMat = makeGlowMat(slotGlowTex);

    const topEscapeMesh = new Mesh(topEscapeGeo, topSeamGlowMat);
    topEscapeMesh.position.set(0, BH * 0.5 - 0.003, BD * 0.5 + 0.012);
    topEscapeMesh.renderOrder = 2;
    topEscapeMesh.visible = false;
    root.add(topEscapeMesh);

    const leftSeamGlowMesh = new Mesh(sideSeamGeo, sideSeamGlowMat);
    leftSeamGlowMesh.position.set(-(BW * 0.5 + 0.012), BH * 0.5 - 0.003, 0);
    leftSeamGlowMesh.rotation.y = -Math.PI * 0.5;
    leftSeamGlowMesh.renderOrder = 2;
    leftSeamGlowMesh.visible = false;
    root.add(leftSeamGlowMesh);

    const rightSeamGlowMesh = new Mesh(sideSeamGeo, sideSeamGlowMat);
    rightSeamGlowMesh.position.set(BW * 0.5 + 0.012, BH * 0.5 - 0.003, 0);
    rightSeamGlowMesh.rotation.y = Math.PI * 0.5;
    rightSeamGlowMesh.scale.x = -1;
    rightSeamGlowMesh.renderOrder = 2;
    rightSeamGlowMesh.visible = false;
    root.add(rightSeamGlowMesh);

    const innerMouthGlowMesh = new Mesh(innerMouthGlowGeo, innerMouthGlowMat);
    innerMouthGlowMesh.rotation.x = -Math.PI * 0.5;
    innerMouthGlowMesh.position.set(0, BH * 0.5 - 0.015, 0.02);
    innerMouthGlowMesh.renderOrder = 2;
    innerMouthGlowMesh.visible = false;
    root.add(innerMouthGlowMesh);

    const slotGlowMesh = new Mesh(slotGlowGeo, slotGlowMat);
    slotGlowMesh.position.set(0, slotCenterY, BD * 0.5 + 0.006);
    slotGlowMesh.renderOrder = 2;
    slotGlowMesh.visible = false;
    root.add(slotGlowMesh);

    const frontCanvas = document.createElement('canvas');
    frontCanvas.width = 512;
    frontCanvas.height = Math.round(512 * (BH / BW));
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

    const totalInBox = groupData.projects.length;
    const cards: CardRuntime[] = groupData.projects.map((project, folderIndex) => {
      const cardRoot = new Group();

      const slabMesh = new Mesh(cardSlabGeo, cardEdgeMat);
      slabMesh.castShadow = true;
      slabMesh.receiveShadow = true;
      cardRoot.add(slabMesh);

      const cardCanvas = document.createElement('canvas');
      cardCanvas.width = cardTexW;
      cardCanvas.height = cardTexH;
      const cardTex = track(new CanvasTexture(cardCanvas));
      cardTex.colorSpace = SRGBColorSpace;
      cardTex.anisotropy = maxAnisotropy;

      const cardBackCanvas = document.createElement('canvas');
      cardBackCanvas.width = cfg.cardLogicalW * 2;
      cardBackCanvas.height = cfg.cardLogicalH * 2;
      const cardBackTex = track(new CanvasTexture(cardBackCanvas));
      cardBackTex.colorSpace = SRGBColorSpace;
      cardBackTex.anisotropy = maxAnisotropy;

      const cardFrontMat = track(
        new MeshStandardMaterial({
          map: cardTex,
          emissive: 0xffffff,
          emissiveMap: cardTex,
          emissiveIntensity: 0.56,
          roughness: 0.42,
          metalness: 0.1,
        }),
      );

      const cardBackMat = track(
        new MeshStandardMaterial({
          map: cardBackTex,
          emissive: 0xffffff,
          emissiveMap: cardBackTex,
          emissiveIntensity: 0.52,
          roughness: 0.5,
          metalness: 0.12,
        }),
      );

      const faceMesh = new Mesh(cardFaceGeo, cardFrontMat);
      faceMesh.position.set(0, 0, CT * 0.5 + 0.0008);
      faceMesh.receiveShadow = true;
      cardRoot.add(faceMesh);

      const backMesh = new Mesh(cardFaceGeo, cardBackMat);
      backMesh.rotation.y = Math.PI;
      backMesh.position.set(0, 0, -CT * 0.5 - 0.0008);
      backMesh.receiveShadow = true;
      cardRoot.add(backMesh);

      const cardHitMeshes: Mesh[] = [faceMesh, backMesh, slabMesh];

      const runtime: CardRuntime = {
        project,
        root: cardRoot,
        faceMesh,
        hitMeshes: cardHitMeshes,
        homeBoxIndex: boxIndex,
        homeFolderIndex: folderIndex,
        baseDimensions: { w: CW, h: CH, t: CT },
        canvas: cardCanvas,
        tex: cardTex,
        backCanvas: cardBackCanvas,
        backTex: cardBackTex,
        buttons: [],
        drawKey: '',
        backDrawKey: '',
        location: 'box',
        busy: false,
        hoveredBtn: -1,
        focusedBtn: -1,
        tabHovered: false,
        tabFocused: false,
      };

      for (const hm of cardHitMeshes) {
        hm.userData.runtime = runtime;
      }
      drawCardFace(runtime, true);

      cardRoot.userData = {
        card: true,
        projectId: project.id,
        title: project.title,
        dimensions: runtime.baseDimensions,
        runtime,
      };

      const initSlot = computeSlotLocalPos(folderIndex, totalInBox, false, 0, new Vector3());
      cardRoot.position.copy(initSlot);
      cardRoot.rotation.set(0, Math.PI, 0);
      cardRoot.visible = false;
      root.add(cardRoot);

      allCards.push(runtime);
      cardsById.set(project.id, runtime);
      return runtime;
    });

    root.position.set(boxIndex * cfg.flowMinSpacingWorld, cfg.rowBaseY, 0);
    root.rotation.set(0.08, 0, 0);
    backScene.add(root);

    boxes.push({
      index: boxIndex,
      groupData,
      root,
      hinge,
      hitMeshes,
      wallMaterials,
      focusOutline,
      focusOutlineMat,
      topEscapeMesh,
      leftSeamGlowMesh,
      rightSeamGlowMesh,
      topSeamGlowMat,
      sideSeamGlowMat,
      innerMouthGlowMesh,
      innerMouthGlowMat,
      slotGlowMesh,
      slotGlowMat,
      lidUnderMesh,
      frontCanvas,
      frontTex,
      cards,
      phase: boxIndex * 1.57 + 0.4,
      inFrontScene: false,
      opacity: 1,
      lastAppliedOpacity: -1,
      topLeakCurrent: 0,
      topLeakScaleCurrent: 0.24,
      mouthGlowCurrent: 0,
      slotGlowCurrent: 0,
      lidTarget: 0,
      lidCurrent: 0,
      openAtMs: 0,
      hovered: false,
      focused: false,
      frontStateKey: '0|0',
      selectedTargetScale: cfg.centerScale * cfg.selectedZoomMultiplier,
      returningToRow: false,
    });
  });

  // Visible controls: outlined mono "← back" (top-right of stage) + prev/next arrows at stage edges (NO dots, NO Reset)
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'shelf-back-btn';
  backBtn.textContent = copy.backButtonLabel;
  backBtn.setAttribute('aria-label', copy.backButtonAriaLabel);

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

  // Visually hidden, focusable DOM control layer for full keyboard & screen-reader parity (S2.8)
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
      isFocusInStage = true;
      b.focused = true;
      updateBoxFrontVisual(b);
      if (state === 'shelf' && canFlow) {
        centerBoxInRow(i);
      }
    });
    btn.addEventListener('blur', () => {
      b.focused = false;
      updateBoxFrontVisual(b);
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (revealProgress < cfg.revealInteractiveThreshold) return;
      lastOpenerEl = btn;
      requestSelectBox(i);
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
      drawCardFace(card);
    });
    btn.addEventListener('blur', () => {
      card.tabFocused = false;
      drawCardFace(card);
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (revealProgress < cfg.revealInteractiveThreshold) return;
      lastOpenerEl = btn;
      requestOpenCard(card);
    });
    a11yLayer.appendChild(btn);
    projectA11yBtns.set(card.project.id, btn);
  }

  const readingLinksWrap = document.createElement('div');
  readingLinksWrap.className = 'projects-3d-a11y__links';
  a11yLayer.appendChild(readingLinksWrap);

  stageEl.append(backCanvas, frontCanvas, backBtn, prevBtn, nextBtn, a11yLayer);

  // Explicit 7-state machine & single-slot queue (keeps ONLY the last request)
  let state: SceneState = 'shelf';
  let selectedIndex: number | null = null;
  let readingCard: CardRuntime | null = null;
  let gapClosedCard: CardRuntime | null = null;
  let boxYieldForReading = false;
  let queuedAction: QueuedAction = null;
  let lastOpenerEl: HTMLElement | null = null;

  // Flowing row runtime state
  const canFlow = boxes.length >= cfg.flowMinCategories;
  let loopLength = Math.max(boxes.length * cfg.flowMinSpacingWorld, 12);
  let rowSpacing = boxes.length > 0 ? loopLength / boxes.length : cfg.flowMinSpacingWorld;
  let visibleWidthAtBoxDepth = 14;
  let flowOffset = 0;
  let flowFactor = 1;
  let dragInertiaVel = 0;
  let nudgeRemaining = 0;
  let hoveredBoxIndex = -1;
  let isTouchingStage = false;
  let isFocusInStage = false;
  let flowResumeAtMs = 0;

  let revealProgress = 1;
  let isNearViewport = true;
  let wasSectionVisibleEnough = false;
  let isTabHidden = document.hidden;
  let isDestroyed = false;
  let frontCanvasWasCleared = false;
  let backCanvasDirty = true;
  let canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  // Scene-mode isolated controls (inactive in legacy scroll mode)
  let isSceneMode = false;
  let isSceneRunning = true;
  let isSceneInteractive = true;
  let activeCardReturnOverrideSec: number | null = null;
  type SceneMotionMode = 'normal' | 'empty' | 'entering' | 'exiting';
  let sceneMotionMode: SceneMotionMode = 'normal';

  // G3 entrance kinematics: rigid train spawning one-by-one from right fade zone & decelerating into exact rowSpacing
  let enterElapsedSec = 0;
  let enterDurationSec = CONFIG.scenes.projects.inDecelDurationSec;
  let enterTotalDistWorld = 0;
  let enterStartSpeedWorld = 0;
  let enterBaseSpeedWorld = 0;
  let enterRightSpawnX = 0;
  const enterEndX = new Float32Array(boxes.length);
  const enterSpawnedAtSec = new Float32Array(boxes.length).fill(-1);

  // G3 exit kinematics: accelerating left without wrapping until every box clears left edge (<= 1.4s)
  let exitElapsedSec = 0;
  let exitAccelDurSec: number = CONFIG.scenes.projects.outAccelDurationSec;
  let exitCapDurSec: number = CONFIG.scenes.projects.outAccelCapSec;
  let exitBaseSpeedWorld = 0;
  let exitEndSpeedWorld = 0;
  let exitLeftClearX = 0;
  const exitStartX = new Float32Array(boxes.length);
  const exitStartOpacity = new Float32Array(boxes.length).fill(1);
  let lastExitTraveledWorld = 0;

  // Dynamic responsive layout metrics
  let dynamicRowBaseY: number = cfg.rowBaseY;
  let dynamicReadScale = 1.35;
  let selectedReadingBoxX = 0;
  let selectedReadingBoxRotY = 0;
  let stageWidthPx = 1280;
  let lastLayoutW = 0;
  let lastLayoutH = 0;

  let stateTimerId: number | null = null;
  const activeFlights: ActiveFlight[] = [];

  // Reusable scratch objects (ZERO per-frame heap allocations in tickScene)
  const raycaster = new Raycaster();
  const pointerNdc = new Vector2();
  const ptrNorm = { x: 0, y: 0 };
  const tilt = { x: 0, y: 0 };
  let isPointerInsideCanvas = false;
  let isMouseInsideCanvas = false;

  const readPos = new Vector3(0, 0.2, 5.5);
  const readQuat = new Quaternion();
  const readRestQuat = new Quaternion();
  const slotRestQuat = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI);
  const tmpVec = new Vector3();
  const tmpVec2 = new Vector3();
  const tmpSlotPos = new Vector3();
  const tmpClearPos = new Vector3();
  const tmpOpenLightPos = new Vector3();
  const tmpVelOut = new Vector3();
  const tmpDipVec = new Vector3();
  const tmpQuat = new Quaternion();
  const tmpQuat2 = new Quaternion();
  const tmpFlipQuat = new Quaternion();
  const tmpTargetQuat = new Quaternion();
  const tmpEuler = new Euler();
  const dummyObj = new Object3D();
  const camDir = new Vector3();
  const scratchHitList: Object3D[] = [];
  const scratchIntersections: Intersection[] = [];
  let elapsedSec = 0;
  let lastHint = '';

  let downState: {
    x: number;
    lx: number;
    lastMs: number;
    pointerId: number;
    pointerType: string;
  } | null = null;
  let isDraggingRow = false;

  function clearStateTimer(): void {
    if (stateTimerId !== null) {
      window.clearTimeout(stateTimerId);
      stateTimerId = null;
    }
  }

  function wrapFlowOffset(val: number): number {
    if (!canFlow || loopLength <= 0) return 0;
    return ((val % loopLength) + loopLength) % loopLength;
  }

  function getBoxWrappedX(boxIndex: number): number {
    if (!canFlow) {
      return (boxIndex - (boxes.length - 1) * 0.5) * rowSpacing;
    }
    const raw = (((boxIndex * rowSpacing + flowOffset) % loopLength) + loopLength) % loopLength;
    return raw >= loopLength * 0.5 ? raw - loopLength : raw;
  }

  function centerBoxInRow(boxIndex: number): void {
    if (!canFlow) return;
    const x = getBoxWrappedX(boxIndex);
    nudgeRemaining = -x;
  }

  function moveBoxToFrontScene(box: BoxRuntime): void {
    if (box.inFrontScene) return;
    box.root.updateMatrixWorld(true);
    frontScene.attach(box.root);
    box.inFrontScene = true;
    frontCanvasWasCleared = false;
    backCanvasDirty = true;
  }

  function moveBoxToBackScene(box: BoxRuntime): void {
    if (!box.inFrontScene) return;
    box.root.updateMatrixWorld(true);
    backScene.attach(box.root);
    box.inFrontScene = false;
    backCanvasDirty = true;
  }

  function setBackCanvasBlurred(blurred: boolean): void {
    backCanvas.classList.toggle('projects-3d-canvas--blurred', blurred);
  }

  function updateBoxFrontVisual(box: BoxRuntime): void {
    const nextKey = `${box.hovered ? 1 : 0}|${box.focused ? 1 : 0}`;
    if (box.frontStateKey !== nextKey) {
      box.frontStateKey = nextKey;
      paintBoxFrontWall(box.frontCanvas, box.groupData.category.label, box.hovered, box.focused);
      box.frontTex.needsUpdate = true;
    }
    // Keep wireframe outline strictly for keyboard focus (never on mouse hover)
    box.focusOutline.visible = box.focused;
    if (box.focused) {
      box.focusOutlineMat.opacity = 0.86;
    }
    if (!box.inFrontScene) {
      backCanvasDirty = true;
    }
  }

  function syncReadingLinksA11y(): void {
    readingLinksWrap.replaceChildren();
    if (!readingCard || state !== 'reading') return;
    const card = readingCard;

    card.buttons.forEach((btnSpec, idx) => {
      const a = document.createElement('a');
      a.className = 'sr-only projects-3d-a11y__link';
      a.href = btnSpec.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `${card.project.title} — ${btnSpec.label}`;
      a.addEventListener('focus', () => {
        card.focusedBtn = idx;
        drawCardFace(card);
      });
      a.addEventListener('blur', () => {
        if (card.focusedBtn === idx) {
          card.focusedBtn = -1;
          drawCardFace(card);
        }
      });
      readingLinksWrap.appendChild(a);
    });
  }

  function syncControlsAndA11y(): void {
    const interactive =
      revealProgress >= cfg.revealInteractiveThreshold &&
      (!isSceneMode || (isSceneInteractive && sceneMotionMode === 'normal'));
    const showArrows =
      canFlow &&
      (state === 'shelf' || state === 'deselecting') &&
      selectedIndex === null &&
      (!isSceneMode || sceneMotionMode === 'normal');
    const showBack =
      state !== 'shelf' &&
      (selectedIndex !== null || readingCard !== null) &&
      (!isSceneMode || isSceneInteractive);

    backBtn.classList.toggle('shelf-back-btn--visible', showBack);
    backBtn.disabled = !showBack;
    backBtn.tabIndex = showBack ? 0 : -1;
    backBtn.setAttribute('aria-hidden', showBack ? 'false' : 'true');

    prevBtn.classList.toggle('carousel-arrow--hidden', !showArrows);
    nextBtn.classList.toggle('carousel-arrow--hidden', !showArrows);
    prevBtn.disabled = !showArrows || !interactive;
    nextBtn.disabled = !showArrows || !interactive;
    prevBtn.tabIndex = showArrows ? 0 : -1;
    nextBtn.tabIndex = showArrows ? 0 : -1;

    boxA11yBtns.forEach((btn, i) => {
      const isSelected = selectedIndex === i && state !== 'shelf';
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
        (state === 'selected' || state === 'reading' || state === 'opening' || state === 'returning');
      const isActiveReading = readingCard === card;
      btn.disabled = !inSelectedBox || (card.location !== 'box' && !isActiveReading);
      btn.tabIndex = !btn.disabled ? 0 : -1;
      if (isActiveReading) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    syncReadingLinksA11y();

    let hintText: string;
    if (state === 'opening' || state === 'reading') {
      hintText = copy.cardOpenHint;
    } else if (selectedIndex !== null && state !== 'shelf' && state !== 'deselecting') {
      hintText = copy.selectedHint;
    } else {
      hintText = copy.shelfHint;
    }
    if (hintText !== lastHint) {
      lastHint = hintText;
      callbacks.onHintChange(hintText);
    }

    stageEl.dataset.sceneState = state;
    stageEl.dataset.selectedBox = selectedIndex === null ? '' : String(selectedIndex);
    stageEl.dataset.readingId = readingCard?.project.id ?? '';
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

    lastLayoutW = w;
    lastLayoutH = h;
    stageWidthPx = w;
    backRenderer.setSize(w, h, false);
    frontRenderer.setSize(w, h, false);
    backCanvasDirty = true;

    const aspect = w / h;
    camera.aspect = aspect;

    const narrowFactor = aspect < 1.55 ? lerp(1, 1.55 / Math.max(0.62, aspect), 0.62) : 1;
    const camZ = cfg.camPosZ * narrowFactor;
    const halfFovRad = (cfg.fovDeg * Math.PI) / 360;
    const tanHalfFov = Math.tan(halfFovRad);

    // Vertically center the row in the free band below heading/hint and above "More on GitHub →"
    const headerEl = stageEl.parentElement?.querySelector<HTMLElement>('.projects__header--3d');
    const stageRect = stageEl.getBoundingClientRect();
    let freeTopPx = 92;
    if (headerEl && stageRect.height > 0) {
      const hr = headerEl.getBoundingClientRect();
      if (hr.height > 0) {
        freeTopPx = clamp(hr.bottom - stageRect.top + 16, 72, h * 0.28);
      }
    }
    const freeBottomPx = Math.max(freeTopPx + 240, h - 76);
    const freeCenterPx = (freeTopPx + freeBottomPx) * 0.52;
    const targetBoxNdcY = 1 - (2 * freeCenterPx) / h;

    dynamicRowBaseY = cfg.rowBaseY;
    const distToRow = Math.hypot(camZ, cfg.camHeightAboveBoxes);
    const halfVisH = distToRow * tanHalfFov;
    const lookY = dynamicRowBaseY - targetBoxNdcY * halfVisH;
    const camY = lookY + cfg.camHeightAboveBoxes * (0.92 + 0.08 * narrowFactor);

    camera.position.set(0, camY, camZ);
    camera.lookAt(0, lookY, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    // Visible world width at box depth (z = 0) and seamless loop length L = max(N*2.75, visibleWidth*1.1)
    const camToBoxDist = camera.position.distanceTo(tmpVec.set(0, dynamicRowBaseY, 0));
    visibleWidthAtBoxDepth = 2 * camToBoxDist * tanHalfFov * aspect;
    if (canFlow) {
      loopLength = Math.max(
        boxes.length * cfg.flowMinSpacingWorld,
        visibleWidthAtBoxDepth * cfg.flowLoopVisibleMultiplier,
      );
      rowSpacing = loopLength / boxes.length;
      flowOffset = wrapFlowOffset(flowOffset);
    } else {
      rowSpacing = cfg.flowMinSpacingWorld;
      loopLength = boxes.length * rowSpacing;
      flowOffset = 0;
    }

    // Align prev/next edge arrows vertically with the projected box visual center
    const visualCenterY = tmpVec.set(0, dynamicRowBaseY + 0.06, 0).project(camera).y;
    const arrowTopPx = clamp(
      Math.round((-visualCenterY * 0.5 + 0.5) * h),
      freeTopPx + 44,
      freeBottomPx - 44,
    );
    prevBtn.style.top = `${arrowTopPx}px`;
    nextBtn.style.top = `${arrowTopPx}px`;

    // Reading card pose: positioned cleanly beside the open box on desktop/laptop so remaining folders stay clickable
    camera.getWorldDirection(camDir);
    const readDist = cfg.readDistanceFromCam * narrowFactor;
    readPos.copy(camera.position).addScaledVector(camDir, readDist);

    const readBandCenterPx = (freeTopPx + (h - 68)) * 0.5;
    const readTargetNdcY = 1 - (2 * readBandCenterPx) / h;
    const readVisH = 2 * readDist * tanHalfFov;
    const readVisW = readVisH * aspect;

    let targetCardPxW = clamp(w * cfg.readTargetWidthRatio, cfg.readMinWidthPx, cfg.readMaxWidthPx);
    const canSideBySide = aspect >= 1.15 && w >= 900;

    if (canSideBySide) {
      const boxDist = Math.hypot(
        camera.position.z - cfg.selectedReadingZ,
        camera.position.y - (dynamicRowBaseY + cfg.selectedReadingYOffset),
      );
      const boxVisW = 2 * boxDist * tanHalfFov * aspect;
      const boxWorldW = BW * cfg.centerScale * cfg.selectedZoomMultiplier * 0.96;
      const boxPxW = (boxWorldW / Math.max(0.1, boxVisW)) * w;
      const gapPx = clamp(w * 0.045, 36, 76);
      const maxCardForSide = Math.max(320, w * 0.88 - boxPxW - gapPx);
      targetCardPxW = Math.min(targetCardPxW, maxCardForSide);

      const totalPx = boxPxW + gapPx + targetCardPxW;
      const leftEdgePx = (w - totalPx) * 0.5;
      const boxCenterPx = leftEdgePx + boxPxW * 0.5;
      const cardCenterPx = leftEdgePx + boxPxW + gapPx + targetCardPxW * 0.5;
      const boxNdcX = (boxCenterPx / w) * 2 - 1;
      const cardNdcX = (cardCenterPx / w) * 2 - 1;

      selectedReadingBoxX = unprojectToZPlane(boxNdcX, 0, cfg.selectedReadingZ, tmpVec).x;
      selectedReadingBoxRotY = cfg.selectedReadingRotY;
      const cardPlanePos = unprojectToZPlane(cardNdcX, readTargetNdcY, readPos.z, tmpVec);
      readPos.x = cardPlanePos.x;
      readPos.y = cardPlanePos.y;
    } else {
      selectedReadingBoxX = 0;
      selectedReadingBoxRotY = 0;
      const readPlaneCenter = unprojectToZPlane(0, readTargetNdcY, readPos.z, tmpVec);
      readPos.x = 0;
      readPos.y = readPlaneCenter.y;
    }

    dummyObj.position.copy(readPos);
    dummyObj.lookAt(camera.position);
    readQuat.copy(dummyObj.quaternion);
    readRestQuat
      .copy(readQuat)
      .multiply(tmpQuat2.setFromEuler(tmpEuler.set(cfg.readRestPitchRad, cfg.readRestYawRad, 0)));

    const desiredCardWorldW = (targetCardPxW / w) * readVisW;
    const scaleByW = desiredCardWorldW / CW;
    const scaleByH = (readVisH * cfg.readMaxHeightRatio) / CH;
    dynamicReadScale = Math.min(scaleByW, scaleByH);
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

  function getBoxSlotWorldTransform(
    box: BoxRuntime,
    folderIndex: number,
    outSlotPos: Vector3,
    outClearPos: Vector3,
    outSlotNoFlipQuat: Quaternion,
    outVelOut: Vector3,
  ): number {
    box.root.updateMatrixWorld(true);
    const slotLocal = computeSlotLocalPos(folderIndex, box.cards.length, true, 0, tmpVec);
    outSlotPos.copy(slotLocal).applyMatrix4(box.root.matrixWorld);

    // Clear height strictly clears BOTH the box walls AND every folder standing in front of folderIndex
    const frontObstacleTopY =
      folderIndex === 0
        ? BH * 0.5
        : BH * 0.5 + cfg.folderFrontPeek + (folderIndex - 1) * cfg.folderStepY;
    const clearLocalY = frontObstacleTopY + CH * 0.5 + 0.18;

    outClearPos
      .set(slotLocal.x, clearLocalY, slotLocal.z)
      .applyMatrix4(box.root.matrixWorld);

    // Unflipped world orientation of the slot (local +Y = box up, local +Z = box front)
    box.root.getWorldQuaternion(outSlotNoFlipQuat);

    // C1-matched exit velocity vector along the rail axis entering the Cubic Hermite glide
    const tLift = cfg.openPhase1End;
    const velScale = (4 / 3) * ((1 - tLift) / Math.max(0.05, tLift)) * 0.64;
    outVelOut.copy(outClearPos).sub(outSlotPos).multiplyScalar(velScale);

    return box.root.scale.x;
  }

  /**
   * Shared C1-continuous, mathematically collision-free 3D card flight evaluator:
   * - t in [0, tLift]: strictly straight-up/down on the box slot rail (localZ constant, back-facing,
   *   zero rotation) so the card NEVER intersects box walls, open lid, or neighboring folders.
   * - t in [tLift, 1]: C1-matched Cubic Hermite glide forward into clear open air in front of the box,
   *   executing a smooth 180deg Y-flip (back -> front on open, front -> back on return) with >= 0.7
   *   world units of clearance in front of the entire box at 90deg mid-flip.
   */
  function applyCardFlightPose(
    card: CardRuntime,
    t: number,
    pSlot: Vector3,
    pClear: Vector3,
    vOut: Vector3,
    pEnd: Vector3,
    qSlotNoFlip: Quaternion,
    qEndAligned: Quaternion,
    sSlot: number,
    sEnd: number,
  ): void {
    const tLift = cfg.openPhase1End;
    if (t <= tLift) {
      const u = clamp(t / Math.max(0.01, tLift), 0, 1);
      const e = railExtractEase(u);
      card.root.position.lerpVectors(pSlot, pClear, e);
      // Strictly back-facing & parallel to slot walls (zero clipping)
      card.root.quaternion.copy(qSlotNoFlip).multiply(slotRestQuat);
      card.root.scale.setScalar(sSlot);
      return;
    }

    const u = clamp((t - tLift) / Math.max(0.01, 1 - tLift), 0, 1);
    evalCubicHermite(pClear, vOut, pEnd, u, card.root.position);

    // Base pitch/yaw aligns smoothly from box angle to reading face angle
    const rotU = easeOutCubic(u);
    tmpQuat2.copy(qSlotNoFlip).slerp(qEndAligned, rotU);

    // 180deg Y-flip occurs strictly in open air in front of the box (u in [0.18 .. 0.96])
    const flipEased = easeInOutCubic(smoothstep01((u - 0.18) / 0.78));
    tmpFlipQuat.setFromAxisAngle(Y_AXIS, Math.PI * (1 - flipEased));
    card.root.quaternion.copy(tmpQuat2).multiply(tmpFlipQuat);
    card.root.scale.setScalar(lerp(sSlot, sEnd, rotU));
  }

  function drainQueuedAction(): void {
    const next = queuedAction;
    queuedAction = null;
    if (!next) return;

    if (next.type === 'select-box') {
      if (state === 'shelf') {
        beginSelectBox(next.index);
      } else if (state === 'selected') {
        if (selectedIndex === next.index) return;
        queuedAction = next;
        beginDeselectBox(false);
      } else if (state === 'reading') {
        queuedAction = { type: 'switch-box', index: next.index };
        beginReturnCard(false);
      }
    } else if (next.type === 'switch-box') {
      if (state === 'reading') {
        queuedAction = next;
        beginReturnCard(false);
      } else if (state === 'selected') {
        if (selectedIndex === next.index) return;
        queuedAction = { type: 'select-box', index: next.index };
        beginDeselectBox(false);
      } else if (state === 'shelf') {
        beginSelectBox(next.index);
      }
    } else if (next.type === 'open-card') {
      if (state === 'selected' && selectedIndex === next.card.homeBoxIndex) {
        beginOpenCard(next.card);
      } else if (state === 'reading') {
        if (readingCard === next.card) return;
        queuedAction = next;
        beginReturnCard(false);
      }
    } else if (next.type === 'return-card') {
      if (state === 'reading') {
        beginReturnCard(next.restoreFocus);
      }
    } else if (next.type === 'deselect-box') {
      if (state === 'reading') {
        queuedAction = next;
        beginReturnCard(false);
      } else if (state === 'selected') {
        beginDeselectBox(next.restoreFocus);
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
    state = 'selecting';
    boxYieldForReading = false;
    nudgeRemaining = 0;
    dragInertiaVel = 0;
    setHoveredBoxIndex(-1);
    box.returningToRow = false;
    // Zoom ~1.15x of current scale, clamped so side boxes still arrive handsome & readable
    box.selectedTargetScale = clamp(
      box.root.scale.x * cfg.selectedZoomMultiplier,
      cfg.centerScale * 1.06,
      cfg.centerScale * cfg.selectedZoomMultiplier,
    );
    updateBoxFrontVisual(box);
    box.openAtMs = performance.now() + 260;

    moveBoxToFrontScene(box);
    setBackCanvasBlurred(true);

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
      }, 210);
    }, Math.round(cfg.lidOpenDurationSec * 680));
  }

  function beginOpenCard(card: CardRuntime): void {
    if (card.busy || selectedIndex !== card.homeBoxIndex) return;
    const homeBox = boxes[card.homeBoxIndex];
    if (!homeBox) return;

    const shouldMoveFocus =
      document.activeElement !== null && stageEl.contains(document.activeElement);
    clearStateTimer();

    card.tabHovered = false;
    card.tabFocused = false;
    card.hoveredBtn = -1;
    card.focusedBtn = -1;
    card.location = 'reading';
    card.root.visible = true;
    drawCardFace(card, true);

    readingCard = card;
    gapClosedCard = null;
    // Keep box steady where it currently is (center on first open, left on direct folder switch) until card clears rim
    state = 'opening';
    syncControlsAndA11y();
    if (shouldMoveFocus) {
      backBtn.focus({ preventScroll: true });
    }
    callbacks.announce(`${card.project.title} ${copy.openedAnnouncementSuffix}`);

    // Snapshot world slot pose BEFORE attaching to frontScene (preserves persistent object identity)
    const pSlot = new Vector3();
    const pClear = new Vector3();
    const vOut = new Vector3();
    const qSlotNoFlip = new Quaternion();
    getBoxSlotWorldTransform(
      homeBox,
      card.homeFolderIndex,
      pSlot,
      pClear,
      qSlotNoFlip,
      vOut,
    );

    frontScene.attach(card.root);
    const p0 = card.root.position.clone();
    const s0 = card.root.scale.x;
    const qReadAligned = alignQuaternionShortestPath(qSlotNoFlip, readRestQuat, new Quaternion());

    tilt.x = 0;
    tilt.y = 0;

    startFlight(
      card,
      cfg.openDurationSec,
      (t) => {
        // Keep box rock-steady while card extracts strictly along its vertical rail, then gently yield
        if (t >= cfg.openPhase1End && !boxYieldForReading) {
          boxYieldForReading = true;
        }
        if (t >= cfg.openGapCloseStart && gapClosedCard !== card) {
          gapClosedCard = card;
        }

        applyCardFlightPose(
          card,
          t,
          p0,
          pClear,
          vOut,
          readPos,
          qSlotNoFlip,
          qReadAligned,
          s0,
          dynamicReadScale,
        );
      },
      () => {
        if (state !== 'opening' || readingCard !== card) return;
        card.root.position.copy(readPos);
        card.root.quaternion.copy(readRestQuat);
        card.root.scale.setScalar(dynamicReadScale);
        boxYieldForReading = true;
        gapClosedCard = card;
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

  /**
   * Exact mathematical reverse of the collision-free exit path:
   * - Other folders immediately re-open the gap & box lifts to receive at start of return.
   * - Card glides backward in open air while flipping 180deg back to its archival back-face,
   *   completes the turn cleanly before reaching pClear above the rim, then drops strictly straight
   *   down along its vertical slot rail with zero clipping, finishing with a ~120ms tactile settle.
   */
  function beginReturnCard(restoreFocus: boolean): void {
    const card = readingCard;
    if (!card) {
      boxYieldForReading = false;
      state = selectedIndex !== null ? 'selected' : 'shelf';
      syncControlsAndA11y();
      return;
    }

    const homeBox = boxes[card.homeBoxIndex];
    if (!homeBox) return;

    clearStateTimer();
    card.hoveredBtn = -1;
    card.focusedBtn = -1;
    card.tabHovered = false;
    card.tabFocused = false;
    // Immediately re-open folder gap; keep box on left when switching directly to another folder in the same box
    gapClosedCard = null;
    const isDirectFolderSwitch =
      queuedAction?.type === 'open-card' && queuedAction.card.homeBoxIndex === card.homeBoxIndex;
    boxYieldForReading = isDirectFolderSwitch;
    state = 'returning';
    drawCardFace(card, true);
    syncControlsAndA11y();

    frontScene.attach(card.root);
    const pStart = card.root.position.clone();
    const qStart = card.root.quaternion.clone();
    const sStart = card.root.scale.x;

    const effectiveReturnDur = activeCardReturnOverrideSec ?? cfg.returnDurationSec;
    activeCardReturnOverrideSec = null;
    const settleFrac = clamp(cfg.returnSettleSec / effectiveReturnDur, 0.12, 0.2);
    const travelFrac = 1 - settleFrac;

    startFlight(
      card,
      effectiveReturnDur,
      (t) => {
        const sSlot = getBoxSlotWorldTransform(
          homeBox,
          card.homeFolderIndex,
          tmpSlotPos,
          tmpClearPos,
          tmpQuat,
          tmpVelOut,
        );
        alignQuaternionShortestPath(tmpQuat, qStart, tmpTargetQuat);

        if (t <= travelFrac) {
          const tRev = 1 - t / Math.max(0.01, travelFrac);
          applyCardFlightPose(
            card,
            tRev,
            tmpSlotPos,
            tmpClearPos,
            tmpVelOut,
            pStart,
            tmpQuat,
            tmpTargetQuat,
            sSlot,
            sStart,
          );
        } else {
          // Final ~120ms tiny physical settle (<= 0.03 units along box local -Y)
          const u = (t - travelFrac) / Math.max(0.01, settleFrac);
          const dip = Math.sin(u * Math.PI) * (1 - u) * cfg.returnSettleDip;
          tmpDipVec.set(0, -dip, 0).applyQuaternion(tmpQuat);
          card.root.position.copy(tmpSlotPos).add(tmpDipVec);
          card.root.quaternion.copy(tmpQuat).multiply(slotRestQuat);
          card.root.scale.setScalar(sSlot);
        }
      },
      () => {
        // Card lands back inside its box group, back-facing & indistinguishable from its neighbours
        const slotLocal = computeSlotLocalPos(
          card.homeFolderIndex,
          homeBox.cards.length,
          true,
          0,
          tmpSlotPos,
        );
        homeBox.root.attach(card.root);
        card.root.position.copy(slotLocal);
        card.root.quaternion.copy(slotRestQuat);
        card.root.scale.setScalar(1);
        card.location = 'box';
        readingCard = null;
        gapClosedCard = null;
        const willOpenAnotherInBox =
          queuedAction?.type === 'open-card' && queuedAction.card.homeBoxIndex === card.homeBoxIndex;
        boxYieldForReading = willOpenAnotherInBox;
        drawCardFace(card, true);

        callbacks.announce(`${card.project.title} ${copy.returnedAnnouncementSuffix}`);
        state = 'selected';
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
    // Safety invariant: card MUST be back in its folder before deselecting
    if (readingCard !== null) {
      queuedAction = { type: 'deselect-box', restoreFocus };
      if (state === 'reading') {
        beginReturnCard(false);
      }
      return;
    }

    if (selectedIndex === null) {
      state = 'shelf';
      setBackCanvasBlurred(false);
      syncControlsAndA11y();
      return;
    }

    const closingIndex = selectedIndex;
    const box = boxes[closingIndex];
    clearStateTimer();
    boxYieldForReading = false;
    state = 'deselecting';
    setBackCanvasBlurred(false);
    syncControlsAndA11y();
    callbacks.announce(copy.backToBoxesAnnouncement);

    if (box) {
      box.openAtMs = Number.POSITIVE_INFINITY;
      box.returningToRow = true;

      stateTimerId = window.setTimeout(() => {
        if (state !== 'deselecting') return;
        box.lidTarget = 0;
        stateTimerId = window.setTimeout(() => {
          if (state !== 'deselecting') return;
          stateTimerId = null;

          // Ensure every card is cleanly hidden inside its closed home box
          for (const c of box.cards) {
            if (c.root.parent !== box.root) {
              box.root.attach(c.root);
            }
            const restSlot = computeSlotLocalPos(
              c.homeFolderIndex,
              box.cards.length,
              false,
              0,
              tmpSlotPos,
            );
            c.root.position.copy(restSlot);
            c.root.quaternion.copy(slotRestQuat);
            c.root.scale.setScalar(1);
            c.location = 'box';
            c.root.visible = false;
          }

          // Snap box into its row slot and move back to backScene
          const rowX = getBoxWrappedX(box.index);
          const d = rowSpacing > 0 ? rowX / rowSpacing : 0;
          const absD = Math.abs(d);
          const falloff = clamp(absD / 1.5, 0, 1);
          box.root.position.set(
            rowX,
            dynamicRowBaseY + Math.sin(elapsedSec * 0.72 + box.phase) * cfg.idleBobAmp,
            -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep,
          );
          box.root.rotation.set(
            0.08 + Math.sin(elapsedSec * 0.58 + box.phase) * 0.015,
            clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp),
            0,
          );
          box.root.scale.setScalar(lerp(cfg.centerScale, cfg.sideScaleMin, falloff));
          box.returningToRow = false;

          moveBoxToBackScene(box);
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
      const firstCard = box?.cards[0];
      if (firstCard) {
        projectA11yBtns.get(firstCard.project.id)?.focus({ preventScroll: true });
        return;
      }
      backBtn.focus({ preventScroll: true });
      return;
    }
    boxA11yBtns[0]?.focus({ preventScroll: true });
  }

  function requestSelectBox(index: number): void {
    if (index < 0 || index >= boxes.length) return;
    if (revealProgress < cfg.revealInteractiveThreshold) return;

    if (state === 'shelf') {
      beginSelectBox(index);
    } else if (state === 'selected') {
      if (selectedIndex === index) return;
      queuedAction = { type: 'select-box', index };
      beginDeselectBox(false);
    } else if (state === 'reading') {
      if (selectedIndex === index) return;
      queuedAction = { type: 'switch-box', index };
      beginReturnCard(false);
    } else if (state === 'selecting' || state === 'opening' || state === 'returning') {
      if (selectedIndex === index) return;
      queuedAction = { type: 'switch-box', index };
    } else if (state === 'deselecting') {
      queuedAction = { type: 'select-box', index };
    }
  }

  function requestOpenCard(card: CardRuntime): void {
    if (revealProgress < cfg.revealInteractiveThreshold) return;

    if (state === 'selected') {
      if (card.homeBoxIndex === selectedIndex && card.location === 'box') {
        beginOpenCard(card);
      }
    } else if (state === 'reading') {
      if (readingCard === card) return;
      if (card.homeBoxIndex === selectedIndex) {
        queuedAction = { type: 'open-card', card };
        beginReturnCard(false);
      }
    } else if (state === 'selecting' || state === 'opening' || state === 'returning') {
      if (card.homeBoxIndex === selectedIndex) {
        queuedAction = { type: 'open-card', card };
      }
    }
  }

  function requestStepBack(restoreFocus: boolean): void {
    if (state === 'shelf') return;

    if (state === 'reading') {
      queuedAction = null;
      beginReturnCard(restoreFocus);
    } else if (state === 'opening') {
      queuedAction = { type: 'return-card', restoreFocus };
    } else if (state === 'returning') {
      // Pressing back again while returning queues deselect after card lands
      queuedAction = { type: 'deselect-box', restoreFocus };
    } else if (state === 'selected') {
      queuedAction = null;
      beginDeselectBox(restoreFocus);
    } else if (state === 'selecting') {
      queuedAction = { type: 'deselect-box', restoreFocus };
    } else if (state === 'deselecting') {
      queuedAction = null;
    }
  }

  /**
   * S2.6: Leaving the section (< ~35% visible):
   * Return card if open -> deselect box (folders lower, lid closes, rejoins row) -> resume flow.
   */
  function requestLeaveRestore(): void {
    if (state === 'shelf' || state === 'deselecting') return;

    clearHoverStates();
    if (state === 'reading') {
      queuedAction = { type: 'deselect-box', restoreFocus: false };
      beginReturnCard(false);
    } else if (state === 'opening' || state === 'returning' || state === 'selecting') {
      queuedAction = { type: 'deselect-box', restoreFocus: false };
    } else if (state === 'selected') {
      queuedAction = null;
      beginDeselectBox(false);
    }
  }

  // Raycast picking (uses frontCanvas bounds; shared camera works on BOTH frontScene and backScene!)
  function raycastList(clientX: number, clientY: number, objects: Object3D[]) {
    if (objects.length === 0) return null;
    const r = frontCanvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    pointerNdc.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointerNdc, camera);
    scratchIntersections.length = 0;
    const hits = raycaster.intersectObjects(objects, false, scratchIntersections);
    return hits[0] ?? null;
  }

  function raycastBoxesFromCurrentNdc(): number {
    if (allBoxHitMeshes.length === 0) return -1;
    backScene.updateMatrixWorld(true);
    pointerNdc.set(ptrNorm.x, -ptrNorm.y);
    raycaster.setFromCamera(pointerNdc, camera);
    scratchIntersections.length = 0;
    const hits = raycaster.intersectObjects(allBoxHitMeshes, false, scratchIntersections);
    const first = hits[0];
    if (first && typeof first.object.userData.boxIndex === 'number') {
      return first.object.userData.boxIndex as number;
    }
    return -1;
  }

  function setHoveredBoxIndex(nextIndex: number): void {
    if (hoveredBoxIndex === nextIndex) return;
    const wasHoveringBox = hoveredBoxIndex !== -1;
    hoveredBoxIndex = nextIndex;
    if (wasHoveringBox && nextIndex === -1 && state === 'shelf') {
      flowResumeAtMs = performance.now() + cfg.flowHoverResumeDelayMs;
    }
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      const nextHov = b.index === nextIndex;
      if (b.hovered !== nextHov) {
        b.hovered = nextHov;
        updateBoxFrontVisual(b);
      }
    }
  }

  function getCardButtonHitIndex(
    card: CardRuntime,
    hit: ReturnType<typeof raycastList>,
  ): number {
    if (!hit || hit.object !== card.faceMesh || !hit.uv) return -1;
    const cx = hit.uv.x * cfg.cardLogicalW;
    const cy = (1 - hit.uv.y) * cfg.cardLogicalH;
    for (let i = 0; i < card.buttons.length; i++) {
      const b = card.buttons[i];
      if (b && cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        return i;
      }
    }
    return -1;
  }

  type HitResult =
    | { readonly type: 'reading'; readonly card: CardRuntime; readonly btnIdx: number }
    | { readonly type: 'folder'; readonly card: CardRuntime }
    | { readonly type: 'box'; readonly boxIndex: number }
    | { readonly type: 'bg' };

  function hitTest(clientX: number, clientY: number): HitResult {
    // 1. Reading card (front scene)
    if (readingCard && state === 'reading') {
      const bodyHit = raycastList(clientX, clientY, readingCard.hitMeshes);
      if (bodyHit) {
        const btnIdx = getCardButtonHitIndex(readingCard, bodyHit);
        return { type: 'reading', card: readingCard, btnIdx };
      }
    }

    // 2. Folders inside selected box (front scene)
    if (
      selectedIndex !== null &&
      (state === 'selected' || state === 'reading' || state === 'opening' || state === 'returning')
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

    // 3. Boxes (only selectable on the shelf; once a box is selected or a card is open,
    // clicking anywhere outside the active card/folders — including on blurred background boxes —
    // counts as background and steps back without switching to another box.)
    if (state === 'shelf') {
      backScene.updateMatrixWorld(true);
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
      if (prevBtn !== -1) drawCardFace(readingCard);
    }
    for (const c of allCards) {
      if (c.tabHovered) {
        c.tabHovered = false;
        drawCardFace(c);
      }
    }
    setHoveredBoxIndex(-1);
    frontCanvas.style.cursor = 'default';
  }

  const handleStageFocusIn = (): void => {
    isFocusInStage = true;
  };

  const handleStageFocusOut = (ev: FocusEvent): void => {
    const next = ev.relatedTarget as Node | null;
    if (!next || !stageEl.contains(next)) {
      isFocusInStage = false;
    }
  };

  stageEl.addEventListener('focusin', handleStageFocusIn);
  stageEl.addEventListener('focusout', handleStageFocusOut);

  // Pointer & drag interaction on frontCanvas ONLY (S2.4: pointer events only on front canvas)
  const handlePointerDown = (ev: PointerEvent): void => {
    if (isSceneMode && !isSceneInteractive) return;
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    if (revealProgress < cfg.revealInteractiveThreshold) return;

    if (ev.pointerType !== 'mouse') {
      isTouchingStage = true;
    }

    downState = {
      x: ev.clientX,
      lx: ev.clientX,
      lastMs: performance.now(),
      pointerId: ev.pointerId,
      pointerType: ev.pointerType,
    };
    isDraggingRow = false;
    dragInertiaVel = 0;
    try {
      frontCanvas.setPointerCapture(ev.pointerId);
    } catch {
      // ignore synthetic events
    }
  };

  const handlePointerMove = (ev: PointerEvent): void => {
    if (isSceneMode && !isSceneInteractive) return;
    const r = frontCanvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      ptrNorm.x = clamp(((ev.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      ptrNorm.y = clamp(((ev.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      isPointerInsideCanvas = true;
      isMouseInsideCanvas = ev.pointerType === 'mouse';
    }

    if (
      downState &&
      downState.pointerId === ev.pointerId &&
      state === 'shelf' &&
      selectedIndex === null &&
      canFlow
    ) {
      const totalDx = ev.clientX - downState.x;
      if (!isDraggingRow && Math.abs(totalDx) >= cfg.flowDragThresholdPx) {
        isDraggingRow = true;
        nudgeRemaining = 0;
        clearHoverStates();
        frontCanvas.style.cursor = 'grabbing';
      }
      if (isDraggingRow) {
        const nowMs = performance.now();
        const dxPx = ev.clientX - downState.lx;
        const dtSec = Math.max(0.004, (nowMs - downState.lastMs) * 0.001);
        const worldPerPx = visibleWidthAtBoxDepth / Math.max(1, stageWidthPx);
        const deltaWorld = dxPx * worldPerPx;
        flowOffset = wrapFlowOffset(flowOffset + deltaWorld);
        const instVel = clamp(
          deltaWorld / dtSec,
          -cfg.flowMaxInertiaWorldPerSec,
          cfg.flowMaxInertiaWorldPerSec,
        );
        dragInertiaVel = dragInertiaVel * 0.45 + instVel * 0.55;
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
        drawCardFace(readingCard);
      }
    }

    const hoveredFolder = hit.type === 'folder' ? hit.card : null;
    for (const c of allCards) {
      const nextHov = c === hoveredFolder;
      if (c.tabHovered !== nextHov) {
        c.tabHovered = nextHov;
        drawCardFace(c);
      }
    }

    setHoveredBoxIndex(state === 'shelf' && hit.type === 'box' ? hit.boxIndex : -1);

    if (hit.type === 'reading') {
      frontCanvas.style.cursor = hit.btnIdx >= 0 ? 'pointer' : 'default';
    } else if (hit.type === 'folder' || hit.type === 'box') {
      frontCanvas.style.cursor = 'pointer';
    } else {
      frontCanvas.style.cursor = 'default';
    }
  };

  const handlePointerUp = (ev: PointerEvent): void => {
    if (!downState || downState.pointerId !== ev.pointerId) return;
    const wasDrag = isDraggingRow;
    const staleMs = performance.now() - downState.lastMs;
    const wasTouch = downState.pointerType !== 'mouse';
    downState = null;
    isDraggingRow = false;

    if (wasTouch) {
      isTouchingStage = false;
      flowResumeAtMs = performance.now() + cfg.flowTouchResumeDelayMs;
    }

    try {
      if (frontCanvas.hasPointerCapture(ev.pointerId)) {
        frontCanvas.releasePointerCapture(ev.pointerId);
      }
    } catch {
      // ignore
    }

    if (wasDrag) {
      frontCanvas.style.cursor = 'default';
      if (staleMs >= 95) {
        dragInertiaVel = 0;
      }
      return;
    }

    if (revealProgress < cfg.revealInteractiveThreshold) return;

    const hit = hitTest(ev.clientX, ev.clientY);
    if (hit.type === 'reading') {
      if (hit.btnIdx >= 0) {
        const btn = hit.card.buttons[hit.btnIdx];
        if (btn) {
          window.open(btn.url, '_blank', 'noopener,noreferrer');
        }
      }
      return;
    }

    if (hit.type === 'folder') {
      lastOpenerEl = projectA11yBtns.get(hit.card.project.id) ?? null;
      requestOpenCard(hit.card);
      return;
    }

    if (hit.type === 'box') {
      lastOpenerEl = boxA11yBtns[hit.boxIndex] ?? null;
      requestSelectBox(hit.boxIndex);
      return;
    }

    if (hit.type === 'bg') {
      requestStepBack(false);
    }
  };

  const handlePointerLeave = (): void => {
    isPointerInsideCanvas = false;
    isMouseInsideCanvas = false;
    ptrNorm.x = 0;
    ptrNorm.y = 0;
    clearHoverStates();
  };

  frontCanvas.addEventListener('pointerdown', handlePointerDown);
  frontCanvas.addEventListener('pointermove', handlePointerMove);
  frontCanvas.addEventListener('pointerup', handlePointerUp);
  frontCanvas.addEventListener('pointercancel', handlePointerUp);
  frontCanvas.addEventListener('pointerleave', handlePointerLeave);

  function nudgeRow(direction: -1 | 1): void {
    if (!canFlow || state !== 'shelf' || revealProgress < cfg.revealInteractiveThreshold) return;
    // direction = -1 (prev: shift boxes right -> +spacing), +1 (next: shift boxes left -> -spacing)
    nudgeRemaining += direction === -1 ? rowSpacing : -rowSpacing;
  }

  const handleBackClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    requestStepBack(true);
  };
  const handlePrevClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    nudgeRow(-1);
  };
  const handleNextClick = (ev: MouseEvent): void => {
    ev.stopPropagation();
    nudgeRow(1);
  };

  backBtn.addEventListener('click', handleBackClick);
  prevBtn.addEventListener('click', handlePrevClick);
  nextBtn.addEventListener('click', handleNextClick);

  const handleKeyDown = (ev: KeyboardEvent): void => {
    if (document.documentElement.classList.contains('is-modal-open')) return;
    if (isSceneMode && !isSceneInteractive) return;
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if ((!isSceneMode && !isNearViewport) || revealProgress < cfg.revealInteractiveThreshold) return;

    if (ev.key === 'Escape') {
      if (state !== 'shelf' && state !== 'deselecting') {
        ev.preventDefault();
        requestStepBack(true);
      }
      return;
    }

    const focusInStage = target !== null && stageEl.contains(target);

    if (state === 'shelf' && selectedIndex === null && canFlow) {
      if (ev.key === 'ArrowLeft') {
        if (focusInStage || isNearViewport) {
          ev.preventDefault();
          nudgeRow(-1);
        }
      } else if (ev.key === 'ArrowRight') {
        if (focusInStage || isNearViewport) {
          ev.preventDefault();
          nudgeRow(1);
        }
      }
      return;
    }

    if (state === 'selected' && selectedIndex !== null) {
      const box = boxes[selectedIndex];
      const inBox = box?.cards ?? [];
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
      const box = boxes[selectedIndex];
      const boxCards = box?.cards ?? [];
      if (boxCards.length <= 1) return;
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        const nextIdx = (readingCard.homeFolderIndex + 1) % boxCards.length;
        const next = boxCards[nextIdx];
        if (next && next !== readingCard) requestOpenCard(next);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const prevIdx = (readingCard.homeFolderIndex - 1 + boxCards.length) % boxCards.length;
        const prev = boxCards[prevIdx];
        if (prev && prev !== readingCard) requestOpenCard(prev);
      }
    }
  };
  document.addEventListener('keydown', handleKeyDown);

  const handleContextLost = (ev: Event): void => {
    ev.preventDefault();
    callbacks.onWebGLFallback();
  };
  backCanvas.addEventListener('webglcontextlost', handleContextLost);
  frontCanvas.addEventListener('webglcontextlost', handleContextLost);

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

  // S2.6: Leaving the section (< ~35% visible) returns open card and deselects box cleanly
  const leaveSectionTarget = stageEl.parentElement ?? stageEl;
  const leaveObserver = new IntersectionObserver(
    (entries) => {
      if (isSceneMode) return;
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
    if (isSceneMode) return;
    if (state === 'shelf' || state === 'deselecting') return;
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
    backCanvasDirty = true;
    for (const c of allCards) {
      drawCardFace(c, true);
    }
  });

  function computeGlowOpacityFactor(boxOpacity: number): number {
    const t = clamp((boxOpacity - 0.18) / 0.82, 0, 1);
    return t * t;
  }

  function applyBoxGlowMeshes(box: BoxRuntime, isSel: boolean): void {
    const glowFactor = computeGlowOpacityFactor(box.opacity);

    const effTop = box.topLeakCurrent * glowFactor;
    const showTop = !isSel && effTop > 0.008;
    box.topEscapeMesh.visible = showTop;
    box.leftSeamGlowMesh.visible = showTop;
    box.rightSeamGlowMesh.visible = showTop;
    if (showTop) {
      box.topSeamGlowMat.opacity = effTop;
      box.sideSeamGlowMat.opacity = effTop * 0.72;
      box.topEscapeMesh.scale.y = box.topLeakScaleCurrent;
      box.leftSeamGlowMesh.scale.y = box.topLeakScaleCurrent * 0.85;
      box.rightSeamGlowMesh.scale.y = box.topLeakScaleCurrent * 0.85;
    } else {
      box.topSeamGlowMat.opacity = 0;
      box.sideSeamGlowMat.opacity = 0;
    }

    const effMouth = box.mouthGlowCurrent * glowFactor;
    const showMouth = !isSel && effMouth > 0.008 && box.lidCurrent < -0.025;
    box.innerMouthGlowMesh.visible = showMouth;
    box.innerMouthGlowMat.opacity = showMouth ? effMouth : 0;

    const effSlot = box.slotGlowCurrent * glowFactor;
    const showSlot = !isSel && effSlot > 0.008;
    box.slotGlowMesh.visible = showSlot;
    if (showSlot) {
      box.slotGlowMat.opacity = effSlot;
      box.slotGlowMesh.scale.setScalar(1 + clamp((box.slotGlowCurrent - 0.35) * 0.35, 0, 0.18));
    } else {
      box.slotGlowMat.opacity = 0;
    }
  }

  function updateBoxLightLeaks(
    box: BoxRuntime,
    dt: number,
    isSel: boolean,
    allowHover: boolean,
  ): void {
    const breath = 0.5 + 0.5 * Math.sin(elapsedSec * 1.65 + box.phase);
    const canShowShelfLeak =
      !isSel &&
      Math.abs(box.lidCurrent) < 0.35 &&
      (state === 'shelf' || sceneMotionMode === 'entering' || sceneMotionMode === 'exiting');
    const isBoxActive = allowHover && canShowShelfLeak && (box.hovered || box.focused);
    const lidOpenRatio = clamp(-box.lidCurrent / 0.16, 0, 1);

    const targetTopLeak = !canShowShelfLeak
      ? 0
      : isBoxActive
        ? 0.9
        : 0.44 + 0.14 * breath;
    const targetTopScale = !canShowShelfLeak
      ? 0.32
      : isBoxActive
        ? 0.46 + 0.54 * lidOpenRatio
        : 0.3 + 0.08 * breath;
    const targetMouthGlow = isBoxActive ? 0.62 * lidOpenRatio : 0;
    const targetSlotGlow = !canShowShelfLeak
      ? 0
      : isBoxActive
        ? 0.22
        : 0.06 + 0.04 * breath;

    const kGlow = dampFactor(9.5, dt);
    box.topLeakCurrent += (targetTopLeak - box.topLeakCurrent) * kGlow;
    box.topLeakScaleCurrent += (targetTopScale - box.topLeakScaleCurrent) * kGlow;
    box.mouthGlowCurrent += (targetMouthGlow - box.mouthGlowCurrent) * kGlow;
    box.slotGlowCurrent += (targetSlotGlow - box.slotGlowCurrent) * kGlow;

    applyBoxGlowMeshes(box, isSel);
  }

  function setBoxOpacity(box: BoxRuntime, nextOp: number): void {
    const clamped = clamp(nextOp, 0, 1);
    if (Math.abs(clamped - box.lastAppliedOpacity) < 0.004) return;
    box.lastAppliedOpacity = clamped;
    const isOpaque = clamped >= 0.99;
    for (let i = 0; i < box.wallMaterials.length; i++) {
      const m = box.wallMaterials[i]!;
      m.transparent = !isOpaque;
      m.opacity = clamped;
      m.depthWrite = clamped > 0.15;
    }
    const isSelBox = selectedIndex === box.index && state !== 'shelf' && state !== 'deselecting';
    applyBoxGlowMeshes(box, isSelBox);
  }

  let shadowFrameCounter = 0;
  let lastShadowState: SceneState | null = null;
  let lastRenderedFrameId = -1;

  function renderBothCanvases(): void {
    const frameId = gsap.ticker.frame;
    if (isSceneMode && frameId === lastRenderedFrameId) return;
    lastRenderedFrameId = frameId;
    const isBackFrozen = selectedIndex !== null && state !== 'shelf' && state !== 'deselecting';

    // 1. Back canvas: non-selected boxes (cached on GPU once frozen & blurred during selection/reading!)
    if (!isBackFrozen || backCanvasDirty) {
      backRenderer.setClearColor(0x000000, 0);
      backRenderer.render(backScene, camera);
      backCanvasDirty = false;
    }

    // 2. Front canvas: selected box, its folders, reading card, pointer light & shadow map
    let hasFrontContent = readingCard !== null;
    if (!hasFrontContent) {
      for (let i = 0; i < boxes.length; i++) {
        if (boxes[i]!.inFrontScene) {
          hasFrontContent = true;
          break;
        }
      }
    }

    if (!hasFrontContent) {
      if (!frontCanvasWasCleared) {
        frontRenderer.setClearColor(0x000000, 0);
        frontRenderer.clear(true, true, false);
        frontCanvasWasCleared = true;
      }
      return;
    }

    frontCanvasWasCleared = false;
    const isTransitionState =
      state === 'selecting' ||
      state === 'opening' ||
      state === 'returning' ||
      state === 'deselecting';
    const stateChanged = state !== lastShadowState;
    lastShadowState = state;
    const shouldRefreshShadow =
      shadowFrameCounter === 0 ||
      stateChanged ||
      isTransitionState ||
      activeFlights.length > 0 ||
      (selectedIndex !== null &&
        Math.abs((boxes[selectedIndex]?.lidTarget ?? 0) - (boxes[selectedIndex]?.lidCurrent ?? 0)) >
          0.008);
    shadowFrameCounter += 1;

    frontRenderer.shadowMap.needsUpdate = shouldRefreshShadow;
    frontRenderer.setClearColor(0x000000, 0);
    frontRenderer.render(frontScene, camera);
  }

  function computeRestingFlowOffset(): number {
    if (!canFlow || loopLength <= 0 || boxes.length === 0) return 0;
    return wrapFlowOffset(-((boxes.length - 1) * 0.5) * rowSpacing);
  }

  function evalExitDistanceWorld(tSec: number, vBase: number, vEnd: number, tAccel: number): number {
    const t = Math.max(0, tSec);
    const ta = Math.max(0.05, tAccel);
    if (t <= ta) {
      const u = t / ta;
      // Integral of vBase + (vEnd - vBase) * u^3 over [0, t]
      return vBase * t + (vEnd - vBase) * ta * 0.25 * u * u * u * u;
    }
    const dAtTa = vBase * ta + (vEnd - vBase) * ta * 0.25;
    return dAtTa + vEnd * (t - ta);
  }

  function solveExitTimeSec(distWorld: number, vBase: number, vEnd: number, tAccel: number, capSec: number): number {
    if (distWorld <= 0.001) return 0.12;
    const ta = Math.max(0.05, tAccel);
    const dAtTa = evalExitDistanceWorld(ta, vBase, vEnd, ta);
    if (distWorld <= dAtTa) {
      let lo = 0;
      let hi = ta;
      for (let iter = 0; iter < 14; iter++) {
        const mid = (lo + hi) * 0.5;
        if (evalExitDistanceWorld(mid, vBase, vEnd, ta) < distWorld) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return Math.min(capSec, Math.max(0.25, hi));
    }
    const extra = (distWorld - dAtTa) / Math.max(0.1, vEnd);
    return Math.min(capSec, ta + extra);
  }

  function renderEmptyStageImmediate(): void {
    for (let bi = 0; bi < boxes.length; bi++) {
      const box = boxes[bi]!;
      box.root.visible = false;
      box.opacity = 0;
      setBoxOpacity(box, 0);
    }
    backRenderer.setClearColor(0x000000, 0);
    backRenderer.clear(true, true, false);
    frontRenderer.setClearColor(0x000000, 0);
    frontRenderer.clear(true, true, false);
    frontCanvasWasCleared = true;
    backCanvasDirty = false;
  }

  function applyRestingShelfRender(): void {
    const hasOpenBox = selectedIndex !== null && state !== 'shelf' && state !== 'deselecting';
    for (let bi = 0; bi < boxes.length; bi++) {
      const box = boxes[bi]!;
      if (hasOpenBox && selectedIndex === box.index) continue;
      box.root.visible = true;
      const rowX = getBoxWrappedX(box.index);
      const d = rowSpacing > 0 ? rowX / rowSpacing : 0;
      const absD = Math.abs(d);
      const falloff = clamp(absD / 1.5, 0, 1);

      box.root.position.set(
        rowX,
        dynamicRowBaseY,
        -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep,
      );
      box.root.rotation.set(0.08, clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp), 0);
      box.root.scale.setScalar(lerp(cfg.centerScale, cfg.sideScaleMin, falloff));

      let wrapOp = 1;
      if (canFlow && loopLength > 0) {
        const edgeRatio = Math.abs(rowX) / (loopLength * 0.5);
        if (edgeRatio > 0.92) {
          wrapOp = clamp((1 - edgeRatio) / 0.08, 0, 1);
        }
      }
      box.opacity = wrapOp;
      box.topLeakCurrent = 0.44;
      box.topLeakScaleCurrent = 0.3;
      box.mouthGlowCurrent = 0;
      box.slotGlowCurrent = 0.06;
      setBoxOpacity(box, box.opacity);
      applyBoxGlowMeshes(box, hasOpenBox && selectedIndex === box.index);
    }
    backCanvasDirty = true;
    renderBothCanvases();
  }

  // Single frame-rate independent update & render tick on shared gsap.ticker (ZERO per-frame allocations)
  const tickScene = (_time: number, deltaMs: number): void => {
    if (isDestroyed || isTabHidden) return;
    const hasPendingTransition = state !== 'shelf' || activeFlights.length > 0;
    if (isSceneMode) {
      if (!isSceneRunning && !hasPendingTransition) return;
    } else if (!isNearViewport && !hasPendingTransition) {
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, deltaMs * 0.001));
    elapsedSec += dt;
    const nowMs = performance.now();

    // Update active card exit/return flights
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

    // Scene mode G3: EMPTY phase (first 0.4s of projects.in(), heading & hint fade in with zero boxes visible)
    if (isSceneMode && sceneMotionMode === 'empty') {
      return;
    }

    // Scene mode G3: ENTERING phase (boxes spawn one-by-one from right fade zone & decelerate smoothly into exact rowSpacing)
    if (isSceneMode && sceneMotionMode === 'entering') {
      const pCfg = CONFIG.scenes.projects;
      enterElapsedSec = Math.min(enterDurationSec, enterElapsedSec + dt);
      const u = clamp(enterElapsedSec / Math.max(0.05, enterDurationSec), 0, 1);
      const oneMinusU = 1 - u;
      // Analytical integral of vBase + (vStart - vBase) * (1 - easeOutCubic(u)) = (1 - u)^3
      const traveled =
        enterBaseSpeedWorld * enterElapsedSec +
        (enterStartSpeedWorld - enterBaseSpeedWorld) *
          (enterDurationSec * 0.25) *
          (1 - oneMinusU * oneMinusU * oneMinusU * oneMinusU);
      const remainingOffset = Math.max(0, enterTotalDistWorld - traveled);

      // Keep flowOffset synced to live train displacement for diagnostic consistency
      flowOffset = wrapFlowOffset(computeRestingFlowOffset() + remainingOffset);

      for (let bi = 0; bi < boxes.length; bi++) {
        const box = boxes[bi]!;
        const x = (enterEndX[bi] ?? 0) + remainingOffset;
        if (x > enterRightSpawnX + 0.04) {
          box.root.visible = false;
          box.opacity = 0;
          setBoxOpacity(box, 0);
          applyBoxGlowMeshes(box, false);
          continue;
        }

        if ((enterSpawnedAtSec[bi] ?? -1) < 0) {
          enterSpawnedAtSec[bi] = enterElapsedSec;
        }
        const age = Math.max(0, enterElapsedSec - (enterSpawnedAtSec[bi] ?? 0));
        const spawnT = clamp(age / Math.max(0.05, pCfg.spawnFadeSec), 0, 1);
        const spawnEased = easeOutCubic(spawnT);
        const spawnScale = lerp(pCfg.spawnScaleFrom, 1, spawnEased);

        const d = rowSpacing > 0 ? x / rowSpacing : 0;
        const absD = Math.abs(d);
        const falloff = clamp(absD / 1.5, 0, 1);
        const bob = Math.sin(elapsedSec * 0.72 + box.phase) * cfg.idleBobAmp;

        box.root.visible = true;
        box.root.position.set(
          x,
          dynamicRowBaseY + bob,
          -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep,
        );
        box.root.rotation.set(
          0.08 + Math.sin(elapsedSec * 0.58 + box.phase) * 0.015,
          clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp),
          0,
        );
        box.root.scale.setScalar(lerp(cfg.centerScale, cfg.sideScaleMin, falloff) * spawnScale);
        box.opacity = spawnEased;
        setBoxOpacity(box, box.opacity);
        updateBoxLightLeaks(box, dt, false, false);
      }

      backCanvasDirty = true;
      renderBothCanvases();

      // Seamless C1 handoff to normal infinite loop once all boxes have spawned & decelerated to vBase
      if (enterElapsedSec >= enterDurationSec - 0.001) {
        flowOffset = computeRestingFlowOffset();
        flowFactor = 1;
        sceneMotionMode = 'normal';
        syncControlsAndA11y();
      }
      return;
    }

    // Scene mode G3: EXITING phase (accelerates all boxes to the left with NO wrapping until every box clears left edge)
    if (isSceneMode && sceneMotionMode === 'exiting') {
      exitElapsedSec = Math.min(exitCapDurSec, exitElapsedSec + dt);
      const traveled = evalExitDistanceWorld(
        exitElapsedSec,
        exitBaseSpeedWorld,
        exitEndSpeedWorld,
        exitAccelDurSec,
      );
      const stepWorld = traveled - lastExitTraveledWorld;
      lastExitTraveledWorld = traveled;
      flowOffset = wrapFlowOffset(flowOffset - stepWorld);

      for (let bi = 0; bi < boxes.length; bi++) {
        const box = boxes[bi]!;
        const x = (exitStartX[bi] ?? 0) - traveled;
        if (x < exitLeftClearX) {
          box.root.visible = false;
          box.opacity = 0;
          setBoxOpacity(box, 0);
          applyBoxGlowMeshes(box, false);
          continue;
        }

        const d = rowSpacing > 0 ? x / rowSpacing : 0;
        const absD = Math.abs(d);
        const falloff = clamp(absD / 1.5, 0, 1);
        const bob = Math.sin(elapsedSec * 0.72 + box.phase) * cfg.idleBobAmp;

        // Smooth fade right as box passes the left edge
        const fadeStart = -(visibleWidthAtBoxDepth * 0.48);
        let edgeOp = 1;
        if (x < fadeStart) {
          edgeOp = clamp((x - exitLeftClearX) / Math.max(0.2, fadeStart - exitLeftClearX), 0, 1);
        }

        const op = edgeOp * (exitStartOpacity[bi] ?? 1);
        box.root.visible = op > 0.01;
        box.root.position.set(
          x,
          dynamicRowBaseY + bob,
          -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep,
        );
        box.root.rotation.set(
          0.08 + Math.sin(elapsedSec * 0.58 + box.phase) * 0.015,
          clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp),
          0,
        );
        box.root.scale.setScalar(lerp(cfg.centerScale, cfg.sideScaleMin, falloff));
        box.lidCurrent += (0 - box.lidCurrent) * dampFactor(9, dt);
        box.hinge.rotation.x = box.lidCurrent;
        box.lidUnderMesh.visible = box.lidCurrent < -0.05;
        box.opacity = op;
        setBoxOpacity(box, box.opacity);
        updateBoxLightLeaks(box, dt, false, false);
      }

      backCanvasDirty = true;
      renderBothCanvases();
      return;
    }

    // Update continuous horizontal flow (right-to-left at ~35px/s on screen, seamless loop)
    // Pauses smoothly only when hovering a box (not empty section space), dragging, touching, or focused.
    let rowDeltaOffset = 0;
    if (canFlow) {
      const shouldPauseFlow =
        state !== 'shelf' ||
        (isSceneMode && !isSceneRunning) ||
        hoveredBoxIndex !== -1 ||
        isTouchingStage ||
        isFocusInStage ||
        isDraggingRow ||
        nowMs < flowResumeAtMs;
      const targetFlow = shouldPauseFlow ? 0 : 1;
      const flowLambda = targetFlow < flowFactor ? cfg.flowEaseStopLambda : cfg.flowEaseStartLambda;
      flowFactor += (targetFlow - flowFactor) * dampFactor(flowLambda, dt);
      if (Math.abs(targetFlow - flowFactor) < 0.002) {
        flowFactor = targetFlow;
      }

      if (state === 'shelf' && !isDraggingRow) {
        const worldPerPx = visibleWidthAtBoxDepth / Math.max(1, stageWidthPx);
        const autoSpeedWorld = cfg.flowSpeedPxPerSec * worldPerPx * flowFactor;
        let deltaOffset = -autoSpeedWorld * dt;

        if (Math.abs(dragInertiaVel) > 0.01) {
          deltaOffset += dragInertiaVel * dt;
          dragInertiaVel *= Math.exp(-cfg.flowDragInertiaFriction * dt);
          if (Math.abs(dragInertiaVel) < 0.015) dragInertiaVel = 0;
        }

        if (Math.abs(nudgeRemaining) > 0.001) {
          const nudgeStep = nudgeRemaining * dampFactor(cfg.flowNudgeLambda, dt);
          deltaOffset += nudgeStep;
          nudgeRemaining -= nudgeStep;
          if (Math.abs(nudgeRemaining) < 0.002) {
            deltaOffset += nudgeRemaining;
            nudgeRemaining = 0;
          }
        }

        if (deltaOffset !== 0) {
          rowDeltaOffset = deltaOffset;
          flowOffset = wrapFlowOffset(flowOffset + deltaOffset);
        }
      }
    }

    const hasOpenBox = selectedIndex !== null && state !== 'shelf' && state !== 'deselecting';
    const isReadingMode =
      state === 'reading' || ((state === 'opening' || state === 'returning') && boxYieldForReading);
    const kSelect = dampFactor(cfg.selectEaseLambda, dt);
    const kLid = dampFactor(6.2, dt);
    const kFolder = dampFactor(8.5, dt);

    // Update every category box & its in-box folders
    for (let bi = 0; bi < boxes.length; bi++) {
      const box = boxes[bi]!;
      box.root.visible = true;
      const isSel = selectedIndex === box.index && hasOpenBox;
      const rowX = getBoxWrappedX(box.index);
      const d = rowSpacing > 0 ? rowX / rowSpacing : 0;
      const absD = Math.abs(d);
      const falloff = clamp(absD / 1.5, 0, 1);

      const parallaxDelay = Math.min(0.2, absD * 0.07);
      const localRev = isSceneMode
        ? 1
        : clamp((revealProgress - parallaxDelay) / Math.max(0.2, 1 - parallaxDelay), 0, 1);
      const revEased = easeOutCubic(localRev);
      const revealOffsetY = -(1 - revEased) * cfg.revealTravelY;

      if (isSel) {
        const tx = isReadingMode ? selectedReadingBoxX : 0;
        const ty =
          dynamicRowBaseY +
          (isReadingMode ? cfg.selectedReadingYOffset : cfg.selectedYOffset) +
          revealOffsetY;
        const tz = isReadingMode ? cfg.selectedReadingZ : cfg.selectedZ;
        const rx = cfg.selectedRotX;
        const ry = isReadingMode ? selectedReadingBoxRotY : 0;
        const ts = isReadingMode ? box.selectedTargetScale * 0.96 : box.selectedTargetScale;

        box.root.position.x += (tx - box.root.position.x) * kSelect;
        box.root.position.y += (ty - box.root.position.y) * kSelect;
        box.root.position.z += (tz - box.root.position.z) * kSelect;
        box.root.rotation.x += (rx - box.root.rotation.x) * kSelect;
        box.root.rotation.y += (ry - box.root.rotation.y) * kSelect;
        box.root.scale.setScalar(box.root.scale.x + (ts - box.root.scale.x) * kSelect);

        box.opacity += (1 - box.opacity) * kSelect;
        setBoxOpacity(box, box.opacity);
      } else if (!hasOpenBox) {
        // Non-selected boxes keep their exact flowing row positions (and stay stationary while another box is selected)
        const bob = Math.sin(elapsedSec * 0.72 + box.phase) * cfg.idleBobAmp;
        const tx = rowX;
        const ty = dynamicRowBaseY + bob + revealOffsetY;
        const tz = -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep;
        const rx = 0.08 + Math.sin(elapsedSec * 0.58 + box.phase) * 0.015;
        const ry = clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp);
        const ts = lerp(cfg.centerScale, cfg.sideScaleMin, falloff);

        if (box.returningToRow) {
          box.root.position.x += (tx - box.root.position.x) * kSelect;
          box.root.position.y += (ty - box.root.position.y) * kSelect;
          box.root.position.z += (tz - box.root.position.z) * kSelect;
          box.root.rotation.x += (rx - box.root.rotation.x) * kSelect;
          box.root.rotation.y += (ry - box.root.rotation.y) * kSelect;
          box.root.scale.setScalar(box.root.scale.x + (ts - box.root.scale.x) * kSelect);
        } else {
          // Direct row placement prevents cross-screen lerp when wrapping across ±L/2
          box.root.position.set(tx, ty, tz);
          box.root.rotation.set(rx, ry, 0);
          box.root.scale.setScalar(ts);
        }

        // Smooth fade right near the off-screen wrap seam (±0.47..0.50 L) so wrap is invisible
        let wrapOp = 1;
        if (canFlow && loopLength > 0) {
          const edgeRatio = Math.abs(rowX) / (loopLength * 0.5);
          if (edgeRatio > 0.92) {
            wrapOp = clamp((1 - edgeRatio) / 0.08, 0, 1);
          }
        }
        box.opacity = wrapOp;
        setBoxOpacity(box, box.opacity);
      }

      const desiredLid = isSel
        ? box.lidTarget
        : state === 'shelf' && (box.hovered || box.focused)
          ? cfg.lidHoverRad
          : 0;
      if (!isSel && Math.abs(desiredLid - box.lidCurrent) > 0.003) {
        backCanvasDirty = true;
      }
      box.lidCurrent += (desiredLid - box.lidCurrent) * kLid;
      box.hinge.rotation.x = box.lidCurrent;
      box.lidUnderMesh.visible = box.lidCurrent < -0.05;

      updateBoxLightLeaks(box, dt, isSel, state === 'shelf');

      // Update staggered archive folders inside the selected/closing box
      if (isSel || box.lidCurrent < -0.02) {
        const totalCards = box.cards.length;
        const closingGap = gapClosedCard !== null && gapClosedCard.homeBoxIndex === box.index;
        const slotCount = closingGap ? Math.max(1, totalCards - 1) : totalCards;

        let compactRank = 0;
        for (let ci = 0; ci < totalCards; ci++) {
          const card = box.cards[ci]!;
          if (card === gapClosedCard) continue;

          const effectiveRank = closingGap ? compactRank : card.homeFolderIndex;
          compactRank += 1;

          if (card.location !== 'box' || card.busy) continue;

          const shouldRise = isSel && nowMs >= box.openAtMs + effectiveRank * cfg.folderRiseStaggerMs;
          const hoverExtra =
            shouldRise && (card.tabHovered || card.tabFocused) ? cfg.folderHoverLift : 0;

          computeSlotLocalPos(effectiveRank, slotCount, shouldRise, hoverExtra, tmpSlotPos);
          if (shouldRise) {
            card.root.visible = true;
          }

          card.root.position.x += (tmpSlotPos.x - card.root.position.x) * kFolder;
          card.root.position.y += (tmpSlotPos.y - card.root.position.y) * kFolder;
          card.root.position.z += (tmpSlotPos.z - card.root.position.z) * kFolder;
          card.root.quaternion.slerp(slotRestQuat, kFolder);
          card.root.scale.setScalar(card.root.scale.x + (1 - card.root.scale.x) * kFolder);
        }
      }
    }

    // Re-check box hover when boxes glide underneath a stationary cursor on the shelf
    if (
      state === 'shelf' &&
      canHover &&
      isMouseInsideCanvas &&
      !isDraggingRow &&
      revealProgress >= cfg.revealInteractiveThreshold &&
      Math.abs(rowDeltaOffset) > 0.0001
    ) {
      const nextBoxIdx = raycastBoxesFromCurrentNdc();
      if (nextBoxIdx !== hoveredBoxIndex) {
        setHoveredBoxIndex(nextBoxIdx);
        frontCanvas.style.cursor = nextBoxIdx !== -1 ? 'pointer' : 'default';
      }
    }

    // Active reading card living pose (angled rest, pointer tilt <= 0.28 yaw / 0.2 pitch, idle breathing, pointer light)
    if (readingCard && !readingCard.busy && state === 'reading') {
      const kTilt = dampFactor(6.5, dt);
      const pointerActive = canHover && isPointerInsideCanvas;
      const targetTiltX = pointerActive ? ptrNorm.y * cfg.readMaxTiltPitchRad : 0;
      const targetTiltY = pointerActive ? ptrNorm.x * cfg.readMaxTiltYawRad : 0;
      tilt.x += (targetTiltX - tilt.x) * kTilt;
      tilt.y += (targetTiltY - tilt.y) * kTilt;

      const breathPitch = Math.sin(elapsedSec * 0.8) * cfg.readBreathPitchAmp;
      const breathYaw = Math.cos(elapsedSec * 0.65) * cfg.readBreathYawAmp;
      const breathPosY = Math.sin(elapsedSec * 0.9) * cfg.readBreathPosAmp;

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

      pointerLight.intensity += (1.25 - pointerLight.intensity) * dampFactor(6, dt);
      pointerLight.position.set(
        readPos.x + (pointerActive ? ptrNorm.x * 2.4 : 0.6),
        readPos.y - (pointerActive ? ptrNorm.y * 1.5 : 0) + 0.8,
        readPos.z + 2.2,
      );
    } else {
      pointerLight.intensity += (0 - pointerLight.intensity) * dampFactor(6, dt);
    }

    // Physical 3D cavity lights inside open frontScene box (zero flat smudge plane, never touches backScene)
    const openBox = selectedIndex !== null && state !== 'shelf' ? (boxes[selectedIndex] ?? null) : null;
    if (openBox !== null) {
      const openLidProgress = clamp(-openBox.lidCurrent / 1.15, 0, 1);
      const targetCavIntensity = (state === 'deselecting' ? 0 : 5.6) * openLidProgress * openBox.opacity;
      const kCav = dampFactor(7.5, dt);
      openCavityLightL.intensity += (targetCavIntensity - openCavityLightL.intensity) * kCav;
      openCavityLightR.intensity += (targetCavIntensity - openCavityLightR.intensity) * kCav;
      openBox.root.updateMatrixWorld(false);
      tmpOpenLightPos.set(-BW * 0.21, BH * 0.22, -0.04);
      openBox.root.localToWorld(tmpOpenLightPos);
      openCavityLightL.position.copy(tmpOpenLightPos);
      tmpOpenLightPos.set(BW * 0.21, BH * 0.22, -0.04);
      openBox.root.localToWorld(tmpOpenLightPos);
      openCavityLightR.position.copy(tmpOpenLightPos);
    } else {
      const kCavOff = dampFactor(9, dt);
      openCavityLightL.intensity += (0 - openCavityLightL.intensity) * kCavOff;
      openCavityLightR.intensity += (0 - openCavityLightR.intensity) * kCavOff;
    }

    renderBothCanvases();
  };

  gsap.ticker.add(tickScene);

  // Initial layout, snap boxes to exact initial row positions & first render
  computeCameraAndLayout();
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    const rowX = getBoxWrappedX(i);
    const d = rowSpacing > 0 ? rowX / rowSpacing : 0;
    const absD = Math.abs(d);
    const falloff = clamp(absD / 1.5, 0, 1);
    b.root.position.set(
      rowX,
      dynamicRowBaseY,
      -Math.min(cfg.sideDepthMax, absD) * cfg.sideDepthPerStep,
    );
    b.root.rotation.set(0.08, clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp), 0);
    b.root.scale.setScalar(lerp(cfg.centerScale, cfg.sideScaleMin, falloff));
  }
  syncControlsAndA11y();
  renderBothCanvases();

  // Read-only test & identity verification handle (non-global, scoped on stageEl)
  const debugHandle = {
    getState: () => state,
    getBoxCount: () => boxes.length,
    getSelectedIndex: () => selectedIndex,
    getFlowState: () => ({
      canFlow,
      motionMode: sceneMotionMode,
      flowOffset: Number(flowOffset.toFixed(4)),
      flowFactor: Number(flowFactor.toFixed(3)),
      loopLength: Number(loopLength.toFixed(3)),
      spacing: Number(rowSpacing.toFixed(3)),
      visibleWidth: Number(visibleWidthAtBoxDepth.toFixed(3)),
      visibleBoxCount: boxes.filter((b) => b.root.visible && b.opacity > 0.02).length,
      boxWorldXs: boxes.map((b) => Number(b.root.position.x.toFixed(3))),
      hoveredBoxIndex,
      blurred: backCanvas.classList.contains('projects-3d-canvas--blurred'),
    }),
    getFrontSceneInfo: () => {
      const boxIndicesInFront = boxes.filter((b) => b.root.parent === frontScene).map((b) => b.index);
      const cardIdsInFront = allCards
        .filter((c) => c.root.parent === frontScene)
        .map((c) => c.project.id);
      return {
        boxIndicesInFront,
        cardIdsInFront,
        frontSceneDirectChildren: frontScene.children.length, // 4 lights + selectedBox + optional readingCard
        backSceneBoxIndices: boxes.filter((b) => b.root.parent === backScene).map((b) => b.index),
      };
    },
    getCardDebug: (id: string) => {
      const card = cardsById.get(id);
      if (!card) return null;
      const homeBox = boxes[card.homeBoxIndex]!;
      homeBox.root.updateMatrixWorld(true);
      card.root.updateMatrixWorld(true);
      const isRisen = selectedIndex === card.homeBoxIndex && state !== 'shelf' && state !== 'deselecting';
      const expectedLocal = computeSlotLocalPos(
        card.homeFolderIndex,
        homeBox.cards.length,
        isRisen,
        0,
        new Vector3(),
      );
      const expectedWorld = expectedLocal.clone().applyMatrix4(homeBox.root.matrixWorld);
      const actualWorld = card.root.getWorldPosition(new Vector3());
      const worldErr = actualWorld.distanceTo(expectedWorld);
      return {
        mesh: card.root,
        id: card.project.id,
        title: card.project.title,
        location: card.location,
        visible: card.root.visible,
        parentIsBoxRoot: card.root.parent === homeBox.root,
        parentIsFrontScene: card.root.parent === frontScene,
        localPos: {
          x: Number(card.root.position.x.toFixed(4)),
          y: Number(card.root.position.y.toFixed(4)),
          z: Number(card.root.position.z.toFixed(4)),
        },
        expectedLocalPos: {
          x: Number(expectedLocal.x.toFixed(4)),
          y: Number(expectedLocal.y.toFixed(4)),
          z: Number(expectedLocal.z.toFixed(4)),
        },
        slotWorldError: Number(worldErr.toFixed(5)),
        scale: Number(card.root.scale.x.toFixed(4)),
      };
    },
    getAllCardMeshes: () =>
      allCards.map((c) => ({
        mesh: c.root,
        id: c.project.id,
        title: c.project.title,
        location: c.location,
        homeBoxIndex: c.homeBoxIndex,
        parentIsBoxRoot: c.root.parent === boxes[c.homeBoxIndex]!.root,
      })),
    getReadingCard: () =>
      readingCard
        ? {
            mesh: readingCard.root,
            id: readingCard.project.id,
            title: readingCard.project.title,
            dimensions: readingCard.baseDimensions,
            scale: readingCard.root.scale.x,
            buttons: readingCard.buttons.map((b) => ({ label: b.label, url: b.url, kind: b.kind })),
          }
        : null,
    getProjectedBounds: () => {
      const rect = frontCanvas.getBoundingClientRect();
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
          inFrontScene: b.inFrontScene,
          lidRad: Number(b.lidCurrent.toFixed(3)),
          bounds: projectBox(b.root, BW, BH, BD),
        })),
        readingCard: readingCard
          ? {
              id: readingCard.project.id,
              bounds: projectBox(readingCard.root, CW, CH, CT),
            }
          : null,
      };
    },
    selectBox: (index: number) => requestSelectBox(index),
    openProjectById: (id: string) => {
      const card = cardsById.get(id);
      if (card) requestOpenCard(card);
    },
    stepBack: () => requestStepBack(false),
    nudge: (dir: -1 | 1) => nudgeRow(dir),
    setHoverBox: (index: number | null) => {
      setHoveredBoxIndex(index === null ? -1 : index);
    },
    setPointerNorm: (nx: number, ny: number) => {
      canHover = true;
      isPointerInsideCanvas = Math.abs(nx) > 0.001 || Math.abs(ny) > 0.001;
      ptrNorm.x = clamp(nx, -1, 1);
      ptrNorm.y = clamp(ny, -1, 1);
    },
    setButtonHover: (idx: number) => {
      if (readingCard) {
        readingCard.hoveredBtn = idx;
        drawCardFace(readingCard, true);
        renderBothCanvases();
      }
    },
  };
  Reflect.set(stageEl, '__projects3d', debugHandle);

  function ensureSceneLayoutCurrent(): void {
    const curW = stageEl.clientWidth;
    const curH = stageEl.clientHeight;
    if (curW > 0 && curH > 0 && (curW !== lastLayoutW || curH !== lastLayoutH)) {
      computeCameraAndLayout();
    }
  }

  function prepareEmptyEntrance(): void {
    ensureSceneLayoutCurrent();
    resetToShelfImmediate();
    sceneMotionMode = 'empty';
    isSceneInteractive = false;
    isSceneRunning = true;
    syncControlsAndA11y();
    renderEmptyStageImmediate();
  }

  function startEntranceFlow(): void {
    ensureSceneLayoutCurrent();
    const pCfg = CONFIG.scenes.projects;
    const worldPerPx = visibleWidthAtBoxDepth / Math.max(1, stageWidthPx);
    const halfVis = visibleWidthAtBoxDepth * 0.5;
    const n = boxes.length;

    enterElapsedSec = 0;
    enterDurationSec = pCfg.inDecelDurationSec;
    enterBaseSpeedWorld = cfg.flowSpeedPxPerSec * worldPerPx;
    enterRightSpawnX = halfVis + BW * 0.35;

    for (let i = 0; i < n; i++) {
      enterEndX[i] = (i - (n - 1) * 0.5) * rowSpacing;
      enterSpawnedAtSec[i] = -1;
      const box = boxes[i]!;
      box.lidCurrent = 0;
      box.hinge.rotation.x = 0;
      box.lidUnderMesh.visible = false;
      box.topLeakCurrent = 0.44;
      box.topLeakScaleCurrent = 0.3;
      box.mouthGlowCurrent = 0;
      box.slotGlowCurrent = 0.06;
    }

    // Solve vStart so the rigid train covers exact distance from rightSpawnX to box 0's resting slot over T = 1.6s
    // under v(t) = vBase + (vStart - vBase) * (1 - easeOutCubic(t / T)), giving C1 seamless handoff to vBase.
    const targetDist = Math.max(0.5, enterRightSpawnX - (enterEndX[0] ?? 0));
    enterTotalDistWorld = targetDist;
    const minSpecStartWorld = pCfg.inStartSpeedWidthRatio * stageWidthPx * worldPerPx;
    const requiredStartWorld =
      enterBaseSpeedWorld +
      Math.max(0, targetDist - enterBaseSpeedWorld * enterDurationSec) /
        Math.max(0.05, enterDurationSec * 0.25);
    enterStartSpeedWorld = Math.max(minSpecStartWorld, requiredStartWorld);

    sceneMotionMode = 'entering';
    isSceneRunning = true;
    isSceneInteractive = false;
    syncControlsAndA11y();
  }

  function finishEntranceImmediate(): void {
    ensureSceneLayoutCurrent();
    if (sceneMotionMode !== 'normal') {
      sceneMotionMode = 'normal';
      flowOffset = computeRestingFlowOffset();
      flowFactor = 1;
      dragInertiaVel = 0;
      nudgeRemaining = 0;
      for (const box of boxes) {
        box.root.visible = true;
        box.opacity = 1;
      }
      syncControlsAndA11y();
      applyRestingShelfRender();
    } else {
      syncControlsAndA11y();
    }
  }

  function beginParallelCloseToShelf(maxCloseSec: number): void {
    clearHoverStates();
    setBackCanvasBlurred(false);
    isSceneInteractive = false;
    if (state === 'shelf') return;

    // Return any open card AND begin closing/deselecting the selected box in parallel (<= 0.7s total, G3).
    const cardReturnSec = Math.min(CONFIG.scenes.projects.cardReturnSpeedupSec, Math.max(0.2, maxCloseSec * 0.78));
    if ((state === 'reading' || state === 'opening') && readingCard) {
      activeCardReturnOverrideSec = cardReturnSec;
      queuedAction = null;
      beginReturnCard(false);
    } else {
      queuedAction = null;
    }

    if (selectedIndex !== null) {
      const selBox = boxes[selectedIndex];
      if (selBox) {
        selBox.lidTarget = 0;
        selBox.returningToRow = true;
      }
      boxYieldForReading = false;
      state = 'deselecting';
      syncControlsAndA11y();
    }
  }

  function estimateExitAccelerationDuration(): number {
    ensureSceneLayoutCurrent();
    const pCfg = CONFIG.scenes.projects;
    const worldPerPx = visibleWidthAtBoxDepth / Math.max(1, stageWidthPx);
    const halfVis = visibleWidthAtBoxDepth * 0.5;
    const leftClear = -(halfVis + BW * 0.95);
    let rightmost = -Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const rx = getBoxWrappedX(i);
      if (rx > rightmost) rightmost = rx;
    }
    const distNeed = Math.max(0.1, rightmost - leftClear);
    const vBase = cfg.flowSpeedPxPerSec * worldPerPx;
    const vEnd = pCfg.outEndSpeedWidthRatio * stageWidthPx * worldPerPx;
    const rawDur = solveExitTimeSec(distNeed, vBase, vEnd, pCfg.outAccelDurationSec, pCfg.outAccelCapSec);
    return Math.min(pCfg.outAccelCapSec, rawDur + 0.05);
  }

  function startExitAcceleration(fastInterrupt = false): number {
    ensureSceneLayoutCurrent();
    const prevMode = sceneMotionMode;
    const pCfg = CONFIG.scenes.projects;
    const worldPerPx = visibleWidthAtBoxDepth / Math.max(1, stageWidthPx);
    const halfVis = visibleWidthAtBoxDepth * 0.5;

    if (prevMode === 'empty') {
      sceneMotionMode = 'empty';
      isSceneRunning = true;
      isSceneInteractive = false;
      syncControlsAndA11y();
      return 0.25;
    }

    exitElapsedSec = 0;
    lastExitTraveledWorld = 0;
    exitAccelDurSec = fastInterrupt ? 0.55 : pCfg.outAccelDurationSec;
    exitCapDurSec = fastInterrupt ? 0.8 : pCfg.outAccelCapSec;
    exitBaseSpeedWorld = cfg.flowSpeedPxPerSec * worldPerPx;
    exitEndSpeedWorld = (fastInterrupt ? 2.4 : pCfg.outEndSpeedWidthRatio) * stageWidthPx * worldPerPx;
    exitLeftClearX = -(halfVis + BW * 0.95);

    let rightmost = -Infinity;
    if (prevMode === 'entering') {
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i]!;
        if (box.root.visible && box.opacity > 0.02) {
          const rx = box.root.position.x;
          exitStartX[i] = rx;
          exitStartOpacity[i] = box.opacity;
          if (rx > rightmost) rightmost = rx;
        } else {
          exitStartX[i] = exitLeftClearX - 10;
          exitStartOpacity[i] = 0;
        }
      }
      if (rightmost === -Infinity) {
        sceneMotionMode = 'empty';
        isSceneRunning = true;
        isSceneInteractive = false;
        syncControlsAndA11y();
        return 0.25;
      }
    } else {
      if (state !== 'shelf' || selectedIndex !== null || readingCard !== null) {
        resetToShelfImmediate();
      }
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i]!;
        const rx = prevMode === 'exiting' ? box.root.position.x : getBoxWrappedX(i);
        const startOp = prevMode === 'exiting' ? box.opacity : 1;
        exitStartX[i] = rx;
        exitStartOpacity[i] = startOp;
        if (startOp > 0.02 && rx > rightmost) rightmost = rx;
      }
      if (rightmost === -Infinity) {
        sceneMotionMode = 'empty';
        isSceneRunning = true;
        isSceneInteractive = false;
        syncControlsAndA11y();
        return 0.25;
      }
    }

    const distNeed = Math.max(0.1, rightmost - exitLeftClearX);
    const rawDur = solveExitTimeSec(
      distNeed,
      exitBaseSpeedWorld,
      exitEndSpeedWorld,
      exitAccelDurSec,
      exitCapDurSec,
    );
    const dur = Math.min(exitCapDurSec, rawDur + 0.05);

    sceneMotionMode = 'exiting';
    isSceneRunning = true;
    isSceneInteractive = false;
    syncControlsAndA11y();
    return dur;
  }

  function resetToShelfImmediate(): void {
    clearStateTimer();
    activeFlights.length = 0;
    queuedAction = null;
    activeCardReturnOverrideSec = null;
    boxYieldForReading = false;
    gapClosedCard = null;
    readingCard = null;
    selectedIndex = null;
    state = 'shelf';
    sceneMotionMode = 'normal';
    flowFactor = 0;
    dragInertiaVel = 0;
    nudgeRemaining = 0;
    isDraggingRow = false;
    isTouchingStage = false;
    isFocusInStage = false;
    downState = null;

    setBackCanvasBlurred(false);
    clearHoverStates();
    openCavityLightL.intensity = 0;
    openCavityLightR.intensity = 0;

    for (const box of boxes) {
      box.root.visible = true;
      box.lidTarget = 0;
      box.lidCurrent = 0;
      box.hinge.rotation.x = 0;
      box.lidUnderMesh.visible = false;
      box.topLeakCurrent = 0;
      box.topLeakScaleCurrent = 0.24;
      box.mouthGlowCurrent = 0;
      box.slotGlowCurrent = 0;
      box.topEscapeMesh.visible = false;
      box.leftSeamGlowMesh.visible = false;
      box.rightSeamGlowMesh.visible = false;
      box.innerMouthGlowMesh.visible = false;
      box.slotGlowMesh.visible = false;
      box.topSeamGlowMat.opacity = 0;
      box.sideSeamGlowMat.opacity = 0;
      box.innerMouthGlowMat.opacity = 0;
      box.slotGlowMat.opacity = 0;
      box.returningToRow = false;
      box.hovered = false;
      box.focused = false;
      updateBoxFrontVisual(box);

      for (const c of box.cards) {
        c.busy = false;
        c.hoveredBtn = -1;
        c.focusedBtn = -1;
        c.tabHovered = false;
        c.tabFocused = false;
        c.location = 'box';
        if (c.root.parent !== box.root) {
          box.root.attach(c.root);
        }
        const restSlot = computeSlotLocalPos(
          c.homeFolderIndex,
          box.cards.length,
          false,
          0,
          tmpSlotPos,
        );
        c.root.position.copy(restSlot);
        c.root.quaternion.copy(slotRestQuat);
        c.root.scale.setScalar(1);
        c.root.visible = false;
      }

      moveBoxToBackScene(box);
    }

    syncControlsAndA11y();
    applyRestingShelfRender();
  }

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
    setSceneMode(enabled: boolean): void {
      isSceneMode = enabled;
      if (enabled) {
        revealProgress = 1;
        sceneMotionMode = 'normal';
        syncControlsAndA11y();
      } else {
        isSceneRunning = true;
        isSceneInteractive = true;
        sceneMotionMode = 'normal';
        for (const box of boxes) {
          box.root.visible = true;
          box.lastAppliedOpacity = -1;
          setBoxOpacity(box, 1);
        }
        backCanvasDirty = true;
        syncControlsAndA11y();
      }
    },
    setSceneRunning(running: boolean): void {
      isSceneRunning = running;
      if (running) {
        ensureSceneLayoutCurrent();
        if (sceneMotionMode === 'normal') {
          flowFactor = 1;
          backCanvasDirty = true;
          renderBothCanvases();
        }
      } else {
        flowFactor = 0;
        clearHoverStates();
      }
    },
    setSceneInteractive(interactive: boolean): void {
      isSceneInteractive = interactive;
      if (!interactive) {
        clearHoverStates();
        isDraggingRow = false;
        isTouchingStage = false;
        isFocusInStage = false;
        downState = null;
        frontCanvas.style.cursor = 'default';
      }
      syncControlsAndA11y();
    },
    isLoopRunning(): boolean {
      if (isDestroyed || isTabHidden) return false;
      const hasPending = state !== 'shelf' || activeFlights.length > 0;
      return isSceneMode ? isSceneRunning || hasPending : isNearViewport || hasPending;
    },
    prepareEmptyEntrance,
    startEntranceFlow,
    finishEntranceImmediate,
    hasOpenSelection: () => state !== 'shelf' || selectedIndex !== null || readingCard !== null,
    beginParallelCloseToShelf,
    estimateExitAccelerationDuration,
    startExitAcceleration,
    resetToShelfImmediate,
    getBoxCount: () => boxes.length,
    resize(): void {
      canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
      computeCameraAndLayout();
      if (isSceneMode && sceneMotionMode === 'normal') {
        applyRestingShelfRender();
      }
    },
    destroy(): void {
      isDestroyed = true;
      clearStateTimer();
      activeFlights.length = 0;
      gsap.ticker.remove(tickScene);
      visibilityObserver.disconnect();
      leaveObserver.disconnect();
      window.removeEventListener('scroll', handleWindowScrollLeaveCheck);

      stageEl.removeEventListener('focusin', handleStageFocusIn);
      stageEl.removeEventListener('focusout', handleStageFocusOut);
      frontCanvas.removeEventListener('pointerdown', handlePointerDown);
      frontCanvas.removeEventListener('pointermove', handlePointerMove);
      frontCanvas.removeEventListener('pointerup', handlePointerUp);
      frontCanvas.removeEventListener('pointercancel', handlePointerUp);
      frontCanvas.removeEventListener('pointerleave', handlePointerLeave);
      backCanvas.removeEventListener('webglcontextlost', handleContextLost);
      frontCanvas.removeEventListener('webglcontextlost', handleContextLost);
      backBtn.removeEventListener('click', handleBackClick);
      prevBtn.removeEventListener('click', handlePrevClick);
      nextBtn.removeEventListener('click', handleNextClick);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      for (const item of disposables) {
        item.dispose();
      }
      disposables.length = 0;

      backRenderer.dispose();
      frontRenderer.dispose();
      Reflect.deleteProperty(stageEl, '__projects3d');

      backCanvas.remove();
      frontCanvas.remove();
      backBtn.remove();
      prevBtn.remove();
      nextBtn.remove();
      a11yLayer.remove();
    },
  };
}
