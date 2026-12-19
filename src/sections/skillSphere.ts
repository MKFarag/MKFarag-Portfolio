import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT, type SkillItem } from '../content';
import type { SceneDefinition, SceneTransitionContext } from '../scenes/sceneTypes';
import { prefersReducedMotion } from '../utils/reducedMotion';
import { createReveal, type RevealHandle } from '../utils/reveal';

export interface SphereSparkPoint {
  readonly x: number;
  readonly y: number;
}

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface SphereChip {
  readonly el: HTMLLIElement;
  readonly skill: SkillItem;
  readonly pos: Vec3;
  readonly entranceDelaySec: number;
  readonly sceneRandomFrac: number;
  hoverBlend: number;
  lastZIndex: number;
  lastPointerEvents: string;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

let sectionEl: HTMLElement | null = null;
let headerEl: HTMLElement | null = null;
let stageEl: HTMLElement | null = null;
let listEl: HTMLUListElement | null = null;
let educationEl: HTMLParagraphElement | null = null;

let chips: SphereChip[] = [];
let radiusPx = 235;
let lastRadiusWinW = 0;
let lastRadiusWinH = 0;
let lastRadiusStageW = 0;
let lastRadiusStageH = 0;

let isStaticMode = false;
let isMobileMode = false;
let isNearViewport = false;
let isTabHidden = false;
let hasEnteredThisVisit = false;
let isEntering = false;
const entranceProgress = { value: 0 };
let entranceTween: gsap.core.Tween | null = null;
let entranceElapsedSec = 0;
let maxEntranceDurationSec = 0;

// Scene-mode isolated state (unused when flag is off):
// - isSceneRunning keeps the rotation/render ticker running through in(), active, and out(), stopping only in onInactive().
// - isSceneInteractive gates hover/drag/focus so input is active only after in() completes and disabled at the start of out().
// - sceneIntro in [0, 1] is the single scalar owned by the sphere loop (GSAP never tweens sphere/chip transforms).
let isSceneMode = false;
let isSceneRunning = false;
let isSceneInteractive = false;
const sceneIntro = { value: 1 };

// Sphere 3D orientation as an orthonormal 3x3 world-space rotation matrix (row-major).
// Screen-space pre-multiplication eliminates Euler gimbal lock and left/right inversion after vertical tilt.
let m00 = 1;
let m01 = 0;
let m02 = 0;
let m10 = 0;
let m11 = 1;
let m12 = 0;
let m20 = 0;
let m21 = 0;
let m22 = 1;

// Cumulative angular counters (for diagnostics) & screen-space angular velocity (rad/s)
let rotX: number = CONFIG.skillSphere.initialTiltXRad;
let rotY = 0;
let velX = 0; // screen-vertical pitch velocity (positive moves front down)
let velY = 0; // screen-horizontal yaw velocity (positive moves front right)
let autoRotateFactor = 1;
let wobbleTimeSec = 0;
let resumeAutoAfterMs = 0;

// Drag & hover/tap state
let hoveredIndex = -1;
let pointerDown = false;
let isDragging = false;
let activePointerId: number | null = null;
let downX = 0;
let downY = 0;
let prevX = 0;
let prevY = 0;
let lastMoveMs = 0;

let tickerFn: ((_time: number, deltaMs: number) => void) | null = null;
let activeObserver: IntersectionObserver | null = null;
let revealHandle: RevealHandle | null = null;
let sparkCallback: ((point: SphereSparkPoint) => void) | null = null;

let handleVisibilityChange: (() => void) | null = null;
let handleStagePointerDown: ((event: PointerEvent) => void) | null = null;
let handleStagePointerMove: ((event: PointerEvent) => void) | null = null;
let handleStagePointerUp: ((event: PointerEvent) => void) | null = null;
let handleKeyDown: ((event: KeyboardEvent) => void) | null = null;

function resetOrientationMatrix(): void {
  const tilt = -CONFIG.skillSphere.initialTiltXRad;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  m00 = 1;
  m01 = 0;
  m02 = 0;
  m10 = 0;
  m11 = c;
  m12 = s;
  m20 = 0;
  m21 = -s;
  m22 = c;
  rotX = CONFIG.skillSphere.initialTiltXRad;
  rotY = 0;
}

function orthonormalizeMatrix(): void {
  const len0 = Math.hypot(m00, m01, m02) || 1;
  m00 /= len0;
  m01 /= len0;
  m02 /= len0;

  const dot01 = m10 * m00 + m11 * m01 + m12 * m02;
  m10 -= dot01 * m00;
  m11 -= dot01 * m01;
  m12 -= dot01 * m02;
  const len1 = Math.hypot(m10, m11, m12) || 1;
  m10 /= len1;
  m11 /= len1;
  m12 /= len1;

  // Row 2 = Row 0 x Row 1 (preserves det = +1)
  m20 = m01 * m12 - m02 * m11;
  m21 = m02 * m10 - m00 * m12;
  m22 = m00 * m11 - m01 * m10;
}

/**
 * Pre-multiplies the sphere orientation in screen space:
 * - dYaw > 0 always turns front chips strictly RIGHT (around screen vertical Y axis).
 * - dPitch > 0 always turns front chips strictly DOWN (around screen horizontal X axis).
 */
function applyScreenRotation(dYaw: number, dPitch: number): void {
  if (dYaw !== 0) {
    const cy = Math.cos(dYaw);
    const sy = Math.sin(dYaw);
    const n00 = cy * m00 + sy * m20;
    const n01 = cy * m01 + sy * m21;
    const n02 = cy * m02 + sy * m22;
    const n20 = -sy * m00 + cy * m20;
    const n21 = -sy * m01 + cy * m21;
    const n22 = -sy * m02 + cy * m22;
    m00 = n00;
    m01 = n01;
    m02 = n02;
    m20 = n20;
    m21 = n21;
    m22 = n22;
    rotY += dYaw;
  }

  if (dPitch !== 0) {
    const cx = Math.cos(dPitch);
    const sx = Math.sin(dPitch);
    const n10 = cx * m10 + sx * m20;
    const n11 = cx * m11 + sx * m21;
    const n12 = cx * m12 + sx * m22;
    const n20 = -sx * m10 + cx * m20;
    const n21 = -sx * m11 + cx * m21;
    const n22 = -sx * m12 + cx * m22;
    m10 = n10;
    m11 = n11;
    m12 = n12;
    m20 = n20;
    m21 = n21;
    m22 = n22;
    rotX -= dPitch;
  }

  if (dYaw !== 0 || dPitch !== 0) {
    orthonormalizeMatrix();
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function chordDistSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function generateFibonacciPoints(count: number): Vec3[] {
  const points: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) / count) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = GOLDEN_ANGLE * i;
    points.push({
      x: Math.cos(theta) * r,
      y,
      z: Math.sin(theta) * r,
    });
  }
  return points;
}

/**
 * Selects `k` indices from the Fibonacci sphere that maximise the minimum pairwise distance
 * between highlighted chips, ensuring 2-3 highlighted chips always sit prominently at the front.
 */
function pickMaximallySpacedIndices(points: readonly Vec3[], k: number): number[] {
  const n = points.length;
  if (k <= 0 || n === 0) return [];
  if (k >= n) return points.map((_, idx) => idx);

  // Anchor near the equator facing front so initial load shows well-framed highlights.
  let firstIdx = Math.floor(n / 2);
  let bestFrontScore = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (!p) continue;
    const score = p.z - Math.abs(p.y) * 1.4;
    if (score > bestFrontScore) {
      bestFrontScore = score;
      firstIdx = i;
    }
  }

  const selected: number[] = [firstIdx];
  const used = new Uint8Array(n);
  used[firstIdx] = 1;

  while (selected.length < k) {
    let bestCandidate = -1;
    let bestMinDist = -1;

    for (let i = 0; i < n; i++) {
      if (used[i] === 1) continue;
      const cand = points[i];
      if (!cand) continue;

      let minD = Infinity;
      for (const sIdx of selected) {
        const sp = points[sIdx];
        if (!sp) continue;
        const d = chordDistSq(cand, sp);
        if (d < minD) minD = d;
      }

      if (minD > bestMinDist) {
        bestMinDist = minD;
        bestCandidate = i;
      }
    }

    if (bestCandidate === -1) break;
    selected.push(bestCandidate);
    used[bestCandidate] = 1;
  }

  // Local 1-swap refinement to further tighten minimum pairwise separation across all k picks.
  const minPairwiseOf = (indices: readonly number[]): number => {
    let minD = Infinity;
    for (let a = 0; a < indices.length; a++) {
      const pa = points[indices[a] ?? 0];
      if (!pa) continue;
      for (let b = a + 1; b < indices.length; b++) {
        const pb = points[indices[b] ?? 0];
        if (!pb) continue;
        const d = chordDistSq(pa, pb);
        if (d < minD) minD = d;
      }
    }
    return minD;
  };

  let currentMin = minPairwiseOf(selected);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let sPos = 0; sPos < selected.length; sPos++) {
      const prevIdx = selected[sPos] ?? 0;
      for (let cand = 0; cand < n; cand++) {
        if (used[cand] === 1) continue;
        selected[sPos] = cand;
        const nextMin = minPairwiseOf(selected);
        if (nextMin > currentMin + 1e-6) {
          used[prevIdx] = 0;
          used[cand] = 1;
          currentMin = nextMin;
          improved = true;
          break;
        }
        selected[sPos] = prevIdx;
      }
    }
    if (!improved) break;
  }

  return selected;
}

function ensureSphereRadius(force = false): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const sw = stageEl?.clientWidth ?? 0;
  const sh = stageEl?.clientHeight ?? 0;
  if (
    !force &&
    lastRadiusWinW === w &&
    lastRadiusWinH === h &&
    lastRadiusStageW === sw &&
    lastRadiusStageH === sh &&
    radiusPx > 0
  ) {
    return;
  }
  lastRadiusWinW = w;
  lastRadiusWinH = h;
  lastRadiusStageW = sw;
  lastRadiusStageH = sh;
  radiusPx = computeSphereRadius();
}
function computeSphereRadius(): number {
  const ss = CONFIG.skillSphere;
  const count = CONTENT.skillsSection.skills.length;
  const countScale = Math.sqrt(Math.max(1, count) / ss.referenceSkillCount);
  const vmin = Math.min(window.innerWidth, window.innerHeight);
  const base =
    (isMobileMode ? ss.baseRadiusMobile : vmin * ss.desktopRadiusVminRatio) * countScale;

  const stageW = stageEl?.clientWidth || window.innerWidth;
  const stageH = stageEl?.clientHeight || (isMobileMode ? 380 : Math.round(vmin * 0.74));
  // Leave room for chip half-widths on 360-414px screens so edge chips never clip horizontally.
  const maxW = isMobileMode ? Math.max(82, stageW * 0.5 - 66) : stageW * 0.42;
  const maxH = stageH * (isMobileMode ? 0.38 : 0.42);

  return Math.max(82, Math.round(Math.min(base, maxW, maxH)));
}

function setHoveredChip(index: number): void {
  if (hoveredIndex === index) return;

  if (hoveredIndex >= 0) {
    chips[hoveredIndex]?.el.classList.remove('skill-chip--hovered');
  }
  hoveredIndex = index;
  if (hoveredIndex >= 0) {
    chips[hoveredIndex]?.el.classList.add('skill-chip--hovered');
  }
}

function renderSphereChips(dtSec: number): void {
  if (isStaticMode || chips.length === 0) return;

  const ss = CONFIG.skillSphere;
  const fov = radiusPx * ss.fovMultiplier;
  const hoverRate = 1 - Math.exp(-ss.hoverEaseRate * dtSec);

  for (let i = 0; i < chips.length; i++) {
    const chip = chips[i];
    if (!chip) continue;

    // Ease individual chip hover boost smoothly forward (scale ~1.15, green outline).
    const targetHover = i === hoveredIndex ? 1 : 0;
    chip.hoverBlend += (targetHover - chip.hoverBlend) * hoverRate;
    if (Math.abs(targetHover - chip.hoverBlend) < 0.002) {
      chip.hoverBlend = targetHover;
    }

    // Before the section enters reveal window (legacy mode), keep chips parked invisibly at center.
    if (!isSceneMode && !hasEnteredThisVisit) {
      chip.el.style.transform = 'translate3d(0px, 0px, 0px) translate(-50%, -50%) scale(0.3)';
      chip.el.style.opacity = '0';
      chip.el.style.zIndex = '1';
      chip.el.style.pointerEvents = 'none';
      chip.lastZIndex = 1;
      chip.lastPointerEvents = 'none';
      continue;
    }

    // Rotate unit sphere coordinates through the screen-space orthonormal 3x3 orientation matrix.
    const { x: x0, y: y0, z: z0 } = chip.pos;
    const x1 = m00 * x0 + m01 * y0 + m02 * z0;
    const y2 = m10 * x0 + m11 * y0 + m12 * z0;
    const z2 = m20 * x0 + m21 * y0 + m22 * z0;

    // Depth cues (0 = farthest back, 1 = closest front).
    const depth = (z2 + 1) * 0.5;
    const depthScale = lerp(ss.backScale, ss.frontMaxScale, depth);
    const depthOpacity = lerp(ss.backOpacity, ss.frontOpacity, Math.pow(depth, 1.15));

    const hb = chip.hoverBlend;
    const baseScale = lerp(depthScale, ss.hoverScale, hb);

    let screenX: number;
    let screenY: number;
    let finalScale: number;
    let finalOpacity: number;
    let nextPtr: string;

    if (isSceneMode) {
      // Single intro scalar in [0, 1] owned by the sphere loop (per-chip stagger in first 40%).
      const scfg = CONFIG.scenes.skills;
      const spread = scfg.chipStaggerSpread;
      const local = clamp((sceneIntro.value - chip.sceneRandomFrac * spread) / Math.max(0.01, 1 - spread), 0, 1);
      const radiusMult = lerp(scfg.introRadiusMin, 1, local);
      const chipScaleMult = lerp(scfg.introChipScaleMin, 1, local);
      const effRadius = radiusPx * radiusMult;
      const persp = fov / Math.max(40, fov - z2 * effRadius);

      screenX = x1 * effRadius * persp;
      screenY = y2 * effRadius * persp;
      finalScale = baseScale * chipScaleMult;
      finalOpacity = lerp(depthOpacity, 1, hb) * local;
      nextPtr = isSceneInteractive && finalOpacity > 0.12 ? 'auto' : 'none';
    } else {
      let expand = 1;
      let entranceFade = 1;
      if (isEntering) {
        const raw = (entranceElapsedSec - chip.entranceDelaySec) / ss.entranceDurationSec;
        const local = clamp(raw, 0, 1);
        expand = easeOutCubic(local);
        entranceFade = clamp(local * 2.2, 0, 1);
      }

      const persp = fov / Math.max(40, fov - z2 * radiusPx);
      screenX = x1 * radiusPx * persp * expand;
      screenY = y2 * radiusPx * persp * expand;
      finalScale = isEntering ? lerp(0.32, baseScale, expand) : baseScale;
      finalOpacity = lerp(depthOpacity, 1, hb) * entranceFade;
      nextPtr = finalOpacity > 0.12 ? 'auto' : 'none';
    }

    const zIndex = hb > 0.05 ? 100 : Math.round(depth * 60) + 1;

    // Upright billboard: translate3d + uniform scale only, never rotate text.
    chip.el.style.transform = `translate3d(${screenX.toFixed(1)}px, ${screenY.toFixed(1)}px, 0px) translate(-50%, -50%) scale(${finalScale.toFixed(4)})`;
    chip.el.style.opacity = finalOpacity <= 0.002 ? '0' : finalOpacity.toFixed(3);
    if (chip.lastZIndex !== zIndex) {
      chip.el.style.zIndex = String(zIndex);
      chip.lastZIndex = zIndex;
    }
    if (chip.lastPointerEvents !== nextPtr) {
      chip.el.style.pointerEvents = nextPtr;
      chip.lastPointerEvents = nextPtr;
    }
  }
}

function tickSphere(deltaMs: number): void {
  if (isStaticMode || isTabHidden) return;
  if (isSceneMode ? !isSceneRunning : !isNearViewport) return;

  const ss = CONFIG.skillSphere;
  const dtSec = Math.min(CONFIG.pixels.maxFrameDeltaSec, Math.max(0.001, deltaMs * 0.001));
  const nowMs = performance.now();

  // Ease auto-rotation to a stop (~0.4s) when hovering/focusing a chip, dragging, or within post-drag cooldown.
  // While entering/leaving in scene mode (non-interactive), auto-rotation runs continuously.
  const shouldPauseAuto =
    isSceneMode && !isSceneInteractive
      ? false
      : isDragging || hoveredIndex !== -1 || nowMs < resumeAutoAfterMs;
  const targetAuto = shouldPauseAuto ? 0 : 1;
  const autoRate = targetAuto < autoRotateFactor ? ss.hoverStopEaseRate : ss.autoResumeEaseRate;
  autoRotateFactor += (targetAuto - autoRotateFactor) * (1 - Math.exp(-autoRate * dtSec));
  if (Math.abs(targetAuto - autoRotateFactor) < 0.002) {
    autoRotateFactor = targetAuto;
  }

  // Rotation + inertia when not actively dragging.
  if (!isDragging) {
    // Damp inertia slightly faster if a chip is hovered so it settles quickly for reading.
    const decayRate = hoveredIndex !== -1 ? ss.inertiaDecay * 2.2 : ss.inertiaDecay;
    const decay = Math.exp(-decayRate * dtSec);
    velX *= decay;
    velY *= decay;

    if (Math.abs(velX) < 0.004) velX = 0;
    if (Math.abs(velY) < 0.004) velY = 0;

    let stepYaw = velY * dtSec;
    let stepPitch = velX * dtSec;

    if (autoRotateFactor > 0.001) {
      wobbleTimeSec += dtSec * autoRotateFactor;
      // Smooth harmonic axis wobble (incommensurate frequencies, zero jumps).
      const autoVelY =
        ss.autoRotateYRadPerSec *
        (1 + 0.18 * Math.sin(wobbleTimeSec * 0.37) + 0.1 * Math.cos(wobbleTimeSec * 0.618));
      const autoVelX =
        ss.autoWobbleXRadPerSec *
        (Math.sin(wobbleTimeSec * 0.29 + 1.1) * 0.65 +
          Math.cos(wobbleTimeSec * 0.471 + 2.4) * 0.35);

      stepYaw += autoVelY * autoRotateFactor * dtSec;
      stepPitch -= autoVelX * autoRotateFactor * dtSec;
    }

    applyScreenRotation(stepYaw, stepPitch);
  }

  renderSphereChips(dtSec);
}

function startTicker(): void {
  if (tickerFn !== null || isStaticMode) return;
  tickerFn = (_time: number, deltaMs: number): void => {
    tickSphere(deltaMs);
  };
  gsap.ticker.add(tickerFn);
}

function stopTicker(): void {
  if (tickerFn !== null) {
    gsap.ticker.remove(tickerFn);
    tickerFn = null;
  }
}

function triggerEntrance(): void {
  if (isStaticMode) return;
  if (hasEnteredThisVisit && !isEntering) return;

  isNearViewport = true;
  startTicker();
  const isResuming = hasEnteredThisVisit && isEntering;
  hasEnteredThisVisit = true;
  isEntering = true;
  entranceTween?.kill();
  if (!isResuming) {
    entranceProgress.value = 0;
    entranceElapsedSec = 0;
  }
  setHoveredChip(-1);

  if (!isResuming && sparkCallback && stageEl) {
    const rect = stageEl.getBoundingClientRect();
    sparkCallback({
      x: rect.left + rect.width * 0.5,
      y: rect.top + rect.height * 0.5,
    });
  }

  entranceTween = gsap.to(entranceProgress, {
    value: 1,
    duration: Math.max(0.15, CONFIG.reveal.duration * (1 - entranceProgress.value)),
    ease: CONFIG.reveal.ease,
    onUpdate: () => {
      entranceElapsedSec = entranceProgress.value * maxEntranceDurationSec;
      renderSphereChips(0.016);
    },
    onComplete: () => {
      entranceTween = null;
      entranceProgress.value = 1;
      entranceElapsedSec = maxEntranceDurationSec;
      isEntering = false;
      renderSphereChips(0.016);
    },
  });
}

function resetForReplay(): void {
  entranceTween?.kill();
  entranceTween = null;
  entranceProgress.value = 0;
  hasEnteredThisVisit = false;
  isEntering = false;
  entranceElapsedSec = 0;
  velX = 0;
  velY = 0;
  setHoveredChip(-1);
  renderSphereChips(0.016);
}

function applyStaticGridMode(): void {
  stopTicker();
  setHoveredChip(-1);
  hasEnteredThisVisit = true;
  isEntering = false;

  if (sectionEl) {
    sectionEl.classList.add('skills--static');
  }

  for (const chip of chips) {
    chip.el.style.transform = '';
    chip.el.style.opacity = '';
    chip.el.style.zIndex = '';
    chip.el.style.pointerEvents = '';
    chip.hoverBlend = 0;
  }
}

function setupObservers(): void {
  teardownObservers();
  if (!sectionEl || isStaticMode) return;

  const ss = CONFIG.skillSphere;

  // Pause shared ticker when far off-screen to save CPU without resetting revealed state.
  activeObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      isNearViewport = entry.isIntersecting;
      if (isNearViewport) {
        radiusPx = computeSphereRadius();
        startTicker();
        renderSphereChips(0.016);
      } else {
        stopTicker();
      }
    },
    {
      rootMargin: `${ss.viewportMarginPx}px 0px ${ss.viewportMarginPx}px 0px`,
      threshold: 0,
    },
  );
  activeObserver.observe(sectionEl);
}

function teardownObservers(): void {
  activeObserver?.disconnect();
  activeObserver = null;
}

function setupReveal(): void {
  revealHandle?.destroy();
  revealHandle = null;
  if (!sectionEl || !headerEl || !stageEl || !educationEl) return;

  revealHandle = createReveal({
    trigger: sectionEl,
    targets: [headerEl, stageEl, educationEl],
    onEnter: () => {
      if (!isStaticMode) {
        triggerEntrance();
      }
    },
    onReverseStart: () => {
      if (!isStaticMode) {
        entranceTween?.kill();
        entranceTween = null;
      }
    },
    onReverseComplete: () => {
      if (!isStaticMode) {
        resetForReplay();
      }
    },
  });
}

function bindInteractions(): void {
  if (!stageEl) return;

  handleStagePointerDown = (event: PointerEvent): void => {
    if (isStaticMode) return;
    if (isSceneMode && !isSceneInteractive) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointerDown = true;
    isDragging = false;
    activePointerId = event.pointerId;
    downX = event.clientX;
    downY = event.clientY;
    prevX = event.clientX;
    prevY = event.clientY;
    lastMoveMs = performance.now();
    velX = 0;
    velY = 0;
  };

  handleStagePointerMove = (event: PointerEvent): void => {
    if (!pointerDown || activePointerId !== event.pointerId || isStaticMode) return;
    if (isSceneMode && !isSceneInteractive) return;

    const totalDx = event.clientX - downX;
    const totalDy = event.clientY - downY;

    if (!isDragging && Math.hypot(totalDx, totalDy) >= CONFIG.skillSphere.dragThresholdPx) {
      isDragging = true;
      stageEl?.classList.add('skills__stage--dragging');
      stageEl?.setPointerCapture(event.pointerId);
      setHoveredChip(-1);
      prevX = event.clientX;
      prevY = event.clientY;
      lastMoveMs = performance.now();
    }

    if (!isDragging) return;

    const nowMs = performance.now();
    resumeAutoAfterMs = nowMs + CONFIG.skillSphere.dragResumeDelayMs;

    const dx = event.clientX - prevX;
    const dy = event.clientY - prevY;
    const dtSec = clamp((nowMs - lastMoveMs) * 0.001, 0.004, 0.05);
    prevX = event.clientX;
    prevY = event.clientY;
    lastMoveMs = nowMs;

    const sens = CONFIG.skillSphere.dragSensitivity;
    const dYaw = dx * sens;
    const dPitch = dy * sens;

    applyScreenRotation(dYaw, dPitch);

    // Frame-rate-independent screen-space angular velocity (rad/s) for smooth post-drag inertia.
    const maxV = CONFIG.skillSphere.maxInertiaVel;
    velY = clamp(velY * 0.45 + (dYaw / dtSec) * 0.55, -maxV, maxV);
    velX = clamp(velX * 0.45 + (dPitch / dtSec) * 0.55, -maxV, maxV);
  };

  handleStagePointerUp = (event: PointerEvent): void => {
    if (!pointerDown || activePointerId !== event.pointerId) return;

    const wasDragging = isDragging;
    const staleMs = performance.now() - lastMoveMs;
    pointerDown = false;
    isDragging = false;
    activePointerId = null;
    stageEl?.classList.remove('skills__stage--dragging');

    if (stageEl?.hasPointerCapture(event.pointerId)) {
      stageEl.releasePointerCapture(event.pointerId);
    }

    if (wasDragging) {
      if (staleMs > 90) {
        velX = 0;
        velY = 0;
      }
      resumeAutoAfterMs = performance.now() + CONFIG.skillSphere.dragResumeDelayMs;
      return;
    }

    // Tap handling for touch devices (tap chip to focus/pause, tap empty area to resume).
    if (event.pointerType !== 'mouse') {
      const target = event.target as HTMLElement | null;
      const chipEl = target?.closest<HTMLLIElement>('.skill-chip');
      if (chipEl) {
        const idx = Number(chipEl.dataset.chipIndex ?? '-1');
        setHoveredChip(idx === hoveredIndex ? -1 : idx);
      } else {
        setHoveredChip(-1);
      }
    }
  };

  handleKeyDown = (event: KeyboardEvent): void => {
    if (isStaticMode || isTabHidden) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.documentElement.classList.contains('is-modal-open')) return;

    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable]')) return;

    if (isSceneMode) {
      if (!isSceneInteractive) return;
    } else {
      if (!isNearViewport || !sectionEl) return;
      const focusInside = Boolean(target && sectionEl.contains(target));
      if (!focusInside) {
        const rect = sectionEl.getBoundingClientRect();
        const vh = window.innerHeight || 800;
        if (!(rect.top < vh * 0.55 && rect.bottom > vh * 0.45)) return;
      }
    }

    event.preventDefault();
    setHoveredChip(-1);
    const dir = event.key === 'ArrowRight' ? 1 : -1;
    const maxV = CONFIG.skillSphere.maxInertiaVel;
    velY = clamp(velY * 0.35 + dir * 2.4, -maxV, maxV);
    resumeAutoAfterMs = performance.now() + CONFIG.skillSphere.dragResumeDelayMs;
  };

  stageEl.addEventListener('pointerdown', handleStagePointerDown);
  stageEl.addEventListener('pointermove', handleStagePointerMove);
  stageEl.addEventListener('pointerup', handleStagePointerUp);
  stageEl.addEventListener('pointercancel', handleStagePointerUp);
  document.addEventListener('keydown', handleKeyDown);
}

function unbindInteractions(): void {
  if (stageEl) {
    if (handleStagePointerDown) stageEl.removeEventListener('pointerdown', handleStagePointerDown);
    if (handleStagePointerMove) stageEl.removeEventListener('pointermove', handleStagePointerMove);
    if (handleStagePointerUp) {
      stageEl.removeEventListener('pointerup', handleStagePointerUp);
      stageEl.removeEventListener('pointercancel', handleStagePointerUp);
    }
  }
  if (handleKeyDown) {
    document.removeEventListener('keydown', handleKeyDown);
  }
  handleStagePointerDown = null;
  handleStagePointerMove = null;
  handleStagePointerUp = null;
  handleKeyDown = null;
}

export function onEntranceSpark(handler: (point: SphereSparkPoint) => void): void {
  sparkCallback = handler;
}

export function syncViewportMode(): void {
  if (!sectionEl) return;

  const prevStatic = isStaticMode;
  isStaticMode = prefersReducedMotion();
  isMobileMode = window.innerWidth < CONFIG.breakpoints.mobile;

  if (isStaticMode) {
    teardownObservers();
    applyStaticGridMode();
    return;
  }

  sectionEl.classList.remove('skills--static');
  radiusPx = computeSphereRadius();

  if (prevStatic !== isStaticMode) {
    resetForReplay();
    if (!isSceneMode) {
      setupObservers();
      setupReveal();
    }
  } else {
    renderSphereChips(0.016);
  }
}

export function init(): void {
  sectionEl = document.getElementById('skills');
  if (!sectionEl) return;

  const ss = CONFIG.skillSphere;
  isTabHidden = document.hidden;
  isStaticMode = prefersReducedMotion();
  isMobileMode = window.innerWidth < CONFIG.breakpoints.mobile;
  resetOrientationMatrix();
  velX = 0;
  velY = 0;
  autoRotateFactor = 1;
  wobbleTimeSec = 0;
  resumeAutoAfterMs = 0;
  hoveredIndex = -1;
  hasEnteredThisVisit = false;
  isEntering = false;
  chips = [];

  const container = document.createElement('div');
  container.className = 'container skills__container';

  const header = document.createElement('div');
  header.className = 'skills__header';
  headerEl = header;

  const headerMain = document.createElement('div');
  headerMain.className = 'skills__header-main';

  const heading = document.createElement('h2');
  heading.id = 'skills-heading';
  heading.className = 'section-heading';
  heading.textContent = CONTENT.skillsSection.heading;

  headerMain.append(heading);
  header.append(headerMain);

  stageEl = document.createElement('div');
  stageEl.className = 'skills__stage';

  // Expose all chip typography & colour tokens directly from CONFIG.skillSphere.
  stageEl.style.setProperty('--chip-bg', ss.chipBg);
  stageEl.style.setProperty('--chip-hl-bg', ss.highlightedBg);
  stageEl.style.setProperty(
    '--chip-hl-size',
    `clamp(${ss.highlightedFontSizePx}px, ${ss.highlightedFontVmin}vmin, ${ss.highlightedFontMaxPx}px)`,
  );
  stageEl.style.setProperty('--chip-hl-weight', String(ss.highlightedFontWeight));
  stageEl.style.setProperty('--chip-hl-color', ss.highlightedTextColor);
  stageEl.style.setProperty(
    '--chip-reg-size',
    `clamp(${ss.regularFontSizePx}px, ${ss.regularFontVmin}vmin, ${ss.regularFontMaxPx}px)`,
  );
  stageEl.style.setProperty('--chip-reg-weight', String(ss.regularFontWeight));
  stageEl.style.setProperty('--chip-reg-color', ss.regularTextColor);
  stageEl.style.setProperty('--chip-reg-border', ss.regularBorderColor);

  listEl = document.createElement('ul');
  listEl.className = 'skills__sphere';
  listEl.setAttribute('aria-label', CONTENT.skillsSection.heading);

  // Order skills with highlighted ones first (also powers reduced-motion static grid order).
  const highlighted = CONTENT.skillsSection.skills.filter((s) => s.highlight);
  const regular = CONTENT.skillsSection.skills.filter((s) => !s.highlight);
  const orderedSkills = [...highlighted, ...regular];

  // Generate Fibonacci sphere points and place highlighted chips at maximally separated slots.
  const fibPoints = generateFibonacciPoints(orderedSkills.length);
  const hlIndices = pickMaximallySpacedIndices(fibPoints, highlighted.length);
  const hlSet = new Set<number>(hlIndices);
  const regIndices: number[] = [];
  for (let i = 0; i < fibPoints.length; i++) {
    if (!hlSet.has(i)) regIndices.push(i);
  }
  const slotAssignment = [...hlIndices, ...regIndices];

  const sceneRand = createSeededRandom(90210);
  orderedSkills.forEach((skill, idx) => {
    const li = document.createElement('li');
    li.className = skill.highlight ? 'skill-chip skill-chip--highlighted' : 'skill-chip';
    li.textContent = skill.label;
    li.dataset.chipIndex = String(idx);
    li.tabIndex = 0;

    li.addEventListener('pointerenter', (event: PointerEvent) => {
      if (isSceneMode && !isSceneInteractive) return;
      if (event.pointerType === 'mouse' && !isDragging && !isStaticMode) {
        setHoveredChip(idx);
      }
    });
    li.addEventListener('pointerleave', (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && hoveredIndex === idx) {
        setHoveredChip(-1);
      }
    });
    li.addEventListener('focus', () => {
      if (isSceneMode && !isSceneInteractive) return;
      if (!isStaticMode) setHoveredChip(idx);
    });
    li.addEventListener('blur', () => {
      if (hoveredIndex === idx) setHoveredChip(-1);
    });

    listEl?.appendChild(li);

    const point = fibPoints[slotAssignment[idx] ?? idx] ?? { x: 0, y: 0, z: 1 };
    chips.push({
      el: li,
      skill,
      pos: point,
      entranceDelaySec: idx * ss.entranceStaggerSec,
      sceneRandomFrac: sceneRand(),
      hoverBlend: 0,
      lastZIndex: -1,
      lastPointerEvents: '',
    });
  });

  maxEntranceDurationSec =
    Math.max(0, chips.length - 1) * ss.entranceStaggerSec + ss.entranceDurationSec;

  // Quiet single-line education strip under the skill sphere (wraps into separate lines on mobile).
  const eduEl = document.createElement('p');
  eduEl.className = 'skills__education';
  educationEl = eduEl;

  const eduPrefix = document.createElement('span');
  eduPrefix.className = 'skills__edu-prefix';
  eduPrefix.textContent = CONTENT.skillsSection.education.prefix;
  eduEl.appendChild(eduPrefix);

  CONTENT.skillsSection.education.items.forEach((itemText, idx) => {
    if (idx > 0) {
      const sep = document.createElement('span');
      sep.className = 'skills__edu-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      eduEl.appendChild(sep);
    }
    const itemSpan = document.createElement('span');
    itemSpan.className = 'skills__edu-item';
    itemSpan.textContent = itemText;
    eduEl.appendChild(itemSpan);
  });

  stageEl.appendChild(listEl);
  container.append(header, stageEl, eduEl);
  sectionEl.replaceChildren(container);

  handleVisibilityChange = (): void => {
    isTabHidden = document.hidden;
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  bindInteractions();
  syncViewportMode();
  if (!isStaticMode) {
    setupObservers();
  }
  setupReveal();

  Reflect.set(stageEl, '__skillSphere', {
    getState: () => ({
      rotX: Number(rotX.toFixed(4)),
      rotY: Number(rotY.toFixed(4)),
      autoRotateFactor: Number(autoRotateFactor.toFixed(3)),
      hoveredIndex,
      isDragging,
      resumeCooldownMs: Math.max(0, Math.round(resumeAutoAfterMs - performance.now())),
      intro: Number(sceneIntro.value.toFixed(3)),
      isRunning: isSceneMode ? isSceneRunning : isNearViewport,
      isInteractive: isSceneMode ? isSceneInteractive : !isStaticMode,
      radiusPx,
    }),
  });
}

function clearInlineMotion(el: HTMLElement | null): void {
  if (!el) return;
  gsap.set(el, { clearProps: 'opacity,visibility,transform' });
}

export function getSceneDefinition(): SceneDefinition | null {
  if (!sectionEl) return null;
  const el = sectionEl;

  return {
    id: 'skills',
    hash: '#skills',
    label: CONTENT.scenes.labels.skills,
    el,
    headingSelector: '#skills-heading',
    hasPortrait: false,

    mount(): void {
      isSceneMode = true;
      isSceneRunning = false;
      isSceneInteractive = false;
      sceneIntro.value = 0;
      hasEnteredThisVisit = true;
      isEntering = false;
      entranceTween?.kill();
      entranceTween = null;
      revealHandle?.destroy();
      revealHandle = null;
      teardownObservers();
      stopTicker();
      setHoveredChip(-1);
      ensureSphereRadius(true);
      clearInlineMotion(headerEl);
      clearInlineMotion(stageEl);
      clearInlineMotion(listEl);
      clearInlineMotion(educationEl);
      renderSphereChips(0.016);
    },

    unmount(): void {
      isSceneMode = false;
      isSceneRunning = false;
      isSceneInteractive = false;
      sceneIntro.value = 1;
      stopTicker();
      setHoveredChip(-1);
      clearInlineMotion(headerEl);
      clearInlineMotion(stageEl);
      clearInlineMotion(listEl);
      clearInlineMotion(educationEl);
      if (!isStaticMode) {
        resetForReplay();
        setupObservers();
      }
      setupReveal();
    },

    in(ctx: SceneTransitionContext): gsap.core.Timeline {
      const cfg = CONFIG.scenes.skills;
      const inDur = cfg.inDuration;
      isSceneRunning = true;
      isSceneInteractive = false;
      hasEnteredThisVisit = true;
      isEntering = false;
      setHoveredChip(-1);
      pointerDown = false;
      isDragging = false;
      activePointerId = null;
      stageEl?.classList.remove('skills__stage--dragging');
      autoRotateFactor = Math.max(autoRotateFactor, 0.5);
      resumeAutoAfterMs = 0;

      ensureSphereRadius(false);
      // Never tween stageEl or listEl transforms; guarantee spotless state before loop draws.
      clearInlineMotion(stageEl);
      clearInlineMotion(listEl);

      if (ctx.instant) {
        sceneIntro.value = 1;
        clearInlineMotion(headerEl);
        clearInlineMotion(educationEl);
        renderSphereChips(0.016);
        startTicker();
        return gsap.timeline();
      }

      const reverseInPlace = Boolean(ctx.fastInterrupt) && sceneIntro.value > 0.01;
      if (!reverseInPlace) {
        sceneIntro.value = 0;
      }
      const effectiveInDur = reverseInPlace ? Math.max(0.28, inDur * (1 - sceneIntro.value)) : inDur;
      renderSphereChips(0.016);
      startTicker();

      const tl = gsap.timeline({
        onComplete: () => {
          sceneIntro.value = 1;
          clearInlineMotion(headerEl);
          clearInlineMotion(stageEl);
          clearInlineMotion(listEl);
          clearInlineMotion(educationEl);
          renderSphereChips(0.016);
        },
      });

      if (headerEl) {
        if (reverseInPlace) {
          tl.to(
            headerEl,
            { opacity: 1, y: 0, duration: Math.min(0.35, effectiveInDur), ease: cfg.inEase },
            0,
          );
        } else {
          tl.fromTo(
            headerEl,
            { opacity: 0, y: cfg.headingRiseY * ctx.direction },
            { opacity: 1, y: 0, duration: Math.min(0.5, inDur), ease: cfg.inEase },
            0,
          );
        }
      }

      tl.to(
        sceneIntro,
        {
          value: 1,
          duration: effectiveInDur,
          ease: cfg.inEase,
        },
        0,
      );

      if (educationEl) {
        if (reverseInPlace) {
          tl.to(
            educationEl,
            { opacity: 1, y: 0, duration: Math.min(0.35, effectiveInDur), ease: cfg.inEase },
            0,
          );
        } else {
          tl.fromTo(
            educationEl,
            { opacity: 0, y: cfg.educationRiseY * ctx.direction },
            { opacity: 1, y: 0, duration: cfg.educationInDuration, ease: cfg.inEase },
            cfg.educationInDelay,
          );
        }
      }

      return tl;
    },

    out(ctx: SceneTransitionContext): gsap.core.Timeline {
      const cfg = CONFIG.scenes.skills;
      const outDur = ctx.fastInterrupt
        ? clamp(cfg.outDuration * Math.max(0.38, sceneIntro.value), 0.24, cfg.outDuration * 0.72)
        : cfg.outDuration;
      // Disable hover/drag at the start of out(), but KEEP rotation & render loop running until onInactive().
      isSceneInteractive = false;
      isSceneRunning = true;
      setHoveredChip(-1);
      pointerDown = false;
      isDragging = false;
      activePointerId = null;
      stageEl?.classList.remove('skills__stage--dragging');
      autoRotateFactor = Math.max(autoRotateFactor, 0.45);
      resumeAutoAfterMs = 0;
      startTicker();

      const tl = gsap.timeline({
        onComplete: () => {
          sceneIntro.value = 0;
          renderSphereChips(0.016);
        },
      });

      tl.to(
        sceneIntro,
        {
          value: 0,
          duration: outDur,
          ease: cfg.outEase,
        },
        0,
      );

      const fadeEls = [headerEl, educationEl].filter((x): x is HTMLElement => x !== null);
      if (fadeEls.length > 0) {
        tl.to(
          fadeEls,
          {
            opacity: 0,
            duration: outDur * 0.9,
            ease: cfg.outEase,
          },
          0,
        );
      }

      return tl;
    },

    onActive(): void {
      isSceneRunning = true;
      isSceneInteractive = true;
      isNearViewport = true;
      hasEnteredThisVisit = true;
      isEntering = false;
      sceneIntro.value = 1;
      clearInlineMotion(headerEl);
      clearInlineMotion(stageEl);
      clearInlineMotion(listEl);
      clearInlineMotion(educationEl);
      ensureSphereRadius(false);
      renderSphereChips(0.016);
      startTicker();
    },

    onInactive(): void {
      isSceneRunning = false;
      isSceneInteractive = false;
      isNearViewport = false;
      stopTicker();
      setHoveredChip(-1);
      pointerDown = false;
      isDragging = false;
      activePointerId = null;
      velX = 0;
      velY = 0;
      stageEl?.classList.remove('skills__stage--dragging');
      sceneIntro.value = 0;
      renderSphereChips(0.016);
      clearInlineMotion(headerEl);
      clearInlineMotion(stageEl);
      clearInlineMotion(listEl);
      clearInlineMotion(educationEl);
    },

    isLoopRunning(): boolean {
      return tickerFn !== null && !isStaticMode && !isTabHidden && (isSceneMode ? isSceneRunning : isNearViewport);
    },

    onResize(): void {
      ensureSphereRadius(true);
      renderSphereChips(0.016);
    },
  };
}

export function destroy(): void {
  revealHandle?.destroy();
  revealHandle = null;
  entranceTween?.kill();
  entranceTween = null;
  isSceneMode = false;
  isSceneRunning = false;
  isSceneInteractive = false;
  sceneIntro.value = 1;
  teardownObservers();
  stopTicker();
  unbindInteractions();

  if (stageEl) {
    Reflect.deleteProperty(stageEl, '__skillSphere');
  }

  if (handleVisibilityChange) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    handleVisibilityChange = null;
  }

  if (sectionEl) {
    sectionEl.classList.remove('skills--static');
    sectionEl.replaceChildren();
  }

  sectionEl = null;
  headerEl = null;
  stageEl = null;
  listEl = null;
  educationEl = null;
  chips = [];
  sparkCallback = null;
  hoveredIndex = -1;
  autoRotateFactor = 1;
  wobbleTimeSec = 0;
  resumeAutoAfterMs = 0;
  isNearViewport = false;
  hasEnteredThisVisit = false;
  isEntering = false;
  entranceProgress.value = 0;
}
