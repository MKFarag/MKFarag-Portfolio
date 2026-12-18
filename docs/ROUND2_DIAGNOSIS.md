# Round 2 Diagnosis — Mobile Project Card Post-Settle Text Shift (`< 768px`)

## Scope & Reproduction Method
- **Viewport:** `375×812` mobile emulation on `http://localhost:5173/#projects` (DPR `1.25`, captured PNGs `469×1015`).
- **Measured projects:** `PharmaSaaS`, `Enterprise Integration`, and `This portfolio`.
- **Observed timeline during `startOpening()` (`openDurationSec = 0.9s`, `ease: 'power2.inOut'` in `src/sections/cardDeck.ts`):**
  1. **Pre-open mid-flight (`tClick + 527ms`, before `.deck-card--open`):**
     - `PharmaSaaS` front face is visible (`rotateY` approaching `0deg`, `scale(0.7597)`):
       - `.deck-card__controls` (`←`, `→`, `×`) is `display: none` (`null` bounding box).
       - `.project-card__title`: `y: 258.39`, `w: 119.14`, `h: 27.34` (1 line).
       - `.project-card__description`: `y: 296.13`.
  2. **At `0ms` after `.deck-card--open` attaches (`tOpen = tClick + 748ms`, triggered at `u >= 0.999`, ~152ms before `onComplete` at `900ms`):**
     - `.deck-card--open` is added inside `renderDeckFrame()` (`src/sections/cardDeck.ts:879`).
     - `.deck-card__controls` switches from `display: none` to `display: inline-flex` (`w: 143.2, h: 44`), squeezing `.project-card__title` into half width and pushing `.project-card__description` down by **`24.1px`** (`y: 296.13 → 320.23` on `PharmaSaaS`).
     - On `Enterprise Integration` and `This portfolio`, narrowing `.project-card__title` (`w: ~288 → 133.6`) also forces a **1-line → 2-line wrap** (`h: 25 → 50px`), dropping `.project-card__description` by **`~30px`** (`y: 326.23`).
     - Because `state` is still `'opening'` until `onComplete` (`900ms`), `syncButtonAndDialogA11y()` (`src/sections/cardDeck.ts:806, 816–821`) renders `.deck-card__controls` buttons **disabled** (`opacity: 0.3`) at `tOpen`.
  3. **Between `0ms` (`tOpen`) and `~477ms` (`tOpen + 477ms`, after `onComplete` at `900ms`) vs `~927ms` vs `~1694ms`:**
     - Raw PNG pixel diff inside the opaque card interior (`x: 25..420, y: 315..795` in `469×1015` image):
       - `PharmaSaaS` `0ms` vs `477ms`: **`6,050` changed pixels (`513` with Δ>5, `maxDelta: 162`)** in `CSS x: 231.2..324, y: 266.4..309.6` (`.deck-card__controls` transitioning from `disabled` `opacity: 0.3` to `enabled` `opacity: 1` when `state` becomes `'open'` at `900ms`).
       - `Enterprise Integration` `0ms` vs `1364ms`: **`9,075` changed pixels (`762` with Δ>5, `maxDelta: 162`)** in `CSS x: 181.6..324, y: 266.4..309.6` (`←` and `→`/`×` controls).
       - `PharmaSaaS` `477ms` vs `927ms` and `477ms` vs `1694ms` (after `900ms` completion): **`0` changed pixels (`maxDelta: 0`)** inside the card interior.
       - Note: `This portfolio` button near the bottom shifted `scrollY` slightly into `mobileExitTrigger`, applying `scale(0.9824)` (`321.44×392.96`) via `applyMobileTransition()`.

---

## Candidate Causes Checked (One by One)

1. **Leftover transform with fractional translate or non-neutral scale/rotate — CONFIRMED:**
   - **File & mechanism:** `src/sections/cardDeck.ts:874` sets `record.el.style.transform = 'translate3d(0px, 0px, 0px) scale(1)'` instead of `'none'`. `src/styles/sections.css:507` keeps `.deck-card__face--front { transform: rotateY(0deg); }` on the settled open card. Additionally, `src/styles/sections.css:397–398, 2283` computes `margin-left: calc(var(--deck-card-w) * -0.5)` from `--deck-card-w: min(calc(100vw - 48px), 340px)` (= `327px` odd width at `375px`, giving `-163.5px` half-pixel offset; measured `card.x: 16.4` on `320px` stage).
2. **`will-change` turning on/off and changing font rasterization — CONFIRMED:**
   - **File & mechanism:** `src/styles/sections.css:400` sets `will-change: transform` permanently on `.deck-card` and never clears it on `.deck-card--open`. Meanwhile, `.deck-card--open` (`src/styles/sections.css:408–410`) flips `transform-style: preserve-3d` to `flat` at `u >= 0.999`, forcing compositor layer re-evaluation while keeping `will-change: transform` + `translate3d(0,0,0) scale(1)` active (which on mobile GPUs promotes grayscale/bilinear compositor text rasterization).
3. **Flip/3D layer with `backface-visibility` still active — CONFIRMED:**
   - **File & mechanism:** `src/styles/sections.css:424–425` keeps `backface-visibility: hidden; -webkit-backface-visibility: hidden;` on `.deck-card__face`, and `sections.css:506–518` leaves `.deck-card__face--front` with `transform: rotateY(0deg)` and `.deck-card__face--back` in-flow with `transform: rotateY(180deg)` (`opacity: 0`) even after `.deck-card--open` attaches. Also `.deck-card__face` retains `transition: border-color 180ms ease, box-shadow 180ms ease` (`sections.css:427`).
4. **Late font load changing line breaks — RULED OUT for normal interaction:**
   - **Evidence:** `index.html:19–32` preloads self-hosted `/fonts/jetbrains-mono-latin.woff2` and `/fonts/inter-latin.woff2` (`src/styles/tokens.css:1–16`). Fonts are already loaded before scrolling down to `#projects`.
5. **`line-clamp` or layout reflow after the animation — CONFIRMED (Primary layout jump):**
   - **File & mechanism:** `src/styles/sections.css:470–478` hides `.deck-card__controls` with `display: none` until `.deck-card--open` switches it to `display: inline-flex`. Because `renderDeckFrame()` (`src/sections/cardDeck.ts:871–879`) adds `.deck-card--open` at `u >= 0.999` (as the `easeInOutCubic` motion has nearly stopped) and `onComplete` (`cardDeck.ts:988–1000`) enables controls at `900ms`, the header bar suddenly narrows `.project-card__title` (triggering `-webkit-line-clamp: 2` wrapping at `sections.css:576–579` on longer titles), drops `.project-card__description` down `24–30px`, and pops button opacity `0.3 → 1.0`.
6. **`dvh` or `visualViewport` changes from mobile browser UI — CONTRIBUTING RISK on real mobile:**
   - **File & mechanism:** `src/styles/sections.css:2284` uses `--deck-card-h: min(400px, calc(100dvh - 180px))`. At `375×812` (`812 - 180 = 632 > 400`), height clamps to `400px`, so `dvh` did not fire in `812px` emulation; however, on real mobile viewports where dynamic browser bars reduce height below `580px`, `100dvh` alters card height post-scroll and shifts flex layout. Using `100svh` keeps dimensions fixed.
7. **Lenis or scroll-lock adjusting position — RULED OUT for centered open card:**
   - **Evidence:** Mobile card open does not toggle `.is-modal-open` or pause/resume Lenis (`src/main.ts:282–289`). Scroll-triggered `mobileExitTrigger` only affects the stage when `scrollY` actively moves `#projects` into the exit band.

---

## Root Cause Summary & Fix Plan
The post-arrival text jump has two coupled causes in `src/sections/cardDeck.ts` and `src/styles/sections.css`:
1. **Delayed layout/state transition at settle:** `.deck-card__controls` toggles `display: none → inline-flex` only when `.deck-card--open` attaches at `u >= 0.999` (after the card appears visually settled), reflowing the title (`-webkit-line-clamp: 2`) and pushing description down `24–30px`, while buttons remain `disabled` (`opacity: 0.3`) until `onComplete` (`900ms`).
2. **Lingering 3D/compositor state & fractional centering:** `.deck-card` finishes on `transform: translate3d(0px, 0px, 0px) scale(1)` with `will-change: transform`, fractional `margin-left: -163.5px` on odd card width (`327px`), `.deck-card__face--front { transform: rotateY(0deg) }`, `backface-visibility: hidden`, and `100dvh` card height.

**Fix:**
- Reserve `.deck-card__controls` layout space continuously (`display: inline-flex; visibility: hidden; opacity: 0; pointer-events: none` until `.deck-card--open`) so zero reflow occurs during or after settle.
- Add `.deck-card--open` and flip `state = 'open'` together at tween completion (`t === 1`), setting `record.el.style.transform = 'none'`.
- On `.deck-card--open`: clear `will-change: auto`, set `transform-style: flat`, `backface-visibility: visible` on `.deck-card__face`, `transform: none` on `.deck-card__face--front`, `display: none` on `.deck-card__face--back`, disable `.deck-card__face` transition, and use integer pixel positioning / even `--deck-card-w` + `100svh` for `--deck-card-h` so content cannot reflow.
