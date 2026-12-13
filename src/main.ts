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
let removeFooterScrollListener: (() => void) | null = null;

// Shared portrait state coordinated by main.ts (modules never import each other).
const introState = { value: 0 };
let heroDissolveProgress = 0;
let outroReassembleProgress = 0;
let isDestroyed = false;

function syncFooterClip(): void {
  const footer = document.getElementById('site-footer');
  if (!footer) {
    pixelEngine.setFaceClipBottomY(Number.POSITIVE_INFINITY);
    return;
  }
  const rect = footer.getBoundingClientRect();
  // End the portrait's bottom fade cleanly at the footer's top border whenever footer is in view.
  pixelEngine.setFaceClipBottomY(rect.top < window.innerHeight ? rect.top : Number.POSITIVE_INFINITY);
}

function syncFaceProgress(): void {
  syncFooterClip();
  if (prefersReducedMotion()) {
    pixelEngine.update(1);
    hero.setFaceProgress(1);
    outro.setFaceProgress(1);
    return;
  }
  const heroFace = introState.value * (1 - heroDissolveProgress);
  const progress = Math.max(heroFace, outroReassembleProgress);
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
    syncFooterClip();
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
  heroTrigger?.kill();
  outroTrigger?.kill();
  heroTrigger = null;
  outroTrigger = null;

  cardDeck.syncViewportMode();

  if (prefersReducedMotion()) {
    heroDissolveProgress = 0;
    outroReassembleProgress = 1;
    hero.update(0);
    outro.update(1);
    syncFaceProgress();
    return;
  }

  const heroEl = document.getElementById('hero');
  if (heroEl) {
    heroTrigger = ScrollTrigger.create({
      trigger: heroEl,
      start: 'top top',
      end: () => `+=${Math.round(window.innerHeight * (CONFIG.scroll.dissolveDistanceVh / 100))}`,
      pin: true,
      scrub: CONFIG.scroll.dissolveScrub,
      anticipatePin: 1,
      refreshPriority: 10,
      onUpdate: (self) => {
        heroDissolveProgress = self.progress;
        hero.update(heroDissolveProgress);
        syncFaceProgress();
      },
    });
  }

  const outroEl = document.getElementById('outro');
  if (outroEl) {
    outroTrigger = ScrollTrigger.create({
      trigger: outroEl,
      start: CONFIG.scroll.outroStart,
      end: CONFIG.scroll.outroEnd,
      scrub: CONFIG.scroll.outroScrub,
      refreshPriority: -5,
      onUpdate: (self) => {
        outroReassembleProgress = self.progress;
        outro.update(outroReassembleProgress);
        syncFaceProgress();
      },
    });
  }

  heroDissolveProgress = heroTrigger?.progress ?? 0;
  outroReassembleProgress = outroTrigger?.progress ?? 0;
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

  introTween = gsap.to(introState, {
    value: 1,
    duration: CONFIG.pixels.introAssembleDurationSec,
    ease: 'power2.out',
    onUpdate: syncFaceProgress,
  });
}

async function sampleAndApplyPortrait(width: number, height: number): Promise<boolean> {
  try {
    const sampled = await imageSampler.samplePortrait(CONTENT.identity.portraitSrc, width, height);
    if (isDestroyed) return false;
    pixelEngine.setPortrait(sampled);
    hero.setSpeechOrigin(sampled.mouthX, sampled.mouthY);
    outro.setSpeechOrigin(sampled.mouthX, sampled.mouthY);
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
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

    if (lenis !== null) {
      event.preventDefault();
      lenis.scrollTo(destination);
    }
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
    document.documentElement.classList.toggle('is-modal-open', open);
    if (open) {
      lenis?.stop();
    } else {
      lenis?.start();
    }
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

  cardDeck.onBuildDust((point) => {
    pixelEngine.spawnInwardDust(point.x, point.y, point.count);
  });

  cardDeck.onTrayLandDust((point) => {
    pixelEngine.spawnPixelBurst(point.x, point.y, point.count);
  });

  skillSphere.onEntranceSpark((point) => {
    pixelEngine.spawnSphereSpark(point.x, point.y);
  });

  window.addEventListener('scroll', syncFooterClip, { passive: true });
  removeFooterScrollListener = () => {
    window.removeEventListener('scroll', syncFooterClip);
  };

  startSmoothScroll();
  bindAnchorNavigation();
  setupScrollTriggers();
  ScrollTrigger.sort();
  ScrollTrigger.refresh();
  syncFooterClip();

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

  introTween?.kill();
  introTween = null;

  heroTrigger?.kill();
  heroTrigger = null;

  outroTrigger?.kill();
  outroTrigger = null;

  removeAnchorListener?.();
  removeAnchorListener = null;

  removeFooterScrollListener?.();
  removeFooterScrollListener = null;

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
