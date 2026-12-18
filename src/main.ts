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
let outroFaceTween: gsap.core.Tween | null = null;
let outroFadeTween: gsap.core.Tween | null = null;
let heroTrigger: ScrollTrigger | null = null;
let cachedOutroEl: HTMLElement | null = null;
let stopClipScrollListener: (() => void) | null = null;
let stopResizeListener: (() => void) | null = null;
let stopReducedMotionListener: (() => void) | null = null;
let removeAnchorListener: (() => void) | null = null;

// Shared portrait state coordinated by main.ts (modules never import each other).
const introState = { value: 0 };
const outroFaceState = { value: 0 };
const outroFadeState = { opacity: 1 };
let heroDissolveProgress = 0;
let outroReassembleProgress = 0;
let isDestroyed = false;

function resetOutroFaceSilently(): void {
  outroFaceTween?.kill();
  outroFaceTween = null;
  outroFadeTween?.kill();
  outroFadeTween = null;
  outroFaceState.value = 0;
  outroReassembleProgress = 0;
  outroFadeState.opacity = 1;
  outro.update(0);
  outro.setFaceProgress(0);
}

function syncFaceClip(): void {
  if (prefersReducedMotion()) {
    pixelEngine.setFaceClipTop(0);
    return;
  }
  const heroFace = introState.value * (1 - heroDissolveProgress);
  if (!cachedOutroEl || outroReassembleProgress <= heroFace || outroReassembleProgress <= 0) {
    pixelEngine.setFaceClipTop(0);
    return;
  }
  const top = Math.round(cachedOutroEl.getBoundingClientRect().top);
  if (top >= window.innerHeight) {
    // Outro is completely below the viewport: reset particles silently while off-screen.
    resetOutroFaceSilently();
    pixelEngine.setFaceClipTop(0);
    pixelEngine.setFaceOpacity(1);
    pixelEngine.update(heroFace);
    return;
  }
  pixelEngine.setFaceClipTop(Math.max(0, top));
}

function syncFaceProgress(): void {
  if (prefersReducedMotion()) {
    pixelEngine.setFaceClipTop(0);
    pixelEngine.setFaceOpacity(1);
    pixelEngine.update(1);
    hero.setFaceProgress(1);
    outro.setFaceProgress(1);
    return;
  }
  const heroFace = introState.value * (1 - heroDissolveProgress);
  if (heroDissolveProgress < 0.9 && outroReassembleProgress > 0) {
    resetOutroFaceSilently();
    outro.cancel();
  }
  const useHero = heroFace >= outroReassembleProgress;
  const progress = useHero ? heroFace : outroReassembleProgress;
  pixelEngine.setFaceOpacity(useHero ? 1 : outroFadeState.opacity);
  pixelEngine.update(progress);
  hero.setFaceProgress(heroFace);
  outro.setFaceProgress(outroReassembleProgress);
  syncFaceClip();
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
    syncFaceClip();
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

function enterOutroVisuals(): void {
  if (prefersReducedMotion()) return;
  outroFadeTween?.kill();
  outroFadeTween = null;

  // If returning while still partially faded in place, restore opacity cleanly;
  // otherwise start a fresh organic arrival assembly from home (0 -> 1 over 1.8s).
  if (outroReassembleProgress <= 0.01 || outroFadeState.opacity <= 0.05) {
    outroFaceState.value = 0;
    outroReassembleProgress = 0;
    outroFadeState.opacity = 1;
    outroFaceTween?.kill();
    outroFaceTween = gsap.to(outroFaceState, {
      value: 1,
      duration: CONFIG.pixels.outroAssembleDurationSec,
      ease: 'sine.inOut',
      onUpdate: () => {
        outroReassembleProgress = outroFaceState.value;
        outro.update(outroReassembleProgress);
        syncFaceProgress();
      },
      onComplete: () => {
        outroFaceTween = null;
        outroReassembleProgress = 1;
        outro.update(1);
        syncFaceProgress();
      },
    });
    syncFaceProgress();
    return;
  }

  outroFadeTween = gsap.to(outroFadeState, {
    opacity: 1,
    duration: 0.25,
    ease: 'power2.out',
    onUpdate: syncFaceProgress,
    onComplete: () => {
      outroFadeTween = null;
      syncFaceProgress();
    },
  });

  if (outroReassembleProgress < 0.99 && outroFaceTween === null) {
    const remainingDur = Math.max(
      0.3,
      CONFIG.pixels.outroAssembleDurationSec * (1 - outroReassembleProgress),
    );
    outroFaceTween = gsap.to(outroFaceState, {
      value: 1,
      duration: remainingDur,
      ease: 'sine.inOut',
      onUpdate: () => {
        outroReassembleProgress = outroFaceState.value;
        outro.update(outroReassembleProgress);
        syncFaceProgress();
      },
      onComplete: () => {
        outroFaceTween = null;
        outroReassembleProgress = 1;
        outro.update(1);
        syncFaceProgress();
      },
    });
  }
}

/**
 * D3: Leaving Outro (< 35% visible) fades the portrait pixels IN PLACE (opacity only,
 * zero particle flight/scatter) over 0.4s, then silently resets particles to home while invisible.
 */
function leaveOutroVisuals(): void {
  if (prefersReducedMotion()) return;

  // Freeze faceProgress immediately so NO particles move while fading out.
  outroFaceTween?.kill();
  outroFaceTween = null;
  outroFadeTween?.kill();
  outroFadeTween = null;

  if (outroReassembleProgress <= 0.005 || outroFadeState.opacity <= 0.005) {
    resetOutroFaceSilently();
    syncFaceProgress();
    return;
  }

  outroFadeTween = gsap.to(outroFadeState, {
    opacity: 0,
    duration: CONFIG.outro.fadeOutDurationSec,
    ease: 'power2.out',
    onUpdate: syncFaceProgress,
    onComplete: () => {
      outroFadeTween = null;
      // Now completely invisible: silently reset particles to home state for next arrival.
      resetOutroFaceSilently();
      syncFaceProgress();
    },
  });
}

function setupScrollTriggers(): void {
  heroTrigger?.kill();
  outroFaceTween?.kill();
  outroFadeTween?.kill();
  heroTrigger = null;
  outroFaceTween = null;
  outroFadeTween = null;

  cardDeck.syncViewportMode();

  if (prefersReducedMotion()) {
    document.documentElement.classList.remove('is-hero-pinned');
    heroDissolveProgress = 0;
    outroFaceState.value = 1;
    outroFadeState.opacity = 1;
    outroReassembleProgress = 1;
    hero.update(0);
    outro.update(1);
    syncFaceProgress();
    return;
  }

  document.documentElement.classList.add('is-hero-pinned');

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

  cachedOutroEl = document.getElementById('outro');
  heroDissolveProgress = heroTrigger?.progress ?? 0;
  hero.update(heroDissolveProgress);
  outro.update(outroReassembleProgress);
  syncFaceProgress();
}

function playIntroAssembly(): void {
  introTween?.kill();
  introTween = null;

  outroFaceTween?.kill();
  outroFaceTween = null;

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
    ease: 'sine.inOut',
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

  outro.onArrivalReady(() => {
    enterOutroVisuals();
  });

  outro.onLeaveSection(() => {
    leaveOutroVisuals();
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

  cardDeck.onTrayLandDust((point) => {
    pixelEngine.spawnPixelBurst(point.x, point.y, point.count);
  });

  skillSphere.onEntranceSpark((point) => {
    pixelEngine.spawnSphereSpark(point.x, point.y);
  });

  startSmoothScroll();
  bindAnchorNavigation();
  setupScrollTriggers();
  const handleNativeScroll = (): void => {
    syncFaceClip();
  };
  window.addEventListener('scroll', handleNativeScroll, { passive: true });
  stopClipScrollListener = () => {
    window.removeEventListener('scroll', handleNativeScroll);
  };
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
  document.documentElement.classList.remove('is-hero-pinned');

  introTween?.kill();
  introTween = null;

  outroFaceTween?.kill();
  outroFaceTween = null;

  outroFadeTween?.kill();
  outroFadeTween = null;

  heroTrigger?.kill();
  heroTrigger = null;
  cachedOutroEl = null;

  stopClipScrollListener?.();
  stopClipScrollListener = null;

  removeAnchorListener?.();
  removeAnchorListener = null;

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
