# Spec: BotOS Open Core (`server/` + `/api/v2` + Pi Runtime)

**Status:** Approved — ready for ticket slicing (`tickets` skill).  
**References:** `docs/PRINCIPLES.md`, `docs/MASTERPLAN.md`, `docs/merge-main/compat-tests.md`, `api/openapi.yaml`.

## 1. Outcome
A user running BotOS on `https://bots.arisylafeta.com` (or any self-hosted machine) gets a 100% open-source, 2-container stack (`postgres` + `botos`) where the Liquid glass web app (`app/`) talks cleanly to `server/` over `/api/v2`, persists threads/memory in Postgres without any CopilotKit Cloud account, and runs bots on Claude, Gemini, OpenAI (API keys or existing subscriptions), OpenRouter, or Ollama natively via Pi.

## 2. Locked Decisions
- **D1 (API v2 scope):** Implement full `/api/v2/organizations/:orgId/*` handlers for Core Workspace modules (`people`, `organizations`, `deployment`, `organization-settings`, `setup-checklist`, `bots`, `conversations` + `route`, `models`, `connections`, `skills`, `memory`, `routines`, `approvals`, `capabilities`, `computers`, `devices`, `deliveries`). Mount clean, typed disabled/empty handlers for enterprise-only modules (SCIM, enterprise audit export/ask, team-bots, reviewer-guidance, what-if) so the UI never 404s.
- **D2 (v1 route transition):** Build `server/src/v2/` cleanly beside existing v1 routes, delegating to the same domain stores/services. Prune unused v1 routes only after `/api/v2` is verified end-to-end.
- **D3 (Pi runtime & harness cleanup):** Build **Pi (`@mariozechner/pi-ai` + `@mariozechner/pi-agent-core`)** into `server/src/runtime/` as BotOS's default AG-UI runtime. Delete the 14 redundant `agent-*` harness directories (`agent-adk`, `agent-ag2`, `agent-agno`, `agent-antigravity`, `agent-bot`, `agent-claude-sdk`, `agent-crewai`, `agent-langgraph`, `agent-langgraph-agui`, `agent-langgraph-ts`, `agent-langroid`, `agent-llamaindex`, `agent-mastra`, `agent-microsoft`, `agent-pydantic-ai`, `agent-strands`). Keep `agent-computer/` and generic external AG-UI URL support in `server/src/copilot.ts`.
- **D4 (v1 Providers & subscriptions):** Pi runtime must support API keys + OAuth subscriptions for Anthropic/Claude, Google Gemini, OpenAI/ChatGPT, plus OpenRouter and Ollama/OpenAI-compatible base URLs in v1.
- **D5 (Single-process server, zero data loss):** Fold `intelligence-lite/` into `server/src/threads/` (reading the existing `intelligence_lite` Postgres schema in place), run DB migrations on startup, and run routine sweeps in-process. Remove standalone `intelligence-lite/`, `worker`, `migrate`, and `agent-harness` containers from the deploy stack (`postgres` + `botos` only).
- **D6 (Branding & upstream hygiene):** Rebrand user-facing titles, docs, CLI, and Docker images to **BotOS** (`BOTOS_*` env vars with `OPENBOT_*` fallbacks). Keep internal workspace package names (`@openbot/shared`, `@openbot/toolkit`) intact for clean `upstream` merges.
- **Not in v1 (Milestone 1):** Gemini Live 1 voice (`server/src/voice/`), Telegram/WhatsApp gateways (`server/src/delivery/`), `pgvector` semantic memory upgrade, Hermes-style setup wizard CLI (Milestone 2), Desktop/Mobile Liquid glass redesign.

## 3. Schema Gate
**0 new tables / 0 new columns** required for Milestone 1.
- `server/src/db/` keeps its existing Drizzle tables and migrations.
- `server/src/threads/` reuses the existing `intelligence_lite` Postgres schema and `001_init.sql` migration idempotently (`CREATE TABLE IF NOT EXISTS`), preserving all live threads/messages on `bots.arisylafeta.com`.

## 4. Contracts
- **HTTP `/api/v2`:** Hono sub-app mounted at `/api/v2/organizations/:organizationId` in `server/src/app.ts`, matching request/response envelopes in `api/openapi.yaml` and returning RFC-9457 `application/problem+json` errors.
- **Embedded Threads & WS (`server/src/threads/`):** Serves the internal REST + Phoenix Channels WebSocket contract consumed by `@copilotkit/runtime/v2` (`CopilotKitIntelligence`) and `/api/intelligence/client` WS proxy inside the same Bun process—zero external CopilotKit Cloud calls.
- **Pi Runtime (`server/src/runtime/pi-agent.ts`):** Implements `@ag-ui/client`'s `AbstractAgent`, translating AG-UI `RunAgentInput` (messages, tools, context) → `pi-agent-core` `Agent` run and mapping Pi lifecycle events (`message_update`, `tool_execution_start`, `tool_execution_end`, `turn_end`) → AG-UI `BaseEvent` stream.
- **Env vars (names only):** `DATABASE_URL`, `BOTOS_PUBLIC_URL` (fallback `OPENBOT_PUBLIC_URL`), `BOTOS_PROVIDER` / `BOT_PROVIDER`, `BOTOS_MODEL` / `BOT_MODEL`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_BASE_URL`. No `COPILOTKIT_LICENSE_TOKEN` or CopilotKit CLI login required.

## 5. Flows & Invariants
1. **Boot flow:** `server` starts → applies Drizzle + `intelligence_lite` migrations idempotently → starts embedded `threads` REST/WS service → starts in-process routine sweeper → binds `:3001` serving `/health`, `/api/auth/*`, `/api/v2/*`, `/api/copilotkit`, `/api/intelligence/client`, and static `app/dist`.
2. **Chat turn flow:** Browser (`app/`) → `POST /api/copilotkit` + WS `/api/intelligence/client` → `server/src/copilot.ts` loads thread history from `server/src/threads/` → resolves bot's configured provider/model → runs `PiAgUiAgent` (in-process) → executes granted tools via existing `HeadlessToolsMiddleware` / MCP / optional `agent-computer` → persists messages & streams AG-UI events back.
3. **Invariants:**
   - Every `/api/v2` route enforces `requireUser` (except public auth/health endpoints) and resolves `:organizationId` (`"default"` maps to the active workspace org).
   - Failed/aborted Pi turns emit `RUN_ERROR` and release the thread lock (`createIntelligenceThreadLock`)—never leaving a thread wedged.
   - CopilotKit CLI calls (`copilotkit-auth` in `server/src/learning/ensure-container.ts`) are never invoked when running on embedded threads.
   - Removing the 14 `agent-*` folders must leave `bun run typecheck`, `bun run lint`, and `server` build green.

## 6. Acceptance Checks
1. **App ↔ Server v2 compatibility:** All 9 failing tests documented in `docs/merge-main/compat-tests.md` pass against `server/src/v2/` (with `organization-address.test.ts` green).
2. **Threads & Zero-Cloud boot:** Real-Postgres integration test boots `server/` with zero `COPILOTKIT_*` or external `INTELLIGENCE_API_URL` env vars and completes a persisted multi-turn chat over WS + REST.
3. **Pi Runtime contract tests:** Unit + live smoke tests verify text streaming, reasoning/thinking blocks, tool-call round-trip, abort/error lock release, and provider resolution across Claude (API key + OAuth), Gemini, OpenAI, and OpenAI-compatible endpoints.
4. **Live deploy smoke on `bots.arisylafeta.com`:** 2-container `compose.yaml` (`postgres` + `botos`) builds from `/root/botos`, passes `/health`, loads the Liquid glass UI with zero `/api/v2` 404s, and completes a live bot reply preserving existing Postgres data.

## 7. Tickets
| ID | Title | Owns | Depends on | Status |
| --- | --- | --- | --- | --- |
| [#1](https://github.com/arisylafeta/botos/issues/1) | T1: Embed thread/WS engine & routines into `server/` | `server/src/threads/*`, `server/src/{index,production-entry,config}.ts`, `server/src/learning/ensure-container.ts`, workspace cleanup | — | In Progress |
| [#2](https://github.com/arisylafeta/botos/issues/2) | T2: Built-in Pi (`pi-ai` + `pi-agent-core`) → AG-UI runtime | `server/src/runtime/*`, `server/src/copilot.ts`, `server/package.json` | — | In Progress |
| [#3](https://github.com/arisylafeta/botos/issues/3) | T3: Delete 14 redundant `agent-*` harness folders | `agent-*` cleanup (keep `agent-computer/`), root `docker-compose.yml` | #2 | Open |
| [#4](https://github.com/arisylafeta/botos/issues/4) | T4: `/api/v2` Core — Boot, Auth, Bots & Conversations | `server/src/v2/{index,org,people,organizations,deployment,settings,setup,bots,conversations,models,connections}.ts`, `server/src/app.ts` | #1 | Open |
| [#5](https://github.com/arisylafeta/botos/issues/5) | T5: `/api/v2` Extensions & Enterprise Stubs | `server/src/v2/{skills,memory,routines,approvals,capabilities,computers,devices,deliveries,enterprise-stubs}.ts`, compat tests | #4 | Open |
| [#6](https://github.com/arisylafeta/botos/issues/6) | T6: BotOS branding pass & 2-container cutover on `bots.arisylafeta.com` | BotOS strings, `BOTOS_*` fallbacks, `/root/bots-deploy/compose.yaml` | #1–#5 | Open |
| [#7](https://github.com/arisylafeta/botos/issues/7) | T7: End-to-End Test Plan, Provider Auth Matrix & Browser QA | Provider auth matrix, real-DB failure/abort tests, independent Browser QA | #1–#6 | Open |
