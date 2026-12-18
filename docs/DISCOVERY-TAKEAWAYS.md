# Product Discovery & `gstack` Takeaways

Working notes from our product-strategy reset (Dec 18, 2026) and research into `garrytan/gstack` product discovery skills. Every agent and contributor should apply these when scoping experiments.

---

## 1. Core Strategic Takeaways

1. **Stop polishing the chat sidebar before proving the HAI loop.**
   UI polish feels productive, but BotOS's real differentiator is *not* a prettier text chat — it is **voice + swappable reasoning + live visual collaboration**. Get the interaction loop working first, then iterate on the UI around it.
2. **Start with the simplest voice-to-brain building block.**
   **OpenAI Live 1** (voice front-end) + **Gemini / Neon** (reasoning engine). Subagents are an *optional capability* the brain can invoke when useful, not a mandatory dependency for Experiment 1.
3. **Build for the "Aha!" comparison.**
   People understand a new interaction model fastest when they see a stark before/after: *"scrolling through a wall of agent logs"* vs. *"talking to a bot that draws what its agents are doing and lets you steer mid-sentence."*

---

## 2. `gstack` Methods Adapted for BotOS

We already have `office-hours` and `plan-ceo-review` installed globally in `/root/.agents/skills/`, alongside `prototype`. Here is how we adapt `gstack`'s best techniques for an experimental side project:

### A. `office-hours` Builder Mode First, Zero-Setup Push Second
- **Why:** Heavy startup interrogation kills weird, novel HAI ideas too early.
- **How we use it:** Start every experiment in **Builder Mode** (*"Delight is the currency — what makes someone say 'whoa'? Explore before you optimize; try the weird idea first."*).
- **Guardrail:** Immediately apply Startup Mode's **Zero-Setup Push** (*"What if the user didn't have to configure anything to feel the magic?"*) so we don't accidentally rebuild Hermes's setup friction.

### B. `plan-ceo-review` Scope Reduction + 30-Minute Delight
- **Why:** For a project called "BotOS", the biggest trap is premature infrastructure ("completeness is cheap" invites building an OS before proving one magical interaction).
- **How we use it:** Lock **SCOPE REDUCTION** on backend plumbing and modularity, while keeping **5 adjacent "30-minute delight" opportunities** focused strictly on *felt experience* (voice tone, live avatar reaction, instant visual sketch, smooth interruption).

### C. `/plan-design-review` 6-State Awkward-State Map
In voice + reasoning + visual HAI, the experience succeeds or breaks **outside** the happy path. Before building any new interaction, explicitly design all 6 states:

| State | What is happening | What the human should feel / see |
|---|---|---|
| `IDLE / EMPTY` | First open, before speaking | Clear 1-click entry, zero config wall, inviting character |
| `LISTENING` | Human is talking | Immediate visual/avatar acknowledgment, zero awkward silence |
| `THINKING` | Voice handed off to Gemini/Neon | Natural verbal filler + live visual progress cue (not a dead spinner) |
| `PARTIAL` | Brain/subagents mid-flight | Live incremental visual (diagram/card/SVG) so human can follow along |
| `INTERRUPTED` | Human cuts in to steer | Instant barge-in; voice stops, brain receives the new direction cleanly |
| `ERROR / MISUNDERSTOOD` | Tool failed or bot got it wrong | Honest, brief recovery in plain English; never dump a stack trace |

### D. `/design-shotgun` via Throwaway Prototypes
- Once the voice + reasoning engine works, **do not commit to the first UI layout**.
- Generate **2–3 radically different visual HAI metaphors** as throwaway prototypes (using the `prototype` skill — zero persistence, fast to delete) and compare them side-by-side:
  1. **Live Whiteboard / SVG Canvas:** Bot sketches diagrams and interactive HTML beside its face while talking.
  2. **Director's Stage:** Bot sits front-and-center; subagent cards pop in as live visual tiles you can tap or redirect by voice.
  3. **Explain-As-You-Build Split:** Clean split screen showing the artifact being built on one side and the bot's visual annotations/arrows on the other.

### E. "Watch, Don't Demo" User Testing
- Never validate HAI magic solely with our own prompts.
- Put the unpolished MVP in front of **1–2 real people**, say nothing while they try it, and log the exact moment they get confused or try to do something we didn't expect. That surprise is usually where the real product lives.

---

## 3. Explicit Anti-Patterns (Do Not Do These)

- **No premature plugin/SDK/modular architecture** until at least one HAI demo hits the "good enough" bar.
- **No copying every OpenBot or Hermes feature blindly.** Audit first; ship only what makes human-agent collaboration clearer or more alive.
- **No silent walls of text.** If a new feature outputs raw markdown/logs during a voice session, ask how it can be spoken briefly + shown visually instead.
