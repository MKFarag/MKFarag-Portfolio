import { CONFIG } from '../config';

export interface SampledPortrait {
  readonly count: number;
  readonly drawSize: number;
  readonly isMobile: boolean;
  readonly centerX: number;
  readonly centerY: number;
  readonly mouthX: number;
  readonly mouthY: number;
  readonly targetX: Float32Array;
  readonly targetY: Float32Array;
  readonly normX: Float32Array;
  readonly normY: Float32Array;
  // Pure grayscale 0..255 sorted by luminance bucket for minimal canvas fillStyle switches.
  readonly gray: Uint8Array;
}

const PROBE_SIZE = 96;
const GRAY_BUCKETS = 64;

let cachedSrc: string | null = null;
let cachedImage: HTMLImageElement | null = null;
let cachedOpaqueRatio = 0.55;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function measureOpaqueRatio(img: HTMLImageElement): number {
  const probe = document.createElement('canvas');
  probe.width = PROBE_SIZE;
  probe.height = PROBE_SIZE;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0.55;

  ctx.drawImage(img, 0, 0, PROBE_SIZE, PROBE_SIZE);
  const data = ctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE).data;

  let opaque = 0;
  const total = PROBE_SIZE * PROBE_SIZE;
  for (let i = 3; i < data.length; i += 4) {
    const alpha = data[i];
    if (alpha !== undefined && alpha >= CONFIG.pixels.alphaThreshold) {
      opaque++;
    }
  }
  return Math.max(0.1, opaque / total);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  if (cachedImage !== null && cachedSrc === src) {
    return Promise.resolve(cachedImage);
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      cachedImage = img;
      cachedSrc = src;
      cachedOpaqueRatio = measureOpaqueRatio(img);
      resolve(img);
    };
    img.onerror = () => {
      reject(new Error(`Failed to load portrait image: ${src}`));
    };
    img.src = src;
  });
}

function computeUniformPitch(
  drawW: number,
  drawH: number,
  basePixelSize: number,
  gap: number,
  maxParticles: number,
): number {
  let pitch = basePixelSize + gap;
  while (pitch < 24) {
    const cols = Math.floor(drawW / pitch);
    const rows = Math.floor(drawH / pitch);
    if (cols * rows * cachedOpaqueRatio <= maxParticles) {
      return pitch;
    }
    pitch += 1;
  }
  return pitch;
}

/**
 * Maps an RGB portrait pixel to pure high-contrast monochrome (0..255):
 * - Studio B&W gamma + contrast curve keeps eyes, brows, beard, and smile crisp.
 * - Pure grayscale luminance lift keeps dark suit/collar readable on #050505.
 * - Bottom fade smoothly dissolves the lower crop edge into the black background.
 */
function processGrayscaleLuminance(
  r: number,
  g: number,
  b: number,
  nx: number,
  ny: number,
  isEdge: boolean,
): number {
  const p = CONFIG.pixels;

  // Classic portrait B&W luminance weighting for natural skin/hair tonal separation.
  const rawLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

  // Apply configurable gamma + contrast curve around midtone pivot.
  let v = Math.pow(clamp(rawLum, 0, 1), p.bwGamma);
  v = (v - p.bwPivot) * p.bwContrast + p.bwPivot;
  v = clamp(v, 0, 1);

  // Lift dark neutral clothing (collar & suit shoulders) strictly in grayscale so it reads on black.
  const torsoRamp = smoothstep(p.clothingStartY, p.clothingFullY, ny);
  const neutralGate = smoothstep(p.clothingSaturationMax, 0.12, sat);
  const darkGate = smoothstep(p.clothingDarkThreshold + 0.12, 0.04, rawLum);
  const clothingWeight = torsoRamp * neutralGate * darkGate;

  let gray = v * 255;

  if (clothingWeight > 0.001) {
    const lifted = (p.minLuminance + (1 - p.minLuminance) * Math.min(1, rawLum * 1.15)) * 255;
    gray = gray + (Math.max(gray, lifted) - gray) * clothingWeight;
  } else if (ny < p.clothingStartY && gray < p.hairMinBrightness) {
    // Keep darkest hair curls subtly separated from #050505 without flattening facial shadows.
    const hairTopGate = smoothstep(0.38, 0.14, ny);
    gray += (p.hairMinBrightness - gray) * 0.65 * hairTopGate;
  }

  // Pure grayscale silhouette rim lift along shoulders and hair contour.
  if (isEdge) {
    const rimStrength = torsoRamp > 0.2 ? 1 : 0.45;
    gray += p.edgeRimBoost * rimStrength;
  }

  // Smooth dithered fade along the lower suit so it dissolves cleanly into #050505 before the viewport bottom.
  if (ny > p.bottomFadeStartY) {
    const fadeT = smoothstep(0.95, p.bottomFadeStartY, ny);
    const dither = (((Math.sin(nx * 127.1 + ny * 311.7) * 43758.5453) % 1) + 1) % 1;
    const factor = clamp(fadeT * (0.8 + dither * 0.26), 0, 1);
    gray = 5 + (gray - 5) * factor;
  }

  return clamp(Math.round(gray), 5, 255);
}

export function init(): void {
  // Sampling runs on demand with viewport dimensions.
}

export async function samplePortrait(
  src: string,
  viewportWidth: number,
  viewportHeight: number,
): Promise<SampledPortrait> {
  const img = await loadImage(src);
  const isMobile = viewportWidth < CONFIG.breakpoints.mobile;
  const p = CONFIG.pixels;

  const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  let drawH: number;
  let drawW: number;
  let centerX: number;
  let centerY: number;

  if (isMobile) {
    const maxW = viewportWidth * p.faceMobileWidthRatio;
    const maxH = viewportHeight * p.faceMobileHeightRatio;
    drawH = Math.min(maxH, maxW / aspect);
    drawW = drawH * aspect;
    centerX = viewportWidth * 0.5;
    centerY = viewportHeight * p.faceMobileCenterYRatio;
  } else {
    const maxW = viewportWidth * p.faceMaxWidthRatio;
    const maxH = viewportHeight * p.faceHeightRatio;
    drawH = Math.min(maxH, maxW / aspect);
    drawW = drawH * aspect;
    centerX = viewportWidth * p.faceRightCenterRatio;
    centerY = viewportHeight * p.faceVerticalCenterRatio;
  }

  const basePixelSize = isMobile ? p.sizeMobile : p.sizeDesktop;
  const gap = isMobile ? p.gapMobile : p.gapDesktop;
  const maxParticles = isMobile ? p.maxParticlesMobile : p.maxParticlesDesktop;
  const pitch = computeUniformPitch(drawW, drawH, basePixelSize, gap, maxParticles);
  const drawSize = Math.max(basePixelSize, pitch - gap);

  const cols = Math.max(1, Math.floor(drawW / pitch));
  const rows = Math.max(1, Math.floor(drawH / pitch));

  // Area-average onto the exact sample grid to avoid point-sampling aliasing.
  const offscreen = document.createElement('canvas');
  offscreen.width = cols;
  offscreen.height = rows;
  const ctx = offscreen.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not acquire 2D context for portrait sampling.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, cols, rows);
  const data = ctx.getImageData(0, 0, cols, rows).data;

  const totalGrid = cols * rows;
  const opaqueMask = new Uint8Array(totalGrid);
  let count = 0;

  for (let i = 0; i < totalGrid; i++) {
    const alpha = data[i * 4 + 3];
    if (alpha !== undefined && alpha >= p.alphaThreshold) {
      opaqueMask[i] = 1;
      count++;
    }
  }

  const rawTargetX = new Float32Array(count);
  const rawTargetY = new Float32Array(count);
  const rawNormX = new Float32Array(count);
  const rawNormY = new Float32Array(count);
  const rawGray = new Uint8Array(count);
  const bucketCounts = new Int32Array(GRAY_BUCKETS);

  const originX = Math.round(centerX - (cols * pitch) * 0.5);
  const originY = Math.round(centerY - (rows * pitch) * 0.5);

  // Track opaque portrait bounds and smile/teeth highlight centroid to compute mouth position.
  let minOpaqueX = Infinity;
  let maxOpaqueX = -Infinity;
  let minOpaqueY = Infinity;
  let maxOpaqueY = -Infinity;
  let mouthSumX = 0;
  let mouthSumY = 0;
  let mouthHits = 0;

  let writeIdx = 0;
  for (let row = 0; row < rows; row++) {
    const ny = rows > 1 ? row / (rows - 1) : 0;
    for (let col = 0; col < cols; col++) {
      const gridIdx = row * cols + col;
      if (opaqueMask[gridIdx] !== 1) continue;

      // Never treat the bottom crop edge of the torso as a rim silhouette edge.
      const isEdge =
        row < rows - 2 &&
        (col === 0 ||
          row === 0 ||
          col === cols - 1 ||
          opaqueMask[gridIdx - 1] !== 1 ||
          opaqueMask[gridIdx + 1] !== 1 ||
          opaqueMask[gridIdx - cols] !== 1 ||
          opaqueMask[gridIdx + cols] !== 1);

      const off = gridIdx * 4;
      const r = data[off] ?? 0;
      const g = data[off + 1] ?? 0;
      const b = data[off + 2] ?? 0;
      const nx = cols > 1 ? col / (cols - 1) : 0;

      const px = originX + col * pitch;
      const py = originY + row * pitch;

      if (px < minOpaqueX) minOpaqueX = px;
      if (px > maxOpaqueX) maxOpaqueX = px;
      if (py < minOpaqueY) minOpaqueY = py;
      if (py > maxOpaqueY) maxOpaqueY = py;

      // Detect bright teeth/smile pixels in central lower-face zone to anchor speech origin.
      if (nx >= 0.38 && nx <= 0.64 && ny >= 0.53 && ny <= 0.66 && r > 205 && g > 175 && b > 165) {
        mouthSumX += px;
        mouthSumY += py;
        mouthHits++;
      }

      const grayVal = processGrayscaleLuminance(r, g, b, nx, ny, isEdge);
      const bucket = grayVal >> 2;

      rawTargetX[writeIdx] = px;
      rawTargetY[writeIdx] = py;
      rawNormX[writeIdx] = nx;
      rawNormY[writeIdx] = ny;
      rawGray[writeIdx] = grayVal;
      bucketCounts[bucket] = (bucketCounts[bucket] ?? 0) + 1;
      writeIdx++;
    }
  }

  // Counting-sort particles by grayscale bucket so rendering needs at most 64 fillStyle switches.
  const bucketOffsets = new Int32Array(GRAY_BUCKETS);
  let running = 0;
  for (let b = 0; b < GRAY_BUCKETS; b++) {
    bucketOffsets[b] = running;
    running += bucketCounts[b] ?? 0;
  }

  const targetX = new Float32Array(count);
  const targetY = new Float32Array(count);
  const normX = new Float32Array(count);
  const normY = new Float32Array(count);
  const gray = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const gVal = rawGray[i] ?? 0;
    const b = gVal >> 2;
    const dest = bucketOffsets[b] ?? 0;
    bucketOffsets[b] = dest + 1;

    targetX[dest] = rawTargetX[i] ?? 0;
    targetY[dest] = rawTargetY[i] ?? 0;
    normX[dest] = rawNormX[i] ?? 0;
    normY[dest] = rawNormY[i] ?? 0;
    gray[dest] = gVal;
  }

  // Compute mouth position from detected smile pixels, falling back to portrait bounds + config ratio.
  const fallbackMouthX =
    Number.isFinite(minOpaqueX) && maxOpaqueX > minOpaqueX
      ? minOpaqueX + (maxOpaqueX - minOpaqueX) * CONFIG.heroSpeech.mouthNormX
      : centerX;
  const fallbackMouthY =
    Number.isFinite(minOpaqueY) && maxOpaqueY > minOpaqueY
      ? minOpaqueY + (maxOpaqueY - minOpaqueY) * CONFIG.heroSpeech.mouthNormY
      : centerY;

  const mouthX =
    (mouthHits >= 8 ? mouthSumX / mouthHits : fallbackMouthX) + CONFIG.heroSpeech.mouthOffsetX;
  const mouthY =
    (mouthHits >= 8 ? mouthSumY / mouthHits : fallbackMouthY) + CONFIG.heroSpeech.mouthOffsetY;

  return {
    count,
    drawSize,
    isMobile,
    centerX,
    centerY,
    mouthX,
    mouthY,
    targetX,
    targetY,
    normX,
    normY,
    gray,
  };
}

export function destroy(): void {
  cachedImage = null;
  cachedSrc = null;
}
