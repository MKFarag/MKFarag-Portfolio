export type SceneId = 'hero' | 'projects' | 'skills' | 'people' | 'outro';

export type TransitionSource =
  | 'wheel'
  | 'touch'
  | 'keyboard'
  | 'nav'
  | 'focus'
  | 'deeplink'
  | 'api';

export type SceneManagerState = 'idle' | 'transitioning';

export interface SceneTransitionContext {
  readonly direction: 1 | -1;
  readonly fromId: SceneId | null;
  readonly toId: SceneId;
  readonly outDuration?: number;
  readonly inDuration?: number;
  readonly instant?: boolean;
  readonly fastInterrupt?: boolean;
}

export interface TransitionTimingRecord {
  readonly fromId: SceneId;
  readonly toId: SceneId;
  readonly t0: number;
  readonly t1: number;
  readonly t2: number;
  readonly t3: number;
  readonly expectedOutMs: number;
  readonly expectedGapMs: number;
  readonly expectedInMs: number;
}

export interface SceneDefinition {
  readonly id: SceneId;
  readonly hash: string;
  readonly label: string;
  readonly el: HTMLElement;
  readonly headingSelector: string;
  readonly hasPortrait: boolean;
  mount(): void;
  unmount(): void;
  in(ctx: SceneTransitionContext): gsap.core.Timeline;
  out(ctx: SceneTransitionContext): gsap.core.Timeline;
  onActive(): void;
  onInactive(): void;
  isLoopRunning?(): boolean;
  prepare?(): void;
  onResize?(): void;
  onVisibilityChange?(hidden: boolean): void;
}

export interface SceneFlagEvaluation {
  readonly flagEnabled: boolean;
  readonly flagSource: 'url-on' | 'url-off' | 'config';
  readonly debugEnabled: boolean;
  readonly active: boolean;
  readonly reason: string;
}

export interface SceneManagerSnapshot {
  readonly active: boolean;
  readonly currentId: SceneId;
  readonly state: SceneManagerState;
  readonly queuedId: SceneId | null;
  readonly lastTransitionDurationMs: number | null;
  readonly lastTransitionTiming: TransitionTimingRecord | null;
  readonly activeLoops: readonly string[];
  readonly sceneOrder: readonly SceneId[];
}
