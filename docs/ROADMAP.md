# BotOS Roadmap & Priorities

> **North Star:** An open-source, self-hosted, voice-first **Grogbot replacement** — real OpenBot chat + Liquid Glass UI + animated `botos-avatars` blobs + smart `gpt-live-1.1` floating voice widget + full Pi reasoning brain + self-hosted Langfuse continual learning.
>
> **Constraint:** BotOS is a **side project** with limited weekly hours. Every milestone is scoped to ship in tight blocks, earn its keep from real daily usage, and avoid speculative side-apps.
>
> **Updated:** December 20, 2026.

---

## 1. Shipped Baseline

### Phase 1 — Voice + Reasoning Core MVP *(SHIPPED)*
- **Real-time voice + deep brain:** `gpt-live-1.1` WebRTC voice front-end (`/api/voice/live/{config,calls,events}`) bridged over sideband to `LiveSidebandSession` and the full Pi reasoning engine, with natural barge-in / interruption and awkward-state handling (`IDLE`, `LISTENING`, `THINKING`, `PARTIAL`, `INTERRUPTED`, `ERROR`).
- **Native floating Voice Widget:** `LiveVoiceWidgetSession` wired directly into OpenBot's chat UI so voice calls share the real 1-on-1 bot thread and transcript archive.
- **Real Bot capabilities on voice + chat:** Full bot tools, `agent-computer` (headless computer/browser), personal memory, TinyFish web extraction, and connected MCPs.
- **Self-hosted observability (`TR-1`):** Langfuse OpenTelemetry tracing (`server/src/telemetry/langfuse.ts`) capturing voice calls, transcripts, Pi brain delegations, tool calls, LLM generations, and commentary with zero-cost no-op fallback.

> **Archived Track — `/lab` Conference-Call Visual Stage:**
> The standalone `/lab` route and `present_on_stage` Visual Stage experiment were removed. BotOS uses OpenBot's native chat, the existing Computer/Screen/Terminal panel, and inline Open Generative UI. Any future side-by-side Artifact view will live as a tab inside the existing Computer panel rather than a separate `/lab` app.

---

## 2. Active Roadmap (In Priority Order)

### Priority 1 — Voice Quality & Continual Learning (`TR-2`, `TR-3`)
Make talking to your bot feel rock-solid every day and improve automatically from real call traces.
- **Widget reliability:** Eliminate flaky reconnects, audio/mic edge cases, and stale UI states in `LiveVoiceWidgetSession` and `connectLiveVoice`.
- **1-click "Flag weird moment" (`TR-2`):** Add a lightweight feedback control inside the floating voice widget that annotates the active Langfuse trace/span with a timestamped score + note.
- **Trace-driven prompt hillclimbing (`TR-3`):** Run `auto-hillclimb` prompt optimization against real Langfuse traces to systematically sharpen `server/src/voice/prompts/live-voice-system.md` and `server/src/voice/prompts/live-brain-system.md`.
- **Draggable, animated bot widget:** Polish the floating voice widget with drag positioning and reactive `botos-avatars` blob animations while listening, thinking, and speaking.

### Priority 2 — Daily Grogbot Primitives (Voice + Chat Parity)
Verify that every core personal-assistant primitive works reliably end-to-end from **both** voice calls and text chat:
- **Routines & Schedules:** Creating, inspecting, and triggering recurring routines naturally by voice or chat.
- **Personal Memory:** Recalling and updating durable user context seamlessly across voice and text turns.
- **Computer / Browser & TinyFish:** Running real headless browser tasks and structured web research without stalling the call.
- **MCPs (Notion, GitHub, etc.):** Reliable tool execution, clean spoken summaries, and graceful error recovery when an integration fails.
- **First-Run Walkthrough + Composio Setup:** Guided onboarding flow covering AI/voice keys, setting up `COMPOSIO_API_KEY` (Platform Project API Key) + connecting first apps with real logos, and creating your first Bot ([first-run-walkthrough.md](plans/first-run-walkthrough.md)).

### Priority 3 — Outbound Calls ("Bot Calls Me")
Flip the direction of interaction from passive tab-checking to proactive reach-out:
- Scheduled briefings, reminders, or finished long-running tasks can **ring the user** (PWA push ring / Twilio voice bridge) and drop straight into a live `gpt-live-1.1` + Pi session with full context.

### Priority 4 — Future (Earned from Real Usage)
Only build these once Priorities 1–3 are humming in daily use:
- **Side-by-side Artifacts tab in the Computer panel:** A native Artifact viewer inside OpenBot's existing Computer/Screen/Terminal panel (no separate `/lab` route).
- **Multi-bot swarm calls / Instant Connect:** Pull multiple specialized bots into a shared voice/chat workflow when real tasks demand it.
- **Desktop / Ask-About-Screen (`cua-driver`):** Grab or mark up a screen region (`Option+Space`) and talk directly to your bot about what's on screen.
- **Pay-Per-Call Tool Gateway (Treg + Composio side-by-side):** Run pay-per-call enrichment/scraping/media APIs (Treg) alongside per-user OAuth SaaS apps (Composio) with native catalog & spend visibility ([pay-per-call-tools-treg.md](plans/pay-per-call-tools-treg.md)).

---

## 3. "Good Enough" Verification Bar

We judge progress by real daily usage, not line count:

| # | Scenario | Pass Criteria |
|---|---|---|
| **S1** | **Natural Think-and-Talk** | Ask a real multi-step question by voice; voice responds immediately with a brief heads-up while Pi reasons, no awkward >3s dead air, concise spoken synthesis. |
| **S2** | **Mid-Flight Interruption & Steer** | Cut in mid-task (*"Actually skip option 2 and focus on pricing"*); voice stops within <500ms and Pi pivots using partial findings without restarting from scratch. |
| **S3** | **Real Tools Over Voice** | Trigger memory recall, web/TinyFish lookup, computer/browser action, or a Notion/GitHub MCP call by voice and get an honest, verified spoken summary + persisted chat turn. |
| **S4** | **Trace-to-Fix Loop** | Flag a weird moment during a live call, inspect the exact span in self-hosted Langfuse, and feed it into prompt/eval improvements. |

---

## 4. Public Open-Source Launch Gate

Before going loud on X:
1. **S1–S4 pass reliably** in real daily use (zero demo-only hacks).
2. **One-command self-host works** cleanly on a fresh machine (clear quickstart + zero closed dependencies).
3. **2+ outside people** try it cold ("Watch, Don't Demo") and get an unprompted *"oh, that's cool"* moment.
4. **Flagship 45-second video** contrasting walls of agent logs with talking to a BotOS character that uses real tools and improves from its own traces.
