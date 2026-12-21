import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import type { SceneDefinition, SceneId } from './sceneTypes';

export interface SceneNavigatorHudOptions {
  readonly scenes: readonly SceneDefinition[];
  readonly onJumpToScene: (id: SceneId) => void;
}

export interface SceneNavigatorHud {
  showTransition: (info: {
    readonly direction: 1 | -1;
    readonly toId: SceneId;
    readonly skippedIds: readonly SceneId[];
  }) => void;
  onTransitionSettled: (info: { readonly toId: SceneId; readonly hasSkipped: boolean }) => void;
  hideImmediate: () => void;
  destroy: () => void;
}

const HASH_TO_SCENE: Readonly<Record<string, SceneId>> = {
  '#hero': 'hero',
  '#projects': 'projects',
  '#skills': 'skills',
  '#people': 'people',
  '#testimonials': 'people',
  '#contact': 'outro',
  '#outro': 'outro',
};

/**
 * Scene Mode transition & skip-awareness HUD pill (strictly scoped under html.scenes).
 * Hidden at rest; briefly displays destination on normal transitions and shows clickable
 * "Skipped" chips when fast scrolling/keystrokes jump past intermediate sections.
 */
export function createSceneNavigatorHud(options: SceneNavigatorHudOptions): SceneNavigatorHud {
  const { scenes, onJumpToScene } = options;
  const copy = CONTENT.scenes.hud;
  const cfg = CONFIG.scenes.hud;

  const labelById = new Map<SceneId, string>();
  for (const scene of scenes) {
    labelById.set(scene.id, scene.label);
  }

  const rootEl = document.createElement('aside');
  rootEl.id = 'scene-nav-hud';
  rootEl.className = 'scene-hud';
  rootEl.hidden = true;
  rootEl.setAttribute('role', 'region');
  rootEl.setAttribute('aria-label', copy.regionAriaLabel);
  rootEl.setAttribute('aria-hidden', 'true');
  rootEl.dataset.visible = 'false';
  rootEl.dataset.target = '';
  rootEl.dataset.skipped = '';

  const rowEl = document.createElement('div');
  rowEl.className = 'scene-hud__row';

  const pipsEl = document.createElement('div');
  pipsEl.className = 'scene-hud__pips';
  pipsEl.setAttribute('aria-hidden', 'true');

  const pipById = new Map<SceneId, HTMLSpanElement>();
  for (const scene of scenes) {
    const pip = document.createElement('span');
    pip.className = 'scene-hud__pip';
    pip.dataset.sceneId = scene.id;
    pipsEl.appendChild(pip);
    pipById.set(scene.id, pip);
  }

  const arrowEl = document.createElement('span');
  arrowEl.className = 'scene-hud__arrow';
  arrowEl.setAttribute('aria-hidden', 'true');

  const targetEl = document.createElement('span');
  targetEl.className = 'scene-hud__target';

  rowEl.append(pipsEl, arrowEl, targetEl);

  const skipRowEl = document.createElement('div');
  skipRowEl.className = 'scene-hud__skip-row';
  skipRowEl.hidden = true;

  const skipLabelEl = document.createElement('span');
  skipLabelEl.className = 'scene-hud__skip-label';
  skipLabelEl.textContent = copy.skippedPrefix;

  const skipChipsEl = document.createElement('div');
  skipChipsEl.className = 'scene-hud__skip-chips';

  skipRowEl.append(skipLabelEl, skipChipsEl);
  rootEl.append(rowEl, skipRowEl);
  document.body.appendChild(rootEl);

  let isDestroyed = false;
  let isVisible = false;
  let isSettled = false;
  let isHudHovered = false;
  let currentSkippedKey = '';
  let currentHasSkipped = false;
  let activeTween: gsap.core.Tween | null = null;
  let hideTimer: number | null = null;
  const headerFlashTimers = new Map<HTMLAnchorElement, number>();

  function clearHideTimer(): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function clearAllHeaderFlashes(): void {
    for (const [link, timer] of headerFlashTimers) {
      window.clearTimeout(timer);
      link.classList.remove('site-nav__link--skipped');
    }
    headerFlashTimers.clear();
  }

  function flashSkippedHeaderLinks(skippedIds: readonly SceneId[]): void {
    if (skippedIds.length === 0) return;
    const header = document.getElementById('site-header');
    if (!header) return;

    const skippedSet = new Set<SceneId>(skippedIds);
    const links = header.querySelectorAll<HTMLAnchorElement>('a.site-nav__link[href^="#"]');
    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      const mapped = HASH_TO_SCENE[href];
      if (!mapped || !skippedSet.has(mapped)) continue;

      const prevTimer = headerFlashTimers.get(link);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }

      // Restart CSS keyframe cleanly when multiple skips fire back-to-back.
      link.classList.remove('site-nav__link--skipped');
      void link.offsetWidth;
      link.classList.add('site-nav__link--skipped');

      const timer = window.setTimeout(() => {
        link.classList.remove('site-nav__link--skipped');
        headerFlashTimers.delete(link);
      }, cfg.headerSkipFlashMs);
      headerFlashTimers.set(link, timer);
    }
  }

  function updatePips(toId: SceneId, skippedIds: readonly SceneId[]): void {
    const skippedSet = new Set<SceneId>(skippedIds);
    for (const [id, pip] of pipById) {
      pip.classList.toggle('scene-hud__pip--active', id === toId);
      pip.classList.toggle('scene-hud__pip--skipped', id !== toId && skippedSet.has(id));
    }
  }

  function syncSkipChips(skippedIds: readonly SceneId[]): void {
    const nextKey = skippedIds.join(',');
    if (nextKey === currentSkippedKey) return;
    currentSkippedKey = nextKey;

    if (skippedIds.length === 0) {
      skipRowEl.hidden = true;
      skipChipsEl.replaceChildren();
      rootEl.classList.remove('scene-hud--interactive');
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const id of skippedIds) {
      const label = labelById.get(id) ?? id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'scene-hud__skip-btn';
      btn.dataset.skipId = id;
      btn.setAttribute('aria-label', `${copy.jumpBackAriaPrefix} ${label}`);
      btn.textContent = `↩ ${label}`;
      btn.addEventListener('click', () => {
        if (isDestroyed) return;
        hideImmediate();
        onJumpToScene(id);
      });
      fragment.appendChild(btn);
    }
    skipChipsEl.replaceChildren(fragment);
    skipRowEl.hidden = false;
    rootEl.classList.add('scene-hud--interactive');
  }

  function animateHide(): void {
    clearHideTimer();
    if (!isVisible || isDestroyed) return;
    isSettled = false;
    rootEl.classList.remove('scene-hud--interactive');
    activeTween?.kill();
    activeTween = gsap.to(rootEl, {
      opacity: 0,
      y: -6,
      duration: cfg.outDuration,
      ease: 'power2.in',
      onComplete: () => {
        activeTween = null;
        if (isDestroyed) return;
        isVisible = false;
        currentSkippedKey = '';
        currentHasSkipped = false;
        rootEl.hidden = true;
        rootEl.setAttribute('aria-hidden', 'true');
        rootEl.dataset.visible = 'false';
        rootEl.dataset.skipped = '';
        skipRowEl.hidden = true;
        skipChipsEl.replaceChildren();
        gsap.set(rootEl, { clearProps: 'opacity,visibility,transform' });
      },
    });
  }

  function scheduleHide(delayMs: number): void {
    clearHideTimer();
    if (isDestroyed || !isVisible || isHudHovered) return;
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      animateHide();
    }, delayMs);
  }

  function hideImmediate(): void {
    clearHideTimer();
    activeTween?.kill();
    activeTween = null;
    isVisible = false;
    isSettled = false;
    isHudHovered = false;
    currentSkippedKey = '';
    currentHasSkipped = false;
    rootEl.hidden = true;
    rootEl.setAttribute('aria-hidden', 'true');
    rootEl.dataset.visible = 'false';
    rootEl.dataset.target = '';
    rootEl.dataset.skipped = '';
    rootEl.classList.remove('scene-hud--interactive');
    skipRowEl.hidden = true;
    skipChipsEl.replaceChildren();
    gsap.set(rootEl, { clearProps: 'opacity,visibility,transform' });
  }

  const handlePointerEnter = (): void => {
    isHudHovered = true;
    clearHideTimer();
  };

  const handlePointerLeave = (): void => {
    isHudHovered = false;
    if (isVisible && isSettled) {
      scheduleHide(currentHasSkipped ? cfg.hoverResumeDelayMs : cfg.normalHideDelayMs);
    }
  };

  const handleDocPointerDown = (event: PointerEvent): void => {
    if (!isVisible || !isSettled || isDestroyed) return;
    if (event.target instanceof Node && rootEl.contains(event.target)) return;
    animateHide();
  };

  rootEl.addEventListener('pointerenter', handlePointerEnter);
  rootEl.addEventListener('pointerleave', handlePointerLeave);
  document.addEventListener('pointerdown', handleDocPointerDown, true);

  return {
    showTransition(info): void {
      if (isDestroyed) return;
      clearHideTimer();
      isSettled = false;
      currentHasSkipped = info.skippedIds.length > 0;

      const label = labelById.get(info.toId) ?? info.toId;
      arrowEl.textContent = info.direction === 1 ? '↓' : '↑';
      targetEl.textContent = label;
      rootEl.dataset.target = info.toId;
      rootEl.dataset.skipped = info.skippedIds.join(',');
      rootEl.dataset.visible = 'true';
      rootEl.setAttribute('aria-hidden', 'false');
      rootEl.hidden = false;

      updatePips(info.toId, info.skippedIds);
      syncSkipChips(info.skippedIds);

      if (info.skippedIds.length > 0) {
        flashSkippedHeaderLinks(info.skippedIds);
      }

      activeTween?.kill();
      if (!isVisible) {
        isVisible = true;
        activeTween = gsap.fromTo(
          rootEl,
          { opacity: 0, y: info.direction === 1 ? 8 : -8 },
          {
            opacity: 1,
            y: 0,
            duration: cfg.inDuration,
            ease: 'power2.out',
            onComplete: () => {
              activeTween = null;
            },
          },
        );
      } else {
        activeTween = gsap.to(rootEl, {
          opacity: 1,
          y: 0,
          duration: 0.16,
          ease: 'power2.out',
          onComplete: () => {
            activeTween = null;
          },
        });
      }
    },

    onTransitionSettled(info): void {
      if (isDestroyed || !isVisible) return;
      isSettled = true;
      currentHasSkipped = info.hasSkipped;
      updatePips(info.toId, currentSkippedKey ? (currentSkippedKey.split(',') as SceneId[]) : []);
      scheduleHide(info.hasSkipped ? cfg.skipHideDelayMs : cfg.normalHideDelayMs);
    },

    hideImmediate,

    destroy(): void {
      if (isDestroyed) return;
      isDestroyed = true;
      clearHideTimer();
      clearAllHeaderFlashes();
      activeTween?.kill();
      activeTween = null;
      rootEl.removeEventListener('pointerenter', handlePointerEnter);
      rootEl.removeEventListener('pointerleave', handlePointerLeave);
      document.removeEventListener('pointerdown', handleDocPointerDown, true);
      rootEl.remove();
    },
  };
}
