# BotOS Engineering Principles

Every implementation PR, spec, and independent code review (`review` skill) is checked against these principles.

## 1. Zero Closed Dependencies
- BotOS must boot, authenticate, chat, run tools, and persist memory with **zero proprietary cloud services** (no CopilotKit Cloud account, no `api.intelligence.copilotkit.ai`, no closed `ghcr.io/copilotkit/*` binary images).
- Every required runtime component builds from source inside this repository.

## 2. Contract-First, Downward Dependencies
Dependencies flow strictly downward:

```text
Clients (app/, desktop/, mobile/, extension/)
  -> HTTP / WS Transport (server/src/v2/, server/src/threads/)
    -> Domain Services (server/src/<domain>/)
      -> Storage & External Adapters (server/src/db/, server/src/runtime/, server/src/voice/, server/src/delivery/)
```

- **OpenAPI is the source of truth:** `api/openapi.yaml` defines `/api/v2/organizations/{organizationId}/...`. Never hack frontend shims into `app/src/lib/api/` to work around server mismatches—implement the contract in `server/src/v2/`.
- **Thin routes, real domain modules:** Route handlers validate input, enforce auth/org scope, call domain stores/services, and map DTOs. No raw SQL or business rules inside route handlers.
- **One home per concept:** Never create a second table, store, or config source for an existing domain fact.

## 3. Unified Single-Process Server
- The BotOS backend runs as **one Bun process** (`server/`): HTTP API + static UI + embedded thread/WS engine (`server/src/threads/`) + startup DB migrations + scheduled routine sweeps.
- Keep the default deployment to **2 containers** (`postgres` with `pgvector` + `botos`). Optional sandboxes (`agent-computer`) or external AG-UI URLs stay opt-in.

## 4. One Native Multi-Provider Runtime (Pi → AG-UI)
- **Pi (`@mariozechner/pi-ai` + `@mariozechner/pi-agent-core`)** is the built-in default agent runtime in `server/src/runtime/`, bridged to `@ag-ui/client`'s `AbstractAgent`.
- Do not add per-provider Docker containers or framework-specific harness directories. New LLM providers or OAuth subscription flows belong behind `server/src/runtime/`.
- Bidirectional real-time audio (e.g., Gemini Live 1) belongs in `server/src/voice/` behind `VoiceProvider`, never mixed into the text/tool agent loop.
- Messaging gateways (Slack, Teams, SMS, and later Telegram/WhatsApp) belong in `server/src/delivery/` behind `TextTransport`.

## 5. Upstream-Merge Hygiene
- Rebrand user-facing surfaces (UI titles, docs, CLI, Docker images, `BOTOS_*` env vars with `OPENBOT_*` fallbacks) to **BotOS**.
- Keep internal workspace package names (`@openbot/shared`, `@openbot/toolkit`) intact while `upstream` (`CopilotKit/OpenBot`) merges remain useful so `app/`, `api/`, `desktop/`, and `mobile/` merge cleanly.
- Because upstream deleted `server/`, keep all BotOS backend architecture cleanly inside `server/src/`.

## 6. No Speculative Machinery & Real Verification
- Reject unnecessary abstractions, polling loops, or extra state machines. Build what the spec locks—nothing more.
- Every behavior change ships with real verification (contract tests, real-DB integration tests, or live smoke checks against the running stack).
- If the same agent mistake happens twice, fix it structurally via the `correct` skill (architecture → types → lint → test → docs).
