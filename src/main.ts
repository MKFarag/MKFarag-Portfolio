import './styles/tokens.css';
import './styles/base.css';
import './styles/sections.css';

import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';

import { CONFIG } from './config';
import { CONTENT } from './content';
import * as imageSampler from './engine/imageSampler';
import * as pixelEngine from './engine/pixelEngine';
import * as cardDeck from './sections/cardDeck';
import * as contactModal from './sections/contactModal';
import * as hero from './sections/hero';
import * as outro from './sections/outro';
import * as skillSphere from './sections/skillSphere';
import * as testimonials from './sections/testimonials';
import { onReducedMotionChange, prefersReducedMotion } from './utils/reducedMotion';
import { onDebouncedResize } from './utils/resize';

gsap.registerPlugin(ScrollTrigger);

let lenis: Lenis | null = null;
let lenisTicker: ((time: number) => void) | null = null;
let introTween: gsap.core.Tween | null = null;
let heroTrigger: ScrollTrigger | null = null;
let outroTrigger: ScrollTrigger | null = null;
let stopResizeListener: (() => void) | null = null;
let stopReducedMotionListener: (() => void) | null = null;
let removeAnchorListener: (() => void) | null = null;
let removeFaceOffsetScrollListener: (() => void) | null = null;
let cachedOutroEl: HTMLElement | null = null;
let lastPortraitMouth: { x: number; y: number } | null = null;

// Shared portrait state coordinated by main.ts (modules never import each other).
const introState = { value: 0 };
const heroDissolveState = { value: 0 };
const outroReassembleState = { value: 0 };
let heroDissolveProgress = 0;
let outroReassembleProgress = 0;
let isContactModalOpen = false;
let isTestimonialSpotlightOpen = false;
let isDestroyed = false;

function syncModalScrollLock(): void {
  const anyModalOpen = isContactModalOpen || isTestimonialSpotlightOpen;
  document.documentElement.classList.toggle('is-modal-open', anyModalOpen);
  if (anyModalOpen) {
    lenis?.stop();
  } else {
    lenis?.start();
  }
}

function syncFaceOffset(): void {
  if (prefersReducedMotion()) {
    pixelEngine.setFaceOffsetY(0);
    return;
  }

  const heroFace = introState.value * (1 - heroDissolveProgress);
  // Outro ONLY owns faceOffsetY when Outro's own progress is actively driving the portrait
  const outroOwnsFace = outroReassembleProgress > 0.0005 && outroReassembleProgress > heroFace;
  if (!outroOwnsFace) {
    pixelEngine.setFaceOffsetY(0);
    return;
  }

  cachedOutroEl ??= document.getElementById('outro');
  const rawTop = cachedOutroEl ? cachedOutroEl.getBoundingClientRect().top : 0;
  const offsetY = rawTop > 0 ? rawTop : 0;
  pixelEngine.setFaceOffsetY(offsetY);
  if (lastPortraitMouth !== null) {
    outro.setSpeechOrigin(lastPortraitMouth.x, lastPortraitMouth.y + offsetY);
  }
}

function syncFaceProgress(): void {
  if (prefersReducedMotion()) {
    pixelEngine.setFaceOffsetY(0);
    pixelEngine.update(1);
    hero.setFaceProgress(1);
    outro.setFaceProgress(1);
    return;
  }

  const heroFace = introState.value * (1 - heroDissolveProgress);
  const progress = heroFace >= outroReassembleProgress ? heroFace : outroReassembleProgress;
  syncFaceOffset();
  pixelEngine.update(progress);
  hero.setFaceProgress(heroFace);
  outro.setFaceProgress(outroReassembleProgress);
}

function renderChrome(): void {
  document.title = CONTENT.meta.title;

  const skipLink = document.getElementById('skip-link');
  if (skipLink) {
    skipLink.textContent = CONTENT.meta.skipToContent;
  }

  const header = document.getElementById('site-header');
  if (header) {
    const inner = document.createElement('div');
    inner.className = 'container site-header__inner';

    const brand = document.createElement('a');
    brand.className = 'site-brand';
    brand.href = '#hero';

    const mark = document.createElement('span');
    mark.className = 'site-brand__mark';
    mark.textContent = CONTENT.identity.brand;

    const meta = document.createElement('span');
    meta.className = 'site-brand__meta';
    meta.textContent = CONTENT.identity.title;

    brand.append(mark, meta);

    const nav = document.createElement('nav');
    nav.className = 'site-nav';
    nav.setAttribute('aria-label', CONTENT.nav.ariaLabel);

    for (const item of CONTENT.nav.links) {
      const link = document.createElement('a');
      link.className = 'site-nav__link';
      link.href = item.href;
      link.textContent = item.label;
      nav.appendChild(link);
    }

    inner.append(brand, nav);
    header.replaceChildren(inner);
  }
}

function startSmoothScroll(): void {
  if (lenis !== null || prefersReducedMotion()) return;

  lenis = new Lenis({
    duration: CONFIG.scroll.lenisDuration,
    wheelMultiplier: CONFIG.scroll.lenisWheelMultiplier,
    touchMultiplier: CONFIG.scroll.lenisTouchMultiplier,
    smoothWheel: true,
  });

  lenis.on('scroll', () => {
    ScrollTrigger.update();
    syncFaceOffset();
  });

  // Drive Lenis from the single shared gsap.ticker rAF loop (seconds -> ms).
  lenisTicker = (time: number): void => {
    lenis?.raf(time * 1000);
  };

  gsap.ticker.add(lenisTicker);
  gsap.ticker.lagSmoothing(CONFIG.scroll.tickerLagSmoothing);
}

function stopSmoothScroll(): void {
  if (lenisTicker !== null) {
    gsap.ticker.remove(lenisTicker);
    lenisTicker = null;
  }
  if (lenis !== null) {
    lenis.destroy();
    lenis = null;
  }
}

function setupScrollTriggers(): void {
  heroTrigger?.animation?.kill();
  outroTrigger?.animation?.kill();
  heroTrigger?.kill();
  outroTrigger?.kill();
  heroTrigger = null;
  outroTrigger = null;

  cardDeck.syncViewportMode();

  if (prefersReducedMotion()) {
    document.documentElement.classList.remove('is-hero-pinned');
    heroDissolveState.value = 0;
    outroReassembleState.value = 1;
    heroDissolveProgress = 0;
    outroReassembleProgress = 1;
    hero.update(0);
    outro.update(1);
    syncFaceProgress();
    return;
  }

  document.documentElement.classList.add('is-hero-pinned');

  const heroEl = document.getElementById('hero');
  if (heroEl) {
    heroDissolveState.value = 0;
    const heroDissolveTween = gsap.to(heroDissolveState, {
      value: 1,
      ease: 'none',
      onUpdate: () => {
        heroDissolveProgress = heroDissolveState.value;
        hero.update(heroDissolveProgress);
        syncFaceProgress();
      },
    });
    heroTrigger = ScrollTrigger.create({
      trigger: heroEl,
      start: 'top top',
      end: () => `+=${Math.round(window.innerHeight * (CONFIG.scroll.dissolveDistanceVh / 100))}`,
      pin: true,
      scrub: CONFIG.scroll.dissolveScrub,
      animation: heroDissolveTween,
      anticipatePin: 1,
      refreshPriority: 10,
    });
  }

  // Scroll-linked Outro portrait assembly with REAL GSAP scrub smoothing (0 -> 1 as outro top moves 100% -> 20%)
  const outroEl = document.getElementById('outro');
  if (outroEl) {
    outroReassembleState.value = 0;
    const outroAssembleTween = gsap.to(outroReassembleState, {
      value: 1,
      ease: 'none',
      onUpdate: () => {
        outroReassembleProgress = outroReassembleState.value;
        outro.update(outroReassembleProgress);
        syncFaceProgress();
      },
    });
    outroTrigger = ScrollTrigger.create({
      trigger: outroEl,
      start: CONFIG.scroll.outroStart,
      end: CONFIG.scroll.outroEnd,
      scrub: CONFIG.scroll.outroScrub,
      animation: outroAssembleTween,
    });
  }

  heroDissolveProgress = heroDissolveState.value;
  outroReassembleProgress = outroReassembleState.value;
  hero.update(heroDissolveProgress);
  outro.update(outroReassembleProgress);
  syncFaceProgress();
}

function playIntroAssembly(): void {
  introTween?.kill();
  introTween = null;

  if (prefersReducedMotion() || window.scrollY > window.innerHeight * 0.4) {
    introState.value = 1;
    syncFaceProgress();
    return;
  }

  introState.value = 0;
  syncFaceProgress();

  // Linear tween avoids double-easing on top of per-particle sine-in-out in pixelEngine.
  introTween = gsap.to(introState, {
    value: 1,
    duration: CONFIG.pixels.introAssembleDurationSec,
    ease: 'none',
    onUpdate: syncFaceProgress,
  });
}

async function sampleAndApplyPortrait(width: number, height: number): Promise<boolean> {
  try {
    const sampled = await imageSampler.samplePortrait(CONTENT.identity.portraitSrc, width, height);
    if (isDestroyed) return false;
    pixelEngine.setPortrait(sampled);
    lastPortraitMouth = { x: sampled.mouthX, y: sampled.mouthY };
    hero.setSpeechOrigin(sampled.mouthX, sampled.mouthY);
    outro.setSpeechOrigin(sampled.mouthX, sampled.mouthY);
    syncFaceOffset();
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}

function scrollToY(targetY: number, immediate = false): void {
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const clamped = Math.max(0, Math.min(maxY, targetY));
  if (lenis !== null) {
    lenis.scrollTo(clamped, { immediate });
  } else {
    window.scrollTo({
      top: clamped,
      behavior: immediate || prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }
}

function scrollToAnchor(destination: HTMLElement): void {
  if (destination.id === 'hero') {
    scrollToY(0);
    return;
  }

  const anchor = destination.parentElement?.classList.contains('pin-spacer')
    ? destination.parentElement
    : destination;
  const scrollMarginTop = Number.parseFloat(getComputedStyle(destination).scrollMarginTop) || 0;
  const targetY = anchor.getBoundingClientRect().top + window.scrollY - scrollMarginTop;
  scrollToY(targetY);
}

function bindAnchorNavigation(): void {
  const handleClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!anchor) return;

    const hash = anchor.getAttribute('href');
    if (!hash || hash === '#') return;

    const destination = document.querySelector<HTMLElement>(hash);
    if (!destination) return;

    event.preventDefault();
    scrollToAnchor(destination);
  };

  document.addEventListener('click', handleClick);
  removeAnchorListener = () => {
    document.removeEventListener('click', handleClick);
  };
}

function init(): void {
  isDestroyed = false;
  renderChrome();

  imageSampler.init();
  pixelEngine.init();
  hero.init();
  cardDeck.init();
  skillSphere.init();
  testimonials.init();
  outro.init();
  contactModal.init();

  outro.onOpenContact((trigger) => {
    contactModal.open(trigger);
  });

  contactModal.onOpenChange((open) => {
    isContactModalOpen = open;
    syncModalScrollLock();
  });

  testimonials.onSpotlightChange((open) => {
    isTestimonialSpotlightOpen = open;
    syncModalScrollLock();
  });

  contactModal.onPixelBurst((burst) => {
    pixelEngine.spawnPixelBurst(burst.x, burst.y, burst.count);
  });

  hero.onWordSpeak(
    (burst) => {
      pixelEngine.spawnWordBurst(burst);
    },
    () => {
      pixelEngine.clearWordBursts();
    },
  );

  outro.onWordSpeak(
    (burst) => {
      pixelEngine.spawnWordBurst(burst);
    },
    () => {
      pixelEngine.clearWordBursts();
    },
  );

  cardDeck.onCardScatter((rect) => {
    pixelEngine.spawnEdgeScatter(rect);
  });

  skillSphere.onEntranceSpark((point) => {
    pixelEngine.spawnSphereSpark(point.x, point.y);
  });

  startSmoothScroll();
  bindAnchorNavigation();
  const handleFaceOffsetScroll = (): void => {
    syncFaceOffset();
  };
  window.addEventListener('scroll', handleFaceOffsetScroll, { passive: true });
  removeFaceOffsetScrollListener = () => {
    window.removeEventListener('scroll', handleFaceOffsetScroll);
  };
  setupScrollTriggers();
  ScrollTrigger.sort();
  ScrollTrigger.refresh();

  void sampleAndApplyPortrait(window.innerWidth, window.innerHeight).then((loaded) => {
    if (loaded && !isDestroyed) {
      playIntroAssembly();
      hero.startSpeech();
    }
  });

  stopResizeListener = onDebouncedResize((width, height) => {
    pixelEngine.resize(width, height);
    cardDeck.syncViewportMode();
    skillSphere.syncViewportMode();
    testimonials.syncViewportMode();
    void sampleAndApplyPortrait(width, height).then(() => {
      if (!isDestroyed) {
        syncFaceProgress();
        ScrollTrigger.refresh();
      }
    });
  });

  stopReducedMotionListener = onReducedMotionChange((reduced) => {
    pixelEngine.setReducedMotion(reduced);
    hero.setReducedMotion(reduced);
    outro.setReducedMotion(reduced);
    skillSphere.syncViewportMode();
    testimonials.syncViewportMode();
    if (reduced) {
      stopSmoothScroll();
    } else {
      startSmoothScroll();
    }
    setupScrollTriggers();
    ScrollTrigger.sort();
    ScrollTrigger.refresh();
  });
}

function destroy(): void {
  isDestroyed = true;
  document.documentElement.classList.remove('is-hero-pinned', 'is-modal-open');

  introTween?.kill();
  introTween = null;

  heroTrigger?.animation?.kill();
  heroTrigger?.kill();
  heroTrigger = null;

  outroTrigger?.animation?.kill();
  outroTrigger?.kill();
  outroTrigger = null;

  removeAnchorListener?.();
  removeAnchorListener = null;

  removeFaceOffsetScrollListener?.();
  removeFaceOffsetScrollListener = null;
  cachedOutroEl = null;
  lastPortraitMouth = null;

  stopResizeListener?.();
  stopResizeListener = null;

  stopReducedMotionListener?.();
  stopReducedMotionListener = null;

  stopSmoothScroll();
  ScrollTrigger.killAll();

  contactModal.destroy();
  outro.destroy();
  testimonials.destroy();
  skillSphere.destroy();
  cardDeck.destroy();
  hero.destroy();
  pixelEngine.destroy();
  imageSampler.destroy();
}

init();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    destroy();
  });
}
