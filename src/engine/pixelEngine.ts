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

interface Grid4x4Summary {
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

// Precomputed 64-step pure grayscale hex LUT — zero string allocations during render.
const GRAY_LUT: readonly string[] = Array.from({ length: GRAY_BUCKETS }, (_, i) => {
  const v = Math.min(255, Math.round((i / (GRAY_BUCKETS - 1)) * 255));
  const h = v.toString(16).padStart(2, '0');
  return `#${h}${h}${h}`;
});

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let viewportW = 0;
let viewportH = 0;
let dpr = 1;
let isMobileViewport = false;
let isPaused = false;
let reducedMotion = false;
let finePointer = false;

// Driven directly via update(progress) from GSAP ScrollTrigger/intro tween (zero scroll desync)
let faceProgress = 0;

// Desktop pointer state
let pointerX = -9999;
let pointerY = -9999;
let pointerActive = false;

// Uniform background field typed arrays (jittered grid + divergence-free torus drift & bounded wander)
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

// Face particle typed arrays (pure grayscale, pre-sorted by luminance bucket)
let faceCount = 0;
let faceOffsetY = 0;
let faceDrawSize: number = CONFIG.pixels.sizeDesktop;
let faceTargetX: Float32Array<ArrayBufferLike> = new Float32Array(0);
let faceTargetY: Float32Array<ArrayBufferLike> = new Float32Array(0);
let faceGray: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
let faceHomeX = new Float32Array(0);
let faceHomeY = new Float32Array(0);
let faceArcX = new Float32Array(0);
let faceArcY = new Float32Array(0);
let faceDelay = new Float32Array(0);
let faceGlow = new Float32Array(0);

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

function wrapCoord(v: number, span: number): number {
  const m = v % span;
  return m < 0 ? m + span : m;
}

function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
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

/**
 * S4: Stratified jittered-grid background field with constant particle density per viewport area.
 * Every cell of the aspect-matched grid gets exactly one jittered home particle so no clusters
 * or voids can form on any breakpoint.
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
}

/**
 * S4: Divergence-free torus drift + bounded harmonic wander preserves uniform density forever
 * (no compressible flow-field attractors or edge pile-ups) and keeps mouse repel frame-rate
 * independent, small, and strictly local.
 */
function updateBackgroundAndDraw(timeSec: number, dtSec: number): void {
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

  // Pure grayscale background field — single fillStyle for all ambient pixels.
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

function updateFaceAndDraw(timeSec: number, dtSec: number): void {
  if (!ctx || faceCount === 0 || faceProgress <= 0.0005) return;

  const p = CONFIG.pixels;
  const maxDelay = p.maxPerParticleDelay;
  const invSpan = 1 / Math.max(0.01, 1 - maxDelay);
  const baseFaceAlpha = isMobileViewport ? p.faceMobileOpacity : 1;
  // Gentle ramp prevents harsh sudden pixel bursts at low scroll progress; ambient sway keeps mid-flight pixels alive.
  const globalEmergence = faceProgress >= 0.9995 ? 1 : Math.min(1, faceProgress * 1.65);
  const driftMaxPx = reducedMotion ? 0 : isMobileViewport ? 5 : 8;

  // Soft ~8% vertical gradient mask anchored at faceOffsetY (zero hard crop, zero bleed into Testimonials)
  const yOff = faceOffsetY;
  const edgeMaskPx = viewportH * p.faceEdgeMaskRatio;
  const topMaskEnd = yOff + edgeMaskPx;
  const bottomMaskStart = viewportH - edgeMaskPx;

  // Desktop face interaction: soft luminance glow around cursor, zero displacement.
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
      const raw = (faceProgress - (faceDelay[i] ?? 0)) * invSpan;
      if (raw <= 0) continue;

      const local = raw >= 1 ? 1 : raw;
      // Smooth sine-in-out (peak speed 1.57x vs 3.0x cubic) keeps long-distance flights calm and fluid.
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * local);

      const hx = faceHomeX[i] ?? 0;
      const hy = faceHomeY[i] ?? 0;
      const tx = faceTargetX[i] ?? 0;
      const ty = (faceTargetY[i] ?? 0) + yOff;

      const arc = Math.sin(eased * Math.PI);
      bx = hx + (tx - hx) * eased + (faceArcX[i] ?? 0) * arc;
      by = hy + (ty - hy) * eased + (faceArcY[i] ?? 0) * arc;

      if (driftMaxPx > 0 && arc > 0.01) {
        const phase = (faceDelay[i] ?? 0) * 18 + i * 0.37;
        const amp = arc * driftMaxPx;
        bx += Math.sin(timeSec * 0.95 + phase) * amp;
        by += Math.cos(timeSec * 0.8 + phase * 1.3) * amp;
      }

      // Smoothstep opacity emergence so scattered particles appear softly and never look harsh/noisy
      localAlpha = local * local * (3 - 2 * local) * globalEmergence;
      if (localAlpha <= 0.025) continue;
    }

    if (by < yOff || by >= viewportH) continue;

    // Soft top & bottom ~8% gradient mask (hair sits at yOff + 10% so head is never clipped)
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
      // Blend luminance directly toward #050505 background so zero globalAlpha switches are needed.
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

function renderFrame(timeSec: number, deltaMs: number): void {
  if (!ctx || isPaused) return;

  const dtSec = Math.min(CONFIG.pixels.maxFrameDeltaSec, Math.max(0.001, deltaMs * 0.001));

  ctx.clearRect(0, 0, viewportW, viewportH);
  updateBackgroundAndDraw(timeSec, dtSec);
  updateFaceAndDraw(timeSec, dtSec);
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
 * Assigns every portrait particle a uniform jittered-grid home over the ENTIRE viewport
 * (Fisher-Yates shuffled across luminance buckets) and clamps arc midpoints inside the viewport
 * so dissolved / dispersed particles never bias toward the face or fly off-screen.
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
  faceArcX = new Float32Array(faceCount);
  faceArcY = new Float32Array(faceCount);
  faceDelay = new Float32Array(faceCount);
  faceGlow = new Float32Array(faceCount);

  if (faceCount === 0) return;

  const rand = createSeededRandom(133791);
  const w = Math.max(1, viewportW);
  const h = Math.max(1, viewportH);
  const aspect = Math.max(0.25, w / h);
  const cols = Math.max(8, Math.round(Math.sqrt(faceCount * aspect)));
  const rows = Math.max(8, Math.ceil(faceCount / cols));
  const totalSlots = cols * rows;
  const cellW = w / cols;
  const cellH = h / rows;

  // Shuffled stratified slots ensure every luminance bucket distributes uniformly over the whole viewport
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

  const arcSpan = p.flightArcMaxPx - p.flightArcMinPx;
  const margin = 12;

  for (let i = 0; i < faceCount; i++) {
    const tx = data.targetX[i] ?? 0;
    const ty = data.targetY[i] ?? 0;
    const nx = data.normX[i] ?? 0.5;
    const ny = data.normY[i] ?? 0.5;

    const slot = slotOrder[i] ?? i;
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    const spreadX = (col + 0.12 + rand() * 0.76) * cellW;
    const spreadY = (row + 0.12 + rand() * 0.76) * cellH;
    faceHomeX[i] = spreadX;
    faceHomeY[i] = spreadY;

    const dx = tx - spreadX;
    const dy = ty - spreadY;
    const len = Math.hypot(dx, dy) || 1;
    const sign = rand() < 0.5 ? -1 : 1;
    const arcMag = (p.flightArcMinPx + rand() * arcSpan) * sign;
    const rawArcX = (-dy / len) * arcMag;
    const rawArcY = (dx / len) * arcMag;

    // Clamp flight midpoint inside viewport so particles never fly far off-screen during dispersal (S7.2)
    const midX = (spreadX + tx) * 0.5;
    const midY = (spreadY + ty) * 0.5;
    const clampedMidX = Math.max(margin, Math.min(w - margin, midX + rawArcX));
    const clampedMidY = Math.max(margin, Math.min(h - margin, midY + rawArcY));
    faceArcX[i] = clampedMidX - midX;
    faceArcY[i] = clampedMidY - midY;

    const radial = Math.min(1, Math.hypot((nx - 0.5) * 1.35, (ny - 0.44) * 1.2));
    const jitter = rand();
    faceDelay[i] = (radial * 0.45 + jitter * 0.55) * p.maxPerParticleDelay;
  }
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

  configureCanvasSize(window.innerWidth, window.innerHeight);
  initBackgroundField(window.innerWidth, window.innerHeight);

  handleVisibilityChange = (): void => {
    isPaused = document.hidden;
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

  // Scoped read-only diagnostics on #pixel-canvas for S4 4x4 grid uniformity verification
  Reflect.set(canvas, '__pixelEngine', {
    getGridStats: () => {
      const area100k = (viewportW * viewportH) / 100000;
      return {
        viewportW,
        viewportH,
        faceProgress: Number(faceProgress.toFixed(4)),
        bgCount,
        faceCount,
        bgDensityPer100kPx: Number((bgCount / Math.max(0.01, area100k)).toFixed(2)),
        bg: compute4x4GridSummary(bgX, bgY, bgCount, bgOffsetX, bgOffsetY),
        faceHomes: compute4x4GridSummary(faceHomeX, faceHomeY, faceCount),
      };
    },
  });

  // Hook into the single shared GSAP ticker instead of starting a separate rAF loop.
  tickerFn = (time: number, deltaTime: number): void => {
    renderFrame(time, deltaTime);
  };
  gsap.ticker.add(tickerFn);
}

export function update(progress: number): void {
  faceProgress = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  if (canvas) {
    canvas.dataset.faceProgress = faceProgress.toFixed(4);
  }
}

export function setFaceOffsetY(offsetY: number): void {
  faceOffsetY = offsetY > 0 ? offsetY : 0;
}

export function destroy(): void {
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
  }

  activeWordBursts.length = 0;
  activeScatterBursts.length = 0;
  ctx?.clearRect(0, 0, viewportW, viewportH);
  canvas = null;
  ctx = null;
  faceCount = 0;
  bgCount = 0;
  faceProgress = 0;
  faceOffsetY = 0;
  pointerActive = false;
}
