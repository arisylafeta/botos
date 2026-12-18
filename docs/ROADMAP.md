# BotOS Roadmap, Deadlines & Launch Plan

> **Constraint:** BotOS is a **side project** with limited weekly hours. Every milestone is scoped to ship in tight weekend/evening blocks, prove one clear thing, and avoid over-engineering.
>
> **Anchor date:** Friday, December 18, 2026.

---

## 1. Phased Roadmap & Deadlines

### Phase 1 — Weekend MVP Sprint: Voice + Reasoning Core *(DONE — Shipped Dec 18)*
- **Target Deadline:** **Sunday, December 20, 2026 (EOD)** — **Completed early** (`VL-1`..`VL-5` live on `https://bots.arisylafeta.com/lab`).
- **Goal:** Prove the core engine works smoothly in a live call — **OpenAI Live 1** (voice front-end) + **Gemini / Neon** (reasoning engine, with optional subagent dispatch).
- **Scope (Strict `SCOPE REDUCTION`):**
  - Ephemeral `/lab` page inside BotOS (fast to iterate, zero risk to main chat).
  - Real-time bidirectional voice via OpenAI Live 1 (with natural barge-in / interruption).
  - Tool-call bridge from OpenAI Live 1 → Gemini/Neon reasoning engine (via existing Pi runtime).
  - Optional subagent delegation when a task benefits from parallel work.
  - Awkward states handled cleanly (`LISTENING`, `THINKING`, `PARTIAL`, `INTERRUPTED`, `ERROR`).
- **Out of Scope for Weekend 1:** Persistent call history, multi-user permissions, mobile voice, custom plugin SDKs.

### Phase 2 — Visual HAI "Shotgun" Sprint
- **Target Deadline:** **Sunday, December 27, 2026**
- **Goal:** Find the visual collaboration format that makes you say *"whoa."*
- **Scope:**
  - Give the reasoning engine a live visual output tool (`render_visual`: SVG, interactive HTML, Mermaid/flow diagram).
  - Build **2–3 throwaway UI metaphors** on `/lab` (Whiteboard Canvas, Director's Stage, Split Explainer) and test them on real tasks.
  - Pick the single winning metaphor and fold it into BotOS's Liquid Glass UI (`DESIGN.md`).

### Phase 3 — Field Audit & Real-User Reality Check
- **Target Deadline:** **Sunday, January 3, 2027**
- **Goal:** Validate with real humans and cherry-pick high-leverage features from the ecosystem.
- **Scope:**
  - **OpenBot & Ecosystem Audit:** Review what upstream OpenBot already includes (routines, memories, approvals, computer use, mobile) and scan competing bot platforms; keep only what amplifies HAI.
  - **"Watch, Don't Demo" Tests:** Run 2–3 real users through the MVP without coaching them. Fix the top 3 confusion/drop-off points.
  - Tighten one-command self-hosting (`botos` CLI + `botos-avatars` npm publish) so anyone who sees the launch can try it in under 2 minutes.
  - **Agent Tracing & Trace-Driven Learning (Langfuse / OpenTelemetry)** *(Phase 3 / Post-MVP Backlog)*: Capture full end-to-end voice + Pi reasoning + tool call + subagent traces so we can inspect real runs, measure latency/tool accuracy, and drive systematic skill & prompt learning from production traces.

### Phase 4 — Scream It on X (Public Open-Source Launch)
- **Target Deadline:** **Wednesday, January 6 – Friday, January 8, 2027**
- **Goal:** Launch BotOS publicly on X with undeniable before/after demos.
- **Scope:**
  - Publish clean README + 1-command install + GitHub repo polish.
  - Drop the flagship X launch thread + 30–60s comparison demo videos.
  - Collect early contributor feedback and open the public roadmap board.

### Phase 5 — Post-MVP / North Star: Proactive Calls & Screen Context
- **Target Timing:** **Post-launch (after Phase 4)**
- **Proactive Bot-Initiated Calls:** Flip the direction of interaction — the bot can **call you** (web push / mobile call / phone) when a routine fires, a long-running swarm finishes, or a reminder needs a real decision, instead of passively waiting in a tab.
- **Ask About the Screen (`Option+Space` / Desktop + Web):** Grab a screen region, circle or mark it up with a pencil, and immediately talk to your Bot about what you circled (sends only the marked selection into your live voice/chat session).
- **Why parked after MVP:** Requires desktop/OS hooks, reliable outbound signaling, and rock-solid core HAI quality first; keep Phases 2–4 laser-focused on proving the live visual collaboration loop and launching on X.

---

## 2. How We Know It Is "Good Enough" (Test Scenarios & Exit Bar)

We do **not** declare MVP done when "it compiles." We declare it good enough when **all 4 scenarios pass live without babysitting**:

| # | Test Scenario | What Happens | Pass Criteria |
|---|---|---|---|
| **S1** | **Natural Think-and-Talk** | Ask a real multi-step question by voice (e.g., research 3 options and recommend one). | Voice responds immediately while Gemini/Neon reasons; no dead >3s silence; spoken answer is concise, not a recited essay. |
| **S2** | **Mid-Flight Interruption & Steer** | While the bot/subagents are mid-task, cut in by voice: *"Actually skip option 2 and focus on pricing."* | Voice stops talking within <500ms; reasoning layer adopts the new constraint without restarting from scratch. |
| **S3** | **Visual "Aha!" Explanation** *(Phase 2)* | Ask the bot to explain a system, plan, or what its subagents just built. | Bot generates a clean SVG or interactive HTML diagram on screen *while* explaining it verbally — zero raw log reading required. |
| **S4** | **Real-Life Task End-to-End** | Run a non-coding real-life task (e.g., plan a trip, compare vendors, draft an outreach sequence with reminders). | Feels like talking to a sharp teammate with character, not operating a terminal. |

### The "Ready to Scream on X" Gate
We go loud on X **only when all 4 are true**:
1. **S1–S4 pass reliably** in live runs (no flaky demo-only hacks).
2. **At least 2 outside people** tried it cold ("Watch, Don't Demo") and had an unprompted *"oh, that's cool"* moment.
3. **One-command self-host works** on a fresh machine (or clear hosted/local quickstart) so X viewers can actually run it.
4. **We have 1 flagship 45-second video** where the "aha" moment is obvious in the first 5 seconds **even with sound off** (captions + live visuals).

---

## 3. Crazy X Launch Demos (Making the "Aha!" Obvious)

Every demo should contrast **the old way (walls of text / closed lock-in)** with **the BotOS way (voice + live visual + open models)**:

### Demo 1 (Flagship): *"Stop Reading Agent Logs"* (Side-by-Side Split Screen)
- **Left side:** A typical text-based agent dumping 400 lines of markdown/tool logs while the human squints and scrolls.
- **Right side:** BotOS in a live voice call. The bot talks to you in plain English, dispatches 3 subagents, and **draws a live interactive diagram on screen** showing what each agent found — then you interrupt mid-sentence to steer it and the diagram updates live.
- **Hook:** *"AI agents turned us into full-time log readers. So we built an open-source bot you actually talk to — and it draws while it thinks."*

### Demo 2: *"Swap the Brain Mid-Call"* (The Open-Source Flex)
- **Setup:** Start a live voice call on OpenAI Live 1 backed by Gemini/Neon, then flip the reasoning model to Claude (or a local model) without losing the bot's character, voice, or memory.
- **Hook:** *"Closed bot apps lock you into one model. BotOS is 100% open source — keep the character and voice, swap the brain."*

### Demo 3: *"Explain What the Swarm Just Built"* (Visual Comprehension)
- **Setup:** Ask BotOS to build or analyze something complex. Instead of handing you a 10-file diff or a giant report, the bot hops on a call and walks you through an **interactive HTML/SVG visual** it generated on the fly, highlighting parts as it talks.
- **Hook:** *"Delegating to AI is useless if you don't understand what it built. Watch BotOS explain its own swarm visually in real time."*

### Demo 4 (Bonus / Viral Character Clip): *"Meet the Crew"*
- **Setup:** Quick 15-second visual teaser of the `botos-avatars` crew (light mode → dark mode sunglasses Easter egg, reactive floating & gaze tracking during a voice call) + releasing `botos-avatars` as a standalone open-source npm package.
- **Hook:** *"Open-source bots shouldn't look like boring terminals. We open-sourced our animated bot avatar engine too."*

### Demo 5 (Killer Use Case): *"A 10-Minute Google Design Sprint by Voice"*
- **Setup:** Drop a real problem into BotOS. Three isolated agents sketch anonymous solutions onto **The Sketchbook** and silently dot-vote each other's SVGs into a live **Heat Map**. Your `gpt-live-1.1` **Voice Facilitator** walks you through the wall in 30 seconds while highlighting clusters, and you drop a **Supervote** by voice to spin up a live interactive prototype.
- **Hook:** *"We turned Jake Knapp's 5-day Google Design Sprint into a 10-minute voice call. Silent swarm behind the scenes, Voice Facilitator narrating the Heat Map, you just Supervote."*
