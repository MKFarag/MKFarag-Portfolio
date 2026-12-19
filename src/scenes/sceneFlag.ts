import { CONFIG } from '../config';
import { prefersReducedMotion } from '../utils/reducedMotion';
import type { SceneFlagEvaluation } from './sceneTypes';

export const SCENE_MEDIA_QUERY = `(min-width: ${CONFIG.breakpoints.mobile}px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)`;

export function getUrlParams(): {
  readonly scenesOverride: boolean | null;
  readonly overrideLabel: string | null;
  readonly debugEnabled: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const rawScroll = params.get('scroll');
  const rawScenes = params.get('scenes');
  let scenesOverride: boolean | null = null;
  let overrideLabel: string | null = null;
  if (rawScroll === '1') {
    scenesOverride = false;
    overrideLabel = 'url (?scroll=1)';
  } else if (rawScenes === '0') {
    scenesOverride = false;
    overrideLabel = 'url (?scenes=0)';
  } else if (rawScenes === '1') {
    scenesOverride = true;
    overrideLabel = 'url (?scenes=1)';
  }

  return {
    scenesOverride,
    overrideLabel,
    debugEnabled: params.get('debug') === '1',
  };
}

export function evaluateSceneFlag(): SceneFlagEvaluation {
  const { scenesOverride, overrideLabel, debugEnabled } = getUrlParams();
  const flagEnabled = scenesOverride !== null ? scenesOverride : CONFIG.scenes.enabled;
  const flagSource: SceneFlagEvaluation['flagSource'] =
    scenesOverride === true ? 'url-on' : scenesOverride === false ? 'url-off' : 'config';

  if (!flagEnabled) {
    return {
      flagEnabled: false,
      flagSource,
      debugEnabled,
      active: false,
      reason: overrideLabel ?? 'flag off',
    };
  }

  if (prefersReducedMotion()) {
    return {
      flagEnabled: true,
      flagSource,
      debugEnabled,
      active: false,
      reason: 'prefers-reduced-motion',
    };
  }

  if (!window.matchMedia(`(min-width: ${CONFIG.breakpoints.mobile}px)`).matches) {
    return {
      flagEnabled: true,
      flagSource,
      debugEnabled,
      active: false,
      reason: `viewport < ${CONFIG.breakpoints.mobile}px`,
    };
  }

  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    return {
      flagEnabled: true,
      flagSource,
      debugEnabled,
      active: false,
      reason: 'coarse pointer / no hover',
    };
  }

  return {
    flagEnabled: true,
    flagSource,
    debugEnabled,
    active: true,
    reason: overrideLabel ?? 'config',
  };
}
