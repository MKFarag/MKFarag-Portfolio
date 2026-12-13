import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import { TESTIMONIALS, type TestimonialItem } from '../testimonials';
import { prefersReducedMotion } from '../utils/reducedMotion';

const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

interface CoverflowCard {
  readonly el: HTMLElement;
  entranceDelaySec: number;
}

type EntranceState = 'waiting' | 'entering' | 'done';

let sectionEl: HTMLElement | null = null;
let viewportEl: HTMLElement | null = null;
let stageEl: HTMLElement | null = null;

let cards: CoverflowCard[] = [];
let builtReducedMode: boolean | null = null;
let isCoverflowActive = false;
let isNearViewport = false;
let isTabHidden = false;
let isHovered = false;
let isTouching = false;
let isFocused = false;
let isDragging = false;
let pointerDown = false;
let suppressNextClick = false;
let activePointerId: number | null = null;
let startClientX = 0;
let prevClientX = 0;
let lastMoveTimeMs = 0;
let dragVelocity = 0;
let inertiaVelocity = 0;

let flowMultiplier = 1;
let offsetX = 0;
let pitch = 296;
let ringWidth = 0;
let viewportWidth = 1280;
let lastCenterIdx = -1;

let entranceState: EntranceState = 'waiting';
let entranceElapsedSec = 0;
let maxEntranceDurationSec = 0.6;
let lastProgress = 0;

let tickerFn: ((_time: number, deltaMs: number) => void) | null = null;
let nearObserver: IntersectionObserver | null = null;
let entranceObserver: IntersectionObserver | null = null;
let handleVisibilityChange: (() => void) | null = null;
let handlePointerEnter: ((event: PointerEvent) => void) | null = null;
let handlePointerLeave: ((event: PointerEvent) => void) | null = null;
let handlePointerDown: ((event: PointerEvent) => void) | null = null;
let handlePointerMove: ((event: PointerEvent) => void) | null = null;
let handlePointerUp: ((event: PointerEvent) => void) | null = null;
let handleClickCapture: ((event: MouseEvent) => void) | null = null;
let handleFocusIn: (() => void) | null = null;
let handleFocusOut: (() => void) | null = null;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function createTestimonialCard(item: TestimonialItem, isDuplicate: boolean): HTMLElement {
  const card = document.createElement('article');
  card.className = 'testimonial-card';
  if (isDuplicate) {
    card.setAttribute('aria-hidden', 'true');
  }

  const quote = document.createElement('blockquote');
  quote.className = 'testimonial-card__quote';
  quote.textContent = item.quote;

  // Detect Arabic characters per card so RTL quotes render naturally.
  if (ARABIC_CHAR_RE.test(item.quote)) {
    quote.dir = 'rtl';
    quote.lang = 'ar';
  }

  const author = document.createElement('div');
  author.className = 'testimonial-card__author';

  if (item.link) {
    const nameLink = document.createElement('a');
    nameLink.className = 'testimonial-card__name testimonial-card__name--link';
    nameLink.href = item.link;
    nameLink.target = '_blank';
    nameLink.rel = 'noopener noreferrer';
    nameLink.draggable = false;
    nameLink.textContent = item.name;
    if (isDuplicate) {
      nameLink.tabIndex = -1;
    }
    author.appendChild(nameLink);
  } else {
    const nameEl = document.createElement('span');
    nameEl.className = 'testimonial-card__name';
    nameEl.textContent = item.name;
    author.appendChild(nameEl);
  }

  const roleEl = document.createElement('span');
  roleEl.className = 'testimonial-card__role';
  roleEl.textContent = item.role;

  author.appendChild(roleEl);
  card.append(quote, author);
  return card;
}

function getWrappedX(index: number): number {
  if (ringWidth <= 0) return 0;
  const raw = (((index * pitch + offsetX) % ringWidth) + ringWidth) % ringWidth;
  return raw >= ringWidth * 0.5 ? raw - ringWidth : raw;
}

function wrapOffsetX(): void {
  if (ringWidth <= 0) return;
  offsetX = ((offsetX % ringWidth) + ringWidth) % ringWidth;
}

function measureGeometry(): void {
  if (!viewportEl || !stageEl || !isCoverflowActive || cards.length === 0) return;

  const cfg = CONFIG.testimonials;
  viewportWidth = viewportEl.clientWidth || window.innerWidth;

  let maxCardHeight = 188;
  let measuredWidth: number = cfg.cardWidthPx;

  for (let i = 0; i < cards.length; i++) {
    const el = cards[i]?.el;
    if (!el) continue;
    el.style.height = '';
    const h = el.offsetHeight;
    if (h > maxCardHeight) maxCardHeight = h;
    if (i === 0 && el.offsetWidth > 0) {
      measuredWidth = el.offsetWidth;
    }
  }

  const uniformHeightPx = Math.ceil(maxCardHeight);
  for (let i = 0; i < cards.length; i++) {
    const el = cards[i]?.el;
    if (el) {
      el.style.height = `${uniformHeightPx}px`;
    }
  }

  // Extra vertical padding inside the perspective stage prevents rotated card corners from clipping.
  stageEl.style.height = `${uniformHeightPx + 52}px`;

  pitch = measuredWidth + cfg.cardGapPx;
  ringWidth = cards.length * pitch;
  wrapOffsetX();
}

function triggerEntrance(): void {
  if (!isCoverflowActive || entranceState !== 'waiting' || cards.length === 0) return;

  const cfg = CONFIG.testimonials;
  const visibleLimit = viewportWidth * 0.55 + pitch;

  const visibleIndices: Array<{ idx: number; x: number }> = [];
  for (let i = 0; i < cards.length; i++) {
    const x = getWrappedX(i);
    if (Math.abs(x) <= visibleLimit) {
      visibleIndices.push({ idx: i, x });
    }
  }

  // Stagger visible cards left-to-right so they glide in as a clean wave from the right.
  visibleIndices.sort((a, b) => a.x - b.x);

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card) card.entranceDelaySec = 0;
  }

  let maxDelay = 0;
  for (let order = 0; order < visibleIndices.length; order++) {
    const entry = visibleIndices[order];
    if (!entry) continue;
    const card = cards[entry.idx];
    if (!card) continue;
    const delay = order * cfg.entranceStaggerSec;
    card.entranceDelaySec = delay;
    if (delay > maxDelay) maxDelay = delay;
  }

  maxEntranceDurationSec = maxDelay + cfg.entranceDurationSec;
  entranceElapsedSec = 0;
  entranceState = 'entering';
}

function renderCards(): void {
  if (!isCoverflowActive || cards.length === 0 || ringWidth <= 0) return;

  const cfg = CONFIG.testimonials;
  const halfSpan = Math.max(viewportWidth * 0.5, pitch * 1.45);
  const cullLimit = viewportWidth * 0.5 + pitch * 1.2;

  let closestIdx = -1;
  let closestAbsX = Infinity;

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!card) continue;

    let entranceProgress = 1;
    if (entranceState === 'waiting') {
      entranceProgress = 0;
    } else if (entranceState === 'entering') {
      const t = clamp(
        (entranceElapsedSec - card.entranceDelaySec) / cfg.entranceDurationSec,
        0,
        1,
      );
      entranceProgress = easeOutCubic(t);
    }

    const baseX = getWrappedX(i);
    const visualX = baseX + (1 - entranceProgress) * cfg.entranceSlidePx;

    if (Math.abs(visualX) > cullLimit || entranceProgress <= 0.001) {
      card.el.style.visibility = 'hidden';
      card.el.style.opacity = '0';
      continue;
    }

    const n = clamp(visualX / halfSpan, -1, 1);
    const absN = Math.abs(n);
    const rotateY = -n * cfg.maxRotateYDeg;
    const scale = 1 - absN * cfg.scaleFalloff;
    const opacity = (1 - absN * cfg.opacityFalloff) * entranceProgress;
    const zIndex = Math.round((1 - absN) * 40) + 10;

    card.el.style.visibility = 'visible';
    card.el.style.transform = `translate3d(calc(-50% + ${visualX.toFixed(1)}px), -50%, 0) rotateY(${rotateY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
    card.el.style.opacity = opacity.toFixed(3);
    card.el.style.zIndex = String(zIndex);

    const absX = Math.abs(visualX);
    if (entranceProgress > 0.25 && absX < closestAbsX) {
      closestAbsX = absX;
      closestIdx = i;
    }
  }

  const nextCenterIdx = closestAbsX <= pitch * 0.55 ? closestIdx : -1;
  if (nextCenterIdx !== lastCenterIdx) {
    if (lastCenterIdx >= 0) {
      cards[lastCenterIdx]?.el.classList.remove('testimonial-card--center');
    }
    if (nextCenterIdx >= 0) {
      cards[nextCenterIdx]?.el.classList.add('testimonial-card--center');
    }
    lastCenterIdx = nextCenterIdx;
  }
}

function tickCoverflow(deltaMs: number): void {
  if (!isCoverflowActive || !isNearViewport || isTabHidden || ringWidth <= 0) return;

  const cfg = CONFIG.testimonials;
  const dtSec = Math.min(CONFIG.pixels.maxFrameDeltaSec, Math.max(0.001, deltaMs * 0.001));

  if (entranceState === 'entering') {
    entranceElapsedSec += dtSec;
    if (entranceElapsedSec >= maxEntranceDurationSec) {
      entranceState = 'done';
    }
  }

  // Smoothly ease flow to a stop on hover, touch, focus, or active drag; smoothly resume on leave.
  const shouldPause = isHovered || isTouching || isFocused || isDragging || entranceState === 'waiting';
  const targetFlow = shouldPause ? 0 : 1;
  const flowEase = 1 - Math.exp(-cfg.hoverEaseRate * dtSec);
  flowMultiplier += (targetFlow - flowMultiplier) * flowEase;
  if (Math.abs(targetFlow - flowMultiplier) < 0.002) {
    flowMultiplier = targetFlow;
  }

  if (!isDragging && entranceState !== 'waiting') {
    const autoVel = -cfg.autoScrollPxPerSec * flowMultiplier;
    offsetX += (autoVel + inertiaVelocity) * dtSec;
    wrapOffsetX();

    if (inertiaVelocity !== 0) {
      inertiaVelocity *= Math.exp(-cfg.dragInertiaFriction * dtSec);
      if (Math.abs(inertiaVelocity) < 0.5) {
        inertiaVelocity = 0;
      }
    }
  }

  renderCards();
}

function startTicker(): void {
  if (tickerFn !== null || !isCoverflowActive) return;
  tickerFn = (_time: number, deltaMs: number): void => {
    tickCoverflow(deltaMs);
  };
  gsap.ticker.add(tickerFn);
}

function stopTicker(): void {
  if (tickerFn !== null) {
    gsap.ticker.remove(tickerFn);
    tickerFn = null;
  }
}

function teardownObservers(): void {
  nearObserver?.disconnect();
  nearObserver = null;
  entranceObserver?.disconnect();
  entranceObserver = null;
}

function unbindInteractions(): void {
  if (viewportEl) {
    if (handlePointerEnter) viewportEl.removeEventListener('pointerenter', handlePointerEnter);
    if (handlePointerLeave) viewportEl.removeEventListener('pointerleave', handlePointerLeave);
    if (handlePointerDown) viewportEl.removeEventListener('pointerdown', handlePointerDown);
    if (handlePointerMove) viewportEl.removeEventListener('pointermove', handlePointerMove);
    if (handlePointerUp) {
      viewportEl.removeEventListener('pointerup', handlePointerUp);
      viewportEl.removeEventListener('pointercancel', handlePointerUp);
    }
    if (handleClickCapture) viewportEl.removeEventListener('click', handleClickCapture, true);
    if (handleFocusIn) viewportEl.removeEventListener('focusin', handleFocusIn);
    if (handleFocusOut) viewportEl.removeEventListener('focusout', handleFocusOut);
  }

  handlePointerEnter = null;
  handlePointerLeave = null;
  handlePointerDown = null;
  handlePointerMove = null;
  handlePointerUp = null;
  handleClickCapture = null;
  handleFocusIn = null;
  handleFocusOut = null;
}

function buildContent(): void {
  if (!sectionEl) return;

  stopTicker();
  teardownObservers();
  unbindInteractions();

  cards = [];
  lastCenterIdx = -1;
  isHovered = false;
  isTouching = false;
  isFocused = false;
  isDragging = false;
  pointerDown = false;
  suppressNextClick = false;
  activePointerId = null;
  dragVelocity = 0;
  inertiaVelocity = 0;
  flowMultiplier = 1;
  offsetX = 0;
  entranceState = 'waiting';
  entranceElapsedSec = 0;

  // Render nothing and exclude from layout/scroll calculations when there are no testimonials.
  if (TESTIMONIALS.length === 0) {
    sectionEl.hidden = true;
    sectionEl.style.display = 'none';
    sectionEl.classList.remove('testimonials--coverflow', 'testimonials--reduced');
    sectionEl.replaceChildren();
    viewportEl = null;
    stageEl = null;
    isCoverflowActive = false;
    builtReducedMode = null;
    return;
  }

  const cfg = CONFIG.testimonials;
  sectionEl.hidden = false;
  sectionEl.style.display = '';
  sectionEl.style.setProperty('--testimonial-card-width', `${cfg.cardWidthPx}px`);
  sectionEl.style.setProperty('--testimonials-perspective', `${cfg.perspectivePx}px`);
  sectionEl.style.setProperty('--testimonials-edge-fade', `${cfg.edgeFadePx}px`);
  sectionEl.style.setProperty('--testimonial-border', cfg.cardBorderColor);
  sectionEl.style.setProperty('--testimonial-border-center', cfg.centerBorderColor);

  const reduced = prefersReducedMotion();
  builtReducedMode = reduced;
  isCoverflowActive = !reduced;

  sectionEl.classList.toggle('testimonials--coverflow', !reduced);
  sectionEl.classList.toggle('testimonials--reduced', reduced);

  const headerContainer = document.createElement('div');
  headerContainer.className = 'container testimonials__header';

  const heading = document.createElement('h2');
  heading.id = 'testimonials-heading';
  heading.className = 'section-heading testimonials__heading';
  heading.textContent = CONTENT.testimonialsSection.heading;

  headerContainer.appendChild(heading);

  viewportEl = document.createElement('div');
  viewportEl.className = 'testimonials__viewport';
  viewportEl.setAttribute('role', 'region');
  viewportEl.setAttribute('aria-label', CONTENT.testimonialsSection.trackAriaLabel);

  stageEl = document.createElement('div');
  stageEl.className = 'testimonials__stage';

  if (reduced) {
    // Reduced motion: each real testimonial once, flat horizontally scrollable scroll-snap row.
    for (const item of TESTIMONIALS) {
      stageEl.appendChild(createTestimonialCard(item, false));
    }
    viewportEl.appendChild(stageEl);
    sectionEl.replaceChildren(headerContainer, viewportEl);
    return;
  }

  // Repeat entries in whole cycles until the track has at least 9 cards for a seamless loop.
  // Only the first TESTIMONIALS.length entries are exposed to screen readers.
  const realCount = TESTIMONIALS.length;
  const repeats = Math.max(1, Math.ceil(cfg.minTrackCards / realCount));
  const totalCards = repeats * realCount;

  for (let i = 0; i < totalCards; i++) {
    const item = TESTIMONIALS[i % realCount];
    if (!item) continue;
    const isDuplicate = i >= realCount;
    const cardEl = createTestimonialCard(item, isDuplicate);
    stageEl.appendChild(cardEl);
    cards.push({ el: cardEl, entranceDelaySec: 0 });
  }

  viewportEl.appendChild(stageEl);
  sectionEl.replaceChildren(headerContainer, viewportEl);

  measureGeometry();
  renderCards();

  // Re-measure card height once self-hosted webfonts finish loading.
  void document.fonts?.ready.then(() => {
    if (isCoverflowActive && stageEl) {
      measureGeometry();
      renderCards();
    }
  });

  handlePointerEnter = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse') {
      isHovered = true;
    }
  };
  handlePointerLeave = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse') {
      isHovered = false;
    }
  };
  handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    pointerDown = true;
    isDragging = false;
    suppressNextClick = false;
    activePointerId = event.pointerId;
    startClientX = event.clientX;
    prevClientX = event.clientX;
    lastMoveTimeMs = performance.now();
    dragVelocity = 0;
    inertiaVelocity = 0;
    if (event.pointerType !== 'mouse') {
      isTouching = true;
    }
  };
  handlePointerMove = (event: PointerEvent): void => {
    if (!pointerDown || activePointerId !== event.pointerId) return;

    const nowMs = performance.now();
    const dx = event.clientX - prevClientX;

    if (!isDragging && Math.abs(event.clientX - startClientX) >= cfg.dragThresholdPx) {
      isDragging = true;
      suppressNextClick = true;
      viewportEl?.classList.add('testimonials__viewport--dragging');
      viewportEl?.setPointerCapture(event.pointerId);
    }

    if (!isDragging) return;

    const dtSec = Math.max(0.004, (nowMs - lastMoveTimeMs) * 0.001);
    const instVel = dx / dtSec;
    dragVelocity = dragVelocity * 0.45 + instVel * 0.55;

    prevClientX = event.clientX;
    lastMoveTimeMs = nowMs;

    offsetX += dx;
    wrapOffsetX();
    renderCards();
  };
  handlePointerUp = (event: PointerEvent): void => {
    if (!pointerDown || activePointerId !== event.pointerId) return;

    const wasDragging = isDragging;
    const staleMs = performance.now() - lastMoveTimeMs;

    pointerDown = false;
    isDragging = false;
    isTouching = false;
    activePointerId = null;

    viewportEl?.classList.remove('testimonials__viewport--dragging');
    if (viewportEl?.hasPointerCapture(event.pointerId)) {
      viewportEl.releasePointerCapture(event.pointerId);
    }

    if (wasDragging && staleMs < 90) {
      inertiaVelocity = clamp(dragVelocity, -cfg.maxInertiaPxPerSec, cfg.maxInertiaPxPerSec);
    } else {
      inertiaVelocity = 0;
    }

    if (wasDragging) {
      window.setTimeout(() => {
        suppressNextClick = false;
      }, 0);
    }
  };
  handleClickCapture = (event: MouseEvent): void => {
    if (suppressNextClick) {
      event.preventDefault();
      event.stopPropagation();
      suppressNextClick = false;
    }
  };
  handleFocusIn = (): void => {
    isFocused = true;
  };
  handleFocusOut = (): void => {
    isFocused = false;
  };

  viewportEl.addEventListener('pointerenter', handlePointerEnter);
  viewportEl.addEventListener('pointerleave', handlePointerLeave);
  viewportEl.addEventListener('pointerdown', handlePointerDown);
  viewportEl.addEventListener('pointermove', handlePointerMove);
  viewportEl.addEventListener('pointerup', handlePointerUp);
  viewportEl.addEventListener('pointercancel', handlePointerUp);
  viewportEl.addEventListener('click', handleClickCapture, true);
  viewportEl.addEventListener('focusin', handleFocusIn);
  viewportEl.addEventListener('focusout', handleFocusOut);

  // Run ticker only near the viewport; reset entrance when scrolled far away so it replays cleanly.
  const margin = cfg.viewportMarginPx;
  nearObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      isNearViewport = entry.isIntersecting;
      if (isNearViewport) {
        measureGeometry();
        startTicker();
      } else {
        stopTicker();
        inertiaVelocity = 0;
        if (entranceState !== 'waiting') {
          entranceState = 'waiting';
          entranceElapsedSec = 0;
          renderCards();
        }
      }
    },
    { rootMargin: `${margin}px 0px ${margin}px 0px`, threshold: 0 },
  );
  nearObserver.observe(sectionEl);

  // Trigger the staggered right-to-left slide-in when ~30% of the section enters the viewport.
  entranceObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      if (entry.isIntersecting && entry.intersectionRatio >= cfg.entranceVisibleRatio) {
        triggerEntrance();
      }
    },
    { threshold: [0, cfg.entranceVisibleRatio, 0.5] },
  );
  entranceObserver.observe(sectionEl);
}

export function hasEntries(): boolean {
  return TESTIMONIALS.length > 0;
}

export function syncViewportMode(): void {
  const reduced = prefersReducedMotion();
  if (builtReducedMode !== reduced) {
    buildContent();
    return;
  }
  if (isCoverflowActive) {
    measureGeometry();
    renderCards();
  }
}

export function init(): void {
  sectionEl = document.getElementById('testimonials');
  if (!sectionEl) return;

  isTabHidden = document.hidden;
  handleVisibilityChange = (): void => {
    isTabHidden = document.hidden;
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  buildContent();
}

export function update(progress: number): void {
  lastProgress = progress;
  if (sectionEl && !sectionEl.hidden) {
    sectionEl.dataset.progress = lastProgress.toFixed(3);
  }
}

export function destroy(): void {
  stopTicker();
  teardownObservers();
  unbindInteractions();

  if (handleVisibilityChange) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    handleVisibilityChange = null;
  }

  if (sectionEl) {
    sectionEl.classList.remove('testimonials--coverflow', 'testimonials--reduced');
    sectionEl.replaceChildren();
  }

  sectionEl = null;
  viewportEl = null;
  stageEl = null;
  cards = [];
  builtReducedMode = null;
  isCoverflowActive = false;
  lastCenterIdx = -1;
  lastProgress = 0;
}
