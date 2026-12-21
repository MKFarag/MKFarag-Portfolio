# Scene Mode & PixelField — Experiment Design & Reference

> Default desktop mode (`CONFIG.scenes.enabled = true`) with `?scroll=1` fallback to native scroll and `?debug=1` diagnostic HUD. Rewritten `PixelField` handles explicit timed `assemble()` / `disperse()`.

---

## 1. Activation & Isolation Rules

### Feature Flag & URL Overrides (`src/scenes/sceneFlag.ts`)
- Default config: `CONFIG.scenes.enabled = true` (`src/config.ts`).
- URL query overrides (URL always wins over config):
  - `?scroll=1` — forces Scene Mode off and restores standard native scroll mode (takes precedence if present).
  - `?scenes=0` — alias that also forces Scene Mode off (native scroll).
  - `?scenes=1` — forces Scene Mode flag ON (still subject to desktop/pointer/reduced-motion eligibility).
  - `?debug=1` — lazy-loads the bottom-left mono debug HUD (`src/scenes/debugOverlay.ts`). Can be combined as `?debug=1` or `?scroll=1&debug=1`.
- **Eligibility guard (`SCENE_MEDIA_QUERY`):** Scene mode activates **only** when ALL of the following hold:
  1. Flag is ON (`?scenes=1`, or `CONFIG.scenes.enabled === true` without `?scenes=0`)
  2. `min-width: 768px` (`CONFIG.breakpoints.mobile`)
  3. `(hover: hover)` and `(pointer: fine)`
  4. `(prefers-reduced-motion: no-preference)`
- **Runtime switching (`src/main.ts`):** Managed via `gsap.matchMedia()` so resizing across `768px` or toggling `prefers-reduced-motion` tears down one mode cleanly and mounts the other (no orphan listeners, timers, `inert` attributes, inline styles, or locked scroll).
- **Zero default impact:**
  - When the flag is off, neither `src/scenes/sceneManager.ts` nor `src/scenes/debugOverlay.ts` is even fetched (`import()` is skipped).
  - All scene-mode layout CSS in `src/styles/sections.css` is strictly scoped under the root class `html.scenes`, which is added **only** when scene mode is active.

---

## 2. Scene Contract (`src/scenes/sceneTypes.ts`)

Every participating section exposes `getSceneDefinition(): SceneDefinition | null` alongside its existing legacy API (keeping legacy mode intact):

```ts
export type SceneId = 'hero' | 'projects' | 'skills' | 'people' | 'outro';

export type TransitionSource =
  | 'wheel' | 'touch' | 'keyboard' | 'nav' | 'focus' | 'deeplink' | 'api';

export interface SceneTransitionContext {
  readonly direction: 1 | -1;     // +1 forward (down), -1 backward (up)
  readonly fromId: SceneId | null;
  readonly toId: SceneId;
  readonly instant?: boolean;     // true on initial deep-link arrival
  readonly outDuration?: number;  // pair-resolved out duration (s)
  readonly inDuration?: number;   // pair-resolved in duration (s)
  readonly fastInterrupt?: boolean; // true when interrupting an in-flight in() transition
}

export interface SceneDefinition {
  readonly id: SceneId;
  readonly hash: string;          // '' | '#projects' | '#skills' | '#people' | '#contact'
  readonly label: string;         // Human-readable name from CONTENT.scenes.labels
  readonly el: HTMLElement;
  readonly headingSelector: string;
  readonly hasPortrait: boolean;  // true only for 'hero' and 'outro'
  mount(): void;                  // Tear down legacy reveals/observers, clean inline styles, pre-measure layout
  unmount(): void;                // Restore legacy reveals/observers on runtime fallback
  in(ctx: SceneTransitionContext): gsap.core.Timeline;
  out(ctx: SceneTransitionContext): gsap.core.Timeline;
  onActive(): void;               // Enable interaction & keep continuous loops running
  onInactive(): void;             // Stop loops, cancel speech, close modals/spotlights, clear inline styles & reset
  isLoopRunning?(): boolean;      // Live loop telemetry for ?debug=1 HUD & G6 verification
  prepare?(): void;               // Optional head-start hook (e.g., lazy Three.js import for Projects)
  onResize?(): void;              // Re-layout on debounced viewport resize
  onVisibilityChange?(hidden: boolean): void;
}
```

### Scene Order & Header Navigation
1. `hero` (`#hero`, hash cleared `""`) — Header brand logo (`MKFarag`)
2. `projects` (`#projects`, `#projects`) — Header `PROJECTS`
3. `skills` (`#skills`, `#skills`) — Header `SKILLS`
4. `people` (`#testimonials`, `#people`; also accepts `#testimonials` hash alias) — Header `TESTIMONIALS` (skipped automatically when `TESTIMONIALS` in `src/testimonials.ts` is empty)
5. `outro` (`#outro`, `#contact`; also accepts `#outro` hash alias) — Header `CONTACT`

### Lifecycle Guarantees & Loops-Keep-Running Rule (G1 / G6)
- **Strict sequential sequencing (`overlap: 0`):** Every transition runs strictly as `out(from) [t0..t1]` → `deactivateFromSceneOnce(from)` → `gap [t1..t2]` (`0.1s`, neither scene visible) → `in(to) [t2..t3]` → `onActive(to)`. Incoming scenes stay hidden (`visibility: hidden`, `inert = true`, `aria-hidden="true"`) until `t2` when `in()` starts. Each timeline owns **only** its own scene's DOM elements plus its own `pixelEngine` call.
- **Loops keep running during `out()` (G6):** At the start of `out()`, ONLY pointer and keyboard interaction are disabled (`scene--leaving` sets `pointer-events: none`; never `visibility: hidden`, `inert`, or `aria-hidden` before `out()` completes). All continuous loops of the leaving scene (Projects flow/exit acceleration, Skills sphere rotation, Testimonials marquee, ambient pixel drift, face hover glow) keep running throughout `out()` and stop **only** inside `onInactive()`, which `sceneManager` invokes in `out()`'s `onComplete` after hiding the outgoing section. The shared `gsap.ticker` never pauses during transitions.
- **Clean state & interactivity:** `in()` runs non-interactively (hover/drag/click disabled until `onActive()` fires at `t3`), creates all tweens inside its returned timeline, and clears inline styles (`gsap.set(..., { clearProps: 'opacity,visibility,transform' })`) on completion. `out()` leaves outgoing elements hidden at `t1`, after which `onInactive()` resets the section to its clean rest state (Projects back to shelf, Spotlight closed, Hero/Outro speech idle) and clears inline styles.
- Non-target scenes carry `visibility: hidden`, `pointer-events: none`, `inert = true`, and `aria-hidden="true"` so Tab navigation and screen readers can never reach inactive scenes.
- Jumping between non-adjacent scenes (e.g., clicking `CONTACT` from `hero`, or `PROJECTS` from `outro`) runs **one direct sequential transition** (`out(current)` → `gap` → `in(target)`), never stepping through intermediate scenes.

---

## 3. Timing Table (Round G)

| Transition / Phase | Duration / Delay | Notes | Config Path |
|---|---:|---|---|
| Global default `out()` | `0.80 s` | Default outgoing section duration | `CONFIG.scenes.timing.out` |
| Global `gap` | `0.10 s` | Silent gap between `out()` end (`t1`) and `in()` start (`t2`); `overlap: 0` | `CONFIG.scenes.timing.gap` / `overlap` |
| Global default `in()` | `1.00 s` | Default incoming section duration | `CONFIG.scenes.timing.in` |
| Pair override `hero ↔ projects` | `out 1.00 s` / `in 1.20 s` | Slower pacing leaving/entering Hero (Projects `in()` spans `0.4s` empty + `1.6s` box decel = `2.0s`; Hero `in()` holds `1.43s` for `assemble(1.4s)`) | `CONFIG.scenes.timing.pairOverrides` |
| Post-transition lock (`lockExtra`) | `0.50 s` | Retained in config for reference; deliberate new inputs are no longer blocked by a post-transition lock | `CONFIG.scenes.timing.lockExtra` |
| Interrupt gap (`interruptGap`) | `0.04 s` | Shortened gap when interrupting a scene mid-`in()` toward a new target | `CONFIG.scenes.timing.interruptGap` |
| Wheel refractory (`wheelRefractoryMs`) | `260 ms` | Short per-gesture refractory window preventing accidental double-triggers from the same flick | `CONFIG.scenes.timing.wheelRefractoryMs` |
| Wheel threshold / reset | `30 px` / `180 ms` | Accumulated `deltaY` px to trigger; `ev.timeStamp`-based gesture silence reset (with `450 ms` stall-safe guard) | `CONFIG.scenes.timing.wheelThreshold` / `wheelResetMs` |
| Portrait `assemble()` | `1.40 s` | `p: current → 1` (starts with `hero` / `outro` `in()`) | `CONFIG.pixels.assembleDurationSec` / `CONFIG.scenes.{hero,outro}.assembleDuration` |
| Portrait `disperse()` | `1.40 s` | `p: current → 0` (starts with `hero` / `outro` `out()`; dust melt) | `CONFIG.pixels.disperseDurationSec` / `CONFIG.scenes.{hero,outro}.disperseDuration` |
| Hero speech start & text out | `p >= 0.60` / `0.55 s`, `24 px` | Speech cancels on leave; text fades/lifts in direction `d` | `CONFIG.scenes.hero.*` |
| Projects `in()` (empty → row) | `0.40 s` + `1.60 s` (`2.00 s`) | Starts 100% empty while heading/hint fade in (`0.4s`), then boxes spawn from right fade zone (`0.25s` fade + `0.85→1` scale, ~`0.18s` stagger) decelerating over `T = 1.6s` into seamless normal loop | `CONFIG.scenes.projects.*` |
| Projects `out()` (close + rush left) | `<= 0.58 s` (if open) + `~1.22–1.40 s` | Open card returns & box deselects in parallel (`<= 0.58s`), then boxes accelerate left (`vEnd = 1.8*W`, `T = 0.9s`, cap `1.4s`, no wrap) until all boxes clear the left edge (`0` visible boxes) | `CONFIG.scenes.projects.*` |
| Skills `in()` / `out()` | `1.00 s` `power2.out` / `0.60 s` `power2.in` | Tweens single `intro` scalar `0 ↔ 1` owned by sphere loop; education fades up (`0.5s` at `+0.4s`) | `CONFIG.scenes.skills.*` |
| Testimonials `in()` / `out()` | `0.90 s` `power3.out` / `0.45 s` `power2.in` | Direction-aware: `in` `+90*d → 0` (center-out `0.06s` stagger); `out` `0 → -130*d`; spotlight closes instantly on `out()` start; marquee keeps flowing during both | `CONFIG.scenes.people.*` |
| Outro speech start & text out | `p >= 0.85` / `0.55 s`, `16 px` | No stillness wait in scene mode; sub & buttons follow speech | `CONFIG.scenes.outro.*` |

> **Debug HUD Timing Readout (`?debug=1`):** Displays `tx: out [t0-t1] gap in [t2-t3] ms` and `loops: ...` (active continuous loops, e.g., `pixels, projects`). Verified across all 40 ordered scene pairs at `1909×911` and `1366×768`: `t2 >= t1 + gap` (`minGap 98–100ms`) and max duration error `<= 18ms` (budget `±60ms`).

---

## 4. Input Rules & Accessibility (`src/scenes/sceneManager.ts`)

1. **Wheel & Touch (`gsap/Observer`):**
   - `preventDefault: true` on wheel events so the fixed document never scrolls natively.
   - Ignores horizontal-dominant gestures (`|deltaX| > |deltaY| * 1.15`).
   - Accumulates normalized `deltaY` (converting DOM `line` / `page` delta modes to pixels); triggers one scene transition once `|accumulated| >= wheelThreshold` (`30px`).
   - Resets the accumulator after `wheelResetMs` (`180ms`) of genuine input silence measured via `ev.timeStamp` (never `setTimeout`), preventing main-thread stalls (e.g., cold Three.js shader compile) from falsely unlocking a locked gesture mid-burst. If still locked on a same-direction flat/decaying sub-threshold event (`< wheelThreshold`), silence must reach `>= 450ms` before unlocking.
   - **Inertia suppression vs. deliberate redirects:** Continuous decaying inertial tails remain suppressed across a single flick, while a deliberate new gesture (pause `>= wheelResetMs`, direction reversal, or strong re-acceleration spike) immediately redirects or reverses even while a transition is still running. A short `wheelRefractoryMs` (`260ms`) prevents accidental same-flick double-triggers; post-transition `lockExtra` no longer blocks deliberate inputs.
   - Touch vertical swipes (`|dy| >= 50px`, vertical dominant) also advance/retreat scenes on hybrid fine-pointer touch laptops, unless starting inside a horizontal drag control (Projects 3D stage, Skills sphere, Testimonials coverflow).
2. **Keyboard:**
   - `ArrowDown`, `PageDown`, `Space` → next scene
   - `ArrowUp`, `PageUp`, `Shift+Space` → previous scene
   - `Home` → first scene (`hero`); `End` → last scene (`outro`)
   - **Exclusions:** Ignored whenever focus is on an interactive control (`button`, `a`, `input`, `textarea`, `select`, `[contenteditable]`, `[role="button"]`), when a modifier (`Ctrl`/`Alt`/`Meta`) is held, or when any modal/dialog is open. `ArrowLeft` / `ArrowRight` remain exclusively owned by Projects row nudge.
3. **Interruptible Transitions (replaces single-slot queue):**
   - State machine has two states: `'idle' | 'transitioning'`, guarded by a monotonic `transitionToken` (`queuedId` is always `null`). Deliberate navigation (header clicks, keyboard keys, fresh/reversed scroll gestures, touch swipes) acts immediately instead of waiting behind the current animation:
   - **Mid-`out()` / mid-`gap` retarget:** Changing to a different destination updates the live target and header `aria-current="page"` immediately without ever revealing the previously targeted scene.
   - **Mid-`out()` reverse to leaving scene:** For `hero`, `outro`, and `skills`, reverses smoothly in place from the current pixel/intro progress (`hero`/`outro` call `pixelEngine.assemble()` / `disperse()` synchronously to avoid a 1-frame race, with a `0.05s` hold margin); for `projects` and `people`, or during `gap`, speeds up the exit (`timeScale(2.0)`) and cleanly re-enters.
   - **Mid-`in()` fast interrupt:** Cancels the in-flight `in()`, promotes the currently entering scene as `currentIndex`, and runs a shortened exit (`interruptGap: 0.04s`) from its exact live visual state (Projects skips/hides unspawned boxes with `0` pop-ins; Skills scales duration and avoids `fromTo` blink; Testimonials preserves vertical offset with `0px` snap; Hero/Outro start `disperse()` synchronously from current `p`).
4. **Modals & Overlays:**
   - Opening either the Contact dialog or Testimonial Spotlight calls `sceneManager.setModalOpen(true)`, disabling the GSAP `Observer` and blocking keyboard/focus scene transitions until closed.
5. **Deep Links & History:**
   - On load, `#projects`, `#skills`, `#people` (`#testimonials`), or `#contact` (`#outro`) mounts that scene **immediately** (`instant: true`, `0s` duration + `onActive()`). No hash starts on `hero`.
   - Each completed transition updates the URL hash via `history.replaceState` (preserving query parameters like `?scenes=1&debug=1`, adding zero browser history entries; `hero` clears the hash).
6. **Focus, `inert`, Skip-Awareness HUD, and Announcements:**
   - Active header nav link gets `aria-current="page"` (with an animated `#3DFF8A` bottom bar in `html.scenes`).
   - Transitions triggered by scroll/touch/keyboard/nav briefly show `#scene-nav-hud` (`src/scenes/sceneNavigatorHud.ts`, strictly scoped under `html.scenes`, zero counters) with a 5-pip position bar and destination arrow/label (`650ms` auto-hide after settle). Consecutive scroll/touch/keyboard redirects that skip intermediate scenes populate a `"Skipped"` row with clickable `↩ {Section}` jump-back chips (`2800ms` auto-hide, paused on hover, dismissed on outside click/modal/resize) and briefly flash skipped header links (`1.1s`).
   - Transitions triggered by keyboard or header navigation move focus to the target scene's heading (`tabindex="-1"`, `preventScroll: true`).
   - `#scene-announcer` (`aria-live="polite"`) announces `"{Section name} section"`.
   - A document `focusin` listener detects programmatic/assistive focus landing inside an inactive scene and triggers a normal animated transition to that scene; standard `Tab` skips inactive scenes because they carry `inert`.
7. **Tab Visibility & Resize Robustness:**
   - When `document.hidden` becomes `true`, the active transition timeline and queued drain call pause cleanly and resume on return with zero time jump.
   - Resizing mid-transition completes the active transition immediately (`tl.progress(1, true)` + snap `pixelEngine.setProgress`), followed by debounced `onResize()` re-layout.

---

## 5. How to Add a New Scene

1. **Add the section ID** to `SceneId` in `src/scenes/sceneTypes.ts`, add its label in `CONTENT.scenes.labels` (`src/content.ts`), and add per-scene tunables under `CONFIG.scenes.<id>` (`src/config.ts`).
2. **Add its HTML `<section>`** in `index.html` with a heading carrying a stable `#<id>-heading` id.
3. **Add `html.scenes` fit rules** in `src/styles/sections.css` so the section fits strictly inside `100svh` across `1015×880` to `2560×1440` with zero overflow.
4. **Implement `getSceneDefinition(): SceneDefinition | null`** in the section module:
   - `mount()`: destroy legacy `RevealHandle`/scroll triggers, stop loops, clear inline motion styles, pre-measure layout.
   - `unmount()`: restore legacy reveals/observers.
   - `in(ctx)` / `out(ctx)`: return self-contained `gsap.core.Timeline`s using `ctx.direction`, reading all durations/distances/easings from `CONFIG.scenes`, and clearing inline styles on completion.
   - `onActive()` / `onInactive()`: start/stop continuous `gsap.ticker` work and reset interactive state.
5. **Register the scene** in `collectScenes()` (`src/main.ts`) in the desired order, and add any hash mapping in `HASH_TO_SCENE` (`src/scenes/sceneManager.ts`).

---

## 6. F3 Diagnosis: Pre-Rewrite Pixel Field Writers & Conflicts

Before Round F, multiple independent writers drove portrait progress, portrait offsets, and two separate particle populations (`bg*` and `face*`):

| Writer (Before F3) | Location | What It Wrote | Conflict / Failure Mode |
|---|---|---|---|
| `introTween` | `src/main.ts` | `introState.value` (`0 → 1`, `3.4s`) → `syncFaceProgress()` → `pixelEngine.setFaceProgress()` | Raced with `heroTrigger` if the user scrolled during initial assembly; `max(heroFace, outroReassembleProgress)` could clamp or jump `p`. |
| `heroTrigger` (`ScrollTrigger` pin/scrub) | `src/main.ts` | `heroDissolveState.value` (`0 → 1`, `scrub: 1.0`) → `syncFaceProgress()` | Competed with `introTween` and applied GSAP scrub smoothing on top of per-particle `sine.inOut` easing. |
| `outroTrigger` (`ScrollTrigger` scrub) | `src/main.ts` | `outroReassembleState.value` (`0 → 1`, `scrub: 0.85`) → `syncFaceProgress()` + `outro.update()` | Shared a single `pixelEngine.setFaceProgress()` channel via `max(heroFace, outroProgress)`; rapid scroll jumps left `outro` and `hero` contesting ownership of `faceProgress` and `faceOffsetY`. |
| `syncFaceOffset()` (4 call sites) | `src/main.ts` (`lenis.on('scroll')`, `window.scroll`, `syncFaceProgress`, `setupScrollTriggers`) | `pixelEngine.setFaceOffsetY(rawTop)` + `outro.setSpeechOrigin(...)` | Mutated particle Y coordinates directly from live DOM `getBoundingClientRect().top` independently of the scrubbed `outroReassembleProgress` lag, causing vertical drift during fast scroll. |
| `outro` stillness timer + `window.scroll` live progress check | `src/sections/outro.ts` | Read `getLiveScrollProgress()` (un-scrubbed DOM position) vs `currentFaceProgress` (scrubbed `0.85s` lag) + `300ms` timer | Speech waited for scroll stillness AND could start/cancel out of sync with the visual portrait state when scroll inertia settled after text appeared ("completes then vanishes"). |
| `hero` `startDelaySec` timer (`2.6s`) | `src/sections/hero.ts` | Started Hero speech on a fixed wall-clock timer instead of portrait progress `p` | Could fire while portrait was mid-dissolve or delayed by slow image decode. |
| `onDebouncedResize` | `src/main.ts` | Re-sampled portrait (`setPortrait`) + re-built `bg*` + called `syncFaceProgress()` | Recreated particle arrays and re-wrote progress without preserving an active timed transition. |
| Separate `bg*` and `face*` populations | `src/engine/pixelEngine.ts` | Two disconnected particle pools (`bgHomeX/Y` drifting via torus wrap; `faceHomeX/Y` hidden at `p = 0`) | Visually split the field into two layers rather than one continuous particle field assembling into and dispersing from the portrait. |

---

## 7. Rewritten PixelField Model & Public API (`src/engine/pixelEngine.ts`)

### Plain-English Mental Model
- **One state owner:** `PixelField` owns a single scalar `p ∈ [0, 1]` (`0` = fully dispersed ambient field, `1` = fully assembled portrait). Nothing outside `pixelEngine.ts` writes `p` or particle coordinates.
- **Unified particle data (typed arrays):** Every sampled portrait pixel owns a stable, uniformly stratified jittered `home (hx, hy)` spread across the **entire** viewport (recomputed on resize, never biased toward the portrait or edges), its portrait `target (tx, ty)` on the right half (identical layout for Hero and Outro), portrait grayscale `tone`, center-out `delay ∈ [0, 1]`, bounded perpendicular arc vector `(arcX, arcY)`, and 2-sine drift parameters.
- **Ambient field (`p = 0`):** A uniformly stratified coarse-cell ambient subset (`~30 / 100k px²`, ~528 particles at `1909×911`) of the same population rests at `home` with slow boundary-clamped 2-sine drift (`6–14px`), gentle brightness breathing (`15–50%` pure grayscale), and small spring-damped local mouse repel (ambient only).
- **Motion (`0 < p < 1`):**
  - Per-particle local progress: `q = clamp((p - delay * K) / (1 - K), 0, 1)` with `K = 0.45` (`CONFIG.pixels.sceneMaxDelayK`). Earliest particles start at `p = 0`, latest start at `p = K`, and every particle lands at `p = 1`.
  - Smooth monotonic easing (no overshoot): `e = easeInOutCubic(q)`.
  - Position: `lerp(home + drift * (1 - e), target, e) + arc * sin(π * q)`, where each particle gets an independent 360° random arc direction (`|arc| <= 5.5%` of `min(viewportW, viewportH)`), pre-clamped along the trajectory so no particle ever leaves viewport bounds at any `q`.
  - Brightness and size: during travel (`e < 0.72`), particles shrink smoothly from portrait pixel size down to the ambient size (`2×2` desktop / `1×1` mobile) and fade brightness via `lumFactor = e * (0.45 + 0.55 * e)` so the face dissolves like fine dust with zero large bright tiles remaining.
  - **Delay ordering (G2):** `delay = 0.55 * radialOrder + 0.45 * randomNoise` (zero grid-cell correlation; mean neighbor delay difference within `8px` = **`0.1501 >= 0.15`** across `14,876` neighbor pairs; mean rendered size at `70%` disperse = **`2.000 px`** vs `2px` ambient = **`0.0%`** deviation). Assembly forms center-outward; disperse reuses the same curve with `p` decreasing (`disperseOrder: 'reverse'` melts outside-in over `1.4s`).
- **Settled portrait (`p = 1`):** Completely static crisp grayscale pixels cached in a full-res `1:1` offscreen `ImageData` buffer (hover glow stays responsive even during the opening frames of `out()`, soft `8%` top/bottom vertical edge mask, `>= 10%` top head margin clearing the `72px` header).
- **Mid-flight rasterization (`0 < p < 1`, Round G):** Restored true `1:1` viewport `Uint32Array` rasterization for Pass 1 (portrait particles only) with compact dirty-row clear (`rasterBuf32.fill(0, prevMinY * w, prevMaxY * w)`) and Pass-1-only dirty-rect `putImageData`, followed by bucket-batched `fillRect` Pass 2 for the ~528 ambient dots (so ambient dots never expand the `putImageData` bounding box). Eliminates the coarse `1/3`-scale block quantization while sustaining **`57.5–59.5 fps`** across every transition under 4× CPU throttling.
- **Legacy mode (`sceneModeActive === false`):** Preserves the exact flag-off baseline visuals through the same engine via `setProgress(p)` (called by legacy `ScrollTrigger`s).

### Public API
- `assemble({ duration = CONFIG.pixels.assembleDurationSec }): Promise<void>` — Kills any running tween on `p`, tweens smoothly from the **current** `p` to `1` (full duration from `0 → 1`, proportional on partial reversal), resolves on completion.
- `disperse({ duration = CONFIG.pixels.disperseDurationSec }): Promise<void>` — Kills any running tween on `p`, tweens smoothly from the **current** `p` to `0`, resolves on completion.
- `setProgress(p: number): void` — Direct clamped setter used by legacy scroll-scrub mode and instant deep-link snaps (kills any active tween).
- `getProgress(): number` — Returns current `p ∈ [0, 1]`.
- `setSceneMode(enabled: boolean): void` — Switches between rewritten unified scene-mode renderer and legacy flag-off renderer.
- `onProgressChange(listener): void` / `isProgressTweenActive(): boolean` — Optional hooks for debug HUD & tests.

### 4×4 Grid Uniformity Metric (Before vs After F3)
Viewport split into a 4×4 grid (`16` cells) at `p = 0` (acceptance target: max cell deviation `<= ±35%` of mean):

| Viewport | Legacy Baseline (`bg` / `faceHomes`) | Rewritten PixelField at `p = 0` (`ambient` / `all homes`) | Status |
|---|---|---|---|
| `1909×911` | `10.0–13.3%` / `0.5%` | **`9.1%`** (`mean 33.0`, min `31`, max `36`) / **`0.5%`** | PASS (`<= 35%`) |
| `1366×768` | — | **`17.9%`** (`mean 19.5`, min `16`, max `22`) / **`0.8%`** | PASS (`<= 35%`) |
| `2560×1440` | — | **`3.3%`** (`mean 68.75`, min `68`, max `71`) / **`0.5%`** | PASS (`<= 35%`) |

---

## 8. Tuning Knobs Reference (`src/config.ts`)

| Group | Knob | Default | Purpose |
|---|---|---:|---|
| `CONFIG.scenes` | `enabled` | `true` | Master feature flag (overridden by `?scroll=1`, `?scenes=0`, or `?scenes=1`) |
| `CONFIG.scenes.timing` | `out`, `gap`, `in`, `overlap` | `0.8`, `0.1`, `1.0`, `0` | Sequential out / gap / in durations (seconds) |
| `CONFIG.scenes.timing` | `pairOverrides` | `hero↔projects: { out: 1.0, in: 1.2 }` | Per-pair duration overrides |
| `CONFIG.scenes.timing` | `lockExtra`, `interruptGap`, `wheelRefractoryMs` | `0.5`, `0.04`, `260` | Legacy reference lock (`lockExtra`), mid-`in()` interrupt gap (s), and per-flick refractory window (ms) |
| `CONFIG.scenes.timing` | `wheelThreshold`, `wheelResetMs` | `30`, `180` | Accumulated `deltaY` px to trigger and `ev.timeStamp`-based gesture pause reset (ms, `450ms` stall-safe guard) |
| `CONFIG.scenes.heading` | `offsetY`, `inDuration`, `outDuration`, `fastOutDuration`, `stagger`, `inEase`, `outEase` | `28`, `0.45`, `0.35`, `0.24`, `0.06`, `'power2.out'`, `'power2.in'` | Shared directional heading motion (`src/scenes/sceneHeadingMotion.ts`) for Projects, Skills, and Testimonials |
| `CONFIG.scenes.hud` | `normalHideDelayMs`, `skipHideDelayMs`, `hoverResumeDelayMs`, `inDuration`, `outDuration`, `headerSkipFlashMs` | `650`, `2800`, `1200`, `0.24`, `0.28`, `1100` | `#scene-nav-hud` pill timing & skipped header link flash pulse |
| `CONFIG.scenes.hero` | `assembleDuration`, `disperseDuration`, `speechStartProgress`, `outTextDuration`, `outLiftY`, `hintFadeDuration`, `inEase`, `outEase` | `1.4`, `1.4`, `0.6`, `0.55`, `24`, `0.3`, `'power2.out'`, `'power2.out'` | Hero transition & speech handoff tuning |
| `CONFIG.scenes.projects` | `headingInDuration` | `0.4` | Delay before right-to-left box spawn starts after empty-stage heading entrance |
| `CONFIG.scenes.projects` | `spawnStaggerSec`, `spawnFadeSec`, `spawnScaleFrom`, `inDecelDurationSec`, `inStartSpeedWidthRatio` | `0.18`, `0.25`, `0.85`, `1.6`, `0.47` | Projects right-to-left box spawn & deceleration into normal flow |
| `CONFIG.scenes.projects` | `closeBeforeExitMaxSec`, `cardReturnSpeedupSec`, `outAccelDurationSec`, `outAccelCapSec`, `outEndSpeedWidthRatio` | `0.58`, `0.45`, `0.9`, `1.4`, `1.8` | Projects parallel open-card close & accelerating left exit |
| `CONFIG.scenes.skills` | `inDuration`, `outDuration`, `introRadiusMin`, `introChipScaleMin`, `chipStaggerSpread`, `educationInDuration`, `educationInDelay` | `1.0`, `0.6`, `0.25`, `0.6`, `0.4`, `0.5`, `0.4` | Skill sphere single-`intro` expansion/contraction & education fade |
| `CONFIG.scenes.people` | `inDuration`, `outDuration`, `stripInOffsetY`, `stripOutOffsetY`, `cardCenterStaggerSec`, `inEase`, `outEase` | `0.9`, `0.45`, `90`, `130`, `0.06`, `'power3.out'`, `'power2.in'` | Direction-aware Testimonials coverflow strip enter/exit (heading decoupled via `CONFIG.scenes.heading`) |
| `CONFIG.scenes.outro` | `assembleDuration`, `disperseDuration`, `speechStartProgress`, `outTextDuration`, `outLiftY`, `inEase`, `outEase` | `1.4`, `1.4`, `0.85`, `0.55`, `16`, `'power2.out'`, `'power2.out'` | Outro assembly, speech trigger, and dust disperse |
| `CONFIG.pixels` | `assembleDurationSec`, `disperseDurationSec` | `1.4`, `1.4` | Default PixelField API transition durations |
| `CONFIG.pixels` | `sceneMaxDelayK`, `sceneDelayRadialWeight`, `sceneDelayNoiseWeight`, `disperseOrder` | `0.45`, `0.55`, `0.45`, `'reverse'` | Local progress spread `K`, dust delay weights, and disperse order |
| `CONFIG.pixels` | `ambientSizeDesktop`, `ambientSizeMobile`, `maxArcViewportRatio` | `2`, `1.5`, `0.055` | Ambient dot sizes & 360° flight arc cap (`<= 6%` of `min(w, h)`) |
| `CONFIG.pixels` | `ambientDriftAmpMinPx`, `ambientDriftAmpMaxPx`, `ambientBrightnessMin`, `ambientBrightnessMax`, `ambientDensityPer100kPx` | `6`, `14`, `0.15`, `0.5`, `30` | 2-sine ambient drift amplitude, grayscale range (`15–50%`), and coarse-cell density |
| `CONFIG.pixels` | `faceHeightRatio`, `faceVerticalCenterRatio`, `faceEdgeMaskRatio`, `bottomFadeStartY` | `0.9`, `0.55`, `0.08`, `0.78` | Portrait framing (`>= 10%` top margin) and `8%` soft top/bottom mask |

---

## 9. Decisions & Deviations

- **Lazy chunk isolation:** Both `src/scenes/sceneManager.ts` (`10.98 kB` / `4.07 kB` gzip) and `src/scenes/debugOverlay.ts` (`1.39 kB` / `0.82 kB` gzip) are dynamically imported only when `?scenes=1` (or `CONFIG.scenes.enabled`) / `?debug=1` are active. When the flag is off, the default page loads zero scene-manager or debug-HUD code, and `projectsScene3d` remains strictly lazy in both modes.
- **Boundary-clamped 2-sine ambient drift:** Spec F3.2 mentions "wrapping around the viewport edges" while F3.4 and F3.7 specify "nothing flies off-screen at any `p`" and "no position jump larger than the per-frame expected." Drift amplitude near the outermost `6–14px` border is smoothly clamped inside `[2, viewport - size - 2]` so zero edge-teleport jumps occur.
- **Uniform coarse-cell ambient subset (`~528` dots at `p = 0`):** All portrait particles receive uniform stratified jittered homes across the entire viewport (`0.5%` 4×4 deviation), while one particle per coarse stratified cell (`~30 / 100k px²`, `9.1%` 4×4 deviation) carries ambient brightness (`15–50%`) at `p = 0` and non-ambient particles emerge cleanly from `#050505` as `q > 0`.
- **G3 Projects entrance `vStart` kinematic reconciliation (deviation noted explicitly):** Because $\int_0^1 (1 - \text{easeOutCubic}(u))\,du = \int_0^1 (1 - u)^3\,du = 0.25$, using `vStart = 0.47 * W` (`~897 px/s` at `1909px`) over `T = 1.6s` integrates to only `~401 px` total travel, whereas bringing 4 boxes spaced at `rowSpacing ≈ 525px` from the right fade zone across the full `1909px` row requires `D_in ≈ 1780 px`. To satisfy **both** the exact velocity law `v(t) = vBase + (vStart - vBase) * (1 - easeOutCubic(t / T))` over `T = 1.6s`, starting 100% empty at the right edge with staggered one-by-one spawns, AND delivering a C¹ zero-jump handoff (`0.000` world-unit jump: `prevStep = handoffStep = postStep = 0.006`) into the normal flow loop, `projectsScene3d.ts` computes `vStart = max(0.47 * W, vBase + (D_in - vBase * T) / (0.25 * T))`.
- **G3 Backward transitions (`skills → projects`):** Use the **same** right-to-left entrance and left-accelerating exit so the continuous right-to-left shelf conveyor never reverses direction unnaturally (per G3.2).
- **G1 vs G2–G5 per-scene duration reconciliation:** Global `CONFIG.scenes.timing` specifies `out: 0.8s, gap: 0.1s, in: 1.0s, overlap: 0, lockExtra: 0.5s` plus `hero ↔ projects: { out: 1.0, in: 1.2 }`. Where G2–G5 mandate scene-specific durations, the scene timeline honors its own spec while `SceneManager` enforces strict `out → gap (0.1s) → in` sequencing and checks measured durations against each timeline's exact configured duration:
  - `projects.in()` = `0.4s` empty heading + `1.6s` box deceleration = `2.0s`
  - `projects.out()` = analytical left-clear duration (`~1.22–1.30s`, capped `1.4s`, plus `<= 0.58s` parallel close when a card/box is open)
  - `skills.in()` = `1.0s`, `skills.out()` = `0.6s`
  - `people.in()` = `0.9s`, `people.out()` = `0.45s`
  - `hero.in()` / `outro.in()` = `max(pairIn, remainingAssemble + 0.03s)` (`~1.43s` from `p = 0`, `~1.0s` on `hero ↔ outro` where `p` starts at `~0.36` after `out + gap`)
- **Hash aliases & 100svh layout fixes:** Canonical hashes are `""` (`hero`), `#projects`, `#skills`, `#people`, `#contact` (`outro`); `#testimonials` and `#outro` are also accepted on load. All 5 sections fit strictly inside `100svh` across `1015×880` to `2560×1440` with `0px` overflow.

---

## 10. Round G Diagnosis & Fix Reference

### Root Causes Reproduced Before Coding (`?scenes=1&debug=1`, `1909×911`)
1. **Hero dispersal looked like squares (G2):** The Round F `1/3`-scale `flightCanvas` quantized flying pixels to a coarse 3px grid where full-size bright neighbors with narrow `±0.15` delay jitter (`E|Δdelay| ≈ 0.10`) and binary `±1` perpendicular arcs clumped into visible rectangular blocks.
2. **Transitions too fast & overlapping (G1):** `sceneManager.ts` enabled the incoming scene's `.scene--visible` at `t = 0` and started `in()` at `outDur - overlap = 0.3s` (`~985ms` total), putting incoming Projects boxes directly on top of the still-dissolving Hero portrait (`p = 0.614`).
3. **Projects started with boxes already on screen (G3):** `projectsScene3d.ts` kept all boxes mounted across the viewport and merely shifted them `±220px` in/out instead of starting empty, spawning boxes one-by-one from the right fade zone fast-to-slow, and accelerating all boxes off the left edge on exit.
4. **Skills scene broken in scene mode (G4):** `skillSphere.ts` stopped its render/rotation ticker immediately on `out()`, GSAP-tweened `listEl`/`stageEl` transforms that collided with the loop's own DOM writes, froze landed chips mid-entrance via an early-continue guard, and cleared raw DOM styles without clearing GSAP's transform cache.
5. **Testimonials ignored scroll direction & froze on leave (G5):** `testimonials.ts` called `stopTicker()` immediately at the start of `out()`, used a short `40px` lift over `0.5s`, and always used fixed `60px` rise without the crisp `+90px / -90px` directional arrival and `-130px / +130px` faster directional exit.
6. **Everything froze when leaving a section (G6):** `sceneManager.ts` set `inert = true` and `aria-hidden = "true"` in `setSceneLeavingDom()` at `t = 0` of `out()`, and `skillSphere.ts` / `testimonials.ts` called `stopTicker()` inside `out()` instead of waiting for `onInactive()` after `out()` completed.

### Round G Scene Designs
- **Projects empty-to-row entrance & rush-left exit (`src/sections/projectsScene3d.ts`, `src/sections/cardDeck.ts`):** Explicit `sceneMotionMode: 'normal' | 'empty' | 'entering' | 'exiting'` separates `isSceneRunning` (active through `in()`, active, `out()`) from `isSceneInteractive` (active only after `in()` completes). `prepareEmptyEntrance()` hides all boxes during the `0.4s` heading fade; `startEntranceFlow()` drives a rigid train via the exact analytical integral of `v(t) = vBase + (vStart - vBase) * (1 - easeOutCubic(t / T))` with staggered right-edge materialization (`0.25s`, `opacity 0→1`, `scale 0.85→1`), handing off seamlessly to `flowOffset` with `0.000` world-unit jump. `out()` runs open-card return & box deselect in parallel (`<= 0.58s`) if needed, then accelerates left (`v(t) = vBase + (vEnd - vBase) * easeInCubic(min(1, t / T))`, `vEnd = 1.8 * W`, `T = 0.9s`, cap `1.4s`, no wrap) until `visibleBoxCount === 0` before `onInactive()` resets to shelf.
- **Skills single `intro` scalar (`src/sections/skillSphere.ts`):** Zero GSAP tweens on `stageEl`, `listEl`, or chip transforms. One `sceneIntro = { value }` scalar in `[0, 1]` is read directly by `renderSphereChips()` (`local = clamp((intro - randomFrac * 0.4) / 0.6, 0, 1)`, `radiusMult = lerp(0.25, 1, local)`, `chipScale = baseScale * lerp(0.6, 1, local)`, `opacity = depthOpacity * local`). Rotation runs continuously through `in()`, active, and `out()`, stopping only in `onInactive()`. Hover/drag are enabled only in `onActive()` and disabled at the start of `out()`.
- **Direction-aware Testimonials (`src/sections/testimonials.ts`):** `in(ctx)` snapshots each card's distance rank from center (`0..3`) and enters from `+90px * d → 0` (`opacity 0→1`, center-out `0.06s` stagger, `0.9s power3.out`) while the marquee flows continuously. `out(ctx)` closes any open spotlight instantly, disables interactivity, keeps the marquee flowing, and translates heading + strip toward `-130px * d` (`opacity 1→0`, `0.45s power2.in`), pausing the marquee only in `onInactive()`.
- **G6 10-Frame Midpoint Live-Motion Proof (`1909×911`):** Sampling 10 consecutive `requestAnimationFrame` ticks at the midpoint of `out()` confirmed **9/9 frame-to-frame deltas** across every loop:
  - Projects (`out()` midpoint): `loops: pixels, projects`, `flowOffset: 12.0363 → 10.8776` (`x0: -8.442 → -9.601`, `9/9` changes).
  - Skills (`out()` midpoint): `loops: pixels, skills`, `rotY: 1.5442 → 1.5759`, `intro: 0.953 → 0.773` (`9/9` changes).
  - Testimonials (`out()` midpoint): `loops: pixels, people`, `offsetX: 4403.18 → 4397.93`, live card transform shifting every frame (`9/9` changes).
  - Ambient Pixels (`out()` midpoint): `loops: pixels, skills`, sample particle `x: 1533.2987 → 1533.2688, y: 172.2197 → 172.0973` (`9/9` changes).
