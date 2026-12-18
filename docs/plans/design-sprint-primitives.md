# BotOS Flagship Use Case: Visual Design Sprint & The Sketchbook

> **Why every agent must read this:** This merges BotOS's two core ideas into one cohesive, unmistakable flagship experience — **Voice-First HAI (`gpt-live-1.1` + swappable brain)** + **Open-Source Visual Design Sprint** — where **the BotOS visual artifact window IS the Sketchbook**.

---

## 1. The Unified Mapping (Jake Knapp's *Sprint* Book → BotOS)

We start **faithful to Jake Knapp's Google Ventures *Sprint* book** so the proven decision-making dynamic works out of the box, while building it on **composable open-source primitives** so anyone can configure, remix, or extend it later.

| GV *Sprint* Role / Surface | BotOS Equivalent | Why It Solves Decider Overload |
|---|---|---|
| **The Sprint Team ("Together Alone")** | **Background Swarm** (distinct persona files, memories, tools, and optional cross-model priors) | Works silently in isolation (no loud-voice groupthink, no wall of raw chatter dumped on the human). |
| **The Art Museum & Sketchbook** | **BotOS Visual Artifact Window ("The Sketchbook")** | Every map, anonymous SVG sketch, Heat Map dot-vote, and live HTML prototype lives in one calm visual surface. |
| **The Facilitator** | **Your `gpt-live-1.1` Voice Bot** | Absorbs the swarm's noise, runs the **Speed Critique** by voice in 30 seconds while highlighting dot-vote clusters on the Sketchbook, and handles mid-sentence interruptions. |
| **The Decider** | **You (Human)** | Protected from information overload. You listen to the Facilitator, glance at the anonymous Heat Map, and drop **Supervotes** (voice or tap) at only the high-leverage gates. |

---

## 2. The Composable Primitives (How the Sprint Emerges)

Instead of hardcoding a rigid 33-step workflow, BotOS implements **5 clean primitives** that naturally produce the GV *Sprint* flow first — and allow custom workflows later:

1. **Agent Nexus (Distinct Perspectives):** Persona files (`.agents/sprint/personas/`), and later per-bot Postgres memory (`formedByAgentId`), distinct tools, and cross-model diversity. Personas represent real perspectives, never pre-baked UI answers.
2. **Together-Alone Isolation + Ephemeral Room:** Agents diverge silently in isolation to preserve cognitive entropy; any fast back-and-forth chatter stays ephemeral behind the Facilitator so raw logs never pollute the human's screen.
3. **The Sketchbook (Shared Visual Artifact Canvas):** Renders `SVG` and live sandboxed `HTML` (`server/src/components/sandboxed.ts`) with semantic element `id`s and coordinate frames — starting with the **Problem Map**, then **Anonymous Art Museum Sketches**, then **Clickable Prototypes**.
4. **Spatial Annotation Layer (Heat Map & Supervotes):** `{ target, regionId, kind: "vote" | "risk" | "supervote", cx, cy, rx, ry, note }`. Agents silently dot-vote each other's anonymous sketches; the human drops Supervotes by click or voice.
5. **Voice Facilitator (`gpt-live-1.1`):** Runs the **Speed Critique** aloud while moving its gaze/highlight directly onto the circled regions of the Sketchbook.

---

## 3. Faithful GV *Sprint* Flow (Default Configurable Recipe)

1. **Map (Problem Space First):** Team maps the problem & user journey on the Sketchbook before any UI is touched. Facilitator narrates tensions → Decider circles the **Target**.
2. **Sketch (Together Alone):** Isolated agents generate **anonymous** visual solutions on the Sketchbook.
3. **Art Museum + Heat Map:** Agents silently inspect each other's anonymous sketches and overlay green dot-votes & red risk circles.
4. **Speed Critique + Supervote:** Voice Facilitator walks the Decider through the Heat Map in 30–60s → Decider drops **Supervotes** (combine, pick, or kill).
5. **Prototype & Test:** Agents build a live interactive HTML prototype in the Sketchbook → optional synthetic user pre-flight → real-human testing.

---

## 4. Parked for v3+ (Do Not Build During MVP)
- **Per-Bot Browsers / VMs** (`agent-computer` isolated profiles for sprint bots browsing live competitors).
- **Per-Bot Persistent Sprint Memory** (unlocking `editionHasMemory` for long-lived persona dossiers).
- **Custom Sprint Recipe Marketplace** (user-authored configurable workflows beyond the default GV *Sprint* recipe).
