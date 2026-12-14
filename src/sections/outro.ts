import gsap from 'gsap';

import { CONFIG } from '../config';
import { CONTENT, type OutroAction } from '../content';
import { prefersReducedMotion } from '../utils/reducedMotion';
import {
  createWordSpeechController,
  type SpeechMode,
  type SpokenWordBurst,
  type WordSpeechController,
} from '../utils/wordSpeech';

let sectionEl: HTMLElement | null = null;
let contentEl: HTMLElement | null = null;
let ctaWrapEl: HTMLElement | null = null;
let speech: WordSpeechController | null = null;

let currentOutroProgress = 0;
let currentFaceProgress = 0;
let hasSpokenOnce = false;
let readyToSpeak = true;
let restCall: gsap.core.Tween | null = null;
let ctaTween: gsap.core.Tween | null = null;

let speakHandler: ((burst: SpokenWordBurst) => void) | null = null;
let clearHandler: (() => void) | null = null;
let openContactHandler: ((trigger: HTMLElement) => void) | null = null;
let cachedOriginX = 0;
let cachedOriginY = 0;

let handleOutroPointerDown: ((event: PointerEvent) => void) | null = null;
let handleSkipKeyDown: (() => void) | null = null;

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

function cancelRestTimer(): void {
  restCall?.kill();
  restCall = null;
}

function hideCtaImmediately(): void {
  ctaTween?.kill();
  ctaTween = null;
  if (!ctaWrapEl) return;
  ctaWrapEl.style.opacity = '0';
  ctaWrapEl.style.transform = `translate3d(0, ${CONFIG.outro.ctaFadeOffsetYPx}px, 0)`;
  ctaWrapEl.style.pointerEvents = 'none';
}

function showCta(instant: boolean): void {
  ctaTween?.kill();
  ctaTween = null;
  if (!ctaWrapEl) return;

  ctaWrapEl.style.pointerEvents = 'auto';
  if (instant || prefersReducedMotion()) {
    ctaWrapEl.style.opacity = '1';
    ctaWrapEl.style.transform = '';
    return;
  }

  ctaTween = gsap.to(ctaWrapEl, {
    opacity: 1,
    y: 0,
    duration: 0.45,
    ease: 'power2.out',
    onComplete: () => {
      if (ctaWrapEl) ctaWrapEl.style.transform = '';
    },
  });
}

function resetOutroToUnspoken(): void {
  cancelRestTimer();
  speech?.resetUnspoken();
  hideCtaImmediately();
  readyToSpeak = true;
}

function isOutroAtRest(): boolean {
  const threshold = CONFIG.outro.speechTriggerFaceProgress;
  return currentOutroProgress >= threshold && currentFaceProgress >= threshold;
}

function maybeScheduleOutroSpeech(): void {
  if (prefersReducedMotion() || !speech || !readyToSpeak || speech.isActive()) {
    cancelRestTimer();
    return;
  }

  if (!isOutroAtRest()) {
    cancelRestTimer();
    return;
  }

  if (restCall !== null) return;

  // Wait briefly at rest in Outro after face reassembly >= 90% so speech never fires mid-scroll.
  restCall = gsap.delayedCall(CONFIG.outro.restDelaySec, () => {
    restCall = null;
    if (!prefersReducedMotion() && speech && readyToSpeak && !speech.isActive() && isOutroAtRest()) {
      const mode: SpeechMode = hasSpokenOnce ? 'replay' : 'initial';
      hasSpokenOnce = true;
      readyToSpeak = false;
      hideCtaImmediately();
      speech.start(mode, 0);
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

export function onOpenContact(handler: (trigger: HTMLElement) => void): void {
  openContactHandler = handler;
}

export function setSpeechOrigin(x: number, y: number): void {
  cachedOriginX = x;
  cachedOriginY = y;
  speech?.setOrigin(x, y);
}

export function setFaceProgress(faceProgress: number): void {
  currentFaceProgress = faceProgress < 0 ? 0 : faceProgress > 1 ? 1 : faceProgress;
  maybeScheduleOutroSpeech();
}

export function completeSpeechImmediately(): void {
  cancelRestTimer();
  readyToSpeak = false;
  speech?.skipImmediately();
  showCta(true);
}

export function setReducedMotion(reduced: boolean): void {
  if (reduced) {
    applyContentScrollFade(1);
    completeSpeechImmediately();
  }
}

export function init(): void {
  sectionEl = document.getElementById('outro');

  currentOutroProgress = 0;
  currentFaceProgress = 0;
  hasSpokenOnce = false;
  readyToSpeak = true;

  const reduced = prefersReducedMotion();

  if (sectionEl) {
    const container = document.createElement('div');
    container.className = 'container';

    const grid = document.createElement('div');
    grid.className = 'outro__grid';

    const content = document.createElement('div');
    content.className = 'outro__content';
    contentEl = content;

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
      readyToSpeak = false;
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

    // Click/tap anywhere in the outro (except links/buttons) or any key skips to settled state.
    handleOutroPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('a, button')) return;
      if (speech?.isActive()) {
        completeSpeechImmediately();
      }
    };
    sectionEl.addEventListener('pointerdown', handleOutroPointerDown);

    handleSkipKeyDown = (): void => {
      if (document.documentElement.classList.contains('is-modal-open')) return;
      if (speech?.isActive()) {
        completeSpeechImmediately();
      }
    };
    window.addEventListener('keydown', handleSkipKeyDown);
  }
}

/**
 * Smoothly fades and drifts the Outro text + CTA column with scroll progress (0 -> 1)
 * so scrolling up away from Contact mirrors the smooth fade-in rather than snapping off.
 */
function applyContentScrollFade(progress: number): void {
  if (!contentEl) return;

  if (prefersReducedMotion()) {
    contentEl.style.visibility = 'visible';
    contentEl.style.opacity = '1';
    contentEl.style.transform = '';
    contentEl.style.pointerEvents = '';
    return;
  }

  const start = CONFIG.outro.contentFadeOutEnd;
  const end = CONFIG.outro.contentFadeOutStart;
  const raw = Math.max(0, Math.min(1, (progress - start) / Math.max(0.05, end - start)));
  const eased = raw * raw * (3 - 2 * raw);

  if (eased <= 0.005) {
    contentEl.style.visibility = 'hidden';
    contentEl.style.opacity = '0';
    contentEl.style.transform = `translate3d(0, ${CONFIG.outro.contentFadeDriftYPx}px, 0)`;
    contentEl.style.pointerEvents = 'none';
    return;
  }

  const driftY = (1 - eased) * CONFIG.outro.contentFadeDriftYPx;
  contentEl.style.visibility = 'visible';
  contentEl.style.opacity = eased.toFixed(3);
  contentEl.style.transform = eased >= 0.998 ? '' : `translate3d(0, ${driftY.toFixed(1)}px, 0)`;
  contentEl.style.pointerEvents = eased >= 0.4 ? '' : 'none';
}

/**
 * Progress (0 -> 1) tracks Outro scroll reassembly.
 * Triggers spoken lines once face >= 85% at rest; fades text smoothly when scrolling back up,
 * and resets silently only once completely faded out.
 */
export function update(progress: number): void {
  const clamped = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  currentOutroProgress = clamped;

  if (prefersReducedMotion()) {
    applyContentScrollFade(1);
    showCta(true);
    return;
  }

  // If visitor scrolls up mid-speech, settle words immediately so they fade out smoothly via contentEl
  // instead of vanishing abruptly on the first scroll tick.
  if (clamped < CONFIG.outro.speechTriggerFaceProgress && speech?.isActive()) {
    completeSpeechImmediately();
  }

  applyContentScrollFade(clamped);

  // Reset silently to unspoken only after contentEl is fully invisible (clamped <= resetBelowProgress).
  if (clamped <= CONFIG.outro.resetBelowProgress && !readyToSpeak) {
    resetOutroToUnspoken();
  }

  maybeScheduleOutroSpeech();
}

export function destroy(): void {
  cancelRestTimer();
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

  if (sectionEl) {
    sectionEl.replaceChildren();
  }

  sectionEl = null;
  contentEl = null;
  ctaWrapEl = null;
  speakHandler = null;
  clearHandler = null;
  openContactHandler = null;
  handleOutroPointerDown = null;
  handleSkipKeyDown = null;
}
