# SupaBots Agent & Contributor Rules

Read this before modifying code, proposing architecture, or running experiments in this repository.

## 1. Required Reading (In Order)
1. **[docs/MISSION.md](docs/MISSION.md)** — Why SupaBots exists, the HAI (Human-Agent Interaction) thesis, the flagship Voice-Facilitated Design Sprint ("The Sketchbook"), and product principles.
2. **[docs/plans/design-sprint-primitives.md](docs/plans/design-sprint-primitives.md)** — The core Sketchbook & Design Sprint primitives (Together Alone swarm, Art Museum, Heat Map, Voice Facilitator, Human Decider).
3. **[docs/ROADMAP.md](docs/ROADMAP.md)** — Current phase, weekend/weekly deadlines, "good enough" test scenarios, and launch demos.
4. **[docs/DISCOVERY-TAKEAWAYS.md](docs/DISCOVERY-TAKEAWAYS.md)** — Product discovery guardrails, 6-state awkward-state map, and anti-patterns.
5. **[docs/PRINCIPLES.md](docs/PRINCIPLES.md)** — Engineering architecture, contract-first rules, and verification standards.
6. **[DESIGN.md](DESIGN.md)** — Liquid Glass UI contract (mandatory before touching anything in `app/src/`).

## 2. Hard Rules for Bot Workers
- **Serve the current phase first.** Check `docs/ROADMAP.md` before inventing abstractions. During discovery/MVP phases, prefer thin, throwaway experiments (`/lab`) over heavy modular frameworks.
- **Zero closed dependencies.** Never introduce CopilotKit Cloud, closed container images, or proprietary lock-in.
- **Respect the architecture seams:**
  - Agent runtime / LLM providers → `server/src/runtime/` (Pi → AG-UI)
  - Bidirectional real-time voice (OpenAI Live 1, Gemini Live) → `server/src/voice/` (`VoiceProvider`)
  - Messaging gateways → `server/src/delivery/` (`TextTransport`)
  - OpenAPI v2 routes → `server/src/v2/` (matching `api/openapi.yaml`)
- **Design the awkward states.** Any voice or agent-interaction feature must explicitly handle `IDLE`, `LISTENING`, `THINKING`, `PARTIAL`, `INTERRUPTED`, and `ERROR`.
- **Never edit vendored Liquid Glass primitives** in `app/src/components/liquid-glass/`. Customize via CSS tokens, `app/src/liquid.css`, or wrappers in `app/src/components/liquid/`.
- **Verify for real.** Run targeted tests and live smoke checks against the actual stack before reporting done. Never commit secrets or tokens.
- **Architecture, Plan Reviews & PR Approvals:** Route all architecture decisions, `docs/plans/*.md` reviews, and non-trivial PR approvals to the **BotOS Principal Engineer** (Antigravity conversation `0920d77d-27ca-4f08-800c-df062f58fdf9`), governed by `.agents/reviewers/code-review.md`. Do not self-approve or bypass Principal Engineer review with ad-hoc subagents. Flag explicitly when Ari marked a plan or PR as important so the Principal Engineer escalates to independent **Codex (Astra 6.3)** + **Claude (Opus 5.5)** CLI reviews.
- **Deploying live on this VPS:** Use `cd /root/bots-deploy && docker compose up -d --build --force-recreate server` (which builds from `server/Dockerfile`).
