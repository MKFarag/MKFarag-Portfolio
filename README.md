# MKFarag — Portfolio

Single-page, pixel-driven personal portfolio for **Mohamed Khaled Farag — Software Engineer** (web apps, RESTful APIs, and integration & automation systems).

Built with **Vite**, **strict TypeScript**, **Canvas 2D**, **GSAP + ScrollTrigger**, **Lenis**, and plain CSS custom properties (no UI framework, self-hosted `JetBrains Mono` & `Inter`).

---

## Local Development

```bash
npm install
cp .env.example .env   # add your local VITE_WEB3FORMS_KEY for the contact form
npm run dev            # http://localhost:5173
```

### Type-Check & Production Build

```bash
npm run build          # runs tsc --noEmit && vite build -> dist/
npm run preview        # serves dist/ locally
```

---

## Editing Content, Config & Assets

| File | Purpose |
|---|---|
| `src/content.ts` | Single source of truth for all copy, navigation, projects, skills, education strip, outro lines, and contact form labels |
| `src/config.ts` | All visual, timing, particle, 3D deck, skill sphere, coverflow, and contact form tunables |
| `src/testimonials.ts` | Testimonials array (`{ quote, name, role, link? }`); leave empty (`[]`) to hide the section automatically |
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

### Before Deploy Checklist

- [ ] Remove the 2 placeholder testimonials in `src/testimonials.ts` (or replace them with real consented testimonials; an empty array hides the section cleanly).
- [ ] Confirm the latest CV file is placed at `public/cv.pdf`.
- [ ] Add the **PharmaSaaS** GitHub repository URL in `src/content.ts` once the repo is public.
- [ ] Add `VITE_WEB3FORMS_KEY` in **Vercel Environment Variables BEFORE the first production build** (and trigger a fresh redeploy if you add or rotate it later, because Vite bakes `VITE_*` variables into the client bundle at build time).
- [ ] The Web3Forms access key is public by design. Spam protection relies on the honeypot (botcheck) field. If the form is ever abused, generate a new key in the Web3Forms dashboard and update `VITE_WEB3FORMS_KEY` in Vercel, then redeploy.
- [ ] Confirm the final production domain for the canonical URL and Open Graph / Twitter meta tags in `index.html` and `src/content.ts`.
- [ ] Replace `public/portrait.png` with the final high-resolution transparent cutout if needed.
