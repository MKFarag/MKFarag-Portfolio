import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import { prefersReducedMotion } from '../utils/reducedMotion';

gsap.registerPlugin(ScrollTrigger);

export interface PageRulerOptions {
  readonly scrollToY: (targetY: number, immediate?: boolean) => void;
}

interface RulerTickRecord {
  readonly p: number;
  readonly el: HTMLSpanElement;
  readonly labelEl: HTMLSpanElement | null;
  readonly isMajor10: boolean;
  readonly isMid5: boolean;
  lastVisible: boolean;
}

interface TitleLetterRecord {
  readonly el: HTMLSpanElement;
  baseX: number;
  lastRgb: number;
}

interface SectionEntry {
  readonly id: string;
  readonly label: string;
  readonly navLabel: string;
  readonly sectionEl: HTMLElement;
  boundary: number;
  jumpY: number;
  readonly titleWrap: HTMLDivElement;
  readonly letters: TitleLetterRecord[];
  readonly mobileTickEl: HTMLSpanElement;
}

const TICK_COUNT = 101; // p = 0..100

let options: PageRulerOptions | null = null;
let rootEl: HTMLDivElement | null = null;
let railEl: HTMLDivElement | null = null;
let windowBoxEl: HTMLDivElement | null = null;
let readLineEl: HTMLDivElement | null = null;
let readoutEl: HTMLSpanElement | null = null;
let hoverMarkerEl: HTMLDivElement | null = null;
let titlesLayerEl: HTMLDivElement | null = null;
let navEl: HTMLElement | null = null;
let mobileWrapEl: HTMLDivElement | null = null;
let mobileFillEl: HTMLDivElement | null = null;

let ticks: RulerTickRecord[] = [];
let sections: SectionEntry[] = [];

// Cached layout measurements (updated ONLY in measure(), NEVER inside ticker)
let docH = 3600;
let vh = 800;
let maxScroll = 2800;
let headerH = 72;
let readY = 96;
let overviewY = 88;
let overviewSpan = 688;
let isMobile = false;
let isReduced = false;
let isTabHidden = false;
let isInitialized = false;

// Overview & interaction state
let isHovered = false;
let isFocused = false;
let isTouchOverview = false;
let pointerY = -999;
let showHoverMarker = false;
let mDriver = 0; // 0..1 linear driver
let m = 0; // eased 0..1 overview blend
let lastS = -1;
let lastM = -1;
let lastReadoutText = '';
let lastAriaValNow = -1;
let lastMobileProg = -1;
let forceRender = true;

// Touch long-press / drag scrub state
let touchPointerId: number | null = null;
let touchStartY = 0;
let touchDragging = false;
let touchLongPressTimer: number | null = null;

let tickerFn: ((_time: number, deltaMs: number) => void) | null = null;
let refreshListener: (() => void) | null = null;
let visibilityListener: (() => void) | null = null;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
}

function clearLongPressTimer(): void {
  if (touchLongPressTimer !== null) {
    window.clearTimeout(touchLongPressTimer);
    touchLongPressTimer = null;
  }
}

function scrollToTarget(targetY: number, immediate = false): void {
  const clamped = clamp(targetY, 0, maxScroll);
  options?.scrollToY(clamped, immediate);
}

function measureLetterOffsets(): void {
  if (isMobile) return;

  for (const sec of sections) {
    // Measure natural unscaled horizontal layout of each letter span once off the ticker.
    const widths: number[] = [];
    let totalW = 0;
    for (const letter of sec.letters) {
      const w = letter.el.offsetWidth || 16.8;
      widths.push(w);
      totalW += w;
    }

    let cursor = 0;
    for (let k = 0; k < sec.letters.length; k++) {
      const letter = sec.letters[k];
      const w = widths[k] ?? 16.8;
      if (!letter) continue;
      const centerFromLeft = cursor + w * 0.5;
      // Right-aligned offset from the container's right anchor at scale 1.0
      letter.baseX = -(totalW - centerFromLeft);
      cursor += w;
    }
  }
}

function collectAndMeasureBoundaries(): void {
  const header = document.getElementById('site-header');
  headerH = header ? Math.round(header.getBoundingClientRect().height) : 72;
  vh = Math.max(1, window.innerHeight);
  docH = Math.max(vh, document.documentElement.scrollHeight);
  maxScroll = Math.max(1, docH - vh);

  const cfg = CONFIG.ruler;
  readY = headerH + cfg.readOffsetBelowHeaderPx;
  overviewY = headerH + cfg.overviewTopOffsetBelowHeaderPx;
  overviewSpan = Math.max(120, vh - overviewY - cfg.overviewBottomPadPx);

  const scrollNow = window.scrollY;

  for (const sec of sections) {
    const el = sec.sectionEl;
    if (sec.id === 'hero') {
      sec.boundary = 0;
      sec.jumpY = 0;
    } else {
      // Respect GSAP pin-spacer wrappers if present; read finalized layout coordinate after ScrollTrigger refresh.
      const anchor =
        el.parentElement && el.parentElement.classList.contains('pin-spacer')
          ? el.parentElement
          : el;
      const topDoc = Math.max(0, Math.round(anchor.getBoundingClientRect().top + scrollNow));
      const alignedY = sec.id === 'outro' ? clamp(topDoc, 0, maxScroll) : clamp(topDoc - headerH, 0, maxScroll);
      sec.boundary = alignedY;
      sec.jumpY = alignedY;
    }

    // Update mobile 6px section start tick along viewport height
    const frac = clamp(sec.boundary / docH, 0, 1);
    sec.mobileTickEl.style.transform = `translate3d(0, ${(frac * vh).toFixed(1)}px, 0)`;
  }

  measureLetterOffsets();
  forceRender = true;
}

function renderMobileProgress(s: number): void {
  if (!mobileFillEl) return;
  const prog = clamp(s / maxScroll, 0, 1);
  if (!forceRender && Math.abs(prog - lastMobileProg) < 0.0005) return;
  lastMobileProg = prog;
  mobileFillEl.style.transform = `scaleY(${prog.toFixed(4)})`;
}

function renderDesktopRuler(s: number, blendM: number): void {
  const cfg = CONFIG.ruler;
  const span = overviewSpan;

  // 1. Update 101 ticks + 21 labels (transform-only, culled when off-screen)
  for (let i = 0; i < ticks.length; i++) {
    const tk = ticks[i];
    if (!tk) continue;
    const coord = (tk.p / 100) * docH;
    const yNorm = readY + (coord - s);
    const yOver = overviewY + (tk.p / 100) * span;
    const y = lerp(yNorm, yOver, blendM);

    const visible = y >= -18 && y <= vh + 18;
    if (!visible) {
      if (tk.lastVisible) {
        tk.el.style.visibility = 'hidden';
        if (tk.labelEl) tk.labelEl.style.visibility = 'hidden';
        tk.lastVisible = false;
      }
      continue;
    }

    if (!tk.lastVisible) {
      tk.el.style.visibility = 'visible';
      tk.lastVisible = true;
    }
    tk.el.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;

    if (tk.labelEl) {
      if (tk.isMajor10) {
        tk.labelEl.style.visibility = 'visible';
        tk.labelEl.style.opacity = '0.5';
        tk.labelEl.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;
      } else if (tk.isMid5) {
        if (blendM > 0.02) {
          tk.labelEl.style.visibility = 'visible';
          tk.labelEl.style.opacity = (0.5 * blendM).toFixed(3);
          tk.labelEl.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;
        } else {
          tk.labelEl.style.visibility = 'hidden';
        }
      }
    }
  }

  // 2. Overview viewport "window box"
  if (windowBoxEl) {
    if (blendM > 0.005) {
      const boxTop = overviewY + (s / docH) * span;
      const boxH = Math.max(12, (vh / docH) * span);
      windowBoxEl.style.visibility = 'visible';
      windowBoxEl.style.opacity = blendM.toFixed(3);
      windowBoxEl.style.transform = `translate3d(0, ${boxTop.toFixed(1)}px, 0)`;
      windowBoxEl.style.height = `${boxH.toFixed(1)}px`;
    } else {
      windowBoxEl.style.visibility = 'hidden';
      windowBoxEl.style.opacity = '0';
    }
  }

  // 3. Fixed reading line (#3DFF8A) + percentage / 3-digit overview readout
  const readCoord = clamp(s + readY, 0, docH);
  const yReadOver = overviewY + (readCoord / docH) * span;
  const yRead = lerp(readY, yReadOver, blendM);
  if (readLineEl) {
    readLineEl.style.transform = `translate3d(0, ${yRead.toFixed(1)}px, 0)`;
  }

  const rawPct = clamp(Math.round(((s + readY) / docH) * 100), 0, 100);
  if (readoutEl) {
    if (cfg.showPercent) {
      const nextText =
        blendM >= 0.5
          ? String(rawPct).padStart(3, '0')
          : `${String(rawPct).padStart(2, '0')}%`;
      if (nextText !== lastReadoutText) {
        readoutEl.textContent = nextText;
        lastReadoutText = nextText;
      }
      readoutEl.style.visibility = 'visible';
      readoutEl.style.transform = `translate3d(0, ${(yRead + 6).toFixed(1)}px, 0)`;
    } else {
      readoutEl.style.visibility = 'hidden';
    }
  }

  // Live ARIA valuenow (0..100 scroll completion)
  const ariaPct = clamp(Math.round((s / maxScroll) * 100), 0, 100);
  if (railEl && ariaPct !== lastAriaValNow) {
    lastAriaValNow = ariaPct;
    railEl.setAttribute('aria-valuenow', String(ariaPct));
  }

  // 4. White 3px hover marker following pointer on rail
  if (hoverMarkerEl) {
    if (showHoverMarker && pointerY >= 0 && pointerY <= vh) {
      hoverMarkerEl.style.visibility = 'visible';
      hoverMarkerEl.style.transform = `translate3d(0, ${pointerY.toFixed(1)}px, 0)`;
    } else {
      hoverMarkerEl.style.visibility = 'hidden';
    }
  }

  // 5. Section titles built from separate letters (HELLO, WORK, STACK, PEOPLE, CONTACT)
  const count = sections.length;
  if (count === 0) return;

  const topTitleY = headerH + 26;
  const approachWin = Math.max(80, cfg.titleApproachVhRatio * vh);
  const stackBaseY = vh - cfg.titleStackBottomOffsetPx;
  const stackStep = cfg.titleStackSpacingPx;

  // Compute each section's continuous arrival progress t[i] in [0, 1]
  const arrivals: number[] = new Array<number>(count);
  arrivals[0] = 1;
  for (let i = 1; i < count; i++) {
    const b = sections[i]!.boundary;
    arrivals[i] = clamp((s - (b - approachWin)) / approachWin, 0, 1);
  }

  // Determine current active section index (used for reduced motion instant swap)
  let activeSecIdx = 0;
  for (let i = count - 1; i >= 0; i--) {
    const b = sections[i]!.boundary;
    if (s + headerH + 36 >= b) {
      activeSecIdx = i;
      break;
    }
  }

  for (let i = 0; i < count; i++) {
    const sec = sections[i]!;
    const tArrive = arrivals[i] ?? 0;
    const tDepart = i < count - 1 ? (arrivals[i + 1] ?? 0) : 0;

    // Continuous stack slot for waiting upcoming titles (re-spaces smoothly as earlier sections rise)
    let slot = 0;
    for (let j = 1; j < i; j++) {
      slot += 1 - (arrivals[j] ?? 0);
    }
    const stackY = stackBaseY + slot * stackStep;
    const overY = overviewY + (sec.boundary / docH) * span;

    const nLetters = sec.letters.length;
    const staggerSpan = cfg.titleLetterStaggerSpan;
    const letterDur = Math.max(0.1, 1 - staggerSpan);

    for (let k = 0; k < nLetters; k++) {
      const letter = sec.letters[k];
      if (!letter) continue;

      let y: number;
      let sc: number;
      let op: number;
      let rgb: number;

      if (isReduced) {
        // Reduced motion: no choreography, no animated m; show current title (or all titles in overview)
        if (blendM >= 0.5) {
          y = overY;
          sc = cfg.titleOverviewScale;
          op = 1;
          rgb = 242;
        } else {
          const isCur = i === activeSecIdx;
          y = topTitleY;
          sc = 1;
          op = isCur ? 1 : 0;
          rgb = 242;
        }
      } else {
        const frac = nLetters > 1 ? k / (nLetters - 1) : 0;
        const lStart = frac * staggerSpan;
        const lp = i === 0 ? 1 : easeOutCubic(clamp((tArrive - lStart) / letterDur, 0, 1));
        const depEase = easeOutCubic(tDepart);

        const yNorm = lerp(stackY, topTitleY, lp) - depEase * cfg.titleDepartLiftPx;
        const scNorm = lerp(cfg.titleWaitScale, 1, lp);
        const opNorm = clamp(1 - depEase, 0, 1);
        const rgbNorm = lerp(88, 242, lp);

        y = lerp(yNorm, overY, blendM);
        sc = lerp(scNorm, cfg.titleOverviewScale, blendM);
        op = lerp(opNorm, 1, blendM);
        rgb = Math.round(lerp(rgbNorm, 242, blendM));
      }

      if (op <= 0.01) {
        letter.el.style.visibility = 'hidden';
        letter.el.style.opacity = '0';
        letter.el.style.pointerEvents = 'none';
        continue;
      }

      const tx = letter.baseX * sc;
      letter.el.style.visibility = 'visible';
      letter.el.style.pointerEvents = 'auto';
      letter.el.style.opacity = op.toFixed(3);
      letter.el.style.transform = `translate3d(${tx.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${sc.toFixed(4)})`;

      if (rgb !== letter.lastRgb) {
        letter.lastRgb = rgb;
        letter.el.style.color = `rgb(${rgb}, ${rgb}, ${rgb})`;
      }
    }
  }
}

function tickRuler(_time: number, deltaMs: number): void {
  if (!isInitialized || isTabHidden) return;

  const s = window.scrollY;

  if (isMobile) {
    renderMobileProgress(s);
    forceRender = false;
    return;
  }

  const dtSec = Math.min(0.05, Math.max(0.001, deltaMs * 0.001));
  const wantOverview = isHovered || isFocused || isTouchOverview;
  const targetM = wantOverview ? 1 : 0;

  if (isReduced) {
    mDriver = targetM;
    m = targetM;
  } else if (mDriver !== targetM) {
    const step = dtSec / Math.max(0.05, CONFIG.ruler.overviewTransitionSec);
    if (mDriver < targetM) {
      mDriver = Math.min(1, mDriver + step);
    } else {
      mDriver = Math.max(0, mDriver - step);
    }
    m = easeInOutCubic(mDriver);
  }

  if (!forceRender && Math.abs(s - lastS) < 0.05 && Math.abs(m - lastM) < 0.0004) {
    return;
  }

  lastS = s;
  lastM = m;
  forceRender = false;
  renderDesktopRuler(s, m);
}

function syncChromeClasses(): void {
  const cfg = CONFIG.ruler;
  const desktopActive = cfg.enabled && !isMobile;
  document.documentElement.classList.toggle('has-page-ruler', desktopActive);
  document.documentElement.classList.toggle('has-ruler-hide-nav', desktopActive && cfg.hideHeaderNav);

  if (rootEl) {
    rootEl.classList.toggle('page-ruler-root--mobile', isMobile);
    rootEl.classList.toggle('page-ruler-root--desktop', !isMobile);
  }
}

function buildDom(): void {
  if (!CONFIG.ruler.enabled) return;

  rootEl = document.createElement('div');
  rootEl.className = 'page-ruler-root';

  // Top-right & bottom-right corner gradient masks (desktop only, pointer-events: none)
  const maskTop = document.createElement('div');
  maskTop.className = 'ruler-mask ruler-mask--top';
  maskTop.setAttribute('aria-hidden', 'true');

  const maskBottom = document.createElement('div');
  maskBottom.className = 'ruler-mask ruler-mask--bottom';
  maskBottom.setAttribute('aria-hidden', 'true');

  // Desktop 60px right-edge interactive rail
  railEl = document.createElement('div');
  railEl.className = 'ruler-rail';
  railEl.setAttribute('role', 'scrollbar');
  railEl.setAttribute('aria-controls', 'main-content');
  railEl.setAttribute('aria-label', CONTENT.ruler.scrollbarAriaLabel);
  railEl.setAttribute('aria-orientation', 'vertical');
  railEl.setAttribute('aria-valuemin', '0');
  railEl.setAttribute('aria-valuemax', '100');
  railEl.setAttribute('aria-valuenow', '0');
  railEl.tabIndex = 0;

  // Overview viewport window box
  windowBoxEl = document.createElement('div');
  windowBoxEl.className = 'ruler-window-box';
  windowBoxEl.setAttribute('aria-hidden', 'true');
  railEl.appendChild(windowBoxEl);

  // 101 ticks (p = 0..100) + 21 labels (every 5; odd 5s appear in overview)
  ticks = [];
  for (let p = 0; p < TICK_COUNT; p++) {
    const isMajor10 = p % 10 === 0;
    const isMid5 = !isMajor10 && p % 5 === 0;

    const tick = document.createElement('span');
    tick.className = isMajor10 ? 'ruler-tick ruler-tick--major' : 'ruler-tick';
    tick.setAttribute('aria-hidden', 'true');
    railEl.appendChild(tick);

    let labelEl: HTMLSpanElement | null = null;
    if (isMajor10 || isMid5) {
      labelEl = document.createElement('span');
      labelEl.className = 'ruler-tick-label';
      labelEl.setAttribute('aria-hidden', 'true');
      labelEl.textContent = String(p);
      railEl.appendChild(labelEl);
    }

    ticks.push({ p, el: tick, labelEl, isMajor10, isMid5, lastVisible: true });
  }

  // Fixed reading line (#3DFF8A + soft glow) & percent/3-digit readout
  readLineEl = document.createElement('div');
  readLineEl.className = 'ruler-read-line';
  readLineEl.setAttribute('aria-hidden', 'true');

  readoutEl = document.createElement('span');
  readoutEl.className = 'ruler-readout';
  readoutEl.setAttribute('aria-hidden', 'true');
  readoutEl.textContent = '00%';

  hoverMarkerEl = document.createElement('div');
  hoverMarkerEl.className = 'ruler-hover-marker';
  hoverMarkerEl.setAttribute('aria-hidden', 'true');

  railEl.append(readLineEl, readoutEl, hoverMarkerEl);

  // Section titles layer (letter-by-letter spans) + visually hidden accessible <nav aria-label="Sections">
  titlesLayerEl = document.createElement('div');
  titlesLayerEl.className = 'ruler-titles';

  navEl = document.createElement('nav');
  navEl.className = 'sr-only';
  navEl.setAttribute('aria-label', CONTENT.ruler.navAriaLabel);

  // Mobile 2px right-edge progress line + 6px section start ticks
  mobileWrapEl = document.createElement('div');
  mobileWrapEl.className = 'ruler-mobile';
  mobileWrapEl.setAttribute('aria-hidden', 'true');

  const mobileTrack = document.createElement('div');
  mobileTrack.className = 'ruler-mobile__track';

  mobileFillEl = document.createElement('div');
  mobileFillEl.className = 'ruler-mobile__fill';
  mobileTrack.appendChild(mobileFillEl);
  mobileWrapEl.appendChild(mobileTrack);

  sections = [];
  for (const spec of CONTENT.ruler.sections) {
    const secEl = document.getElementById(spec.id);
    if (!secEl) continue;
    // Skip empty/hidden sections (e.g., testimonials when TESTIMONIALS is empty)
    if (secEl.hidden || window.getComputedStyle(secEl).display === 'none') continue;

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ruler-title';
    titleWrap.dataset.sectionId = spec.id;

    const letters: TitleLetterRecord[] = [];
    for (const ch of spec.label) {
      const span = document.createElement('span');
      span.className = 'ruler-title__letter';
      span.setAttribute('aria-hidden', 'true');
      span.textContent = ch;
      span.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const found = sections.find((item) => item.id === spec.id);
        if (found) {
          isTouchOverview = false;
          scrollToTarget(found.jumpY);
        }
      });
      titleWrap.appendChild(span);
      letters.push({ el: span, baseX: 0, lastRgb: -1 });
    }
    titlesLayerEl.appendChild(titleWrap);

    // Real semantic link in visually hidden <nav aria-label="Sections">
    const navLink = document.createElement('a');
    navLink.href = `#${spec.id}`;
    navLink.textContent = spec.navLabel;
    navLink.addEventListener('click', (ev) => {
      ev.preventDefault();
      const found = sections.find((item) => item.id === spec.id);
      if (found) {
        scrollToTarget(found.jumpY);
      }
    });
    navEl.appendChild(navLink);

    const mobileTickEl = document.createElement('span');
    mobileTickEl.className = 'ruler-mobile__tick';
    mobileWrapEl.appendChild(mobileTickEl);

    sections.push({
      id: spec.id,
      label: spec.label,
      navLabel: spec.navLabel,
      sectionEl: secEl,
      boundary: 0,
      jumpY: 0,
      titleWrap,
      letters,
      mobileTickEl,
    });
  }

  // Rail mouse, focus, keyboard & touch interactions
  railEl.addEventListener('pointerenter', (ev) => {
    if (ev.pointerType === 'mouse') {
      isHovered = true;
      showHoverMarker = true;
      pointerY = ev.clientY;
      forceRender = true;
    }
  });

  railEl.addEventListener('pointerleave', (ev) => {
    if (ev.pointerType === 'mouse') {
      isHovered = false;
      showHoverMarker = false;
      forceRender = true;
    }
  });

  railEl.addEventListener('pointermove', (ev) => {
    if (ev.pointerType === 'mouse') {
      pointerY = ev.clientY;
      showHoverMarker = true;
      forceRender = true;
      return;
    }

    if (touchPointerId === ev.pointerId) {
      const dy = Math.abs(ev.clientY - touchStartY);
      if (!touchDragging && dy >= CONFIG.ruler.touchDragThresholdPx) {
        touchDragging = true;
        clearLongPressTimer();
        isTouchOverview = true;
      }
      if (isTouchOverview) {
        ev.preventDefault();
        const target = ((ev.clientY - overviewY) / overviewSpan) * docH - vh * 0.5;
        scrollToTarget(target, true);
      }
    }
  });

  railEl.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse') return;
    touchPointerId = ev.pointerId;
    touchStartY = ev.clientY;
    touchDragging = false;
    try {
      railEl?.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    clearLongPressTimer();
    touchLongPressTimer = window.setTimeout(() => {
      touchLongPressTimer = null;
      if (touchPointerId === ev.pointerId) {
        isTouchOverview = true;
        forceRender = true;
      }
    }, CONFIG.ruler.longPressMs);
  });

  const endTouch = (ev: PointerEvent): void => {
    if (ev.pointerType === 'mouse' || touchPointerId !== ev.pointerId) return;
    const wasScrubbing = isTouchOverview || touchDragging;
    clearLongPressTimer();
    touchPointerId = null;
    touchDragging = false;
    isTouchOverview = false;
    forceRender = true;
    try {
      if (railEl?.hasPointerCapture(ev.pointerId)) {
        railEl.releasePointerCapture(ev.pointerId);
      }
    } catch {
      // ignore
    }
    if (!wasScrubbing) {
      // Plain tap in normal mode scrolls by (y - READ)
      scrollToTarget(window.scrollY + (ev.clientY - readY));
    }
  };
  railEl.addEventListener('pointerup', endTouch);
  railEl.addEventListener('pointercancel', endTouch);

  railEl.addEventListener('click', (ev) => {
    // Handle mouse / keyboard click cleanly
    if (ev.detail === 0) return;
    if (m >= 0.45) {
      const target = ((ev.clientY - overviewY) / overviewSpan) * docH - vh * 0.5;
      scrollToTarget(target);
    } else {
      scrollToTarget(window.scrollY + (ev.clientY - readY));
    }
  });

  railEl.addEventListener('focus', () => {
    isFocused = true;
    forceRender = true;
  });

  railEl.addEventListener('blur', () => {
    isFocused = false;
    forceRender = true;
  });

  railEl.addEventListener('keydown', (ev) => {
    if (document.documentElement.classList.contains('is-modal-open')) return;
    const sNow = window.scrollY;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      scrollToTarget(sNow + maxScroll * 0.05);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      scrollToTarget(sNow - maxScroll * 0.05);
    } else if (ev.key === 'PageDown') {
      ev.preventDefault();
      scrollToTarget(sNow + maxScroll * 0.25);
    } else if (ev.key === 'PageUp') {
      ev.preventDefault();
      scrollToTarget(sNow - maxScroll * 0.25);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      scrollToTarget(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      scrollToTarget(maxScroll);
    }
  });

  rootEl.append(maskTop, maskBottom, titlesLayerEl, railEl, navEl, mobileWrapEl);
  document.body.appendChild(rootEl);
}

export function measure(): void {
  if (!isInitialized || !CONFIG.ruler.enabled) return;
  isMobile = window.innerWidth < CONFIG.breakpoints.mobile;
  isReduced = prefersReducedMotion();
  syncChromeClasses();
  collectAndMeasureBoundaries();
  tickRuler(0, 16);
}

export function init(opts: PageRulerOptions): void {
  if (!CONFIG.ruler.enabled) return;

  destroy();
  options = opts;
  isMobile = window.innerWidth < CONFIG.breakpoints.mobile;
  isReduced = prefersReducedMotion();
  isTabHidden = document.hidden;
  isInitialized = true;
  lastS = -1;
  lastM = -1;
  lastReadoutText = '';
  lastAriaValNow = -1;
  lastMobileProg = -1;
  mDriver = 0;
  m = 0;
  forceRender = true;

  buildDom();
  syncChromeClasses();
  collectAndMeasureBoundaries();

  visibilityListener = (): void => {
    isTabHidden = document.hidden;
  };
  document.addEventListener('visibilitychange', visibilityListener);

  refreshListener = (): void => {
    collectAndMeasureBoundaries();
  };
  ScrollTrigger.addEventListener('refresh', refreshListener);

  void document.fonts?.ready.then(() => {
    if (isInitialized) {
      collectAndMeasureBoundaries();
    }
  });

  tickerFn = (time: number, deltaMs: number): void => {
    tickRuler(time, deltaMs);
  };
  gsap.ticker.add(tickerFn);

  // Initial synchronous render
  tickRuler(0, 16);
}

export function destroy(): void {
  isInitialized = false;
  clearLongPressTimer();

  if (tickerFn !== null) {
    gsap.ticker.remove(tickerFn);
    tickerFn = null;
  }
  if (refreshListener !== null) {
    ScrollTrigger.removeEventListener('refresh', refreshListener);
    refreshListener = null;
  }
  if (visibilityListener !== null) {
    document.removeEventListener('visibilitychange', visibilityListener);
    visibilityListener = null;
  }

  rootEl?.remove();
  rootEl = null;
  railEl = null;
  windowBoxEl = null;
  readLineEl = null;
  readoutEl = null;
  hoverMarkerEl = null;
  titlesLayerEl = null;
  navEl = null;
  mobileWrapEl = null;
  mobileFillEl = null;
  ticks = [];
  sections = [];
  options = null;
  isHovered = false;
  isFocused = false;
  isTouchOverview = false;
  showHoverMarker = false;

  document.documentElement.classList.remove('has-page-ruler', 'has-ruler-hide-nav');
}
