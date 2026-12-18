# BotOS Mission & Product Principles

**BotOS** is an open-source, design-first **Human-Agent Interaction (HAI)** platform for real life.

---

## 1. Why BotOS Exists

BotOS started from two frustrations:

1. **No model freedom in character-first bots:** Closed-source platforms (GrogBot, Muse, OpenBot, Orca) nailed the feeling of having a bot with character, a job, proactive reminders, and voice calls — but they lock you into their models and closed cloud.
2. **Walls of text in open-source assistants:** Open-source agent harnesses (Hermes, OpenClaw, and coding CLIs) are powerful for hardcore engineers, but they drown humans in scrolling text and logs. You delegate work, lose track of what is happening, cannot steer it because you do not understand it, and spend all day reading.

**The gap:** There is no open-source, design-focused bot platform built around *human understanding, character, and live collaboration* instead of terminal logs.

---

## 2. The HAI Thesis (Human-Agent Interaction)

> **Core goal:** Increase human productivity, comprehension, and collaboration with AI by meeting the human at their level instead of dumping text.

We treat BotOS as a live experiment in **Human-Agent Interaction (HAI)**:

- **Voice-first, not log-first:** Talk naturally with a bot powered by **OpenAI Live 1** (low-latency voice + interruption) backed by a swappable deep-reasoning engine (**Gemini / Neon**, Claude, etc.) that can work directly or dispatch a **swarm of subagents** when parallelism helps.
- **Visual explanations on the fly:** Instead of reciting 500 words or printing logs, the bot draws — generating SVGs, interactive HTML, diagrams, and live build explainers while talking to you so you actually *understand* what it and its swarm are doing.
- **Character & real-life focus:** Bots have personality, expressive avatars (`botos-avatars`), clear roles, and real-life utility (calling you, reminding themselves, collaborating with you) — not just code generation.
- **100% Open Source & Self-Hosted:** Bring your own models, subscriptions, and machine. Zero proprietary cloud lock-in.

---

## 2.5 Flagship Use Case: Voice-Facilitated Design Sprint ("The Sketchbook")

BotOS's visual artifact window is **The Sketchbook**. Our signature open-source use case unites voice HAI and multi-agent intelligence by mapping Jake Knapp's Google Ventures **Design Sprint** directly onto BotOS:

- **Background Swarm = "Together Alone" Team** (isolated personas with different goals, memories, and tools generating anonymous visual maps & sketches).
- **Artifact Window = The Sketchbook / Art Museum** (SVGs, cross-agent Heat Map circles/dot-votes, and live interactive HTML prototypes).
- **`gpt-live-1.1` Voice Bot = The Facilitator** (absorbs the noise, runs a 30-second spoken **Speed Critique** highlighting clusters on the Sketchbook so the human is never overloaded).
- **Human = The Decider** (drops **Supervotes** by voice or tap to pick the target problem and winning solution).

We start faithful to the *Sprint* book, built on composable primitives ([docs/plans/design-sprint-primitives.md](./plans/design-sprint-primitives.md)) so the community can configure and extend it freely.

---

## 3. Product Principles (For Humans & Bot Workers)

Every contributor and autonomous agent working on BotOS must optimize for these rules:

1. **Experiment to find the magic before modularizing.**
   Prove the *felt experience* (voice + reasoning + live visuals) with the thinnest possible slice. Do not build plugin ecosystems, multi-tenant abstractions, or deep modular frameworks before an interaction actually makes a human say *"whoa."*
2. **Comprehension over raw output.**
   More text is usually a failure. If a user has to scroll through logs to figure out what the agent did, the UX failed. Prefer a 10-second spoken summary + a live visual over a wall of text.
3. **Steerability at every moment.**
   Humans must be able to interrupt, redirect, or stop a running task mid-flight without losing context. Never leave the user staring at a silent spinner wondering what is happening.
4. **Design the awkward states first.**
   The happy path is easy. The magic lives in what happens when the reasoning engine is thinking (`THINKING`), halfway done (`PARTIAL`), interrupted (`INTERRUPTED`), or wrong (`ERROR`).
5. **Zero-setup delight.**
   Hermes-style power tools fail casual users because setup asks too much. Keep the path from "open BotOS" to "talking to a bot" as close to one click as possible.
6. **Side-project discipline.**
   Time is scarce. Protect focus ruthlessly: cut features that do not directly test the HAI thesis, and judge progress by live demos and real-user reactions, not line count.

---

## 4. Related Docs

- [Engineering Principles](./PRINCIPLES.md) — architecture, contract-first rules, and Liquid Glass guardrails
- [Discovery Takeaways](./DISCOVERY-TAKEAWAYS.md) — product discovery lessons and `gstack` methods we apply
- [Roadmap, Deadlines & Launch Demos](./ROADMAP.md) — side-project schedule, "good enough" bar, and X launch demos
- [Masterplan](./MASTERPLAN.md) — technical architecture and completed Open Core milestones
- [AGENTS.md](../AGENTS.md) — onboarding rules for bot workers and coding agents
