import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
import * as pixelEngine from '../engine/pixelEngine';
import type { SceneDefinition, SceneTransitionContext } from '../scenes/sceneTypes';
import { prefersReducedMotion } from '../utils/reducedMotion';
import {
  createWordSpeechController,
  type SpeechMode,
  type SpokenWordBurst,
  type WordSpeechController,
} from '../utils/wordSpeech';

export type { SpeechMode, SpokenWordBurst };

let sectionEl: HTMLElement | null = null;
let copyEl: HTMLElement | null = null;
let scrollHintEl: HTMLElement | null = null;
let speech: WordSpeechController | null = null;

let needsReplay = false;
let currentDissolveProgress = 0;
let currentFaceProgress = 0;
let replayRestCall: gsap.core.Tween | null = null;

// Scene-mode isolated state (unused when flag is off)
let isSceneMode = false;
let isSceneActive = false;
let hasSpokenInScene = false;
let speechTriggeredThisSceneIn = false;
let awaitingOriginForSceneSpeech = false;
let hasSpeechOrigin = false;
let originFallbackCall: gsap.core.Tween | null = null;
let sceneHintTween: gsap.core.Tween | null = null;

const SCENE_NAV_KEYS = new Set([
  'ArrowDown',
  'ArrowUp',
  'PageDown',
  'PageUp',
  'Home',
  'End',
  'Tab',
  'Shift',
  'Control',
  'Alt',
  'Meta',
]);

let speakHandler: ((burst: SpokenWordBurst) => void) | null = null;
let clearHandler: (() => void) | null = null;
let cachedOriginX = 0;
let cachedOriginY = 0;

let handleSkipKeyDown: ((event: KeyboardEvent) => void) | null = null;

function cancelPendingReplay(): void {
  replayRestCall?.kill();
  replayRestCall = null;
}

function maybeScheduleReplay(): void {
  if (prefersReducedMotion() || !needsReplay || !speech || speech.getState() !== 'idle') {
    cancelPendingReplay();
    return;
  }

  const atTopRest =
    currentDissolveProgress <= 0.004 &&
    currentFaceProgress >= 0.995 &&
    window.scrollY <= 8;

  if (!atTopRest) {
    cancelPendingReplay();
    return;
  }

  if (replayRestCall !== null) return;

  // Short rest confirmation ensures replay never fires while mid-scroll or bouncing off top.
  replayRestCall = gsap.delayedCall(CONFIG.heroSpeech.replayRestDelaySec, () => {
    replayRestCall = null;
    if (
      !prefersReducedMotion() &&
      needsReplay &&
      speech &&
      speech.getState() === 'idle' &&
      currentDissolveProgress <= 0.004 &&
      currentFaceProgress >= 0.995 &&
      window.scrollY <= 8
    ) {
      needsReplay = false;
      startSpeech('replay');
    }
  });
}

export function onWordSpeak(
  onSpeak: (burst: SpokenWordBurst) => void,
  onClear: () => void,
): void {
  speakHandler = onSpeak;
  clearHandler = onClear;
  speech?.setHandlers(onSpeak, onClear);
}

function cancelOriginFallback(): void {
  originFallbackCall?.kill();
  originFallbackCall = null;
}

export function setSpeechOrigin(x: number, y: number): void {
  cachedOriginX = x;
  cachedOriginY = y;
  hasSpeechOrigin = x > 0 || y > 0;
  if (hasSpeechOrigin) {
    cancelOriginFallback();
  }
  speech?.setOrigin(x, y);
  if (isSceneMode && awaitingOriginForSceneSpeech && hasSpeechOrigin) {
    tryTriggerSceneSpeech();
  }
}

function killSceneHintTween(): void {
  sceneHintTween?.kill();
  sceneHintTween = null;
}

function tryTriggerSceneSpeech(): void {
  if (!isSceneMode || !speech || speechTriggeredThisSceneIn) return;
  if (pixelEngine.getProgress() < CONFIG.scenes.hero.speechStartProgress) return;
  if (!hasSpeechOrigin) {
    awaitingOriginForSceneSpeech = true;
    // Never leave the Hero blank forever if portrait.png is slow or fails to load.
    if (originFallbackCall === null) {
      originFallbackCall = gsap.delayedCall(1.8, () => {
        originFallbackCall = null;
        if (!isSceneMode || !speech || speechTriggeredThisSceneIn || !awaitingOriginForSceneSpeech) {
          return;
        }
        const fx = Math.round(window.innerWidth * 0.62);
        const fy = Math.round(window.innerHeight * 0.56);
        cachedOriginX = fx;
        cachedOriginY = fy;
        hasSpeechOrigin = true;
        speech.setOrigin(fx, fy);
        awaitingOriginForSceneSpeech = false;
        speechTriggeredThisSceneIn = true;
        const mode: SpeechMode = hasSpokenInScene ? 'replay' : 'initial';
        hasSpokenInScene = true;
        speech.start(mode, 0);
      });
    }
    return;
  }
  cancelOriginFallback();
  awaitingOriginForSceneSpeech = false;
  speechTriggeredThisSceneIn = true;
  const mode: SpeechMode = hasSpokenInScene ? 'replay' : 'initial';
  hasSpokenInScene = true;
  speech.start(mode, 0);
}

export function setFaceProgress(faceProgress: number): void {
  currentFaceProgress = faceProgress < 0 ? 0 : faceProgress > 1 ? 1 : faceProgress;
  maybeScheduleReplay();
}

export function startSpeech(mode: SpeechMode = 'initial'): void {
  cancelPendingReplay();
  if (!speech) return;

  if (prefersReducedMotion()) {
    speech.skipImmediately();
    return;
  }

  if (mode === 'initial' && window.scrollY > window.innerHeight * 0.25) {
    // Loaded mid-page: keep unspoken so returning to top triggers a clean replay.
    speech.resetUnspoken();
    needsReplay = true;
    return;
  }

  needsReplay = false;
  if (scrollHintEl) {
    scrollHintEl.style.opacity = '0.35';
  }

  const delaySec = mode === 'initial' ? CONFIG.heroSpeech.startDelaySec : 0;
  speech.start(mode, delaySec);
}

export function completeSpeechImmediately(): void {
  cancelPendingReplay();
  needsReplay = false;
  speech?.skipImmediately();
}

export function setReducedMotion(reduced: boolean): void {
  if (reduced) {
    completeSpeechImmediately();
  }
}

export function init(): void {
  sectionEl = document.getElementById('hero');
  if (!sectionEl) return;

  needsReplay = false;
  currentDissolveProgress = 0;
  currentFaceProgress = 0;

  const container = document.createElement('div');
  container.className = 'container';

  const grid = document.createElement('div');
  grid.className = 'hero__grid';

  copyEl = document.createElement('div');
  copyEl.className = 'hero__copy';

  const heading = document.createElement('h1');
  heading.id = 'hero-heading';
  heading.className = 'hero__lines';

  speech = createWordSpeechController({
    container: heading,
    lines: CONTENT.hero.lines,
    lineClassName: 'hero__line',
    wordClassName: 'hero__word',
    getLineColor: (lineIndex: number) => {
      if (lineIndex === 1) return CONFIG.colors.accent;
      if (lineIndex === 3) return CONFIG.colors.textMuted;
      return CONFIG.colors.textPrimary;
    },
    onAllWordsSettled: () => {
      if (isSceneMode) {
        if (scrollHintEl && (isSceneActive || speechTriggeredThisSceneIn)) {
          killSceneHintTween();
          sceneHintTween = gsap.to(scrollHintEl, {
            opacity: 1,
            duration: CONFIG.scenes.hero.hintFadeDuration,
            ease: CONFIG.scenes.hero.inEase,
            onComplete: () => {
              sceneHintTween = null;
              if (scrollHintEl) {
                gsap.set(scrollHintEl, { clearProps: 'opacity,visibility,transform' });
              }
            },
          });
        }
        return;
      }
      if (scrollHintEl && currentDissolveProgress <= 0.02) {
        scrollHintEl.style.opacity = '1';
      }
    },
  });

  speech.setOrigin(cachedOriginX, cachedOriginY);
  if (speakHandler && clearHandler) {
    speech.setHandlers(speakHandler, clearHandler);
  }

  copyEl.appendChild(heading);

  const portraitSlot = document.createElement('div');
  portraitSlot.className = 'hero__portrait-slot';
  portraitSlot.setAttribute('aria-hidden', 'true');

  grid.append(copyEl, portraitSlot);
  container.appendChild(grid);

  scrollHintEl = document.createElement('p');
  scrollHintEl.className = 'hero__scroll-hint';

  const dot = document.createElement('span');
  dot.className = 'hero__scroll-dot';
  dot.setAttribute('aria-hidden', 'true');

  const hintText = document.createElement('span');
  hintText.textContent = CONTENT.hero.scrollHint;

  scrollHintEl.append(dot, hintText);
  sectionEl.replaceChildren(container, scrollHintEl);

  handleSkipKeyDown = (event: KeyboardEvent): void => {
    if (document.documentElement.classList.contains('is-modal-open')) return;
    if (isSceneMode && (!isSceneActive || SCENE_NAV_KEYS.has(event.key))) return;
    if (speech?.isActive()) {
      completeSpeechImmediately();
    }
  };
  window.addEventListener('keydown', handleSkipKeyDown);
}

function clearInlineMotion(el: HTMLElement | null): void {
  if (!el) return;
  gsap.set(el, { clearProps: 'opacity,visibility,transform' });
}

export function getSceneDefinition(): SceneDefinition | null {
  if (!sectionEl) return null;
  const el = sectionEl;

  return {
    id: 'hero',
    hash: '',
    label: CONTENT.scenes.labels.hero,
    el,
    headingSelector: '#hero-heading',
    hasPortrait: true,

    mount(): void {
      isSceneMode = true;
      isSceneActive = false;
      hasSpokenInScene = false;
      speechTriggeredThisSceneIn = false;
      awaitingOriginForSceneSpeech = false;
      cancelPendingReplay();
      killSceneHintTween();
      if (sectionEl) sectionEl.style.pointerEvents = '';
      clearInlineMotion(copyEl);
      clearInlineMotion(scrollHintEl);
    },

    unmount(): void {
      isSceneMode = false;
      isSceneActive = false;
      speechTriggeredThisSceneIn = false;
      awaitingOriginForSceneSpeech = false;
      killSceneHintTween();
      if (sectionEl) sectionEl.style.pointerEvents = '';
      clearInlineMotion(copyEl);
      clearInlineMotion(scrollHintEl);
    },

    in(ctx: SceneTransitionContext): gsap.core.Timeline {
      const cfg = CONFIG.scenes.hero;
      killSceneHintTween();
      speechTriggeredThisSceneIn = false;
      awaitingOriginForSceneSpeech = false;
      clearInlineMotion(copyEl);

      if (ctx.instant) {
        pixelEngine.setProgress(1);
        speech?.skipImmediately();
        hasSpokenInScene = true;
        speechTriggeredThisSceneIn = true;
        clearInlineMotion(scrollHintEl);
        return gsap.timeline();
      }

      speech?.resetUnspoken();
      if (scrollHintEl) {
        scrollHintEl.style.opacity = '0';
      }

      const remainingAssemble = cfg.assembleDuration * Math.max(0, 1 - pixelEngine.getProgress());
      void pixelEngine.assemble({ duration: cfg.assembleDuration });

      const tl = gsap.timeline({
        onUpdate: () => {
          tryTriggerSceneSpeech();
        },
        onComplete: () => {
          tryTriggerSceneSpeech();
          clearInlineMotion(copyEl);
        },
      });

      // Hold until portrait assemble completes from the current p (in() starts after out + gap in Round G).
      const minInDur = ctx.fastInterrupt
        ? Math.max(0.35, remainingAssemble + 0.05)
        : (ctx.inDuration ?? CONFIG.scenes.timing.in);
      const holdDur = Math.max(minInDur, remainingAssemble + 0.05);
      tl.to({}, { duration: holdDur }, 0);

      return tl;
    },

    out(ctx: SceneTransitionContext): gsap.core.Timeline {
      const cfg = CONFIG.scenes.hero;
      const baseOutDur = ctx.outDuration ?? CONFIG.scenes.timing.out;
      const curP = pixelEngine.getProgress();
      const outDur = ctx.fastInterrupt
        ? Math.max(0.28, Math.min(baseOutDur, 0.26 + curP * 0.34))
        : baseOutDur;
      const disperseDur = ctx.fastInterrupt ? cfg.disperseDuration * 0.65 : cfg.disperseDuration;
      const textDur = ctx.fastInterrupt ? Math.min(0.28, outDur) : Math.min(cfg.outTextDuration, outDur);
      isSceneActive = false;
      speechTriggeredThisSceneIn = false;
      awaitingOriginForSceneSpeech = false;
      killSceneHintTween();

      speech?.cancel(textDur, false);
      void pixelEngine.disperse({ duration: disperseDur });

      const tl = gsap.timeline({
        onComplete: () => {
          speech?.resetUnspoken();
        },
      });

      if (copyEl) {
        tl.to(
          copyEl,
          {
            y: -cfg.outLiftY * ctx.direction,
            opacity: 0,
            duration: textDur,
            ease: cfg.outEase,
          },
          0,
        );
      }

      if (scrollHintEl) {
        tl.to(
          scrollHintEl,
          {
            opacity: 0,
            duration: Math.min(0.25, textDur),
            ease: cfg.outEase,
          },
          0,
        );
      }

      if (tl.duration() < outDur) {
        tl.to({}, { duration: outDur - tl.duration() }, tl.duration());
      }

      return tl;
    },

    onActive(): void {
      isSceneActive = true;
      tryTriggerSceneSpeech();
      if (speech?.isCompleted()) {
        clearInlineMotion(scrollHintEl);
      }
    },

    onInactive(): void {
      isSceneActive = false;
      speechTriggeredThisSceneIn = false;
      awaitingOriginForSceneSpeech = false;
      cancelOriginFallback();
      cancelPendingReplay();
      killSceneHintTween();
      speech?.resetUnspoken();
      clearInlineMotion(copyEl);
      clearInlineMotion(scrollHintEl);
    },
  };
}

/**
 * Progress (0 -> 1) tracks the pinned hero dissolve:
 * fades and lifts copy out, resets to unspoken once faded, and triggers fast replay on return.
 */
export function update(progress: number): void {
  const clamped = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  currentDissolveProgress = clamped;

  if (!prefersReducedMotion() && speech) {
    if (clamped > 0.04 && speech.getState() === 'speaking') {
      speech.cancel();
      needsReplay = true;
    }

    if (clamped >= CONFIG.heroSpeech.dissolveResetProgress && !needsReplay) {
      speech.resetUnspoken();
      needsReplay = true;
    }
  }

  if (sectionEl) {
    sectionEl.style.pointerEvents = clamped > 0.35 ? 'none' : '';
  }

  if (copyEl) {
    const opacity = Math.max(0, 1 - clamped * 1.35);
    const driftY = -clamped * CONFIG.hero.dissolveDriftYPx;
    copyEl.style.opacity = opacity.toFixed(3);
    copyEl.style.transform = clamped > 0.001 ? `translate3d(0, ${driftY.toFixed(1)}px, 0)` : '';
  }

  if (scrollHintEl) {
    if (clamped > 0.02) {
      const hintOpacity = Math.max(0, 1 - clamped * 3);
      scrollHintEl.style.opacity = hintOpacity.toFixed(3);
    } else if (speech?.isCompleted()) {
      scrollHintEl.style.opacity = '1';
    } else {
      scrollHintEl.style.opacity = '0.35';
    }
  }

  maybeScheduleReplay();
}

export function destroy(): void {
  cancelOriginFallback();
  cancelPendingReplay();
  killSceneHintTween();
  speech?.destroy();
  speech = null;
  isSceneMode = false;
  isSceneActive = false;
  hasSpokenInScene = false;
  speechTriggeredThisSceneIn = false;
  awaitingOriginForSceneSpeech = false;
  hasSpeechOrigin = false;

  if (handleSkipKeyDown) {
    window.removeEventListener('keydown', handleSkipKeyDown);
  }

  if (sectionEl) {
    sectionEl.replaceChildren();
  }

  sectionEl = null;
  copyEl = null;
  scrollHintEl = null;
  speakHandler = null;
  clearHandler = null;
  handleSkipKeyDown = null;
  needsReplay = false;
}
