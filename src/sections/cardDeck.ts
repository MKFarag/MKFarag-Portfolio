import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import {
  getPopulatedCategories,
  PROJECTS,
  type Project,
  type ProjectCategoryId,
} from '../projects';
import type { Projects3DHandle } from './projectsScene3d';

gsap.registerPlugin(ScrollTrigger);

export interface CardScatterRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PixelPointBurst {
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

type CardLayer = 'box' | 'overlay' | 'static';
type MobileDeckState = 'closed' | 'opening' | 'open' | 'closing';
type MobileCategoryFilter = 'all' | ProjectCategoryId;

interface MobileCardRecord {
  readonly el: HTMLElement;
  readonly frontEl: HTMLElement;
  readonly backEl: HTMLElement;
  readonly prevBtn: HTMLButtonElement;
  readonly nextBtn: HTMLButtonElement;
  readonly closeBtn: HTMLButtonElement;
  readonly project: Project;
  readonly index: number;
  readonly boxTiltDeg: number;
  layer: CardLayer;
  scatteredOnCurrentOpen: boolean;
  lastScatterAtMs: number;
}

interface MobileBoxMetrics {
  readonly camX: number;
  readonly camY: number;
  readonly boxBaseY: number;
  readonly boxDepth: number;
  readonly stackFrontZ: number;
  readonly stackStepZ: number;
  readonly restY: number;
  readonly liftClearY: number;
  readonly cardScale: number;
}

const BOX_TILTS_DEG = [-1.4, 1.2, -0.9, 1.4, -1.1, 1.0, -0.8] as const;
const DEG_TO_RAD = Math.PI / 180;

let sectionEl: HTMLElement | null = null;
let mm: gsap.MatchMedia | null = null;
let scatterCallback: ((rect: CardScatterRect) => void) | null = null;
let trayLandDustCallback: ((burst: PixelPointBurst) => void) | null = null;
let activeResizeSync: (() => void) | null = null;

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

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
}

function createMoreOnGithubLink(): HTMLDivElement {
  const copy = CONTENT.projectsSection;
  const wrap = document.createElement('div');
  wrap.className = 'projects__more';

  const link = document.createElement('a');
  link.className = 'projects__more-link';
  link.href = copy.moreOnGithubHref;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = copy.moreOnGithubLabel;

  wrap.appendChild(link);
  return wrap;
}

function createLiveRegion(): {
  el: HTMLDivElement;
  announce: (message: string) => void;
  cleanup: () => void;
} {
  const el = document.createElement('div');
  el.className = 'sr-only';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');

  let timer: number | null = null;

  const announce = (message: string): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    el.textContent = '';
    timer = window.setTimeout(() => {
      timer = null;
      el.textContent = message;
    }, 24);
  };

  const cleanup = (): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };

  return { el, announce, cleanup };
}

/**
 * Visually hidden semantic directory of every category, project title, description, and link.
 * Ensures screen readers and search engines always see all project text in DOM without
 * adding duplicate Tab stops alongside interactive controls.
 */
function createSrOnlyProjectsCatalog(): HTMLDivElement {
  const copy = CONTENT.projectsSection;
  const catalog = document.createElement('div');
  catalog.className = 'sr-only projects__seo-index';
  catalog.setAttribute('aria-label', copy.catalogAriaLabel);

  for (const group of getPopulatedCategories()) {
    const groupWrap = document.createElement('div');

    const catHeading = document.createElement('h3');
    catHeading.textContent = group.category.label;
    groupWrap.appendChild(catHeading);

    const list = document.createElement('ul');
    for (const project of group.projects) {
      const li = document.createElement('li');

      const title = document.createElement('h4');
      title.textContent = project.title;

      const description = document.createElement('p');
      description.textContent = project.description;

      li.append(title, description);

      if (project.links.live) {
        const liveA = document.createElement('a');
        liveA.href = project.links.live;
        liveA.target = '_blank';
        liveA.rel = 'noopener noreferrer';
        liveA.tabIndex = -1;
        liveA.textContent = `${project.title} — ${copy.desktopLiveLabel}`;
        li.appendChild(liveA);
      }

      if (project.links.repo) {
        const repoA = document.createElement('a');
        repoA.href = project.links.repo;
        repoA.target = '_blank';
        repoA.rel = 'noopener noreferrer';
        repoA.tabIndex = -1;
        repoA.textContent = `${project.title} — ${copy.desktopGithubLabel}`;
        li.appendChild(repoA);
      }

      list.appendChild(li);
    }

    groupWrap.appendChild(list);
    catalog.appendChild(groupWrap);
  }

  return catalog;
}

/**
 * Shared 5-wall CSS 3D open-top box skeleton used by mobile (< 768px).
 */
function createOpenTopBoxShell(frontLabelText: string, labelClassName: string): HTMLElement {
  const box3dEl = document.createElement('div');
  box3dEl.className = 'box3d';

  const backWall = document.createElement('div');
  backWall.className = 'box3d__face box3d__face--back';
  backWall.setAttribute('aria-hidden', 'true');

  const bottomWall = document.createElement('div');
  bottomWall.className = 'box3d__face box3d__face--bottom';
  bottomWall.setAttribute('aria-hidden', 'true');

  const leftWall = document.createElement('div');
  leftWall.className = 'box3d__face box3d__face--left';
  leftWall.setAttribute('aria-hidden', 'true');

  const rightWall = document.createElement('div');
  rightWall.className = 'box3d__face box3d__face--right';
  rightWall.setAttribute('aria-hidden', 'true');

  const frontWall = document.createElement('div');
  frontWall.className = 'box3d__face box3d__face--front';
  frontWall.setAttribute('aria-hidden', 'true');

  const handleSlot = document.createElement('div');
  handleSlot.className = 'box3d__handle';

  const boxLabel = document.createElement('span');
  boxLabel.className = labelClassName;
  boxLabel.textContent = frontLabelText;

  frontWall.append(handleSlot, boxLabel);
  box3dEl.append(backWall, bottomWall, leftWall, rightWall, frontWall);
  return box3dEl;
}

/**
 * Renders card link buttons ONLY when links.live or links.repo exist ("Live ↗" first, then "GitHub →").
 */
function createProjectCardLinksFooter(project: Project): HTMLElement | null {
  const copy = CONTENT.projectsSection;
  const hasLive = Boolean(project.links.live);
  const hasRepo = Boolean(project.links.repo);
  if (!hasLive && !hasRepo) return null;

  const footer = document.createElement('div');
  footer.className = 'project-card__footer';

  const linksWrap = document.createElement('div');
  linksWrap.className = 'project-card__links';

  if (project.links.live) {
    const liveLink = document.createElement('a');
    liveLink.className = 'shelf-card-btn shelf-card-btn--live';
    liveLink.href = project.links.live;
    liveLink.target = '_blank';
    liveLink.rel = 'noopener noreferrer';
    liveLink.textContent = copy.desktopLiveLabel;
    linksWrap.appendChild(liveLink);
  }

  if (project.links.repo) {
    const repoLink = document.createElement('a');
    repoLink.className = 'shelf-card-btn shelf-card-btn--repo';
    repoLink.href = project.links.repo;
    repoLink.target = '_blank';
    repoLink.rel = 'noopener noreferrer';
    repoLink.textContent = copy.desktopGithubLabel;
    linksWrap.appendChild(repoLink);
  }

  footer.appendChild(linksWrap);
  return footer;
}

function projectFrom3dBox(
  boxBaseY: number,
  boxScale: number,
  camXDeg: number,
  camYDeg: number,
  localX: number,
  localY: number,
  localZ: number,
): { x: number; y: number; z: number } {
  const rx = camXDeg * DEG_TO_RAD;
  const ry = camYDeg * DEG_TO_RAD;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);

  const x1 = localX * cy + localZ * sy;
  const y1 = localY;
  const z1 = -localX * sy + localZ * cy;

  const x2 = x1;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;

  return {
    x: x2 * boxScale,
    y: boxBaseY + y2 * boxScale,
    z: z2 * boxScale,
  };
}

// ============================================================================
// 1. DESKTOP (>= 768px): LAZY-LOADED THREE.JS 3D HORIZONTAL CAROUSEL SCENE
// ============================================================================

function mountDesktop3DScene(): () => void {
  if (!sectionEl) return () => undefined;

  const root = sectionEl;
  const copy = CONTENT.projectsSection;
  const cfg = CONFIG.cardDeck.scene3d;
  const populated = getPopulatedCategories();
  const liveRegion = createLiveRegion();

  let isCleanedUp = false;
  let loadStarted = false;
  let sceneHandle: Projects3DHandle | null = null;
  let fallbackCleanup: (() => void) | null = null;
  let revealProgress = 0;
  let exitProgress = 0;

  const stageEl = document.createElement('div');
  stageEl.className = 'projects-3d-stage';

  // Header + dynamic hint positioned over top-left of the full-viewport stage (animated independently like Testimonials)
  const header = document.createElement('div');
  header.className = 'projects__header projects__header--3d';

  const heading = document.createElement('h2');
  heading.id = 'projects-heading';
  heading.className = 'section-heading';
  heading.textContent = copy.heading;

  const hintEl = document.createElement('p');
  hintEl.className = 'projects__hint';
  hintEl.textContent = copy.shelfHint;

  header.append(heading, hintEl);

  const footerContainer = document.createElement('div');
  footerContainer.className = 'container projects__container projects__container--3d-footer';

  const moreLink = createMoreOnGithubLink();
  const seoCatalog = createSrOnlyProjectsCatalog();
  footerContainer.append(moreLink, liveRegion.el, seoCatalog);

  root.classList.remove('projects--static', 'projects--mobile');
  root.classList.add('projects--3d');
  root.replaceChildren(header, stageEl, footerContainer);

  function applyVisibilityAndTransition(): void {
    const p = clamp(revealProgress, 0, 1);
    const ex = clamp(exitProgress, 0, 1);
    const exitEased = ex * ex * (3 - 2 * ex);
    const exitAlpha = 1 - exitEased;
    const exitDriftY = -exitEased * cfg.exitDriftYPx;

    root.dataset.buildProgress = p.toFixed(3);
    root.dataset.exitProgress = ex.toFixed(3);

    if (p <= 0.001 || exitAlpha <= 0.005) {
      const hiddenY = p <= 0.001 ? cfg.revealHeaderOffsetYPx : exitDriftY;
      header.style.visibility = 'hidden';
      header.style.opacity = '0';
      header.style.transform = `translate3d(0px, ${hiddenY.toFixed(2)}px, 0px)`;

      stageEl.style.visibility = 'hidden';
      stageEl.style.opacity = '0';
      stageEl.style.filter = 'none';
      stageEl.style.pointerEvents = 'none';

      footerContainer.style.visibility = 'hidden';
      footerContainer.style.opacity = '0';
      footerContainer.style.pointerEvents = 'none';

      sceneHandle?.setRevealProgress(p);
      return;
    }

    // Heading pops in first as the section top enters the viewport
    const headingRaw = clamp(p / 0.42, 0, 1);
    const headingP = headingRaw * headingRaw * (3 - 2 * headingRaw);
    const headingY = (1 - headingP) * cfg.revealHeaderOffsetYPx + exitDriftY;
    const headingOp = headingP * exitAlpha;

    header.style.visibility = 'visible';
    header.style.opacity = headingOp.toFixed(3);
    header.style.transform =
      headingP >= 0.998 && Math.abs(exitDriftY) < 0.05
        ? 'none'
        : `translate3d(0px, ${headingY.toFixed(2)}px, 0px)`;

    // 3D boxes sit in the lower half of the stage: smoothstep enter/exit makes the fade unmistakable
    const stageRaw = clamp(
      (p - cfg.revealStageStartFrac) / Math.max(0.1, 1 - cfg.revealStageStartFrac),
      0,
      1,
    );
    const stageP = stageRaw * stageRaw * (3 - 2 * stageRaw);
    const stageVisible = stageP > 0.002 && exitAlpha > 0.005;
    const stageRiseY = (1 - stageP) * cfg.revealStageRisePx + exitDriftY;
    const enterScale = lerp(cfg.revealStartScale, 1, stageP);
    const exitScale = lerp(1, cfg.revealStartScale, exitEased);
    const stageScale = enterScale * exitScale;
    const stageOp = stageP * exitAlpha;
    const blurPx = Math.max(1 - stageP, exitEased) * cfg.revealStartBlurPx;

    if (!stageVisible) {
      stageEl.style.visibility = 'hidden';
      stageEl.style.opacity = '0';
      stageEl.style.filter = 'none';
      stageEl.style.pointerEvents = 'none';
    } else {
      stageEl.style.visibility = 'visible';
      stageEl.style.opacity = stageOp.toFixed(3);
      stageEl.style.transform =
        stageP >= 0.998 && exitEased <= 0.002
          ? 'none'
          : `translate3d(0px, ${stageRiseY.toFixed(2)}px, 0px) scale(${stageScale.toFixed(4)})`;
      stageEl.style.filter = blurPx > 0.08 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
      stageEl.style.pointerEvents = stageRaw >= 0.35 && exitAlpha >= 0.35 ? 'auto' : 'none';
    }

    footerContainer.style.visibility = stageVisible ? 'visible' : 'hidden';
    footerContainer.style.opacity = stageVisible ? stageOp.toFixed(3) : '0';
    footerContainer.style.transform =
      Math.abs(exitDriftY) < 0.05 ? 'none' : `translate3d(0px, ${exitDriftY.toFixed(2)}px, 0px)`;
    footerContainer.style.pointerEvents = stageRaw >= 0.35 && exitAlpha >= 0.35 ? 'auto' : 'none';

    sceneHandle?.setRevealProgress(stageRaw);
  }

  function switchToStaticFallback(): void {
    if (isCleanedUp) return;
    sceneHandle?.destroy();
    sceneHandle = null;
    revealTrigger.kill();
    exitTrigger.kill();
    lazyObserver.disconnect();
    window.removeEventListener('scroll', handleLazyScrollArm);
    liveRegion.cleanup();
    fallbackCleanup = mountReducedStaticGrid();
  }

  // Scrubbed reversible ScrollTrigger for build-in (unpainted before entry, matches Testimonials feel)
  const revealTrigger = ScrollTrigger.create({
    trigger: root,
    start: cfg.revealStart,
    end: cfg.revealEnd,
    scrub: cfg.revealScrub,
    refreshPriority: 0,
    onUpdate: (self) => {
      revealProgress = clamp(self.progress, 0, 1);
      applyVisibilityAndTransition();
    },
    onRefresh: (self) => {
      revealProgress = clamp(self.progress, 0, 1);
      applyVisibilityAndTransition();
    },
  });

  // Scrubbed reversible ScrollTrigger for fade-out when scrolling down into Skills
  const exitTrigger = ScrollTrigger.create({
    trigger: root,
    start: cfg.exitStart,
    end: cfg.exitEnd,
    scrub: cfg.exitScrub,
    refreshPriority: -1,
    onUpdate: (self) => {
      exitProgress = clamp(self.progress, 0, 1);
      applyVisibilityAndTransition();
    },
    onRefresh: (self) => {
      exitProgress = clamp(self.progress, 0, 1);
      applyVisibilityAndTransition();
    },
  });

  revealProgress = clamp(revealTrigger.progress, 0, 1);
  exitProgress = clamp(exitTrigger.progress, 0, 1);
  applyVisibilityAndTransition();

  // Dynamically import Three.js scene ONLY when within ~1.5 viewports
  const loadScene = (): void => {
    if (loadStarted || isCleanedUp) return;
    loadStarted = true;
    lazyObserver.disconnect();

    void import('./projectsScene3d')
      .then((mod) => {
        if (isCleanedUp) return;
        const handle = mod.mountProjects3DScene(stageEl, populated, {
          announce: liveRegion.announce,
          onHintChange: (text) => {
            hintEl.textContent = text;
          },
          onTrayLandDust: (point) => {
            trayLandDustCallback?.(point);
          },
          onWebGLFallback: () => {
            switchToStaticFallback();
          },
        });
        if (!handle) return;
        sceneHandle = handle;
        applyVisibilityAndTransition();
        activeResizeSync = () => {
          sceneHandle?.resize();
        };
      })
      .catch(() => {
        switchToStaticFallback();
      });
  };

  const marginPx = Math.round(window.innerHeight * cfg.lazyLoadMarginViewports);
  const lazyObserver = new IntersectionObserver(
    (entries) => {
      if (entries[0]?.isIntersecting) {
        loadScene();
      }
    },
    { rootMargin: `${marginPx}px 0px ${marginPx}px 0px`, threshold: 0 },
  );

  let lazyArmed = false;
  const armLazyObserver = (): void => {
    if (lazyArmed || isCleanedUp || loadStarted) return;
    lazyArmed = true;
    window.removeEventListener('scroll', handleLazyScrollArm);
    lazyObserver.observe(root);
    const rect = root.getBoundingClientRect();
    if (rect.top <= window.innerHeight * (1 + cfg.lazyLoadMarginViewports)) {
      loadScene();
    }
  };

  const handleLazyScrollArm = (): void => {
    if (window.scrollY >= 24) {
      armLazyObserver();
    }
  };

  // Keep Three.js strictly lazy on initial above-the-fold load at scrollY = 0;
  // arm immediately if already scrolled/deep-linked or as soon as scrolling begins.
  const initialRect = root.getBoundingClientRect();
  if (window.scrollY >= 24 || initialRect.top < window.innerHeight) {
    armLazyObserver();
  } else {
    window.addEventListener('scroll', handleLazyScrollArm, { passive: true });
  }

  activeResizeSync = () => {
    sceneHandle?.resize();
  };

  return () => {
    isCleanedUp = true;
    activeResizeSync = null;
    window.removeEventListener('scroll', handleLazyScrollArm);
    lazyObserver.disconnect();
    revealTrigger.kill();
    exitTrigger.kill();
    liveRegion.cleanup();
    sceneHandle?.destroy();
    sceneHandle = null;
    fallbackCleanup?.();
    fallbackCleanup = null;
    delete root.dataset.buildProgress;
    delete root.dataset.exitProgress;
    root.classList.remove('projects--3d');
    root.replaceChildren();
  };
}

// ============================================================================
// 2. MOBILE (< 768px): FROZEN SINGLE 3D BOX + STICKY CATEGORY CHIPS ROW
// ============================================================================

function mountMobileSingleDeck(): () => void {
  if (!sectionEl) return () => undefined;

  const root = sectionEl;
  const copy = CONTENT.projectsSection;
  const cd = CONFIG.cardDeck;
  const populated = getPopulatedCategories();
  const liveRegion = createLiveRegion();

  let state: MobileDeckState = 'closed';
  let activeIndex: number | null = null;
  let pendingIndex: number | null = null;
  let activeTween: gsap.core.Tween | null = null;
  let swapTimeline: gsap.core.Timeline | null = null;
  const animDriver = { t: 0 };
  const swapDriver = { offsetY: 0, opacity: 1 };

  let activeCategory: MobileCategoryFilter = 'all';
  let filteredProjects: readonly Project[] = PROJECTS;

  let openedScrollY = 0;
  let autoCloseIgnoreUntilMs = 0;
  let postOpenGraceTimer: number | null = null;
  let lastOpenedTrigger: HTMLElement | null = null;
  let userHasInteracted = false;
  let autoDemoTriggered = false;
  let autoDemoTimer: number | null = null;
  let lastScrollEventAtMs = performance.now();
  let lastIntersectionRatio = 0;
  let isTabHidden = document.hidden;
  let isNearViewport = true;

  let cardRecords: MobileCardRecord[] = [];
  let projectButtons: HTMLButtonElement[] = [];
  const categoryChipButtons: { id: MobileCategoryFilter; label: string; btn: HTMLButtonElement }[] =
    [];

  function getMobileBoxMetrics(): MobileBoxMetrics {
    const isShortLandscape = window.innerHeight <= 460;

    if (isShortLandscape) {
      return {
        camX: cd.boxRotateXDegMobile,
        camY: cd.boxRotateYDegMobile,
        boxBaseY: 32,
        boxDepth: 152,
        stackFrontZ: 54,
        stackStepZ: 21,
        restY: -22,
        liftClearY: -162,
        cardScale: 0.56,
      };
    }

    return {
      camX: cd.boxRotateXDegMobile,
      camY: cd.boxRotateYDegMobile,
      boxBaseY: cd.boxBaseYMobile,
      boxDepth: cd.boxDepthPxMobile,
      stackFrontZ: cd.cardStackFrontZMobile,
      stackStepZ: cd.cardStackStepZMobile,
      restY: cd.boxCardRestYMobile,
      liftClearY: cd.boxCardLiftClearYMobile,
      cardScale: cd.boxCardScaleMobile,
    };
  }

  function syncMobilePauseState(): void {
    const paused = isTabHidden || !isNearViewport;
    if (paused) {
      activeTween?.pause();
      swapTimeline?.pause();
    } else {
      activeTween?.resume();
      swapTimeline?.resume();
    }
  }

  function cancelAutoDemoTimer(): void {
    if (autoDemoTimer !== null) {
      window.clearTimeout(autoDemoTimer);
      autoDemoTimer = null;
    }
  }

  function cancelPostOpenGraceTimer(): void {
    if (postOpenGraceTimer !== null) {
      window.clearTimeout(postOpenGraceTimer);
      postOpenGraceTimer = null;
    }
  }

  function getLiveVisibilityRatio(): number {
    const rect = root.getBoundingClientRect();
    if (rect.height <= 0) return 0;
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(window.innerHeight, rect.bottom);
    const visibleHeight = Math.max(0, visibleBottom - visibleTop);
    return visibleHeight / rect.height;
  }

  function killActiveTween(): void {
    activeTween?.kill();
    activeTween = null;
  }

  function killSwapTimeline(): void {
    swapTimeline?.kill();
    swapTimeline = null;
  }

  const container = document.createElement('div');
  container.className = 'container projects__container';

  const header = document.createElement('div');
  header.className = 'projects__header';

  const heading = document.createElement('h2');
  heading.id = 'projects-heading';
  heading.className = 'section-heading';
  heading.textContent = copy.heading;

  const hint = document.createElement('p');
  hint.className = 'projects__hint';
  hint.textContent = copy.hint;

  header.append(heading, hint);

  // Horizontally scrollable sticky-friendly category chip bar above the single 3D box.
  const catBarEl = document.createElement('div');
  catBarEl.className = 'mobile-cat-bar';
  catBarEl.setAttribute('role', 'group');
  catBarEl.setAttribute('aria-label', copy.categoryFilterAriaLabel);

  const chipSpecs: { id: MobileCategoryFilter; label: string }[] = [
    { id: 'all', label: copy.allCategoryLabel },
    ...populated.map((g) => ({ id: g.category.id, label: g.category.label })),
  ];

  for (const spec of chipSpecs) {
    const chipBtn = document.createElement('button');
    chipBtn.type = 'button';
    chipBtn.className =
      spec.id === 'all' ? 'mobile-cat-chip mobile-cat-chip--active' : 'mobile-cat-chip';
    chipBtn.dataset.categoryFilter = spec.id;
    chipBtn.setAttribute('aria-pressed', spec.id === 'all' ? 'true' : 'false');
    chipBtn.textContent = spec.label;
    chipBtn.addEventListener('click', () => {
      switchMobileCategory(spec.id, spec.label);
    });
    categoryChipButtons.push({ id: spec.id, label: spec.label, btn: chipBtn });
    catBarEl.appendChild(chipBtn);
  }

  const stageEl = document.createElement('div');
  stageEl.className = 'deck-stage';
  stageEl.style.setProperty('--deck-perspective', `${cd.cardPerspectivePx}px`);

  const boxLayerEl = document.createElement('div');
  boxLayerEl.className = 'deck-layer deck-layer--box';

  const box3dEl = createOpenTopBoxShell(copy.boxLabel, 'deck-box__label');
  boxLayerEl.appendChild(box3dEl);

  const overlayLayerEl = document.createElement('div');
  overlayLayerEl.className = 'deck-layer deck-layer--overlay';

  stageEl.append(boxLayerEl, overlayLayerEl);

  const buttonsRowEl = document.createElement('div');
  buttonsRowEl.className = 'deck-buttons';
  buttonsRowEl.setAttribute('role', 'group');
  buttonsRowEl.setAttribute('aria-label', copy.buttonsAriaLabel);

  function moveCardToLayer(record: MobileCardRecord, target: CardLayer): void {
    if (record.layer === target) return;
    const host = target === 'box' ? box3dEl : overlayLayerEl;
    host.appendChild(record.el);
    record.layer = target;
  }

  function triggerScatter(record: MobileCardRecord): void {
    if (!scatterCallback || record.scatteredOnCurrentOpen) return;

    const now = performance.now();
    if (now - record.lastScatterAtMs < cd.edgeScatterCooldownMs) return;
    record.lastScatterAtMs = now;
    record.scatteredOnCurrentOpen = true;

    const rect = record.el.getBoundingClientRect();
    scatterCallback({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    });
  }

  function syncButtonAndDialogA11y(): void {
    const displayActive =
      state === 'opening' || state === 'open'
        ? activeIndex
        : state === 'closing'
          ? pendingIndex
          : null;

    for (let i = 0; i < projectButtons.length; i++) {
      const btn = projectButtons[i];
      if (!btn) continue;
      const isSelected = displayActive === i;
      btn.classList.toggle('deck-btn--active', isSelected);
      btn.setAttribute('aria-expanded', isSelected ? 'true' : 'false');
      if (isSelected) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    for (let i = 0; i < cardRecords.length; i++) {
      const record = cardRecords[i];
      if (!record) continue;
      const isCardOpen = state === 'open' && activeIndex === i;

      if (isCardOpen) {
        record.el.setAttribute('role', 'dialog');
        record.el.setAttribute('aria-label', record.project.title);
      } else {
        record.el.removeAttribute('role');
        record.el.removeAttribute('aria-label');
      }

      record.prevBtn.disabled = !isCardOpen || i === 0;
      record.nextBtn.disabled = !isCardOpen || i === cardRecords.length - 1;
      record.closeBtn.disabled = !isCardOpen;
      record.prevBtn.tabIndex = isCardOpen && i > 0 ? 0 : -1;
      record.nextBtn.tabIndex = isCardOpen && i < cardRecords.length - 1 ? 0 : -1;
      record.closeBtn.tabIndex = isCardOpen ? 0 : -1;
    }
  }

  function renderDeckFrame(): void {
    const m = getMobileBoxMetrics();
    const total = cardRecords.length;

    stageEl.style.setProperty('--box-d', `${m.boxDepth}px`);
    stageEl.style.setProperty('--deck-box-scale', String(m.cardScale));

    const t = activeIndex !== null ? clamp(animDriver.t, 0, 1) : 0;

    const overlayU =
      t <= cd.liftPhaseEnd ? 0 : easeInOutCubic((t - cd.liftPhaseEnd) / (1 - cd.liftPhaseEnd));
    const boxScale = lerp(1, cd.boxOpenScale, overlayU);
    const boxDim = lerp(1, cd.boxOpenDimOpacity, overlayU);

    box3dEl.style.transform = `translate3d(0px, ${m.boxBaseY}px, 0px) rotateX(${m.camX.toFixed(2)}deg) rotateY(${m.camY.toFixed(2)}deg) scale3d(${boxScale.toFixed(4)}, ${boxScale.toFixed(4)}, ${boxScale.toFixed(4)})`;
    box3dEl.style.setProperty('--box-dim', boxDim.toFixed(3));

    const stepZ = total <= 1 ? 0 : Math.min(m.stackStepZ, (m.boxDepth - 48) / (total - 1));
    const frontZ = total <= 1 ? 0 : Math.min(m.stackFrontZ, (total - 1) * stepZ * 0.5);

    for (let i = 0; i < total; i++) {
      const record = cardRecords[i];
      if (!record) continue;

      const slotZ = frontZ - i * stepZ;

      if (activeIndex === i && t > 0) {
        if (t <= cd.liftPhaseEnd) {
          moveCardToLayer(record, 'box');
          const u = easeOutCubic(clamp(t / cd.liftPhaseEnd, 0, 1));
          const y = lerp(m.restY, m.liftClearY, u);
          const tiltZ = lerp(record.boxTiltDeg, 0, u);

          record.el.style.transform = `translate3d(0px, ${y.toFixed(1)}px, ${slotZ.toFixed(1)}px) rotateZ(${tiltZ.toFixed(2)}deg) rotateY(180deg) scale(${m.cardScale})`;
          record.el.style.zIndex = '';
          record.el.style.pointerEvents = 'none';
          record.frontEl.style.opacity = '1';
          record.backEl.style.opacity = '1';
          record.el.classList.toggle('deck-card--active', t >= cd.edgeScatterTrigger);
          record.el.classList.remove('deck-card--open');

          if (state === 'opening' && t >= cd.edgeScatterTrigger) {
            triggerScatter(record);
          }
        } else {
          moveCardToLayer(record, 'overlay');
          const u = easeInOutCubic((t - cd.liftPhaseEnd) / (1 - cd.liftPhaseEnd));

          if (u >= 0.999) {
            record.el.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
            record.el.style.zIndex = '50';
            record.el.style.pointerEvents = 'auto';
            record.frontEl.style.opacity = '1';
            record.backEl.style.opacity = '0';
            record.el.classList.add('deck-card--active', 'deck-card--open');
          } else {
            const liftWorld = projectFrom3dBox(
              m.boxBaseY,
              1,
              m.camX,
              m.camY,
              0,
              m.liftClearY,
              slotZ,
            );
            const x = lerp(liftWorld.x, 0, u);
            const y = lerp(liftWorld.y, 0, u);
            const rX = lerp(m.camX, 0, u);
            const rY = lerp(m.camY, 0, u);
            const flipY = lerp(180, 0, u);
            const sc = lerp(m.cardScale, 1, u);

            record.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0px) perspective(${cd.cardPerspectivePx}px) rotateX(${rX.toFixed(2)}deg) rotateY(${rY.toFixed(2)}deg) rotateY(${flipY.toFixed(2)}deg) scale(${sc.toFixed(4)})`;
            record.el.style.zIndex = '50';
            record.el.style.pointerEvents = 'none';
            record.frontEl.style.opacity = '1';
            record.backEl.style.opacity = '1';
            record.el.classList.add('deck-card--active');
            record.el.classList.remove('deck-card--open');
          }
        }
        continue;
      }

      moveCardToLayer(record, 'box');
      const depthOpacity = Math.max(0.78, 1 - i * 0.04) * boxDim * clamp(swapDriver.opacity, 0, 1);
      const restWithSwapY = m.restY + swapDriver.offsetY;
      record.el.style.transform = `translate3d(0px, ${restWithSwapY.toFixed(1)}px, ${slotZ.toFixed(1)}px) rotateZ(${record.boxTiltDeg}deg) rotateY(180deg) scale(${m.cardScale})`;
      record.el.style.zIndex = '';
      record.el.style.pointerEvents = 'none';
      record.frontEl.style.opacity = depthOpacity.toFixed(3);
      record.backEl.style.opacity = depthOpacity.toFixed(3);
      record.el.classList.remove('deck-card--active', 'deck-card--open');
    }

    syncButtonAndDialogA11y();
  }

  function scheduleAutoDemoCheck(): void {
    if (!cd.autoDemo || autoDemoTriggered || userHasInteracted || state !== 'closed') {
      cancelAutoDemoTimer();
      return;
    }

    cancelAutoDemoTimer();
    const elapsedSinceScroll = performance.now() - lastScrollEventAtMs;
    const waitMs = Math.max(16, cd.autoDemoStillMs - elapsedSinceScroll);

    autoDemoTimer = window.setTimeout(() => {
      autoDemoTimer = null;
      if (!cd.autoDemo || autoDemoTriggered || userHasInteracted || state !== 'closed') {
        return;
      }

      const stillForMs = performance.now() - lastScrollEventAtMs;
      if (stillForMs < cd.autoDemoStillMs - 16) {
        scheduleAutoDemoCheck();
        return;
      }

      if (getLiveVisibilityRatio() >= cd.autoDemoVisibleRatio) {
        autoDemoTriggered = true;
        startOpening(0, false);
      }
    }, waitMs);
  }

  function startOpening(index: number, announceOpen: boolean): void {
    const record = cardRecords[index];
    if (!record) return;

    killActiveTween();
    cancelAutoDemoTimer();
    cancelPostOpenGraceTimer();
    activeIndex = index;
    pendingIndex = null;
    state = 'opening';
    record.scatteredOnCurrentOpen = false;
    animDriver.t = 0;

    if (announceOpen) {
      liveRegion.announce(`${record.project.title} ${copy.openedAnnouncementSuffix}`);
    }

    renderDeckFrame();

    activeTween = gsap.to(animDriver, {
      t: 1,
      duration: cd.openDurationSec,
      ease: 'power2.inOut',
      onUpdate: renderDeckFrame,
      onComplete: () => {
        if (state !== 'opening' || activeIndex !== index) return;

        activeTween = null;
        animDriver.t = 1;

        if (pendingIndex !== null && pendingIndex !== activeIndex) {
          startClosing(cd.switchCloseDurationSec, false);
          return;
        }

        pendingIndex = null;
        state = 'open';
        openedScrollY = window.scrollY;
        autoCloseIgnoreUntilMs = performance.now() + cd.postOpenGraceMs;
        cancelPostOpenGraceTimer();
        postOpenGraceTimer = window.setTimeout(() => {
          postOpenGraceTimer = null;
          if (state === 'open' && getLiveVisibilityRatio() < cd.visibleCloseRatio) {
            pendingIndex = null;
            startClosing(cd.closeDurationSec, false);
          }
        }, cd.postOpenGraceMs);

        renderDeckFrame();
      },
    });
  }

  function startClosing(durationSec: number, restoreFocusToTrigger: boolean): void {
    cancelPostOpenGraceTimer();

    if (activeIndex === null || state === 'closed') {
      state = 'closed';
      activeIndex = null;
      animDriver.t = 0;
      renderDeckFrame();
      return;
    }

    killActiveTween();
    state = 'closing';
    syncButtonAndDialogA11y();

    const scaledDuration = Math.max(0.14, durationSec * Math.max(0.25, animDriver.t));

    activeTween = gsap.to(animDriver, {
      t: 0,
      duration: scaledDuration,
      ease: 'power2.inOut',
      onUpdate: renderDeckFrame,
      onComplete: () => {
        if (state !== 'closing') return;

        activeTween = null;
        animDriver.t = 0;
        const nextToOpen = pendingIndex;
        pendingIndex = null;
        activeIndex = null;
        state = 'closed';
        renderDeckFrame();

        if (nextToOpen !== null) {
          startOpening(nextToOpen, true);
        } else if (
          restoreFocusToTrigger &&
          lastOpenedTrigger &&
          document.contains(lastOpenedTrigger)
        ) {
          lastOpenedTrigger.focus({ preventScroll: true });
        }
      },
    });
  }

  function selectProject(
    index: number,
    triggerEl: HTMLElement | null,
    allowToggleClose: boolean,
  ): void {
    if (index < 0 || index >= cardRecords.length) return;

    userHasInteracted = true;
    cancelAutoDemoTimer();

    if (triggerEl) {
      lastOpenedTrigger = triggerEl;
    }

    if (state === 'closed') {
      startOpening(index, true);
      return;
    }

    if (state === 'open') {
      if (activeIndex === index) {
        if (allowToggleClose) {
          pendingIndex = null;
          startClosing(cd.closeDurationSec, false);
        }
        return;
      }
      pendingIndex = index;
      startClosing(cd.switchCloseDurationSec, false);
      return;
    }

    if (state === 'opening') {
      if (activeIndex === index) {
        pendingIndex = null;
        return;
      }
      pendingIndex = index;
      startClosing(cd.switchCloseDurationSec, false);
      return;
    }

    pendingIndex = index;
    syncButtonAndDialogA11y();
  }

  function closeCard(restoreFocus: boolean): void {
    if (state === 'closed') return;
    userHasInteracted = true;
    cancelAutoDemoTimer();
    pendingIndex = null;
    startClosing(cd.closeDurationSec, restoreFocus);
  }

  function createMobileDeckCard(project: Project, index: number, total: number): MobileCardRecord {
    const card = document.createElement('article');
    card.className = 'deck-card';
    card.dataset.projectId = project.id;

    const front = document.createElement('div');
    front.className = 'deck-card__face deck-card__face--front';

    // Card content strictly follows the standing rule: project title, description, and existing links only (NO numbers or chips).
    const top = document.createElement('div');
    top.className = 'project-card__top';

    const title = document.createElement('h3');
    title.className = 'project-card__title';
    title.textContent = project.title;

    const controls = document.createElement('div');
    controls.className = 'deck-card__controls';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'deck-card__ctrl-btn';
    prevBtn.setAttribute('aria-label', copy.prevCardAriaLabel);
    prevBtn.textContent = '←';
    prevBtn.disabled = index === 0;
    prevBtn.tabIndex = -1;
    prevBtn.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      if (index > 0) {
        selectProject(index - 1, projectButtons[index - 1] ?? null, false);
      }
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'deck-card__ctrl-btn';
    nextBtn.setAttribute('aria-label', copy.nextCardAriaLabel);
    nextBtn.textContent = '→';
    nextBtn.disabled = index === total - 1;
    nextBtn.tabIndex = -1;
    nextBtn.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      if (index < total - 1) {
        selectProject(index + 1, projectButtons[index + 1] ?? null, false);
      }
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'deck-card__ctrl-btn deck-card__ctrl-btn--close';
    closeBtn.setAttribute('aria-label', copy.closeCardAriaLabel);
    closeBtn.textContent = '×';
    closeBtn.tabIndex = -1;
    closeBtn.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      closeCard(true);
    });

    controls.append(prevBtn, nextBtn, closeBtn);
    top.append(title, controls);

    const description = document.createElement('p');
    description.className = 'project-card__description';
    description.textContent = project.description;

    front.append(top, description);

    const footer = createProjectCardLinksFooter(project);
    if (footer) {
      front.appendChild(footer);
    }

    const back = document.createElement('div');
    back.className = 'deck-card__face deck-card__face--back';

    const tab = document.createElement('div');
    tab.className = 'deck-card__tab';
    tab.setAttribute('aria-hidden', 'true');

    const tabName = document.createElement('span');
    tabName.className = 'deck-card__tab-name';
    tabName.textContent = project.title;

    tab.append(tabName);

    const backBody = document.createElement('div');
    backBody.className = 'deck-card__back-grid';
    backBody.setAttribute('aria-hidden', 'true');

    back.append(tab, backBody);
    card.append(front, back);

    return {
      el: card,
      frontEl: front,
      backEl: back,
      prevBtn,
      nextBtn,
      closeBtn,
      project,
      index,
      boxTiltDeg: BOX_TILTS_DEG[index % BOX_TILTS_DEG.length] ?? 0,
      layer: 'box',
      scatteredOnCurrentOpen: false,
      lastScatterAtMs: 0,
    };
  }

  function populateMobileDeckItems(items: readonly Project[]): void {
    for (const rec of cardRecords) {
      rec.el.remove();
    }
    cardRecords = [];
    projectButtons = [];
    overlayLayerEl.replaceChildren();
    buttonsRowEl.replaceChildren();

    const total = items.length;
    items.forEach((project, idx) => {
      const record = createMobileDeckCard(project, idx, total);
      cardRecords.push(record);
      box3dEl.appendChild(record.el);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'deck-btn';
      btn.dataset.projectIndex = String(idx);
      btn.setAttribute('aria-label', `${copy.openProjectAriaPrefix} ${project.title}`);
      btn.setAttribute('aria-expanded', 'false');
      btn.textContent = project.title;

      btn.addEventListener('click', () => {
        selectProject(idx, btn, true);
      });

      projectButtons.push(btn);
      buttonsRowEl.appendChild(btn);
    });
  }

  function switchMobileCategory(nextCategory: MobileCategoryFilter, label: string): void {
    if (nextCategory === activeCategory) return;

    userHasInteracted = true;
    cancelAutoDemoTimer();
    cancelPostOpenGraceTimer();
    killActiveTween();
    killSwapTimeline();

    activeCategory = nextCategory;
    filteredProjects =
      nextCategory === 'all'
        ? PROJECTS
        : PROJECTS.filter((project) => project.category === nextCategory);

    for (const chip of categoryChipButtons) {
      const isActive = chip.id === nextCategory;
      chip.btn.classList.toggle('mobile-cat-chip--active', isActive);
      chip.btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }

    liveRegion.announce(`${label} ${copy.openedAnnouncementSuffix}`);

    state = 'closed';
    activeIndex = null;
    pendingIndex = null;
    animDriver.t = 0;

    const totalDur = cd.mobileCategorySwapDurationSec;
    const lowerDur = totalDur * 0.44;
    const riseDur = totalDur * 0.56;

    const tl = gsap.timeline({
      onUpdate: renderDeckFrame,
      onComplete: () => {
        swapTimeline = null;
        swapDriver.offsetY = 0;
        swapDriver.opacity = 1;
        renderDeckFrame();
      },
    });

    tl.to(swapDriver, {
      offsetY: cd.mobileSwapLowerPx,
      opacity: 0,
      duration: lowerDur,
      ease: 'power2.in',
      onComplete: () => {
        populateMobileDeckItems(filteredProjects);
        renderDeckFrame();
      },
    }).to(swapDriver, {
      offsetY: 0,
      opacity: 1,
      duration: riseDur,
      ease: 'power2.out',
    });

    swapTimeline = tl;
  }

  populateMobileDeckItems(filteredProjects);

  const moreLink = createMoreOnGithubLink();
  const seoCatalog = createSrOnlyProjectsCatalog();

  root.classList.remove('projects--static', 'projects--3d');
  root.classList.add('projects--mobile');
  container.append(header, catBarEl, stageEl, buttonsRowEl, moreLink, liveRegion.el, seoCatalog);
  root.replaceChildren(container);

  const handleWindowScroll = (): void => {
    lastScrollEventAtMs = performance.now();

    if (state === 'closed' && cd.autoDemo && !autoDemoTriggered && !userHasInteracted) {
      if (getLiveVisibilityRatio() >= cd.autoDemoVisibleRatio) {
        scheduleAutoDemoCheck();
      } else {
        cancelAutoDemoTimer();
      }
      return;
    }

    if (state !== 'open' || performance.now() < autoCloseIgnoreUntilMs) return;

    if (Math.abs(window.scrollY - openedScrollY) > cd.scrollCloseThresholdPx) {
      pendingIndex = null;
      startClosing(cd.closeDurationSec, false);
    }
  };
  window.addEventListener('scroll', handleWindowScroll, { passive: true });

  const handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (activeIndex === null || (state !== 'open' && state !== 'opening')) return;
    if (document.documentElement.classList.contains('is-modal-open')) return;

    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      closeCard(true);
    } else if (event.key === 'ArrowLeft' && activeIndex > 0) {
      event.preventDefault();
      const prevIdx = activeIndex - 1;
      selectProject(prevIdx, projectButtons[prevIdx] ?? null, false);
    } else if (event.key === 'ArrowRight' && activeIndex < cardRecords.length - 1) {
      event.preventDefault();
      const nextIdx = activeIndex + 1;
      selectProject(nextIdx, projectButtons[nextIdx] ?? null, false);
    }
  };
  document.addEventListener('keydown', handleDocumentKeyDown);

  const handleDocumentPointerDown = (event: PointerEvent): void => {
    if (state !== 'open' || activeIndex === null) return;
    const target = event.target as Node | null;
    if (!target) return;

    const openCard = cardRecords[activeIndex]?.el;
    if (openCard && openCard.contains(target)) return;
    if (buttonsRowEl.contains(target)) return;
    if (catBarEl.contains(target)) return;

    closeCard(false);
  };
  document.addEventListener('pointerdown', handleDocumentPointerDown);

  const handleVisibilityChange = (): void => {
    isTabHidden = document.hidden;
    syncMobilePauseState();
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const sectionObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;

      isNearViewport = entry.isIntersecting;
      syncMobilePauseState();

      lastIntersectionRatio = entry.isIntersecting ? entry.intersectionRatio : 0;

      if (lastIntersectionRatio < cd.visibleCloseRatio) {
        cancelAutoDemoTimer();
        if (state === 'open' && performance.now() >= autoCloseIgnoreUntilMs) {
          pendingIndex = null;
          startClosing(cd.closeDurationSec, false);
        }
        return;
      }

      if (lastIntersectionRatio < cd.autoDemoVisibleRatio) {
        cancelAutoDemoTimer();
        return;
      }

      if (state === 'closed') {
        scheduleAutoDemoCheck();
      }
    },
    {
      threshold: [
        0,
        0.15,
        cd.visibleCloseRatio,
        0.5,
        cd.autoDemoVisibleRatio,
        0.75,
        0.9,
        1,
      ],
    },
  );
  sectionObserver.observe(root);

  renderDeckFrame();
  activeResizeSync = renderDeckFrame;

  // Scrubbed reversible scroll enter & exit (mobile only): matches Testimonials enter/exit feel, strictly NO blur.
  let mobileBuildProgress = 0;
  let mobileExitProgress = 0;

  const applyMobileTransition = (): void => {
    const p = clamp(mobileBuildProgress, 0, 1);
    const ex = clamp(mobileExitProgress, 0, 1);
    const exitEased = ex * ex * (3 - 2 * ex);
    const exitAlpha = 1 - exitEased;
    const exitDriftY = -exitEased * cd.scene3d.exitDriftYPx;
    const hidden = p <= 0.004 || exitAlpha <= 0.005;

    root.dataset.buildProgress = p.toFixed(3);
    root.dataset.exitProgress = ex.toFixed(3);

    if (hidden) {
      const hiddenY = p <= 0.004 ? 24 : exitDriftY;
      const hiddenTf = `translate3d(0px, ${hiddenY.toFixed(1)}px, 0px)`;
      for (const el of [header, catBarEl, stageEl, buttonsRowEl, moreLink]) {
        el.style.visibility = 'hidden';
        el.style.opacity = '0';
        el.style.transform = hiddenTf;
        el.style.pointerEvents = 'none';
      }
      seoCatalog.style.visibility = 'hidden';
      return;
    }

    const headRaw = clamp(p / 0.55, 0, 1);
    const headP = headRaw * headRaw * (3 - 2 * headRaw);
    const headY = (1 - headP) * 28 + exitDriftY;
    const headOp = headP * exitAlpha;
    header.style.visibility = 'visible';
    header.style.opacity = headOp.toFixed(3);
    header.style.transform =
      headP >= 0.995 && Math.abs(exitDriftY) < 0.05 ? '' : `translate3d(0px, ${headY.toFixed(1)}px, 0px)`;
    header.style.pointerEvents = '';

    const bodyP = p * p * (3 - 2 * p);
    const bodyY = (1 - bodyP) * 56 + exitDriftY;
    const bodyScale = lerp(0.9, 1, bodyP) * lerp(1, 0.92, exitEased);
    const bodyOp = bodyP * exitAlpha;
    const bodySettled = bodyP >= 0.995 && exitEased <= 0.002;
    const bodyTf = bodySettled
      ? ''
      : `translate3d(0px, ${bodyY.toFixed(1)}px, 0px) scale(${bodyScale.toFixed(4)})`;
    const bodyPtr = p >= 0.35 && exitAlpha >= 0.35 ? '' : 'none';

    for (const el of [catBarEl, stageEl, buttonsRowEl, moreLink]) {
      el.style.visibility = 'visible';
      el.style.opacity = bodyOp.toFixed(3);
      el.style.transform = bodyTf;
      el.style.pointerEvents = bodyPtr;
    }
    seoCatalog.style.visibility = 'visible';
  };

  const mobileRevealTrigger = ScrollTrigger.create({
    trigger: root,
    start: 'top 88%',
    end: 'top 36%',
    scrub: 0.6,
    refreshPriority: 0,
    onUpdate: (self) => {
      mobileBuildProgress = clamp(self.progress, 0, 1);
      applyMobileTransition();
    },
    onRefresh: (self) => {
      mobileBuildProgress = clamp(self.progress, 0, 1);
      applyMobileTransition();
    },
  });

  const mobileExitTrigger = ScrollTrigger.create({
    trigger: root,
    start: cd.scene3d.exitStart,
    end: cd.scene3d.exitEnd,
    scrub: cd.scene3d.exitScrub,
    refreshPriority: -1,
    onUpdate: (self) => {
      mobileExitProgress = clamp(self.progress, 0, 1);
      applyMobileTransition();
    },
    onRefresh: (self) => {
      mobileExitProgress = clamp(self.progress, 0, 1);
      applyMobileTransition();
    },
  });

  mobileBuildProgress = clamp(mobileRevealTrigger.progress, 0, 1);
  mobileExitProgress = clamp(mobileExitTrigger.progress, 0, 1);
  applyMobileTransition();

  return () => {
    activeResizeSync = null;
    mobileRevealTrigger.kill();
    mobileExitTrigger.kill();
    killActiveTween();
    killSwapTimeline();
    cancelAutoDemoTimer();
    cancelPostOpenGraceTimer();
    liveRegion.cleanup();
    sectionObserver.disconnect();
    window.removeEventListener('scroll', handleWindowScroll);
    document.removeEventListener('keydown', handleDocumentKeyDown);
    document.removeEventListener('pointerdown', handleDocumentPointerDown);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    delete root.dataset.buildProgress;
    delete root.dataset.exitProgress;
    root.classList.remove('projects--mobile');
    root.replaceChildren();
  };
}

// ============================================================================
// 3. REDUCED MOTION & WEBGL FALLBACK: STATIC GRID OF CATEGORY GROUPS
// ============================================================================

function mountReducedStaticGrid(): () => void {
  if (!sectionEl) return () => undefined;

  const root = sectionEl;
  const copy = CONTENT.projectsSection;
  const populated = getPopulatedCategories();

  const container = document.createElement('div');
  container.className = 'container projects__container';

  const header = document.createElement('div');
  header.className = 'projects__header';

  const heading = document.createElement('h2');
  heading.id = 'projects-heading';
  heading.className = 'section-heading';
  heading.textContent = copy.heading;

  header.appendChild(heading);

  const groupsWrap = document.createElement('div');
  groupsWrap.className = 'projects-static-groups';

  for (const group of populated) {
    const groupSection = document.createElement('section');
    groupSection.className = 'projects-static-group';
    const groupHeadingId = `projects-cat-${group.category.id}`;
    groupSection.setAttribute('aria-labelledby', groupHeadingId);

    const groupHeading = document.createElement('h3');
    groupHeading.id = groupHeadingId;
    groupHeading.className = 'projects-static-group__heading';
    groupHeading.textContent = group.category.label;

    const gridEl = document.createElement('div');
    gridEl.className = 'deck-static-grid';

    for (const project of group.projects) {
      const card = document.createElement('article');
      card.className = 'deck-card projects-static-card';
      card.dataset.projectId = project.id;

      const front = document.createElement('div');
      front.className = 'deck-card__face deck-card__face--front projects-static-card__front';

      const title = document.createElement('h4');
      title.className = 'project-card__title';
      title.textContent = project.title;

      const description = document.createElement('p');
      description.className = 'project-card__description';
      description.textContent = project.description;

      front.append(title, description);

      const footer = createProjectCardLinksFooter(project);
      if (footer) {
        front.appendChild(footer);
      }

      card.appendChild(front);
      gridEl.appendChild(card);
    }

    groupSection.append(groupHeading, gridEl);
    groupsWrap.appendChild(groupSection);
  }

  const moreLink = createMoreOnGithubLink();

  root.classList.remove('projects--3d', 'projects--mobile');
  root.classList.add('projects--static');
  container.append(header, groupsWrap, moreLink);
  root.replaceChildren(container);

  activeResizeSync = null;

  return () => {
    root.classList.remove('projects--static');
    root.replaceChildren();
  };
}

// ============================================================================
// PUBLIC MODULE API
// ============================================================================

export function onCardScatter(handler: (rect: CardScatterRect) => void): void {
  scatterCallback = handler;
}

export function onTrayLandDust(handler: (burst: PixelPointBurst) => void): void {
  trayLandDustCallback = handler;
}

export function syncViewportMode(): void {
  activeResizeSync?.();
}

export function init(): void {
  sectionEl = document.getElementById('projects');
  if (!sectionEl) return;

  mm?.revert();
  mm = gsap.matchMedia();

  mm.add(
    {
      isReduced: '(prefers-reduced-motion: reduce)',
      isDesktop: `(min-width: ${CONFIG.breakpoints.mobile}px) and (prefers-reduced-motion: no-preference)`,
      isMobile: `(max-width: ${CONFIG.breakpoints.mobile - 1}px) and (prefers-reduced-motion: no-preference)`,
    },
    (context) => {
      const { isReduced, isDesktop, isMobile } = context.conditions ?? {};
      if (isReduced) {
        return mountReducedStaticGrid();
      }
      if (isDesktop) {
        return mountDesktop3DScene();
      }
      if (isMobile) {
        return mountMobileSingleDeck();
      }
      return undefined;
    },
  );
}

export function destroy(): void {
  mm?.revert();
  mm = null;
  activeResizeSync = null;
  scatterCallback = null;
  trayLandDustCallback = null;
  if (sectionEl) {
    sectionEl.classList.remove('projects--static', 'projects--3d', 'projects--mobile');
    sectionEl.replaceChildren();
  }
  sectionEl = null;
}
