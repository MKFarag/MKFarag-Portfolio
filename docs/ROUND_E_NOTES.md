# Round E Notes — Decisions, Diagnosis & Deviations

## S4 Pixel Clustering Diagnosis (Root Cause & Evidence)
- **Cause 1 (compressible flow field):** `pixelEngine.ts` drifted background pixels along `v = (cos(angle(x,y)), sin(angle(x,y)))` (`freq = 0.0045`, wavelength `~1396px`), which has non-zero divergence. Particles collapsed into attractor bands along the left edge (`x ≈ 0`) and portrait column (`x ≈ 1400px`).
- **Cause 2 (white noise & fixed counts):** `initBackgroundField()` and `setPortrait()` used raw `Math.random()` with fixed desktop/mobile counts (`520`/`210`), producing uneven area density across breakpoints.
- **Evidence (4×4 grid max deviation from mean):**
  - Before (`1909×911`): `49.7%` on Projects bg at `8s` (`47.8%` post-outro); flow simulation rose `44.6% (0s) → 84.6% (30s) → 87.7% (60s)` with column sums `[171, 113, 151, 85]`.
  - After: stratified jittered-grid homes (`~28 / 100k px²` constant density) + divergence-free torus drift + bounded harmonic wander + dt-scaled local mouse repel: `16.7%` (hero dissolve), `23.3%` (Projects `10s+`), `16.7%` (post-outro) at `1909×911`; `23.1%` (`1366×768`); `8.5%` (`2560×1440`); `33.3%` (`375×812`); `faceHomes` `0.5–1.5%` (all within `±35%`).

## Decisions Made (Owner Away)
- **Missing `docs/prototype-projects-3d.html`:** File does not exist in workspace or git history; reused the approved living-pose parameters already documented in `projectsScene3d.ts` / `ROUND_D_DIAGNOSIS.md` (angled rest, `0.28` yaw / `0.20` pitch tilt, breathing, pointer light, UV hotspots).
- **Box height for chips:** Increased 3D box height `+15%` (`boxH: 1.525`, `cardH: 1.41`, proportions and matte look unchanged) so taller cards with stack chips fit cleanly inside open slots.
- **Two-canvas selective blur & performance:** Back canvas uses `backCanvasMaxPixelRatio: 1` (keeping crisp `3.5px` CSS blur + `0.5` opacity) and freezes re-renders once settled under blur (`backCanvasDirty`), holding `60.4 fps` across shelf, selected+blur, and reading under 4× CPU throttling.
- **Card reading width cap:** Tuned `readMaxWidthPx: 544` so projected 3D reading card width lands at `549–550px` (`<= 560px`, ~29–34% viewport).
- **Outro portrait framing (`public/portrait.png`):** Since opaque hair touches `y = 0` and suit touches `y = 1023`, set `faceHeightRatio: 0.90`, `faceVerticalCenterRatio: 0.55`, `bottomFadeStartY: 0.78`, and `faceEdgeMaskRatio: 0.08` so hair keeps `>= 10%` top margin (clears `72px` header at `1366×768` and `1909×911`) with zero hard crop.
- **Testimonials accessibility & spotlight:** Kept `<article role="button">` free of nested `<a>` links (Lighthouse Accessibility `100`); clicking/Enter on any card opens the Spotlight modal with `"LinkedIn ↗"`, and off-screen card `Space`/`Enter` keydown events are ignored so Outro skip cannot reopen Spotlight.
- **Mobile `< 768px` Projects:** Frozen single-box layout/animations preserved; only added category tag + stack chips inside card face (`0` overflow across all 7 projects at `375×812`).

## Deviations & Notes
- **Header-link jump on `1366×768`:** Following S1 (`padding-top: header + 24px`, `scroll-margin-top: header + 12px`) and S2.7 (`stage height: calc(100svh - header)`), arriving at `#projects` via header link places the heading clearly below the header (`y = 181px`), while `"More on GitHub →"` sits just below the `768px` fold until nudged slightly down.
- **Outro mid-assembly overlap:** Removing the hard section clip (S7.4) means while scrolling through the bottom of `#testimonials` (`p ≈ 0.5`), gathering portrait particles briefly pass behind semi-transparent side coverflow cards before settling cleanly into `#outro`.
- **Git / Deploy:** No state-changing git, GitHub, or Vercel commands were executed.
