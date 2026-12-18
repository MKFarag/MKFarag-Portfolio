import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT, type OutroAction } from '../content';
import { prefersReducedMotion } from '../utils/reducedMotion';
import { createReveal, type RevealHandle } from '../utils/reveal';
import {
  createWordSpeechController,
  type SpeechMode,
  type SpokenWordBurst,
  type WordSpeechController,
} from '../utils/wordSpeech';

let sectionEl: HTMLElement | null = null;
let ctaWrapEl: HTMLElement | null = null;
let speech: WordSpeechController | null = null;
let revealHandle: RevealHandle | null = null;

let currentOutroProgress = 0;
let currentFaceProgress = 0;
let hasSpokenOnce = false;
let isCtaVisible = false;
let lastScrollAtMs = performance.now();
let stillTimer: number | null = null;
let ctaTween: gsap.core.Tween | null = null;

let speakHandler: ((burst: SpokenWordBurst) => void) | null = null;
let clearHandler: (() => void) | null = null;
let openContactHandler: ((trigger: HTMLElement) => void) | null = null;
let cachedOriginX = 0;
let cachedOriginY = 0;

let handleOutroPointerDown: ((event: PointerEvent) => void) | null = null;
let handleSkipKeyDown: ((event: KeyboardEvent) => void) | null = null;
let handleWindowScroll: (() => void) | null = null;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Computes instantaneous scroll progress matching start 'top 100%' -> end 'top 20%'
 * so speech cancels immediately on rapid upward scroll or jump without waiting for scrub lag.
 */
function getLiveScrollProgress(): number {
  if (!sectionEl) return 0;
  const vh = Math.max(1, window.innerHeight);
  const top = sectionEl.getBoundingClientRect().top;
  return clamp01((vh - top) / (vh * 0.8));
}

function createActionControl(action: OutroAction): HTMLElement {
  if (action.action === 'open-contact') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `btn btn--${action.variant}`;
    button.dataset.action = 'open-contact';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      openContactHandler?.(button);
    });
    return button;
  }

  const link = document.createElement('a');
  link.className = `btn btn--${action.variant}`;
  link.href = action.href ?? '#';
  link.textContent = action.label;

  if (action.external) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }

  if (action.download) {
    link.download = action.download;
  }

  return link;
}

function cancelStillTimer(): void {
  if (stillTimer !== null) {
    window.clearTimeout(stillTimer);
    stillTimer = null;
  }
}

function hideCtaImmediately(): void {
  ctaTween?.kill();
  ctaTween = null;
  isCtaVisible = false;
  if (!ctaWrapEl) return;
  ctaWrapEl.style.visibility = 'hidden';
  ctaWrapEl.style.opacity = '0';
  ctaWrapEl.style.transform = '';
  ctaWrapEl.style.pointerEvents = 'none';
}

function hideCtaAnimated(): void {
  ctaTween?.kill();
  ctaTween = null;
  isCtaVisible = false;
  if (!ctaWrapEl) return;

  ctaWrapEl.style.pointerEvents = 'none';
  if (prefersReducedMotion() || Number.parseFloat(ctaWrapEl.style.opacity || '0') <= 0.005) {
    hideCtaImmediately();
    return;
  }

  ctaTween = gsap.to(ctaWrapEl, {
    autoAlpha: 0,
    duration: CONFIG.outro.fadeOutDurationSec,
    ease: 'power2.out',
    overwrite: 'auto',
    onComplete: () => {
      ctaTween = null;
    },
  });
}

function showCta(instant: boolean): void {
  ctaTween?.kill();
  ctaTween = null;
  isCtaVisible = true;
  if (!ctaWrapEl) return;

  ctaWrapEl.style.pointerEvents = 'auto';
  if (instant || prefersReducedMotion()) {
    ctaWrapEl.style.visibility = 'visible';
    ctaWrapEl.style.opacity = '1';
    ctaWrapEl.style.transform = '';
    return;
  }

  ctaTween = gsap.fromTo(
    ctaWrapEl,
    { autoAlpha: 0, y: CONFIG.outro.ctaFadeOffsetYPx },
    {
      autoAlpha: 1,
      y: 0,
      duration: 0.45,
      ease: 'power2.out',
      overwrite: 'auto',
      clearProps: 'transform',
      onComplete: () => {
        ctaTween = null;
      },
    },
  );
}

function cancelOutroSpeech(): void {
  cancelStillTimer();
  speech?.cancel(CONFIG.outro.fadeOutDurationSec);
  hideCtaAnimated();
}

export function cancel(): void {
  lastScrollAtMs = performance.now();
  cancelOutroSpeech();
}

function canPlayOutroSpeech(): boolean {
  const cfg = CONFIG.outro;
  return (
    !prefersReducedMotion() &&
    speech !== null &&
    speech.getState() === 'idle' &&
    currentOutroProgress >= cfg.speechTriggerFaceProgress &&
    currentFaceProgress >= cfg.speechTriggerFaceProgress &&
    getLiveScrollProgress() >= cfg.speechTriggerFaceProgress
  );
}

function scheduleStillSpeechCheck(): void {
  if (!canPlayOutroSpeech()) {
    cancelStillTimer();
    return;
  }

  if (stillTimer !== null) return;

  const restMs = CONFIG.outro.restDelaySec * 1000;
  const elapsedMs = performance.now() - lastScrollAtMs;
  const waitMs = Math.max(0, restMs - elapsedMs);

  stillTimer = window.setTimeout(() => {
    stillTimer = null;
    if (!canPlayOutroSpeech()) return;
    if (performance.now() - lastScrollAtMs < restMs - 16) {
      scheduleStillSpeechCheck();
      return;
    }

    const mode: SpeechMode = hasSpokenOnce ? 'replay' : 'initial';
    hasSpokenOnce = true;
    hideCtaImmediately();
    speech?.start(mode, 0);
  }, waitMs);
}

export function onWordSpeak(
  onSpeak: (burst: SpokenWordBurst) => void,
  onClear: () => void,
): void {
  speakHandler = onSpeak;
  clearHandler = onClear;
  speech?.setHandlers(onSpeak, onClear);
}

export function onOpenContact(handler: (trigger: HTMLElement) => void): void {
  openContactHandler = handler;
}

export function setSpeechOrigin(x: number, y: number): void {
  cachedOriginX = x;
  cachedOriginY = y;
  speech?.setOrigin(x, y);
}

export function setFaceProgress(faceProgress: number): void {
  currentFaceProgress = clamp01(faceProgress);
  scheduleStillSpeechCheck();
}

export function completeSpeechImmediately(): void {
  cancelStillTimer();
  speech?.skipImmediately();
  showCta(true);
}

export function setReducedMotion(reduced: boolean): void {
  if (reduced) {
    completeSpeechImmediately();
  }
}

export function init(): void {
  sectionEl = document.getElementById('outro');

  currentOutroProgress = 0;
  currentFaceProgress = 0;
  hasSpokenOnce = false;
  isCtaVisible = false;
  lastScrollAtMs = performance.now();

  const reduced = prefersReducedMotion();

  if (sectionEl) {
    const container = document.createElement('div');
    container.className = 'container';

    const grid = document.createElement('div');
    grid.className = 'outro__grid';

    const content = document.createElement('div');
    content.className = 'outro__content';

    const heading = document.createElement('h2');
    heading.id = 'outro-heading';
    heading.className = 'outro__lines';

    speech = createWordSpeechController({
      container: heading,
      lines: CONTENT.outro.lines,
      lineClassName: 'outro__line',
      wordClassName: 'outro__word',
      getLineColor: (lineIndex: number) =>
        lineIndex === CONTENT.outro.accentLineIndex
          ? CONFIG.colors.accent
          : CONFIG.colors.textPrimary,
      onAllWordsSettled: () => {
        showCta(false);
      },
    });

    speech.setOrigin(cachedOriginX, cachedOriginY);
    if (speakHandler && clearHandler) {
      speech.setHandlers(speakHandler, clearHandler);
    }

    ctaWrapEl = document.createElement('div');
    ctaWrapEl.className = 'outro__cta';

    const sub = document.createElement('p');
    sub.className = 'outro__sub';
    sub.textContent = CONTENT.outro.sub;

    const actions = document.createElement('div');
    actions.className = 'outro__actions';

    const primaryRow = document.createElement('div');
    primaryRow.className = 'outro__actions-primary';

    const secondaryRow = document.createElement('div');
    secondaryRow.className = 'outro__actions-secondary';

    for (const action of CONTENT.outro.actions) {
      const ctrl = createActionControl(action);
      if (action.variant === 'primary') {
        primaryRow.appendChild(ctrl);
      } else {
        secondaryRow.appendChild(ctrl);
      }
    }

    actions.append(primaryRow, secondaryRow);

    ctaWrapEl.append(sub, actions);

    if (reduced) {
      showCta(true);
    } else {
      hideCtaImmediately();
    }

    content.append(heading, ctaWrapEl);

    // Right half reserved for the reassembled pixel portrait (same split as Hero).
    const portraitSlot = document.createElement('div');
    portraitSlot.className = 'outro__portrait-slot';
    portraitSlot.setAttribute('aria-hidden', 'true');

    grid.append(content, portraitSlot);
    container.appendChild(grid);
    sectionEl.replaceChildren(container);

    // Symmetric fade in/out for Outro non-canvas container via shared reveal helper.
    revealHandle = createReveal({
      trigger: sectionEl,
      targets: [content],
      yOffset: 0,
    });

    // Click/tap anywhere in the outro (except links/buttons) or any key skips to final state (done).
    handleOutroPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('a, button')) return;
      if (speech?.getState() === 'speaking') {
        completeSpeechImmediately();
      }
    };
    sectionEl.addEventListener('pointerdown', handleOutroPointerDown);

    handleSkipKeyDown = (event: KeyboardEvent): void => {
      if (document.documentElement.classList.contains('is-modal-open')) return;
      if (speech?.getState() === 'speaking') {
        if (event.key === ' ') {
          event.preventDefault();
        }
        completeSpeechImmediately();
      }
    };
    window.addEventListener('keydown', handleSkipKeyDown);

    handleWindowScroll = (): void => {
      lastScrollAtMs = performance.now();
      const liveP = getLiveScrollProgress();

      if (liveP < CONFIG.outro.speechCancelFaceProgress) {
        if (speech?.getState() !== 'idle' || isCtaVisible) {
          cancelOutroSpeech();
        } else {
          cancelStillTimer();
        }
        return;
      }

      if (stillTimer !== null) {
        cancelStillTimer();
      }
      scheduleStillSpeechCheck();
    };
    window.addEventListener('scroll', handleWindowScroll, { passive: true });
  }
}

/**
 * Progress p (0 -> 1) is scrubbed by ScrollTrigger as Outro top moves 100% -> 20% of viewport.
 * Starts speech when p >= 0.85 and scroll is still for 300ms; cancels immediately when p < 0.6.
 */
export function update(progress: number): void {
  const clamped = clamp01(progress);
  currentOutroProgress = clamped;

  if (sectionEl) {
    sectionEl.dataset.outroProgress = clamped.toFixed(4);
  }

  if (prefersReducedMotion()) {
    showCta(true);
    return;
  }

  const liveP = getLiveScrollProgress();
  if (
    clamped < CONFIG.outro.speechCancelFaceProgress ||
    liveP < CONFIG.outro.speechCancelFaceProgress
  ) {
    if (speech?.getState() !== 'idle' || isCtaVisible) {
      cancelOutroSpeech();
    } else {
      cancelStillTimer();
    }
    return;
  }

  scheduleStillSpeechCheck();
}

export function destroy(): void {
  cancelStillTimer();
  revealHandle?.destroy();
  revealHandle = null;
  ctaTween?.kill();
  ctaTween = null;
  speech?.destroy();
  speech = null;

  if (sectionEl && handleOutroPointerDown) {
    sectionEl.removeEventListener('pointerdown', handleOutroPointerDown);
  }
  if (handleSkipKeyDown) {
    window.removeEventListener('keydown', handleSkipKeyDown);
  }
  if (handleWindowScroll) {
    window.removeEventListener('scroll', handleWindowScroll);
  }

  if (sectionEl) {
    sectionEl.replaceChildren();
  }

  sectionEl = null;
  ctaWrapEl = null;
  speakHandler = null;
  clearHandler = null;
  openContactHandler = null;
  handleOutroPointerDown = null;
  handleSkipKeyDown = null;
  handleWindowScroll = null;
}
