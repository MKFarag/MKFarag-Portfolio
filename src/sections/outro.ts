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
let currentIntersectionRatio = 0;
let hasArrivedThisVisit = false;
let hasSpokenOnce = false;
let isCtaVisible = false;
let speechStartScrollY = 0;
let lastScrollAtMs = performance.now();
let arrivalTimer: number | null = null;
let stillTimer: number | null = null;
let ctaTween: gsap.core.Tween | null = null;
let visibilityObserver: IntersectionObserver | null = null;

let speakHandler: ((burst: SpokenWordBurst) => void) | null = null;
let clearHandler: (() => void) | null = null;
let openContactHandler: ((trigger: HTMLElement) => void) | null = null;
let arrivalReadyHandler: (() => void) | null = null;
let leaveSectionHandler: (() => void) | null = null;
let cachedOriginX = 0;
let cachedOriginY = 0;

let handleOutroPointerDown: ((event: PointerEvent) => void) | null = null;
let handleSkipKeyDown: (() => void) | null = null;
let handleWindowScroll: (() => void) | null = null;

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

function cancelArrivalTimer(): void {
  if (arrivalTimer !== null) {
    window.clearTimeout(arrivalTimer);
    arrivalTimer = null;
  }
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

  // Opacity-only fade in place over 0.4s (no movement on exit).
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
  lastScrollAtMs = performance.now();
  cancelStillTimer();
  speech?.cancel(CONFIG.outro.fadeOutDurationSec);
  hideCtaAnimated();
}

export function cancel(): void {
  cancelArrivalTimer();
  hasArrivedThisVisit = false;
  cancelOutroSpeech();
}

function scheduleArrivalCheck(): void {
  if (prefersReducedMotion()) return;
  if (currentIntersectionRatio < CONFIG.outro.visibilityPlayRatio) {
    cancelArrivalTimer();
    return;
  }
  if (hasArrivedThisVisit || arrivalTimer !== null) return;

  const elapsedMs = performance.now() - lastScrollAtMs;
  const waitMs = Math.max(0, CONFIG.outro.restDelaySec * 1000 - elapsedMs);

  arrivalTimer = window.setTimeout(() => {
    arrivalTimer = null;
    if (prefersReducedMotion() || hasArrivedThisVisit) return;
    if (currentIntersectionRatio < CONFIG.outro.visibilityPlayRatio) return;
    if (performance.now() - lastScrollAtMs < CONFIG.outro.restDelaySec * 1000 - 16) {
      scheduleArrivalCheck();
      return;
    }

    hasArrivedThisVisit = true;
    arrivalReadyHandler?.();
  }, waitMs);
}

function canPlayOutroSpeech(): boolean {
  const cfg = CONFIG.outro;
  return (
    !prefersReducedMotion() &&
    speech !== null &&
    speech.getState() === 'idle' &&
    currentIntersectionRatio >= cfg.visibilityPlayRatio &&
    currentOutroProgress >= cfg.speechTriggerFaceProgress &&
    currentFaceProgress >= cfg.speechTriggerFaceProgress
  );
}

function scheduleStillSpeechCheck(): void {
  if (!canPlayOutroSpeech()) {
    cancelStillTimer();
    return;
  }

  if (stillTimer !== null) return;

  const elapsedMs = performance.now() - lastScrollAtMs;
  const waitMs = Math.max(0, CONFIG.outro.restDelaySec * 1000 - elapsedMs);

  stillTimer = window.setTimeout(() => {
    stillTimer = null;
    if (!canPlayOutroSpeech()) return;
    if (performance.now() - lastScrollAtMs < CONFIG.outro.restDelaySec * 1000 - 16) {
      scheduleStillSpeechCheck();
      return;
    }

    const mode: SpeechMode = hasSpokenOnce ? 'replay' : 'initial';
    hasSpokenOnce = true;
    speechStartScrollY = window.scrollY;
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

export function onArrivalReady(handler: () => void): void {
  arrivalReadyHandler = handler;
}

export function onLeaveSection(handler: () => void): void {
  leaveSectionHandler = handler;
}

export function setSpeechOrigin(x: number, y: number): void {
  cachedOriginX = x;
  cachedOriginY = y;
  speech?.setOrigin(x, y);
}

export function setFaceProgress(faceProgress: number): void {
  currentFaceProgress = faceProgress < 0 ? 0 : faceProgress > 1 ? 1 : faceProgress;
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
  currentIntersectionRatio = 0;
  hasArrivedThisVisit = false;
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

    // Symmetric fade in/out for Outro non-canvas container (opacity-only so D3 exit stays in place).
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

    handleSkipKeyDown = (): void => {
      if (document.documentElement.classList.contains('is-modal-open')) return;
      if (speech?.getState() === 'speaking') {
        completeSpeechImmediately();
      }
    };
    window.addEventListener('keydown', handleSkipKeyDown);

    const getLiveRatio = (): number => {
      if (!sectionEl) return 0;
      const r = sectionEl.getBoundingClientRect();
      if (r.height <= 0) return 0;
      const visTop = Math.max(0, r.top);
      const visBot = Math.min(window.innerHeight, r.bottom);
      return Math.max(0, visBot - visTop) / r.height;
    };

    handleWindowScroll = (): void => {
      lastScrollAtMs = performance.now();

      const liveRatio = getLiveRatio();
      if (liveRatio < CONFIG.outro.visibilityCancelRatio) {
        currentIntersectionRatio = liveRatio;
        cancelArrivalTimer();
        const wasActive =
          hasArrivedThisVisit ||
          speech?.getState() !== 'idle' ||
          isCtaVisible ||
          currentFaceProgress > 0.005;
        hasArrivedThisVisit = false;
        if (speech?.getState() !== 'idle' || isCtaVisible) {
          cancelOutroSpeech();
        } else {
          cancelStillTimer();
        }
        if (wasActive) {
          leaveSectionHandler?.();
        }
        return;
      }

      if (!prefersReducedMotion() && speech?.getState() === 'speaking') {
        if (Math.abs(window.scrollY - speechStartScrollY) > 6) {
          cancelOutroSpeech();
          return;
        }
      }

      if (arrivalTimer !== null) {
        cancelArrivalTimer();
      }
      if (stillTimer !== null) {
        cancelStillTimer();
      }
      scheduleArrivalCheck();
      scheduleStillSpeechCheck();
    };
    window.addEventListener('scroll', handleWindowScroll, { passive: true });

    visibilityObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        currentIntersectionRatio = entry.isIntersecting ? entry.intersectionRatio : 0;

        if (currentIntersectionRatio < CONFIG.outro.visibilityCancelRatio) {
          cancelArrivalTimer();
          const wasActive =
            hasArrivedThisVisit ||
            speech?.getState() !== 'idle' ||
            isCtaVisible ||
            currentFaceProgress > 0.005;
          hasArrivedThisVisit = false;
          if (speech?.getState() !== 'idle' || isCtaVisible) {
            cancelOutroSpeech();
          } else {
            cancelStillTimer();
          }
          if (wasActive) {
            leaveSectionHandler?.();
          }
          return;
        }

        scheduleArrivalCheck();
        scheduleStillSpeechCheck();
      },
      {
        threshold: [0, 0.15, CONFIG.outro.visibilityCancelRatio, CONFIG.outro.visibilityPlayRatio, 0.85],
      },
    );
    visibilityObserver.observe(sectionEl);
  }
}

/**
 * Progress (0 -> 1) tracks Outro portrait reassembly.
 * Cancels speech immediately if scrolled away (< 0.5 after done, or any scroll during speaking).
 */
export function update(progress: number): void {
  const clamped = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  currentOutroProgress = clamped;

  if (prefersReducedMotion()) {
    showCta(true);
    return;
  }

  const st = speech?.getState() ?? 'idle';
  if (st === 'speaking' && clamped < 0.7) {
    cancelOutroSpeech();
    return;
  }
  if (st === 'done' && clamped < 0.5) {
    cancelOutroSpeech();
    return;
  }

  scheduleStillSpeechCheck();
}

export function destroy(): void {
  cancelArrivalTimer();
  cancelStillTimer();
  revealHandle?.destroy();
  revealHandle = null;
  visibilityObserver?.disconnect();
  visibilityObserver = null;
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
  arrivalReadyHandler = null;
  leaveSectionHandler = null;
  handleOutroPointerDown = null;
  handleSkipKeyDown = null;
  handleWindowScroll = null;
  hasArrivedThisVisit = false;
}
