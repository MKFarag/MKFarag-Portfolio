import gsap from 'gsap';
import { Observer } from 'gsap/Observer';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import * as pixelEngine from '../engine/pixelEngine';
import { createSceneNavigatorHud } from './sceneNavigatorHud';
import type {
  SceneDefinition,
  SceneId,
  SceneManagerSnapshot,
  SceneManagerState,
  SceneTransitionContext,
  TransitionSource,
  TransitionTimingRecord,
} from './sceneTypes';

gsap.registerPlugin(Observer);

export interface SceneManagerOptions {
  readonly scenes: readonly SceneDefinition[];
  readonly isModalOpen: () => boolean;
  readonly onStateChange?: (snapshot: SceneManagerSnapshot) => void;
}

export interface SceneManager {
  goTo: (targetId: SceneId, source?: TransitionSource) => Promise<void>;
  getCurrentId: () => SceneId;
  getState: () => SceneManagerState;
  getSnapshot: () => SceneManagerSnapshot;
  setModalOpen: (open: boolean) => void;
  handleResize: () => void;
  destroy: () => void;
}

const INTERACTIVE_KEY_SELECTOR =
  'button, a, input, textarea, select, [contenteditable=""], [contenteditable="true"]';

const HASH_TO_SCENE: Readonly<Record<string, SceneId>> = {
  '#hero': 'hero',
  '#projects': 'projects',
  '#skills': 'skills',
  '#people': 'people',
  '#testimonials': 'people',
  '#contact': 'outro',
  '#outro': 'outro',
};

function normalizeWheelDeltaY(ev: WheelEvent): number {
  if (ev.deltaMode === 1) return ev.deltaY * 16;
  if (ev.deltaMode === 2) return ev.deltaY * window.innerHeight;
  return ev.deltaY;
}

function normalizeWheelDeltaX(ev: WheelEvent): number {
  if (ev.deltaMode === 1) return ev.deltaX * 16;
  if (ev.deltaMode === 2) return ev.deltaX * window.innerHeight;
  return ev.deltaX;
}

export function createSceneManager(options: SceneManagerOptions): SceneManager {
  const scenes = options.scenes;
  if (scenes.length === 0) {
    throw new Error('SceneManager requires at least one scene.');
  }

  let isDestroyed = false;
  let state: SceneManagerState = 'idle';
  let currentIndex = 0;
  let activeTargetIndex = -1;
  let activeFromIndex = -1;
  let activeSource: TransitionSource = 'api';
  let activeFromDeactivated = false;
  let activePhase: 'none' | 'out' | 'gap' | 'in' = 'none';
  let activeOutTl: gsap.core.Timeline | null = null;
  let activeGapCall: gsap.core.Tween | null = null;
  let activeInTl: gsap.core.Timeline | null = null;
  let activeCtx: SceneTransitionContext | null = null;
  let initialIntroTl: gsap.core.Timeline | null = null;
  let activeTransitionResolve: (() => void) | null = null;
  let transitionToken = 0;
  let wheelRefractoryUntilMs = 0;
  let transitionStartMs = 0;
  let activeT1Ms = 0;
  let activeT2Ms = 0;
  let activeExpectedOutMs = 0;
  let activeExpectedGapMs = 0;
  let activeExpectedInMs = 0;
  let lastTransitionDurationMs: number | null = null;
  let lastTransitionTiming: TransitionTimingRecord | null = null;
  let isTabHidden = document.hidden;
  let modalBlocked = options.isModalOpen();

  // Skip-awareness burst tracking across consecutive scroll/key redirects
  let burstOriginIndex: number | null = null;
  const burstSkippedSet = new Set<SceneId>();

  // Wheel / trackpad inertia normalization state
  let wheelAccum = 0;
  let wheelGestureLocked = false;
  let wheelDecaying = false;
  let lastWheelAbsDelta = 0;
  let lastWheelDir = 0;
  let lastWheelTs = 0;

  // Touch drag tracking (for hybrid fine-pointer + touch laptops)
  let touchStartX = 0;
  let touchStartY = 0;
  let touchIgnored = false;

  // Accessible live region for section announcements
  const announcerEl = document.createElement('div');
  announcerEl.id = 'scene-announcer';
  announcerEl.className = 'sr-only';
  announcerEl.setAttribute('role', 'status');
  announcerEl.setAttribute('aria-live', 'polite');
  announcerEl.setAttribute('aria-atomic', 'true');
  document.body.appendChild(announcerEl);
  let announceTimer: number | null = null;

  function announceScene(scene: SceneDefinition): void {
    if (announceTimer !== null) {
      window.clearTimeout(announceTimer);
      announceTimer = null;
    }
    announcerEl.textContent = '';
    announceTimer = window.setTimeout(() => {
      announceTimer = null;
      announcerEl.textContent = `${scene.label} ${CONTENT.scenes.announcementSuffix}`;
    }, 24);
  }

  function findSceneIndex(id: SceneId): number {
    return scenes.findIndex((s) => s.id === id);
  }

  function isUserScrollOrKeySource(source: TransitionSource): boolean {
    return source === 'wheel' || source === 'touch' || source === 'keyboard';
  }

  function addIntermediateScenes(fromIdx: number, toIdx: number): void {
    const step = toIdx > fromIdx ? 1 : -1;
    for (let i = fromIdx + step; i !== toIdx; i += step) {
      const id = scenes[i]?.id;
      if (id) burstSkippedSet.add(id);
    }
  }

  function getOrderedSkippedIds(excludeId: SceneId, direction: 1 | -1): SceneId[] {
    const originId = burstOriginIndex !== null ? scenes[burstOriginIndex]?.id : undefined;
    const ids: SceneId[] = [];
    if (direction === 1) {
      for (let i = 0; i < scenes.length; i++) {
        const id = scenes[i]!.id;
        if (burstSkippedSet.has(id) && id !== excludeId && id !== originId) {
          ids.push(id);
        }
      }
    } else {
      for (let i = scenes.length - 1; i >= 0; i--) {
        const id = scenes[i]!.id;
        if (burstSkippedSet.has(id) && id !== excludeId && id !== originId) {
          ids.push(id);
        }
      }
    }
    return ids;
  }

  function resetSkipBurst(): void {
    burstOriginIndex = null;
    burstSkippedSet.clear();
  }

  function getActiveLoops(): readonly string[] {
    const running: string[] = [];
    if (!document.hidden) {
      running.push('pixels');
    }
    for (const s of scenes) {
      if (s.isLoopRunning?.()) {
        running.push(s.id);
      }
    }
    return running;
  }

  function getSnapshot(): SceneManagerSnapshot {
    return {
      active: !isDestroyed,
      currentId: scenes[currentIndex]!.id,
      state,
      queuedId: null,
      lastTransitionDurationMs,
      lastTransitionTiming,
      activeLoops: getActiveLoops(),
      sceneOrder: scenes.map((s) => s.id),
    };
  }

  function notifyChange(): void {
    options.onStateChange?.(getSnapshot());
  }

  function clearElInlineMotion(el: HTMLElement): void {
    if (el.style.opacity) el.style.opacity = '';
    if (el.style.visibility) el.style.visibility = '';
    if (el.style.transform) el.style.transform = '';
    if (el.style.filter) el.style.filter = '';
  }

  function setSceneHidden(scene: SceneDefinition): void {
    const cl = scene.el.classList;
    if (
      !cl.contains('scene--active') &&
      !cl.contains('scene--visible') &&
      !cl.contains('scene--entering') &&
      !cl.contains('scene--leaving') &&
      scene.el.inert &&
      scene.el.getAttribute('aria-hidden') === 'true'
    ) {
      clearElInlineMotion(scene.el);
      return;
    }
    cl.remove('scene--active', 'scene--visible', 'scene--entering', 'scene--leaving');
    scene.el.setAttribute('aria-hidden', 'true');
    scene.el.inert = true;
    clearElInlineMotion(scene.el);
  }

  function setSceneActiveDom(scene: SceneDefinition): void {
    scene.el.classList.remove('scene--entering', 'scene--leaving');
    scene.el.classList.add('scene--active', 'scene--visible');
    scene.el.setAttribute('aria-hidden', 'false');
    scene.el.inert = false;
    clearElInlineMotion(scene.el);
  }

  function setSceneEnteringDom(scene: SceneDefinition): void {
    scene.el.classList.remove('scene--active', 'scene--leaving');
    scene.el.classList.add('scene--entering', 'scene--visible');
    scene.el.setAttribute('aria-hidden', 'false');
    scene.el.inert = true;
  }

  function setSceneLeavingDom(scene: SceneDefinition): void {
    // G6: Only disable pointer/keyboard interaction during out(); NEVER hide, inert, or aria-hidden until out() completes.
    scene.el.classList.remove('scene--active', 'scene--entering');
    scene.el.classList.add('scene--leaving', 'scene--visible');
  }

  function updateHeaderCurrent(activeId: SceneId): void {
    const header = document.getElementById('site-header');
    if (!header) return;
    const links = header.querySelectorAll<HTMLAnchorElement>('a[href^="#"]');
    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      const mapped = HASH_TO_SCENE[href];
      if (mapped === activeId && link.classList.contains('site-nav__link')) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
  }

  function syncUrlHash(scene: SceneDefinition): void {
    const base = `${window.location.pathname}${window.location.search}`;
    const nextUrl = scene.hash ? `${base}${scene.hash}` : base;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }

  function focusSceneHeading(scene: SceneDefinition): void {
    const heading = scene.el.querySelector<HTMLElement>(scene.headingSelector);
    if (!heading) return;
    if (!heading.hasAttribute('tabindex')) {
      heading.tabIndex = -1;
    }
    heading.focus({ preventScroll: true });
  }

  function deactivateFromSceneOnce(fromScene: SceneDefinition): void {
    if (activeFromDeactivated) return;
    activeFromDeactivated = true;
    setSceneHidden(fromScene);
    fromScene.onInactive();
  }

  function getPairTiming(fromId: SceneId, toId: SceneId): {
    readonly outDur: number;
    readonly gapDur: number;
    readonly inDur: number;
  } {
    const tCfg = CONFIG.scenes.timing;
    const override = tCfg.pairOverrides[`${fromId}->${toId}`];
    return {
      outDur: override?.out ?? tCfg.out,
      gapDur: Math.max(0, tCfg.gap),
      inDur: override?.in ?? tCfg.in,
    };
  }

  function clearActiveTransitionHandles(): void {
    activeOutTl?.kill();
    activeOutTl = null;
    activeGapCall?.kill();
    activeGapCall = null;
    activeInTl?.kill();
    activeInTl = null;
    activePhase = 'none';
    activeCtx = null;
  }

  function finalizeTransition(
    fromScene: SceneDefinition,
    toScene: SceneDefinition,
    targetIndex: number,
    source: TransitionSource,
    t3Ms: number,
  ): void {
    deactivateFromSceneOnce(fromScene);
    setSceneActiveDom(toScene);

    // Ensure every non-target scene is strictly hidden & inert.
    for (let i = 0; i < scenes.length; i++) {
      if (i !== targetIndex) {
        setSceneHidden(scenes[i]!);
      }
    }

    currentIndex = targetIndex;
    activeTargetIndex = -1;
    activeFromIndex = -1;
    activePhase = 'none';
    activeOutTl = null;
    activeGapCall = null;
    activeInTl = null;
    activeCtx = null;
    state = 'idle';
    lastTransitionDurationMs = Math.max(0, Math.round(t3Ms));
    lastTransitionTiming = {
      fromId: fromScene.id,
      toId: toScene.id,
      t0: 0,
      t1: Math.max(0, Math.round(activeT1Ms)),
      t2: Math.max(0, Math.round(activeT2Ms)),
      t3: Math.max(0, Math.round(t3Ms)),
      expectedOutMs: Math.round(activeExpectedOutMs),
      expectedGapMs: Math.round(activeExpectedGapMs),
      expectedInMs: Math.round(activeExpectedInMs),
    };

    updateHeaderCurrent(toScene.id);
    syncUrlHash(toScene);
    announceScene(toScene);
    const hasSkipped = getOrderedSkippedIds(toScene.id, 1).length > 0;
    navHud.onTransitionSettled({ toId: toScene.id, hasSkipped });
    resetSkipBurst();
    toScene.onActive();

    if (source === 'keyboard' || source === 'nav') {
      focusSceneHeading(toScene);
    }

    const doneResolve = activeTransitionResolve;
    activeTransitionResolve = null;
    notifyChange();
    doneResolve?.();
  }

  function startTransition(
    targetIndex: number,
    source: TransitionSource,
    fastInterrupt = false,
  ): Promise<void> {
    const token = ++transitionToken;
    const fromScene = scenes[currentIndex]!;
    const initialToScene = scenes[targetIndex]!;
    const direction: 1 | -1 = targetIndex > currentIndex ? 1 : -1;
    const pairTiming = getPairTiming(fromScene.id, initialToScene.id);
    const outDur = pairTiming.outDur;
    const gapDur = fastInterrupt ? CONFIG.scenes.timing.interruptGap : pairTiming.gapDur;
    const inDur = pairTiming.inDur;

    if (initialIntroTl !== null) {
      initialIntroTl.kill();
      initialIntroTl = null;
    }
    state = 'transitioning';
    activeFromIndex = currentIndex;
    activeTargetIndex = targetIndex;
    activeSource = source;
    activeFromDeactivated = false;
    activePhase = 'out';
    transitionStartMs = performance.now();
    activeT1Ms = 0;
    activeT2Ms = 0;
    activeExpectedGapMs = gapDur * 1000;

    const ctx: SceneTransitionContext = {
      direction,
      fromId: fromScene.id,
      toId: initialToScene.id,
      outDuration: outDur,
      inDuration: inDur,
      instant: false,
      fastInterrupt,
    };
    activeCtx = ctx;

    // Quietly preload lazy chunks (e.g., Three.js for Projects) without changing visibility or touching DOM motion.
    initialToScene.prepare?.();
    updateHeaderCurrent(initialToScene.id);

    if (!fastInterrupt) {
      burstOriginIndex = currentIndex;
      burstSkippedSet.clear();
      if (isUserScrollOrKeySource(source)) {
        addIntermediateScenes(currentIndex, targetIndex);
      }
    }
    burstSkippedSet.delete(initialToScene.id);
    const skippedIds = isUserScrollOrKeySource(source)
      ? getOrderedSkippedIds(initialToScene.id, direction)
      : [];
    if (source !== 'deeplink' && source !== 'api') {
      navHud.showTransition({ direction, toId: initialToScene.id, skippedIds });
    }

    // G1 & G6: Leaving scene stays visible & animating (pointer-events none only); incoming scene stays strictly hidden until in() starts.
    setSceneLeavingDom(fromScene);

    const outTl = fromScene.out(ctx);
    activeOutTl = outTl;
    activeExpectedOutMs = outTl.duration() * 1000;
    activeExpectedInMs = inDur * 1000;

    return new Promise<void>((resolve) => {
      activeTransitionResolve = resolve;

      const beginIncomingPhase = (): void => {
        activeGapCall = null;
        if (isDestroyed || token !== transitionToken || state !== 'transitioning') return;

        // Read live target in case goTo() retargeted during out() or gap.
        const targetIdx = activeTargetIndex;
        const toScene = scenes[targetIdx]!;
        const liveSource = activeSource;
        const liveCtx = activeCtx!;

        activePhase = 'in';
        activeT2Ms = performance.now() - transitionStartMs;
        setSceneEnteringDom(toScene);
        updateHeaderCurrent(toScene.id);

        const inTl = toScene.in(liveCtx);
        activeInTl = inTl;
        activeExpectedInMs = inTl.duration() * 1000;

        const finishIn = (): void => {
          activeInTl = null;
          if (isDestroyed || token !== transitionToken || state !== 'transitioning') return;
          const t3 = performance.now() - transitionStartMs;
          finalizeTransition(fromScene, toScene, targetIdx, liveSource, t3);
        };

        if (inTl.duration() <= 0.001) {
          inTl.progress(1, true).kill();
          finishIn();
          return;
        }

        const prevOnComplete = inTl.eventCallback('onComplete');
        inTl.eventCallback('onComplete', () => {
          if (typeof prevOnComplete === 'function') prevOnComplete();
          finishIn();
        });

        if (isTabHidden) {
          inTl.pause();
        }
      };

      const finishOut = (): void => {
        activeOutTl = null;
        if (isDestroyed || token !== transitionToken || state !== 'transitioning') return;

        activeT1Ms = performance.now() - transitionStartMs;
        // G6: Only after out() completes do we hide/inert the leaving scene and stop its loops (onInactive).
        deactivateFromSceneOnce(fromScene);

        if (gapDur <= 0.001) {
          beginIncomingPhase();
        } else {
          activePhase = 'gap';
          activeGapCall = gsap.delayedCall(gapDur, beginIncomingPhase);
          if (isTabHidden) {
            activeGapCall.pause();
          }
        }
      };

      if (outTl.duration() <= 0.001) {
        outTl.progress(1, true).kill();
        finishOut();
      } else {
        const prevOutComplete = outTl.eventCallback('onComplete');
        outTl.eventCallback('onComplete', () => {
          if (typeof prevOutComplete === 'function') prevOutComplete();
          finishOut();
        });
        if (isTabHidden) {
          outTl.pause();
        }
      }

      notifyChange();
    });
  }

  function reverseInPlaceToFromScene(source: TransitionSource): Promise<void> {
    const token = ++transitionToken;
    if (activeOutTl) {
      activeOutTl.eventCallback('onComplete', null);
      activeOutTl.kill();
      activeOutTl = null;
    }
    if (activeGapCall) {
      activeGapCall.kill();
      activeGapCall = null;
    }
    const prevResolve = activeTransitionResolve;
    activeTransitionResolve = null;
    prevResolve?.();

    const idx = activeFromIndex;
    const scene = scenes[idx]!;
    const prevDir = activeCtx?.direction ?? 1;

    activeTargetIndex = idx;
    activeSource = source;
    activePhase = 'in';
    activeFromDeactivated = true; // Keep same scene alive; finalizeTransition will not hide it.
    setSceneEnteringDom(scene);
    updateHeaderCurrent(scene.id);

    const ctx: SceneTransitionContext = {
      direction: prevDir === 1 ? -1 : 1,
      fromId: scene.id,
      toId: scene.id,
      inDuration: CONFIG.scenes.timing.in,
      instant: false,
      fastInterrupt: true,
    };
    activeCtx = ctx;

    const inTl = scene.in(ctx);
    activeInTl = inTl;
    activeExpectedInMs = inTl.duration() * 1000;

    return new Promise<void>((resolve) => {
      activeTransitionResolve = resolve;

      const finishReverse = (): void => {
        activeInTl = null;
        if (isDestroyed || token !== transitionToken || state !== 'transitioning') return;
        finalizeTransition(scene, scene, idx, source, performance.now() - transitionStartMs);
      };

      if (inTl.duration() <= 0.001) {
        inTl.progress(1, true).kill();
        finishReverse();
      } else {
        const prevOnComplete = inTl.eventCallback('onComplete');
        inTl.eventCallback('onComplete', () => {
          if (typeof prevOnComplete === 'function') prevOnComplete();
          finishReverse();
        });
        if (isTabHidden) {
          inTl.pause();
        }
      }

      notifyChange();
    });
  }

  function completeTransitionImmediately(): void {
    if (state !== 'transitioning' || activeTargetIndex < 0 || activeFromIndex < 0) {
      return;
    }

    transitionToken++;
    const fromScene = scenes[activeFromIndex]!;
    const toScene = scenes[activeTargetIndex]!;
    const sameSceneReverse = activeFromIndex === activeTargetIndex;
    const targetIdx = activeTargetIndex;
    const source = activeSource;
    const ctx = activeCtx ?? {
      direction: targetIdx > activeFromIndex ? (1 as const) : (-1 as const),
      fromId: fromScene.id,
      toId: toScene.id,
      instant: true,
    };
    const prevPhase = activePhase;
    const outTl = activeOutTl;
    const gapCall = activeGapCall;
    const inTl = activeInTl;

    activeOutTl = null;
    activeGapCall = null;
    activeInTl = null;
    activePhase = 'none';

    if (outTl) {
      outTl.eventCallback('onComplete', null);
      outTl.progress(1, true).kill();
    }
    if (gapCall) {
      gapCall.kill();
    }
    if (!sameSceneReverse) {
      deactivateFromSceneOnce(fromScene);
    }

    const nowRel = performance.now() - transitionStartMs;
    if (prevPhase === 'out') {
      activeT1Ms = nowRel;
      activeT2Ms = nowRel;
    } else if (prevPhase === 'gap') {
      activeT2Ms = nowRel;
    }

    if (inTl) {
      inTl.eventCallback('onComplete', null);
      inTl.progress(1, true).kill();
    } else {
      setSceneEnteringDom(toScene);
      const instantIn = toScene.in({ ...ctx, instant: true });
      instantIn.progress(1, true).kill();
    }

    // Snap pixel field cleanly to target scene's resting progress.
    pixelEngine.setProgress(toScene.hasPortrait ? 1 : 0);
    navHud.hideImmediate();
    resetSkipBurst();

    if (state === 'transitioning') {
      finalizeTransition(fromScene, toScene, targetIdx, source, performance.now() - transitionStartMs);
    }
  }

  function goTo(targetId: SceneId, source: TransitionSource = 'api'): Promise<void> {
    if (isDestroyed) return Promise.resolve();
    const targetIndex = findSceneIndex(targetId);
    if (targetIndex === -1) return Promise.resolve();

    if (state === 'transitioning') {
      // Case 1: Already heading to this target scene.
      if (targetIndex === activeTargetIndex) {
        return Promise.resolve();
      }

      // Case 2: Leaving scene is still exiting (or in the brief gap) -> retarget or reverse in place.
      if (activePhase === 'out' || activePhase === 'gap') {
        const fromScene = scenes[activeFromIndex]!;
        if (targetIndex !== activeFromIndex) {
          // Subcase 2a: Retarget directly to the newest scene without showing the old target.
          const prevTargetIdx = activeTargetIndex;
          const newTo = scenes[targetIndex]!;
          activeTargetIndex = targetIndex;
          activeSource = source;
          const dir: 1 | -1 = targetIndex > activeFromIndex ? 1 : -1;
          const pair = getPairTiming(fromScene.id, newTo.id);
          activeCtx = {
            direction: dir,
            fromId: fromScene.id,
            toId: newTo.id,
            outDuration: activeCtx?.outDuration ?? pair.outDur,
            inDuration: pair.inDur,
            instant: false,
            fastInterrupt: activeCtx?.fastInterrupt,
          };
          if (isUserScrollOrKeySource(source)) {
            if (prevTargetIdx >= 0 && prevTargetIdx !== activeFromIndex) {
              burstSkippedSet.add(scenes[prevTargetIdx]!.id);
              addIntermediateScenes(prevTargetIdx, targetIndex);
            } else {
              addIntermediateScenes(activeFromIndex, targetIndex);
            }
            burstSkippedSet.delete(newTo.id);
          } else {
            burstSkippedSet.clear();
          }
          newTo.prepare?.();
          updateHeaderCurrent(newTo.id);
          if (source !== 'deeplink' && source !== 'api') {
            navHud.showTransition({
              direction: dir,
              toId: newTo.id,
              skippedIds: isUserScrollOrKeySource(source) ? getOrderedSkippedIds(newTo.id, dir) : [],
            });
          }

          const prevResolve = activeTransitionResolve;
          return new Promise<void>((resolve) => {
            activeTransitionResolve = resolve;
            prevResolve?.();
            notifyChange();
          });
        }

        // Subcase 2b: Reversing back to the leaving scene.
        burstSkippedSet.clear();
        const revDir: 1 | -1 = (activeCtx?.direction ?? 1) === 1 ? -1 : 1;
        if (source !== 'deeplink' && source !== 'api') {
          navHud.showTransition({ direction: revDir, toId: fromScene.id, skippedIds: [] });
        }

        if (
          activePhase === 'out' &&
          (fromScene.id === 'hero' || fromScene.id === 'outro' || fromScene.id === 'skills')
        ) {
          return reverseInPlaceToFromScene(source);
        }

        activeTargetIndex = activeFromIndex;
        activeSource = source;
        activeCtx = {
          direction: revDir,
          fromId: fromScene.id,
          toId: fromScene.id,
          outDuration: activeCtx?.outDuration,
          inDuration: activeCtx?.inDuration,
          instant: false,
          fastInterrupt: activeCtx?.fastInterrupt,
        };
        updateHeaderCurrent(fromScene.id);
        if (activeOutTl) {
          activeOutTl.timeScale(2.0);
        }

        const prevResolve = activeTransitionResolve;
        return new Promise<void>((resolve) => {
          activeTransitionResolve = resolve;
          prevResolve?.();
          notifyChange();
        });
      }

      // Case 3: Incoming scene is mid-in() -> interrupt cleanly and fast-exit it toward the new target.
      const interruptedIdx = activeTargetIndex;
      if (isUserScrollOrKeySource(source)) {
        if (targetIndex !== activeFromIndex && interruptedIdx >= 0) {
          burstSkippedSet.add(scenes[interruptedIdx]!.id);
          addIntermediateScenes(interruptedIdx, targetIndex);
        }
        burstSkippedSet.delete(scenes[targetIndex]!.id);
      } else {
        burstSkippedSet.clear();
        burstOriginIndex = interruptedIdx;
      }

      if (activeInTl) {
        activeInTl.eventCallback('onComplete', null);
        activeInTl.kill();
        activeInTl = null;
      }
      const prevResolve = activeTransitionResolve;
      activeTransitionResolve = null;
      prevResolve?.();

      currentIndex = interruptedIdx;
      return startTransition(targetIndex, source, true);
    }

    if (targetIndex === currentIndex) {
      return Promise.resolve();
    }

    return startTransition(targetIndex, source, false);
  }

  function stepScene(delta: 1 | -1, source: TransitionSource): void {
    const baseIndex = state === 'transitioning' && activeTargetIndex >= 0 ? activeTargetIndex : currentIndex;
    const nextIndex = Math.max(0, Math.min(scenes.length - 1, baseIndex + delta));
    if (nextIndex === baseIndex) return;
    void goTo(scenes[nextIndex]!.id, source);
  }

  function resetWheelState(): void {
    wheelAccum = 0;
    wheelGestureLocked = false;
    wheelDecaying = false;
    lastWheelAbsDelta = 0;
    lastWheelDir = 0;
    lastWheelTs = 0;
  }

  const observer = Observer.create({
    target: window,
    type: 'wheel,touch',
    preventDefault: true,
    wheelSpeed: 1,
    allowClicks: true,
    onWheel: (self) => {
      if (isDestroyed || modalBlocked || options.isModalOpen()) return;
      const ev = self.event as WheelEvent | undefined;
      if (!ev) return;

      const dx = normalizeWheelDeltaX(ev);
      const dy = normalizeWheelDeltaY(ev);
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);

      // Ignore horizontal-dominant gestures and zero-delta events.
      if (absDy < 0.5 || absDx > absDy) return;

      const now = performance.now();
      const evTs = ev.timeStamp > 0 ? ev.timeStamp : now;
      const gapMs = lastWheelTs > 0 ? Math.max(0, evTs - lastWheelTs) : Infinity;
      lastWheelTs = evTs;

      const dir = dy > 0 ? 1 : -1;
      const directionChanged = lastWheelDir !== 0 && dir !== lastWheelDir;

      // Reset accumulated/locked gesture state after genuine input silence.
      // Guard against main-thread stalls (e.g. cold Three.js shader compile): if still locked on a same-direction
      // flat/decaying sub-threshold event (< wheelThreshold), require >= 450ms silence before unlocking.
      if (gapMs >= CONFIG.scenes.timing.wheelResetMs) {
        const likelyStalledContinuation =
          wheelGestureLocked &&
          !directionChanged &&
          gapMs < 450 &&
          absDy <= Math.max(lastWheelAbsDelta * 1.15, CONFIG.scenes.timing.wheelThreshold - 0.5) &&
          absDy < CONFIG.scenes.timing.wheelThreshold;
        if (!likelyStalledContinuation) {
          wheelAccum = 0;
          wheelGestureLocked = false;
          wheelDecaying = false;
        }
      }

      // Suppress rapid duplicate events & continuous decaying trackpad inertia tails;
      // unlock on pause >= wheelResetMs, direction reversal, or strong re-acceleration.
      if (wheelGestureLocked) {
        const strongReAccel = wheelDecaying && absDy >= 26 && absDy > lastWheelAbsDelta * 1.8;
        if ((!directionChanged && !strongReAccel) || (!directionChanged && now < wheelRefractoryUntilMs - 80)) {
          if (absDy <= lastWheelAbsDelta * 1.15) {
            wheelDecaying = true;
          }
          lastWheelAbsDelta = Math.max(absDy, lastWheelAbsDelta * 0.92);
          return;
        }
        wheelGestureLocked = false;
        wheelDecaying = false;
        wheelAccum = 0;
      }

      if (now < wheelRefractoryUntilMs) {
        wheelAccum = 0;
        return;
      }

      if (wheelAccum !== 0 && Math.sign(wheelAccum) !== dir) {
        wheelAccum = 0;
      }

      wheelAccum += dy;
      lastWheelAbsDelta = absDy;
      lastWheelDir = dir;

      if (Math.abs(wheelAccum) >= CONFIG.scenes.timing.wheelThreshold) {
        const step: 1 | -1 = wheelAccum > 0 ? 1 : -1;
        wheelAccum = 0;
        wheelGestureLocked = true;
        wheelDecaying = false;
        wheelRefractoryUntilMs = now + CONFIG.scenes.timing.wheelRefractoryMs;

        const baseIdx =
          state === 'transitioning' && activeTargetIndex >= 0 ? activeTargetIndex : currentIndex;
        const nextIndex = baseIdx + step;
        if (nextIndex >= 0 && nextIndex < scenes.length) {
          void goTo(scenes[nextIndex]!.id, 'wheel');
        }
      }
    },
    onPress: (self) => {
      const ev = self.event;
      if (!(ev instanceof TouchEvent) && !(ev instanceof PointerEvent && ev.pointerType === 'touch')) {
        touchIgnored = true;
        return;
      }
      const target = ev.target as HTMLElement | null;
      touchIgnored = Boolean(
        modalBlocked ||
          options.isModalOpen() ||
          target?.closest('.skills__stage, .skills__sphere, .projects-3d-stage, .testimonials__viewport'),
      );
      touchStartX = self.x ?? 0;
      touchStartY = self.y ?? 0;
    },
    onRelease: (self) => {
      if (touchIgnored || isDestroyed || modalBlocked || options.isModalOpen()) return;

      const dx = (self.x ?? touchStartX) - touchStartX;
      const dy = (self.y ?? touchStartY) - touchStartY;
      if (Math.abs(dy) < 50 || Math.abs(dx) > Math.abs(dy)) return;

      // Swipe up (dy < 0) -> next scene; swipe down (dy > 0) -> previous scene.
      const step: 1 | -1 = dy < 0 ? 1 : -1;
      const baseIdx =
        state === 'transitioning' && activeTargetIndex >= 0 ? activeTargetIndex : currentIndex;
      const nextIndex = baseIdx + step;
      if (nextIndex >= 0 && nextIndex < scenes.length) {
        void goTo(scenes[nextIndex]!.id, 'touch');
      }
    },
  });

  if (modalBlocked) {
    observer.disable();
  }

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (isDestroyed || modalBlocked || options.isModalOpen()) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(INTERACTIVE_KEY_SELECTOR)) return;

    // Preserve Space on custom role="button" controls (e.g., testimonial cards).
    if (event.key === ' ' && target?.closest('[role="button"], [role="radio"]')) return;

    if (event.key === 'ArrowDown' || event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey)) {
      event.preventDefault();
      stepScene(1, 'keyboard');
    } else if (event.key === 'ArrowUp' || event.key === 'PageUp' || (event.key === ' ' && event.shiftKey)) {
      event.preventDefault();
      stepScene(-1, 'keyboard');
    } else if (event.key === 'Home') {
      event.preventDefault();
      void goTo(scenes[0]!.id, 'keyboard');
    } else if (event.key === 'End') {
      event.preventDefault();
      void goTo(scenes[scenes.length - 1]!.id, 'keyboard');
    }
  };
  document.addEventListener('keydown', handleKeyDown);

  const handleDocumentClick = (event: MouseEvent): void => {
    if (isDestroyed || modalBlocked || options.isModalOpen()) return;
    const target = event.target instanceof Element ? event.target : null;
    const anchor = target?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!anchor) return;

    const hash = anchor.getAttribute('href');
    if (!hash || hash === '#') return;

    const mapped = HASH_TO_SCENE[hash];
    if (!mapped) return;

    if (findSceneIndex(mapped) === -1) return;

    event.preventDefault();
    void goTo(mapped, 'nav');
  };
  document.addEventListener('click', handleDocumentClick, true);

  const handleFocusIn = (event: FocusEvent): void => {
    if (isDestroyed || modalBlocked || options.isModalOpen()) return;
    const target = event.target instanceof Node ? event.target : null;
    if (!target) return;

    for (let i = 0; i < scenes.length; i++) {
      if (scenes[i]!.el.contains(target)) {
        if (i !== currentIndex && i !== activeTargetIndex) {
          void goTo(scenes[i]!.id, 'focus');
        }
        return;
      }
    }
  };
  document.addEventListener('focusin', handleFocusIn);

  const handleVisibilityChange = (): void => {
    isTabHidden = document.hidden;
    if (isTabHidden) {
      activeOutTl?.pause();
      activeGapCall?.pause();
      activeInTl?.pause();
      initialIntroTl?.pause();
    } else {
      activeOutTl?.resume();
      activeGapCall?.resume();
      activeInTl?.resume();
      initialIntroTl?.resume();
    }
    scenes[currentIndex]?.onVisibilityChange?.(isTabHidden);
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const handleWindowResizeImmediate = (): void => {
    if (isDestroyed) return;
    if (initialIntroTl !== null) {
      initialIntroTl.progress(1, true).kill();
      initialIntroTl = null;
      pixelEngine.setProgress(scenes[currentIndex]!.hasPortrait ? 1 : 0);
    }
    if (state === 'transitioning') {
      completeTransitionImmediately();
    }
  };
  window.addEventListener('resize', handleWindowResizeImmediate, { passive: true });

  // Mount every scene and initialize starting scene (deep link instant vs default hero animated).
  document.documentElement.classList.add('scenes');
  window.scrollTo(0, 0);

  const navHud = createSceneNavigatorHud({
    scenes,
    onJumpToScene: (id) => {
      void goTo(id, 'nav');
    },
  });

  for (const scene of scenes) {
    scene.mount();
    setSceneHidden(scene);
  }

  const initialHash = window.location.hash;
  const deepLinkId = initialHash ? HASH_TO_SCENE[initialHash] : undefined;
  const deepLinkIndex = deepLinkId ? findSceneIndex(deepLinkId) : -1;

  if (deepLinkIndex >= 0) {
    // Deep link on load: show target scene IMMEDIATELY (no animation, in() duration 0 + onActive).
    currentIndex = deepLinkIndex;
    const targetScene = scenes[currentIndex]!;
    targetScene.prepare?.();
    setSceneActiveDom(targetScene);
    const instantTl = targetScene.in({
      direction: 1,
      fromId: null,
      toId: targetScene.id,
      instant: true,
    });
    instantTl.progress(1, true).kill();
    pixelEngine.setProgress(targetScene.hasPortrait ? 1 : 0);
    updateHeaderCurrent(targetScene.id);
    syncUrlHash(targetScene);
    targetScene.onActive();
  } else {
    // Default load at Hero: show hero active and play its entrance cleanly.
    currentIndex = 0;
    const heroScene = scenes[0]!;
    setSceneActiveDom(heroScene);
    updateHeaderCurrent(heroScene.id);
    const heroIntroTl = heroScene.in({
      direction: 1,
      fromId: null,
      toId: heroScene.id,
      instant: false,
    });
    initialIntroTl = heroIntroTl;
    heroIntroTl.eventCallback('onComplete', () => {
      if (initialIntroTl === heroIntroTl) {
        initialIntroTl = null;
      }
      if (!isDestroyed && currentIndex === 0 && state === 'idle') {
        heroScene.onActive();
      }
    });
  }

  notifyChange();

  const api: SceneManager = {
    goTo,
    getCurrentId: () => scenes[currentIndex]!.id,
    getState: () => state,
    getSnapshot,
    setModalOpen: (open: boolean) => {
      modalBlocked = open;
      if (open) {
        observer.disable();
        resetWheelState();
        navHud.hideImmediate();
      } else if (!isDestroyed) {
        observer.enable();
      }
    },
    handleResize: () => {
      if (isDestroyed) return;
      if (initialIntroTl !== null) {
        initialIntroTl.progress(1, true).kill();
        initialIntroTl = null;
        pixelEngine.setProgress(scenes[currentIndex]!.hasPortrait ? 1 : 0);
      }
      if (state === 'transitioning') {
        completeTransitionImmediately();
      }
      scenes[currentIndex]?.onResize?.();
    },
    destroy: () => {
      if (isDestroyed) return;
      isDestroyed = true;

      if (announceTimer !== null) {
        window.clearTimeout(announceTimer);
        announceTimer = null;
      }

      transitionToken++;
      clearActiveTransitionHandles();
      initialIntroTl?.kill();
      initialIntroTl = null;
      activeTransitionResolve?.();
      activeTransitionResolve = null;

      observer.kill();
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleDocumentClick, true);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', handleWindowResizeImmediate);
      navHud.destroy();
      resetSkipBurst();
      announcerEl.remove();

      for (const scene of scenes) {
        scene.onInactive();
        scene.unmount();
        scene.el.classList.remove('scene--active', 'scene--visible', 'scene--entering', 'scene--leaving');
        scene.el.removeAttribute('aria-hidden');
        scene.el.inert = false;
        gsap.set(scene.el, { clearProps: 'opacity,visibility,transform,filter' });
      }

      const header = document.getElementById('site-header');
      if (header) {
        for (const link of header.querySelectorAll<HTMLAnchorElement>('a[aria-current="page"]')) {
          link.removeAttribute('aria-current');
        }
      }

      document.documentElement.classList.remove('scenes');
      Reflect.deleteProperty(document.documentElement, '__sceneManager');
    },
  };

  // Scoped diagnostic & test handle on <html> while scene mode is active.
  Reflect.set(document.documentElement, '__sceneManager', api);

  return api;
}
