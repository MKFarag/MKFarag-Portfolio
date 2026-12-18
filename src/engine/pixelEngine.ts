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

// Driven externally via update(progress) and setFaceOpacity(opacity)
let faceProgress = 0;
let faceOpacity = 1;

// Desktop pointer state
let pointerX = -9999;
let pointerY = -9999;
let pointerActive = false;

// Background field typed arrays (pure grayscale)
let bgCount = 0;
let bgPixelSize: number = CONFIG.pixels.sizeDesktop;
let bgX = new Float32Array(0);
let bgY = new Float32Array(0);
let bgBaseAlpha = new Float32Array(0);
let bgPhase = new Float32Array(0);
let bgSpeed = new Float32Array(0);
let bgFlicker = new Float32Array(0);
let bgOffsetX = new Float32Array(0);
let bgOffsetY = new Float32Array(0);
let bgVelX = new Float32Array(0);
let bgVelY = new Float32Array(0);

// Face particle typed arrays (pure grayscale, pre-sorted by luminance bucket)
let faceCount = 0;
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

// Active spoken-word bursts flying from mouth to hero text
const activeWordBursts: ActiveWordBurst[] = [];
let faceClipTopY = 0;

// Active pure-grayscale scatter bursts emitted from card edges leaving the deck box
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

function initBackgroundField(width: number, height: number): void {
  const p = CONFIG.pixels;
  isMobileViewport = width < CONFIG.breakpoints.mobile;
  bgCount = isMobileViewport ? p.backgroundCountMobile : p.backgroundCountDesktop;
  bgPixelSize = isMobileViewport ? p.sizeMobile : p.sizeDesktop;

  bgX = new Float32Array(bgCount);
  bgY = new Float32Array(bgCount);
  bgBaseAlpha = new Float32Array(bgCount);
  bgPhase = new Float32Array(bgCount);
  bgSpeed = new Float32Array(bgCount);
  bgFlicker = new Float32Array(bgCount);
  bgOffsetX = new Float32Array(bgCount);
  bgOffsetY = new Float32Array(bgCount);
  bgVelX = new Float32Array(bgCount);
  bgVelY = new Float32Array(bgCount);

  const rand = createSeededRandom(20260411);
  const alphaSpan = p.bgOpacityMax - p.bgOpacityMin;

  for (let i = 0; i < bgCount; i++) {
    bgX[i] = rand() * width;
    bgY[i] = rand() * height;
    bgBaseAlpha[i] = p.bgOpacityMin + rand() * alphaSpan;
    bgPhase[i] = rand() * TWO_PI;
    bgSpeed[i] = 0.55 + rand() * 0.9;
    // Seed a small subset mid-flicker so the field feels alive from frame 1.
    bgFlicker[i] = rand() < 0.04 ? 0.4 + rand() * 0.6 : 0;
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

function updateBackgroundAndDraw(timeSec: number, dtSec: number): void {
  if (!ctx || bgCount === 0) return;

  const p = CONFIG.pixels;
  const freq = p.bgFlowFrequency;
  const drift = p.bgDriftSpeed * dtSec;
  const margin = bgPixelSize * 2;
  const wrapW = viewportW + margin * 2;
  const wrapH = viewportH + margin * 2;

  const canRepel = pointerActive && finePointer && !isMobileViewport && !reducedMotion;
  const repelR = p.bgMouseRepelRadius;
  const repelR2 = repelR * repelR;
  const repelForce = p.bgMouseRepelForce;
  const spring = p.particleSpring;
  const damping = p.particleDamping;
  const flickerProb = p.bgFlickerChancePerSec * dtSec;
  const flickerDecay = Math.exp(-p.bgFlickerDecayRate * dtSec);

  // Pure grayscale background field — single fillStyle for all ambient pixels.
  ctx.fillStyle = CONFIG.colors.textPrimary;

  for (let i = 0; i < bgCount; i++) {
    let x = bgX[i] ?? 0;
    let y = bgY[i] ?? 0;
    let flicker = bgFlicker[i] ?? 0;

    if (!reducedMotion) {
      const phase = bgPhase[i] ?? 0;
      const speed = bgSpeed[i] ?? 1;
      const angle =
        Math.sin(x * freq + timeSec * 0.32 + phase * 0.15) * 2.1 +
        Math.cos(y * freq - timeSec * 0.24 + phase * 0.1) * 2.1;

      x += Math.cos(angle) * drift * speed;
      y += Math.sin(angle) * drift * speed;

      if (x < -margin) x += wrapW;
      else if (x > viewportW + margin) x -= wrapW;
      if (y < -margin) y += wrapH;
      else if (y > viewportH + margin) y -= wrapH;

      bgX[i] = x;
      bgY[i] = y;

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
        const push = norm * norm * repelForce;
        vx += (dx / dist) * push;
        vy += (dy / dist) * push;
      }
    }

    if (ox !== 0 || oy !== 0 || vx !== 0 || vy !== 0) {
      vx = (vx - ox * spring) * damping;
      vy = (vy - oy * spring) * damping;
      ox += vx;
      oy += vy;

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
    const pulse = reducedMotion ? 0 : Math.sin(timeSec * 0.85 + (bgPhase[i] ?? 0)) * 0.035;
    const alpha = Math.min(
      1,
      Math.max(0.03, baseAlpha + pulse + flicker * (p.bgFlickerPeakOpacity - baseAlpha)),
    );

    ctx.globalAlpha = alpha;
    ctx.fillRect((x + ox) | 0, (y + oy) | 0, bgPixelSize, bgPixelSize);
  }
}

function updateFaceAndDraw(timeSec: number, dtSec: number): void {
  if (!ctx || faceCount === 0 || faceProgress <= 0.0005 || faceOpacity <= 0.001) return;

  const p = CONFIG.pixels;
  const maxDelay = p.maxPerParticleDelay;
  const invSpan = 1 / Math.max(0.01, 1 - maxDelay);
  const baseFaceAlpha = (isMobileViewport ? p.faceMobileOpacity : 1) * faceOpacity;
  // Gentle ramp prevents harsh sudden pixel bursts at low scroll progress; ambient sway keeps mid-flight pixels alive.
  const globalEmergence = faceProgress >= 0.9995 ? 1 : Math.min(1, faceProgress * 1.65);
  const driftMaxPx = reducedMotion ? 0 : isMobileViewport ? 5 : 9;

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
      by = faceTargetY[i] ?? 0;
    } else {
      const raw = (faceProgress - (faceDelay[i] ?? 0)) * invSpan;
      if (raw <= 0) continue;

      const local = raw >= 1 ? 1 : raw;
      const eased =
        local < 0.5
          ? 4 * local * local * local
          : 1 - Math.pow(-2 * local + 2, 3) * 0.5;

      const hx = faceHomeX[i] ?? 0;
      const hy = faceHomeY[i] ?? 0;
      const tx = faceTargetX[i] ?? 0;
      const ty = faceTargetY[i] ?? 0;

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

    let glow = faceGlow[i] ?? 0;
    if (glow > 0) {
      glow *= glowDecay;
      if (glow < GLOW_EPSILON) glow = 0;
    }

    if (canGlow) {
      const dx = bx - pointerX;
      const dy = by - pointerY;
      // Fast axis-aligned reject avoids square-root math for ~98% of portrait pixels.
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

    if (!settled) {
      // Blend luminance directly toward #050505 background so zero globalAlpha switches are needed.
      effectiveGray = 5 + (effectiveGray - 5) * localAlpha;
    }

    const bucket = effectiveGray >= 252 ? GRAY_BUCKETS - 1 : (effectiveGray >> 2);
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

    // Fade canvas word pixels smoothly as the real DOM text takes over.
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
        // Cubic ease-out gives an energetic launch from the mouth and soft snap into letters.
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

        // Leave the grayscale mouth pure white; adopt UI text color only as pixels settle into letters.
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
  if (faceClipTopY > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, faceClipTopY, viewportW, Math.max(0, viewportH - faceClipTopY));
    ctx.clip();
    updateFaceAndDraw(timeSec, dtSec);
    updateWordBurstsAndDraw(dtSec);
    ctx.restore();
  } else {
    updateFaceAndDraw(timeSec, dtSec);
    updateWordBurstsAndDraw(dtSec);
  }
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
      // Left edge peeling outward left & slightly upward
      x[i] = rect.left + (Math.random() - 0.5) * 4;
      y[i] = rect.top + Math.random() * rect.height;
      vx[i] = -speed * (0.7 + Math.random() * 0.5);
      vy[i] = (Math.random() - 0.65) * speed * 0.7;
    } else if (edgePick < 0.76) {
      // Right edge peeling outward right & slightly upward
      x[i] = rect.left + rect.width + (Math.random() - 0.5) * 4;
      y[i] = rect.top + Math.random() * rect.height;
      vx[i] = speed * (0.7 + Math.random() * 0.5);
      vy[i] = (Math.random() - 0.65) * speed * 0.7;
    } else {
      // Top & bottom rims peeling softly away
      x[i] = rect.left + Math.random() * rect.width;
      const isTop = Math.random() < 0.5;
      y[i] = isTop ? rect.top : rect.top + rect.height;
      vx[i] = (Math.random() - 0.5) * speed * 0.9;
      vy[i] = (isTop ? -1 : 1) * speed * (0.5 + Math.random() * 0.5);
    }

    // Pure monochrome pixels (mid-gray to bright silver-white, zero colour).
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

/**
 * Subtle pure-grayscale pixel spark at the center of the skill sphere on entrance.
 */
export function spawnSphereSpark(originX: number, originY: number): void {
  spawnRadialGrayscaleBurst(originX, originY, CONFIG.skillSphere.sparkCount);
}

/**
 * Subtle pure-grayscale radial burst used by UI transitions (e.g. contact panel open/success, tray land dust).
 */
export function spawnPixelBurst(originX: number, originY: number, count: number): void {
  spawnRadialGrayscaleBurst(originX, originY, count);
}

/**
 * Subtle grayscale dust pixels that drift inward toward a target box as it resolves on scroll.
 */
export function spawnInwardDust(targetX: number, targetY: number, baseCount: number): void {
  if (reducedMotion || baseCount <= 0) return;

  const count = isMobileViewport ? Math.max(4, Math.round(baseCount * 0.6)) : baseCount;
  const pixelSize = isMobileViewport ? CONFIG.pixels.sizeMobile : CONFIG.pixels.sizeDesktop;

  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const gray = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TWO_PI + (Math.random() - 0.5) * 0.55;
    const dist = 56 + Math.random() * 54;
    const speed = dist * (1.35 + Math.random() * 0.45);

    x[i] = targetX + Math.cos(angle) * dist;
    y[i] = targetY + Math.sin(angle) * dist;
    vx[i] = -Math.cos(angle) * speed;
    vy[i] = -Math.sin(angle) * speed;
    gray[i] = Math.round(125 + Math.random() * 90);
  }

  activeScatterBursts.push({
    count,
    pixelSize,
    durationSec: 0.62,
    x,
    y,
    vx,
    vy,
    gray,
    elapsedSec: 0,
  });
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

  // Measure horizontal bounds of this word so pixels launch left-to-right organically.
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

    // Curve leftward and subtly upward in a natural spoken-stream trajectory.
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

  const rand = createSeededRandom(133791);
  const w = Math.max(1, viewportW);
  const h = Math.max(1, viewportH);
  const arcSpan = p.flightArcMaxPx - p.flightArcMinPx;

  for (let i = 0; i < faceCount; i++) {
    const tx = data.targetX[i] ?? 0;
    const ty = data.targetY[i] ?? 0;
    const nx = data.normX[i] ?? 0.5;
    const ny = data.normY[i] ?? 0.5;

    const spreadX = rand() * w;
    const spreadY = rand() * h;
    faceHomeX[i] = spreadX;
    faceHomeY[i] = spreadY;

    const dx = tx - spreadX;
    const dy = ty - spreadY;
    const len = Math.hypot(dx, dy) || 1;
    const sign = rand() < 0.5 ? -1 : 1;
    const arcMag = (p.flightArcMinPx + rand() * arcSpan) * sign;
    faceArcX[i] = (-dy / len) * arcMag;
    faceArcY[i] = (dx / len) * arcMag;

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

export function setFaceOpacity(opacity: number): void {
  faceOpacity = opacity < 0 ? 0 : opacity > 1 ? 1 : opacity;
  if (canvas) {
    canvas.dataset.faceOpacity = faceOpacity.toFixed(4);
  }
}

export function setFaceClipTop(topY: number): void {
  faceClipTopY = topY > 0 ? topY : 0;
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

  activeWordBursts.length = 0;
  activeScatterBursts.length = 0;
  ctx?.clearRect(0, 0, viewportW, viewportH);
  canvas = null;
  ctx = null;
  faceCount = 0;
  bgCount = 0;
  faceProgress = 0;
  faceOpacity = 1;
  faceClipTopY = 0;
  pointerActive = false;
}
