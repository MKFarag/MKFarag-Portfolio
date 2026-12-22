import gsap from 'gsap';

import { CONFIG } from '../config';
import { prefersReducedMotion } from './reducedMotion';

export type SpeechMode = 'initial' | 'replay';
export type SpeechState = 'idle' | 'speaking' | 'done';

export interface SpokenWordBurst {
  readonly originX: number;
  readonly originY: number;
  readonly targetX: Float32Array;
  readonly targetY: Float32Array;
  readonly pixelSize: number;
  readonly targetColor: string;
  readonly flightDurationSec: number;
  readonly staggerSec: number;
  readonly handoffStart: number;
  readonly onProgress: (progress: number) => void;
  readonly onComplete: () => void;
}

interface WordEntry {
  readonly el: HTMLSpanElement;
  readonly text: string;
  readonly isLineEnd: boolean;
  readonly hasPausePunctuation: boolean;
  readonly targetColor: string;
}

interface SpeechCadence {
  readonly flightSec: number;
  readonly pixelStaggerSec: number;
  readonly launchStepSec: number;
  readonly punctuationPauseSec: number;
  readonly linePauseSec: number;
}

export interface WordSpeechController {
  setOrigin: (x: number, y: number) => void;
  setHandlers: (onSpeak: (burst: SpokenWordBurst) => void, onClear: () => void) => void;
  start: (mode: SpeechMode, startDelaySec?: number) => void;
  cancel: (fadeDurationSec?: number, fadeWords?: boolean) => void;
  skipImmediately: () => void;
  resetUnspoken: () => void;
  getState: () => SpeechState;
  isActive: () => boolean;
  isCompleted: () => boolean;
  destroy: () => void;
}

export interface CreateWordSpeechOptions {
  readonly container: HTMLElement;
  readonly lines: readonly string[];
  readonly lineClassName: string;
  readonly wordClassName: string;
  readonly getLineColor: (lineIndex: number) => string;
  readonly onAllWordsSettled?: () => void;
}

// Reusable module-level offscreen canvas for sampling rendered DOM glyph pixels.
let sharedGlyphCanvas: HTMLCanvasElement | null = null;
let sharedGlyphCtx: CanvasRenderingContext2D | null = null;

function tokenizeLine(line: string): string[] {
  const rawTokens = line.trim().split(/\s+/);
  const tokens: string[] = [];

  for (const token of rawTokens) {
    // Keep em-dash attached to preceding word so speech cadence stays natural.
    if (token === '—' && tokens.length > 0) {
      const prev = tokens[tokens.length - 1];
      if (prev !== undefined) {
        tokens[tokens.length - 1] = `${prev} —`;
        continue;
      }
    }
    tokens.push(token);
  }

  return tokens;
}

function getCadence(mode: SpeechMode): SpeechCadence {
  const sp = CONFIG.heroSpeech;
  if (mode === 'replay') {
    return {
      flightSec: sp.replayWordFlightSec,
      pixelStaggerSec: sp.replayWordPixelStaggerSec,
      launchStepSec: sp.replayWordLaunchStepSec,
      punctuationPauseSec: sp.replayPunctuationPauseSec,
      linePauseSec: sp.replayLinePauseSec,
    };
  }
  return {
    flightSec: sp.wordFlightSec,
    pixelStaggerSec: sp.wordPixelStaggerSec,
    launchStepSec: sp.wordLaunchStepSec,
    punctuationPauseSec: sp.punctuationPauseSec,
    linePauseSec: sp.linePauseSec,
  };
}

function sampleWordGlyphTargets(entry: WordEntry): {
  targetX: Float32Array;
  targetY: Float32Array;
  pixelSize: number;
} {
  const sp = CONFIG.heroSpeech;
  const isMobile = window.innerWidth < CONFIG.breakpoints.mobile;
  const step = isMobile ? sp.glyphSampleStepMobile : sp.glyphSampleStepDesktop;
  const pixelSize = isMobile ? sp.glyphPixelSizeMobile : sp.glyphPixelSizeDesktop;

  const rect = entry.el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) {
    return { targetX: new Float32Array(0), targetY: new Float32Array(0), pixelSize };
  }

  const cs = window.getComputedStyle(entry.el);
  const padX = 4;
  const padY = 4;
  const cw = Math.max(8, Math.ceil(rect.width + padX * 2));
  const ch = Math.max(8, Math.ceil(rect.height + padY * 2));

  if (!sharedGlyphCanvas) {
    sharedGlyphCanvas = document.createElement('canvas');
    sharedGlyphCtx = sharedGlyphCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!sharedGlyphCtx) {
    return { targetX: new Float32Array(0), targetY: new Float32Array(0), pixelSize };
  }

  sharedGlyphCanvas.width = cw;
  sharedGlyphCanvas.height = ch;

  sharedGlyphCtx.clearRect(0, 0, cw, ch);
  sharedGlyphCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  sharedGlyphCtx.textBaseline = 'middle';
  sharedGlyphCtx.textAlign = 'left';
  sharedGlyphCtx.fillStyle = '#ffffff';

  const measuredW = sharedGlyphCtx.measureText(entry.text).width;
  const scaleX = measuredW > 1 ? rect.width / measuredW : 1;
  sharedGlyphCtx.fillText(entry.text, padX, ch * 0.5);

  const imgData = sharedGlyphCtx.getImageData(0, 0, cw, ch).data;
  const rawX: number[] = [];
  const rawY: number[] = [];

  for (let y = 0; y < ch; y += step) {
    for (let x = 0; x < cw; x += step) {
      const alpha = imgData[(y * cw + x) * 4 + 3];
      if (alpha !== undefined && alpha >= 88) {
        const vx = rect.left + (x - padX) * scaleX;
        const vy = rect.top + (y - ch * 0.5) + rect.height * 0.5;
        rawX.push(vx);
        rawY.push(vy);
      }
    }
  }

  const total = rawX.length;
  const limit = sp.maxPixelsPerWord;
  if (total <= limit) {
    return {
      targetX: Float32Array.from(rawX),
      targetY: Float32Array.from(rawY),
      pixelSize,
    };
  }

  const targetX = new Float32Array(limit);
  const targetY = new Float32Array(limit);
  const stride = total / limit;
  for (let i = 0; i < limit; i++) {
    const srcIdx = Math.min(total - 1, Math.floor(i * stride));
    targetX[i] = rawX[srcIdx] ?? rect.left;
    targetY[i] = rawY[srcIdx] ?? rect.top;
  }

  return { targetX, targetY, pixelSize };
}

/**
 * Shared spoken-word pixel animation controller used by Hero and Outro.
 * Spawns overlapping pixel bursts from the portrait's mouth that arc into real DOM text.
 */
export function createWordSpeechController(
  options: CreateWordSpeechOptions,
): WordSpeechController {
  const entries: WordEntry[] = [];
  const reduced = prefersReducedMotion();

  options.lines.forEach((lineText, lineIndex) => {
    const lineEl = document.createElement('span');
    lineEl.className = options.lineClassName;

    const tokens = tokenizeLine(lineText);
    const targetColor = options.getLineColor(lineIndex);

    tokens.forEach((token, tokenIdx) => {
      if (tokenIdx > 0) {
        lineEl.appendChild(document.createTextNode(' '));
      }

      const wordSpan = document.createElement('span');
      wordSpan.className = options.wordClassName;
      wordSpan.textContent = token;
      wordSpan.style.opacity = reduced ? '1' : '0';

      entries.push({
        el: wordSpan,
        text: token,
        isLineEnd: tokenIdx === tokens.length - 1,
        hasPausePunctuation: /[.,—:?]$/.test(token),
        targetColor,
      });

      lineEl.appendChild(wordSpan);
    });

    options.container.appendChild(lineEl);
  });

  let originX = 0;
  let originY = 0;
  let state: SpeechState = reduced ? 'done' : 'idle';
  let completedCount = reduced ? entries.length : 0;
  let generation = 0;
  let launchCalls: gsap.core.Tween[] = [];
  let fadeTween: gsap.core.Tween | null = null;
  let speakHandler: ((burst: SpokenWordBurst) => void) | null = null;
  let clearHandler: (() => void) | null = null;

  const killFadeTween = (): void => {
    fadeTween?.kill();
    fadeTween = null;
  };

  const cancelLaunches = (): void => {
    for (const call of launchCalls) {
      call.kill();
    }
    launchCalls = [];
  };

  const revealAll = (notify: boolean): void => {
    killFadeTween();
    cancelLaunches();
    state = 'done';
    completedCount = entries.length;
    clearHandler?.();

    for (const entry of entries) {
      entry.el.style.opacity = '1';
    }
    if (notify) {
      options.onAllWordsSettled?.();
    }
  };

  const launchWord = (entry: WordEntry, cadence: SpeechCadence, gen: number): void => {
    if (gen !== generation || state !== 'speaking') return;

    if (!speakHandler) {
      revealAll(true);
      return;
    }

    const sp = CONFIG.heroSpeech;
    const sampled = sampleWordGlyphTargets(entry);

    speakHandler({
      originX,
      originY,
      targetX: sampled.targetX,
      targetY: sampled.targetY,
      pixelSize: sampled.pixelSize,
      targetColor: entry.targetColor,
      flightDurationSec: cadence.flightSec,
      staggerSec: cadence.pixelStaggerSec,
      handoffStart: sp.handoffStart,
      onProgress: (overall: number) => {
        if (gen !== generation || state !== 'speaking') return;
        if (overall <= sp.handoffStart) {
          entry.el.style.opacity = '0';
        } else {
          const t = Math.min(1, (overall - sp.handoffStart) / Math.max(0.01, 1 - sp.handoffStart));
          entry.el.style.opacity = t.toFixed(3);
        }
      },
      onComplete: () => {
        if (gen !== generation || state !== 'speaking') return;
        entry.el.style.opacity = '1';
        completedCount += 1;
        if (completedCount >= entries.length) {
          state = 'done';
          options.onAllWordsSettled?.();
        }
      },
    });
  };

  return {
    setOrigin(x: number, y: number): void {
      originX = x;
      originY = y;
    },

    setHandlers(onSpeak: (burst: SpokenWordBurst) => void, onClear: () => void): void {
      speakHandler = onSpeak;
      clearHandler = onClear;
    },

    start(mode: SpeechMode, startDelaySec = 0): void {
      generation += 1;
      const gen = generation;
      killFadeTween();
      cancelLaunches();
      clearHandler?.();

      if (prefersReducedMotion()) {
        revealAll(true);
        return;
      }

      state = 'speaking';
      completedCount = 0;

      for (const entry of entries) {
        entry.el.style.opacity = '0';
      }

      const schedule = (): void => {
        if (gen !== generation || state !== 'speaking') return;
        const cadence = getCadence(mode);
        let offsetSec = startDelaySec;

        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (!entry) continue;

          const launchAt = offsetSec;
          if (launchAt <= 0.001) {
            launchWord(entry, cadence, gen);
          } else {
            launchCalls.push(
              gsap.delayedCall(launchAt, () => {
                launchWord(entry, cadence, gen);
              }),
            );
          }

          if (i < entries.length - 1) {
            let step = cadence.launchStepSec;
            if (entry.isLineEnd) {
              step += cadence.linePauseSec;
            } else if (entry.hasPausePunctuation) {
              step += cadence.punctuationPauseSec;
            }
            offsetSec += step;
          }
        }
      };

      if (document.fonts && document.fonts.ready) {
        let scheduled = false;
        const runOnce = (): void => {
          if (scheduled) return;
          scheduled = true;
          window.clearTimeout(fallbackTimer);
          schedule();
        };
        const fallbackTimer = window.setTimeout(runOnce, 1200);
        void document.fonts.ready.then(runOnce);
      } else {
        schedule();
      }
    },

    cancel(fadeDurationSec = CONFIG.reveal.reverseDuration, fadeWords = true): void {
      generation += 1;
      state = 'idle';
      completedCount = 0;
      cancelLaunches();
      killFadeTween();
      clearHandler?.();

      if (!fadeWords) {
        return;
      }

      if (prefersReducedMotion()) {
        for (const entry of entries) {
          entry.el.style.opacity = '0';
        }
        return;
      }

      const visibleEls: HTMLSpanElement[] = [];
      for (const entry of entries) {
        if (Number.parseFloat(entry.el.style.opacity || '0') > 0.001) {
          visibleEls.push(entry.el);
        } else {
          entry.el.style.opacity = '0';
        }
      }

      if (visibleEls.length > 0) {
        fadeTween = gsap.to(visibleEls, {
          opacity: 0,
          duration: fadeDurationSec,
          ease: 'power2.out',
          overwrite: 'auto',
          onComplete: () => {
            fadeTween = null;
          },
        });
      }
    },

    skipImmediately(): void {
      if (state !== 'done') {
        generation += 1;
        revealAll(true);
      }
    },

    resetUnspoken(): void {
      generation += 1;
      killFadeTween();
      cancelLaunches();
      clearHandler?.();
      state = 'idle';
      completedCount = 0;
      for (const entry of entries) {
        entry.el.style.opacity = '0';
      }
    },

    getState(): SpeechState {
      return state;
    },

    isActive(): boolean {
      return state === 'speaking';
    },

    isCompleted(): boolean {
      return state === 'done';
    },

    destroy(): void {
      generation += 1;
      killFadeTween();
      cancelLaunches();
      clearHandler?.();
      state = 'idle';
      completedCount = 0;
      speakHandler = null;
      clearHandler = null;
    },
  };
}
