import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT } from '../content';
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

let speakHandler: ((burst: SpokenWordBurst) => void) | null = null;
let clearHandler: (() => void) | null = null;
let cachedOriginX = 0;
let cachedOriginY = 0;

let handleHeroPointerDown: (() => void) | null = null;
let handleSkipKeyDown: (() => void) | null = null;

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

export function setSpeechOrigin(x: number, y: number): void {
  cachedOriginX = x;
  cachedOriginY = y;
  speech?.setOrigin(x, y);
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

  handleHeroPointerDown = (): void => {
    if (speech?.isActive()) {
      completeSpeechImmediately();
    }
  };
  sectionEl.addEventListener('pointerdown', handleHeroPointerDown);

  handleSkipKeyDown = (): void => {
    if (document.documentElement.classList.contains('is-modal-open')) return;
    if (speech?.isActive()) {
      completeSpeechImmediately();
    }
  };
  window.addEventListener('keydown', handleSkipKeyDown);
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
  cancelPendingReplay();
  speech?.destroy();
  speech = null;

  if (sectionEl && handleHeroPointerDown) {
    sectionEl.removeEventListener('pointerdown', handleHeroPointerDown);
  }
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
  handleHeroPointerDown = null;
  handleSkipKeyDown = null;
  needsReplay = false;
}
