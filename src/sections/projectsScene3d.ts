import gsap from 'gsap';
import {
  AmbientLight,
  BoxGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  EdgesGeometry,
  Euler,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Quaternion,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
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

interface CardRuntime {
  readonly project: Project;
  readonly mesh: Mesh;
  readonly geometry: BoxGeometry;
  readonly frontCanvas: HTMLCanvasElement;
  readonly frontTex: CanvasTexture;
  readonly frontMat: MeshStandardMaterial;
  readonly sideMat: MeshStandardMaterial;
  readonly backMat: MeshStandardMaterial;
  readonly homeBoxIndex: number;
  readonly homeFolderIndex: number;
  readonly baseDimensions: { readonly w: number; readonly h: number; readonly t: number };
  location: 'box' | 'reading' | 'tray';
  busy: boolean;
  hoveredBtn: number;
  focusedBtn: number;
  tabHovered: boolean;
  tabFocused: boolean;
  trayFocused: boolean;
  buttons: CardButtonHotspot[];
  // Tray placement (local to tray group)
  trayOffX: number;
  trayOffZ: number;
  trayYaw: number;
  // Last rendered visual state key to avoid redundant canvas redraws
  drawKey: string;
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
  openAtMs: number;
  hovered: boolean;
  focused: boolean;
  frontStateKey: string;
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

/**
 * Draws the box front wall texture matching the current CSS box pixel-for-pixel:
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

  // Wall fill gradient (#1d1d1d -> #121212)
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, hovered ? '#232323' : '#1d1d1d');
  grad.addColorStop(1, hovered ? '#161616' : '#121212');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Outer crisp border
  const borderCol = focused
    ? '#3DFF8A'
    : hovered
      ? 'rgba(242, 242, 242, 0.56)'
      : 'rgba(242, 242, 242, 0.24)';
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = focused ? 4 : 2.5;
  ctx.strokeRect(1.5, 1.5, w - 3, h - 3);

  // Bright top rim (2px CSS equivalent -> 5px on 512w)
  ctx.fillStyle = focused
    ? '#3DFF8A'
    : hovered
      ? 'rgba(242, 242, 242, 0.86)'
      : 'rgba(242, 242, 242, 0.56)';
  ctx.fillRect(0, 0, w, 5);

  // Subtle top inset specular line
  ctx.fillStyle = hovered ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(3, 5, w - 6, 2);

  // White pixel-notched L-shaped corner brackets (matching 9px on 209px box = 22px on 512px)
  const bracketCol = focused ? '#3DFF8A' : '#F2F2F2';
  drawCornerBracket(ctx, 0, 0, 22, 5, 'tl', bracketCol);
  drawCornerBracket(ctx, w, 0, 22, 5, 'tr', bracketCol);

  // Recessed handle slot notch (48x4 on 209x126 -> 118x10 on 512x310, y ~ 27px)
  const slotW = Math.round(w * (48 / 209));
  const slotH = Math.round(h * (4.5 / 126));
  const slotX = Math.round((w - slotW) * 0.5);
  const slotY = Math.round(h * (12 / 126));
  ctx.fillStyle = '#090909';
  ctx.fillRect(slotX, slotY, slotW, slotH);
  ctx.strokeStyle = 'rgba(242, 242, 242, 0.22)';
  ctx.lineWidth = 2;
  ctx.strokeRect(slotX, slotY, slotW, slotH);

  // Category label near bottom (Inter 300 uppercase, wide tracking 0.34em, lightened for WCAG AA)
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
    // Gradient #101010 (back hinge) -> #1c1c1c (front edge)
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

    // Subtle matte dot grid (10px pitch on 209px -> ~24px pitch on 512px)
    ctx.fillStyle = 'rgba(242, 242, 242, 0.08)';
    const step = 24;
    for (let y = 14; y < c.height - 10; y += step) {
      for (let x = 14; x < c.width - 10; x += step) {
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }

    // Crisp outer border
    ctx.strokeStyle = 'rgba(242, 242, 242, 0.24)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);

    // Bright front rim + white pixel-notched L-brackets on front-left and front-right corners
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

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  startY: number,
  maxW: number,
  lineH: number,
  maxLines: number,
): void {
  const words = text.split(/\s+/);
  let line = '';
  let lineIndex = 0;

  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? '';
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width > maxW && line) {
      ctx.fillText(line, x, startY + lineIndex * lineH);
      lineIndex++;
      if (lineIndex >= maxLines) return;
      line = word;
    } else {
      line = candidate;
    }
  }

  if (line && lineIndex < maxLines) {
    ctx.fillText(line, x, startY + lineIndex * lineH);
  }
}

function drawCardFace(card: CardRuntime, force = false): void {
  const isReading = card.location === 'reading';
  const isFocused = card.tabFocused || card.trayFocused;
  const isTabHighlight = card.tabHovered || card.tabFocused;
  const activeBtn = card.hoveredBtn >= 0 ? card.hoveredBtn : card.focusedBtn;
  const nextKey = `${card.location}|${isTabHighlight ? 1 : 0}|${isFocused ? 1 : 0}|${activeBtn}`;
  if (!force && card.drawKey === nextKey) return;
  card.drawKey = nextKey;

  const canvas = card.frontCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const scaleX = canvas.width / LOGICAL_CARD_W;
  const scaleY = canvas.height / LOGICAL_CARD_H;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const p = card.project;
  const copy = CONTENT.projectsSection;

  // Card body surface matching .shelf-open-card__front (#0d0d0d -> #090909)
  const bg = ctx.createLinearGradient(0, 0, 0, LOGICAL_CARD_H);
  bg.addColorStop(0, '#0d0d0d');
  bg.addColorStop(1, '#080808');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, LOGICAL_CARD_W, LOGICAL_CARD_H);

  // Top folder tab band (visible above box rim when stacked in box)
  const tabH = 62;
  ctx.fillStyle = isTabHighlight ? '#212121' : isReading ? '#121212' : '#151515';
  ctx.fillRect(0, 0, LOGICAL_CARD_W, tabH);

  // Tab bottom divider
  ctx.fillStyle = isTabHighlight ? 'rgba(242, 242, 242, 0.36)' : 'rgba(242, 242, 242, 0.16)';
  ctx.fillRect(0, tabH, LOGICAL_CARD_W, 1.2);

  // Outer card border
  const borderCol = isFocused
    ? '#3DFF8A'
    : isTabHighlight
      ? 'rgba(242, 242, 242, 0.68)'
      : isReading
        ? '#585858'
        : 'rgba(242, 242, 242, 0.28)';
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = isFocused ? 3 : 2;
  ctx.strokeRect(1, 1, LOGICAL_CARD_W - 2, LOGICAL_CARD_H - 2);

  // Crisp bright top rim (archive folder tab top edge)
  ctx.fillStyle = isFocused || isTabHighlight ? '#3DFF8A' : isReading ? '#8a8a8a' : 'rgba(242, 242, 242, 0.56)';
  ctx.fillRect(0, 0, LOGICAL_CARD_W, 3);

  // Pixel-notched corner brackets matching current card design
  const bracketCol = isFocused ? '#3DFF8A' : isReading ? '#a8a8a8' : 'rgba(242, 242, 242, 0.45)';
  drawCornerBracket(ctx, 0, 0, 12, 2.5, 'tl', bracketCol);
  drawCornerBracket(ctx, LOGICAL_CARD_W, LOGICAL_CARD_H, 12, 2.5, 'br', bracketCol);

  // Active green indicator bar before focused/hovered folder name
  let titleX = 24;
  if (isTabHighlight && card.location === 'box') {
    ctx.fillStyle = '#3DFF8A';
    ctx.fillRect(22, Math.round(tabH * 0.5 - 2), 14, 4);
    titleX = 44;
  }

  // Project name in the folder tab band — ALWAYS electric green #3DFF8A, uppercase mono, NO numbers
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isTabHighlight ? '#7EFFB2' : '#3DFF8A';
  ctx.font = '600 21px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const titleUpper = p.title.toUpperCase();
  let cursorX = titleX;
  const tracking = 1.15;
  for (const ch of titleUpper) {
    ctx.fillText(ch, cursorX, tabH * 0.5 + 1);
    cursorX += ctx.measureText(ch).width + tracking;
  }

  // Short DESCRIPTION (only body content — no stack chips, no highlight chips, no numbers)
  ctx.fillStyle = '#D4D4D4';
  ctx.font = '400 18.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textBaseline = 'top';
  wrapCanvasText(ctx, p.description, 24, 96, LOGICAL_CARD_W - 48, 28, 5);

  // Bottom buttons ONLY when links.live or links.repo exist
  const buttons: CardButtonHotspot[] = [];
  const hasLinks = Boolean(p.links.live || p.links.repo);

  if (hasLinks) {
    ctx.fillStyle = 'rgba(242, 242, 242, 0.14)';
    ctx.fillRect(24, 264, LOGICAL_CARD_W - 48, 1);

    let bx = 24;
    const by = 278;
    const bh = 38;

    const drawBtn = (label: string, url: string, kind: 'live' | 'repo'): void => {
      const idx = buttons.length;
      const isBtnHover = isReading && activeBtn === idx;
      const isLive = kind === 'live';

      ctx.font = '500 15px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
      const labelW = ctx.measureText(label).width;
      const bw = Math.ceil(labelW + 30);

      if (isBtnHover) {
        ctx.fillStyle = isLive ? '#3DFF8A' : 'rgba(61, 255, 138, 0.12)';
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

  card.buttons = buttons;
  card.frontTex.needsUpdate = true;
}

export function mountProjects3DScene(
  stageEl: HTMLElement,
  categories: readonly PopulatedProjectCategory[],
  callbacks: Projects3DCallbacks,
): Projects3DHandle | null {
  const cfg = CONFIG.cardDeck.scene3d;
  const copy = CONTENT.projectsSection;

  // Build canvas + UI overlays inside stageEl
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

  const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new Scene();
  const camera = new PerspectiveCamera(cfg.fovDeg, 16 / 10, 0.1, 60);
  camera.position.set(0, cfg.camPosY, cfg.camPosZ);
  camera.lookAt(0, cfg.camLookY, 0);

  // Real studio lighting + shadow casting + pointer-following light while reading
  const ambientLight = new AmbientLight(0xffffff, 0.48);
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
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.035;
  scene.add(keyLight);

  const rimLight = new DirectionalLight(0xe4e8f0, 0.24);
  rimLight.position.set(-5.5, 3.6, -4.5);
  scene.add(rimLight);

  const pointerLight = new PointLight(0xffffff, 0, 14);
  scene.add(pointerLight);

  // Shared disposable assets
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const lidTex = track(createLidTexture(maxAnisotropy, false));
  const lidUnderTex = track(createLidTexture(maxAnisotropy, true));
  const leftTex = track(createSideWallTexture('#131313', '#0b0b0b', 0.44, false, maxAnisotropy));
  const rightTex = track(createSideWallTexture('#101010', '#070707', 0.46, false, maxAnisotropy));
  const backTex = track(createSideWallTexture('#0a0a0a', '#050505', 0.36, true, maxAnisotropy));
  const floorTex = track(createFloorDotTexture(maxAnisotropy));
  const trayPlateTex = track(createTrayPlateTexture(maxAnisotropy));
  const cardBackTex = track(createCardBackTexture(maxAnisotropy));

  // Shared box geometries (exact current proportions: 209 : 126 : 148)
  const BW = cfg.boxW;
  const BH = cfg.boxH;
  const BD = cfg.boxD;
  const WT = cfg.wallThickness;
  const LT = cfg.lidThickness;

  // Inset side walls & floor strictly inside outer faces so zero coplanar geometry Z-fights on the front face
  const frontBackGeo = track(new BoxGeometry(BW, BH, WT));
  const sideWallGeo = track(new BoxGeometry(WT, BH, BD - WT * 2 - 0.004));
  const bottomGeo = track(new BoxGeometry(BW - WT * 2 - 0.004, WT, BD - WT * 2 - 0.004));
  const lidGeo = track(new BoxGeometry(BW + 0.006, LT, BD + 0.006));
  const lidUnderGeo = track(new PlaneGeometry(BW - 0.01, BD - 0.01));
  const focusOutlineGeo = track(new EdgesGeometry(track(new BoxGeometry(BW + 0.03, BH + 0.04, BD + 0.03))));
  const focusOutlineMat = track(
    new LineBasicMaterial({
      color: COLOR_EDGE_FOCUS.clone(),
      transparent: true,
      opacity: 0.95,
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

  // Build category boxes + one persistent 3D card mesh per project
  categories.forEach((groupData, boxIndex) => {
    const root = new Group();
    const wallMaterials: MeshStandardMaterial[] = [];
    const hitMeshes: Mesh[] = [];

    // Single green focus outline per box (hidden at rest = 0 draw calls until keyboard-focused)
    const focusOutline = new LineSegments(focusOutlineGeo, focusOutlineMat);
    focusOutline.visible = false;
    root.add(focusOutline);

    // Front wall with custom fidelity texture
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

    // Single-material walls = 1 draw call per wall (down from 6 groups per wall)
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

    // Front wall (receiveShadow=false prevents shadow-map texel shimmer on the front face during idle bob)
    addWall(frontBackGeo, frontFaceMat, 0, 0, BD * 0.5 - WT * 0.5, false, false);
    // Back wall
    addWall(frontBackGeo, backFaceMat, 0, 0, -BD * 0.5 + WT * 0.5, false, true);
    // Left wall (strictly between front and back walls — zero coplanar Z-fighting)
    addWall(sideWallGeo, leftFaceMat, -BW * 0.5 + WT * 0.5, 0, 0, false, true);
    // Right wall
    addWall(sideWallGeo, rightFaceMat, BW * 0.5 - WT * 0.5, 0, 0, false, true);
    // Bottom floor (strictly inside all 4 walls — zero coplanar Z-fighting)
    addWall(bottomGeo, floorFaceMat, 0, -BH * 0.5 + WT * 0.5, 0, false, true);

    // Back-hinged lid group seated cleanly on top of the box rim (zero intersection with top wall edges)
    const hinge = new Group();
    hinge.position.set(0, BH * 0.5, -BD * 0.5);
    root.add(hinge);

    addWall(lidGeo, lidFaceMat, 0, LT * 0.5 + 0.002, BD * 0.5, true, true, hinge);

    // Separate underside plane for open lid (hidden while closed = 0 extra draw calls on shelf)
    const lidUnderMesh = new Mesh(lidUnderGeo, lidUnderMat);
    lidUnderMesh.rotation.x = Math.PI * 0.5;
    lidUnderMesh.position.set(0, 0.001, BD * 0.5);
    lidUnderMesh.visible = false;
    lidUnderMesh.userData.boxIndex = boxIndex;
    hinge.add(lidUnderMesh);

    // ONE persistent card mesh per project
    const cards: CardRuntime[] = groupData.projects.map((project, folderIndex) => {
      const cardCanvas = document.createElement('canvas');
      cardCanvas.width = cfg.cardTextureW;
      cardCanvas.height = cfg.cardTextureH;
      const cardTex = track(new CanvasTexture(cardCanvas));
      cardTex.colorSpace = SRGBColorSpace;
      cardTex.anisotropy = maxAnisotropy;

      const sideMat = track(
        new MeshStandardMaterial({
          color: 0x2c2c2c,
          roughness: 0.45,
          metalness: 0.28,
        }),
      );
      const frontMat = track(
        new MeshStandardMaterial({
          map: cardTex,
          emissive: 0xffffff,
          emissiveMap: cardTex,
          emissiveIntensity: 0.46,
          roughness: 0.5,
          metalness: 0.08,
        }),
      );
      const backMat = track(
        new MeshStandardMaterial({
          map: cardBackTex,
          emissive: 0xffffff,
          emissiveMap: cardBackTex,
          emissiveIntensity: 0.35,
          roughness: 0.72,
          metalness: 0.1,
        }),
      );

      const cardGeo = track(new BoxGeometry(cfg.cardW, cfg.cardH, cfg.cardT));
      const cardMesh = new Mesh(cardGeo, [sideMat, sideMat, sideMat, sideMat, frontMat, backMat]);
      cardMesh.castShadow = true;
      cardMesh.receiveShadow = true;

      const runtime: CardRuntime = {
        project,
        mesh: cardMesh,
        geometry: cardGeo,
        frontCanvas: cardCanvas,
        frontTex: cardTex,
        frontMat,
        sideMat,
        backMat,
        homeBoxIndex: boxIndex,
        homeFolderIndex: folderIndex,
        baseDimensions: { w: cfg.cardW, h: cfg.cardH, t: cfg.cardT },
        location: 'box',
        busy: false,
        hoveredBtn: -1,
        focusedBtn: -1,
        tabHovered: false,
        tabFocused: false,
        trayFocused: false,
        buttons: [],
        trayOffX: 0,
        trayOffZ: 0,
        trayYaw: 0,
        drawKey: '',
      };

      cardMesh.userData = {
        card: true,
        projectId: project.id,
        title: project.title,
        dimensions: runtime.baseDimensions,
        runtime,
      };

      drawCardFace(runtime, true);

      // Start tucked cleanly inside closed box
      cardMesh.position.set(0, -0.02, BD * 0.5 - 0.24 - folderIndex * cfg.folderStepZ);
      cardMesh.visible = false;
      root.add(cardMesh);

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
      openAtMs: 0,
      hovered: false,
      focused: false,
      frontStateKey: '0|0',
    });
  });

  // Small tray at bottom-right in front of carousel row (~1.25x card footprint at trayScale)
  const trayGroup = new Group();
  trayGroup.position.set(3.5, cfg.trayY, cfg.trayZ);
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
    new LineBasicMaterial({
      color: 0x7a7a7a,
      transparent: true,
      opacity: 0,
    }),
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
      if (state === 'shelf') {
        carouselTarget = i;
      }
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

  // Explicit 8-state machine & runtime state
  let state: SceneState = 'shelf';
  let selectedIndex: number | null = null;
  let readingCard: CardRuntime | null = null;
  let trayCards: CardRuntime[] = [];
  let queuedAction: QueuedAction = null;
  let lastOpenerEl: HTMLElement | null = null;

  let carouselTarget = 0;
  let carouselPos = 0;
  let carouselVel = 0;
  let revealProgress = 1;
  let isNearViewport = true;
  let isTabHidden = document.hidden;
  let isDestroyed = false;
  let fidelityInspectMode = false;
  let canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  let stateTimerId: number | null = null;
  const resetTimers: number[] = [];
  const activeFlights: ActiveFlight[] = [];

  // Reusable scratch math objects (zero allocations in render tick)
  const raycaster = new Raycaster();
  const pointerNdc = new Vector2();
  const ptrNorm = { x: 0, y: 0 };
  const tilt = { x: 0, y: 0 };
  const readPos = new Vector3(0, 0.8, 4.6);
  const readQuat = new Quaternion();
  const identityQuat = new Quaternion();
  const tmpVec = new Vector3();
  const tmpVec2 = new Vector3();
  const tmpQuat = new Quaternion();
  const tmpEuler = new Euler();
  const dummyObj = new Object3D();
  const camDir = new Vector3();
  let trayOpacity = 0;
  let elapsedSec = 0;
  let lastHint = '';
  let traySpreadCount = 0;

  // Pointer drag state
  let downState: { x: number; lx: number; lastMs: number; pointerId: number } | null = null;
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

  function updateBoxFrontVisual(box: BoxRuntime): void {
    const nextKey = `${box.hovered ? 1 : 0}|${box.focused ? 1 : 0}`;
    if (box.frontStateKey !== nextKey) {
      box.frontStateKey = nextKey;
      paintBoxFrontWall(box.frontCanvas, box.groupData.category.label, box.hovered, box.focused);
      box.frontTex.needsUpdate = true;
    }
    box.focusOutline.visible = box.focused;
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
        drawCardFace(card);
      });
      btn.addEventListener('blur', () => {
        card.trayFocused = false;
        drawCardFace(card);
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

    // Category buttons in sr-only control layer
    boxA11yBtns.forEach((btn, i) => {
      const isSelected = selectedIndex === i && state !== 'shelf' && state !== 'resetting';
      const canOpen = state === 'shelf' && interactive;
      btn.setAttribute('aria-expanded', isSelected ? 'true' : 'false');
      btn.disabled = !canOpen;
      btn.tabIndex = canOpen ? 0 : -1;
    });

    // Project buttons in sr-only control layer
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

    // Dynamic hint text under heading (all copy from content.ts)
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

    // Dataset attributes for clean observability / verification
    stageEl.dataset.sceneState = state;
    stageEl.dataset.centeredBox = String(activeIdx);
    stageEl.dataset.selectedBox = selectedIndex === null ? '' : String(selectedIndex);
    stageEl.dataset.readingId = readingCard?.project.id ?? '';
    stageEl.dataset.trayIds = trayCards.map((c) => c.project.id).join(',');
  }

  function computeCameraAndLayout(): void {
    const w = stageEl.clientWidth || 1000;
    const h = stageEl.clientHeight || cfg.stageMinHeightPx;
    if (w <= 0 || h <= 0) return;

    renderer.setSize(w, h, false);
    const aspect = w / h;
    camera.aspect = aspect;

    // Pull camera back on narrower desktop/portrait tablet viewports (e.g. 820x1180) so cards & tray never clip
    const narrowFactor = aspect < 1.55 ? lerp(1, 1.55 / Math.max(0.62, aspect), 0.62) : 1;
    camera.position.set(0, cfg.camPosY * (0.9 + 0.1 * narrowFactor), cfg.camPosZ * narrowFactor);
    camera.lookAt(0, cfg.camLookY, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    // Compute exact screen-centered READ position along the camera's forward axis
    camera.getWorldDirection(camDir);
    const readDist = cfg.readDistanceFromCam * narrowFactor;
    readPos.copy(camera.position).addScaledVector(camDir, readDist);

    dummyObj.position.copy(readPos);
    dummyObj.lookAt(camera.position);
    readQuat.copy(dummyObj.quaternion);

    // Position the tray bottom-right IN FRONT of the carousel row, safely clear of the 60px right ruler rail
    const distToTray = Math.max(2, camera.position.z - cfg.trayZ);
    const halfH = Math.tan((cfg.fovDeg * Math.PI) / 360) * distToTray;
    const halfW = halfH * aspect;
    const trayHalfFootprintX = cfg.trayW * 0.56;
    const railGuardFraction = document.documentElement.classList.contains('has-page-ruler')
      ? Math.max(0.76, 1 - (CONFIG.ruler.railWidthPx + 20) / Math.max(320, w))
      : 0.96;
    const trayX = clamp(halfW * railGuardFraction - trayHalfFootprintX - 0.3, 1.15, 4.15);
    const trayY = Math.max(-halfH + 0.52, cfg.trayY);
    trayGroup.position.set(trayX, trayY, cfg.trayZ);
    trayGroup.updateMatrixWorld(true);
  }

  function startFlight(
    card: CardRuntime,
    durationSec: number,
    update: (t: number) => void,
    done: () => void,
  ): void {
    // Never start a second animation on the same card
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
    return cfg.trayH * 0.5 + cfg.cardT * cfg.trayScale * 0.5 + capped * (cfg.cardT * cfg.trayScale + 0.008);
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
    carouselTarget = index;
    state = 'selecting';
    box.hovered = false;
    updateBoxFrontVisual(box);
    box.openAtMs = performance.now() + 360;

    // Make in-box cards visible so they can rise staggered once lid clears
    for (const c of box.cards) {
      if (c.location === 'box') {
        c.mesh.visible = true;
      }
    }

    syncControlsAndA11y();
    if (shouldMoveFocus) {
      backBtn.focus({ preventScroll: true });
    }
    callbacks.announce(`${box.groupData.category.label} ${copy.openedAnnouncementSuffix}`);

    // Lid overshoot -> settle timing matching current implementation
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
      // Smoothly repack remaining cards on tray
      trayCards.forEach((tc, idx) => {
        if (!tc.busy) {
          tc.mesh.position.y = getTrayLayerLocalY(idx);
        }
      });
    }

    card.tabHovered = false;
    card.tabFocused = false;
    card.trayFocused = false;
    card.hoveredBtn = -1;
    card.focusedBtn = -1;
    card.location = 'reading';
    card.mesh.visible = true;
    drawCardFace(card, true);

    readingCard = card;
    state = 'opening';
    syncControlsAndA11y();
    if (shouldMoveFocus) {
      backBtn.focus({ preventScroll: true });
    }
    callbacks.announce(`${card.project.title} ${copy.openedAnnouncementSuffix}`);

    // Preserve world transform when moving from box or tray to scene root
    scene.attach(card.mesh);
    const p0 = card.mesh.position.clone();
    const q0 = card.mesh.quaternion.clone();
    const s0 = card.mesh.scale.x;

    // Target reading pose: angled slightly in 3D, facing camera, NO flip and NO spin
    const targetQuat = readQuat
      .clone()
      .multiply(new Quaternion().setFromEuler(new Euler(cfg.readRestPitchRad, cfg.readRestYawRad, 0)));
    const targetScale = cfg.readScale;
    const dur = fromTray ? cfg.reopenDurationSec : cfg.openArcDurationSec;
    const arcH = fromTray ? cfg.openArcHeight * 1.15 : cfg.openArcHeight;

    tilt.x = 0;
    tilt.y = 0;

    startFlight(
      card,
      dur,
      (t) => {
        const e = easeInOutCubic(t);
        card.mesh.position.lerpVectors(p0, readPos, e);
        card.mesh.position.y += Math.sin(Math.PI * t) * arcH;
        card.mesh.quaternion.copy(q0).slerp(targetQuat, e);
        card.mesh.scale.setScalar(lerp(s0, targetScale, e));
      },
      () => {
        if (state !== 'opening' || readingCard !== card) return;
        card.mesh.position.copy(readPos);
        card.mesh.quaternion.copy(targetQuat);
        card.mesh.scale.setScalar(targetScale);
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
    state = 'throwing';
    syncControlsAndA11y();

    scene.attach(card.mesh);
    const p0 = card.mesh.position.clone();
    const q0 = card.mesh.quaternion.clone();
    const s0 = card.mesh.scale.x;

    // Slight alternating random offset & yaw on top of tray pile so stacked layers show clearly
    const sign = traySpreadCount % 2 === 0 ? 1 : -1;
    traySpreadCount += 1;
    const layerIdx = trayCards.length;
    card.trayOffX = sign * (0.025 + Math.random() * 0.065);
    card.trayOffZ = (Math.random() - 0.5) * 0.1;
    card.trayYaw = sign * (0.04 + Math.random() * 0.12);
    const localY = getTrayLayerLocalY(layerIdx);

    trayGroup.updateMatrixWorld(true);
    const localLand = new Vector3(card.trayOffX, localY, card.trayOffZ);
    const worldLand = trayGroup.localToWorld(localLand.clone());
    const trayWorldQ = new Quaternion();
    trayGroup.getWorldQuaternion(trayWorldQ);
    const localFlatQ = new Quaternion().setFromEuler(new Euler(-Math.PI * 0.5, card.trayYaw, 0, 'YXZ'));
    const worldFlatQ = trayWorldQ.clone().multiply(localFlatQ);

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
          // Phase 1: short upward hop
          const u = easeOutCubic(t / hopFrac);
          card.mesh.position.lerpVectors(p0, hopPos, u);
          card.mesh.scale.setScalar(lerp(s0, s0 * 0.96, u));
        } else if (t <= arcEndFrac) {
          // Phase 2: smooth parabolic arc to tray (NO flip/spin)
          const u = (t - hopFrac) / (arcEndFrac - hopFrac);
          const e = easeInOutCubic(u);
          card.mesh.position.lerpVectors(hopPos, worldLand, e);
          card.mesh.position.y += Math.sin(Math.PI * u) * cfg.throwArcHeight;
          card.mesh.quaternion.copy(q0).slerp(worldFlatQ, easeInOutCubic(u));
          card.mesh.scale.setScalar(lerp(s0 * 0.96, cfg.trayScale, e));
        } else {
          // Touchdown dust puff + tiny damped physical settle
          if (!dustFired) {
            dustFired = true;
            if (cfg.landDust && !isTabHidden && isNearViewport) {
              const pt = projectWorldToViewport(worldLand);
              callbacks.onTrayLandDust({ x: pt.x, y: pt.y, count: cfg.landDustCount });
            }
          }
          const u = (t - arcEndFrac) / settleFrac;
          const bounce = Math.sin(u * Math.PI * 2) * Math.exp(-u * 3.8) * 0.045;
          card.mesh.position.copy(worldLand);
          card.mesh.position.y += Math.max(-0.012, bounce);
          card.mesh.quaternion.copy(worldFlatQ);
          card.mesh.scale.setScalar(cfg.trayScale * (1 + bounce * 0.35));
        }
      },
      () => {
        card.location = 'tray';
        drawCardFace(card, true);
        trayGroup.attach(card.mesh);
        card.mesh.position.set(card.trayOffX, localY, card.trayOffZ);
        card.mesh.quaternion.copy(localFlatQ);
        card.mesh.scale.setScalar(cfg.trayScale);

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
      // Lower folders first, then close lid cleanly
      box.openAtMs = Number.POSITIVE_INFINITY;
      stateTimerId = window.setTimeout(() => {
        if (state !== 'deselecting') return;
        box.lidTarget = 0;
        stateTimerId = window.setTimeout(() => {
          if (state !== 'deselecting') return;
          stateTimerId = null;
          for (const c of box.cards) {
            if (c.location === 'box') {
              c.mesh.visible = false;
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

    for (const box of boxes) {
      box.openAtMs = Number.POSITIVE_INFINITY;
      box.lidTarget = 0;
      box.hovered = false;
      updateBoxFrontVisual(box);
    }

    syncControlsAndA11y();
    callbacks.announce(copy.resetAnnouncement);

    // Quick staggered return flight (<= 0.58s total regardless of card count)
    const count = toReturn.length;
    const totalBudgetSec = cfg.resetMaxTotalSec;
    const flyDur = Math.min(0.36, totalBudgetSec * 0.66);
    const staggerSec =
      count <= 1 ? 0 : Math.min(0.045, Math.max(0, totalBudgetSec - flyDur) / (count - 1));

    let remaining = count;
    const finishReset = (): void => {
      if (state !== 'resetting') return;
      for (const box of boxes) {
        for (const c of box.cards) {
          c.location = 'box';
          c.busy = false;
          c.hoveredBtn = -1;
          c.focusedBtn = -1;
          c.tabHovered = false;
          c.tabFocused = false;
          c.trayFocused = false;
          drawCardFace(c, true);
          box.root.attach(c.mesh);
          c.mesh.position.set(0, -0.02, BD * 0.5 - 0.24 - c.homeFolderIndex * cfg.folderStepZ);
          c.mesh.quaternion.copy(identityQuat);
          c.mesh.scale.setScalar(1);
          c.mesh.visible = false;
        }
      }
      state = 'shelf';
      syncControlsAndA11y();
      if (prevSelected !== null) {
        boxA11yBtns[prevSelected]?.focus({ preventScroll: true });
      }
    };

    if (count === 0) {
      stateTimerId = window.setTimeout(finishReset, Math.round(totalBudgetSec * 650));
      return;
    }

    toReturn.forEach((card, i) => {
      const delayMs = Math.round(i * staggerSec * 1000);
      const tid = window.setTimeout(() => {
        if (isDestroyed) return;
        const homeBox = boxes[card.homeBoxIndex];
        if (!homeBox) {
          remaining--;
          if (remaining <= 0) finishReset();
          return;
        }
        scene.attach(card.mesh);
        const p0 = card.mesh.position.clone();
        const q0 = card.mesh.quaternion.clone();
        const s0 = card.mesh.scale.x;

        startFlight(
          card,
          flyDur,
          (t) => {
            homeBox.root.updateMatrixWorld(true);
            const targetWorld = homeBox.root.localToWorld(
              tmpVec.set(0, 0.15, BD * 0.5 - 0.24 - card.homeFolderIndex * cfg.folderStepZ),
            );
            const targetQ = homeBox.root.getWorldQuaternion(tmpQuat);
            const targetScale = homeBox.root.scale.x;

            const e = easeInOutCubic(t);
            card.mesh.position.lerpVectors(p0, targetWorld, e);
            card.mesh.position.y += Math.sin(Math.PI * t) * 0.65;
            card.mesh.quaternion.copy(q0).slerp(targetQ, e);
            card.mesh.scale.setScalar(lerp(s0, targetScale, e));
          },
          () => {
            card.location = 'box';
            homeBox.root.attach(card.mesh);
            card.mesh.position.set(0, -0.02, BD * 0.5 - 0.24 - card.homeFolderIndex * cfg.folderStepZ);
            card.mesh.quaternion.copy(identityQuat);
            card.mesh.scale.setScalar(1);
            card.mesh.visible = false;
            remaining--;
            if (remaining <= 0) {
              finishReset();
            }
          },
        );
      }, delayMs);
      resetTimers.push(tid);
    });
  }

  function restoreFocusAfterBack(): void {
    if (lastOpenerEl && document.contains(lastOpenerEl) && !(lastOpenerEl as HTMLButtonElement).disabled) {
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

  // Public state-machine request entrypoints (rapid clicks keep only the last request)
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
    } else if (state === 'selecting' || state === 'opening' || state === 'throwing' || state === 'deselecting') {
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

  // Raycast picking & button UV hit test
  function raycastList(clientX: number, clientY: number, objects: Object3D[]) {
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    pointerNdc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(objects, false);
    return hits[0] ?? null;
  }

  function getButtonHitIndex(card: CardRuntime, hit: ReturnType<typeof raycastList>): number {
    if (!hit || !hit.face || hit.face.materialIndex !== 4 || !hit.uv) return -1;
    const cx = hit.uv.x * LOGICAL_CARD_W;
    const cy = (1 - hit.uv.y) * LOGICAL_CARD_H;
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
    | { readonly type: 'tray'; readonly card: CardRuntime }
    | { readonly type: 'box'; readonly boxIndex: number }
    | { readonly type: 'bg' };

  function hitTest(clientX: number, clientY: number): HitResult {
    if (readingCard && state === 'reading') {
      const h = raycastList(clientX, clientY, [readingCard.mesh]);
      if (h) {
        return { type: 'reading', card: readingCard, btnIdx: getButtonHitIndex(readingCard, h) };
      }
    }

    if (selectedIndex !== null && (state === 'selected' || state === 'reading' || state === 'opening' || state === 'throwing')) {
      const inBoxMeshes = boxes[selectedIndex]!.cards
        .filter((c) => c.location === 'box' && c.mesh.visible)
        .map((c) => c.mesh);
      if (inBoxMeshes.length > 0) {
        const h = raycastList(clientX, clientY, inBoxMeshes);
        if (h) {
          const rt = h.object.userData.runtime as CardRuntime | undefined;
          if (rt) return { type: 'folder', card: rt };
        }
      }
    }

    if (trayCards.length > 0 && state !== 'resetting') {
      const trayMeshes = trayCards.filter((c) => !c.busy).map((c) => c.mesh);
      if (trayMeshes.length > 0) {
        const h = raycastList(clientX, clientY, trayMeshes);
        if (h) {
          const rt = h.object.userData.runtime as CardRuntime | undefined;
          if (rt) return { type: 'tray', card: rt };
        }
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
    if (readingCard && readingCard.hoveredBtn !== -1) {
      readingCard.hoveredBtn = -1;
      drawCardFace(readingCard);
    }
    for (const c of allCards) {
      if (c.tabHovered) {
        c.tabHovered = false;
        drawCardFace(c);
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
    downState = { x: ev.clientX, lx: ev.clientX, lastMs: performance.now(), pointerId: ev.pointerId };
    isDraggingCarousel = false;
    carouselVel = 0;
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      // ignore synthetic events without active pointerId
    }
  };

  const handlePointerMove = (ev: PointerEvent): void => {
    const r = canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      ptrNorm.x = clamp(((ev.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      ptrNorm.y = clamp(((ev.clientY - r.top) / r.height) * 2 - 1, -1, 1);
    }

    if (downState && downState.pointerId === ev.pointerId && state === 'shelf' && selectedIndex === null && boxes.length > 1) {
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

    // Update reading button hover
    if (readingCard) {
      const nextBtn = hit.type === 'reading' ? hit.btnIdx : -1;
      if (nextBtn !== readingCard.hoveredBtn) {
        readingCard.hoveredBtn = nextBtn;
        drawCardFace(readingCard);
      }
    }

    // Update archive folder tab hover
    const hoveredFolder = hit.type === 'folder' ? hit.card : null;
    for (const c of allCards) {
      const nextHov = c === hoveredFolder;
      if (c.tabHovered !== nextHov) {
        c.tabHovered = nextHov;
        drawCardFace(c);
      }
    }

    // Update centered box hover (lifts lid slightly)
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
    downState = null;
    isDraggingCarousel = false;
    try {
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
    } catch {
      // ignore
    }

    if (wasDrag) {
      canvas.style.cursor = 'default';
      // Inertia projection before snapping cleanly to an integer box index
      const inertiaOffset = staleMs < 85 ? clamp(carouselVel * 0.18, -1.1, 1.1) : 0;
      carouselTarget = clamp(Math.round(carouselPos + inertiaOffset), 0, Math.max(0, boxes.length - 1));
      carouselVel = 0;
      syncControlsAndA11y();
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
        const focusedCardIdx = inBox.findIndex((c) => projectA11yBtns.get(c.project.id) === document.activeElement);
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

  // Redraw typography textures once self-hosted fonts finish loading
  void document.fonts?.ready.then(() => {
    if (isDestroyed) return;
    for (const b of boxes) {
      paintBoxFrontWall(b.frontCanvas, b.groupData.category.label, b.hovered, b.focused);
      b.frontTex.needsUpdate = true;
    }
    for (const c of allCards) {
      drawCardFace(c, true);
    }
  });

  function setBoxOpacity(box: BoxRuntime, nextOp: number): void {
    const clamped = clamp(nextOp, 0, 1);
    if (Math.abs(clamped - box.lastAppliedOpacity) < 0.004) return;
    box.lastAppliedOpacity = clamped;
    const isOpaque = clamped >= 0.99;
    for (const m of box.wallMaterials) {
      m.transparent = !isOpaque;
      m.opacity = clamped;
      m.depthWrite = clamped > 0.1;
    }
  }

  // Single frame-rate independent update & render tick driven from shared gsap.ticker
  const tickScene = (_time: number, deltaMs: number): void => {
    if (isDestroyed || isTabHidden || !isNearViewport || fidelityInspectMode) return;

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

    // Smoothly ease carousel position toward target index (frame-rate independent)
    if (!isDraggingCarousel) {
      const kPos = dampFactor(8.5, dt);
      carouselPos += (carouselTarget - carouselPos) * kPos;
      if (Math.abs(carouselTarget - carouselPos) < 0.0005) {
        carouselPos = carouselTarget;
      }
    }

    const hasOpenBox = selectedIndex !== null && state !== 'shelf' && state !== 'deselecting' && state !== 'resetting';
    const isReadingMode = state === 'reading' || state === 'opening';
    const kBox = dampFactor(7.2, dt);
    const kLid = dampFactor(5.6, dt);
    const kFolder = dampFactor(8.2, dt);

    // Update every category box & its in-box archive folders
    for (const box of boxes) {
      const isSel = selectedIndex === box.index && hasOpenBox;
      const d = box.index - carouselPos;
      const ad = Math.min(1, Math.abs(d));

      // Scroll build-in: travel up from below with subtle per-box parallax (nearer slightly faster), opacity >= 0.85
      const parallaxDelay = Math.min(0.2, Math.abs(d) * 0.075);
      const localRev = clamp((revealProgress - parallaxDelay) / Math.max(0.2, 1 - parallaxDelay), 0, 1);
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
        ty = (isReadingMode ? cfg.selectedReadingY : cfg.selectedY) + revealOffsetY;
        tz = isReadingMode ? cfg.selectedReadingZ : cfg.selectedZ;
        rx = cfg.selectedRotX;
        ry = 0;
        ts = isReadingMode ? cfg.selectedScale * 0.92 : cfg.selectedScale;
        targetOp = isReadingMode ? 0.78 : 1;
      } else {
        const spread = hasOpenBox ? cfg.dimmedSpreadMultiplier : 1;
        const bob = Math.sin(elapsedSec * 0.72 + box.phase) * cfg.idleBobAmp;
        tx = d * cfg.carouselSpacing * spread;
        ty = cfg.carouselBaseY + bob + revealOffsetY;
        tz = -Math.min(cfg.sideDepthMax, Math.abs(d)) * cfg.sideDepthPerStep - (hasOpenBox ? 1.05 : 0);
        rx = 0.08 + Math.sin(elapsedSec * 0.58 + box.phase) * 0.015;
        ry = clamp(-d * cfg.sideYawFactor, -cfg.sideYawClamp, cfg.sideYawClamp);
        ts = lerp(cfg.focusScale, cfg.sideScaleMin, ad);
        targetOp = hasOpenBox ? cfg.dimmedBoxOpacity : lerp(1, cfg.sideOpacityMin, ad);
      }

      box.root.position.x += (tx - box.root.position.x) * kBox;
      box.root.position.y += (ty - box.root.position.y) * kBox;
      box.root.position.z += (tz - box.root.position.z) * kBox;
      box.root.rotation.x += (rx - box.root.rotation.x) * kBox;
      box.root.rotation.y += (ry - box.root.rotation.y) * kBox;
      box.root.scale.setScalar(box.root.scale.x + (ts - box.root.scale.x) * kBox);

      // Lid target angle: open when selected, slight hover peek when centered on shelf, else 0
      const desiredLid = isSel
        ? box.lidTarget
        : state === 'shelf' && (box.hovered || box.focused)
          ? cfg.lidHoverRad
          : 0;
      box.lidCurrent += (desiredLid - box.lidCurrent) * kLid;
      box.hinge.rotation.x = box.lidCurrent;
      box.lidUnderMesh.visible = box.lidCurrent < -0.05;

      const finalOp = targetOp * revealOpMult;
      box.opacity += (finalOp - box.opacity) * kBox;
      setBoxOpacity(box, box.opacity);

      // Update tightly packed archive folders inside the box
      const inBoxCards = box.cards.filter((c) => c.location === 'box' && !c.busy);
      const count = inBoxCards.length;
      const maxDepthSpan = Math.max(0.2, BD - 0.42);
      const stepZ = count <= 1 ? 0 : Math.min(cfg.folderStepZ, maxDepthSpan / (count - 1));
      const frontZ = BD * 0.5 - 0.24;

      inBoxCards.forEach((card, rank) => {
        const shouldRise = isSel && nowMs >= box.openAtMs + rank * cfg.folderRiseStaggerMs;
        const hoverExtra = shouldRise && (card.tabHovered || card.tabFocused) ? cfg.folderHoverLift : 0;
        const peekY = shouldRise
          ? BH * 0.5 - cfg.cardH * 0.5 + cfg.folderFrontPeek + rank * cfg.folderStepY + hoverExtra
          : -0.02;
        const slotZ = frontZ - rank * stepZ;

        if (shouldRise) {
          card.mesh.visible = true;
        }

        card.mesh.position.x += (0 - card.mesh.position.x) * kFolder;
        card.mesh.position.y += (peekY - card.mesh.position.y) * kFolder;
        card.mesh.position.z += (slotZ - card.mesh.position.z) * kFolder;
        card.mesh.quaternion.slerp(identityQuat, kFolder);
        card.mesh.scale.setScalar(card.mesh.scale.x + (1 - card.mesh.scale.x) * kFolder);
      });
    }

    // Living 3D pose on settled reading card (angled rest, pointer tilt, idle breathing, pointer light)
    if (readingCard && !readingCard.busy && state === 'reading') {
      const kTilt = dampFactor(5.5, dt);
      const targetTiltX = canHover ? ptrNorm.y * cfg.readMaxTiltPitchRad : 0;
      const targetTiltY = canHover ? ptrNorm.x * cfg.readMaxTiltYawRad : 0;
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
      tmpQuat.copy(readQuat).multiply(new Quaternion().setFromEuler(tmpEuler));

      const kRead = dampFactor(8.5, dt);
      readingCard.mesh.quaternion.slerp(tmpQuat, kRead);
      tmpVec.set(readPos.x, readPos.y + breathPosY, readPos.z);
      readingCard.mesh.position.lerp(tmpVec, kRead);
      readingCard.mesh.scale.setScalar(
        readingCard.mesh.scale.x + (cfg.readScale - readingCard.mesh.scale.x) * kRead,
      );

      // Soft point light follows pointer across the reading card
      const targetLightIntensity = 1.15;
      pointerLight.intensity += (targetLightIntensity - pointerLight.intensity) * dampFactor(6, dt);
      pointerLight.position.set(
        readPos.x + (canHover ? ptrNorm.x * 2.5 : 0.6),
        readPos.y - (canHover ? ptrNorm.y * 1.6 : 0) + 0.75,
        readPos.z + 2.3,
      );
    } else {
      pointerLight.intensity += (0 - pointerLight.intensity) * dampFactor(6, dt);
    }

    // Tray visibility fade (visible when a box is selected, tray holds cards, or a card is reading/throwing)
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

    renderer.render(scene, camera);
  };

  gsap.ticker.add(tickScene);

  // Initial layout, snap positions & first render
  computeCameraAndLayout();
  syncControlsAndA11y();
  renderer.render(scene, camera);

  // Read-only test & identity verification handle (non-global, scoped on stageEl)
  const debugHandle = {
    getState: () => state,
    getCarouselPos: () => ({ target: carouselTarget, pos: carouselPos }),
    getBoxCount: () => boxes.length,
    getReadingCard: () =>
      readingCard
        ? {
            mesh: readingCard.mesh,
            id: readingCard.project.id,
            title: readingCard.project.title,
            dimensions: readingCard.baseDimensions,
            scale: readingCard.mesh.scale.x,
            buttons: readingCard.buttons,
          }
        : null,
    getTrayCards: () =>
      trayCards.map((c) => ({
        mesh: c.mesh,
        id: c.project.id,
        title: c.project.title,
        dimensions: c.baseDimensions,
        localY: c.mesh.position.y,
        scale: c.mesh.scale.x,
      })),
    getAllCardMeshes: () =>
      allCards.map((c) => ({
        mesh: c.mesh,
        id: c.project.id,
        title: c.project.title,
        location: c.location,
        dimensions: c.baseDimensions,
      })),
    // Helper to position camera / inspect single box at exact fidelity angle
    setFidelityInspectAngle: (enabled: boolean) => {
      fidelityInspectMode = enabled;
      const box = boxes[0];
      if (!box) return;
      if (enabled) {
        carouselTarget = 0;
        carouselPos = 0;
        box.root.position.set(0, 0.25, 1.35);
        box.root.rotation.set(0.14, 0.24, 0);
        box.root.scale.setScalar(1.06);
        box.hinge.rotation.x = 0;
        setBoxOpacity(box, 1);
        for (let i = 1; i < boxes.length; i++) boxes[i]!.root.visible = false;
        renderer.render(scene, camera);
      } else {
        for (let i = 1; i < boxes.length; i++) boxes[i]!.root.visible = true;
      }
    },
    // Helper to trigger actions cleanly in automated verification tests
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
    },
    setButtonHover: (idx: number) => {
      if (readingCard) {
        readingCard.hoveredBtn = idx;
        drawCardFace(readingCard, true);
        renderer.render(scene, camera);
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
