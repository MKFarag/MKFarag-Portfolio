import { CONFIG } from '../config';
import type { SceneTransitionContext } from './sceneTypes';

export interface HeadingInOptions {
  readonly reverseInPlace?: boolean;
  readonly maxDuration?: number;
  readonly at?: number;
}

export interface HeadingOutOptions {
  readonly maxDuration?: number;
  readonly at?: number;
}

/**
 * Shared directional entrance for Scene Mode section headings (Projects, Skills, Testimonials).
 * Scrolling down rises from below (+offsetY -> 0); scrolling up descends from above (-offsetY -> 0).
 */
export function animateHeadingIn(
  tl: gsap.core.Timeline,
  targets: ReadonlyArray<HTMLElement | null>,
  ctx: SceneTransitionContext,
  options?: HeadingInOptions,
): void {
  const els = targets.filter((el): el is HTMLElement => el !== null);
  if (els.length === 0) return;

  const cfg = CONFIG.scenes.heading;
  const at = options?.at ?? 0;
  const duration = options?.maxDuration ? Math.min(cfg.inDuration, options.maxDuration) : cfg.inDuration;

  if (options?.reverseInPlace) {
    tl.to(els, { opacity: 1, y: 0, duration, ease: cfg.inEase }, at);
    return;
  }

  tl.fromTo(
    els,
    { opacity: 0, y: cfg.offsetY * ctx.direction },
    {
      opacity: 1,
      y: 0,
      duration,
      stagger: els.length > 1 ? cfg.stagger : 0,
      ease: cfg.inEase,
    },
    at,
  );
}

/**
 * Shared directional exit for Scene Mode section headings (Projects, Skills, Testimonials).
 * Scrolling down exits upward (0 -> -offsetY); scrolling up exits downward (0 -> +offsetY).
 * Uses tl.to() so mid-in() fast interrupts exit cleanly from live position and opacity.
 */
export function animateHeadingOut(
  tl: gsap.core.Timeline,
  targets: ReadonlyArray<HTMLElement | null>,
  ctx: SceneTransitionContext,
  options?: HeadingOutOptions,
): void {
  const els = targets.filter((el): el is HTMLElement => el !== null);
  if (els.length === 0) return;

  const cfg = CONFIG.scenes.heading;
  const at = options?.at ?? 0;
  const baseDur = ctx.fastInterrupt ? cfg.fastOutDuration : cfg.outDuration;
  const duration = options?.maxDuration ? Math.min(baseDur, options.maxDuration) : baseDur;

  tl.to(
    els,
    {
      opacity: 0,
      y: -cfg.offsetY * ctx.direction,
      duration,
      ease: cfg.outEase,
    },
    at,
  );
}
