# Spec: Phase 2A — Single-Agent Conference-Call Stage (`present_on_stage` + Liquid Glass `/lab`)

> **Status:** Draft for Principal Engineer review (`P2A-1`)
> **Target Deadline:** Sunday, December 27, 2026 (`docs/ROADMAP.md` Phase 2A)
> **Exit Scenario:** `S3` (Visual "Aha!" Explanation — Bot draws/presents live on the big stage while explaining concisely by voice, zero log reading)

---

## 1. Layout & UX Contract (Google Meet-Style Conference Call)

```text
┌─────────────────────────────────────────────┬──────────────────┐
│                                             │                  │
│          MAIN STAGE (Active Agent)          │  Floating Glass  │
│  Live sandboxed HTML / SVG / Markdown /     │  Details Sidebar │
│  Code + Highlight Pills                     │  (full-height,   │
│                                             │   collapses to   │
│  [84px floating BotAvatar]                  │   right edge)    │
├ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┤  • Stage History │
│  [Phase 2B reserved: bottom horizontal      │  • Activity      │
│   scrollable peer-bot preview strip]        │  • Settings      │
└─────────────────────────────────────────────┴──────────────────┘
     ( Mute )   ( Call / End )   ( Clear )   ( Sidebar )
```

- **Calm neutral canvas (`--background`):** Zero heavy gradients, zero glass-on-glass (`DESIGN.md`).
- **Main Stage:**
  - **Empty stage (`visualArtifact === null`):** Centered free-floating `220px` `BotAvatar` (`liquid-glass`, `darkModeGlasses`, no circular frame) + status pill + 2-line caption strip (preserves Phase 1 feel).
  - **Active stage (`visualArtifact !== null`):** Full center stage renders the artifact (`html`, `svg`, `markdown`, or `code`) + optional **Highlight Pills** (`info` / `amber` / `green`), while the free-floating `84px` `BotAvatar` docks in the bottom-left corner of the stage so the Bot remains visibly alive while presenting.
- **Full-Height Floating Liquid Glass Right Sidebar:**
  - Collapsed by default (one floating circular/pill toggle on the right edge).
  - Expanded: full-height **floating** dense tinted Liquid Glass panel (`86%–92%` dark / `84%–88%` light + strong blur + specular rim + shadow per `DESIGN.md`, inset from viewport edges) with 3 compact tabs: **Stage** (artifact history from this call), **Activity** (compact tool/commentary beats), and **Settings** (Bot picker, audio status, jump to shared chat).
- **Floating Bottom Call Dock (`rounded-full`):**
  - Always floating at bottom center like a real call: circular `Mute`, `Call / End`, `Clear Stage` (when stage has content), `Sidebar Toggle`, and `Retry` (on error). Extensible for future call controls.
- **Phase 2B Hook (Zero Overbuilding Now):**
  - Main Stage lives in a flex column with an optional bottom slot (`peerStrip?: ReactNode`, unused in 2A) so Phase 2B's horizontal scrollable peer-bot preview strip drops in without restructuring.

---

## 2. Shared Event & Artifact Contract

Upgrade the Phase 1 stub `{ kind: "visual", artifact }` across `server/src/voice/live-sideband.ts` and `app/src/lib/voice/live.ts`:

```ts
export type LiveVisualHighlight = {
  id: string;
  label: string;
  tone?: "info" | "amber" | "green";
};

export type LiveVisualArtifact = {
  id: string;
  kind: "html" | "svg" | "markdown" | "code";
  title: string;
  payload: string; // max 64 KB (65_536 UTF-8 bytes)
  language?: string; // optional for kind: "code"
  highlights?: LiveVisualHighlight[]; // max 6 items, label <= 120 chars
  updatedAt: string; // ISO-8601
};
```

- **Sideband SSE replay:** `LiveSidebandSession` retains bounded `visualHistory` (max **8** artifacts, FIFO). On `subscribe()`, after pushing the current `state` snapshot, it immediately replays the latest `visual` artifact (if any) so reconnecting tabs restore the active stage.
- **Activity events:** Emit `{ kind: "tool"; toolName: string; delegationId: string }` alongside existing `state` / `commentary` / `visual` events so the floating sidebar's **Activity** tab stays live without exposing raw tool arguments or logs.

---

## 3. Server: `present_on_stage` Tool (`server/src/voice/stage-tool.ts`)

- **Tool definition (injected ONLY on voice brain runs in `server/src/index.ts` via `HeadlessToolsMiddleware`):**
  - Name: `present_on_stage`
  - Parameters: `{ kind: "html" | "svg" | "markdown" | "code", title: string (1..120), payload: string (1..65536), language?: string, highlights?: [{ label, tone? }] (max 6) }`
  - Validates UTF-8 byte length (`<= 65_536`), sanitizes/bounds `title` and `highlights`, stamps `id = crypto.randomUUID()` and `updatedAt`, and invokes `onVisual(artifact)` on `VoiceBrainInput`.
  - **Generation fence:** `LiveSidebandSession` drops `onVisual` if `gen !== this.generation || abort.signal.aborted`, preventing superseded barge-in turns from flashing stale visuals on stage.
  - **Trace log:** Emits `{"type":"live-voice-visual","callId":...,"delegationId":...,"generation":...,"artifactKind":...,"bytes":...}` (zero payload/PII).
  - **Tool return text:** `"Presented \"<title>\" on the main stage. Speak a brief 1–2 sentence walkthrough instead of reading the content aloud."`
- **Externalized prompt update (`server/src/voice/prompts/live-brain-system.md`):**
  - Instruct the voice brain to call `present_on_stage` whenever a visual beats spoken text (architecture diagrams, comparisons, step-by-step plans, file/code walkthroughs, interactive calculators/cards) — preferring self-contained dark/light-aware HTML or clean SVG, and keeping spoken commentary to a crisp walkthrough.

---

## 4. Security & Sandboxing (`app/src/components/voice/stage-canvas.tsx`)

- **`html` & `svg` rendering:** Strictly inside `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={...} />` (**NO `allow-same-origin`**, **NO `allow-top-navigation`**, **NO `allow-forms`**, **NO `allow-popups`**).
  - Inject a strict CSP `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />` so generated HTML/SVG cannot make outbound network requests, exfiltrate data, or access parent cookies/storage/APIs.
  - Inject lightweight CSS custom properties (`--bg`, `--fg`, `--muted`, `--border`, `--accent`) matching BotOS's active `theme` (`light` / `dark`) so generated visuals look native automatically.
- **`markdown` & `code` rendering:** Rendered natively in React with safe text/code styling (zero `dangerouslySetInnerHTML`).

---

## 5. Vertical Tickets & Verification Gates

| Ticket | Title | Owns (files) | Depends on | Done when |
|---|---|---|---|---|
| **P2A-2** | `present_on_stage` Tool, Sideband Visual Fence & Brain Prompt | `server/src/voice/stage-tool.ts`, `server/src/voice/live-sideband.ts`, `server/src/voice/prompts/live-brain-system.md`, `server/src/index.ts`, `server/tests/voice-stage-tool.test.ts`, `server/tests/voice-live-sideband.test.ts` | — | `bun test server/tests/voice-*.test.ts tests/botos-guardrails.test.ts` green: proves validation/64KB cap, generation-fenced `onVisual`, SSE replay on subscribe, and `present_on_stage` wired in `index.ts`. |
| **P2A-3** | `/lab` Conference-Call Stage + Floating Liquid Glass Sidebar | `app/src/lib/voice/live.ts`, `app/src/components/voice/stage-canvas.tsx`, `app/src/components/voice/stage-sidebar.tsx`, `app/src/routes/_authed/lab.tsx` | **P2A-2** | `bunx biome lint --error-on-warnings`, `bun run --filter server typecheck`, `bun run --filter app typecheck`, `bun run --cwd app build`, and `api/client-boundary.test.ts` all pass; `/lab` renders sandboxed HTML/SVG/markdown/code + floating glass sidebar + floating call dock cleanly at desktop & mobile. |
| **P2A-4** | Live Scenario `S3` Smoke on `bots.arisylafeta.com/lab` | Live deploy (`bots-server-1`) | **P2A-3** | Live call on `https://bots.arisylafeta.com/lab`: ask Bot to visually compare 3 options or draw an architecture → `present_on_stage` fires, Main Stage renders live visual while Bot explains concisely by voice. |
