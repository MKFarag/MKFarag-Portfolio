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
import type { DebugOverlayHandle } from './scenes/debugOverlay';
import { evaluateSceneFlag, SCENE_MEDIA_QUERY } from './scenes/sceneFlag';
import type { SceneManager } from './scenes/sceneManager';
import type { SceneDefinition } from './scenes/sceneTypes';
import * as cardDeck from './sections/cardDeck';
import * as contactModal from './sections/contactModal';
import * as hero from './sections/hero';
import * as outro from './sections/outro';
import * as skillSphere from './sections/skillSphere';
import * as testimonials from './sections/testimonials';
import { TESTIMONIALS } from './testimonials';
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

// Scene mode isolated runtime handles (null when flag is off or inactive).
let sceneMatchMedia: gsap.MatchMedia | null = null;
let sceneManager: SceneManager | null = null;
let debugOverlay: DebugOverlayHandle | null = null;
let isLegacyModeActive = false;
let portraitLoaded = false;
let hasStartedLegacyIntro = false;
let lastActiveNavHref: string | null = null;

// Shared portrait state coordinated by main.ts in legacy mode (modules never import each other).
const introState = { value: 0 };
const heroDissolveState = { value: 0 };
const outroReassembleState = { value: 0 };
let heroDissolveProgress = 0;
let outroReassembleProgress = 0;
let isContactModalOpen = false;
let isTestimonialSpotlightOpen = false;
let isDestroyed = false;

function isAnyModalOpen(): boolean {
  return isContactModalOpen || isTestimonialSpotlightOpen;
}

function syncModalScrollLock(): void {
  const anyModalOpen = isAnyModalOpen();
  document.documentElement.classList.toggle('is-modal-open', anyModalOpen);
  sceneManager?.setModalOpen(anyModalOpen);
  if (anyModalOpen) {
    lenis?.stop();
  } else if (isLegacyModeActive) {
    lenis?.start();
  }
}

function syncFaceOffset(): void {
  if (sceneManager !== null) {
    pixelEngine.setFaceOffsetY(0);
    return;
  }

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
  if (sceneManager !== null) return;

  if (prefersReducedMotion()) {
    pixelEngine.setFaceOffsetY(0);
    pixelEngine.setProgress(1);
    hero.setFaceProgress(1);
    outro.setFaceProgress(1);
    return;
  }

  const heroFace = introState.value * (1 - heroDissolveProgress);
  const progress = heroFace >= outroReassembleProgress ? heroFace : outroReassembleProgress;
  syncFaceOffset();
  pixelEngine.setProgress(progress);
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
    brand.setAttribute('aria-label', `${CONTENT.identity.brand} — ${CONTENT.identity.title}`);

    const mark = document.createElement('span');
    mark.className = 'site-brand__mark';

    const logo = document.createElement('img');
    logo.className = 'site-brand__logo';
    logo.src = '/logo-dark.png';
    logo.alt = CONTENT.identity.brand;
    logo.width = 77;
    logo.height = 36;
    logo.decoding = 'async';
    mark.appendChild(logo);

    brand.append(mark);

    const nav = document.createElement('nav');
    nav.className = 'site-nav';
    nav.setAttribute('aria-label', CONTENT.nav.ariaLabel);

    for (const item of CONTENT.nav.links) {
      if (item.href === '#testimonials' && TESTIMONIALS.length === 0) continue;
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
  if (lenis !== null || prefersReducedMotion() || sceneManager !== null) return;

  lenis = new Lenis({
    duration: CONFIG.scroll.lenisDuration,
    wheelMultiplier: CONFIG.scroll.lenisWheelMultiplier,
    touchMultiplier: CONFIG.scroll.lenisTouchMultiplier,
    smoothWheel: true,
  });

  lenis.on('scroll', () => {
    ScrollTrigger.update();
    syncFaceOffset();
    if (isLegacyModeActive) {
      syncLegacyNavActive();
    }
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

function killLegacyScrollTriggers(): void {
  heroTrigger?.animation?.kill();
  outroTrigger?.animation?.kill();
  heroTrigger?.kill();
  outroTrigger?.kill();
  heroTrigger = null;
  outroTrigger = null;
  document.documentElement.classList.remove('is-hero-pinned');
}

function setupScrollTriggers(): void {
  killLegacyScrollTriggers();

  if (sceneManager !== null) return;

  cardDeck.syncViewportMode();

  if (prefersReducedMotion()) {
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

  if (sceneManager !== null) return;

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

function clearLegacyNavActive(): void {
  lastActiveNavHref = null;
  const header = document.getElementById('site-header');
  if (!header) return;
  for (const link of header.querySelectorAll<HTMLAnchorElement>('.site-nav__link[aria-current="page"]')) {
    link.removeAttribute('aria-current');
  }
}

function syncLegacyNavActive(): void {
  if (!isLegacyModeActive || sceneManager !== null) return;

  const header = document.getElementById('site-header');
  if (!header) return;

  const navLinks = header.querySelectorAll<HTMLAnchorElement>('.site-nav__link[href^="#"]');
  let activeHref: string | null = null;

  const outroEl = document.getElementById('outro');
  const atDocumentBottom =
    window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;

  if (atDocumentBottom && outroEl && outroEl.offsetHeight > 0) {
    activeHref = '#outro';
  } else {
    const headerHeight = header.offsetHeight || 72;
    const probeY = Math.max(headerHeight + 24, window.innerHeight * 0.38);
    const candidates: Array<{ readonly href: string | null; readonly el: HTMLElement }> = [];

    const heroEl = document.getElementById('hero');
    if (heroEl && heroEl.offsetHeight > 0) {
      candidates.push({ href: null, el: heroEl });
    }

    for (const link of navLinks) {
      const href = link.getAttribute('href');
      if (!href || href === '#') continue;
      const targetEl = document.querySelector<HTMLElement>(href);
      if (targetEl && targetEl.offsetHeight > 0) {
        candidates.push({ href, el: targetEl });
      }
    }

    for (const item of candidates) {
      if (item.el.getBoundingClientRect().top <= probeY) {
        activeHref = item.href;
      }
    }
  }

  if (activeHref === lastActiveNavHref) return;
  lastActiveNavHref = activeHref;

  for (const link of navLinks) {
    if (activeHref !== null && link.getAttribute('href') === activeHref) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

function bindAnchorNavigation(): void {
  if (removeAnchorListener !== null) return;

  const handleClick = (event: MouseEvent): void => {
    if (sceneManager !== null) return;

    const target = event.target as HTMLElement | null;
    const anchor = target?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!anchor) return;

    const hash = anchor.getAttribute('href');
    if (!hash || hash === '#') return;

    const destination = document.querySelector<HTMLElement>(hash);
    if (!destination) return;

    event.preventDefault();
    scrollToAnchor(destination);
    if (event.detail > 0) {
      anchor.blur();
    }
  };

  document.addEventListener('click', handleClick);
  removeAnchorListener = () => {
    document.removeEventListener('click', handleClick);
  };
}

function unbindAnchorNavigation(): void {
  removeAnchorListener?.();
  removeAnchorListener = null;
}

function mountLegacyMode(isRuntimeSwitch = false): () => void {
  isLegacyModeActive = true;
  pixelEngine.setSceneMode(false);
  startSmoothScroll();
  bindAnchorNavigation();

  const handleFaceOffsetScroll = (): void => {
    syncFaceOffset();
    syncLegacyNavActive();
  };
  window.addEventListener('scroll', handleFaceOffsetScroll, { passive: true });
  removeFaceOffsetScrollListener = () => {
    window.removeEventListener('scroll', handleFaceOffsetScroll);
  };

  setupScrollTriggers();
  ScrollTrigger.sort();
  ScrollTrigger.refresh();
  clearLegacyNavActive();
  syncLegacyNavActive();

  if (isRuntimeSwitch) {
    introState.value = 1;
    syncFaceProgress();
    if (prefersReducedMotion()) {
      hero.completeSpeechImmediately();
      outro.completeSpeechImmediately();
    }
  } else if (portraitLoaded && !hasStartedLegacyIntro && !isDestroyed) {
    hasStartedLegacyIntro = true;
    playIntroAssembly();
    hero.startSpeech();
  }

  return () => {
    isLegacyModeActive = false;
    clearLegacyNavActive();
    introTween?.kill();
    introTween = null;
    killLegacyScrollTriggers();
    unbindAnchorNavigation();
    removeFaceOffsetScrollListener?.();
    removeFaceOffsetScrollListener = null;
    stopSmoothScroll();
  };
}

function collectScenes(): SceneDefinition[] {
  const ordered: SceneDefinition[] = [];
  const heroDef = hero.getSceneDefinition();
  const projectsDef = cardDeck.getSceneDefinition();
  const skillsDef = skillSphere.getSceneDefinition();
  const peopleDef = testimonials.getSceneDefinition();
  const outroDef = outro.getSceneDefinition();

  if (heroDef) ordered.push(heroDef);
  if (projectsDef) ordered.push(projectsDef);
  if (skillsDef) ordered.push(skillsDef);
  if (peopleDef) ordered.push(peopleDef);
  if (outroDef) ordered.push(outroDef);
  return ordered;
}

function mountSceneMode(
  createManager: (opts: {
    scenes: readonly SceneDefinition[];
    isModalOpen: () => boolean;
  }) => SceneManager,
): () => void {
  isLegacyModeActive = false;
  introTween?.kill();
  introTween = null;
  killLegacyScrollTriggers();
  unbindAnchorNavigation();
  removeFaceOffsetScrollListener?.();
  removeFaceOffsetScrollListener = null;
  stopSmoothScroll();

  pixelEngine.setSceneMode(true);
  pixelEngine.setFaceOffsetY(0);

  const scenes = collectScenes();
  sceneManager = createManager({
    scenes,
    isModalOpen: isAnyModalOpen,
  });

  return () => {
    sceneManager?.destroy();
    sceneManager = null;
    pixelEngine.setSceneMode(false);
  };
}

function init(): void {
  isDestroyed = false;
  // Keep GSAP ticker locked to wall-clock time in both legacy and scene modes (accurate timed transitions).
  gsap.ticker.lagSmoothing(CONFIG.scroll.tickerLagSmoothing);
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

  const initialFlag = evaluateSceneFlag();
  let hasMountedOnce = false;
  let sceneModeBooting = initialFlag.active;

  if (initialFlag.flagEnabled) {
    // Apply root class immediately if eligible on load so there is zero FOUC while the lazy sceneManager chunk loads.
    if (initialFlag.active) {
      document.documentElement.classList.add('scenes');
    }

    void import('./scenes/sceneManager')
      .then((mod) => {
        sceneModeBooting = false;
        if (isDestroyed) return;

        // Use gsap.matchMedia so crossing breakpoints or toggling reduced motion tears down one mode and builds the other cleanly.
        sceneMatchMedia = gsap.matchMedia();
        sceneMatchMedia.add(
          {
            isSceneEligible: SCENE_MEDIA_QUERY,
            always: '(min-width: 0px)',
          },
          (context) => {
            const runtimeSwitch = hasMountedOnce;
            hasMountedOnce = true;
            if (context.conditions?.isSceneEligible) {
              return mountSceneMode(mod.createSceneManager);
            }
            document.documentElement.classList.remove('scenes');
            return mountLegacyMode(runtimeSwitch);
          },
        );
      })
      .catch((error: unknown) => {
        console.error('Failed to load sceneManager; falling back to scroll mode.', error);
        sceneModeBooting = false;
        if (isDestroyed) return;
        document.documentElement.classList.remove('scenes');
        mountLegacyMode(false);
        if (!hasStartedLegacyIntro) {
          hasStartedLegacyIntro = true;
          if (portraitLoaded) {
            playIntroAssembly();
          }
          hero.startSpeech();
        }
      });
  } else {
    mountLegacyMode(false);
  }

  if (initialFlag.debugEnabled) {
    void import('./scenes/debugOverlay').then((mod) => {
      if (isDestroyed) return;
      debugOverlay = mod.mountDebugOverlay({
        getFlag: evaluateSceneFlag,
        getSnapshot: () => sceneManager?.getSnapshot() ?? null,
      });
    });
  }

  void sampleAndApplyPortrait(window.innerWidth, window.innerHeight).then((loaded) => {
    if (isDestroyed) return;
    if (!loaded) {
      // Ensure Hero text still appears even if portrait.png fails to load transiently.
      const fallbackX = Math.round(window.innerWidth * 0.62);
      const fallbackY = Math.round(window.innerHeight * 0.56);
      hero.setSpeechOrigin(fallbackX, fallbackY);
      outro.setSpeechOrigin(fallbackX, fallbackY);
      if (isLegacyModeActive && !hasStartedLegacyIntro && sceneManager === null && !sceneModeBooting) {
        hasStartedLegacyIntro = true;
        hero.startSpeech();
      }
      return;
    }
    portraitLoaded = true;
    if (isLegacyModeActive && !hasStartedLegacyIntro && sceneManager === null && !sceneModeBooting) {
      hasStartedLegacyIntro = true;
      playIntroAssembly();
      hero.startSpeech();
    }
  });

  stopResizeListener = onDebouncedResize((width, height) => {
    pixelEngine.resize(width, height);
    sceneManager?.handleResize();
    cardDeck.syncViewportMode();
    skillSphere.syncViewportMode();
    testimonials.syncViewportMode();
    void sampleAndApplyPortrait(width, height).then(() => {
      if (!isDestroyed && sceneManager === null) {
        syncFaceProgress();
        ScrollTrigger.refresh();
        syncLegacyNavActive();
      }
    });
  });

  stopReducedMotionListener = onReducedMotionChange((reduced) => {
    pixelEngine.setReducedMotion(reduced);
    hero.setReducedMotion(reduced);
    outro.setReducedMotion(reduced);
    skillSphere.syncViewportMode();
    testimonials.syncViewportMode();
    if (sceneManager !== null) return;

    if (reduced) {
      stopSmoothScroll();
    } else if (isLegacyModeActive) {
      startSmoothScroll();
    }
    setupScrollTriggers();
    ScrollTrigger.sort();
    ScrollTrigger.refresh();
  });
}

function destroy(): void {
  isDestroyed = true;
  document.documentElement.classList.remove('is-hero-pinned', 'is-modal-open', 'scenes');

  debugOverlay?.destroy();
  debugOverlay = null;

  sceneMatchMedia?.revert();
  sceneMatchMedia = null;

  sceneManager?.destroy();
  sceneManager = null;

  introTween?.kill();
  introTween = null;

  killLegacyScrollTriggers();
  unbindAnchorNavigation();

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

  isLegacyModeActive = false;
  lastActiveNavHref = null;
  portraitLoaded = false;
  hasStartedLegacyIntro = false;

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
