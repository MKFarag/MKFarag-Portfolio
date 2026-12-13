import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import {
  getPopulatedCategories,
  PROJECTS,
  type PopulatedProjectCategory,
  type Project,
  type ProjectCategoryId,
} from '../projects';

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
type CardLocation = 'box' | 'reading' | 'tray';
type ShelfState =
  | 'shelf'
  | 'selecting'
  | 'selected'
  | 'opening'
  | 'reading'
  | 'throwing'
  | 'deselecting'
  | 'resetting';
type QueuedShelfAction =
  | { readonly type: 'select-box'; readonly index: number }
  | { readonly type: 'open-folder'; readonly folderIndex: number }
  | { readonly type: 'reopen-tray'; readonly projectId: string }
  | { readonly type: 'throw-card'; readonly restoreFocus: boolean }
  | { readonly type: 'deselect-box'; readonly restoreFocus: boolean }
  | null;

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

interface OrbitParams {
  readonly rx1: number;
  readonly rx2: number;
  readonly ry1: number;
  readonly ry2: number;
  readonly speedX1: number;
  readonly speedX2: number;
  readonly speedY1: number;
  readonly speedY2: number;
  readonly phaseX1: number;
  readonly phaseX2: number;
  readonly phaseY1: number;
  readonly phaseY2: number;
  readonly breathSpeed: number;
  readonly breathPhase: number;
  readonly swaySpeedX: number;
  readonly swaySpeedY: number;
  readonly swayPhaseX: number;
  readonly swayPhaseY: number;
}

interface ArchiveFolderRecord {
  readonly el: HTMLElement;
  readonly tabBtn: HTMLButtonElement;
  readonly project: Project;
  readonly folderIndex: number;
  readonly tiltDeg: number;
  location: CardLocation;
  slotZ: number;
  risenY: number;
  currentZ: number;
  currentY: number;
  rise: number;
  hoverLift: number;
  lastHidden: boolean;
}

interface ShelfBoxRecord {
  readonly index: number;
  readonly group: PopulatedProjectCategory;
  readonly slotEl: HTMLElement;
  readonly triggerBtn: HTMLButtonElement;
  readonly box3dEl: HTMLElement;
  readonly lidEl: HTMLElement;
  readonly folders: readonly ArchiveFolderRecord[];
  readonly orbit: OrbitParams;
  anchorX: number;
  anchorY: number;
  focus: number;
  dim: number;
  nudgeY: number;
  lidAngle: number;
  lidHover: number;
  lastLidDeg: number;
  lastSlotX: number;
  lastSlotY: number;
  lastSlotScale: number;
  lastRotX: number;
  lastRotY: number;
  lastZIndex: string;
}

interface ActiveShelfCard {
  readonly el: HTMLElement;
  readonly frontEl: HTMLElement;
  readonly backEl: HTMLElement;
  readonly closeBtn: HTMLButtonElement;
  readonly project: Project;
  readonly homeBoxIndex: number;
  readonly homeFolderIndex: number;
  readonly source: 'box' | 'tray';
  layer: 'box' | 'overlay';
  scatteredOnCurrentOpen: boolean;
  lastScatterAtMs: number;
  hasCapturedHandoff: boolean;
  handoffStageX: number;
  handoffStageY: number;
  handoffRotX: number;
  handoffRotY: number;
  handoffScale: number;
  launchSlotZ: number;
  launchRisenY: number;
  launchTiltDeg: number;
  restLeft: number;
  restTop: number;
}

interface TrayCardRecord {
  readonly project: Project;
  readonly homeBoxIndex: number;
  readonly homeFolderIndex: number;
  readonly el: HTMLButtonElement;
  readonly offsetX: number;
  readonly rotationDeg: number;
}

const BOX_TILTS_DEG = [-1.4, 1.2, -0.9, 1.4, -1.1, 1.0] as const;
const ARCHIVE_TILTS_DEG = [-0.6, 0.5, -0.4, 0.7, -0.5, 0.4, -0.3, 0.5] as const;
const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

let sectionEl: HTMLElement | null = null;
let mm: gsap.MatchMedia | null = null;
let scatterCallback: ((rect: CardScatterRect) => void) | null = null;
let buildDustCallback: ((burst: PixelPointBurst) => void) | null = null;
let trayLandDustCallback: ((burst: PixelPointBurst) => void) | null = null;
let activeResizeSync: (() => void) | null = null;
// Once per page load across resize/matchMedia remounts.
let desktopNudgeDoneThisLoad = false;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) * 0.5;
}

function formatIndex(index: number): string {
  return String(index + 1).padStart(2, '0');
}

function createChip(label: string, variant: 'highlight' | 'stack'): HTMLLIElement {
  const item = document.createElement('li');
  item.className = `chip chip--${variant}`;
  item.textContent = label;
  return item;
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
 * Visually hidden semantic directory of every category, project, highlight, stack item, and link.
 * Ensures screen readers (virtual cursor) and search engines always see all project content in DOM
 * while keeping duplicate off-screen links out of the interactive keyboard Tab order.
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

      const summary = document.createElement('p');
      summary.textContent = project.summary;

      li.append(title, summary);

      if (project.highlights.length > 0) {
        const hl = document.createElement('p');
        hl.textContent = project.highlights.join(' · ');
        li.appendChild(hl);
      }

      if (project.stack.length > 0) {
        const st = document.createElement('p');
        st.textContent = project.stack.join(', ');
        li.appendChild(st);
      }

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
 * Shared 5-wall 3D box skeleton (front wall with slot notch + pixel-notched rim).
 * Desktop passes `withLid = true` to add the hinged back-edge top lid; mobile keeps default `false`.
 */
function createOpenTopBoxShell(
  frontLabelText: string,
  labelClassName: string,
  withLid = false,
): {
  box3dEl: HTMLElement;
  frontWallEl: HTMLElement;
  lidEl: HTMLElement | null;
} {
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

  let lidEl: HTMLElement | null = null;
  if (withLid) {
    lidEl = document.createElement('div');
    lidEl.className = 'box3d__face box3d__lid';
    lidEl.setAttribute('aria-hidden', 'true');
    box3dEl.appendChild(lidEl);
  }

  return { box3dEl, frontWallEl: frontWall, lidEl };
}

function createProjectCardFooter(project: Project, variant: 'mobile' | 'desktop'): HTMLElement {
  const copy = CONTENT.projectsSection;
  const footer = document.createElement('div');
  footer.className =
    variant === 'desktop'
      ? 'project-card__footer shelf-open-card__footer'
      : 'project-card__footer';

  const hasLive = Boolean(project.links.live);
  const hasRepo = Boolean(project.links.repo);

  if (hasLive || hasRepo) {
    const linksWrap = document.createElement('div');
    linksWrap.className = 'project-card__links';

    if (project.links.live) {
      const liveLink = document.createElement('a');
      liveLink.className =
        variant === 'desktop'
          ? 'shelf-card-btn shelf-card-btn--live'
          : 'project-card__link project-card__link--primary';
      liveLink.href = project.links.live;
      liveLink.target = '_blank';
      liveLink.rel = 'noopener noreferrer';
      liveLink.textContent = variant === 'desktop' ? copy.desktopLiveLabel : copy.liveLinkLabel;
      linksWrap.appendChild(liveLink);
    }

    if (project.links.repo) {
      const repoLink = document.createElement('a');
      repoLink.className =
        variant === 'desktop' ? 'shelf-card-btn shelf-card-btn--repo' : 'project-card__link';
      repoLink.href = project.links.repo;
      repoLink.target = '_blank';
      repoLink.rel = 'noopener noreferrer';
      repoLink.textContent = variant === 'desktop' ? copy.desktopGithubLabel : copy.linkLabel;
      linksWrap.appendChild(repoLink);
    }

    footer.appendChild(linksWrap);
  } else {
    const label = document.createElement('span');
    label.className = 'project-card__enterprise';
    label.textContent = copy.enterpriseLabel;
    footer.appendChild(label);
  }

  return footer;
}

/**
 * Exact rigid-body projection of a local point inside `.box3d` transformed by
 * translate3d(0, boxBaseY, 0) rotateX(camX) rotateY(camY) scale(boxScale).
 */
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
// 1. DESKTOP (>= 768px): CLOSED HINGED CATEGORY BOXES, ARCHIVE STACK, BUILD-IN,
//    SINGLE-LOCATION READING CARD, PARABOLIC THROW & BOTTOM-RIGHT TRAY
// ============================================================================

function createRandomOrbitParams(): OrbitParams {
  const s = CONFIG.cardDeck.shelf;
  const totalRx = randRange(s.orbitRadiusXMin, s.orbitRadiusXMax);
  const totalRy = randRange(s.orbitRadiusYMin, s.orbitRadiusYMax);
  const speedX1 = randRange(s.orbitSpeedXMin, s.orbitSpeedXMax);
  const speedY1 = randRange(s.orbitSpeedYMin, s.orbitSpeedYMax);

  return {
    rx1: totalRx * s.orbitPrimaryShare,
    rx2: totalRx * (1 - s.orbitPrimaryShare),
    ry1: totalRy * s.orbitPrimaryShare,
    ry2: totalRy * (1 - s.orbitPrimaryShare),
    speedX1,
    speedX2: speedX1 * randRange(s.orbitHarmonicRatioMin, s.orbitHarmonicRatioMax),
    speedY1,
    speedY2: speedY1 * randRange(s.orbitHarmonicRatioMin, s.orbitHarmonicRatioMax),
    phaseX1: Math.random() * TWO_PI,
    phaseX2: Math.random() * TWO_PI,
    phaseY1: Math.random() * TWO_PI,
    phaseY2: Math.random() * TWO_PI,
    breathSpeed: randRange(s.breathSpeedMin, s.breathSpeedMax),
    breathPhase: Math.random() * TWO_PI,
    swaySpeedX: randRange(s.swaySpeedXMin, s.swaySpeedXMax),
    swaySpeedY: randRange(s.swaySpeedYMin, s.swaySpeedYMax),
    swayPhaseX: Math.random() * TWO_PI,
    swayPhaseY: Math.random() * TWO_PI,
  };
}

function createArchiveFolderRecord(
  project: Project,
  folderIndex: number,
  onTabClick: (folderIndex: number) => void,
  onTabHover: (folderIndex: number, hovered: boolean) => void,
): ArchiveFolderRecord {
  const copy = CONTENT.projectsSection;

  const folder = document.createElement('div');
  folder.className = 'deck-card archive-folder';
  folder.dataset.projectId = project.id;

  const back = document.createElement('div');
  back.className = 'deck-card__face deck-card__face--back archive-folder__back';

  const tabBtn = document.createElement('button');
  tabBtn.type = 'button';
  tabBtn.className = 'archive-tab';
  tabBtn.tabIndex = -1;
  tabBtn.setAttribute('aria-label', `${copy.openProjectAriaPrefix} ${project.title}`);

  const activeBar = document.createElement('span');
  activeBar.className = 'archive-tab__bar';
  activeBar.setAttribute('aria-hidden', 'true');

  const tabName = document.createElement('span');
  tabName.className = 'archive-tab__name';
  tabName.textContent = project.title;

  tabBtn.append(activeBar, tabName);

  tabBtn.addEventListener('click', (event: MouseEvent) => {
    event.stopPropagation();
    onTabClick(folderIndex);
  });

  tabBtn.addEventListener('pointerenter', () => {
    onTabHover(folderIndex, true);
  });
  tabBtn.addEventListener('pointerleave', () => {
    onTabHover(folderIndex, false);
  });
  tabBtn.addEventListener('focus', () => {
    folder.classList.add('archive-folder--active');
    onTabHover(folderIndex, true);
  });
  tabBtn.addEventListener('blur', () => {
    folder.classList.remove('archive-folder--active');
    onTabHover(folderIndex, false);
  });

  const body = document.createElement('div');
  body.className = 'archive-folder__body';
  body.setAttribute('aria-hidden', 'true');

  back.append(tabBtn, body);
  folder.appendChild(back);

  return {
    el: folder,
    tabBtn,
    project,
    folderIndex,
    tiltDeg: ARCHIVE_TILTS_DEG[folderIndex % ARCHIVE_TILTS_DEG.length] ?? 0,
    location: 'box',
    slotZ: 0,
    risenY: -28,
    currentZ: 0,
    currentY: -28,
    rise: 0,
    hoverLift: 0,
    lastHidden: false,
  };
}

function createDesktopProjectCardElement(
  project: Project,
  onCloseClick: () => void,
): {
  el: HTMLElement;
  frontEl: HTMLElement;
  backEl: HTMLElement;
  closeBtn: HTMLButtonElement;
} {
  const copy = CONTENT.projectsSection;

  const card = document.createElement('article');
  card.className = 'deck-card shelf-open-card shelf-open-card--animating';
  card.dataset.projectId = project.id;

  const front = document.createElement('div');
  front.className = 'deck-card__face deck-card__face--front shelf-open-card__front';

  const top = document.createElement('div');
  top.className = 'project-card__top shelf-open-card__top';

  const title = document.createElement('h3');
  title.className = 'project-card__title shelf-open-card__title';
  title.textContent = project.title;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'deck-card__ctrl-btn shelf-open-card__close';
  closeBtn.setAttribute('aria-label', copy.closeCardAriaLabel);
  closeBtn.textContent = '×';
  closeBtn.tabIndex = -1;
  closeBtn.disabled = true;
  closeBtn.addEventListener('click', (event: MouseEvent) => {
    event.stopPropagation();
    onCloseClick();
  });

  top.append(title, closeBtn);

  const summary = document.createElement('p');
  summary.className = 'project-card__summary shelf-open-card__summary';
  summary.textContent = project.summary;

  front.append(top, summary);

  const highlightsList = project.highlights.slice(0, CONFIG.cardDeck.maxHighlightChips);
  if (highlightsList.length > 0) {
    const highlights = document.createElement('ul');
    highlights.className = 'project-card__chips shelf-open-card__chips';
    for (const highlight of highlightsList) {
      highlights.appendChild(createChip(highlight, 'highlight'));
    }
    front.appendChild(highlights);
  }

  // Stack chips hidden completely when empty (e.g. SOA & Java Handbook).
  const stackList = project.stack.slice(0, CONFIG.cardDeck.maxStackChips);
  if (stackList.length > 0) {
    const stack = document.createElement('ul');
    stack.className = 'project-card__chips shelf-open-card__chips';
    for (const tech of stackList) {
      stack.appendChild(createChip(tech, 'stack'));
    }
    front.appendChild(stack);
  }

  front.appendChild(createProjectCardFooter(project, 'desktop'));

  // Flip back face matches the archive folder tab (with active green bar, no numbers) during lift & 3D flip.
  const back = document.createElement('div');
  back.className = 'deck-card__face deck-card__face--back archive-folder__back archive-folder__back--active';
  back.setAttribute('aria-hidden', 'true');

  const tabVisual = document.createElement('div');
  tabVisual.className = 'archive-tab archive-tab--active';

  const activeBar = document.createElement('span');
  activeBar.className = 'archive-tab__bar';

  const tabName = document.createElement('span');
  tabName.className = 'archive-tab__name';
  tabName.textContent = project.title;

  tabVisual.append(activeBar, tabName);

  const backBody = document.createElement('div');
  backBody.className = 'archive-folder__body';

  back.append(tabVisual, backBody);
  card.append(front, back);

  return { el: card, frontEl: front, backEl: back, closeBtn };
}

function createTrayCardButton(
  project: Project,
  onReopenClick: (projectId: string) => void,
): HTMLButtonElement {
  const copy = CONTENT.projectsSection;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'shelf-tray__card';
  btn.dataset.projectId = project.id;
  btn.setAttribute('aria-label', `${copy.reopenTrayAriaPrefix} ${project.title}`);

  const title = document.createElement('span');
  title.className = 'shelf-tray__card-title';
  title.textContent = project.title;

  const summary = document.createElement('span');
  summary.className = 'shelf-tray__card-summary';
  summary.textContent = project.summary;

  const rule = document.createElement('span');
  rule.className = 'shelf-tray__card-rule';
  rule.setAttribute('aria-hidden', 'true');

  btn.append(title, summary, rule);

  btn.addEventListener('click', (event: MouseEvent) => {
    event.stopPropagation();
    onReopenClick(project.id);
  });

  return btn;
}

function createResetFlyCardElement(project: Project): HTMLElement {
  const el = document.createElement('div');
  el.className = 'shelf-tray__card shelf-tray__card--flying';
  el.setAttribute('aria-hidden', 'true');

  const title = document.createElement('span');
  title.className = 'shelf-tray__card-title';
  title.textContent = project.title;

  const summary = document.createElement('span');
  summary.className = 'shelf-tray__card-summary';
  summary.textContent = project.summary;

  const rule = document.createElement('span');
  rule.className = 'shelf-tray__card-rule';

  el.append(title, summary, rule);
  return el;
}

function mountDesktopShelf(): () => void {
  if (!sectionEl) return () => undefined;

  const root = sectionEl;
  const copy = CONTENT.projectsSection;
  const cd = CONFIG.cardDeck;
  const s = cd.shelf;
  const populated = getPopulatedCategories();
  const liveRegion = createLiveRegion();

  let state: ShelfState = 'shelf';
  let selectedIndex: number | null = null;
  let activeCard: ActiveShelfCard | null = null;
  let queuedAction: QueuedShelfAction = null;
  let activeTimeline: gsap.core.Timeline | null = null;
  let nudgeTimeline: gsap.core.Timeline | null = null;
  let nudgeTimer: number | null = null;
  const blurStaggerTimers: number[] = [];
  const gapTweens: gsap.core.Tween[] = [];
  const resetFlyEls: HTMLElement[] = [];

  const cardOpenFocusDriver = { value: 0 };
  const cardPullDriver = { t: 0 };
  const trayRecords: TrayCardRecord[] = [];
  let traySpreadCounter = 0;

  // Reversible scroll build-in state (dedicated wrapper separate from drift & select-zoom).
  let revealProgress = 1;
  let wasRevealInteractive = true;
  let buildDustStage1Fired = false;
  let buildDustStage2Fired = false;
  let lastBuildDustAtMs = 0;

  let orbitTimeSec = 0;
  let lastTickTimeSec: number | null = null;
  let lastScrollAtMs = performance.now();
  let userInteracted = false;
  let isNearViewport = true;
  let isTabHidden = document.hidden;
  let viewportScale = 1;

  // Cached layout geometry so ticker & render frames perform ZERO DOM layout reads.
  let cachedStageWidth = 1168;
  let cachedStageHeight: number = s.stageMinHeightPx;
  let cachedCardWidth: number = s.cardWidthPx;
  let cachedCardHeight: number = s.cardHeightPx;
  let cachedBoxWidth: number = Math.round(
    s.cardWidthPx * s.folderInBoxScale + s.boxInnerPadPx * 2,
  );
  let cachedBoxHeight: number = Math.round(
    s.cardHeightPx * s.folderInBoxScale + s.boxHeightExtraPx,
  );

  // Hover tilt state on the settled reading card (strictly inactive while animating or at rest).
  let isCardHovered = false;
  let tiltActive = false;
  let tiltTargetX = 0;
  let tiltTargetY = 0;
  let tiltCurrentX = 0;
  let tiltCurrentY = 0;

  const container = document.createElement('div');
  container.className = 'container projects__container projects__container--shelf';

  const header = document.createElement('div');
  header.className = 'projects__header projects__header--reveal';

  const heading = document.createElement('h2');
  heading.id = 'projects-heading';
  heading.className = 'section-heading';
  heading.textContent = copy.heading;

  const hintEl = document.createElement('p');
  hintEl.className = 'projects__hint';
  hintEl.textContent = copy.shelfHint;

  header.append(heading, hintEl);

  const stageEl = document.createElement('div');
  stageEl.className = 'shelf-stage';
  stageEl.style.setProperty('--deck-perspective', `${cd.cardPerspectivePx}px`);
  stageEl.style.setProperty('--shelf-card-w', `${s.cardWidthPx}px`);
  stageEl.style.setProperty('--shelf-card-h', `${s.cardHeightPx}px`);
  stageEl.style.setProperty('--box-w', `${cachedBoxWidth}px`);
  stageEl.style.setProperty('--box-h', `${cachedBoxHeight}px`);
  stageEl.style.setProperty('--box-d', `${s.boxDepthPx}px`);
  stageEl.style.setProperty('--shelf-blur', `${s.dimmedBlurPx}px`);
  stageEl.style.setProperty('--shelf-dim-opacity', String(s.dimmedOpacity));
  stageEl.style.setProperty('--shelf-reading-dim-opacity', String(s.cardOpenBoxOpacity));
  stageEl.style.setProperty('--shelf-tray-right', `${s.trayRightInsetPx}px`);
  stageEl.style.setProperty('--shelf-tray-bottom', `${s.trayBottomInsetPx}px`);

  // Dedicated wrapper for ScrollTrigger build-in so reveal never fights drift or select-zoom.
  const revealLayerEl = document.createElement('div');
  revealLayerEl.className = 'shelf-reveal-layer';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'shelf-back-btn';
  backBtn.textContent = copy.backButtonLabel;
  backBtn.setAttribute('aria-label', copy.backButtonAriaLabel);
  backBtn.setAttribute('aria-hidden', 'true');
  backBtn.disabled = true;
  backBtn.tabIndex = -1;

  const overlayLayerEl = document.createElement('div');
  overlayLayerEl.className = 'shelf-overlay-layer';

  // Physical flat platform tray at bottom-right (no label, no counter).
  const trayEl = document.createElement('div');
  trayEl.className = 'shelf-tray';
  trayEl.addEventListener('click', (event: MouseEvent) => {
    if (trayRecords.length > 0) {
      event.stopPropagation();
    }
  });

  const trayPlateEl = document.createElement('div');
  trayPlateEl.className = 'shelf-tray__plate';
  trayPlateEl.setAttribute('aria-hidden', 'true');

  const trayShadowEl = document.createElement('div');
  trayShadowEl.className = 'shelf-tray__shadow';
  trayShadowEl.setAttribute('aria-hidden', 'true');

  const trayStackEl = document.createElement('div');
  trayStackEl.className = 'shelf-tray__stack';

  trayEl.append(trayPlateEl, trayShadowEl, trayStackEl);

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'shelf-reset-btn';
  resetBtn.textContent = copy.resetButtonLabel;
  resetBtn.setAttribute('aria-label', copy.resetButtonAriaLabel);
  resetBtn.setAttribute('aria-hidden', 'true');
  resetBtn.disabled = true;
  resetBtn.tabIndex = -1;

  // Logical keyboard Tab order: back -> active open card -> boxes/tabs -> tray cards -> reset.
  stageEl.append(backBtn, overlayLayerEl, revealLayerEl, trayEl, resetBtn);

  const boxes: ShelfBoxRecord[] = [];

  function getTrayScale(): number {
    return window.innerWidth <= s.trayNarrowBreakpointPx
      ? s.trayCardScaleNarrow
      : s.trayCardScale;
  }

  function getFolderRestLocalY(): number {
    const folderHalfH = cachedCardHeight * s.folderInBoxScale * 0.5;
    return Math.round(cachedBoxHeight * 0.5 - folderHalfH - 4);
  }

  function computeArchiveTargetsForBox(box: ShelfBoxRecord, snapImmediately: boolean): void {
    const inBox = box.folders.filter((f) => f.location === 'box');
    const count = inBox.length;
    if (count === 0) return;

    const usableDepth = Math.max(24, s.boxDepthPx - 36);
    const stepZ =
      count <= 1
        ? 0
        : count <= s.archiveMaxDesignCount
          ? clamp(usableDepth / (count - 1), s.archiveDepthStepMinPx, s.archiveDepthStepMaxPx)
          : Math.min(s.archiveDepthStepMinPx, usableDepth / (count - 1));
    const frontZ = count <= 1 ? 8 : Math.min(34, (count - 1) * stepZ * 0.5 + 8);

    const tabStepVisual =
      count <= 6
        ? s.archiveTabStepVisualPx
        : count === 7
          ? 16
          : s.archiveTabStepMinVisualPx;

    const folderHalfH = cachedCardHeight * s.folderInBoxScale * 0.5;
    const rimY = -cachedBoxHeight * 0.5;
    const frontPeekLocal = s.archiveFrontPeekVisualPx / s.selectedZoom;
    const frontCenterY = rimY - frontPeekLocal + folderHalfH;

    const perspLiftLocal =
      stepZ * Math.sin(Math.abs(s.baseRotateXDeg) * DEG_TO_RAD) * 0.58;
    const localStepY = Math.max(5.5, tabStepVisual / s.selectedZoom - perspLiftLocal);

    for (let rank = 0; rank < count; rank++) {
      const folder = inBox[rank];
      if (!folder) continue;
      folder.slotZ = frontZ - rank * stepZ;
      folder.risenY = frontCenterY - rank * localStepY;
      if (snapImmediately) {
        folder.currentZ = folder.slotZ;
        folder.currentY = folder.risenY;
      }
    }
  }

  function animateArchiveGapClosure(box: ShelfBoxRecord): void {
    computeArchiveTargetsForBox(box, false);
    const inBox = box.folders.filter((f) => f.location === 'box');
    for (const folder of inBox) {
      gsap.killTweensOf(folder, 'currentZ,currentY');
      const tw = gsap.to(folder, {
        currentZ: folder.slotZ,
        currentY: folder.risenY,
        duration: s.archiveGapShiftDurationSec,
        ease: 'power2.out',
        onUpdate: renderShelfFrame,
      });
      gapTweens.push(tw);
    }
  }

  function handleTabRequest(boxIndex: number, folderIndex: number): void {
    if (selectedIndex !== boxIndex) return;
    requestOpenFolder(folderIndex);
  }

  function handleTabHover(boxIndex: number, folderIndex: number, hovered: boolean): void {
    const box = boxes[boxIndex];
    const folder = box?.folders[folderIndex];
    if (!box || !folder || folder.location !== 'box') return;

    const interactive =
      selectedIndex === boxIndex &&
      (state === 'selected' || state === 'reading' || state === 'opening');
    const shouldLift = hovered && interactive;
    folder.el.classList.toggle('archive-folder--hover', shouldLift);

    const targetLift = shouldLift ? s.archiveHoverLiftVisualPx / s.selectedZoom : 0;
    gsap.killTweensOf(folder, 'hoverLift');
    gsap.to(folder, {
      hoverLift: targetLift,
      duration: shouldLift ? 0.18 : 0.22,
      ease: 'power2.out',
      onUpdate: renderShelfFrame,
    });
  }

  populated.forEach((group, idx) => {
    const slotEl = document.createElement('div');
    slotEl.className = 'shelf-box-slot shelf-box-slot--selectable';
    slotEl.dataset.categoryId = group.category.id;

    // Real <button> sibling to .box3d (never wraps tab buttons, so zero nested buttons).
    const triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'shelf-box__trigger';
    triggerBtn.setAttribute(
      'aria-label',
      `${copy.openCategoryAriaPrefix} ${group.category.label} ${copy.openCategoryAriaSuffix}`,
    );
    triggerBtn.setAttribute('aria-expanded', 'false');

    const { box3dEl, lidEl } = createOpenTopBoxShell(
      group.category.label,
      'shelf-box__label',
      true,
    );

    const folders: ArchiveFolderRecord[] = group.projects.map((project, fIdx) => {
      const folderRecord = createArchiveFolderRecord(
        project,
        fIdx,
        (clickedIdx) => {
          handleTabRequest(idx, clickedIdx);
        },
        (hoveredIdx, isHovered) => {
          handleTabHover(idx, hoveredIdx, isHovered);
        },
      );
      box3dEl.appendChild(folderRecord.el);
      return folderRecord;
    });

    slotEl.append(triggerBtn, box3dEl);
    revealLayerEl.appendChild(slotEl);

    const boxRecord: ShelfBoxRecord = {
      index: idx,
      group,
      slotEl,
      triggerBtn,
      box3dEl,
      lidEl: lidEl as HTMLElement,
      folders,
      orbit: createRandomOrbitParams(),
      anchorX: 0,
      anchorY: 0,
      focus: 0,
      dim: 0,
      nudgeY: 0,
      lidAngle: 0,
      lidHover: 0,
      lastLidDeg: -999,
      lastSlotX: 0,
      lastSlotY: 0,
      lastSlotScale: 1,
      lastRotX: s.baseRotateXDeg,
      lastRotY: s.baseRotateYDeg,
      lastZIndex: '',
    };

    // Hover on a closed box lifts the lid ~3deg as a subtle tactile hint.
    const setClosedLidHover = (hovered: boolean): void => {
      const allow =
        hovered && state === 'shelf' && revealProgress >= s.revealInteractiveThreshold;
      gsap.killTweensOf(boxRecord, 'lidHover');
      gsap.to(boxRecord, {
        lidHover: allow ? s.lidHoverDeg : 0,
        duration: allow ? 0.22 : 0.2,
        ease: 'power2.out',
        onUpdate: renderShelfFrame,
      });
    };

    slotEl.addEventListener('pointerenter', () => setClosedLidHover(true));
    slotEl.addEventListener('pointerleave', () => setClosedLidHover(false));
    triggerBtn.addEventListener('focus', () => setClosedLidHover(true));
    triggerBtn.addEventListener('blur', () => setClosedLidHover(false));

    boxes.push(boxRecord);
  });

  const moreLink = createMoreOnGithubLink();
  const seoCatalog = createSrOnlyProjectsCatalog();

  root.classList.remove('projects--static');
  root.classList.add('projects--shelf');
  container.append(header, stageEl, moreLink, liveRegion.el, seoCatalog);
  root.replaceChildren(container);

  function getLiveVisibilityRatio(): number {
    const rect = root.getBoundingClientRect();
    if (rect.height <= 0) return 0;
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(window.innerHeight, rect.bottom);
    const visibleHeight = Math.max(0, visibleBottom - visibleTop);
    return visibleHeight / rect.height;
  }

  function syncPauseState(): void {
    const shouldPause = isTabHidden || !isNearViewport;
    if (shouldPause) {
      lastTickTimeSec = null;
      activeTimeline?.pause();
      nudgeTimeline?.pause();
    } else {
      activeTimeline?.resume();
      nudgeTimeline?.resume();
    }
  }

  function clearBlurStaggerTimers(): void {
    while (blurStaggerTimers.length > 0) {
      const id = blurStaggerTimers.pop();
      if (id !== undefined) window.clearTimeout(id);
    }
  }

  function killGapTweens(): void {
    while (gapTweens.length > 0) {
      const tw = gapTweens.pop();
      tw?.kill();
    }
  }

  function cleanupResetFlyEls(): void {
    while (resetFlyEls.length > 0) {
      const el = resetFlyEls.pop();
      if (el) {
        gsap.killTweensOf(el);
        el.remove();
      }
    }
  }

  function cancelNudge(): void {
    if (nudgeTimer !== null) {
      window.clearTimeout(nudgeTimer);
      nudgeTimer = null;
    }
    nudgeTimeline?.kill();
    nudgeTimeline = null;
    for (const box of boxes) {
      box.nudgeY = 0;
    }
  }

  function scheduleNudgeCheck(): void {
    if (
      !s.nudge ||
      desktopNudgeDoneThisLoad ||
      userInteracted ||
      state !== 'shelf' ||
      revealProgress < s.revealInteractiveThreshold ||
      boxes.length === 0
    ) {
      if (nudgeTimer !== null) {
        window.clearTimeout(nudgeTimer);
        nudgeTimer = null;
      }
      return;
    }

    if (nudgeTimer !== null) {
      window.clearTimeout(nudgeTimer);
      nudgeTimer = null;
    }

    const elapsed = performance.now() - lastScrollAtMs;
    const waitMs = Math.max(16, s.nudgeStillMs - elapsed);

    nudgeTimer = window.setTimeout(() => {
      nudgeTimer = null;
      if (
        !s.nudge ||
        desktopNudgeDoneThisLoad ||
        userInteracted ||
        state !== 'shelf' ||
        revealProgress < s.revealInteractiveThreshold ||
        isTabHidden ||
        !isNearViewport
      ) {
        return;
      }

      const stillMs = performance.now() - lastScrollAtMs;
      if (stillMs < s.nudgeStillMs - 16) {
        scheduleNudgeCheck();
        return;
      }

      if (getLiveVisibilityRatio() >= s.nudgeVisibleRatio) {
        const target = boxes[0];
        if (!target) return;
        desktopNudgeDoneThisLoad = true;
        nudgeTimeline = gsap.timeline({
          onUpdate: renderShelfFrame,
          onComplete: () => {
            nudgeTimeline = null;
            target.nudgeY = 0;
            renderShelfFrame();
          },
        });
        nudgeTimeline
          .to(target, {
            nudgeY: -s.nudgeBouncePx,
            duration: 0.2,
            ease: 'power2.out',
          })
          .to(target, {
            nudgeY: 0,
            duration: 0.32,
            ease: 'power2.inOut',
          });
      }
    }, waitMs);
  }

  function computeAnchors(): void {
    cachedStageWidth = stageEl.clientWidth || Math.min(window.innerWidth - 80, 1168);
    cachedStageHeight =
      stageEl.clientHeight || Math.max(s.stageMinHeightPx, window.innerHeight - 72);
    viewportScale = clamp(cachedStageWidth / 1060, 0.68, 1);

    cachedCardWidth = Math.round(Math.min(s.cardWidthPx, Math.max(300, cachedStageWidth - 210)));
    cachedCardHeight = Math.round(s.cardHeightPx);

    // Box inner width = folder width + 2 * fixed padding; shared single CSS variable source of truth.
    cachedBoxWidth = Math.round(
      cachedCardWidth * s.folderInBoxScale + s.boxInnerPadPx * 2,
    );
    cachedBoxHeight = Math.round(
      cachedCardHeight * s.folderInBoxScale + s.boxHeightExtraPx,
    );

    stageEl.style.setProperty('--shelf-card-w', `${cachedCardWidth}px`);
    stageEl.style.setProperty('--shelf-card-h', `${cachedCardHeight}px`);
    stageEl.style.setProperty('--box-w', `${cachedBoxWidth}px`);
    stageEl.style.setProperty('--box-h', `${cachedBoxHeight}px`);

    for (const box of boxes) {
      computeArchiveTargetsForBox(box, true);
    }

    const count = boxes.length;
    if (count > 0) {
      if (count === 1) {
        boxes[0]!.anchorX = 0;
        boxes[0]!.anchorY = 0;
      } else {
        const maxSafeHalfX = Math.max(
          90,
          cachedStageWidth * 0.5 - cachedBoxWidth * viewportScale * 0.62 - s.orbitRadiusXMax,
        );
        const spanX = Math.min(
          cachedStageWidth * s.anchorSpanXRatio,
          s.anchorSpanXMaxPx,
          maxSafeHalfX,
        );

        const shelfLiftY = -58;
        if (count === 2) {
          boxes[0]!.anchorX = -spanX * 0.58;
          boxes[0]!.anchorY = shelfLiftY - 24;
          boxes[1]!.anchorX = spanX * 0.58;
          boxes[1]!.anchorY = shelfLiftY + 24;
        } else {
          for (let i = 0; i < count; i++) {
            const box = boxes[i];
            if (!box) continue;
            const frac = i / (count - 1);
            box.anchorX = lerp(-spanX, spanX, frac);
            box.anchorY = shelfLiftY + (i % 2 === 0 ? -s.anchorStaggerYPx : s.anchorStaggerYPx);
          }
        }
      }
    }

    // Keep settled reading card dead-center on exact integer pixels across resize.
    if (activeCard) {
      activeCard.restLeft = Math.round((cachedStageWidth - cachedCardWidth) * 0.5);
      activeCard.restTop = Math.round((cachedStageHeight - cachedCardHeight) * 0.5);
      if (activeCard.layer === 'overlay') {
        activeCard.el.style.left = `${activeCard.restLeft}px`;
        activeCard.el.style.top = `${activeCard.restTop}px`;
      }
    }

    layoutTrayCards();
  }

  function resetCardHoverTilt(): void {
    isCardHovered = false;
    tiltActive = false;
    tiltTargetX = 0;
    tiltTargetY = 0;
    tiltCurrentX = 0;
    tiltCurrentY = 0;
    if (activeCard && state === 'reading') {
      activeCard.el.style.transform = 'none';
    }
  }

  function setTrayShadowState(opacity: number, scale: number): void {
    trayShadowEl.style.opacity = opacity.toFixed(3);
    trayShadowEl.style.transform = `perspective(900px) rotateX(${s.trayRotateXDeg}deg) scale(${scale.toFixed(3)})`;
  }

  function layoutTrayCards(): void {
    const trayScale = getTrayScale();
    const count = trayRecords.length;
    trayEl.classList.toggle('shelf-tray--has-cards', count > 0);

    const maxLayers = s.trayMaxOffsetLayers;
    const baseIndex = Math.max(0, count - maxLayers);

    for (let i = 0; i < count; i++) {
      const rec = trayRecords[i];
      if (!rec) continue;
      const isOffsetLayer = i >= baseIndex;
      const layer = isOffsetLayer ? i - baseIndex : 0;
      const offX = isOffsetLayer ? rec.offsetX : 0;
      const offY = -layer * s.trayOffsetYStepPx;
      const rot = isOffsetLayer ? rec.rotationDeg : 0;

      rec.el.style.zIndex = String(i + 1);
      rec.el.style.transform = `translate3d(${offX.toFixed(1)}px, ${offY.toFixed(1)}px, 0px) perspective(900px) rotateX(${s.trayRotateXDeg}deg) rotateZ(${rot.toFixed(2)}deg) scale(${trayScale.toFixed(4)})`;
    }

    if (state !== 'throwing') {
      if (count > 0) {
        setTrayShadowState(0.46, 0.94);
      } else {
        setTrayShadowState(0, 0.35);
      }
    }
  }

  function commitCardToTray(
    project: Project,
    homeBoxIndex: number,
    homeFolderIndex: number,
    offsetX: number,
    rotationDeg: number,
  ): void {
    const existingIdx = trayRecords.findIndex((item) => item.project.id === project.id);
    if (existingIdx !== -1) {
      const [existing] = trayRecords.splice(existingIdx, 1);
      existing?.el.remove();
    }

    const homeFolder = boxes[homeBoxIndex]?.folders[homeFolderIndex];
    if (homeFolder) {
      homeFolder.location = 'tray';
    }

    const cardBtn = createTrayCardButton(project, (projectId) => {
      requestReopenFromTray(projectId);
    });
    trayStackEl.appendChild(cardBtn);
    trayRecords.push({
      project,
      homeBoxIndex,
      homeFolderIndex,
      el: cardBtn,
      offsetX,
      rotationDeg,
    });

    layoutTrayCards();
  }

  function triggerDesktopCardScatter(card: ActiveShelfCard): void {
    if (!scatterCallback || card.scatteredOnCurrentOpen) return;
    const now = performance.now();
    if (now - card.lastScatterAtMs < cd.edgeScatterCooldownMs) return;
    card.lastScatterAtMs = now;
    card.scatteredOnCurrentOpen = true;

    const rect = card.el.getBoundingClientRect();
    scatterCallback({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    });
  }

  function fireBuildDustTowardBoxes(): void {
    if (!s.buildDust || !buildDustCallback || isTabHidden || !isNearViewport) return;
    const now = performance.now();
    if (now - lastBuildDustAtMs < 220) return;
    lastBuildDustAtMs = now;

    const stageRect = stageEl.getBoundingClientRect();
    const cx = stageRect.left + stageRect.width * 0.5;
    const cy = stageRect.top + stageRect.height * 0.5;

    for (const box of boxes) {
      buildDustCallback({
        x: cx + box.lastSlotX,
        y: cy + box.lastSlotY,
        count: s.buildDustCountPerBox,
      });
    }
  }

  function applyRevealProgress(rawProgress: number): void {
    const r = clamp(rawProgress, 0, 1);
    const prevReveal = revealProgress;
    revealProgress = r;

    if (r < 0.14) {
      buildDustStage1Fired = false;
      buildDustStage2Fired = false;
    } else if (r > prevReveal) {
      if (!buildDustStage1Fired && r >= 0.34) {
        buildDustStage1Fired = true;
        fireBuildDustTowardBoxes();
      } else if (!buildDustStage2Fired && r >= 0.68) {
        buildDustStage2Fired = true;
        fireBuildDustTowardBoxes();
      }
    }

    if (r >= 0.995) {
      revealLayerEl.style.transform = 'none';
      revealLayerEl.style.opacity = '1';
      revealLayerEl.style.filter = 'none';
      header.style.transform = 'none';
      header.style.opacity = '1';
    } else {
      const sc = lerp(s.revealInitialScale, 1, r);
      const ty = lerp(s.revealInitialOffsetYPx, 0, r);
      const bl = lerp(s.revealInitialBlurPx, 0, r);
      const hTy = lerp(s.revealHeaderOffsetYPx, 0, r);

      revealLayerEl.style.transform = `translate3d(0px, ${ty.toFixed(2)}px, 0px) scale(${sc.toFixed(4)})`;
      revealLayerEl.style.opacity = r.toFixed(3);
      revealLayerEl.style.filter = bl > 0.08 ? `blur(${bl.toFixed(2)}px)` : 'none';
      header.style.transform = `translate3d(0px, ${hTy.toFixed(2)}px, 0px)`;
      header.style.opacity = r.toFixed(3);
    }

    const nowInteractive = r >= s.revealInteractiveThreshold;
    if (nowInteractive !== wasRevealInteractive) {
      wasRevealInteractive = nowInteractive;
      if (!nowInteractive) {
        for (const box of boxes) {
          box.lidHover = 0;
        }
      }
      syncShelfChrome();
      if (nowInteractive) {
        scheduleNudgeCheck();
      }
    }
  }

  function syncShelfChrome(): void {
    const revealReady = revealProgress >= s.revealInteractiveThreshold;
    const hasSelectedBox =
      selectedIndex !== null &&
      state !== 'shelf' &&
      state !== 'deselecting' &&
      state !== 'resetting';
    const isReadingOrOpening = state === 'opening' || state === 'reading';
    const showBack = hasSelectedBox;
    const showReset =
      state !== 'resetting' &&
      (trayRecords.length > 0 || selectedIndex !== null || activeCard !== null);
    const showTray =
      state !== 'resetting' &&
      (selectedIndex !== null || trayRecords.length > 0 || state === 'throwing' || activeCard !== null);

    if (isReadingOrOpening) {
      hintEl.textContent = copy.cardOpenHint;
    } else if (hasSelectedBox) {
      hintEl.textContent = copy.selectedHint;
    } else if (trayRecords.length > 0) {
      hintEl.textContent = `${copy.shelfHint} · ${copy.shelfHintTraySuffix}`;
    } else {
      hintEl.textContent = copy.shelfHint;
    }

    backBtn.classList.toggle('shelf-back-btn--visible', showBack);
    backBtn.disabled = !showBack;
    backBtn.tabIndex = showBack ? 0 : -1;
    backBtn.setAttribute('aria-hidden', showBack ? 'false' : 'true');

    resetBtn.classList.toggle('shelf-reset-btn--visible', showReset);
    resetBtn.disabled = !showReset;
    resetBtn.tabIndex = showReset ? 0 : -1;
    resetBtn.setAttribute('aria-hidden', showReset ? 'false' : 'true');

    trayEl.classList.toggle('shelf-tray--visible', showTray);
    const trayInteractive = state !== 'resetting' && revealReady;
    for (const rec of trayRecords) {
      rec.el.disabled = !trayInteractive;
      rec.el.tabIndex = trayInteractive ? 0 : -1;
    }

    for (const box of boxes) {
      const isSelected =
        selectedIndex === box.index && state !== 'shelf' && state !== 'resetting';
      const isDimmed =
        selectedIndex !== null &&
        selectedIndex !== box.index &&
        state !== 'shelf' &&
        state !== 'deselecting' &&
        state !== 'resetting';
      const isSelectable = state === 'shelf' && revealReady;
      const isReadingDim = isSelected && isReadingOrOpening;

      box.slotEl.classList.toggle('shelf-box-slot--selectable', isSelectable);
      box.slotEl.classList.toggle('shelf-box-slot--selected', isSelected);
      box.slotEl.classList.toggle('shelf-box-slot--dimmed', isDimmed);
      box.slotEl.classList.toggle('shelf-box-slot--reading-dim', isReadingDim);
      if (!isDimmed) {
        box.slotEl.classList.remove('shelf-box-slot--blurred');
      }

      box.triggerBtn.setAttribute('aria-expanded', isSelected ? 'true' : 'false');
      box.triggerBtn.disabled = !isSelectable;
      box.triggerBtn.tabIndex = isSelectable ? 0 : -1;

      const tabsInteractive =
        selectedIndex === box.index &&
        (state === 'selected' ||
          state === 'reading' ||
          state === 'opening' ||
          state === 'throwing');
      for (const folder of box.folders) {
        const availableInBox = folder.location === 'box';
        const canClickTab = tabsInteractive && availableInBox;

        folder.tabBtn.tabIndex = canClickTab ? 0 : -1;
        folder.tabBtn.disabled = !canClickTab;
        folder.tabBtn.style.pointerEvents = canClickTab ? 'auto' : 'none';
        if (!canClickTab) {
          folder.el.classList.remove('archive-folder--hover', 'archive-folder--active');
        }
      }
    }

    if (activeCard) {
      const cardInteractive = state === 'reading';
      activeCard.closeBtn.disabled = !cardInteractive;
      activeCard.closeBtn.tabIndex = cardInteractive ? 0 : -1;
      if (cardInteractive) {
        activeCard.el.setAttribute('role', 'dialog');
        activeCard.el.setAttribute('aria-label', activeCard.project.title);
      } else {
        activeCard.el.removeAttribute('role');
        activeCard.el.removeAttribute('aria-label');
      }
    }
  }

  function renderActiveCardPullFrame(): void {
    if (!activeCard || state !== 'opening' || activeCard.source !== 'box') return;

    const box = boxes[activeCard.homeBoxIndex];
    if (!box) return;

    const t = clamp(cardPullDriver.t, 0, 1);

    if (t <= cd.liftPhaseEnd) {
      if (activeCard.layer !== 'box') {
        box.box3dEl.appendChild(activeCard.el);
        activeCard.layer = 'box';
        activeCard.el.style.left = '0px';
        activeCard.el.style.top = '0px';
        activeCard.el.classList.remove('shelf-open-card--overlay');
      }

      const u = easeOutCubic(clamp(t / cd.liftPhaseEnd, 0, 1));
      const y = lerp(activeCard.launchRisenY, s.cardLiftClearY, u);
      const tiltZ = lerp(activeCard.launchTiltDeg, 0, u);

      activeCard.el.style.transform = `translate3d(0px, ${y.toFixed(2)}px, ${activeCard.launchSlotZ.toFixed(1)}px) rotateZ(${tiltZ.toFixed(2)}deg) rotateY(180deg) scale(${s.folderInBoxScale})`;
      activeCard.el.style.pointerEvents = 'none';
      activeCard.frontEl.style.opacity = '1';
      activeCard.backEl.style.display = '';
      activeCard.backEl.style.opacity = '1';
      activeCard.el.classList.toggle('deck-card--active', t >= cd.edgeScatterTrigger);

      if (t >= cd.edgeScatterTrigger) {
        triggerDesktopCardScatter(activeCard);
      }
      return;
    }

    // Cached dimensions — zero DOM layout reads inside ticker!
    const stageW = cachedStageWidth;
    const stageH = cachedStageHeight;
    const cardW = cachedCardWidth;
    const cardH = cachedCardHeight;

    if (!activeCard.hasCapturedHandoff) {
      const localProj = projectFrom3dBox(
        0,
        1,
        box.lastRotX,
        box.lastRotY,
        0,
        s.cardLiftClearY,
        activeCard.launchSlotZ,
      );
      const persp = cd.cardPerspectivePx / Math.max(200, cd.cardPerspectivePx - localProj.z);
      activeCard.handoffStageX =
        stageW * 0.5 + box.lastSlotX + localProj.x * persp * box.lastSlotScale;
      activeCard.handoffStageY =
        stageH * 0.5 + box.lastSlotY + localProj.y * persp * box.lastSlotScale;
      activeCard.handoffRotX = box.lastRotX;
      activeCard.handoffRotY = box.lastRotY;
      activeCard.handoffScale = s.folderInBoxScale * box.lastSlotScale * persp;
      activeCard.hasCapturedHandoff = true;
    }

    if (activeCard.layer !== 'overlay') {
      overlayLayerEl.appendChild(activeCard.el);
      activeCard.layer = 'overlay';
      activeCard.restLeft = Math.round((stageW - cardW) * 0.5);
      activeCard.restTop = Math.round((stageH - cardH) * 0.5);
      activeCard.el.style.left = `${activeCard.restLeft}px`;
      activeCard.el.style.top = `${activeCard.restTop}px`;
      activeCard.el.classList.add('shelf-open-card--overlay');
    }

    const u = easeInOutCubic(clamp((t - cd.liftPhaseEnd) / (1 - cd.liftPhaseEnd), 0, 1));
    const restCenterX = activeCard.restLeft + cardW * 0.5;
    const restCenterY = activeCard.restTop + cardH * 0.5;
    const dx = lerp(activeCard.handoffStageX - restCenterX, 0, u);
    const dy = lerp(activeCard.handoffStageY - restCenterY, 0, u);
    const rX = lerp(activeCard.handoffRotX, 0, u);
    const rY = lerp(activeCard.handoffRotY, 0, u);
    const flipY = lerp(180, 0, u);
    const sc = lerp(activeCard.handoffScale, 1, u);

    activeCard.el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0px) perspective(${cd.cardPerspectivePx}px) rotateX(${rX.toFixed(2)}deg) rotateY(${rY.toFixed(2)}deg) rotateY(${flipY.toFixed(2)}deg) scale(${sc.toFixed(4)})`;
    activeCard.el.style.pointerEvents = 'none';
    activeCard.frontEl.style.opacity = '1';
    activeCard.backEl.style.display = '';
    activeCard.backEl.style.opacity = '1';
    activeCard.el.classList.add('deck-card--active');
  }

  function renderShelfFrame(): void {
    const t = orbitTimeSec;
    const cardFocusU = clamp(cardOpenFocusDriver.value, 0, 1);

    const selectedBottomOffset = lerp(
      s.selectedBottomOffsetPx,
      s.cardOpenBottomOffsetPx,
      cardFocusU,
    );
    const targetY = cachedStageHeight * 0.5 - selectedBottomOffset;
    const zoomScale = lerp(s.selectedZoom, s.cardOpenZoom, cardFocusU) * viewportScale;
    const folderRestY = getFolderRestLocalY();

    for (const box of boxes) {
      const o = box.orbit;

      const rawOrbitX =
        Math.sin(t * o.speedX1 + o.phaseX1) * o.rx1 +
        Math.sin(t * o.speedX2 + o.phaseX2) * o.rx2;
      const rawOrbitY =
        Math.sin(t * o.speedY1 + o.phaseY1) * o.ry1 +
        Math.sin(t * o.speedY2 + o.phaseY2) * o.ry2;

      const driftAmp = lerp(1, s.selectedDriftAmp, box.focus);
      const orbitX = rawOrbitX * driftAmp * viewportScale;
      const orbitY = rawOrbitY * driftAmp * viewportScale;

      const baseX = lerp(box.anchorX, 0, box.focus);
      const baseY = lerp(box.anchorY, targetY, box.focus);

      const breath = 1 + Math.sin(t * o.breathSpeed + o.breathPhase) * s.breathAmp * driftAmp;
      const focusScale = lerp(viewportScale, zoomScale, box.focus);
      const dimScale = lerp(1, s.dimmedScale, box.dim);
      const totalScale = focusScale * dimScale * breath;

      const swayAmp = lerp(1, s.selectedSwayAmp, box.focus);
      const isDimmed = box.dim > 0.05;
      const rotX = isDimmed
        ? box.lastRotX
        : s.baseRotateXDeg + Math.sin(t * o.swaySpeedX + o.swayPhaseX) * s.swayRotateXDeg * swayAmp;
      const rotY = isDimmed
        ? box.lastRotY
        : s.baseRotateYDeg + Math.sin(t * o.swaySpeedY + o.swayPhaseY) * s.swayRotateYDeg * swayAmp;

      const slotX = baseX + orbitX;
      const slotY = baseY + orbitY + box.nudgeY;

      box.lastSlotX = slotX;
      box.lastSlotY = slotY;
      box.lastSlotScale = totalScale;

      // Pure transform writes; freeze internal 3D sway on dimmed boxes so browser caches blur layer.
      box.slotEl.style.transform = `translate3d(${slotX.toFixed(2)}px, ${slotY.toFixed(2)}px, 0px) scale3d(${totalScale.toFixed(4)}, ${totalScale.toFixed(4)}, 1)`;
      if (!isDimmed) {
        box.lastRotX = rotX;
        box.lastRotY = rotY;
        box.box3dEl.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
      }

      // Update back-hinged lid angle (only write CSS var when changed).
      const effectiveLidDeg = box.lidAngle + (box.focus < 0.02 ? box.lidHover : 0);
      if (Math.abs(effectiveLidDeg - box.lastLidDeg) > 0.01) {
        box.lidEl.style.setProperty('--lid-angle', `${effectiveLidDeg.toFixed(2)}deg`);
        box.lastLidDeg = effectiveLidDeg;
      }

      const nextZ = box.focus > 0.01 ? '30' : String(10 + box.index);
      if (box.lastZIndex !== nextZ) {
        box.slotEl.style.zIndex = nextZ;
        box.lastZIndex = nextZ;
      }

      // Archive folders inside box: invisible while lid is closed or card is not in 'box'.
      const lidAllowsInterior = box.lidAngle > 6;
      for (const folder of box.folders) {
        const r = clamp(folder.rise, 0, 1);
        const shouldHide = folder.location !== 'box' || !lidAllowsInterior || r <= 0.002;
        if (shouldHide) {
          if (!folder.lastHidden) {
            folder.el.style.opacity = '0';
            folder.el.style.visibility = 'hidden';
            folder.el.style.transform = `translate3d(0px, ${folderRestY.toFixed(1)}px, ${folder.currentZ.toFixed(1)}px) rotateZ(${folder.tiltDeg}deg) rotateY(180deg) scale(${s.folderInBoxScale})`;
            folder.lastHidden = true;
          }
        } else {
          const y = lerp(folderRestY, folder.currentY, r) - folder.hoverLift;
          const folderOpacity = clamp(r / 0.22, 0, 1);
          folder.lastHidden = false;
          folder.el.style.visibility = 'visible';
          folder.el.style.opacity = folderOpacity.toFixed(3);
          folder.el.style.transform = `translate3d(0px, ${y.toFixed(2)}px, ${folder.currentZ.toFixed(1)}px) rotateZ(${folder.tiltDeg.toFixed(2)}deg) rotateY(180deg) scale(${s.folderInBoxScale})`;
        }
      }
    }

    if (state === 'opening' && activeCard?.source === 'box') {
      renderActiveCardPullFrame();
    }
  }

  function killActiveTimeline(): void {
    activeTimeline?.kill();
    activeTimeline = null;
  }

  function removeActiveCardElement(): void {
    resetCardHoverTilt();
    if (activeCard) {
      activeCard.el.remove();
      activeCard = null;
    }
  }

  function settleActiveReadingCard(): void {
    if (!activeCard) return;

    activeCard.restLeft = Math.round((cachedStageWidth - cachedCardWidth) * 0.5);
    activeCard.restTop = Math.round((cachedStageHeight - cachedCardHeight) * 0.5);

    if (activeCard.layer !== 'overlay') {
      overlayLayerEl.appendChild(activeCard.el);
      activeCard.layer = 'overlay';
    }
    activeCard.el.classList.remove('shelf-open-card--animating');
    activeCard.el.classList.add(
      'shelf-open-card--overlay',
      'shelf-open-card--settled',
      'deck-card--active',
    );
    activeCard.el.style.left = `${activeCard.restLeft}px`;
    activeCard.el.style.top = `${activeCard.restTop}px`;
    activeCard.el.style.transform = 'none';
    activeCard.el.style.opacity = '1';
    activeCard.el.style.willChange = 'auto';
    activeCard.el.style.pointerEvents = 'auto';
    activeCard.frontEl.style.opacity = '1';
    activeCard.backEl.style.display = 'none';
  }

  function attachReadingCardListeners(cardEl: HTMLElement): void {
    cardEl.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
    });

    cardEl.addEventListener('pointermove', (event: PointerEvent) => {
      if (state !== 'reading' || event.pointerType !== 'mouse') return;
      const rect = cardEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      const ny = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      isCardHovered = true;
      tiltActive = true;
      tiltTargetX = -ny * s.cardHoverTiltMaxDeg;
      tiltTargetY = nx * s.cardHoverTiltMaxDeg;
    });

    cardEl.addEventListener('pointerleave', () => {
      isCardHovered = false;
      tiltTargetX = 0;
      tiltTargetY = 0;
    });
  }

  function runQueuedActionAfterIdle(): void {
    const nextAction = queuedAction;
    queuedAction = null;
    if (!nextAction) return;

    if (nextAction.type === 'open-folder') {
      beginOpenFolder(nextAction.folderIndex);
    } else if (nextAction.type === 'reopen-tray') {
      beginReopenFromTray(nextAction.projectId);
    } else if (nextAction.type === 'deselect-box') {
      beginDeselectBox(nextAction.restoreFocus);
    } else if (nextAction.type === 'select-box') {
      if (selectedIndex === null) {
        beginSelectBox(nextAction.index);
      } else if (nextAction.index !== selectedIndex) {
        queuedAction = nextAction;
        beginDeselectBox(false);
      }
    }
  }

  function beginSelectBox(index: number): void {
    const targetBox = boxes[index];
    if (!targetBox) return;

    userInteracted = true;
    cancelNudge();
    killActiveTimeline();
    killGapTweens();
    state = 'selecting';
    selectedIndex = index;
    queuedAction = null;

    // Clear closed-box hover offset before opening the lid cleanly.
    for (const box of boxes) {
      gsap.killTweensOf(box, 'lidHover');
      box.lidHover = 0;
    }

    computeArchiveTargetsForBox(targetBox, true);
    for (const folder of targetBox.folders) {
      folder.rise = 0;
      folder.hoverLift = 0;
    }

    syncShelfChrome();
    liveRegion.announce(`${targetBox.group.category.label} ${copy.openedAnnouncementSuffix}`);

    const inBoxFolders = targetBox.folders.filter((f) => f.location === 'box');

    const tl = gsap.timeline({
      onUpdate: renderShelfFrame,
      onComplete: () => {
        if (state !== 'selecting' || selectedIndex !== index) return;
        activeTimeline = null;
        state = 'selected';
        targetBox.focus = 1;
        targetBox.dim = 0;
        targetBox.lidAngle = s.lidOpenAngleDeg;
        for (const box of boxes) {
          if (box.index !== index) {
            box.focus = 0;
            box.dim = 1;
          }
        }
        for (const folder of inBoxFolders) {
          folder.rise = 1;
        }
        syncShelfChrome();
        renderShelfFrame();
        runQueuedActionAfterIdle();
      },
    });

    tl.to(
      targetBox,
      {
        focus: 1,
        dim: 0,
        duration: s.selectDurationSec,
        ease: 'power3.inOut',
      },
      0,
    );

    // Lid opens ~1s rotating back to ~112deg with slight overshoot (117deg) and smooth settle.
    const overshootDur = s.lidOpenDurationSec * 0.74;
    const settleDur = s.lidOpenDurationSec - overshootDur;
    tl.to(
      targetBox,
      {
        lidAngle: s.lidOpenOvershootDeg,
        duration: overshootDur,
        ease: 'power2.inOut',
      },
      0.06,
    );
    tl.to(
      targetBox,
      {
        lidAngle: s.lidOpenAngleDeg,
        duration: settleDur,
        ease: 'power2.inOut',
      },
      0.06 + overshootDur,
    );

    const others = boxes.filter((b) => b.index !== index);
    clearBlurStaggerTimers();
    if (others.length > 0) {
      // Stagger blur one box at a time so at most one filter rasterization runs per frame.
      others.forEach((other, order) => {
        const id = window.setTimeout(() => {
          if (
            selectedIndex === index &&
            state !== 'shelf' &&
            state !== 'deselecting' &&
            state !== 'resetting'
          ) {
            other.slotEl.classList.add('shelf-box-slot--blurred');
          }
        }, 70 + order * 85);
        blurStaggerTimers.push(id);
      });

      tl.to(
        others,
        {
          focus: 0,
          dim: 1,
          duration: s.selectDurationSec,
          ease: 'power2.inOut',
        },
        0,
      );
    }

    // Folders rise staggered (~60ms) only once lid has lifted clear, so they never clip the lid.
    inBoxFolders.forEach((folder, rank) => {
      tl.to(
        folder,
        {
          rise: 1,
          duration: s.archiveRiseDurationSec,
          ease: 'power3.out',
        },
        0.48 + rank * s.archiveRiseStaggerSec,
      );
    });

    activeTimeline = tl;
  }

  function beginOpenFolder(folderIndex: number): void {
    if (selectedIndex === null) return;
    const box = boxes[selectedIndex];
    const folder = box?.folders[folderIndex];
    if (!box || !folder || folder.location !== 'box') return;

    killActiveTimeline();
    removeActiveCardElement();

    // Single-location invariant: folder physically leaves its box slot right now.
    const launchSlotZ = folder.currentZ;
    const launchRisenY = folder.currentY - folder.hoverLift;
    const launchTiltDeg = folder.tiltDeg;

    gsap.killTweensOf(folder);
    folder.location = 'reading';
    folder.hoverLift = 0;
    folder.el.classList.remove('archive-folder--hover', 'archive-folder--active');
    folder.el.style.opacity = '0';
    folder.el.style.visibility = 'hidden';
    folder.lastHidden = true;

    // Remaining folders in the box smoothly shift forward to close the gap (~0.5s).
    animateArchiveGapClosure(box);

    state = 'opening';
    queuedAction = null;
    cardPullDriver.t = 0;
    liveRegion.announce(`${folder.project.title} ${copy.openedAnnouncementSuffix}`);

    const created = createDesktopProjectCardElement(folder.project, () => {
      requestThrowCard(true);
    });
    attachReadingCardListeners(created.el);

    activeCard = {
      el: created.el,
      frontEl: created.frontEl,
      backEl: created.backEl,
      closeBtn: created.closeBtn,
      project: folder.project,
      homeBoxIndex: box.index,
      homeFolderIndex: folder.folderIndex,
      source: 'box',
      layer: 'box',
      scatteredOnCurrentOpen: false,
      lastScatterAtMs: 0,
      hasCapturedHandoff: false,
      handoffStageX: 0,
      handoffStageY: 0,
      handoffRotX: box.lastRotX,
      handoffRotY: box.lastRotY,
      handoffScale: s.folderInBoxScale,
      launchSlotZ,
      launchRisenY,
      launchTiltDeg,
      restLeft: Math.round((cachedStageWidth - cachedCardWidth) * 0.5),
      restTop: Math.round((cachedStageHeight - cachedCardHeight) * 0.5),
    };

    box.box3dEl.appendChild(activeCard.el);
    syncShelfChrome();
    renderShelfFrame();

    const tl = gsap.timeline({
      onUpdate: renderShelfFrame,
      onComplete: () => {
        if (state !== 'opening' || !activeCard) return;
        activeTimeline = null;
        cardPullDriver.t = 1;
        cardOpenFocusDriver.value = 1;
        state = 'reading';
        settleActiveReadingCard();
        syncShelfChrome();
        renderShelfFrame();
        processQueuedAfterReading();
      },
    });

    tl.to(
      cardPullDriver,
      {
        t: 1,
        duration: cd.openDurationSec,
        ease: 'power2.inOut',
      },
      0,
    );

    tl.to(
      cardOpenFocusDriver,
      {
        value: 1,
        duration: cd.openDurationSec * 0.72,
        ease: 'power2.inOut',
      },
      0,
    );

    activeTimeline = tl;
  }

  function beginReopenFromTray(projectId: string): void {
    const recIdx = trayRecords.findIndex((item) => item.project.id === projectId);
    if (recIdx === -1) return;
    const [trayRec] = trayRecords.splice(recIdx, 1);
    if (!trayRec) return;

    userInteracted = true;
    cancelNudge();
    killActiveTimeline();
    removeActiveCardElement();

    // Measure card's starting tray center before removing it from tray stack.
    const stageRect = stageEl.getBoundingClientRect();
    const trayCardRect = trayRec.el.getBoundingClientRect();
    const startCenterX =
      trayCardRect.width > 0
        ? trayCardRect.left - stageRect.left + trayCardRect.width * 0.5
        : cachedStageWidth - s.trayRightInsetPx - 102;
    const startCenterY =
      trayCardRect.height > 0
        ? trayCardRect.top - stageRect.top + trayCardRect.height * 0.5
        : cachedStageHeight - s.trayBottomInsetPx - 56;
    const startRotZ = trayRec.rotationDeg;
    const startScale = getTrayScale();

    trayRec.el.remove();
    layoutTrayCards();

    const homeFolder = boxes[trayRec.homeBoxIndex]?.folders[trayRec.homeFolderIndex];
    if (homeFolder) {
      homeFolder.location = 'reading';
    }

    state = 'opening';
    queuedAction = null;
    liveRegion.announce(`${trayRec.project.title} ${copy.openedAnnouncementSuffix}`);

    const created = createDesktopProjectCardElement(trayRec.project, () => {
      requestThrowCard(true);
    });
    attachReadingCardListeners(created.el);

    const restLeft = Math.round((cachedStageWidth - cachedCardWidth) * 0.5);
    const restTop = Math.round((cachedStageHeight - cachedCardHeight) * 0.5);
    const restCenterX = restLeft + cachedCardWidth * 0.5;
    const restCenterY = restTop + cachedCardHeight * 0.5;

    activeCard = {
      el: created.el,
      frontEl: created.frontEl,
      backEl: created.backEl,
      closeBtn: created.closeBtn,
      project: trayRec.project,
      homeBoxIndex: trayRec.homeBoxIndex,
      homeFolderIndex: trayRec.homeFolderIndex,
      source: 'tray',
      layer: 'overlay',
      scatteredOnCurrentOpen: true,
      lastScatterAtMs: 0,
      hasCapturedHandoff: true,
      handoffStageX: startCenterX,
      handoffStageY: startCenterY,
      handoffRotX: s.trayRotateXDeg,
      handoffRotY: 0,
      handoffScale: startScale,
      launchSlotZ: 0,
      launchRisenY: 0,
      launchTiltDeg: 0,
      restLeft,
      restTop,
    };

    activeCard.el.classList.add('shelf-open-card--overlay', 'deck-card--active');
    activeCard.el.style.left = `${restLeft}px`;
    activeCard.el.style.top = `${restTop}px`;
    activeCard.el.style.pointerEvents = 'none';
    activeCard.backEl.style.display = 'none';
    overlayLayerEl.appendChild(activeCard.el);

    syncShelfChrome();

    const startDx = startCenterX - restCenterX;
    const startDy = startCenterY - restCenterY;
    const apexY = Math.min(startDy, 0) - 76;

    const fly = {
      x: startDx,
      y: startDy,
      rotX: s.trayRotateXDeg,
      rotZ: startRotZ,
      scale: startScale,
    };

    const applyFlyFrame = (): void => {
      if (!activeCard) return;
      activeCard.el.style.transform = `translate3d(${fly.x.toFixed(2)}px, ${fly.y.toFixed(2)}px, 0px) perspective(950px) rotateX(${fly.rotX.toFixed(2)}deg) rotateZ(${fly.rotZ.toFixed(2)}deg) scale(${fly.scale.toFixed(4)})`;
      renderShelfFrame();
    };

    applyFlyFrame();

    const dur = s.reopenDurationSec;
    const riseDur = dur * 0.45;
    const landDur = dur - riseDur;

    const tl = gsap.timeline({
      onUpdate: applyFlyFrame,
      onComplete: () => {
        if (state !== 'opening' || !activeCard) return;
        activeTimeline = null;
        if (selectedIndex !== null) {
          cardOpenFocusDriver.value = 1;
        }
        state = 'reading';
        settleActiveReadingCard();
        syncShelfChrome();
        renderShelfFrame();
        processQueuedAfterReading();
      },
    });

    tl.to(fly, { x: 0, duration: dur, ease: 'none' }, 0);
    tl.to(fly, { y: apexY, duration: riseDur, ease: 'power2.out' }, 0);
    tl.to(fly, { y: 0, duration: landDur, ease: 'power2.inOut' }, riseDur);
    tl.to(fly, { rotX: 0, rotZ: 0, scale: 1, duration: dur, ease: 'power2.out' }, 0);

    if (selectedIndex !== null) {
      tl.to(
        cardOpenFocusDriver,
        {
          value: 1,
          duration: dur * 0.78,
          ease: 'power2.inOut',
        },
        0,
      );
    }

    activeTimeline = tl;
  }

  function processQueuedAfterReading(): void {
    const nextAction = queuedAction;
    queuedAction = null;
    if (!nextAction) return;

    if (nextAction.type === 'open-folder') {
      if (
        selectedIndex !== null &&
        boxes[selectedIndex]?.folders[nextAction.folderIndex]?.location === 'box'
      ) {
        queuedAction = nextAction;
        beginThrowCardToTray(false, true);
      }
    } else if (nextAction.type === 'reopen-tray') {
      queuedAction = nextAction;
      beginThrowCardToTray(false, selectedIndex !== null);
    } else if (nextAction.type === 'throw-card') {
      beginThrowCardToTray(nextAction.restoreFocus, false);
    } else if (nextAction.type === 'deselect-box') {
      queuedAction = nextAction;
      beginThrowCardToTray(false, false);
    }
  }

  function beginThrowCardToTray(restoreFocus: boolean, keepBoxTuckedForSwitch: boolean): void {
    if (!activeCard) {
      state = selectedIndex !== null ? 'selected' : 'shelf';
      syncShelfChrome();
      return;
    }

    const throwingCard = activeCard;
    const homeBoxIndex = throwingCard.homeBoxIndex;
    const homeFolderIndex = throwingCard.homeFolderIndex;

    killActiveTimeline();
    resetCardHoverTilt();
    state = 'throwing';
    syncShelfChrome();

    const stageRect = stageEl.getBoundingClientRect();
    const trayRect = trayEl.getBoundingClientRect();
    const cardW = cachedCardWidth;
    const cardH = cachedCardHeight;
    const trayScale = getTrayScale();

    if (throwingCard.layer !== 'overlay') {
      overlayLayerEl.appendChild(throwingCard.el);
      throwingCard.layer = 'overlay';
      throwingCard.restLeft = Math.round((cachedStageWidth - cardW) * 0.5);
      throwingCard.restTop = Math.round((cachedStageHeight - cardH) * 0.5);
      throwingCard.el.style.left = `${throwingCard.restLeft}px`;
      throwingCard.el.style.top = `${throwingCard.restTop}px`;
    }

    throwingCard.el.classList.remove('shelf-open-card--settled', 'deck-card--active');
    throwingCard.el.classList.add('shelf-open-card--animating', 'shelf-open-card--overlay');
    throwingCard.el.style.pointerEvents = 'none';
    throwingCard.backEl.style.display = 'none';

    const startCenterX = throwingCard.restLeft + cardW * 0.5;
    const startCenterY = throwingCard.restTop + cardH * 0.5;

    // Alternating side bias inside +-10px so stacked layers are clearly visible on the tray.
    const sign = traySpreadCounter % 2 === 0 ? 1 : -1;
    traySpreadCounter += 1;
    const landOffX = sign * randRange(2.5, s.trayOffsetXRangePx);
    const nextLayer = Math.min(trayRecords.length, s.trayMaxOffsetLayers - 1);
    const landOffY = -nextLayer * s.trayOffsetYStepPx;
    const landRot = sign * randRange(2.2, s.trayRotationRangeDeg);
    const spinExtra = sign * randRange(s.throwFlightSpinMinDeg, s.throwFlightSpinMaxDeg);

    const trayCenterStageX =
      trayRect.width > 0
        ? trayRect.left - stageRect.left + trayRect.width * 0.5
        : cachedStageWidth - s.trayRightInsetPx - 102;
    const trayCenterStageY =
      trayRect.height > 0
        ? trayRect.top - stageRect.top + trayRect.height * 0.5
        : cachedStageHeight - s.trayBottomInsetPx - 56;

    const targetDx = trayCenterStageX + landOffX - startCenterX;
    const targetDy = trayCenterStageY + landOffY - startCenterY;

    const landViewportX = stageRect.left + trayCenterStageX + landOffX;
    const landViewportY = stageRect.top + trayCenterStageY + landOffY;

    const hopDur = s.throwHopDurationSec;
    const arcDur = s.throwArcDurationSec;
    const settleDur = s.throwSettleDurationSec;
    const arcUpDur = arcDur * 0.42;
    const arcDownDur = arcDur - arcUpDur;

    const hopDx = targetDx * 0.12;
    const hopDy = -s.throwHopPx;
    const apexDy = Math.min(hopDy, targetDy) - s.throwApexLiftPx;

    const phys = {
      x: 0,
      y: 0,
      rotX: 0,
      rotZ: 0,
      scale: 1,
      shadowOpacity: trayRecords.length > 0 ? 0.44 : 0.04,
      shadowScale: trayRecords.length > 0 ? 0.92 : 0.34,
    };

    const applyThrowFrame = (): void => {
      throwingCard.el.style.transform = `translate3d(${phys.x.toFixed(2)}px, ${phys.y.toFixed(2)}px, 0px) perspective(900px) rotateX(${phys.rotX.toFixed(2)}deg) rotateZ(${phys.rotZ.toFixed(2)}deg) scale(${phys.scale.toFixed(4)})`;
      setTrayShadowState(phys.shadowOpacity, phys.shadowScale);
      renderShelfFrame();
    };

    const tl = gsap.timeline({
      onUpdate: applyThrowFrame,
      onComplete: () => {
        if (state !== 'throwing') return;
        activeTimeline = null;

        const landedProject = throwingCard.project;
        removeActiveCardElement();
        commitCardToTray(landedProject, homeBoxIndex, homeFolderIndex, landOffX, landRot);

        state = selectedIndex !== null ? 'selected' : 'shelf';
        syncShelfChrome();
        renderShelfFrame();

        if (queuedAction !== null) {
          runQueuedActionAfterIdle();
        } else if (restoreFocus) {
          const box = selectedIndex !== null ? boxes[selectedIndex] : null;
          const nextInBox = box?.folders.find((f) => f.location === 'box');
          if (nextInBox) {
            nextInBox.tabBtn.focus({ preventScroll: true });
          } else if (selectedIndex !== null) {
            backBtn.focus({ preventScroll: true });
          } else {
            const topTray = trayRecords[trayRecords.length - 1];
            topTray?.el.focus({ preventScroll: true });
          }
        }
      },
    });

    // Phase 1: short upward hop (~12% horizontal travel, -28px Y).
    tl.to(
      phys,
      {
        x: hopDx,
        y: hopDy,
        scale: 0.97,
        rotZ: spinExtra * 0.28,
        duration: hopDur,
        ease: 'power2.out',
      },
      0,
    );

    // Phase 2: parabolic arc — x strictly linear, y power2.out up to apex then power2.in down.
    tl.to(phys, { x: targetDx, duration: arcDur, ease: 'none' }, hopDur);
    tl.to(phys, { y: apexDy, duration: arcUpDur, ease: 'power2.out' }, hopDur);
    tl.to(phys, { y: targetDy, duration: arcDownDur, ease: 'power2.in' }, hopDur + arcUpDur);
    tl.to(phys, { scale: trayScale, duration: arcDur, ease: 'power1.inOut' }, hopDur);

    // Mid-flight spin into resting angle.
    tl.to(
      phys,
      { rotZ: landRot + spinExtra, duration: arcDur * 0.56, ease: 'power1.out' },
      hopDur,
    );
    tl.to(
      phys,
      { rotZ: landRot, duration: arcDur * 0.44, ease: 'power2.inOut' },
      hopDur + arcDur * 0.56,
    );

    // Tilt flat toward tray angle (60deg) during the last ~40% of flight.
    const tiltStart = hopDur + arcDur * 0.58;
    const tiltDur = arcDur * 0.42;
    tl.to(phys, { rotX: s.trayRotateXDeg, duration: tiltDur, ease: 'power2.inOut' }, tiltStart);

    // Contact shadow grows on the tray as the card approaches.
    tl.to(
      phys,
      {
        shadowOpacity: 0.86,
        shadowScale: 1,
        duration: arcDownDur + 0.06,
        ease: 'power2.in',
      },
      hopDur + arcUpDur * 0.65,
    );

    // Touchdown moment: fire tiny grayscale pixel landing puff (config flag landDust: true).
    const touchdownTime = hopDur + arcDur;
    tl.call(
      () => {
        if (s.landDust && trayLandDustCallback && !isTabHidden && isNearViewport) {
          trayLandDustCallback({
            x: landViewportX,
            y: landViewportY,
            count: s.landDustCount,
          });
        }
      },
      [],
      touchdownTime,
    );

    // Phase 3: tiny damped physical settle (2-3px bounce over ~0.24s).
    tl.to(
      phys,
      {
        y: targetDy + 3,
        scale: trayScale * 1.025,
        duration: settleDur * 0.34,
        ease: 'power2.out',
      },
      touchdownTime,
    );
    tl.to(
      phys,
      {
        y: targetDy - 1.5,
        scale: trayScale * 0.992,
        duration: settleDur * 0.33,
        ease: 'power2.inOut',
      },
      touchdownTime + settleDur * 0.34,
    );
    tl.to(
      phys,
      {
        y: targetDy,
        scale: trayScale,
        shadowOpacity: 0.48,
        shadowScale: 0.94,
        duration: settleDur * 0.33,
        ease: 'power2.out',
      },
      touchdownTime + settleDur * 0.67,
    );

    if (!keepBoxTuckedForSwitch && selectedIndex !== null) {
      tl.to(
        cardOpenFocusDriver,
        {
          value: 0,
          duration: Math.min(0.55, hopDur + arcDur),
          ease: 'power2.inOut',
        },
        0.08,
      );
    }

    activeTimeline = tl;
  }

  function beginDeselectBox(restoreFocus: boolean): void {
    if (selectedIndex === null) {
      state = 'shelf';
      cardOpenFocusDriver.value = 0;
      syncShelfChrome();
      renderShelfFrame();
      return;
    }

    const currentIdx = selectedIndex;
    const currentBox = boxes[currentIdx];
    clearBlurStaggerTimers();
    killActiveTimeline();
    killGapTweens();
    removeActiveCardElement();
    state = 'deselecting';
    syncShelfChrome();
    liveRegion.announce(copy.backToBoxesAnnouncement);

    const tl = gsap.timeline({
      onUpdate: renderShelfFrame,
      onComplete: () => {
        if (state !== 'deselecting') return;
        activeTimeline = null;

        cardOpenFocusDriver.value = 0;
        for (const box of boxes) {
          box.focus = 0;
          box.dim = 0;
          box.lidAngle = 0;
          box.lidHover = 0;
          for (const folder of box.folders) {
            folder.rise = 0;
            folder.hoverLift = 0;
          }
        }

        selectedIndex = null;
        state = 'shelf';
        syncShelfChrome();
        renderShelfFrame();

        const nextAction = queuedAction;
        queuedAction = null;
        if (nextAction?.type === 'select-box') {
          beginSelectBox(nextAction.index);
        } else if (nextAction?.type === 'reopen-tray') {
          beginReopenFromTray(nextAction.projectId);
        } else if (restoreFocus && currentBox) {
          currentBox.triggerBtn.focus({ preventScroll: true });
        }
      },
    });

    // Lower visible in-box folders first so they never clip through the closing lid.
    let lidCloseStart = 0.04;
    if (currentBox) {
      const inBox = currentBox.folders.filter((f) => f.location === 'box');
      const count = inBox.length;
      inBox.forEach((folder, rank) => {
        const reverseOrder = count - 1 - rank;
        tl.to(
          folder,
          {
            rise: 0,
            hoverLift: 0,
            duration: s.archiveLowerDurationSec,
            ease: 'power2.in',
          },
          reverseOrder * s.archiveLowerStaggerSec,
        );
      });
      if (count > 0) {
        lidCloseStart = Math.min(0.24, s.archiveLowerDurationSec * 0.65);
      }

      // Close lid with short ease-in + tiny physical settle bounce.
      tl.to(
        currentBox,
        {
          lidAngle: 0,
          duration: s.lidCloseDurationSec,
          ease: 'power2.in',
        },
        lidCloseStart,
      );
      tl.to(
        currentBox,
        {
          lidAngle: 2.2,
          duration: s.lidCloseSettleDurationSec * 0.45,
          ease: 'power2.out',
        },
        lidCloseStart + s.lidCloseDurationSec,
      );
      tl.to(
        currentBox,
        {
          lidAngle: 0,
          duration: s.lidCloseSettleDurationSec * 0.55,
          ease: 'power2.in',
        },
        lidCloseStart + s.lidCloseDurationSec + s.lidCloseSettleDurationSec * 0.45,
      );
    }

    tl.to(
      cardOpenFocusDriver,
      {
        value: 0,
        duration: s.deselectDurationSec,
        ease: 'power2.inOut',
      },
      0,
    );

    tl.to(
      boxes,
      {
        focus: 0,
        dim: 0,
        duration: s.deselectDurationSec,
        ease: 'power2.inOut',
      },
      lidCloseStart + 0.08,
    );

    activeTimeline = tl;
  }

  function beginResetAll(): void {
    if (state === 'resetting') return;
    if (state === 'shelf' && trayRecords.length === 0 && selectedIndex === null && !activeCard) {
      return;
    }

    userInteracted = true;
    cancelNudge();
    clearBlurStaggerTimers();
    killActiveTimeline();
    killGapTweens();
    cleanupResetFlyEls();
    queuedAction = null;

    const currentBox = selectedIndex !== null ? boxes[selectedIndex] : null;
    const stageRect = stageEl.getBoundingClientRect();
    const trayScale = getTrayScale();

    // Collect every card outside its box (open reading card + all tray cards) to fly home cleanly <= 0.58s.
    interface ResetReturnItem {
      readonly el: HTMLElement;
      readonly homeBoxIndex: number;
      readonly startX: number;
      readonly startY: number;
      readonly startRotX: number;
      readonly startRotZ: number;
      readonly startScale: number;
      u: number;
    }

    const returnItems: ResetReturnItem[] = [];

    if (activeCard) {
      const cardRect = activeCard.el.getBoundingClientRect();
      const flyEl = createResetFlyCardElement(activeCard.project);
      overlayLayerEl.appendChild(flyEl);
      resetFlyEls.push(flyEl);

      returnItems.push({
        el: flyEl,
        homeBoxIndex: activeCard.homeBoxIndex,
        startX:
          cardRect.width > 0
            ? cardRect.left - stageRect.left + cardRect.width * 0.5
            : cachedStageWidth * 0.5,
        startY:
          cardRect.height > 0
            ? cardRect.top - stageRect.top + cardRect.height * 0.5
            : cachedStageHeight * 0.5,
        startRotX: 0,
        startRotZ: 0,
        startScale: 1,
        u: 0,
      });

      removeActiveCardElement();
    }

    // Pop newest tray cards first so they peel off the top cleanly in stagger order.
    while (trayRecords.length > 0) {
      const rec = trayRecords.pop();
      if (!rec) continue;
      const recRect = rec.el.getBoundingClientRect();
      rec.el.remove();

      const flyEl = createResetFlyCardElement(rec.project);
      overlayLayerEl.appendChild(flyEl);
      resetFlyEls.push(flyEl);

      returnItems.push({
        el: flyEl,
        homeBoxIndex: rec.homeBoxIndex,
        startX:
          recRect.width > 0
            ? recRect.left - stageRect.left + recRect.width * 0.5
            : cachedStageWidth - s.trayRightInsetPx - 102,
        startY:
          recRect.height > 0
            ? recRect.top - stageRect.top + recRect.height * 0.5
            : cachedStageHeight - s.trayBottomInsetPx - 56,
        startRotX: s.trayRotateXDeg,
        startRotZ: rec.rotationDeg,
        startScale: trayScale,
        u: 0,
      });
    }

    layoutTrayCards();
    state = 'resetting';
    syncShelfChrome();
    liveRegion.announce(copy.backToBoxesAnnouncement);

    const updateResetFlyers = (): void => {
      renderShelfFrame();
      for (const item of returnItems) {
        const homeBox = boxes[item.homeBoxIndex];
        const targetX = cachedStageWidth * 0.5 + (homeBox?.lastSlotX ?? 0);
        const targetY = cachedStageHeight * 0.5 + (homeBox?.lastSlotY ?? 0) - 34;

        const u = clamp(item.u, 0, 1);
        const x = lerp(item.startX, targetX, u);
        // Gentle reversed arc lifting slightly before shrinking into the box rim.
        const arcLift = Math.sin(u * Math.PI) * 56;
        const y = lerp(item.startY, targetY, u) - arcLift;
        const sc = lerp(item.startScale, 0.16, easeInOutCubic(u));
        const rx = lerp(item.startRotX, 18, u);
        const rz = lerp(item.startRotZ, 0, u);
        const op = u < 0.72 ? 1 : clamp(1 - (u - 0.72) / 0.28, 0, 1);

        item.el.style.left = `${x.toFixed(1)}px`;
        item.el.style.top = `${y.toFixed(1)}px`;
        item.el.style.opacity = op.toFixed(3);
        item.el.style.transform = `perspective(900px) rotateX(${rx.toFixed(1)}deg) rotateZ(${rz.toFixed(1)}deg) scale(${sc.toFixed(4)})`;
      }
    };

    const totalBudget = s.resetMaxTotalDurationSec;
    const tl = gsap.timeline({
      onUpdate: updateResetFlyers,
      onComplete: () => {
        activeTimeline = null;
        cleanupResetFlyEls();

        // Restore every single project folder back into its home box archive stack.
        for (const box of boxes) {
          box.focus = 0;
          box.dim = 0;
          box.lidAngle = 0;
          box.lidHover = 0;
          for (const folder of box.folders) {
            gsap.killTweensOf(folder);
            folder.location = 'box';
            folder.rise = 0;
            folder.hoverLift = 0;
            folder.lastHidden = false;
          }
          computeArchiveTargetsForBox(box, true);
        }

        cardOpenFocusDriver.value = 0;
        selectedIndex = null;
        state = 'shelf';
        syncShelfChrome();
        renderShelfFrame();
      },
    });

    if (returnItems.length > 0) {
      const flyDur = Math.min(0.38, totalBudget * 0.68);
      const staggerSpan = Math.max(0, totalBudget - flyDur);
      const stagger =
        returnItems.length <= 1
          ? 0
          : Math.min(0.045, staggerSpan / (returnItems.length - 1));

      returnItems.forEach((item, i) => {
        tl.to(
          item,
          {
            u: 1,
            duration: flyDur,
            ease: 'power2.inOut',
          },
          i * stagger,
        );
      });
    }

    if (currentBox) {
      const inBox = currentBox.folders.filter((f) => f.location === 'box');
      inBox.forEach((folder) => {
        tl.to(folder, { rise: 0, hoverLift: 0, duration: 0.2, ease: 'power2.in' }, 0);
      });
      tl.to(
        currentBox,
        {
          lidAngle: 0,
          duration: Math.min(0.36, totalBudget * 0.72),
          ease: 'power2.in',
        },
        0.1,
      );
    }

    tl.to(
      cardOpenFocusDriver,
      {
        value: 0,
        duration: totalBudget * 0.85,
        ease: 'power2.inOut',
      },
      0,
    );

    tl.to(
      boxes,
      {
        focus: 0,
        dim: 0,
        duration: totalBudget * 0.92,
        ease: 'power2.inOut',
      },
      0.04,
    );

    activeTimeline = tl;
  }

  function requestSelectBox(index: number): void {
    if (index < 0 || index >= boxes.length) return;
    if (revealProgress < s.revealInteractiveThreshold) return;
    if (state === 'resetting') return;

    if (state === 'shelf') {
      beginSelectBox(index);
      return;
    }

    if (state === 'selecting') {
      queuedAction = selectedIndex === index ? null : { type: 'select-box', index };
      return;
    }

    if (state === 'deselecting') {
      queuedAction = { type: 'select-box', index };
    }
  }

  function requestOpenFolder(folderIndex: number): void {
    if (selectedIndex === null || state === 'resetting') return;
    const box = boxes[selectedIndex];
    const folder = box?.folders[folderIndex];
    if (!box || !folder || folder.location !== 'box') return;

    if (state === 'selected') {
      beginOpenFolder(folderIndex);
      return;
    }

    if (state === 'reading') {
      queuedAction = { type: 'open-folder', folderIndex };
      beginThrowCardToTray(false, true);
      return;
    }

    if (state === 'opening' || state === 'throwing') {
      queuedAction = { type: 'open-folder', folderIndex };
    }
  }

  function requestReopenFromTray(projectId: string): void {
    if (state === 'resetting') return;
    if (revealProgress < s.revealInteractiveThreshold) return;
    if (!trayRecords.some((item) => item.project.id === projectId)) return;

    if (state === 'shelf' || state === 'selected') {
      beginReopenFromTray(projectId);
      return;
    }

    if (state === 'reading') {
      queuedAction = { type: 'reopen-tray', projectId };
      beginThrowCardToTray(false, selectedIndex !== null);
      return;
    }

    if (state === 'selecting' || state === 'opening' || state === 'throwing' || state === 'deselecting') {
      queuedAction = { type: 'reopen-tray', projectId };
    }
  }

  function requestThrowCard(restoreFocus: boolean): void {
    if (state === 'reading') {
      queuedAction = null;
      beginThrowCardToTray(restoreFocus, false);
      return;
    }

    if (state === 'opening') {
      queuedAction = { type: 'throw-card', restoreFocus };
      return;
    }

    if (state === 'throwing') {
      queuedAction = null;
    }
  }

  function requestStepBack(restoreFocus: boolean): void {
    if (state === 'shelf' || state === 'resetting') return;

    if (state === 'reading' || state === 'opening') {
      requestThrowCard(restoreFocus);
      return;
    }

    if (state === 'throwing') {
      queuedAction = null;
      return;
    }

    if (state === 'selected') {
      queuedAction = null;
      beginDeselectBox(restoreFocus);
      return;
    }

    if (state === 'selecting') {
      queuedAction = { type: 'deselect-box', restoreFocus };
      return;
    }

    queuedAction = null;
  }

  // Real <button> click (also covers Enter/Space natively) + slot fallback click on 3D side faces.
  for (const box of boxes) {
    box.triggerBtn.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      if (state === 'shelf' || state === 'deselecting') {
        requestSelectBox(box.index);
      }
    });

    box.slotEl.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      if (state === 'shelf' || state === 'deselecting') {
        requestSelectBox(box.index);
      }
    });
  }

  const handleBackClick = (event: MouseEvent): void => {
    event.stopPropagation();
    requestStepBack(true);
  };
  backBtn.addEventListener('click', handleBackClick);

  const handleResetClick = (event: MouseEvent): void => {
    event.stopPropagation();
    beginResetAll();
  };
  resetBtn.addEventListener('click', handleResetClick);

  const handleStageClick = (event: MouseEvent): void => {
    if (state === 'shelf' || state === 'deselecting' || state === 'resetting') return;
    const target = event.target as Node | null;
    if (!target) return;

    // Clicks on box, tab, reading card, tray cards, or stage controls never count as background clicks.
    if (backBtn.contains(target) || resetBtn.contains(target)) return;
    if (trayRecords.length > 0 && trayEl.contains(target)) return;
    if (activeCard && activeCard.el.contains(target)) return;
    if (selectedIndex !== null && boxes[selectedIndex]?.slotEl.contains(target)) return;

    requestStepBack(false);
  };
  stageEl.addEventListener('click', handleStageClick);

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (document.documentElement.classList.contains('is-modal-open')) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (event.key === 'Escape') {
      if (state !== 'shelf' && state !== 'deselecting' && state !== 'resetting') {
        event.preventDefault();
        requestStepBack(true);
      }
      return;
    }

    // Left / Right arrows move to adjacent remaining projects in the selected box when reading.
    if ((state === 'reading' || state === 'opening') && selectedIndex !== null && activeCard) {
      const box = boxes[selectedIndex];
      if (!box) return;
      const inBox = box.folders.filter((f) => f.location === 'box');
      if (inBox.length === 0) return;

      if (event.key === 'ArrowRight') {
        event.preventDefault();
        const next = inBox.find((f) => f.folderIndex > activeCard!.homeFolderIndex) ?? inBox[0];
        if (next) requestOpenFolder(next.folderIndex);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        const prev =
          [...inBox].reverse().find((f) => f.folderIndex < activeCard!.homeFolderIndex) ??
          inBox[inBox.length - 1];
        if (prev) requestOpenFolder(prev.folderIndex);
      }
    }
  };
  document.addEventListener('keydown', handleKeyDown);

  const handleWindowScroll = (): void => {
    lastScrollAtMs = performance.now();
    if (
      s.nudge &&
      !desktopNudgeDoneThisLoad &&
      !userInteracted &&
      state === 'shelf' &&
      revealProgress >= s.revealInteractiveThreshold &&
      getLiveVisibilityRatio() >= s.nudgeVisibleRatio
    ) {
      scheduleNudgeCheck();
    }
  };
  window.addEventListener('scroll', handleWindowScroll, { passive: true });

  const handleVisibilityChange = (): void => {
    isTabHidden = document.hidden;
    syncPauseState();
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const visibilityObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      isNearViewport = entry.isIntersecting;
      syncPauseState();
      if (isNearViewport) {
        scheduleNudgeCheck();
      }
    },
    { rootMargin: `${s.observerMarginPx}px 0px`, threshold: 0 },
  );
  visibilityObserver.observe(root);

  const tickShelf = (): void => {
    if (isTabHidden || !isNearViewport) {
      lastTickTimeSec = null;
      return;
    }
    const nowSec = performance.now() * 0.001;
    const dt = lastTickTimeSec === null ? 0 : Math.min(nowSec - lastTickTimeSec, 0.05);
    lastTickTimeSec = nowSec;
    orbitTimeSec += dt;
    renderShelfFrame();

    if (state === 'reading' && activeCard && tiltActive) {
      const ease = s.cardHoverTiltEase;
      tiltCurrentX += (tiltTargetX - tiltCurrentX) * ease;
      tiltCurrentY += (tiltTargetY - tiltCurrentY) * ease;

      if (!isCardHovered && Math.abs(tiltCurrentX) < 0.03 && Math.abs(tiltCurrentY) < 0.03) {
        tiltCurrentX = 0;
        tiltCurrentY = 0;
        tiltActive = false;
        activeCard.el.style.transform = 'none';
      } else {
        activeCard.el.style.transform = `perspective(1000px) rotateX(${tiltCurrentX.toFixed(2)}deg) rotateY(${tiltCurrentY.toFixed(2)}deg)`;
      }
    }
  };
  gsap.ticker.add(tickShelf);

  computeAnchors();

  // Scrubbed reversible ScrollTrigger for build-in (no pinning, no scroll hijacking).
  // Triggered on stageEl with refreshPriority 0 so it always computes AFTER hero's pin spacer.
  const revealTrigger = ScrollTrigger.create({
    trigger: stageEl,
    start: s.revealStart,
    end: s.revealEnd,
    scrub: s.revealScrub,
    refreshPriority: 0,
    onUpdate: (self) => {
      applyRevealProgress(self.progress);
    },
    onRefresh: (self) => {
      applyRevealProgress(self.progress);
    },
  });

  applyRevealProgress(revealTrigger.progress);
  syncShelfChrome();
  renderShelfFrame();
  scheduleNudgeCheck();

  activeResizeSync = () => {
    computeAnchors();
    renderShelfFrame();
  };

  return () => {
    activeResizeSync = null;
    revealTrigger.kill();
    clearBlurStaggerTimers();
    cancelNudge();
    killActiveTimeline();
    killGapTweens();
    cleanupResetFlyEls();
    resetCardHoverTilt();
    liveRegion.cleanup();
    gsap.ticker.remove(tickShelf);
    visibilityObserver.disconnect();
    backBtn.removeEventListener('click', handleBackClick);
    resetBtn.removeEventListener('click', handleResetClick);
    stageEl.removeEventListener('click', handleStageClick);
    window.removeEventListener('scroll', handleWindowScroll);
    document.removeEventListener('keydown', handleKeyDown);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    for (const box of boxes) {
      gsap.killTweensOf(box);
      for (const folder of box.folders) {
        gsap.killTweensOf(folder);
      }
    }
    for (const rec of trayRecords) {
      gsap.killTweensOf(rec.el);
      rec.el.remove();
    }
    trayRecords.length = 0;
    removeActiveCardElement();
    trayStackEl.replaceChildren();
    root.classList.remove('projects--shelf');
    root.replaceChildren();
  };
}

// ============================================================================
// 2. MOBILE (< 768px): SINGLE 3D BOX + STICKY CATEGORY CHIPS ROW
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

  const { box3dEl } = createOpenTopBoxShell(copy.boxLabel, 'deck-box__label');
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

    // Spread cards cleanly along box depth whether showing 1 card or all 6 cards.
    const stepZ = total <= 1 ? 0 : Math.min(m.stackStepZ, (m.boxDepth - 48) / (total - 1));
    const frontZ = total <= 1 ? 0 : Math.min(m.stackFrontZ, ((total - 1) * stepZ) * 0.5);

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

    const top = document.createElement('div');
    top.className = 'project-card__top';

    const idx = document.createElement('span');
    idx.className = 'project-card__index';
    idx.textContent = formatIndex(index);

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
    top.append(idx, controls);

    const title = document.createElement('h3');
    title.className = 'project-card__title';
    title.textContent = project.title;

    const summary = document.createElement('p');
    summary.className = 'project-card__summary';
    summary.textContent = project.summary;

    front.append(top, title, summary);

    const highlightsList = project.highlights.slice(0, cd.maxHighlightChips);
    if (highlightsList.length > 0) {
      const highlights = document.createElement('ul');
      highlights.className = 'project-card__chips';
      for (const highlight of highlightsList) {
        highlights.appendChild(createChip(highlight, 'highlight'));
      }
      front.appendChild(highlights);
    }

    const stackList = project.stack.slice(0, cd.maxStackChips);
    if (stackList.length > 0) {
      const stack = document.createElement('ul');
      stack.className = 'project-card__chips';
      for (const tech of stackList) {
        stack.appendChild(createChip(tech, 'stack'));
      }
      front.appendChild(stack);
    }

    front.appendChild(createProjectCardFooter(project, 'mobile'));

    const back = document.createElement('div');
    back.className = 'deck-card__face deck-card__face--back';

    const tab = document.createElement('div');
    tab.className = 'deck-card__tab';
    tab.setAttribute('aria-hidden', 'true');

    const tabIndex = document.createElement('span');
    tabIndex.className = 'project-card__index';
    tabIndex.textContent = formatIndex(index);

    const tabName = document.createElement('span');
    tabName.className = 'deck-card__tab-name';
    tabName.textContent = project.title;

    tab.append(tabIndex, tabName);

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

      const idxSpan = document.createElement('span');
      idxSpan.className = 'deck-btn__index';
      idxSpan.textContent = formatIndex(idx);

      const labelSpan = document.createElement('span');
      labelSpan.className = 'deck-btn__label';
      labelSpan.textContent = project.title;

      btn.append(idxSpan, document.createTextNode(' '), labelSpan);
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

    // If a card was open, tuck it cleanly back before swapping box contents.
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

  root.classList.remove('projects--static', 'projects--shelf');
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

  return () => {
    activeResizeSync = null;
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
    root.replaceChildren();
  };
}

// ============================================================================
// 3. REDUCED MOTION: STATIC GRID OF CATEGORY GROUPS WITH FLAT CARDS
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

    group.projects.forEach((project, idx) => {
      const card = document.createElement('article');
      card.className = 'deck-card projects-static-card';
      card.dataset.projectId = project.id;

      const front = document.createElement('div');
      front.className = 'deck-card__face deck-card__face--front projects-static-card__front';

      const top = document.createElement('div');
      top.className = 'project-card__top';

      const idxSpan = document.createElement('span');
      idxSpan.className = 'project-card__index';
      idxSpan.textContent = formatIndex(idx);
      top.appendChild(idxSpan);

      const title = document.createElement('h4');
      title.className = 'project-card__title';
      title.textContent = project.title;

      const summary = document.createElement('p');
      summary.className = 'project-card__summary';
      summary.textContent = project.summary;

      front.append(top, title, summary);

      const highlightsList = project.highlights.slice(0, CONFIG.cardDeck.maxHighlightChips);
      if (highlightsList.length > 0) {
        const highlights = document.createElement('ul');
        highlights.className = 'project-card__chips';
        for (const highlight of highlightsList) {
          highlights.appendChild(createChip(highlight, 'highlight'));
        }
        front.appendChild(highlights);
      }

      const stackList = project.stack.slice(0, CONFIG.cardDeck.maxStackChips);
      if (stackList.length > 0) {
        const stack = document.createElement('ul');
        stack.className = 'project-card__chips';
        for (const tech of stackList) {
          stack.appendChild(createChip(tech, 'stack'));
        }
        front.appendChild(stack);
      }

      front.appendChild(createProjectCardFooter(project, 'desktop'));
      card.appendChild(front);
      gridEl.appendChild(card);
    });

    groupSection.append(groupHeading, gridEl);
    groupsWrap.appendChild(groupSection);
  }

  const moreLink = createMoreOnGithubLink();

  root.classList.remove('projects--shelf');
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

export function onBuildDust(handler: (burst: PixelPointBurst) => void): void {
  buildDustCallback = handler;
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
        return mountDesktopShelf();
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
  buildDustCallback = null;
  trayLandDustCallback = null;
  if (sectionEl) {
    sectionEl.classList.remove('projects--static', 'projects--shelf');
    sectionEl.replaceChildren();
  }
  sectionEl = null;
}
