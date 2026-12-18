# Round D Diagnosis — Desktop Projects Boxes & Motion

*(Note: `docs/prototype-projects-3d.html` is not in the repo or git history; comparison uses baseline commit `HEAD:src/sections/projectsScene3d.ts`, `HEAD:src/config.ts`, and baseline captures `before_desktop_1909_carousel.png` / `before_old_card_1909.png`.)*

### What changed since baseline (and likely hurt the look & feel)
1. **Washed-out box lighting:** Adding `HemisphereLight (0.42)` and raising `keyLight` (`0.96 → 1.18`) and `rimLight` (`0.24 → 0.72`) lifted the matte dark `#121212/#1d1d1d` walls and lids to a flat gray, weakening contrast against the white rims and notched corners.
2. **Flattened 3D perspective:** Lifting `carouselBaseY` from `-0.96` up to `+0.16..+0.20` (above `camLookY: -0.05`) while lowering `camPosY` (`2.15 → 2.05`) and pulling `camPosZ` (`11.2 → 12.0`) flattened the downward lid angle so boxes read tall/2D instead of solid 3D crates.
3. **Disconnected carousel rhythm:** Stretching `carouselSpacing` from `2.75` to `3.35` on `1909×911` created wide empty gaps; shrinking `focusScale` (`1.15 → 1.01`), `sideScaleMin` (`0.85 → 0.75`), yaw (`0.28 → 0.26`), depth (`0.8 → 0.75`), and bob (`0.042 → 0.036`) weakened depth hierarchy.
4. **Abrupt fade-out & wrong initial box:** Fading boxes out past `|d| > 2.15` made side boxes vanish instead of sliding smoothly off-screen, and starting on index `1` (`Integration`) broke the natural left-to-right `API` start.
5. **Weak selection focus & non-physical Reset:** Selection barely zoomed (`1.04×`) and dimmed other boxes without soft blur; Reset flew cards straight through closed lids instead of opening lids and dropping cards in.
