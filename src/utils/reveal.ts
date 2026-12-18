import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

import { CONFIG } from '../config';
import { prefersReducedMotion } from './reducedMotion';

gsap.registerPlugin(ScrollTrigger);

export interface CreateRevealOptions {
  readonly trigger: HTMLElement;
  readonly targets: readonly HTMLElement[];
  readonly syncedTargets?: readonly HTMLElement[];
  readonly yOffset?: number;
  readonly onEnter?: () => void;
  readonly onComplete?: () => void;
  readonly onReverseStart?: () => void;
  readonly onReverseComplete?: () => void;
}

export interface RevealHandle {
  readonly timeline: gsap.core.Timeline | null;
  readonly trigger: ScrollTrigger | null;
  readonly isRevealed: () => boolean;
  readonly destroy: () => void;
}

/**
 * Shared time-based scroll reveal used across sections.
 * Animates targets from autoAlpha 0 / +yOffset to autoAlpha 1 / 0 on entry,
 * and symmetrically fades out when leaving through either top or bottom (when CONFIG.reveal.exit is true).
 */
export function createReveal(options: CreateRevealOptions): RevealHandle {
  const r = CONFIG.reveal;
  const yOffset = options.yOffset ?? r.y;
  const useExit = r.exit;
  const primary = options.targets.filter(Boolean);
  const synced = (options.syncedTargets ?? []).filter(Boolean);
  const allTargets = [...primary, ...synced];

  if (allTargets.length === 0) {
    return {
      timeline: null,
      trigger: null,
      isRevealed: () => true,
      destroy: () => undefined,
    };
  }

  if (prefersReducedMotion()) {
    gsap.set(allTargets, { autoAlpha: 1, y: 0 });
    options.onEnter?.();
    options.onComplete?.();
    return {
      timeline: null,
      trigger: null,
      isRevealed: () => true,
      destroy: () => {
        gsap.set(allTargets, { clearProps: 'opacity,visibility,transform' });
      },
    };
  }

  let revealed = false;

  gsap.set(allTargets, { autoAlpha: 0, y: yOffset });

  const tl = gsap.timeline({
    paused: true,
    onComplete: () => {
      revealed = true;
      gsap.set(allTargets, { clearProps: 'transform' });
      options.onComplete?.();
    },
    onReverseComplete: () => {
      revealed = false;
      options.onReverseComplete?.();
    },
  });

  if (primary.length > 0) {
    tl.fromTo(
      primary,
      { autoAlpha: 0, y: yOffset },
      {
        autoAlpha: 1,
        y: 0,
        duration: r.duration,
        ease: r.ease,
        stagger: r.stagger,
      },
      0,
    );
  }

  if (synced.length > 0) {
    const syncAt = Math.max(0, (primary.length - 1) * r.stagger);
    tl.fromTo(
      synced,
      { autoAlpha: 0, y: yOffset },
      {
        autoAlpha: 1,
        y: 0,
        duration: r.duration,
        ease: r.ease,
      },
      syncAt,
    );
  }

  const reverseScale = r.duration / Math.max(0.05, r.reverseDuration);

  const playForward = (): void => {
    tl.timeScale(1);
    options.onEnter?.();
    if (tl.progress() >= 0.999) {
      tl.pause(tl.duration());
      revealed = true;
      gsap.set(allTargets, { autoAlpha: 1, clearProps: 'transform' });
      options.onComplete?.();
    } else {
      tl.play();
    }
  };

  const playReverse = (): void => {
    revealed = false;
    tl.timeScale(reverseScale);
    options.onReverseStart?.();
    if (tl.progress() <= 0.001) {
      tl.pause(0);
      gsap.set(allTargets, { autoAlpha: 0, y: yOffset });
      options.onReverseComplete?.();
    } else {
      tl.reverse();
    }
  };

  const isInRevealWindow = (st: ScrollTrigger): boolean => {
    if (useExit) {
      // Active whenever section overlaps [top 82%, bottom 18%] — works even when section is taller than viewport.
      return st.isActive;
    }
    return st.progress > 0;
  };

  const trigger = ScrollTrigger.create({
    trigger: options.trigger,
    start: r.start,
    ...(useExit ? { end: r.end } : {}),
    toggleActions: useExit ? 'play reverse play reverse' : 'play none none reverse',
    onEnter: playForward,
    ...(useExit ? { onLeave: playReverse, onEnterBack: playForward } : {}),
    onLeaveBack: playReverse,
    onRefresh: (self) => {
      const active = isInRevealWindow(self);
      if (active) {
        if (!revealed && (!tl.isActive() || tl.reversed())) {
          tl.timeScale(1);
          options.onEnter?.();
          tl.progress(1, true).pause();
          revealed = true;
          gsap.set(allTargets, { clearProps: 'transform' });
          options.onComplete?.();
        }
      } else if (revealed || tl.progress() > 0 || (tl.isActive() && !tl.reversed())) {
        revealed = false;
        options.onReverseStart?.();
        tl.progress(0, true).pause();
        gsap.set(allTargets, { autoAlpha: 0, y: yOffset });
        options.onReverseComplete?.();
      }
    },
  });

  // If initialized already inside the active reveal window, reveal immediately.
  if (isInRevealWindow(trigger)) {
    options.onEnter?.();
    tl.progress(1, true);
    revealed = true;
    gsap.set(allTargets, { clearProps: 'transform' });
    options.onComplete?.();
  }

  return {
    timeline: tl,
    trigger,
    isRevealed: () => revealed,
    destroy: () => {
      trigger.kill();
      tl.kill();
      gsap.set(allTargets, { clearProps: 'opacity,visibility,transform' });
    },
  };
}
