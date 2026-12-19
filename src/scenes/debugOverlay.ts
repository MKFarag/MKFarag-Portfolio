import gsap from 'gsap';

import * as pixelEngine from '../engine/pixelEngine';
import type { SceneFlagEvaluation, SceneManagerSnapshot } from './sceneTypes';

export interface DebugOverlayHandle {
  destroy: () => void;
}

export interface DebugOverlaySources {
  readonly getFlag: () => SceneFlagEvaluation;
  readonly getSnapshot: () => SceneManagerSnapshot | null;
}

/**
 * Lightweight fixed bottom-left debug HUD, lazy-loaded ONLY when `?debug=1` is present.
 * Zero DOM, CSS, or ticker overhead when absent.
 */
export function mountDebugOverlay(sources: DebugOverlaySources): DebugOverlayHandle {
  const el = document.createElement('aside');
  el.id = 'scene-debug-overlay';
  el.className = 'scene-debug-overlay';
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = [
    'position:fixed',
    'left:12px',
    'bottom:12px',
    'z-index:95',
    'pointer-events:none',
    'padding:8px 10px',
    'background:rgba(5,5,5,0.82)',
    'border:1px solid rgba(242,242,242,0.22)',
    'color:#d8d8d8',
    'font-family:var(--font-mono)',
    'font-size:11px',
    'line-height:1.45',
    'white-space:pre',
    'backdrop-filter:blur(4px)',
    '-webkit-backdrop-filter:blur(4px)',
  ].join(';');

  document.body.appendChild(el);

  let frames = 0;
  let fps = 60;
  let lastFpsSampleMs = performance.now();
  let lastRenderMs = 0;

  const updateText = (nowMs: number): void => {
    const flag = sources.getFlag();
    const snap = sources.getSnapshot();
    const faceP = pixelEngine.getProgress();
    const modeLabel = flag.active ? `ON (${flag.reason})` : `OFF (${flag.reason})`;
    const sceneId = snap && flag.active ? snap.currentId : 'native';
    const stateLabel = snap && flag.active ? snap.state : 'n/a';
    const queuedLabel = snap && flag.active ? (snap.queuedId ?? 'none') : 'none';
    const timing = snap && flag.active ? snap.lastTransitionTiming : null;
    const lastTxLabel = timing
      ? `out [${timing.t0}-${timing.t1}] gap in [${timing.t2}-${timing.t3}] ms`
      : '—';
    const loopsLabel =
      snap && flag.active
        ? snap.activeLoops.length > 0
          ? snap.activeLoops.join(', ')
          : 'none'
        : document.hidden
          ? 'none'
          : 'pixels';

    el.textContent = [
      `scenes: ${modeLabel}`,
      `scene:  ${sceneId}`,
      `state:  ${stateLabel}`,
      `queue:  ${queuedLabel}`,
      `face p: ${faceP.toFixed(3)}`,
      `tx:     ${lastTxLabel}`,
      `loops:  ${loopsLabel}`,
      `fps:    ${fps}`,
    ].join('\n');
    lastRenderMs = nowMs;
  };

  const tick = (): void => {
    if (document.hidden) return;
    frames += 1;
    const nowMs = performance.now();
    const elapsed = nowMs - lastFpsSampleMs;
    if (elapsed >= 500) {
      fps = Math.round((frames * 1000) / elapsed);
      frames = 0;
      lastFpsSampleMs = nowMs;
    }
    if (nowMs - lastRenderMs >= 100) {
      updateText(nowMs);
    }
  };

  updateText(performance.now());
  gsap.ticker.add(tick);

  return {
    destroy(): void {
      gsap.ticker.remove(tick);
      el.remove();
    },
  };
}
