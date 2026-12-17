# Spec & Plan: `botos-avatars` (Fork of `bloub-react` for BotOS)

**Status:** Reviewed & Hardened — awaiting operator approval to dispatch AV-1..AV-4.  
**Upstream Base:** `ShunquanWang/bloub-react` (MIT, based on `jeremy-prt/bloub`)  
**Target Package:** `packages/avatars` (npm package name: `botos-avatars`, MIT with attribution)

---

## 1. Goal
Give every BotOS agent a living, unmistakable, non-humanized animated SVG identity — matching our **5B Light & Dark** tactile aesthetic (matte 3D & Liquid Glass finishes, non-pill geometric shapes, expressive eye/kaomoji styles, and gaze-tracked accessories like dark-mode shades, round glasses, and hair tufts) — published as a standalone zero-dep open-source React package (`botos-avatars`) and wired into BotOS (`app/`) across the sidebar, roster, chat hero, and messages, reacting live to agent state (`idle`, `thinking`, `working`, `speaking`, `error`).

---

## 2. System Map (Upstream `bloub-react` → `botos-avatars`)

```text
BotAvatar.tsx (React SVG shell, RAF loop or frozenAt still mode)
  ├── bot/engine.ts       — 60fps animation state machine (14 measured states + cycles)
  ├── bot/states.ts       — state timelines (idle, blink, wink, think, notif, sleep, ...)
  ├── bot/shape.ts        — radial profile r(θ) morphing (linear lerp of radii[] — zero path libs)
  ├── bot/skins.ts        — analytical shapes (ShapeId) + BotOS 5B pastel/editorial palette (ColorId)
  ├── bot/finishes.ts     — [NEW] pure-vector surface finishes (matte-3d, liquid-glass, flat — NO SVG <filter>)
  ├── bot/face.ts         — [EXTENDED] direct layered face renderer (oval, kaomoji, terminal, glossy)
  ├── bot/eyefit.ts       — auto-scales & clamps face inside any radial silhouette
  ├── bot/expressions.ts  — resting expressions (gaze + eye width/height/tilt/open)
  ├── bot/accessories.ts  — [NEW] gaze-tracked eyewear + top-contour toppers + darkModeGlasses
  ├── bot/seed.ts         — [NEW] deterministic avatarFromSeed() + agentStatus → state mapper
  ├── bot/gaze.ts         — live pointer/script gaze tracking
  └── bot/decor.ts        — orbiting arcs & particles (behind/front depth layers)
```

### Key Architectural Upgrades (Incorporating Independent Plan Review)
1. **Direct Layered Rendering (replacing `bloub-react`'s `<mask>` + `paper` cutout):** Upstream punches eye holes through the body onto an opaque `#f9f9f9` backing, which breaks `liquid-glass` translucency and pastel faces. We render clean direct layers: `body surface` → `face ink + catchlights` → `eyewear` → `topper` (keeping notch/notif behavior intact).
2. **Zero SVG `<filter>` / `<feDropShadow>` (iOS Safari 60fps safe):** `matte-3d` uses pure vector `<radialGradient>` top-left lighting + `<linearGradient>` inner rim stroke + optional gradient `<ellipse>` contact shadow; `liquid-glass` uses translucent smoked/frosted gradients + crisp specular rim stroke + top-left crescent highlight. All SVG `<defs>` IDs are scoped with React `useId()`.
3. **Non-Pill 5B Shapes & Palette (`bot/skins.ts`):** Add `dome` (chubby arch), `hexagon`, `diamond` (cushion), `cloud` (scalloped puff), `squircle`, `circle` (with French alias compatibility; `capsule`/pill excluded from `avatarFromSeed` pool) + 5B palette (`cream`, `mint`, `apricot`, `lilac`, `sky`, `butter`, `coral`, `ink`).
4. **Expressive Faces & Gaze-Tracked Accessories:**
   - `faceStyle`: `"oval" | "kaomoji"` (`^ ω ^` / `• ω •`) `| "terminal"` (`^ ^ >_`) `| "glossy"` — all projected through `HeadGaze` + `eyefit.ts`.
   - `eyewear`: `"none" | "shades" | "round-glasses"` anchored to projected eye line `(lx, ly)→(rx, ry)` + head `roll`.
   - `topper`: `"none" | "tuft" | "antenna" | "headphones"` anchored to top radial vertex `(cx, cy − r_top·sy)` with protrusion capped `<= 28` viewBox units so nothing clips inside `rounded-full` (`sqrt(x² + y²) <= DEMI_VIEWBOX`).
   - `darkModeGlasses?: boolean` auto-equips `"shades"` or `"round-glasses"` when `theme === "dark"`.
   - Below `size < 24`, fine details (toppers & small mouth marks) auto-simplify so `14px–20px` thumbnails stay crisp.
5. **Clean `app/src` Integration Seam:** Introduce one shared `app/src/components/agents/bot-avatar.tsx` wrapper (reading theme via `useThemeKey()` so isolated tests never throw outside `ThemeProvider`), wired into `AbstractAvatar`, `ChannelAvatar` (`typing` → `agentStatus="working"`), and `BotOrb` (replacing the default orb/blob look everywhere: sidebar, roster, chat hero `96px`, and chat messages).

---

## 3. Schema Gate
**0 new DB tables / 0 new columns.** Deterministic `avatarFromSeed(bot.avatarSeed ?? bot.id)` works immediately with zero migrations; future bot self-styling stores JSON in existing bot profile metadata.

---

## 4. Contracts & Parallel-Safe Seams
- **Workspace:** `packages/avatars` (`"name": "botos-avatars"`, `"private": false`, `"license": "MIT"`, zero runtime deps, peer dep `react >= 18`, scripts `typecheck`, `build`, `test`).
- **Parallel-safe seam:** **AV-1** defines `BotAvatar.tsx` calling clean delegate modules (`bot/finishes.ts`, `bot/face.ts`, `bot/accessories.ts`, `bot/seed.ts`) with initial stubs so **AV-2** and **AV-3** own **100% disjoint files** and can run in parallel with zero merge conflicts!

---

## 5. Acceptance Checks
1. `bun run --filter botos-avatars typecheck`, `build`, `bun test packages/avatars/tests/`, and `cd packages/avatars && npm pack --dry-run` all pass cleanly.
2. Geometry & invariant tests verify: zero `<filter>` elements in rendered SVG, unique `useId()` defs, radial bounds `sqrt(x² + y²) <= DEMI_VIEWBOX` across all 14 states × shapes × toppers, `size < 24` simplification, `darkModeGlasses`, and deterministic `avatarFromSeed` (no `capsule`).
3. Independent Browser QA renders a Light + Dark contact sheet of all shapes × finishes × face styles × accessories AND verifies live BotOS `app/` (`bun run --filter app build` + desktop/mobile screenshots).

---

## 6. Candidate Tickets (Parallel-Safe, Disjoint File Ownership)

| Ticket | Title | Owns (Disjoint Files) | Depends on | Done when |
| --- | --- | --- | --- | --- |
| **AV-1** | Scaffold `packages/avatars` (`botos-avatars`) from `bloub-react` with clean delegate seams | `packages/avatars/{package.json,tsconfig.json,LICENSE,README.md}`, `src/BotAvatar.tsx`, core `src/bot/{engine,states,cycles,shape,eyefit,gaze,math,profiles,repere,decor}.ts`, stub `finishes/accessories/seed`, root `package.json` workspaces | — | Core engine + upstream tests pass under Bun, `typecheck` + `build` + `npm pack --dry-run` green, direct layered rendering (no `<mask>` eye cutout, no `<filter>`). |
| **AV-2** | Surface Finishes (`matte-3d`, `liquid-glass`, `flat`) & BotOS 5B Shapes/Palette | `packages/avatars/src/bot/{finishes,skins}.ts`, `packages/avatars/tests/finishes.test.ts`, `packages/avatars/tests/skins.test.ts` | AV-1 | All 6 BotOS shapes (`squircle`, `dome`, `hexagon`, `diamond`, `cloud`, `circle`) + 5B palette + pure-vector `matte-3d` & `liquid-glass` finishes pass tests with zero `<filter>` elements. |
| **AV-3** | Expressive Face Styles, Gaze-Tracked Accessories & Seeding | `packages/avatars/src/bot/{face,expressions,accessories,seed}.ts`, `packages/avatars/tests/{face,accessories,seed}.test.ts` | AV-1 | All 4 face styles (`oval`, `kaomoji`, `terminal`, `glossy`), eyewear (`shades`, `round-glasses`), toppers (`tuft`, `antenna`, `headphones`), `darkModeGlasses`, `size < 24` simplification, radial-clip sweep, and `avatarFromSeed` / `agentStatus` pass tests. |
| **AV-4** | Wire `botos-avatars` into BotOS `app/` + Independent Visual QA | `app/package.json`, `app/src/components/agents/{bot-avatar,abstract-avatar,bot-orb}.tsx`, `app/src/components/channels/avatar.tsx`, contact-sheet QA | AV-2, AV-3 | BotOS renders live `BotAvatar` across sidebar, roster, and chat (animating on typing/working, dark-mode glasses via `useThemeKey()`), `app` build green, Browser QA Light + Dark screenshots verified. |
