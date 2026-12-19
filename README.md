# MKFarag — Portfolio

Single-page, pixel-driven personal portfolio for **Mohamed Khaled Farag — Software Engineer** (web apps, RESTful APIs, and integration & automation systems).

Built with **Vite**, **strict TypeScript**, **Canvas 2D**, lazy-loaded **Three.js** (desktop 3D Projects scene), **GSAP + ScrollTrigger**, **Lenis**, and plain CSS custom properties (no UI framework, self-hosted `JetBrains Mono` & `Inter`).

---

## Local Development

```bash
npm install
cp .env.example .env   # add your local VITE_WEB3FORMS_KEY for the contact form
npm run dev            # http://localhost:5173
```

### Type-Check & Production Build

```bash
npm run typecheck      # runs tsc --noEmit
npm run build          # runs tsc --noEmit && vite build -> dist/
npm run preview        # serves dist/ locally
```

*(On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm.ps1`.)*

### URL Parameters

By default, desktop fine-pointer viewports (`>= 768px`, `(hover: hover) and (pointer: fine)`, no `prefers-reduced-motion`) launch in **Scene Mode** (controlled full-viewport section transitions + timed `PixelField` assemble/disperse). Mobile, touch devices, and reduced-motion users automatically stay on native scroll.

| Parameter | Effect |
|---|---|
| `?scroll=1` | Forces the standard native-scroll experience (disables Scene Mode), overriding `CONFIG.scenes.enabled`. |
| `?scenes=0` | Alias that also forces Scene Mode off (native scroll). |
| `?scenes=1` | Explicitly forces Scene Mode on (still subject to desktop/pointer/reduced-motion eligibility). |
| `?debug=1` | Shows a compact fixed bottom-left debug HUD (scene mode state/reason, active scene id, transition state, queued scene, portrait progress `p`, last transition timing, running loops, live FPS). Combine as `?debug=1` or `?scroll=1&debug=1`. Zero overhead when omitted. |

See `docs/SCENES.md` for architecture, timing tables, input rules, `PixelField` API, and tuning knobs.

---

## Editing Content, Config & Assets

| File | Purpose |
|---|---|
| `src/content.ts` | Single source of truth for all UI copy, navigation, skills, education strip, outro lines, and contact form strings |
| `src/projects.ts` | Shared projects & categories data (`{ id, category, title, description, stack, links: { repo?, live? } }`); categories auto-hide when empty |
| `src/config.ts` | All visual, timing, reveal, particle, 3D scene/deck, skill sphere, coverflow, and contact form tunables |
| `src/testimonials.ts` | Consented testimonials array (`{ quote, name, role, link? }`); leave empty (`[]`) to hide the section automatically |
| `src/sections/projectsScene3d.ts` | Lazy-loaded desktop Three.js horizontal flowing row, two-canvas CSS selective blur, archive folders, and beveled 3D project cards with reverse return path (dynamically imported near viewport) |
| `src/utils/reveal.ts` | Shared time-based ScrollTrigger reveal helper used by every section |
| `src/utils/wordSpeech.ts` | Shared spoken-from-mouth word-pixel burst state machine (`idle`/`speaking`/`done` + `cancel()`) |
| `src/utils/contactApi.ts` | Isolated contact submission adapter (reads `import.meta.env.VITE_WEB3FORMS_KEY`) |
| `public/portrait.png` | Transparent portrait cutout sampled by `src/engine/imageSampler.ts` |
| `public/cv.pdf` | Resume file downloaded as `Mohamed_Khaled_CV.pdf` |
| `public/og-image.png` & `public/favicon.png` | Static 1200×630 pixel Open Graph image and pixel-face favicon |

### Replacing the Portrait

1. Overwrite `public/portrait.png` with a transparent-background PNG cutout (square framing recommended).
2. If facial framing changes slightly, adjust `CONFIG.pixels.faceHeightRatio`, `faceVerticalCenterRatio`, or `CONFIG.heroSpeech.mouthOffsetX` / `mouthOffsetY` in `src/config.ts`.

---

## Deployment (Vercel)

Deploy as a static Vite site with default settings:
- **Build command:** `npm run build`
- **Output directory:** `dist`

### Before deploy

- [x] Consented testimonials populated in `src/testimonials.ts` (placeholders removed).
- [ ] Confirm the latest CV file is placed at `public/cv.pdf`.
- [ ] Keep the **PharmaSaaS** repository link in `src/projects.ts` pointing to `https://github.com/MKFarag` until the repo is public, then update it to the direct repo URL.
- [ ] Add `VITE_WEB3FORMS_KEY` in **Vercel Environment Variables BEFORE the first build**, and trigger a fresh redeploy if you add or rotate it later (Vite bakes `VITE_*` variables into the client bundle at build time).
- [ ] Replace `public/portrait.png` with the final high-resolution transparent cutout if needed.
- [ ] *(Note)* The Web3Forms access key is public by design; spam protection relies on the off-screen honeypot (`botcheck`) field. If abused, rotate the key in Web3Forms, update `VITE_WEB3FORMS_KEY` in Vercel, and redeploy.
- [ ] Confirm the canonical URL (`https://mkfarag.vercel.app/`) and Open Graph / Twitter image URLs in `index.html` match the final production domain.
