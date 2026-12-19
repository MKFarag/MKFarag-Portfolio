import gsap from 'gsap';

import { CONFIG } from '../config';
import { prefersReducedMotion } from '../utils/reducedMotion';

export interface PortraitTargetData {
  readonly count: number;
  readonly drawSize: number;
  readonly isMobile: boolean;
  readonly centerX: number;
  readonly centerY: number;
  readonly targetX: Float32Array;
  readonly targetY: Float32Array;
  readonly normX: Float32Array;
  readonly normY: Float32Array;
  readonly gray: Uint8Array;
}

export interface PixelFieldTransitionOptions {
  readonly duration?: number;
}

export interface WordBurstPayload {
  readonly originX: number;
  readonly originY: number;
  readonly targetX: Float32Array;
  readonly targetY: Float32Array;
  readonly pixelSize: number;
  readonly targetColor: string;
  readonly flightDurationSec: number;
  readonly staggerSec: number;
  readonly handoffStart: number;
  readonly onProgress: (progress: number) => void;
  readonly onComplete: () => void;
}

export interface EdgeScatterRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface ActiveScatterBurst {
  readonly count: number;
  readonly pixelSize: number;
  readonly durationSec: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly gray: Uint8Array;
  elapsedSec: number;
}

interface ActiveWordBurst {
  readonly count: number;
  readonly pixelSize: number;
  readonly targetColor: string;
  readonly isAccentTarget: boolean;
  readonly flightDurationSec: number;
  readonly totalDurationSec: number;
  readonly handoffStart: number;
  readonly startX: Float32Array;
  readonly startY: Float32Array;
  readonly ctrlX: Float32Array;
  readonly ctrlY: Float32Array;
  readonly targetX: Float32Array;
  readonly targetY: Float32Array;
  readonly delaySec: Float32Array;
  readonly onProgress: (progress: number) => void;
  readonly onComplete: () => void;
  elapsedSec: number;
}

export interface Grid4x4Summary {
  readonly count: number;
  readonly mean: number;
  readonly min: number;
  readonly max: number;
  readonly maxDevPct: number;
  readonly grid: number[][];
}

const TWO_PI = Math.PI * 2;
const SPRING_EPSILON = 0.04;
const GLOW_EPSILON = 0.004;
const GRAY_BUCKETS = 64;
const ARC_BOUND_SAMPLES = [0.2, 0.35, 0.5, 0.65, 0.8] as const;

const SIN_LUT_SIZE = 1024;
const SIN_LUT_MASK = SIN_LUT_SIZE - 1;
const SIN_LUT_SCALE = SIN_LUT_SIZE / TWO_PI;
const SIN_LUT = new Float32Array(SIN_LUT_SIZE);
for (let i = 0; i < SIN_LUT_SIZE; i++) {
  SIN_LUT[i] = Math.sin((i / SIN_LUT_SIZE) * TWO_PI);
}

const SIN_PI_LUT_SIZE = 256;
const SIN_PI_LUT = new Float32Array(SIN_PI_LUT_SIZE + 1);
for (let i = 0; i <= SIN_PI_LUT_SIZE; i++) {
  SIN_PI_LUT[i] = Math.sin((i / SIN_PI_LUT_SIZE) * Math.PI);
}

function fastSin(rad: number): number {
  return SIN_LUT[((rad * SIN_LUT_SCALE) | 0) & SIN_LUT_MASK] ?? 0;
}

// Precomputed 64-step pure grayscale hex LUT — zero string allocations during render.
const GRAY_LUT: readonly string[] = Array.from({ length: GRAY_BUCKETS }, (_, i) => {
  const v = Math.min(255, Math.round((i / (GRAY_BUCKETS - 1)) * 255));
  const h = v.toString(16).padStart(2, '0');
  return `#${h}${h}${h}`;
});

// Precomputed 256-step 32-bit packed grayscale LUT for zero-overhead ImageData rasterization.
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const GRAY_U32_LUT = new Uint32Array(256);
for (let g = 0; g < 256; g++) {
  GRAY_U32_LUT[g] = IS_LITTLE_ENDIAN
    ? ((0xff << 24) | (g << 16) | (g << 8) | g) >>> 0
    : ((g << 24) | (g << 16) | (g << 8) | 0xff) >>> 0;
}

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let rasterCanvas: HTMLCanvasElement | null = null;
let rasterCtx: CanvasRenderingContext2D | null = null;
let rasterImgData: ImageData | null = null;
let rasterBuf32: Uint32Array | null = null;
let dirtyOffsets = new Int32Array(0);
let dirtyCount = 0;
let dirtyBlockSize = 3;
let prevDirtyMinX = 0;
let prevDirtyMinY = 0;
let prevDirtyMaxX = 0;
let prevDirtyMaxY = 0;
let hasPrevDirtyBounds = false;
let staticPortraitCached = false;
let viewportW = 0;
let viewportH = 0;
let dpr = 1;
let isMobileViewport = false;
let isPaused = false;
let reducedMotion = false;
let finePointer = false;
let sceneModeActive = false;

// Accumulated pause-aware animation clock (freezes cleanly when tab is hidden — zero jumps on return).
let animTimeSec = 0;

// SINGLE OWNER OF FACE PROGRESS p in [0, 1] (0 = dispersed, 1 = assembled).
let faceProgress = 0;
const progressDriver = { value: 0 };
let progressTween: gsap.core.Tween | null = null;
let progressResolve: (() => void) | null = null;
let disperseUsesCenterFirst = false;
let progressChangeListener: ((p: number) => void) | null = null;

// Desktop pointer state
let pointerX = -9999;
let pointerY = -9999;
let pointerActive = false;

// Legacy sparse background field typed arrays (used ONLY when sceneModeActive === false to preserve exact flag-off parity).
let bgCount = 0;
let bgPixelSize: number = CONFIG.pixels.sizeDesktop;
let bgDriftOffsetX = 0;
let bgDriftOffsetY = 0;
let bgHomeX = new Float32Array(0);
let bgHomeY = new Float32Array(0);
let bgX = new Float32Array(0);
let bgY = new Float32Array(0);
let bgBaseAlpha = new Float32Array(0);
let bgPhaseX = new Float32Array(0);
let bgPhaseY = new Float32Array(0);
let bgSpeedX = new Float32Array(0);
let bgSpeedY = new Float32Array(0);
let bgFlicker = new Float32Array(0);
let bgOffsetX = new Float32Array(0);
let bgOffsetY = new Float32Array(0);
let bgVelX = new Float32Array(0);
let bgVelY = new Float32Array(0);

// Unified PixelField portrait & ambient particle typed arrays (pure grayscale, pre-sorted by luminance bucket).
let faceCount = 0;
let faceOffsetY = 0;
let faceDrawSize: number = CONFIG.pixels.sizeDesktop;
let faceTargetX: Float32Array<ArrayBufferLike> = new Float32Array(0);
let faceTargetY: Float32Array<ArrayBufferLike> = new Float32Array(0);
let faceGray: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
let faceHomeX = new Float32Array(0);
let faceHomeY = new Float32Array(0);
// Legacy arc & delay arrays (preserving exact flag-off visual path).
let faceArcLegacyX = new Float32Array(0);
let faceArcLegacyY = new Float32Array(0);
let faceDelayLegacy = new Float32Array(0);
// Rewritten PixelField scene-mode arrays (F3: center-out delay in [0,1], bounded <=6% arcs, 2-sine drift, ambient subset).
let faceArcX = new Float32Array(0);
let faceArcY = new Float32Array(0);
let faceDelay = new Float32Array(0);
let faceDelayK = new Float32Array(0);
let faceDelayRevK = new Float32Array(0);
let faceDeltaX = new Float32Array(0);
let faceDeltaY = new Float32Array(0);
// Precomputed 1:1 settled offsets/colors for ultra-fast mid-flight rasterization.
let faceSettledOff = new Int32Array(0);
let faceSettledCol = new Uint32Array(0);
let faceSettledX = new Int16Array(0);
let faceSettledY = new Int16Array(0);
let faceGlow = new Float32Array(0);
let faceAmbientFlag = new Uint8Array(0);
let faceAmbientBase = new Uint8Array(0);
let faceAmbientIndices = new Int32Array(0);
let faceDriftAmpX = new Float32Array(0);
let faceDriftAmpY = new Float32Array(0);
let facePhase1X = new Float32Array(0);
let facePhase2X = new Float32Array(0);
let facePhase1Y = new Float32Array(0);
let facePhase2Y = new Float32Array(0);
let faceFreq1X = new Float32Array(0);
let faceFreq2X = new Float32Array(0);
let faceFreq1Y = new Float32Array(0);
let faceFreq2Y = new Float32Array(0);
let faceRepelX = new Float32Array(0);
let faceRepelY = new Float32Array(0);
let faceRepelVx = new Float32Array(0);
let faceRepelVy = new Float32Array(0);

// Zero-allocation radix bucket draw buffers (guarantees <= 64 ctx.fillStyle switches per frame at any p).
const bucketHead = new Int32Array(GRAY_BUCKETS);
let bucketNext = new Int32Array(0);
let drawPosX = new Int16Array(0);
let drawPosY = new Int16Array(0);

// Active spoken-word bursts flying from mouth to hero / outro text
const activeWordBursts: ActiveWordBurst[] = [];

// Active pure-grayscale scatter bursts emitted from mobile card edges & UI sparks
const activeScatterBursts: ActiveScatterBurst[] = [];

// Listeners & ticker handle for clean destroy()
let tickerFn: ((time: number, deltaTime: number) => void) | null = null;
let handleVisibilityChange: (() => void) | null = null;
let handlePointerMove: ((event: PointerEvent) => void) | null = null;
let handlePointerLeave: (() => void) | null = null;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function wrapCoord(v: number, span: number): number {
  const m = v % span;
  return m < 0 ? m + span : m;
}

function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function easeInOutCubic(t: number): number {
  if (t < 0.5) return 4 * t * t * t;
  const u = 1 - t;
  return 1 - 4 * u * u * u;
}

function settlePendingPromise(): void {
  if (progressResolve !== null) {
    const resolve = progressResolve;
    progressResolve = null;
    resolve();
  }
}

function killProgressTween(): void {
  if (progressTween !== null) {
    progressTween.kill();
    progressTween = null;
  }
  settlePendingPromise();
}

function applyProgress(nextP: number): void {
  const clamped = clamp01(nextP);
  faceProgress = clamped;
  progressDriver.value = clamped;
  if (canvas) {
    canvas.dataset.faceProgress = clamped.toFixed(4);
  }
  progressChangeListener?.(clamped);
}

/**
 * Evaluates a single unified PixelField particle's exact (x, y) position at progress p and time t.
 * Used both by the renderer and by automated verification/fuzz tests.
 */
function evalSceneParticlePosition(
  i: number,
  p: number,
  timeSec: number,
  out: { x: number; y: number; q: number; e: number },
): void {
  const K = CONFIG.pixels.sceneMaxDelayK;
  const invSpan = 1 / Math.max(0.01, 1 - K);
  const rawDelay = faceDelay[i] ?? 0;
  const delay = disperseUsesCenterFirst ? 1 - rawDelay : rawDelay;
  const rawQ = (p - delay * K) * invSpan;
  const q = rawQ <= 0 ? 0 : rawQ >= 1 ? 1 : rawQ;
  const e = q <= 0 ? 0 : q >= 1 ? 1 : easeInOutCubic(q);

  if (e >= 0.9999) {
    out.x = faceTargetX[i] ?? 0;
    out.y = (faceTargetY[i] ?? 0) + faceOffsetY;
    out.q = 1;
    out.e = 1;
    return;
  }

  const oneMinusE = 1 - e;
  let driftX = 0;
  let driftY = 0;
  if (!reducedMotion) {
    const ax = faceDriftAmpX[i] ?? 0;
    const ay = faceDriftAmpY[i] ?? 0;
    driftX =
      (Math.sin(timeSec * (faceFreq1X[i] ?? 0.3) + (facePhase1X[i] ?? 0)) * 0.62 +
        Math.sin(timeSec * (faceFreq2X[i] ?? 0.5) + (facePhase2X[i] ?? 0)) * 0.38) *
      ax;
    driftY =
      (Math.sin(timeSec * (faceFreq1Y[i] ?? 0.3) + (facePhase1Y[i] ?? 0)) * 0.62 +
        Math.sin(timeSec * (faceFreq2Y[i] ?? 0.5) + (facePhase2Y[i] ?? 0)) * 0.38) *
      ay;
  }

  const rx = (faceRepelX[i] ?? 0) * oneMinusE;
  const ry = (faceRepelY[i] ?? 0) * oneMinusE;
  const hx = (faceHomeX[i] ?? 0) + driftX * oneMinusE + rx;
  const hy = (faceHomeY[i] ?? 0) + driftY * oneMinusE + ry;
  const tx = faceTargetX[i] ?? 0;
  const ty = (faceTargetY[i] ?? 0) + faceOffsetY;

  const arcSin = q > 0 && q < 1 ? Math.sin(Math.PI * q) : 0;
  const bx = hx + (tx - hx) * e + (faceArcX[i] ?? 0) * arcSin;
  const by = hy + (ty - hy) * e + (faceArcY[i] ?? 0) * arcSin;

  const maxX = Math.max(0, viewportW - faceDrawSize);
  const maxY = Math.max(0, viewportH - faceDrawSize);
  out.x = bx < 0 ? 0 : bx > maxX ? maxX : bx;
  out.y = by < 0 ? 0 : by > maxY ? maxY : by;
  out.q = q;
  out.e = e;
}

/**
 * Computes 4x4 viewport cell uniformity metrics directly from an (xs, ys) particle array.
 */
function compute4x4GridSummary(
  xs: Float32Array,
  ys: Float32Array,
  count: number,
  ox?: Float32Array,
  oy?: Float32Array,
): Grid4x4Summary {
  const grid = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const w = Math.max(1, viewportW);
  const h = Math.max(1, viewportH);

  for (let i = 0; i < count; i++) {
    const px = wrapCoord((xs[i] ?? 0) + (ox ? (ox[i] ?? 0) : 0), w);
    const py = wrapCoord((ys[i] ?? 0) + (oy ? (oy[i] ?? 0) : 0), h);
    const gx = Math.min(3, Math.floor((px / w) * 4));
    const gy = Math.min(3, Math.floor((py / h) * 4));
    grid[gy]![gx] = (grid[gy]![gx] ?? 0) + 1;
  }

  const flat = grid.flat();
  const mean = count / 16;
  const min = flat.length > 0 ? Math.min(...flat) : 0;
  const max = flat.length > 0 ? Math.max(...flat) : 0;
  const maxDevPct =
    mean > 0 ? Math.max(...flat.map((v) => Math.abs(v - mean) / mean)) * 100 : 0;

  return {
    count,
    mean: Number(mean.toFixed(2)),
    min,
    max,
    maxDevPct: Number(maxDevPct.toFixed(1)),
    grid,
  };
}

function computeSceneLive4x4Summary(ambientOnly: boolean): Grid4x4Summary {
  const grid = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const w = Math.max(1, viewportW);
  const h = Math.max(1, viewportH);
  const scratch = { x: 0, y: 0, q: 0, e: 0 };

  const total = ambientOnly ? faceAmbientIndices.length : faceCount;
  for (let k = 0; k < total; k++) {
    const i = ambientOnly ? (faceAmbientIndices[k] ?? 0) : k;
    evalSceneParticlePosition(i, faceProgress, animTimeSec, scratch);
    const gx = Math.min(3, Math.max(0, Math.floor((scratch.x / w) * 4)));
    const gy = Math.min(3, Math.max(0, Math.floor((scratch.y / h) * 4)));
    grid[gy]![gx] = (grid[gy]![gx] ?? 0) + 1;
  }

  const flat = grid.flat();
  const mean = total / 16;
  const min = flat.length > 0 ? Math.min(...flat) : 0;
  const max = flat.length > 0 ? Math.max(...flat) : 0;
  const maxDevPct =
    mean > 0 ? Math.max(...flat.map((v) => Math.abs(v - mean) / mean)) * 100 : 0;

  return {
    count: total,
    mean: Number(mean.toFixed(2)),
    min,
    max,
    maxDevPct: Number(maxDevPct.toFixed(1)),
    grid,
  };
}

/**
 * Legacy stratified jittered-grid background field (flag-off mode only).
 */
function initBackgroundField(width: number, height: number): void {
  const p = CONFIG.pixels;
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  isMobileViewport = w < CONFIG.breakpoints.mobile;
  bgPixelSize = isMobileViewport ? p.sizeMobile : p.sizeDesktop;

  const area100k = (w * h) / 100000;
  const targetCount = Math.max(
    p.bgCountMin,
    Math.min(p.bgCountMax, Math.round(area100k * p.bgDensityPer100kPx)),
  );
  const aspect = Math.max(0.25, w / h);
  const cols = Math.max(4, Math.round(Math.sqrt(targetCount * aspect)));
  const rows = Math.max(4, Math.round(targetCount / cols));
  bgCount = cols * rows;

  bgDriftOffsetX = 0;
  bgDriftOffsetY = 0;
  bgHomeX = new Float32Array(bgCount);
  bgHomeY = new Float32Array(bgCount);
  bgX = new Float32Array(bgCount);
  bgY = new Float32Array(bgCount);
  bgBaseAlpha = new Float32Array(bgCount);
  bgPhaseX = new Float32Array(bgCount);
  bgPhaseY = new Float32Array(bgCount);
  bgSpeedX = new Float32Array(bgCount);
  bgSpeedY = new Float32Array(bgCount);
  bgFlicker = new Float32Array(bgCount);
  bgOffsetX = new Float32Array(bgCount);
  bgOffsetY = new Float32Array(bgCount);
  bgVelX = new Float32Array(bgCount);
  bgVelY = new Float32Array(bgCount);

  const rand = createSeededRandom(20260411);
  const cellW = w / cols;
  const cellH = h / rows;
  const alphaSpan = p.bgOpacityMax - p.bgOpacityMin;
  const speedSpan = p.bgWanderSpeedMax - p.bgWanderSpeedMin;

  let idx = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const hx = (col + 0.12 + rand() * 0.76) * cellW;
      const hy = (row + 0.12 + rand() * 0.76) * cellH;
      bgHomeX[idx] = hx;
      bgHomeY[idx] = hy;
      bgX[idx] = hx;
      bgY[idx] = hy;
      bgBaseAlpha[idx] = p.bgOpacityMin + rand() * alphaSpan;
      bgPhaseX[idx] = rand() * TWO_PI;
      bgPhaseY[idx] = rand() * TWO_PI;
      bgSpeedX[idx] = p.bgWanderSpeedMin + rand() * speedSpan;
      bgSpeedY[idx] = p.bgWanderSpeedMin + rand() * speedSpan;
      bgFlicker[idx] = rand() < 0.04 ? 0.4 + rand() * 0.6 : 0;
      idx += 1;
    }
  }
}

function configureCanvasSize(width: number, height: number): void {
  if (!canvas || !ctx) return;

  viewportW = Math.max(1, width);
  viewportH = Math.max(1, height);
  dpr = Math.min(window.devicePixelRatio || 1, CONFIG.pixels.maxDpr);

  canvas.width = Math.round(viewportW * dpr);
  canvas.height = Math.round(viewportH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!rasterCanvas) {
    rasterCanvas = document.createElement('canvas');
    rasterCtx = rasterCanvas.getContext('2d');
  }
  if (rasterCanvas && rasterCtx) {
    rasterCanvas.width = viewportW;
    rasterCanvas.height = viewportH;
    rasterImgData = rasterCtx.createImageData(viewportW, viewportH);
    rasterBuf32 = new Uint32Array(rasterImgData.data.buffer);
    dirtyCount = 0;
    hasPrevDirtyBounds = false;
    staticPortraitCached = false;
  }
}

function clearDirtyRasterBlocks(w: number): void {
  if (!rasterBuf32 || dirtyCount === 0) return;
  const buf = rasterBuf32;
  const sz = dirtyBlockSize;
  if (sz === 3) {
    const w2 = w * 2;
    for (let k = 0; k < dirtyCount; k++) {
      const o = dirtyOffsets[k]!;
      buf[o] = 0;
      buf[o + 1] = 0;
      buf[o + 2] = 0;
      buf[o + w] = 0;
      buf[o + w + 1] = 0;
      buf[o + w + 2] = 0;
      buf[o + w2] = 0;
      buf[o + w2 + 1] = 0;
      buf[o + w2 + 2] = 0;
    }
  } else {
    for (let k = 0; k < dirtyCount; k++) {
      const base = dirtyOffsets[k]!;
      for (let ry = 0; ry < sz; ry++) {
        const row = base + ry * w;
        for (let rx = 0; rx < sz; rx++) {
          buf[row + rx] = 0;
        }
      }
    }
  }
  dirtyCount = 0;
}

/**
 * Legacy background field render (used when sceneModeActive === false to guarantee zero visual change).
 */
function updateBackgroundAndDrawLegacy(timeSec: number, dtSec: number): void {
  if (!ctx || bgCount === 0) return;

  const p = CONFIG.pixels;
  const w = viewportW;
  const h = viewportH;

  if (!reducedMotion) {
    bgDriftOffsetX = wrapCoord(bgDriftOffsetX + p.bgDriftVxPxPerSec * dtSec, w);
    bgDriftOffsetY = wrapCoord(bgDriftOffsetY + p.bgDriftVyPxPerSec * dtSec, h);
  }

  const wanderAmp = reducedMotion ? 0 : Math.min(p.bgWanderAmpPx, Math.min(w, h) * 0.06);
  const canRepel = pointerActive && finePointer && !isMobileViewport && !reducedMotion;
  const repelR = p.bgMouseRepelRadius;
  const repelR2 = repelR * repelR;
  const repelForce = p.bgMouseRepelForce;
  const maxRepel = p.bgMouseRepelMaxOffset;
  const maxRepel2 = maxRepel * maxRepel;
  const springRate = p.bgRepelSpringRate;
  const repelDamp = Math.exp(-p.bgRepelDampingRate * dtSec);
  const flickerProb = p.bgFlickerChancePerSec * dtSec;
  const flickerDecay = Math.exp(-p.bgFlickerDecayRate * dtSec);

  ctx.fillStyle = CONFIG.colors.textPrimary;

  for (let i = 0; i < bgCount; i++) {
    let x = (bgHomeX[i] ?? 0) + bgDriftOffsetX;
    let y = (bgHomeY[i] ?? 0) + bgDriftOffsetY;

    if (!reducedMotion) {
      x += Math.sin(timeSec * (bgSpeedX[i] ?? 0.2) + (bgPhaseX[i] ?? 0)) * wanderAmp;
      y += Math.cos(timeSec * (bgSpeedY[i] ?? 0.2) + (bgPhaseY[i] ?? 0)) * wanderAmp;
    }

    x = wrapCoord(x, w);
    y = wrapCoord(y, h);
    bgX[i] = x;
    bgY[i] = y;

    let flicker = bgFlicker[i] ?? 0;
    if (!reducedMotion) {
      if (flicker > 0.01) {
        flicker *= flickerDecay;
      } else if (Math.random() < flickerProb * 0.04) {
        flicker = 0.75 + Math.random() * 0.25;
      } else {
        flicker = 0;
      }
      bgFlicker[i] = flicker;
    }

    let ox = bgOffsetX[i] ?? 0;
    let oy = bgOffsetY[i] ?? 0;
    let vx = bgVelX[i] ?? 0;
    let vy = bgVelY[i] ?? 0;

    if (canRepel) {
      const dx = x + ox - pointerX;
      const dy = y + oy - pointerY;
      const dist2 = dx * dx + dy * dy;
      if (dist2 > 0.01 && dist2 < repelR2) {
        const dist = Math.sqrt(dist2);
        const norm = 1 - dist / repelR;
        const push = norm * norm * repelForce * dtSec;
        vx += (dx / dist) * push * 8;
        vy += (dy / dist) * push * 8;
      }
    }

    if (ox !== 0 || oy !== 0 || vx !== 0 || vy !== 0) {
      vx = (vx - ox * springRate * dtSec) * repelDamp;
      vy = (vy - oy * springRate * dtSec) * repelDamp;
      ox += vx * dtSec * 8;
      oy += vy * dtSec * 8;

      const off2 = ox * ox + oy * oy;
      if (off2 > maxRepel2) {
        const inv = maxRepel / Math.sqrt(off2);
        ox *= inv;
        oy *= inv;
      }

      if (
        Math.abs(ox) < SPRING_EPSILON &&
        Math.abs(oy) < SPRING_EPSILON &&
        Math.abs(vx) < SPRING_EPSILON &&
        Math.abs(vy) < SPRING_EPSILON
      ) {
        ox = 0;
        oy = 0;
        vx = 0;
        vy = 0;
      }

      bgOffsetX[i] = ox;
      bgOffsetY[i] = oy;
      bgVelX[i] = vx;
      bgVelY[i] = vy;
    }

    const baseAlpha = bgBaseAlpha[i] ?? p.bgOpacityMin;
    const pulse = reducedMotion ? 0 : Math.sin(timeSec * 0.85 + (bgPhaseX[i] ?? 0)) * 0.035;
    const alpha = Math.min(
      1,
      Math.max(0.03, baseAlpha + pulse + flicker * (p.bgFlickerPeakOpacity - baseAlpha)),
    );

    ctx.globalAlpha = alpha;
    ctx.fillRect((x + ox) | 0, (y + oy) | 0, bgPixelSize, bgPixelSize);
  }
}

/**
 * Legacy face render (used when sceneModeActive === false to guarantee exact flag-off parity).
 */
function updateFaceAndDrawLegacy(timeSec: number, dtSec: number): void {
  if (!ctx || faceCount === 0 || faceProgress <= 0.0005) return;

  const p = CONFIG.pixels;
  const maxDelay = p.maxPerParticleDelay;
  const invSpan = 1 / Math.max(0.01, 1 - maxDelay);
  const baseFaceAlpha = isMobileViewport ? p.faceMobileOpacity : 1;
  const globalEmergence = faceProgress >= 0.9995 ? 1 : Math.min(1, faceProgress * 1.65);
  const driftMaxPx = reducedMotion ? 0 : isMobileViewport ? 5 : 8;

  const yOff = faceOffsetY;
  const edgeMaskPx = viewportH * p.faceEdgeMaskRatio;
  const topMaskEnd = yOff + edgeMaskPx;
  const bottomMaskStart = viewportH - edgeMaskPx;

  const canGlow = pointerActive && finePointer && !isMobileViewport && !reducedMotion;
  const glowR = p.faceGlowRadius;
  const glowR2 = glowR * glowR;
  const glowBoost = p.faceGlowBoost;
  const glowDecay = Math.exp(-p.faceGlowDecayRate * dtSec);

  const settled = faceProgress >= 0.9995;
  ctx.globalAlpha = baseFaceAlpha;

  let lastBucket = -1;

  for (let i = 0; i < faceCount; i++) {
    let bx: number;
    let by: number;
    let localAlpha = 1;

    if (settled) {
      bx = faceTargetX[i] ?? 0;
      by = (faceTargetY[i] ?? 0) + yOff;
    } else {
      const raw = (faceProgress - (faceDelayLegacy[i] ?? 0)) * invSpan;
      if (raw <= 0) continue;

      const local = raw >= 1 ? 1 : raw;
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * local);

      const hx = faceHomeX[i] ?? 0;
      const hy = faceHomeY[i] ?? 0;
      const tx = faceTargetX[i] ?? 0;
      const ty = (faceTargetY[i] ?? 0) + yOff;

      const arc = Math.sin(eased * Math.PI);
      bx = hx + (tx - hx) * eased + (faceArcLegacyX[i] ?? 0) * arc;
      by = hy + (ty - hy) * eased + (faceArcLegacyY[i] ?? 0) * arc;

      if (driftMaxPx > 0 && arc > 0.01) {
        const phase = (faceDelayLegacy[i] ?? 0) * 18 + i * 0.37;
        const amp = arc * driftMaxPx;
        bx += Math.sin(timeSec * 0.95 + phase) * amp;
        by += Math.cos(timeSec * 0.8 + phase * 1.3) * amp;
      }

      localAlpha = local * local * (3 - 2 * local) * globalEmergence;
      if (localAlpha <= 0.025) continue;
    }

    if (by < yOff || by >= viewportH) continue;

    let edgeMask = 1;
    if (edgeMaskPx > 1) {
      if (by < topMaskEnd) {
        edgeMask = smoothstep01((by - yOff) / edgeMaskPx);
      } else if (by > bottomMaskStart) {
        edgeMask = smoothstep01((viewportH - by) / edgeMaskPx);
      }
      if (edgeMask <= 0.015) continue;
    }

    let glow = faceGlow[i] ?? 0;
    if (glow > 0) {
      glow *= glowDecay;
      if (glow < GLOW_EPSILON) glow = 0;
    }

    if (canGlow) {
      const dx = bx - pointerX;
      const dy = by - pointerY;
      if (dx > -glowR && dx < glowR && dy > -glowR && dy < glowR) {
        const dist2 = dx * dx + dy * dy;
        if (dist2 < glowR2) {
          const norm = 1 - Math.sqrt(dist2) / glowR;
          const targetGlow = norm * norm;
          if (targetGlow > glow) {
            glow = targetGlow;
          }
        }
      }
    }

    if (glow !== (faceGlow[i] ?? 0)) {
      faceGlow[i] = glow;
    }

    const baseGray = faceGray[i] ?? 0;
    let effectiveGray = glow > 0 ? Math.min(255, baseGray + glow * glowBoost) : baseGray;

    const combinedAlpha = localAlpha * edgeMask;
    if (combinedAlpha < 0.999) {
      effectiveGray = 5 + (effectiveGray - 5) * combinedAlpha;
    }

    const bucket = effectiveGray >= 252 ? GRAY_BUCKETS - 1 : effectiveGray >> 2;
    if (bucket !== lastBucket) {
      ctx.fillStyle = GRAY_LUT[bucket] ?? CONFIG.colors.textPrimary;
      lastBucket = bucket;
    }

    ctx.fillRect(bx | 0, by | 0, faceDrawSize, faceDrawSize);
  }
}

/**
 * Rewritten PixelField single-pass renderer (F3, active in scene mode):
 * - Single population of particles with uniform stratified jittered homes over the entire viewport.
 * - Ambient field at p = 0 uses a uniformly stratified ambient subset (~30/100k px^2) drifting
 *   via a sum of two sines (6-14px amplitude) with gentle brightness breathing (15-50%) and small
 *   dt-scaled local mouse repel (ambient only).
 * - Per-particle local progress q = clamp((p - delay * K) / (1 - K), 0, 1), e = easeInOutCubic(q),
 *   lerp(home + drift*(1-e), target, e) + bounded perpendicular arc (<=6% viewport) * sin(PI * q).
 * - At p = 1: recognizable, completely static portrait (hover glow only) with soft 8% top/bottom mask.
 */
function updateUnifiedFieldAndDraw(timeSec: number, dtSec: number): void {
  if (!ctx || faceCount === 0) return;

  const p = CONFIG.pixels;
  const w = viewportW;
  const h = viewportH;
  const size = faceDrawSize;
  const maxX = Math.max(0, w - size);
  const maxY = Math.max(0, h - size);

  const canRepel = pointerActive && finePointer && !isMobileViewport && !reducedMotion;
  const repelR = p.bgMouseRepelRadius;
  const repelR2 = repelR * repelR;
  const repelForce = p.bgMouseRepelForce;
  const maxRepel = p.bgMouseRepelMaxOffset;
  const maxRepel2 = maxRepel * maxRepel;
  const springRate = p.bgRepelSpringRate;
  const repelDamp = Math.exp(-p.bgRepelDampingRate * dtSec);

  // Update spring-damped local mouse repel ONLY on ambient particles when not fully assembled.
  if (faceProgress < 0.999) {
    const ambLen = faceAmbientIndices.length;
    for (let k = 0; k < ambLen; k++) {
      const i = faceAmbientIndices[k] ?? 0;
      let ox = faceRepelX[i] ?? 0;
      let oy = faceRepelY[i] ?? 0;
      let vx = faceRepelVx[i] ?? 0;
      let vy = faceRepelVy[i] ?? 0;

      if (canRepel && faceProgress < 0.45) {
        const ax = faceDriftAmpX[i] ?? 0;
        const ay = faceDriftAmpY[i] ?? 0;
        const dx0 =
          (faceHomeX[i] ?? 0) +
          (Math.sin(timeSec * (faceFreq1X[i] ?? 0.3) + (facePhase1X[i] ?? 0)) * 0.62 +
            Math.sin(timeSec * (faceFreq2X[i] ?? 0.5) + (facePhase2X[i] ?? 0)) * 0.38) *
            ax +
          ox -
          pointerX;
        const dy0 =
          (faceHomeY[i] ?? 0) +
          (Math.sin(timeSec * (faceFreq1Y[i] ?? 0.3) + (facePhase1Y[i] ?? 0)) * 0.62 +
            Math.sin(timeSec * (faceFreq2Y[i] ?? 0.5) + (facePhase2Y[i] ?? 0)) * 0.38) *
            ay +
          oy -
          pointerY;
        const dist2 = dx0 * dx0 + dy0 * dy0;
        if (dist2 > 0.01 && dist2 < repelR2) {
          const dist = Math.sqrt(dist2);
          const norm = 1 - dist / repelR;
          const push = norm * norm * repelForce * dtSec;
          vx += (dx0 / dist) * push * 8;
          vy += (dy0 / dist) * push * 8;
        }
      }

      if (ox !== 0 || oy !== 0 || vx !== 0 || vy !== 0) {
        vx = (vx - ox * springRate * dtSec) * repelDamp;
        vy = (vy - oy * springRate * dtSec) * repelDamp;
        ox += vx * dtSec * 8;
        oy += vy * dtSec * 8;

        const off2 = ox * ox + oy * oy;
        if (off2 > maxRepel2) {
          const inv = maxRepel / Math.sqrt(off2);
          ox *= inv;
          oy *= inv;
        }

        if (
          Math.abs(ox) < SPRING_EPSILON &&
          Math.abs(oy) < SPRING_EPSILON &&
          Math.abs(vx) < SPRING_EPSILON &&
          Math.abs(vy) < SPRING_EPSILON
        ) {
          ox = 0;
          oy = 0;
          vx = 0;
          vy = 0;
        }

        faceRepelX[i] = ox;
        faceRepelY[i] = oy;
        faceRepelVx[i] = vx;
        faceRepelVy[i] = vy;
      }
    }
  }

  ctx.globalAlpha = isMobileViewport ? p.faceMobileOpacity : 1;

  // Fast path at p = 0 (dispersed ambient field): bucket-batched draw of uniform ambient subset (~520 dots) at ambientSize.
  const ambSizePx = isMobileViewport
    ? Math.max(1, Math.round(p.ambientSizeMobile))
    : Math.max(1, Math.round(p.ambientSizeDesktop));
  if (faceProgress <= 0.0001) {
    hasPrevDirtyBounds = false;
    bucketHead.fill(-1);
    const ambLen = faceAmbientIndices.length;
    for (let k = 0; k < ambLen; k++) {
      const i = faceAmbientIndices[k] ?? 0;
      const ax = faceDriftAmpX[i] ?? 0;
      const ay = faceDriftAmpY[i] ?? 0;
      const driftX = reducedMotion
        ? 0
        : (fastSin(timeSec * (faceFreq1X[i] ?? 0.3) + (facePhase1X[i] ?? 0)) * 0.62 +
            fastSin(timeSec * (faceFreq2X[i] ?? 0.5) + (facePhase2X[i] ?? 0)) * 0.38) *
          ax;
      const driftY = reducedMotion
        ? 0
        : (fastSin(timeSec * (faceFreq1Y[i] ?? 0.3) + (facePhase1Y[i] ?? 0)) * 0.62 +
            fastSin(timeSec * (faceFreq2Y[i] ?? 0.5) + (facePhase2Y[i] ?? 0)) * 0.38) *
          ay;

      let bx = (faceHomeX[i] ?? 0) + driftX + (faceRepelX[i] ?? 0);
      let by = (faceHomeY[i] ?? 0) + driftY + (faceRepelY[i] ?? 0);
      if (bx < 0) bx = 0;
      else if (bx > maxX) bx = maxX;
      if (by < 0) by = 0;
      else if (by > maxY) by = maxY;

      const baseAmb = faceAmbientBase[i] ?? 48;
      const breath = reducedMotion
        ? 1
        : 0.84 + 0.16 * fastSin(timeSec * 0.85 + (facePhase1X[i] ?? 0));
      const effectiveGray = baseAmb * breath;
      const bucket = effectiveGray >= 252 ? GRAY_BUCKETS - 1 : effectiveGray <= 5 ? 1 : effectiveGray >> 2;
      drawPosX[i] = bx | 0;
      drawPosY[i] = by | 0;
      bucketNext[i] = bucketHead[bucket]!;
      bucketHead[bucket] = i;
    }

    for (let b = 0; b < GRAY_BUCKETS; b++) {
      let head = bucketHead[b]!;
      if (head === -1) continue;
      ctx.fillStyle = GRAY_LUT[b]!;
      while (head !== -1) {
        ctx.fillRect(drawPosX[head]!, drawPosY[head]!, ambSizePx, ambSizePx);
        head = bucketNext[head]!;
      }
    }
    return;
  }

  const K = p.sceneMaxDelayK;
  const invSpan = 1 / Math.max(0.01, 1 - K);
  const yOff = faceOffsetY;
  const edgeMaskPx = h * p.faceEdgeMaskRatio;
  const topMaskEnd = yOff + edgeMaskPx;
  const bottomMaskStart = h - edgeMaskPx;

  const canGlow = pointerActive && finePointer && !isMobileViewport && !reducedMotion;
  const glowR = p.faceGlowRadius;
  const glowR2 = glowR * glowR;
  const glowBoost = p.faceGlowBoost;
  const glowDecay = Math.exp(-p.faceGlowDecayRate * dtSec);
  const settled = faceProgress >= 0.9999;

  // Settled static portrait (p === 1): cached ImageData blit when idle, live glow raster only on cursor hover.
  if (settled && rasterBuf32 && rasterImgData) {
    hasPrevDirtyBounds = false;
    let anyGlow = false;
    if (canGlow) {
      for (let i = 0; i < faceCount; i++) {
        let glow = faceGlow[i] ?? 0;
        if (glow > 0) {
          glow *= glowDecay;
          if (glow < GLOW_EPSILON) glow = 0;
        }
        const bx = faceTargetX[i] ?? 0;
        const by = (faceTargetY[i] ?? 0) + yOff;
        const dx = bx - pointerX;
        const dy = by - pointerY;
        if (dx > -glowR && dx < glowR && dy > -glowR && dy < glowR) {
          const dist2 = dx * dx + dy * dy;
          if (dist2 < glowR2) {
            const norm = 1 - Math.sqrt(dist2) / glowR;
            const targetGlow = norm * norm;
            if (targetGlow > glow) glow = targetGlow;
          }
        }
        if (glow !== (faceGlow[i] ?? 0)) faceGlow[i] = glow;
        if (glow > 0) anyGlow = true;
      }
    }

    if (anyGlow || !staticPortraitCached) {
      if (!staticPortraitCached) {
        rasterBuf32.fill(0);
        dirtyCount = 0;
      } else {
        clearDirtyRasterBlocks(w);
      }
      const buf = rasterBuf32;
      const sz = size;
      dirtyBlockSize = sz;
      const w2 = w * 2;
      const clampX = Math.max(0, w - sz);
      const clampY = Math.max(0, h - sz);
      let dCount = 0;

      for (let i = 0; i < faceCount; i++) {
        const bx = (faceTargetX[i] ?? 0) | 0;
        const by = ((faceTargetY[i] ?? 0) + yOff) | 0;
        if (by < yOff || by > clampY || bx < 0 || bx > clampX) continue;

        let edgeMask = 1;
        if (edgeMaskPx > 1) {
          if (by < topMaskEnd) {
            edgeMask = smoothstep01((by - yOff) / edgeMaskPx);
          } else if (by > bottomMaskStart) {
            edgeMask = smoothstep01((h - by) / edgeMaskPx);
          }
          if (edgeMask <= 0.015) continue;
        }

        const glow = anyGlow ? (faceGlow[i] ?? 0) : 0;
        const baseGray = faceGray[i] ?? 5;
        let effectiveGray = glow > 0 ? Math.min(255, baseGray + glow * glowBoost) : baseGray;
        if (edgeMask < 0.999) {
          effectiveGray = 5 + (effectiveGray - 5) * edgeMask;
        }
        if (effectiveGray <= 6.2) continue;

        const gIdx = effectiveGray >= 255 ? 255 : effectiveGray | 0;
        const col = GRAY_U32_LUT[gIdx]!;
        const off = by * w + bx;
        dirtyOffsets[dCount++] = off;

        if (sz === 3) {
          buf[off] = col;
          buf[off + 1] = col;
          buf[off + 2] = col;
          buf[off + w] = col;
          buf[off + w + 1] = col;
          buf[off + w + 2] = col;
          buf[off + w2] = col;
          buf[off + w2 + 1] = col;
          buf[off + w2 + 2] = col;
        } else {
          for (let ry = 0; ry < sz; ry++) {
            const row = off + ry * w;
            for (let rx = 0; rx < sz; rx++) {
              buf[row + rx] = col;
            }
          }
        }
      }

      dirtyCount = dCount;
      staticPortraitCached = !anyGlow;
      if (rasterCtx) {
        rasterCtx.putImageData(rasterImgData, 0, 0);
      }
    }

    if (rasterCanvas) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(rasterCanvas, 0, 0, w, h);
    }
    return;
  }

  // Mid-flight (0 < p < 1): true 1:1 viewport Uint32Array rasterizer (zero coarse-grid blocks).
  // Particles shrink smoothly from faceSize down to ambient size (2x2 on desktop) while brightness fades to ambient.
  if (rasterBuf32 && rasterImgData) {
    staticPortraitCached = false;
    dirtyCount = 0;
    if (hasPrevDirtyBounds) {
      const clearStart = Math.max(0, prevDirtyMinY) * w;
      const clearEnd = Math.min(h, prevDirtyMaxY) * w;
      if (clearEnd > clearStart) {
        rasterBuf32.fill(0, clearStart, clearEnd);
      }
    } else {
      rasterBuf32.fill(0);
    }
    const buf = rasterBuf32;
    const sz = size;
    const w2 = w * 2;
    const clampX3 = Math.max(0, w - sz);
    const clampY3 = Math.max(0, h - sz);
    const clampX2 = Math.max(0, w - ambSizePx);
    const clampY2 = Math.max(0, h - ambSizePx);
    const useCenterFirst = disperseUsesCenterFirst;
    const doDrift = !reducedMotion;
    const isZeroYOff = Math.abs(yOff) < 0.5;
    const invEdgeMask = edgeMaskPx > 1 ? 1 / edgeMaskPx : 0;
    let drawnCount = 0;
    let minX = w;
    let minY = h;
    let maxBx = 0;
    let maxBy = 0;

    // Hoist typed-array references out of the hot loop for tighter V8 optimization.
    const count = faceCount;
    const ambFlags = faceAmbientFlag;
    const activeDelayK = useCenterFirst ? faceDelayRevK : faceDelayK;
    const hxArr = faceHomeX;
    const hyArr = faceHomeY;
    const dxArr = faceDeltaX;
    const dyArr = faceDeltaY;
    const axArr = faceArcX;
    const ayArr = faceArcY;
    const sOffArr = faceSettledOff;
    const sColArr = faceSettledCol;
    const sXArr = faceSettledX;
    const sYArr = faceSettledY;
    const grayArr = faceGray;
    const glowArr = faceGlow;
    const curP = faceProgress;

    // Pass 1: Non-ambient particles (true 1:1 sub-cell dust with size shrink 3x3 -> 2x2 -> 1x1 & brightness fade).
    for (let i = 0; i < count; i++) {
      if (ambFlags[i] === 1) continue;
      const rawQ = (curP - activeDelayK[i]!) * invSpan;
      if (rawQ <= 0) continue;

      if (rawQ >= 1 && isZeroYOff) {
        let col = sColArr[i]!;
        if (col === 0) continue;
        const bx = sXArr[i]!;
        const by = sYArr[i]!;
        // Keep hover glow responsive even during the opening frames of out() (G6).
        if (canGlow) {
          let glow = glowArr[i]!;
          if (glow > 0) {
            glow *= glowDecay;
            if (glow < GLOW_EPSILON) glow = 0;
          }
          const gdx = bx - pointerX;
          const gdy = by - pointerY;
          if (gdx > -glowR && gdx < glowR && gdy > -glowR && gdy < glowR) {
            const dist2 = gdx * gdx + gdy * gdy;
            if (dist2 < glowR2) {
              const norm = 1 - Math.sqrt(dist2) / glowR;
              const targetGlow = norm * norm;
              if (targetGlow > glow) glow = targetGlow;
            }
          }
          if (glow !== glowArr[i]) glowArr[i] = glow;
          if (glow > 0) {
            const boosted = Math.min(255, grayArr[i]! + glow * glowBoost);
            col = GRAY_U32_LUT[boosted >= 255 ? 255 : boosted | 0]!;
          }
        }
        if (bx < minX) minX = bx;
        if (by < minY) minY = by;
        if (bx + sz > maxBx) maxBx = bx + sz;
        if (by + sz > maxBy) maxBy = by + sz;
        const off = sOffArr[i]!;
        drawnCount += 1;
        if (sz === 3) {
          buf[off] = col;
          buf[off + 1] = col;
          buf[off + 2] = col;
          buf[off + w] = col;
          buf[off + w + 1] = col;
          buf[off + w + 2] = col;
          buf[off + w2] = col;
          buf[off + w2 + 1] = col;
          buf[off + w2 + 2] = col;
        } else {
          for (let ry = 0; ry < sz; ry++) {
            const row = off + ry * w;
            for (let rx = 0; rx < sz; rx++) {
              buf[row + rx] = col;
            }
          }
        }
        continue;
      }

      let e: number;
      let arcSin: number;
      if (rawQ >= 1) {
        e = 1;
        arcSin = 0;
      } else {
        if (rawQ < 0.5) {
          e = 4 * rawQ * rawQ * rawQ;
        } else {
          const u = 1 - rawQ;
          e = 1 - 4 * u * u * u;
        }
        arcSin = SIN_PI_LUT[(rawQ * SIN_PI_LUT_SIZE) | 0]!;
      }

      // Brightness softens slightly ahead of arrival so detached pixels melt as fine dust rather than bright tiles.
      const lumFactor = e * (0.45 + 0.55 * e);
      let effectiveGray = 5 + (grayArr[i]! - 5) * lumFactor;
      if (effectiveGray <= 6.2) continue;

      const bxFloat = hxArr[i]! + dxArr[i]! * e + axArr[i]! * arcSin;
      const byFloat = hyArr[i]! + (dyArr[i]! + yOff) * e + ayArr[i]! * arcSin;
      if (byFloat < yOff) continue;

      if (invEdgeMask > 0 && e > 0.01) {
        if (byFloat < topMaskEnd) {
          const t = (byFloat - yOff) * invEdgeMask;
          const rawMask = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
          const edgeMask = 1 + (rawMask - 1) * e;
          if (edgeMask <= 0.015) continue;
          effectiveGray = 5 + (effectiveGray - 5) * edgeMask;
          if (effectiveGray <= 6.2) continue;
        } else if (byFloat > bottomMaskStart) {
          const t = (h - byFloat) * invEdgeMask;
          const rawMask = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
          const edgeMask = 1 + (rawMask - 1) * e;
          if (edgeMask <= 0.015) continue;
          effectiveGray = 5 + (effectiveGray - 5) * edgeMask;
          if (effectiveGray <= 6.2) continue;
        }
      }

      const gIdx = effectiveGray >= 255 ? 255 : effectiveGray | 0;
      const col = GRAY_U32_LUT[gIdx]!;
      drawnCount += 1;

      if (e < 0.72 || sz < 3) {
        // Traveling dust shrinks cleanly to ambient size (2x2 on desktop) with fading brightness.
        let bx = bxFloat | 0;
        let by = byFloat | 0;
        if (bx < 0) bx = 0;
        else if (bx > clampX2) bx = clampX2;
        if (by < 0) by = 0;
        else if (by > clampY2) by = clampY2;
        if (bx < minX) minX = bx;
        if (by < minY) minY = by;
        if (bx + ambSizePx > maxBx) maxBx = bx + ambSizePx;
        if (by + ambSizePx > maxBy) maxBy = by + ambSizePx;
        const off = by * w + bx;
        if (ambSizePx === 2) {
          buf[off] = col;
          buf[off + 1] = col;
          buf[off + w] = col;
          buf[off + w + 1] = col;
        } else {
          buf[off] = col;
        }
      } else {
        // Near-settled portrait pixel (3x3 detaching transition)
        let bx = bxFloat | 0;
        let by = byFloat | 0;
        if (bx < 0) bx = 0;
        else if (bx > clampX3) bx = clampX3;
        if (by < 0) by = 0;
        else if (by > clampY3) by = clampY3;
        if (bx < minX) minX = bx;
        if (by < minY) minY = by;
        if (bx + 3 > maxBx) maxBx = bx + 3;
        if (by + 3 > maxBy) maxBy = by + 3;
        const off = by * w + bx;
        buf[off] = col;
        buf[off + 1] = col;
        buf[off + 2] = col;
        buf[off + w] = col;
        buf[off + w + 1] = col;
        buf[off + w + 2] = col;
        buf[off + w2] = col;
        buf[off + w2 + 1] = col;
        buf[off + w2 + 2] = col;
      }
    }

    // Blit ONLY Pass 1's compact dirty rect (keeps GPU upload bounded to the portrait cloud, not full-screen ambient).
    const curMinX = drawnCount > 0 ? minX : 0;
    const curMinY = drawnCount > 0 ? minY : 0;
    const curMaxX = drawnCount > 0 ? Math.min(w, maxBx) : 0;
    const curMaxY = drawnCount > 0 ? Math.min(h, maxBy) : 0;

    const fullUpload = !hasPrevDirtyBounds;
    const uMinX = fullUpload ? 0 : Math.min(prevDirtyMinX, curMinX);
    const uMinY = fullUpload ? 0 : Math.min(prevDirtyMinY, curMinY);
    const uMaxX = fullUpload ? w : Math.max(prevDirtyMaxX, curMaxX);
    const uMaxY = fullUpload ? h : Math.max(prevDirtyMaxY, curMaxY);

    prevDirtyMinX = curMinX;
    prevDirtyMinY = curMinY;
    prevDirtyMaxX = curMaxX;
    prevDirtyMaxY = curMaxY;
    hasPrevDirtyBounds = drawnCount > 0;

    if (dpr === 1) {
      const curW = Math.max(0, curMaxX - curMinX);
      const curH = Math.max(0, curMaxY - curMinY);
      if (curW > 0 && curH > 0) {
        ctx.putImageData(rasterImgData, 0, 0, curMinX, curMinY, curW, curH);
      }
    } else if (rasterCtx && rasterCanvas) {
      const uW = Math.max(0, uMaxX - uMinX);
      const uH = Math.max(0, uMaxY - uMinY);
      if (uW > 0 && uH > 0) {
        rasterCtx.putImageData(rasterImgData, 0, 0, uMinX, uMinY, uW, uH);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(rasterCanvas, 0, 0, w, h);
      }
    }

    // Pass 2: Uniform ambient subset (~528 particles) drawn via bucket-batched fillRect so ambient dots never expand putImageData bounds.
    const ambLen = faceAmbientIndices.length;
    const ambBases = faceAmbientBase;
    const dAmpX = faceDriftAmpX;
    const dAmpY = faceDriftAmpY;
    const f1x = faceFreq1X;
    const f2x = faceFreq2X;
    const f1y = faceFreq1Y;
    const f2y = faceFreq2Y;
    const p1x = facePhase1X;
    const p2x = facePhase2X;
    const p1y = facePhase1Y;
    const p2y = facePhase2Y;
    const repX = faceRepelX;
    const repY = faceRepelY;
    bucketHead.fill(-1);

    for (let k = 0; k < ambLen; k++) {
      const i = faceAmbientIndices[k]!;
      const rawQ = (curP - activeDelayK[i]!) * invSpan;
      let e: number;
      let arcSin: number;
      if (rawQ <= 0) {
        e = 0;
        arcSin = 0;
      } else if (rawQ >= 1) {
        e = 1;
        arcSin = 0;
      } else {
        if (rawQ < 0.5) {
          e = 4 * rawQ * rawQ * rawQ;
        } else {
          const u = 1 - rawQ;
          e = 1 - 4 * u * u * u;
        }
        arcSin = SIN_PI_LUT[(rawQ * SIN_PI_LUT_SIZE) | 0]!;
      }

      const oneMinusE = 1 - e;
      let bxFloat = hxArr[i]! + dxArr[i]! * e + axArr[i]! * arcSin;
      let byFloat = hyArr[i]! + (dyArr[i]! + yOff) * e + ayArr[i]! * arcSin;

      if (oneMinusE > 0.001) {
        if (doDrift) {
          const driftX =
            (fastSin(timeSec * f1x[i]! + p1x[i]!) * 0.62 +
              fastSin(timeSec * f2x[i]! + p2x[i]!) * 0.38) *
            dAmpX[i]!;
          const driftY =
            (fastSin(timeSec * f1y[i]! + p1y[i]!) * 0.62 +
              fastSin(timeSec * f2y[i]! + p2y[i]!) * 0.38) *
            dAmpY[i]!;
          bxFloat += (driftX + repX[i]!) * oneMinusE;
          byFloat += (driftY + repY[i]!) * oneMinusE;
        } else {
          bxFloat += repX[i]! * oneMinusE;
          byFloat += repY[i]! * oneMinusE;
        }
      }

      if (byFloat < yOff) continue;

      const ambGray = ambBases[i]! * (doDrift ? 0.84 + 0.16 * fastSin(timeSec * 0.85 + p1x[i]!) : 1);
      const lumFactor = e * (0.45 + 0.55 * e);
      let effectiveGray = ambGray + (grayArr[i]! - ambGray) * lumFactor;
      if (invEdgeMask > 0 && e > 0.01) {
        if (byFloat < topMaskEnd) {
          const t = (byFloat - yOff) * invEdgeMask;
          const rawMask = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
          effectiveGray = 5 + (effectiveGray - 5) * (1 + (rawMask - 1) * e);
        } else if (byFloat > bottomMaskStart) {
          const t = (h - byFloat) * invEdgeMask;
          const rawMask = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
          effectiveGray = 5 + (effectiveGray - 5) * (1 + (rawMask - 1) * e);
        }
      }
      if (effectiveGray <= 6.2) continue;

      let bx = bxFloat | 0;
      let by = byFloat | 0;
      if (bx < 0) bx = 0;
      else if (bx > clampX2) bx = clampX2;
      if (by < 0) by = 0;
      else if (by > clampY2) by = clampY2;

      const bucket = effectiveGray >= 252 ? GRAY_BUCKETS - 1 : effectiveGray <= 5 ? 1 : effectiveGray >> 2;
      drawPosX[i] = bx;
      drawPosY[i] = by;
      bucketNext[i] = bucketHead[bucket]!;
      bucketHead[bucket] = i;
    }

    for (let b = 0; b < GRAY_BUCKETS; b++) {
      let head = bucketHead[b]!;
      if (head === -1) continue;
      ctx.fillStyle = GRAY_LUT[b]!;
      while (head !== -1) {
        ctx.fillRect(drawPosX[head]!, drawPosY[head]!, ambSizePx, ambSizePx);
        head = bucketNext[head]!;
      }
    }
    return;
  }
}

function updateWordBurstsAndDraw(dtSec: number): void {
  if (!ctx || activeWordBursts.length === 0) return;

  for (let bIdx = activeWordBursts.length - 1; bIdx >= 0; bIdx--) {
    const burst = activeWordBursts[bIdx];
    if (!burst) continue;

    burst.elapsedSec += dtSec;
    const overall = Math.min(1, burst.elapsedSec / burst.totalDurationSec);
    burst.onProgress(overall);

    const handoffFade =
      overall <= burst.handoffStart
        ? 1
        : Math.max(0, 1 - (overall - burst.handoffStart) / Math.max(0.01, 1 - burst.handoffStart));

    if (handoffFade > 0.01) {
      const size = burst.pixelSize;
      let lastFill = '';

      for (let i = 0; i < burst.count; i++) {
        const localElapsed = burst.elapsedSec - (burst.delaySec[i] ?? 0);
        if (localElapsed <= 0) continue;

        const raw = localElapsed / burst.flightDurationSec;
        const local = raw >= 1 ? 1 : raw;
        const eased = 1 - Math.pow(1 - local, 3);
        const inv = 1 - eased;

        const sx = burst.startX[i] ?? 0;
        const sy = burst.startY[i] ?? 0;
        const cx = burst.ctrlX[i] ?? 0;
        const cy = burst.ctrlY[i] ?? 0;
        const tx = burst.targetX[i] ?? 0;
        const ty = burst.targetY[i] ?? 0;

        const px = inv * inv * sx + 2 * inv * eased * cx + eased * eased * tx;
        const py = inv * inv * sy + 2 * inv * eased * cy + eased * eased * ty;

        const entranceAlpha = local < 0.14 ? local / 0.14 : 1;
        const alpha = entranceAlpha * handoffFade;
        if (alpha <= 0.02) continue;

        const fill =
          burst.isAccentTarget && local < 0.62 ? CONFIG.colors.textPrimary : burst.targetColor;
        if (fill !== lastFill) {
          ctx.fillStyle = fill;
          lastFill = fill;
        }

        ctx.globalAlpha = alpha;
        ctx.fillRect(px, py, size, size);
      }
    }

    if (overall >= 1) {
      activeWordBursts.splice(bIdx, 1);
      burst.onComplete();
    }
  }
}

function updateEdgeScatterAndDraw(dtSec: number): void {
  if (!ctx || activeScatterBursts.length === 0) return;

  const drag = Math.exp(-CONFIG.cardDeck.edgeScatterDrag * dtSec);

  for (let bIdx = activeScatterBursts.length - 1; bIdx >= 0; bIdx--) {
    const burst = activeScatterBursts[bIdx];
    if (!burst) continue;

    burst.elapsedSec += dtSec;
    const progress = burst.elapsedSec / burst.durationSec;
    if (progress >= 1) {
      activeScatterBursts.splice(bIdx, 1);
      continue;
    }

    const alpha = Math.pow(1 - progress, 1.5);
    if (alpha <= 0.02) continue;

    ctx.globalAlpha = alpha;
    let lastBucket = -1;

    for (let i = 0; i < burst.count; i++) {
      const vx = (burst.vx[i] ?? 0) * drag;
      const vy = (burst.vy[i] ?? 0) * drag;
      const nx = (burst.x[i] ?? 0) + vx * dtSec;
      const ny = (burst.y[i] ?? 0) + vy * dtSec;

      burst.vx[i] = vx;
      burst.vy[i] = vy;
      burst.x[i] = nx;
      burst.y[i] = ny;

      const bucket = (burst.gray[i] ?? 180) >> 2;
      if (bucket !== lastBucket) {
        ctx.fillStyle = GRAY_LUT[bucket] ?? CONFIG.colors.textPrimary;
        lastBucket = bucket;
      }
      ctx.fillRect(nx | 0, ny | 0, burst.pixelSize, burst.pixelSize);
    }
  }
}

function renderFrame(_timeSec: number, deltaMs: number): void {
  if (!ctx || isPaused) return;

  const dtSec = Math.min(CONFIG.pixels.maxFrameDeltaSec, Math.max(0.001, deltaMs * 0.001));
  animTimeSec += dtSec;

  ctx.clearRect(0, 0, viewportW, viewportH);
  if (sceneModeActive) {
    updateUnifiedFieldAndDraw(animTimeSec, dtSec);
  } else {
    updateBackgroundAndDrawLegacy(animTimeSec, dtSec);
    updateFaceAndDrawLegacy(animTimeSec, dtSec);
  }
  updateWordBurstsAndDraw(dtSec);
  updateEdgeScatterAndDraw(dtSec);
  ctx.globalAlpha = 1;
}

export function spawnEdgeScatter(rect: EdgeScatterRect): void {
  if (reducedMotion || rect.width < 1 || rect.height < 1) return;

  const cd = CONFIG.cardDeck;
  const count = isMobileViewport ? Math.round(cd.edgeScatterCount * 0.65) : cd.edgeScatterCount;
  const pixelSize = isMobileViewport ? CONFIG.pixels.sizeMobile : CONFIG.pixels.sizeDesktop;

  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const gray = new Uint8Array(count);

  const speedSpan = cd.edgeScatterSpeedMax - cd.edgeScatterSpeedMin;

  for (let i = 0; i < count; i++) {
    const edgePick = Math.random();
    const speed = cd.edgeScatterSpeedMin + Math.random() * speedSpan;

    if (edgePick < 0.38) {
      x[i] = rect.left + (Math.random() - 0.5) * 4;
      y[i] = rect.top + Math.random() * rect.height;
      vx[i] = -speed * (0.7 + Math.random() * 0.5);
      vy[i] = (Math.random() - 0.65) * speed * 0.7;
    } else if (edgePick < 0.76) {
      x[i] = rect.left + rect.width + (Math.random() - 0.5) * 4;
      y[i] = rect.top + Math.random() * rect.height;
      vx[i] = speed * (0.7 + Math.random() * 0.5);
      vy[i] = (Math.random() - 0.65) * speed * 0.7;
    } else {
      x[i] = rect.left + Math.random() * rect.width;
      const isTop = Math.random() < 0.5;
      y[i] = isTop ? rect.top : rect.top + rect.height;
      vx[i] = (Math.random() - 0.5) * speed * 0.9;
      vy[i] = (isTop ? -1 : 1) * speed * (0.5 + Math.random() * 0.5);
    }

    gray[i] = Math.round(135 + Math.random() * 110);
  }

  activeScatterBursts.push({
    count,
    pixelSize,
    durationSec: cd.edgeScatterDurationSec,
    x,
    y,
    vx,
    vy,
    gray,
    elapsedSec: 0,
  });
}

export function spawnSphereSpark(originX: number, originY: number): void {
  spawnRadialGrayscaleBurst(originX, originY, CONFIG.skillSphere.sparkCount);
}

export function spawnPixelBurst(originX: number, originY: number, count: number): void {
  spawnRadialGrayscaleBurst(originX, originY, count);
}

function spawnRadialGrayscaleBurst(originX: number, originY: number, baseCount: number): void {
  if (reducedMotion || baseCount <= 0) return;

  const ss = CONFIG.skillSphere;
  const count = isMobileViewport ? Math.max(6, Math.round(baseCount * 0.7)) : baseCount;
  const pixelSize = isMobileViewport ? CONFIG.pixels.sizeMobile : CONFIG.pixels.sizeDesktop;

  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const gray = new Uint8Array(count);

  const speedSpan = ss.sparkSpeedMax - ss.sparkSpeedMin;

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TWO_PI + (Math.random() - 0.5) * 0.4;
    const speed = ss.sparkSpeedMin + Math.random() * speedSpan;

    x[i] = originX + (Math.random() - 0.5) * 10;
    y[i] = originY + (Math.random() - 0.5) * 10;
    vx[i] = Math.cos(angle) * speed;
    vy[i] = Math.sin(angle) * speed;
    gray[i] = Math.round(140 + Math.random() * 105);
  }

  activeScatterBursts.push({
    count,
    pixelSize,
    durationSec: ss.sparkDurationSec,
    x,
    y,
    vx,
    vy,
    gray,
    elapsedSec: 0,
  });
}

export function spawnWordBurst(payload: WordBurstPayload): void {
  const count = payload.targetX.length;
  if (count === 0) {
    payload.onProgress(1);
    payload.onComplete();
    return;
  }

  const sp = CONFIG.heroSpeech;
  const startX = new Float32Array(count);
  const startY = new Float32Array(count);
  const ctrlX = new Float32Array(count);
  const ctrlY = new Float32Array(count);
  const delaySec = new Float32Array(count);

  let minTx = Infinity;
  let maxTx = -Infinity;
  for (let i = 0; i < count; i++) {
    const tx = payload.targetX[i] ?? 0;
    if (tx < minTx) minTx = tx;
    if (tx > maxTx) maxTx = tx;
  }
  const spanX = Math.max(1, maxTx - minTx);

  const rand = createSeededRandom(
    Math.round(payload.originX * 7 + minTx * 13 + (payload.targetY[0] ?? 0) * 31) >>> 0,
  );
  const arcSpan = sp.arcHeightMaxPx - sp.arcHeightMinPx;

  for (let i = 0; i < count; i++) {
    const tx = payload.targetX[i] ?? 0;
    const ty = payload.targetY[i] ?? 0;

    const sx = payload.originX + (rand() - 0.5) * sp.mouthBurstSpreadX * 2;
    const sy = payload.originY + (rand() - 0.5) * sp.mouthBurstSpreadY * 2;
    startX[i] = sx;
    startY[i] = sy;

    const midX = sx + (tx - sx) * (0.42 + rand() * 0.16);
    const arcLift = sp.arcHeightMinPx + rand() * arcSpan;
    const midY = (sy + ty) * 0.5 - arcLift;
    ctrlX[i] = midX;
    ctrlY[i] = midY;

    const orderFrac = (tx - minTx) / spanX;
    delaySec[i] = (orderFrac * 0.65 + rand() * 0.35) * payload.staggerSec;
  }

  activeWordBursts.push({
    count,
    pixelSize: payload.pixelSize,
    targetColor: payload.targetColor,
    isAccentTarget: payload.targetColor.toLowerCase() === CONFIG.colors.accent.toLowerCase(),
    flightDurationSec: payload.flightDurationSec,
    totalDurationSec: payload.flightDurationSec + payload.staggerSec,
    handoffStart: payload.handoffStart,
    startX,
    startY,
    ctrlX,
    ctrlY,
    targetX: payload.targetX,
    targetY: payload.targetY,
    delaySec,
    onProgress: payload.onProgress,
    onComplete: payload.onComplete,
    elapsedSec: 0,
  });
}

export function clearWordBursts(): void {
  activeWordBursts.length = 0;
}

/**
 * Assigns every portrait particle a uniform stratified jittered-grid home over the ENTIRE viewport
 * (Fisher-Yates shuffled across luminance buckets), computes center-out delays (eyes/nose first,
 * +-0.15 jitter), strictly viewport-bounded perpendicular arcs (<= 6% of viewport), 2-sine ambient
 * drift, and selects one uniform ambient particle per coarse stratified cell.
 */
export function setPortrait(data: PortraitTargetData): void {
  const p = CONFIG.pixels;
  faceCount = data.count;
  faceDrawSize = data.drawSize;
  isMobileViewport = data.isMobile;
  faceTargetX = data.targetX;
  faceTargetY = data.targetY;
  faceGray = data.gray;

  faceHomeX = new Float32Array(faceCount);
  faceHomeY = new Float32Array(faceCount);
  faceArcLegacyX = new Float32Array(faceCount);
  faceArcLegacyY = new Float32Array(faceCount);
  faceDelayLegacy = new Float32Array(faceCount);
  faceArcX = new Float32Array(faceCount);
  faceArcY = new Float32Array(faceCount);
  faceDelay = new Float32Array(faceCount);
  faceDelayK = new Float32Array(faceCount);
  faceDelayRevK = new Float32Array(faceCount);
  faceDeltaX = new Float32Array(faceCount);
  faceDeltaY = new Float32Array(faceCount);
  faceSettledOff = new Int32Array(faceCount);
  faceSettledCol = new Uint32Array(faceCount);
  faceSettledX = new Int16Array(faceCount);
  faceSettledY = new Int16Array(faceCount);
  faceGlow = new Float32Array(faceCount);
  faceAmbientFlag = new Uint8Array(faceCount);
  faceAmbientBase = new Uint8Array(faceCount);
  faceDriftAmpX = new Float32Array(faceCount);
  faceDriftAmpY = new Float32Array(faceCount);
  facePhase1X = new Float32Array(faceCount);
  facePhase2X = new Float32Array(faceCount);
  facePhase1Y = new Float32Array(faceCount);
  facePhase2Y = new Float32Array(faceCount);
  faceFreq1X = new Float32Array(faceCount);
  faceFreq2X = new Float32Array(faceCount);
  faceFreq1Y = new Float32Array(faceCount);
  faceFreq2Y = new Float32Array(faceCount);
  faceRepelX = new Float32Array(faceCount);
  faceRepelY = new Float32Array(faceCount);
  faceRepelVx = new Float32Array(faceCount);
  faceRepelVy = new Float32Array(faceCount);
  faceAmbientIndices = new Int32Array(0);
  bucketNext = new Int32Array(faceCount);
  drawPosX = new Int16Array(faceCount);
  drawPosY = new Int16Array(faceCount);
  dirtyOffsets = new Int32Array(faceCount);
  dirtyCount = 0;
  hasPrevDirtyBounds = false;
  staticPortraitCached = false;
  if (rasterBuf32) {
    rasterBuf32.fill(0);
  }

  if (faceCount === 0) return;

  const rand = createSeededRandom(133791);
  const w = Math.max(1, viewportW);
  const h = Math.max(1, viewportH);
  const size = faceDrawSize;
  const aspect = Math.max(0.25, w / h);
  const cols = Math.max(8, Math.round(Math.sqrt(faceCount * aspect)));
  const rows = Math.max(8, Math.ceil(faceCount / cols));
  const totalSlots = cols * rows;
  const cellW = w / cols;
  const cellH = h / rows;

  const slotOrder = new Int32Array(totalSlots);
  for (let i = 0; i < totalSlots; i++) {
    slotOrder[i] = i;
  }
  for (let i = totalSlots - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = slotOrder[i]!;
    slotOrder[i] = slotOrder[j]!;
    slotOrder[j] = tmp;
  }

  // First pass: measure max radial distance from eyes/nose center (0.50, 0.40) so normalized delay spans [0, 1].
  let maxRadial = 0.001;
  for (let i = 0; i < faceCount; i++) {
    const nx = data.normX[i] ?? 0.5;
    const ny = data.normY[i] ?? 0.5;
    const dist = Math.hypot((nx - 0.5) * 1.35, (ny - 0.4) * 1.25);
    if (dist > maxRadial) maxRadial = dist;
  }

  const legacyArcSpan = p.flightArcMaxPx - p.flightArcMinPx;
  const legacyMargin = 12;
  const sceneMaxArcPx = Math.min(w, h) * p.maxArcViewportRatio;
  const boundMinX = 2;
  const boundMaxX = Math.max(boundMinX, w - 2 - size);
  const boundMinY = 2;
  const boundMaxY = Math.max(boundMinY, h - 2 - size);
  const driftSpan = p.ambientDriftAmpMaxPx - p.ambientDriftAmpMinPx;
  const ambGrayMin = Math.round(p.ambientBrightnessMin * 255);
  const ambGraySpan = Math.round((p.ambientBrightnessMax - p.ambientBrightnessMin) * 255);

  // Coarse stratified grid to choose one uniformly distributed ambient particle per coarse cell.
  const area100k = (w * h) / 100000;
  const targetAmbCount = Math.max(
    p.bgCountMin,
    Math.min(p.bgCountMax, Math.round(area100k * p.ambientDensityPer100kPx)),
  );
  const ambCols = Math.max(4, Math.round(Math.sqrt(targetAmbCount * aspect)));
  const ambRows = Math.max(4, Math.round(targetAmbCount / ambCols));
  const ambCellUsed = new Uint8Array(ambCols * ambRows);
  const pickedAmb: number[] = [];

  for (let i = 0; i < faceCount; i++) {
    const tx = data.targetX[i] ?? 0;
    const ty = data.targetY[i] ?? 0;
    const nx = data.normX[i] ?? 0.5;
    const ny = data.normY[i] ?? 0.5;

    const slot = slotOrder[i] ?? i;
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    const spreadX = Math.max(boundMinX, Math.min(boundMaxX, (col + 0.12 + rand() * 0.76) * cellW));
    const spreadY = Math.max(boundMinY, Math.min(boundMaxY, (row + 0.12 + rand() * 0.76) * cellH));
    faceHomeX[i] = spreadX;
    faceHomeY[i] = spreadY;

    // Legacy arc & delay (preserved for flag-off parity).
    const dx = tx - spreadX;
    const dy = ty - spreadY;
    const len = Math.hypot(dx, dy) || 1;
    const sign = rand() < 0.5 ? -1 : 1;
    const legacyArcMag = (p.flightArcMinPx + rand() * legacyArcSpan) * sign;
    const rawLegacyX = (-dy / len) * legacyArcMag;
    const rawLegacyY = (dx / len) * legacyArcMag;
    const midX = (spreadX + tx) * 0.5;
    const midY = (spreadY + ty) * 0.5;
    const clampedMidX = Math.max(legacyMargin, Math.min(w - legacyMargin, midX + rawLegacyX));
    const clampedMidY = Math.max(legacyMargin, Math.min(h - legacyMargin, midY + rawLegacyY));
    faceArcLegacyX[i] = clampedMidX - midX;
    faceArcLegacyY[i] = clampedMidY - midY;

    const legacyRadial = Math.min(1, Math.hypot((nx - 0.5) * 1.35, (ny - 0.44) * 1.2));
    const legacyJitter = rand();
    faceDelayLegacy[i] = (legacyRadial * 0.45 + legacyJitter * 0.55) * p.maxPerParticleDelay;

    // Rewritten PixelField scene-mode arc (G2): independent per-particle 360-deg random arc direction,
    // strictly <= 6% of viewport & strictly inside viewport at every q.
    const sceneArcMag = (0.25 + rand() * 0.75) * sceneMaxArcPx;
    const arcTheta = rand() * TWO_PI;
    let sax = Math.cos(arcTheta) * sceneArcMag;
    let say = Math.sin(arcTheta) * sceneArcMag;

    let arcScale = 1;
    for (let sIdx = 0; sIdx < ARC_BOUND_SAMPLES.length; sIdx++) {
      const qSample = ARC_BOUND_SAMPLES[sIdx]!;
      const eSample = easeInOutCubic(qSample);
      const sinSample = Math.sin(Math.PI * qSample);
      const lx = spreadX + dx * eSample;
      const ly = spreadY + dy * eSample;

      if (sax * sinSample > 0) {
        const room = Math.max(0, boundMaxX - lx);
        const need = sax * sinSample;
        if (need > room) arcScale = Math.min(arcScale, room / need);
      } else if (sax * sinSample < 0) {
        const room = Math.max(0, lx - boundMinX);
        const need = -sax * sinSample;
        if (need > room) arcScale = Math.min(arcScale, room / need);
      }

      if (say * sinSample > 0) {
        const room = Math.max(0, boundMaxY - ly);
        const need = say * sinSample;
        if (need > room) arcScale = Math.min(arcScale, room / need);
      } else if (say * sinSample < 0) {
        const room = Math.max(0, ly - boundMinY);
        const need = -say * sinSample;
        if (need > room) arcScale = Math.min(arcScale, room / need);
      }
    }
    sax *= arcScale;
    say *= arcScale;
    faceArcX[i] = sax;
    faceArcY[i] = say;

    // G2 dust-like delay: 0.55 * radialOrder + 0.45 * random noise (zero grid correlation).
    const radialNorm = Math.min(1, Math.hypot((nx - 0.5) * 1.35, (ny - 0.4) * 1.25) / maxRadial);
    const clampedDelay = clamp01(
      p.sceneDelayRadialWeight * radialNorm + p.sceneDelayNoiseWeight * rand(),
    );
    faceDelay[i] = clampedDelay;
    faceDelayK[i] = clampedDelay * p.sceneMaxDelayK;
    faceDelayRevK[i] = (1 - clampedDelay) * p.sceneMaxDelayK;
    faceDeltaX[i] = dx;
    faceDeltaY[i] = dy;

    // Precomputed 1:1 settled offset & color (zero trig/mask work for q >= 1).
    const clampSx = Math.max(0, w - size);
    const clampSy = Math.max(0, h - size);
    const sx = Math.max(0, Math.min(clampSx, tx | 0));
    const sy = Math.max(0, Math.min(clampSy, ty | 0));
    faceSettledX[i] = sx;
    faceSettledY[i] = sy;
    faceSettledOff[i] = sy * w + sx;
    const edgePxCur = h * p.faceEdgeMaskRatio;
    let sEdgeMask = 1;
    if (edgePxCur > 1) {
      if (ty < edgePxCur) {
        sEdgeMask = smoothstep01(ty / edgePxCur);
      } else if (ty > h - edgePxCur) {
        sEdgeMask = smoothstep01((h - ty) / edgePxCur);
      }
    }
    const rawGray = data.gray[i] ?? 5;
    const sEffGray = sEdgeMask < 0.999 ? 5 + (rawGray - 5) * sEdgeMask : rawGray;
    faceSettledCol[i] =
      ty < 0 || sEffGray <= 6.2 ? 0 : GRAY_U32_LUT[sEffGray >= 255 ? 255 : sEffGray | 0]!;

    // Slow 2-sine ambient drift (6-14px amplitude), clamped near edges so no particle crosses or jumps viewport bounds.
    const rawAmp = p.ambientDriftAmpMinPx + rand() * driftSpan;
    faceDriftAmpX[i] = Math.min(rawAmp, Math.max(0, spreadX - boundMinX), Math.max(0, boundMaxX - spreadX));
    faceDriftAmpY[i] = Math.min(rawAmp, Math.max(0, spreadY - boundMinY), Math.max(0, boundMaxY - spreadY));
    facePhase1X[i] = rand() * TWO_PI;
    facePhase2X[i] = rand() * TWO_PI;
    facePhase1Y[i] = rand() * TWO_PI;
    facePhase2Y[i] = rand() * TWO_PI;
    faceFreq1X[i] = 0.22 + rand() * 0.16;
    faceFreq2X[i] = 0.41 + rand() * 0.24;
    faceFreq1Y[i] = 0.19 + rand() * 0.16;
    faceFreq2Y[i] = 0.37 + rand() * 0.22;

    // Assign one ambient-visible particle per coarse stratified cell (guarantees near-perfect 4x4 uniformity at p = 0).
    const ac = Math.min(ambCols - 1, Math.floor((spreadX / w) * ambCols));
    const ar = Math.min(ambRows - 1, Math.floor((spreadY / h) * ambRows));
    const cellIdx = ar * ambCols + ac;
    if (ambCellUsed[cellIdx] === 0) {
      ambCellUsed[cellIdx] = 1;
      faceAmbientFlag[i] = 1;
      faceAmbientBase[i] = ambGrayMin + Math.round(rand() * ambGraySpan);
      pickedAmb.push(i);
    } else {
      faceAmbientFlag[i] = 0;
      faceAmbientBase[i] = 5;
    }
  }

  faceAmbientIndices = Int32Array.from(pickedAmb);
}

/**
 * Timed assembly: smoothly moves p from CURRENT p -> 1 over `duration` (default 1.4s).
 * Kills any previous tween on p so mid-way reversals are continuous with zero jump.
 */
export function assemble(options?: PixelFieldTransitionOptions): Promise<void> {
  const duration = options?.duration ?? CONFIG.pixels.assembleDurationSec;
  killProgressTween();
  disperseUsesCenterFirst = false;

  if (reducedMotion || duration <= 0.001 || Math.abs(1 - faceProgress) <= 0.0005) {
    applyProgress(1);
    return Promise.resolve();
  }

  const remaining = Math.max(0, 1 - faceProgress);
  const scaledDuration = Math.max(0.016, duration * remaining);
  progressDriver.value = faceProgress;

  return new Promise<void>((resolve) => {
    progressResolve = resolve;
    progressTween = gsap.to(progressDriver, {
      value: 1,
      duration: scaledDuration,
      ease: 'none',
      onUpdate: () => {
        applyProgress(progressDriver.value);
      },
      onComplete: () => {
        progressTween = null;
        applyProgress(1);
        settlePendingPromise();
      },
    });
    if (isPaused) {
      progressTween.pause();
    }
  });
}

/**
 * Timed dispersal: smoothly moves p from CURRENT p -> 0 over `duration` (default 0.9s).
 * Kills any previous tween on p so mid-way reversals are continuous with zero jump.
 */
export function disperse(options?: PixelFieldTransitionOptions): Promise<void> {
  const duration = options?.duration ?? CONFIG.pixels.disperseDurationSec;
  killProgressTween();
  disperseUsesCenterFirst =
    CONFIG.pixels.disperseOrder === 'center-first' && faceProgress >= 0.999;

  if (reducedMotion || duration <= 0.001 || faceProgress <= 0.0005) {
    applyProgress(0);
    return Promise.resolve();
  }

  const scaledDuration = Math.max(0.016, duration * faceProgress);
  progressDriver.value = faceProgress;

  return new Promise<void>((resolve) => {
    progressResolve = resolve;
    progressTween = gsap.to(progressDriver, {
      value: 0,
      duration: scaledDuration,
      ease: 'none',
      onUpdate: () => {
        applyProgress(progressDriver.value);
      },
      onComplete: () => {
        progressTween = null;
        applyProgress(0);
        settlePendingPromise();
      },
    });
    if (isPaused) {
      progressTween.pause();
    }
  });
}

/**
 * Direct progress setter (primarily used by legacy scrubbed mode and instant deep-link snaps).
 * Cancels any running assemble/disperse tween so only one writer owns p at any instant.
 */
export function setProgress(progress: number): void {
  killProgressTween();
  disperseUsesCenterFirst = false;
  applyProgress(progress);
}

export function getProgress(): number {
  return faceProgress;
}

export function isProgressTweenActive(): boolean {
  return progressTween !== null && progressTween.isActive();
}

export function setSceneMode(enabled: boolean): void {
  if (sceneModeActive === enabled) return;
  sceneModeActive = enabled;
  if (enabled) {
    faceOffsetY = 0;
  }
}

export function onProgressChange(listener: ((p: number) => void) | null): void {
  progressChangeListener = listener;
}

export function update(progress: number): void {
  setProgress(progress);
}

export function setFaceOffsetY(offsetY: number): void {
  faceOffsetY = sceneModeActive ? 0 : offsetY > 0 ? offsetY : 0;
}

export function resize(width: number, height: number): void {
  configureCanvasSize(width, height);
  initBackgroundField(width, height);
}

export function setReducedMotion(reduced: boolean): void {
  reducedMotion = reduced;
  if (reduced) {
    faceGlow.fill(0);
    clearWordBursts();
  }
}

export function init(): void {
  canvas = document.getElementById('pixel-canvas') as HTMLCanvasElement | null;
  if (!canvas) return;

  ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  reducedMotion = prefersReducedMotion();
  finePointer = window.matchMedia('(pointer: fine)').matches;
  isPaused = document.hidden;
  animTimeSec = 0;

  configureCanvasSize(window.innerWidth, window.innerHeight);
  initBackgroundField(window.innerWidth, window.innerHeight);

  handleVisibilityChange = (): void => {
    isPaused = document.hidden;
    if (isPaused) {
      progressTween?.pause();
    } else {
      progressTween?.resume();
    }
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  handlePointerMove = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse') return;
    pointerX = event.clientX;
    pointerY = event.clientY;
    pointerActive = true;
  };

  handlePointerLeave = (): void => {
    pointerActive = false;
    pointerX = -9999;
    pointerY = -9999;
  };

  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  document.addEventListener('mouseleave', handlePointerLeave);
  window.addEventListener('blur', handlePointerLeave);

  const diagnostics = {
    getGridStats: () => {
      const area100k = (viewportW * viewportH) / 100000;
      return {
        viewportW,
        viewportH,
        sceneModeActive,
        faceProgress: Number(faceProgress.toFixed(4)),
        bgCount,
        faceCount,
        ambientCount: faceAmbientIndices.length,
        bgDensityPer100kPx: Number((bgCount / Math.max(0.01, area100k)).toFixed(2)),
        ambientDensityPer100kPx: Number(
          (faceAmbientIndices.length / Math.max(0.01, area100k)).toFixed(2),
        ),
        bg: compute4x4GridSummary(bgX, bgY, bgCount, bgOffsetX, bgOffsetY),
        faceHomes: compute4x4GridSummary(faceHomeX, faceHomeY, faceCount),
        sceneAmbient: computeSceneLive4x4Summary(true),
        sceneAll: computeSceneLive4x4Summary(false),
      };
    },
    getProgress: () => faceProgress,
    isTweenActive: () => isProgressTweenActive(),
    assemble: (opts?: PixelFieldTransitionOptions) => assemble(opts),
    disperse: (opts?: PixelFieldTransitionOptions) => disperse(opts),
    setProgress: (val: number) => setProgress(val),
    samplePositions: (sampleCount = 256) => {
      const out: Array<{ i: number; x: number; y: number; q: number; e: number }> = [];
      if (faceCount === 0) return out;
      const step = Math.max(1, Math.floor(faceCount / sampleCount));
      const scratch = { x: 0, y: 0, q: 0, e: 0 };
      for (let i = 0; i < faceCount; i += step) {
        evalSceneParticlePosition(i, faceProgress, animTimeSec, scratch);
        out.push({
          i,
          x: scratch.x,
          y: scratch.y,
          q: scratch.q,
          e: scratch.e,
        });
      }
      return out;
    },
    getAmbientSamplePos: () => {
      const out: Array<{ i: number; x: number; y: number }> = [];
      const ambLen = faceAmbientIndices.length;
      const n = Math.min(4, ambLen);
      const scratch = { x: 0, y: 0, q: 0, e: 0 };
      for (let k = 0; k < n; k++) {
        const i = faceAmbientIndices[k]!;
        evalSceneParticlePosition(i, 0, animTimeSec, scratch);
        out.push({ i, x: Number(scratch.x.toFixed(4)), y: Number(scratch.y.toFixed(4)) });
      }
      return out;
    },
    getDisperseMetrics: () => {
      const pCfg = CONFIG.pixels;
      const ambSz = isMobileViewport
        ? Math.max(1, Math.round(pCfg.ambientSizeMobile))
        : Math.max(1, Math.round(pCfg.ambientSizeDesktop));
      // 1. Mean delay difference between neighbouring portrait particles within 8px at target (exact over all cells).
      const cellSz = 8;
      const buckets = new Map<number, number[]>();
      for (let i = 0; i < faceCount; i++) {
        const cx = Math.floor((faceTargetX[i] ?? 0) / cellSz);
        const cy = Math.floor((faceTargetY[i] ?? 0) / cellSz);
        const key = cy * 4096 + cx;
        let list = buckets.get(key);
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push(i);
      }
      let diffSum = 0;
      let pairCount = 0;
      for (const [, list] of buckets) {
        for (let a = 0; a < list.length; a++) {
          const ia = list[a]!;
          const ax = faceTargetX[ia] ?? 0;
          const ay = faceTargetY[ia] ?? 0;
          const da = faceDelay[ia] ?? 0;
          for (let b = a + 1; b < list.length; b++) {
            const ib = list[b]!;
            const d2 =
              (ax - (faceTargetX[ib] ?? 0)) ** 2 + (ay - (faceTargetY[ib] ?? 0)) ** 2;
            if (d2 > 0.25 && d2 <= 64) {
              diffSum += Math.abs(da - (faceDelay[ib] ?? 0));
              pairCount += 1;
            }
          }
        }
      }
      // 2. Mean rendered size at 70% disperse (p = 0.30) across all visible particles.
      const pAt70 = 0.3;
      const K = pCfg.sceneMaxDelayK;
      const invSpan = 1 / Math.max(0.01, 1 - K);
      const useCenter = pCfg.disperseOrder === 'center-first';
      let sizeSum = 0;
      let visCount = 0;
      for (let i = 0; i < faceCount; i++) {
        const isAmb = faceAmbientFlag[i] === 1;
        const rawQ = (pAt70 - (useCenter ? faceDelayRevK[i]! : faceDelayK[i]!)) * invSpan;
        if (rawQ <= 0 && !isAmb) continue;
        const q = rawQ <= 0 ? 0 : rawQ >= 1 ? 1 : rawQ;
        const e = easeInOutCubic(q);
        const lumFactor = e * (0.45 + 0.55 * e);
        const ambGray = isAmb ? faceAmbientBase[i]! : 5;
        const effGray = ambGray + (faceGray[i]! - ambGray) * lumFactor;
        if (effGray <= 6.2) continue;
        const renderedSz = e < 0.72 || faceDrawSize < 3 ? ambSz : 3;
        sizeSum += renderedSz;
        visCount += 1;
      }
      const meanSizeAt70 = visCount > 0 ? sizeSum / visCount : ambSz;
      const sizeDiffPct = Math.abs(meanSizeAt70 - ambSz) / Math.max(0.01, ambSz) * 100;
      return {
        neighborPairs8px: pairCount,
        meanNeighborDelayDiff8px: pairCount > 0 ? Number((diffSum / pairCount).toFixed(4)) : 0,
        ambientSizePx: ambSz,
        faceSizePx: faceDrawSize,
        visibleAt70PctDisperse: visCount,
        meanRenderedSizeAt70Pct: Number(meanSizeAt70.toFixed(3)),
        sizeWithin25PctOfAmbient: sizeDiffPct <= 25,
        sizeDiffPctFromAmbient: Number(sizeDiffPct.toFixed(1)),
      };
    },
  };

  // Preserve legacy __pixelEngine handle and expose __pixelField handle for automated tests.
  Reflect.set(canvas, '__pixelEngine', diagnostics);
  Reflect.set(canvas, '__pixelField', diagnostics);

  // Hook into the single shared GSAP ticker instead of starting a separate rAF loop.
  tickerFn = (time: number, deltaTime: number): void => {
    renderFrame(time, deltaTime);
  };
  gsap.ticker.add(tickerFn);
}

export function destroy(): void {
  killProgressTween();
  progressChangeListener = null;

  if (tickerFn !== null) {
    gsap.ticker.remove(tickerFn);
    tickerFn = null;
  }
  if (handleVisibilityChange !== null) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    handleVisibilityChange = null;
  }
  if (handlePointerMove !== null) {
    window.removeEventListener('pointermove', handlePointerMove);
    handlePointerMove = null;
  }
  if (handlePointerLeave !== null) {
    document.removeEventListener('mouseleave', handlePointerLeave);
    window.removeEventListener('blur', handlePointerLeave);
    handlePointerLeave = null;
  }
  if (canvas) {
    Reflect.deleteProperty(canvas, '__pixelEngine');
    Reflect.deleteProperty(canvas, '__pixelField');
  }

  activeWordBursts.length = 0;
  activeScatterBursts.length = 0;
  ctx?.clearRect(0, 0, viewportW, viewportH);
  canvas = null;
  ctx = null;
  rasterCanvas = null;
  rasterCtx = null;
  rasterImgData = null;
  rasterBuf32 = null;
  dirtyOffsets = new Int32Array(0);
  dirtyCount = 0;
  staticPortraitCached = false;
  faceCount = 0;
  bgCount = 0;
  faceProgress = 0;
  progressDriver.value = 0;
  faceOffsetY = 0;
  sceneModeActive = false;
  disperseUsesCenterFirst = false;
  pointerActive = false;
}
