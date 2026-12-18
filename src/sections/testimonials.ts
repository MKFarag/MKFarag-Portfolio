import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import { TESTIMONIALS, type TestimonialItem } from '../testimonials';
import { prefersReducedMotion } from '../utils/reducedMotion';
import { createReveal, type RevealHandle } from '../utils/reveal';

const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface CoverflowCard {
  readonly el: HTMLElement;
  readonly realIndex: number;
}

let sectionEl: HTMLElement | null = null;
let headerEl: HTMLElement | null = null;
let viewportEl: HTMLElement | null = null;
let stageEl: HTMLElement | null = null;

// Spotlight dialog DOM elements
let spotlightOverlayEl: HTMLDivElement | null = null;
let spotlightBackdropEl: HTMLDivElement | null = null;
let spotlightDialogEl: HTMLDivElement | null = null;
let spotlightHeadEl: HTMLDivElement | null = null;
let spotlightBodyEl: HTMLDivElement | null = null;
let spotlightFooterEl: HTMLDivElement | null = null;
let spotlightQuoteEl: HTMLQuoteElement | null = null;
let spotlightNameEl: HTMLHeadingElement | null = null;
let spotlightRoleEl: HTMLSpanElement | null = null;
let spotlightLinkedinEl: HTMLAnchorElement | null = null;
let spotlightCloseBtn: HTMLButtonElement | null = null;
let spotlightTween: gsap.core.Timeline | null = null;
let isSpotlightOpen = false;
let spotlightOpenedByKeyboard = false;
let spotlightOpenerEl: HTMLElement | null = null;
let spotlightSourceCardEl: HTMLElement | null = null;
let spotlightOpenChangeHandler: ((open: boolean) => void) | null = null;

let cards: CoverflowCard[] = [];
let realCardEls: HTMLElement[] = [];
let builtReducedMode: boolean | null = null;
let isCoverflowActive = false;
let isNearViewport = false;
let isTabHidden = false;
let isFlowEnabled = false;
let isHovered = false;
let ignoreHoverUntilMove = false;
let closeHoverAnchorX: number | null = null;
let closeHoverAnchorY: number | null = null;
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

let flowMultiplier = 0;
let offsetX = 0;
let pitch = 296;
let ringWidth = 0;
let viewportWidth = 1280;
let lastCenterIdx = -1;

let tickerFn: ((_time: number, deltaMs: number) => void) | null = null;
let nearObserver: IntersectionObserver | null = null;
let revealHandle: RevealHandle | null = null;
let handleVisibilityChange: (() => void) | null = null;
let handleSpotlightKeyDown: ((event: KeyboardEvent) => void) | null = null;
let handlePointerEnter: ((event: PointerEvent) => void) | null = null;
let handlePointerLeave: ((event: PointerEvent) => void) | null = null;
let handlePointerDown: ((event: PointerEvent) => void) | null = null;
let handlePointerMove: ((event: PointerEvent) => void) | null = null;
let handlePointerUp: ((event: PointerEvent) => void) | null = null;
let handleClickCapture: ((event: MouseEvent) => void) | null = null;
let handleFocusIn: ((event: FocusEvent) => void) | null = null;
let handleFocusOut: (() => void) | null = null;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Clamps a quote to ~maxChars at a clean word boundary with an ellipsis.
 * Returns truncated=true only when text was actually shortened.
 */
function makeExcerpt(quote: string, maxChars: number): { text: string; truncated: boolean } {
  if (quote.length <= maxChars) {
    return { text: quote, truncated: false };
  }
  const slice = quote.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.55) ? slice.slice(0, lastSpace) : slice;
  return {
    text: `${cut.replace(/[\s,;:]+$/, '')}…`,
    truncated: true,
  };
}

function getSpotlightFocusables(): HTMLElement[] {
  if (!spotlightDialogEl) return [];
  return Array.from(spotlightDialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hidden && window.getComputedStyle(el).display !== 'none',
  );
}

function ensureSpotlightMounted(): void {
  if (spotlightOverlayEl) return;

  const copy = CONTENT.testimonialsSection;
  const overlay = document.createElement('div');
  overlay.id = 'testimonial-spotlight';
  overlay.className = 'testimonial-spotlight';
  overlay.hidden = true;
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.setProperty('--spotlight-max-w', `${CONFIG.testimonials.spotlightMaxWidthPx}px`);

  const backdrop = document.createElement('div');
  backdrop.className = 'testimonial-spotlight__backdrop';
  backdrop.setAttribute('aria-hidden', 'true');

  overlay.addEventListener('click', (event: MouseEvent) => {
    if (event.target === overlay || event.target === backdrop) {
      closeSpotlight(false);
    }
  });

  const dialog = document.createElement('div');
  dialog.className = 'testimonial-spotlight__panel';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'testimonial-spotlight-name');

  const head = document.createElement('div');
  head.className = 'testimonial-spotlight__head';

  const mark = document.createElement('span');
  mark.className = 'testimonial-spotlight__mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = '“';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'testimonial-spotlight__close';
  closeBtn.setAttribute('aria-label', copy.closeSpotlightAriaLabel);

  const svgNs = 'http://www.w3.org/2000/svg';
  const closeSvg = document.createElementNS(svgNs, 'svg');
  closeSvg.setAttribute('width', '14');
  closeSvg.setAttribute('height', '14');
  closeSvg.setAttribute('viewBox', '0 0 14 14');
  closeSvg.setAttribute('fill', 'none');
  closeSvg.setAttribute('aria-hidden', 'true');
  closeSvg.classList.add('testimonial-spotlight__close-icon');
  const closePath = document.createElementNS(svgNs, 'path');
  closePath.setAttribute('d', 'M2.5 2.5L11.5 11.5M11.5 2.5L2.5 11.5');
  closePath.setAttribute('stroke', 'currentColor');
  closePath.setAttribute('stroke-width', '1.5');
  closePath.setAttribute('stroke-linecap', 'square');
  closeSvg.appendChild(closePath);
  closeBtn.appendChild(closeSvg);

  closeBtn.addEventListener('click', () => {
    closeSpotlight(false);
  });

  head.append(mark, closeBtn);

  const body = document.createElement('div');
  body.className = 'testimonial-spotlight__body';

  const quoteEl = document.createElement('blockquote');
  quoteEl.className = 'testimonial-spotlight__quote';
  body.appendChild(quoteEl);

  const footer = document.createElement('div');
  footer.className = 'testimonial-spotlight__footer';

  const author = document.createElement('div');
  author.className = 'testimonial-spotlight__author';

  const nameEl = document.createElement('h3');
  nameEl.id = 'testimonial-spotlight-name';
  nameEl.className = 'testimonial-spotlight__name';

  const roleEl = document.createElement('span');
  roleEl.className = 'testimonial-spotlight__role';

  author.append(nameEl, roleEl);

  const linkedinEl = document.createElement('a');
  linkedinEl.className = 'testimonial-spotlight__linkedin';
  linkedinEl.target = '_blank';
  linkedinEl.rel = 'noopener noreferrer';
  linkedinEl.textContent = copy.linkedinLabel;

  footer.append(author, linkedinEl);
  dialog.append(head, body, footer);
  overlay.append(backdrop, dialog);
  document.body.appendChild(overlay);

  spotlightOverlayEl = overlay;
  spotlightBackdropEl = backdrop;
  spotlightDialogEl = dialog;
  spotlightHeadEl = head;
  spotlightBodyEl = body;
  spotlightFooterEl = footer;
  spotlightQuoteEl = quoteEl;
  spotlightNameEl = nameEl;
  spotlightRoleEl = roleEl;
  spotlightLinkedinEl = linkedinEl;
  spotlightCloseBtn = closeBtn;
}

interface FlightVector {
  readonly dx: number;
  readonly dy: number;
  readonly scale: number;
  readonly rotateY: number;
  readonly rotateX: number;
}

function computeFlightVector(sourceCard: HTMLElement | null, panelEl: HTMLElement): FlightVector {
  const dst = panelEl.getBoundingClientRect();
  if (sourceCard && document.contains(sourceCard) && dst.width > 0 && dst.height > 0) {
    const src = sourceCard.getBoundingClientRect();
    const isVisible =
      src.width > 20 &&
      src.height > 20 &&
      src.right > 0 &&
      src.left < window.innerWidth &&
      src.bottom > 0 &&
      src.top < window.innerHeight;
    if (isVisible) {
      const dx = clamp(
        src.left + src.width * 0.5 - (dst.left + dst.width * 0.5),
        -320,
        320,
      );
      const dy = clamp(
        src.top + src.height * 0.5 - (dst.top + dst.height * 0.5),
        -200,
        200,
      );
      const scale = clamp(src.width / dst.width, 0.54, 0.86);
      const rotateY = clamp(-dx / 34, -14, 14);
      const rotateX = clamp(dy / 42, -7, 7);
      return { dx, dy, scale, rotateY, rotateX };
    }
  }
  return { dx: 0, dy: 24, scale: 0.92, rotateY: 0, rotateX: 4 };
}

function clearLiftedSourceCard(): void {
  if (spotlightSourceCardEl) {
    spotlightSourceCardEl.classList.remove('testimonial-card--lifted');
  }
}

function openSpotlight(
  item: TestimonialItem,
  openerCard: HTMLElement | null,
  realIndex: number,
  openedByKeyboard: boolean,
): void {
  ensureSpotlightMounted();
  if (
    !spotlightOverlayEl ||
    !spotlightBackdropEl ||
    !spotlightDialogEl ||
    !spotlightHeadEl ||
    !spotlightBodyEl ||
    !spotlightFooterEl ||
    !spotlightQuoteEl ||
    !spotlightNameEl ||
    !spotlightRoleEl ||
    !spotlightLinkedinEl
  ) {
    return;
  }

  spotlightTween?.kill();
  spotlightTween = null;
  clearLiftedSourceCard();

  spotlightOpenedByKeyboard = openedByKeyboard;
  // Keep exact clicked card for smooth FLIP flight; restore keyboard focus to accessible card
  spotlightSourceCardEl = openerCard ?? realCardEls[realIndex] ?? null;
  spotlightOpenerEl =
    openerCard && openerCard.getAttribute('aria-hidden') !== 'true'
      ? openerCard
      : (realCardEls[realIndex] ?? openerCard);

  spotlightQuoteEl.textContent = item.quote;
  spotlightBodyEl.scrollTop = 0;
  if (ARABIC_CHAR_RE.test(item.quote)) {
    spotlightQuoteEl.dir = 'rtl';
    spotlightQuoteEl.lang = 'ar';
  } else {
    spotlightQuoteEl.removeAttribute('dir');
    spotlightQuoteEl.removeAttribute('lang');
  }

  spotlightNameEl.textContent = item.name;
  spotlightRoleEl.textContent = item.role;

  if (item.link) {
    spotlightLinkedinEl.href = item.link;
    spotlightLinkedinEl.hidden = false;
  } else {
    spotlightLinkedinEl.removeAttribute('href');
    spotlightLinkedinEl.hidden = true;
  }

  isSpotlightOpen = true;
  spotlightOverlayEl.hidden = false;
  spotlightOverlayEl.setAttribute('aria-hidden', 'false');
  spotlightOverlayEl.dataset.activeName = item.name;
  spotlightOpenChangeHandler?.(true);

  const innerSections = [spotlightHeadEl, spotlightBodyEl, spotlightFooterEl];

  if (prefersReducedMotion()) {
    gsap.set([spotlightOverlayEl, spotlightBackdropEl, spotlightDialogEl, ...innerSections], {
      clearProps: 'transform,opacity,visibility',
    });
  } else {
    // Measure natural centered panel geometry before applying FLIP start transform
    gsap.set(spotlightDialogEl, { clearProps: 'transform' });
    const flight = computeFlightVector(spotlightSourceCardEl, spotlightDialogEl);

    if (spotlightSourceCardEl) {
      spotlightSourceCardEl.classList.add('testimonial-card--lifted');
    }

    const dur = Math.min(0.52, CONFIG.reveal.duration);
    spotlightTween = gsap
      .timeline({
        onComplete: () => {
          spotlightTween = null;
          if (spotlightDialogEl) {
            gsap.set([spotlightDialogEl, ...innerSections], {
              clearProps: 'transform,opacity,visibility',
            });
          }
        },
      })
      .fromTo(
        spotlightBackdropEl,
        { autoAlpha: 0 },
        { autoAlpha: 1, duration: dur * 0.72, ease: 'power2.out' },
        0,
      )
      .fromTo(
        spotlightDialogEl,
        {
          autoAlpha: 0,
          x: flight.dx,
          y: flight.dy,
          scale: flight.scale,
          rotateY: flight.rotateY,
          rotateX: flight.rotateX,
          force3D: true,
        },
        {
          autoAlpha: 1,
          x: 0,
          y: 0,
          scale: 1,
          rotateY: 0,
          rotateX: 0,
          duration: dur,
          ease: 'expo.out',
          force3D: true,
        },
        0,
      )
      .fromTo(
        innerSections,
        { autoAlpha: 0, y: 10 },
        {
          autoAlpha: 1,
          y: 0,
          duration: 0.32,
          stagger: 0.045,
          ease: 'power3.out',
        },
        0.06,
      );
  }

  queueMicrotask(() => {
    spotlightCloseBtn?.focus({ preventScroll: true });
  });
}

function closeSpotlight(closedByKeyboard = false): void {
  if (
    !isSpotlightOpen ||
    !spotlightOverlayEl ||
    !spotlightBackdropEl ||
    !spotlightDialogEl ||
    !spotlightHeadEl ||
    !spotlightBodyEl ||
    !spotlightFooterEl
  ) {
    return;
  }

  isSpotlightOpen = false;
  spotlightTween?.kill();
  spotlightTween = null;

  const shouldRestoreFocus = spotlightOpenedByKeyboard || closedByKeyboard;
  const innerSections = [spotlightHeadEl, spotlightBodyEl, spotlightFooterEl];

  const finishClose = (): void => {
    clearLiftedSourceCard();
    spotlightSourceCardEl = null;
    // Clear hover/focus/touch pause latches & ignore synthetic pointerenter when modal hides under mouse
    isHovered = false;
    ignoreHoverUntilMove = true;
    closeHoverAnchorX = null;
    closeHoverAnchorY = null;
    isTouching = false;
    isDragging = false;
    isFocused = false;
    pointerDown = false;
    activePointerId = null;

    if (spotlightOverlayEl && spotlightBackdropEl && spotlightDialogEl) {
      gsap.set([spotlightOverlayEl, spotlightBackdropEl, spotlightDialogEl, ...innerSections], {
        clearProps: 'opacity,visibility,transform',
      });
      spotlightOverlayEl.hidden = true;
      spotlightOverlayEl.setAttribute('aria-hidden', 'true');
      delete spotlightOverlayEl.dataset.activeName;
    }
    spotlightOpenChangeHandler?.(false);
    if (shouldRestoreFocus && spotlightOpenerEl && document.contains(spotlightOpenerEl)) {
      spotlightOpenerEl.focus({ preventScroll: true });
    }
    spotlightOpenerEl = null;
    spotlightOpenedByKeyboard = false;
  };

  if (prefersReducedMotion()) {
    finishClose();
    return;
  }

  // Re-measure target slot on the paused coverflow so the card glides smoothly right back into it
  gsap.set(spotlightDialogEl, { clearProps: 'transform' });
  const flight = computeFlightVector(spotlightSourceCardEl, spotlightDialogEl);
  const dur = Math.min(0.34, CONFIG.reveal.reverseDuration);

  spotlightTween = gsap
    .timeline({
      onComplete: () => {
        spotlightTween = null;
        finishClose();
      },
    })
    .to(
      innerSections,
      { autoAlpha: 0, duration: dur * 0.55, ease: 'power2.in' },
      0,
    )
    .to(
      spotlightDialogEl,
      {
        autoAlpha: 0,
        x: flight.dx,
        y: flight.dy,
        scale: flight.scale,
        rotateY: flight.rotateY,
        rotateX: flight.rotateX,
        duration: dur,
        ease: 'power3.inOut',
        force3D: true,
      },
      0,
    )
    .call(clearLiftedSourceCard, undefined, dur * 0.45)
    .to(
      spotlightBackdropEl,
      { autoAlpha: 0, duration: dur * 0.92, ease: 'power2.out' },
      0,
    );
}

function createTestimonialCard(
  item: TestimonialItem,
  realIndex: number,
  isDuplicate: boolean,
): HTMLElement {
  const copy = CONTENT.testimonialsSection;
  const excerpt = makeExcerpt(item.quote, CONFIG.testimonials.excerptMaxChars);

  const card = document.createElement('article');
  card.className = 'testimonial-card';
  card.dataset.testimonialIndex = String(realIndex);
  card.dataset.testimonialName = item.name;
  card.dataset.truncated = excerpt.truncated ? 'true' : 'false';

  if (isDuplicate) {
    card.setAttribute('aria-hidden', 'true');
    card.tabIndex = -1;
  } else {
    card.setAttribute('role', 'button');
    card.setAttribute('aria-haspopup', 'dialog');
    card.setAttribute('aria-label', `${copy.openCardAriaPrefix} ${item.name}`);
    card.tabIndex = 0;
  }

  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'testimonial-card__body';

  const mark = document.createElement('span');
  mark.className = 'testimonial-card__mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = '“';

  const quote = document.createElement('blockquote');
  quote.className = 'testimonial-card__quote';
  quote.textContent = excerpt.text;

  // Detect Arabic characters per card so RTL quotes render naturally.
  if (ARABIC_CHAR_RE.test(item.quote)) {
    quote.dir = 'rtl';
    quote.lang = 'ar';
  }

  bodyWrap.append(mark, quote);

  const footer = document.createElement('div');
  footer.className = 'testimonial-card__footer';

  const author = document.createElement('div');
  author.className = 'testimonial-card__author';

  const nameEl = document.createElement('span');
  nameEl.className = 'testimonial-card__name';
  nameEl.textContent = item.name;

  const roleEl = document.createElement('span');
  roleEl.className = 'testimonial-card__role';
  roleEl.textContent = item.role;

  author.append(nameEl, roleEl);
  footer.appendChild(author);

  if (excerpt.truncated) {
    const readMore = document.createElement('span');
    readMore.className = 'testimonial-card__read-more';
    readMore.textContent = copy.readMoreLabel;
    footer.appendChild(readMore);
  }

  card.append(bodyWrap, footer);

  card.addEventListener('click', () => {
    if (suppressNextClick) return;
    openSpotlight(item, card, realIndex, false);
  });

  if (!isDuplicate) {
    card.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        const rect = card.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
        event.preventDefault();
        openSpotlight(item, card, realIndex, true);
      }
    });
  }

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

  let maxCardHeight = 200;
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

  stageEl.style.height = `${uniformHeightPx + 52}px`;

  pitch = measuredWidth + cfg.cardGapPx;
  ringWidth = cards.length * pitch;
  wrapOffsetX();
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

    const baseX = getWrappedX(i);

    if (Math.abs(baseX) > cullLimit) {
      card.el.style.visibility = 'hidden';
      card.el.style.opacity = '0';
      continue;
    }

    const n = clamp(baseX / halfSpan, -1, 1);
    const absN = Math.abs(n);
    const rotateY = -n * cfg.maxRotateYDeg;
    const finalScale = 1 - absN * cfg.scaleFalloff;
    const opacity = 1 - absN * cfg.opacityFalloff;
    const zIndex = Math.round((1 - absN) * 40) + 10;

    card.el.style.visibility = 'visible';
    card.el.style.transform = `translate3d(calc(-50% + ${baseX.toFixed(1)}px), -50%, 0) rotateY(${rotateY.toFixed(2)}deg) scale(${finalScale.toFixed(4)})`;
    card.el.style.opacity = opacity.toFixed(3);
    card.el.style.zIndex = String(zIndex);

    const absX = Math.abs(baseX);
    if (absX < closestAbsX) {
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

  // Marquee pauses while spotlight is open, or on hover / touch / focus / drag.
  const shouldPause =
    isSpotlightOpen || isHovered || isTouching || isFocused || isDragging || !isFlowEnabled;
  const targetFlow = shouldPause ? 0 : 1;
  const flowEase = 1 - Math.exp(-cfg.hoverEaseRate * dtSec);
  flowMultiplier += (targetFlow - flowMultiplier) * flowEase;
  if (Math.abs(targetFlow - flowMultiplier) < 0.002) {
    flowMultiplier = targetFlow;
  }

  if (!isDragging && !isSpotlightOpen && (flowMultiplier > 0.001 || inertiaVelocity !== 0)) {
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

function teardownObserversAndTrigger(): void {
  nearObserver?.disconnect();
  nearObserver = null;
  revealHandle?.destroy();
  revealHandle = null;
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
  teardownObserversAndTrigger();
  unbindInteractions();

  cards = [];
  realCardEls = [];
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
  flowMultiplier = 0;
  offsetX = 0;
  isFlowEnabled = false;

  // Render nothing and exclude from layout/scroll calculations when there are no testimonials.
  if (TESTIMONIALS.length === 0) {
    sectionEl.hidden = true;
    sectionEl.style.display = 'none';
    sectionEl.classList.remove('testimonials--coverflow', 'testimonials--reduced');
    sectionEl.replaceChildren();
    headerEl = null;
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

  headerEl = document.createElement('div');
  headerEl.className = 'container testimonials__header';

  const heading = document.createElement('h2');
  heading.id = 'testimonials-heading';
  heading.className = 'section-heading testimonials__heading';
  heading.textContent = CONTENT.testimonialsSection.heading;

  headerEl.appendChild(heading);

  viewportEl = document.createElement('div');
  viewportEl.className = 'testimonials__viewport';
  viewportEl.setAttribute('role', 'region');
  viewportEl.setAttribute('aria-label', CONTENT.testimonialsSection.trackAriaLabel);

  stageEl = document.createElement('div');
  stageEl.className = 'testimonials__stage';

  if (reduced) {
    // Reduced motion: each real testimonial once, flat horizontally scrollable scroll-snap row, static & visible.
    TESTIMONIALS.forEach((item, idx) => {
      const cardEl = createTestimonialCard(item, idx, false);
      realCardEls.push(cardEl);
      stageEl?.appendChild(cardEl);
    });
    viewportEl.appendChild(stageEl);
    sectionEl.replaceChildren(headerEl, viewportEl);
    revealHandle = createReveal({
      trigger: sectionEl,
      targets: [headerEl, viewportEl],
    });
    return;
  }

  // Repeat entries in whole cycles until the track has at least minTrackCards for a seamless loop.
  // Only the first TESTIMONIALS.length entries are exposed to screen readers.
  const realCount = TESTIMONIALS.length;
  const repeats = Math.max(1, Math.ceil(cfg.minTrackCards / realCount));
  const totalCards = repeats * realCount;

  for (let i = 0; i < totalCards; i++) {
    const realIndex = i % realCount;
    const item = TESTIMONIALS[realIndex];
    if (!item) continue;
    const isDuplicate = i >= realCount;
    const cardEl = createTestimonialCard(item, realIndex, isDuplicate);
    if (!isDuplicate) {
      realCardEls.push(cardEl);
    }
    stageEl.appendChild(cardEl);
    cards.push({ el: cardEl, realIndex });
  }

  viewportEl.appendChild(stageEl);
  sectionEl.replaceChildren(headerEl, viewportEl);

  measureGeometry();
  renderCards();

  // Unified time-based reveal; marquee flow starts in onComplete.
  revealHandle = createReveal({
    trigger: sectionEl,
    targets: [headerEl, viewportEl],
    onComplete: () => {
      isFlowEnabled = true;
    },
    onReverseStart: () => {
      isFlowEnabled = false;
    },
    onReverseComplete: () => {
      isFlowEnabled = false;
      flowMultiplier = 0;
      inertiaVelocity = 0;
    },
  });

  // Re-measure card height once self-hosted webfonts finish loading.
  void document.fonts?.ready.then(() => {
    if (isCoverflowActive && stageEl) {
      measureGeometry();
      renderCards();
    }
  });

  handlePointerEnter = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && !isSpotlightOpen && !ignoreHoverUntilMove) {
      isHovered = true;
    }
  };
  handlePointerLeave = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse') {
      isHovered = false;
      ignoreHoverUntilMove = false;
      closeHoverAnchorX = null;
      closeHoverAnchorY = null;
    }
  };
  handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (!(revealHandle?.isRevealed() ?? true) || isSpotlightOpen) return;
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
    if (event.pointerType === 'mouse' && !isSpotlightOpen) {
      if (ignoreHoverUntilMove) {
        if (closeHoverAnchorX === null || closeHoverAnchorY === null) {
          closeHoverAnchorX = event.clientX;
          closeHoverAnchorY = event.clientY;
        } else if (
          Math.hypot(event.clientX - closeHoverAnchorX, event.clientY - closeHoverAnchorY) >= 6
        ) {
          ignoreHoverUntilMove = false;
          closeHoverAnchorX = null;
          closeHoverAnchorY = null;
          isHovered = true;
        }
      } else if (!isHovered) {
        isHovered = true;
      }
    }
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
  handleFocusIn = (event: FocusEvent): void => {
    const target = event.target as HTMLElement | null;
    isFocused = Boolean(target && target.matches(':focus-visible'));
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

  const margin = cfg.viewportMarginPx;
  nearObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      isNearViewport = entry.isIntersecting;
      if (isNearViewport) {
        measureGeometry();
        startTicker();
        renderCards();
      } else {
        stopTicker();
        inertiaVelocity = 0;
      }
    },
    { rootMargin: `${margin}px 0px ${margin}px 0px`, threshold: 0 },
  );
  nearObserver.observe(sectionEl);
}

export function onSpotlightChange(handler: (open: boolean) => void): void {
  spotlightOpenChangeHandler = handler;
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

  handleSpotlightKeyDown = (event: KeyboardEvent): void => {
    if (!isSpotlightOpen) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      closeSpotlight(true);
      return;
    }

    if (event.key !== 'Tab') return;

    const focusables = getSpotlightFocusables();
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !spotlightDialogEl?.contains(active)) {
        event.preventDefault();
        last?.focus();
      }
    } else if (active === last || !spotlightDialogEl?.contains(active)) {
      event.preventDefault();
      first?.focus();
    }
  };
  document.addEventListener('keydown', handleSpotlightKeyDown);

  buildContent();
}

export function destroy(): void {
  if (isSpotlightOpen) {
    isSpotlightOpen = false;
    spotlightOpenChangeHandler?.(false);
  }
  spotlightTween?.kill();
  spotlightTween = null;

  stopTicker();
  teardownObserversAndTrigger();
  unbindInteractions();

  if (handleVisibilityChange) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    handleVisibilityChange = null;
  }
  if (handleSpotlightKeyDown) {
    document.removeEventListener('keydown', handleSpotlightKeyDown);
    handleSpotlightKeyDown = null;
  }

  clearLiftedSourceCard();
  spotlightOverlayEl?.remove();
  spotlightOverlayEl = null;
  spotlightBackdropEl = null;
  spotlightDialogEl = null;
  spotlightHeadEl = null;
  spotlightBodyEl = null;
  spotlightFooterEl = null;
  spotlightQuoteEl = null;
  spotlightNameEl = null;
  spotlightRoleEl = null;
  spotlightLinkedinEl = null;
  spotlightCloseBtn = null;
  spotlightOpenerEl = null;
  spotlightSourceCardEl = null;
  spotlightOpenChangeHandler = null;

  if (sectionEl) {
    sectionEl.classList.remove('testimonials--coverflow', 'testimonials--reduced');
    sectionEl.replaceChildren();
  }

  sectionEl = null;
  headerEl = null;
  viewportEl = null;
  stageEl = null;
  cards = [];
  realCardEls = [];
  builtReducedMode = null;
  isCoverflowActive = false;
  isFlowEnabled = false;
  lastCenterIdx = -1;
}
