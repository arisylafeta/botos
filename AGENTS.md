# BotOS Agent & Contributor Rules

Read this before modifying code, proposing architecture, or running experiments in this repository.

## 1. Required Reading (In Order)
1. **[docs/MISSION.md](docs/MISSION.md)** — Why BotOS exists, the HAI (Human-Agent Interaction) thesis, and product principles.
2. **[docs/ROADMAP.md](docs/ROADMAP.md)** — Current phase, weekend/weekly deadlines, "good enough" test scenarios, and launch demos.
3. **[docs/DISCOVERY-TAKEAWAYS.md](docs/DISCOVERY-TAKEAWAYS.md)** — Product discovery guardrails, 6-state awkward-state map, and anti-patterns.
4. **[docs/PRINCIPLES.md](docs/PRINCIPLES.md)** — Engineering architecture, contract-first rules, and verification standards.
5. **[DESIGN.md](DESIGN.md)** — Liquid Glass UI contract (mandatory before touching anything in `app/src/`).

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
- **Deploying live on this VPS:** Use `cd /root/bots-deploy && docker compose up -d --build --force-recreate server` (which builds from `server/Dockerfile`).
