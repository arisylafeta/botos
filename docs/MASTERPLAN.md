# BotOS Masterplan

**Vision:** BotOS is a 100% open-source, self-hosted multi-agent workspace with a Liquid glass UI, supporting any LLM provider (API keys and existing subscriptions) out of the box and deploying in one command on any laptop or VPS—zero cloud lock-in.

> **Optional Fun Ideas (North Star / Delight):**
> - **Self-Styling Animated Bot Avatars (`botos-avatars`):** Standalone open-source React package (inspired by `bloub-react`) replacing static blobs with expressive, edgy morphing SVG bot characters — hair, glasses, headphones, visors, reactive expressions (`idle`, `thinking`, `working`, `speaking`, `error`) — and letting bots **style themselves** (pick their own look/accessories based on their role/personality!).

---

## Target Architecture

```text
Web (app/ Liquid UI)  |  Desktop (Tauri v2)  |  Mobile (Expo 55)  |  Extension
                              │
        /api/v2/organizations/:orgId/*  +  Better Auth  +  WS Gateway
                              ▼
             ┌────────────────────────────────────┐
             │       BotOS Server (Bun/Hono)      │
             │  • v2/        OpenAPI v2 router    │
             │  • runtime/   Pi (pi-ai) → AG-UI   │
             │  • threads/   Embedded WS + memory │
             │  • voice/     VoiceProvider seam   │
             │  • delivery/  Messaging transports │
             │  • domain/    Auth, bots, routines │
             └─────────────────┬──────────────────┘
                               ▼
                    Postgres 17 (pgvector)
         (+ optional agent-computer sandbox container)
```

---

## Milestone 1: 100% Open Core (`docs/plans/botos-open-core.md`)
**Goal:** Replace every closed/CopilotKit-cloud dependency and make the merged `main` branch (`app/` Liquid UI + open-source `server/`) work cleanly end-to-end on `https://bots.arisylafeta.com`.

1. **Unified single-process `server/`:** Fold `intelligence-lite/` into `server/src/threads/` (preserving the existing `intelligence_lite` Postgres schema for zero-loss migration), run migrations on boot, and run routine sweeps in-process. Remove standalone `intelligence-lite/` and `worker/` containers.
2. **Built-in Pi runtime (`server/src/runtime/`):** Integrate `@mariozechner/pi-ai` + `@mariozechner/pi-agent-core` behind an AG-UI `AbstractAgent` adapter supporting API keys + OAuth subscriptions for Anthropic/Claude, Google Gemini, OpenAI/ChatGPT, plus OpenRouter and Ollama. Delete the 14 redundant `agent-*` harness directories (keep `agent-computer/`).
3. **Open-source `/api/v2` router (`server/src/v2/`):** Implement Core Workspace `/api/v2/organizations/:orgId/*` routes matching `api/openapi.yaml` (auth/people, deployment/settings, setup-checklist, bots, conversations/routing, models/connections, skills, memory, routines, approvals/capabilities, computers) + clean typed stubs for enterprise-only modules. Turn the 9 compatibility tests in `docs/merge-main/compat-tests.md` green.
4. **Live cutover on `bots.arisylafeta.com`:** Deploy the 2-container stack (`postgres` + `botos`) from `/root/botos`, verified against real Postgres and live Claude/Gemini turns.

---

## Milestone 2: Hermes-Style Deploy Anywhere & Declarative `infra/`
**Goal:** Anyone can install and run BotOS on a Linux VPS, macOS, or homelab in under 2 minutes, with the entire deployment + domain setup self-contained in-repo.

1. **Declarative `infra/` folder:**
   - `infra/compose.yaml` — clean 2-container production stack (`postgres` + `botos`, plus optional `caddy` and `agent-computer` profiles).
   - `infra/Caddyfile` — declarative automatic HTTPS + WebSocket proxy driven by `SUPABOTS_DOMAIN`.
   - `infra/terraform/` (OpenTofu/Terraform) — optional declarative VPS + DNS provisioning (e.g., Hetzner + Cloudflare/DNS records) so domains and servers are reproducible from code.
2. **Interactive `botos` CLI / Setup Wizard:** Guided provider setup (Claude, Gemini, OpenAI, OpenRouter, Ollama), automatic secret generation, optional Caddy HTTPS, optional `agent-computer` sandbox.
3. **Published BotOS images:** Zero references to `ghcr.io/copilotkit/*` or `downloads.copilotkit.ai`.
4. **Self-hosted Desktop & Mobile builds:** Point Tauri (`desktop/`) and Expo (`mobile/`) directly at any self-hosted BotOS URL (starting with `https://bots.arisylafeta.com`) with no `open.bot` cloud relay.

---

## Milestone 3: High-Leverage Extras (Parked Until M1 + M2 Ship)
1. **Gemini Live 1 Voice (`server/src/voice/`):** Add a `GeminiLiveVoiceProvider` using Google's Live API behind the existing `VoiceProvider` seam.
2. **Messaging Gateways (`server/src/delivery/`):** Add Telegram and WhatsApp adapters alongside existing Slack/Teams/SMS transports.
3. **Semantic Memory & Self-Improving Skills:** Upgrade `server/src/threads/` memory recall from word-match to `pgvector` embeddings; add Hermes-style local skill learning without CopilotKit Cloud.
4. **Desktop & Mobile Liquid Glass Polish:** Bring the Liquid glass design system to Tauri setup screens and Expo mobile views.
