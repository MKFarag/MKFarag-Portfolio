import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT, type SkillItem } from '../content';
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
  hoverBlend: number;
}

const DEG_TO_RAD = Math.PI / 180;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

let sectionEl: HTMLElement | null = null;
let headerEl: HTMLElement | null = null;
let stageEl: HTMLElement | null = null;
let listEl: HTMLUListElement | null = null;
let educationEl: HTMLParagraphElement | null = null;

let chips: SphereChip[] = [];
let radiusPx = 235;

let isStaticMode = false;
let isMobileMode = false;
let finePointer = false;
let isNearViewport = false;
let isTabHidden = false;
let hasEnteredThisVisit = false;
let isEntering = false;
const entranceProgress = { value: 0 };
let entranceTween: gsap.core.Tween | null = null;
let entranceElapsedSec = 0;
let maxEntranceDurationSec = 0;
let lastProgress = 0;

// Sphere orientation & angular inertia
let rotX: number = CONFIG.skillSphere.initialTiltXRad;
let rotY = 0;
let velX = 0;
let velY = 0;

// Subtle eased desktop mouse tilt (radians)
let targetTiltX = 0;
let targetTiltY = 0;
let currentTiltX = 0;
let currentTiltY = 0;

// Drag & hover/tap state
let hoveredIndex = -1;
let pointerDown = false;
let isDragging = false;
let activePointerId: number | null = null;
let downX = 0;
let downY = 0;
let prevX = 0;
let prevY = 0;

let tickerFn: ((_time: number, deltaMs: number) => void) | null = null;
let activeObserver: IntersectionObserver | null = null;
let revealHandle: RevealHandle | null = null;
let sparkCallback: ((point: SphereSparkPoint) => void) | null = null;

let handleVisibilityChange: (() => void) | null = null;
let handleWindowPointerMove: ((event: PointerEvent) => void) | null = null;
let handleWindowPointerLeave: (() => void) | null = null;
let handleStagePointerDown: ((event: PointerEvent) => void) | null = null;
let handleStagePointerMove: ((event: PointerEvent) => void) | null = null;
let handleStagePointerUp: ((event: PointerEvent) => void) | null = null;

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
  const totalRotX = rotX + currentTiltX;
  const totalRotY = rotY + currentTiltY;
  const cosX = Math.cos(totalRotX);
  const sinX = Math.sin(totalRotX);
  const cosY = Math.cos(totalRotY);
  const sinY = Math.sin(totalRotY);
  const fov = radiusPx * ss.fovMultiplier;
  const hoverRate = 1 - Math.exp(-ss.hoverEaseRate * dtSec);

  for (let i = 0; i < chips.length; i++) {
    const chip = chips[i];
    if (!chip) continue;

    // Ease individual chip hover boost smoothly toward front scale.
    const targetHover = i === hoveredIndex ? 1 : 0;
    chip.hoverBlend += (targetHover - chip.hoverBlend) * hoverRate;
    if (Math.abs(targetHover - chip.hoverBlend) < 0.002) {
      chip.hoverBlend = targetHover;
    }

    // Before the section crosses 30% visibility, keep chips parked invisibly at center.
    if (!hasEnteredThisVisit) {
      chip.el.style.transform = 'translate3d(0px, 0px, 0px) translate(-50%, -50%) scale(0.3)';
      chip.el.style.opacity = '0';
      chip.el.style.zIndex = '1';
      chip.el.style.pointerEvents = 'none';
      continue;
    }

    let expand = 1;
    let entranceFade = 1;
    if (isEntering) {
      const raw = (entranceElapsedSec - chip.entranceDelaySec) / ss.entranceDurationSec;
      const local = clamp(raw, 0, 1);
      expand = easeOutCubic(local);
      entranceFade = clamp(local * 2.2, 0, 1);
    }

    // Rotate unit sphere coordinates around Y then X.
    const { x: x0, y: y0, z: z0 } = chip.pos;
    const x1 = x0 * cosY + z0 * sinY;
    const z1 = -x0 * sinY + z0 * cosY;

    const y2 = y0 * cosX - z1 * sinX;
    const z2 = y0 * sinX + z1 * cosX;

    const persp = fov / Math.max(40, fov - z2 * radiusPx);
    const screenX = x1 * radiusPx * persp * expand;
    const screenY = y2 * radiusPx * persp * expand;

    // Depth cues (0 = farthest back, 1 = closest front).
    const depth = (z2 + 1) * 0.5;
    const depthScale = lerp(ss.backScale, ss.frontMaxScale, depth);
    const depthOpacity = lerp(ss.backOpacity, ss.frontOpacity, Math.pow(depth, 1.15));

    const hb = chip.hoverBlend;
    const baseScale = lerp(depthScale, ss.frontMaxScale, hb);
    const finalScale = isEntering ? lerp(0.32, baseScale, expand) : baseScale;
    const finalOpacity = lerp(depthOpacity, 1, hb) * entranceFade;
    const zIndex = hb > 0.05 ? 100 : Math.round(depth * 60) + 1;

    // Upright billboard: translate3d + uniform scale only, never rotate text.
    chip.el.style.transform = `translate3d(${screenX.toFixed(1)}px, ${screenY.toFixed(1)}px, 0px) translate(-50%, -50%) scale(${finalScale.toFixed(4)})`;
    chip.el.style.opacity = finalOpacity.toFixed(3);
    chip.el.style.zIndex = String(zIndex);
    chip.el.style.pointerEvents = finalOpacity > 0.12 ? 'auto' : 'none';
  }
}

function tickSphere(deltaMs: number): void {
  if (isStaticMode || !isNearViewport || isTabHidden) return;

  const ss = CONFIG.skillSphere;
  const dtSec = Math.min(CONFIG.pixels.maxFrameDeltaSec, Math.max(0.001, deltaMs * 0.001));

  // Subtle eased desktop mouse tilt.
  if (finePointer && !isMobileMode) {
    currentTiltX += (targetTiltX - currentTiltX) * ss.mouseTiltEase;
    currentTiltY += (targetTiltY - currentTiltY) * ss.mouseTiltEase;
  } else {
    currentTiltX = 0;
    currentTiltY = 0;
  }

  // Rotation + inertia when not actively dragging.
  if (!isDragging) {
    const decay = Math.exp(-ss.inertiaDecay * dtSec);
    velX *= decay;
    velY *= decay;

    if (Math.abs(velX) < 0.004) velX = 0;
    if (Math.abs(velY) < 0.004) velY = 0;

    rotX += velX * dtSec;
    rotY += velY * dtSec;

    // Resume calm slow Y auto-rotation once hover/tap is cleared.
    if (hoveredIndex === -1) {
      rotY += ss.autoRotateYRadPerSec * dtSec;
    }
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

  handleWindowPointerMove = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse' || isMobileMode || isStaticMode || !finePointer) return;
    const normX = (event.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    const normY = (event.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    targetTiltY = normX * CONFIG.skillSphere.mouseTiltMaxYDeg * DEG_TO_RAD;
    targetTiltX = -normY * CONFIG.skillSphere.mouseTiltMaxXDeg * DEG_TO_RAD;
  };

  handleWindowPointerLeave = (): void => {
    targetTiltX = 0;
    targetTiltY = 0;
  };

  handleStagePointerDown = (event: PointerEvent): void => {
    if (isStaticMode) return;
    pointerDown = true;
    isDragging = false;
    activePointerId = event.pointerId;
    downX = event.clientX;
    downY = event.clientY;
    prevX = event.clientX;
    prevY = event.clientY;
    velX = 0;
    velY = 0;
  };

  handleStagePointerMove = (event: PointerEvent): void => {
    if (!pointerDown || activePointerId !== event.pointerId || isStaticMode) return;

    const totalDx = event.clientX - downX;
    const totalDy = event.clientY - downY;

    if (!isDragging && Math.hypot(totalDx, totalDy) >= CONFIG.skillSphere.dragThresholdPx) {
      isDragging = true;
      stageEl?.classList.add('skills__stage--dragging');
      stageEl?.setPointerCapture(event.pointerId);
      setHoveredChip(-1);
    }

    if (!isDragging) return;

    const dx = event.clientX - prevX;
    const dy = event.clientY - prevY;
    prevX = event.clientX;
    prevY = event.clientY;

    const sens = CONFIG.skillSphere.dragSensitivity;
    const dRotY = dx * sens;
    const dRotX = -dy * sens;

    rotY += dRotY;
    rotX += dRotX;

    // Convert per-event delta into angular velocity (rad/s) for smooth post-drag inertia.
    const maxV = CONFIG.skillSphere.maxInertiaVel;
    velY = clamp(velY * 0.45 + dRotY * 42 * 0.55, -maxV, maxV);
    velX = clamp(velX * 0.45 + dRotX * 42 * 0.55, -maxV, maxV);
  };

  handleStagePointerUp = (event: PointerEvent): void => {
    if (!pointerDown || activePointerId !== event.pointerId) return;

    const wasDragging = isDragging;
    pointerDown = false;
    isDragging = false;
    activePointerId = null;
    stageEl?.classList.remove('skills__stage--dragging');

    if (stageEl?.hasPointerCapture(event.pointerId)) {
      stageEl.releasePointerCapture(event.pointerId);
    }

    // Tap handling for touch devices (tap chip to focus/pause, tap empty area to resume).
    if (!wasDragging && event.pointerType !== 'mouse') {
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

  window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
  document.addEventListener('mouseleave', handleWindowPointerLeave);
  window.addEventListener('blur', handleWindowPointerLeave);

  stageEl.addEventListener('pointerdown', handleStagePointerDown);
  stageEl.addEventListener('pointermove', handleStagePointerMove);
  stageEl.addEventListener('pointerup', handleStagePointerUp);
  stageEl.addEventListener('pointercancel', handleStagePointerUp);
}

function unbindInteractions(): void {
  if (handleWindowPointerMove) window.removeEventListener('pointermove', handleWindowPointerMove);
  if (handleWindowPointerLeave) {
    document.removeEventListener('mouseleave', handleWindowPointerLeave);
    window.removeEventListener('blur', handleWindowPointerLeave);
  }
  if (stageEl) {
    if (handleStagePointerDown) stageEl.removeEventListener('pointerdown', handleStagePointerDown);
    if (handleStagePointerMove) stageEl.removeEventListener('pointermove', handleStagePointerMove);
    if (handleStagePointerUp) {
      stageEl.removeEventListener('pointerup', handleStagePointerUp);
      stageEl.removeEventListener('pointercancel', handleStagePointerUp);
    }
  }
  handleWindowPointerMove = null;
  handleWindowPointerLeave = null;
  handleStagePointerDown = null;
  handleStagePointerMove = null;
  handleStagePointerUp = null;
}

export function onEntranceSpark(handler: (point: SphereSparkPoint) => void): void {
  sparkCallback = handler;
}

export function syncViewportMode(): void {
  if (!sectionEl) return;

  const prevStatic = isStaticMode;
  isStaticMode = prefersReducedMotion();
  isMobileMode = window.innerWidth < CONFIG.breakpoints.mobile;
  finePointer = window.matchMedia('(pointer: fine)').matches;

  if (isStaticMode) {
    teardownObservers();
    applyStaticGridMode();
    return;
  }

  sectionEl.classList.remove('skills--static');
  radiusPx = computeSphereRadius();

  if (prevStatic !== isStaticMode) {
    resetForReplay();
    setupObservers();
    setupReveal();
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
  finePointer = window.matchMedia('(pointer: fine)').matches;
  rotX = ss.initialTiltXRad;
  rotY = 0;
  velX = 0;
  velY = 0;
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

  orderedSkills.forEach((skill, idx) => {
    const li = document.createElement('li');
    li.className = skill.highlight ? 'skill-chip skill-chip--highlighted' : 'skill-chip';
    li.textContent = skill.label;
    li.dataset.chipIndex = String(idx);
    li.tabIndex = 0;

    li.addEventListener('pointerenter', (event: PointerEvent) => {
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
      hoverBlend: 0,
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
}

export function update(progress: number): void {
  lastProgress = progress;
  if (sectionEl) {
    sectionEl.dataset.progress = lastProgress.toFixed(3);
  }
}

export function destroy(): void {
  revealHandle?.destroy();
  revealHandle = null;
  entranceTween?.kill();
  entranceTween = null;
  teardownObservers();
  stopTicker();
  unbindInteractions();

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
  isNearViewport = false;
  hasEnteredThisVisit = false;
  isEntering = false;
  entranceProgress.value = 0;
  lastProgress = 0;
}
