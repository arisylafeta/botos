# Background Agents

Background Agents let your SupaBots Bots delegate long-running engineering, research, and operations work to external coding CLIs and remote autonomous agent gateways, then supervise progress, handle approval escalations on the Action Board, and receive structured results back in chat.

## Architecture Overview

```text
  Human / Bot Chat ──▶ Bot Tools (message / check / cancel_background_agent)
                             │
                             ▼
               Background Agents Runtime (Postgres-backed)
                 • Durable sessions, runs, messages, work queue
                 • Per-agent budgets, loop breakers & bot grants
                 • Encrypted Vault credentials & dual-factor callbacks
                             │
         ┌───────────────────┼───────────────────┐
         ▼                   ▼                   ▼
   Local Host CLIs     Desktop / Sandbox     Remote Gateways
   (Personal / opt-in)  (Isolated bridge)     (HTTPS / WSS)
   • ACP stdio          • desktop_acp         • Hermes (:8642)
   • Claude Native      • Container ACP       • OpenClaw (WS :18789)
   • Codex App-Server                         • A2A JSON-RPC
   • Pi RPC                                   • ACP Remote
   • CLI JSONL                                • HTTP Async
         │                   │                   │
         └───────────┬───────┴───────────────────┘
                     ▼
        MCP Callback Server / HTTP Push Hooks / Webhooks
          → Live SSE stream to Mission Control & Action Board
```

1. **Bot Supervision Tools:** Granted Bots receive three built-in tools: `message_background_agent` (start, resume, fork, steer, or answer a session), `check_background_agent` (inspect status, timeline, and diff stats), and `cancel_background_agent`.
2. **Durable State:** Sessions, runs, timeline messages, cost telemetry, and work queue dispatches persist in PostgreSQL, surviving server restarts and supporting resumable watch cursors where the upstream protocol supports them.
3. **Mission Control & Action Board:** `/background-agents` provides live SSE supervision, agent registry browsing, local CLI auto-detection, and Bot grant management. Permission prompts, questions, and budget limits surface as Action Cards on `/board` when human input is needed.

## Supported Protocols & Drivers

SupaBots ships 11 drivers covering local CLIs, desktop/sandbox bridges, and remote gateways:

| Protocol / Agent | Driver ID | Locality | Highlights |
| --- | --- | --- | --- |
| **Agent Client Protocol (ACP)** | `acp_stdio`, `desktop_acp`, `acp_remote` | Local, Desktop, Sandbox, Remote | Native Day-1 driver for Google Antigravity (`agy acp`), Gemini CLI (`gemini --acp`), OpenCode (`opencode acp`), Goose (`goose acp`), Cursor CLI (`agent acp`), Factory Droid (`droid exec --output-format acp`), plus `npx` adapters and upstream ACP Registry imports. |
| **Claude Code Native** | `claude_native` | Local | Stream-JSON runner with zero-mutation HTTP push hooks (`/api/background-agents/hooks/*`), exact USD cost telemetry, and session resume/fork. |
| **OpenAI Codex App-Server** | `codex_app_server` | Local | Native `codex app-server` protocol with mid-turn `turn/steer`, interactive approvals, structured diffs, and worktrees. |
| **External Pi RPC** | `pi_rpc` | Local | Native LF-JSONL RPC with mid-turn steering, DAG session branching, and exact cost telemetry. |
| **Hermes Agent Gateway** | `hermes_gateway` | Remote (or local `hermes acp`) | Connects to Hermes Gateway (`:8642` + `/p/<profile>`) using durable `/v1/runs`, SSE `Last-Event-ID` resume, and YAML MCP callback snippets. |
| **OpenClaw Gateway** | `openclaw_gateway` | Remote (or local `openclaw acp`) | Connects over WebSocket V3 (`ws://:18789`) with Ed25519 device pairing (`openclaw devices approve`), HTTP `/v1/responses` or `/hooks/agent` fallbacks, and `streamable-http` MCP callback config. |
| **Agent2Agent (A2A)** | `a2a_http` | Remote | Discovers `/.well-known/agent-card.json` (same-origin enforced), supports JSON-RPC + SSE streaming and signed push notifications. |
| **Generic CLI JSONL** | `cli_jsonl` | Local | Wraps any CLI that emits line-delimited JSON using declarative JSON-path extraction (`local.spawn.jsonl`). |
| **Generic HTTP Async** | `http_async` | Remote | Connects any asynchronous REST/webhook agent via declarative `remote.endpoints` templates (`POST`/`PUT`/`PATCH`/`DELETE`), polling or SSE/NDJSON streams. |
| **MCP Callback Server** | `/api/background-agents/mcp/*` | Callback | Exposes session- and connection-scoped Streamable HTTP MCP tools so remote and local background agents can report progress, ask questions, or proactively notify a Bot. |

## Quickstart & Configuration

### Environment Variables

| Variable | Default (`personal`) | Default (`team`) | Purpose |
| --- | --- | --- | --- |
| `SUPABOTS_BACKGROUND_AGENTS_ENABLED` | `true` | `false` | Mounts `/api/background-agents/*` routes, Bot delegation tools, and Mission Control UI. |
| `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS` | `true` | `false` | Allows host CLI detection (`GET/POST /detect-local`) and spawning `local_host` subprocesses on the API server host. |
| `SUPABOTS_PUBLIC_URL` | — | Required for remote callbacks | Public `https://` origin embedded in MCP callback snippets and webhook URLs sent to remote gateways. |
| `AGENT_ENDPOINT_ALLOWED_HOSTS` | unset (none) | unset (none) | Comma-separated exact private/LAN `host` or `host:port` entries allowed for self-hosted remote agents (e.g., Hermes or OpenClaw on a tailnet or internal network). |

> **Fresh clone note:** `.env.example` leaves `SUPABOTS_EDITION` unset (which defaults to `team` edition), where `SUPABOTS_BACKGROUND_AGENTS_ENABLED` defaults to `false`. To try Background Agents immediately on a fresh clone, either switch to Personal edition (`bash scripts/use-personal-edition.sh`) or uncomment `SUPABOTS_BACKGROUND_AGENTS_ENABLED=true` (and `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true` if running locally) in `.env`.

### Connecting Local CLIs (Personal Edition)

1. Run SupaBots with `SUPABOTS_EDITION=personal` (or `SUPABOTS_BACKGROUND_AGENTS_ENABLED=true` + `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true`).
2. Open `/background-agents` and click **Scan local CLIs** (or choose an agent from the **Registry** tab).
3. Authenticate the CLI in your terminal if prompted (for example `claude`, `codex login`, `agy login`, or an API key), configure allowed workspace directories, and grant the Background Agent to one or more Bots.

### Connecting Remote Gateways (Team or Personal Edition)

- **Hermes Agent:** Point SupaBots at your Hermes Gateway URL (default `:8642`), optional profile (`/p/<profile>`), and `API_SERVER_KEY`. Paste the generated MCP YAML snippet into `~/.hermes/config.yaml` (or `~/.hermes/profiles/<profile>/config.yaml`) so Hermes can call back into SupaBots.
- **OpenClaw:** Point SupaBots at `wss://<host>:18789` (or `ws://127.0.0.1:18789` locally with `AGENT_ENDPOINT_ALLOWED_HOSTS`), approve the Ed25519 pairing request via `openclaw devices approve`, and add the generated `streamable-http` MCP server block in OpenClaw.
- **A2A / HTTP Async:** Provide the agent's HTTPS endpoint URL, authentication token, and (for `http_async`) endpoint templates or a custom 1-file manifest.

## Security Model

Background Agents enforces defense-in-depth across every transport and deployment edition:

- **Personal vs. Hosted Team Isolation:** Hosted `team` deployments disable `local_host` subprocess execution by default (`SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=false`) so authenticated users cannot spawn arbitrary host commands on shared API servers. Use remote HTTPS/WSS gateways, Desktop bridge (`desktop_acp`), or isolated container sandboxes in multi-user environments.
- **Consumer OAuth ToS Boundaries:** Personal subscription OAuth modes (`consumer_oauth`) are strictly limited to private single-owner personal deployments and private Bots. Team/shared deployments require API keys or enterprise cloud credentials (Bedrock, Vertex AI, Foundry, etc.).
- **SSRF & DNS Pinning:** All remote HTTP and WebSocket connections go through SupaBots' SSRF-hardened dialer, which blocks cloud metadata and private/loopback IP ranges by default, pins resolved IPs, blocks credential-leaking cross-origin redirects, and enforces same-origin A2A Agent Card RPC endpoints. Explicitly allowlisted private hosts use `AGENT_ENDPOINT_ALLOWED_HOSTS`.
- **Subprocess Environment Hygiene:** Local CLI subprocesses never inherit `process.env`. Only safe baseline OS variables plus manifest/user allowlisted non-secret keys are passed. Server secrets (`DATABASE_URL`, `KEY_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, `REDIS_URL`, `STRIPE_*`, `SUPABOTS_*`, `*_SECRET`, `*_PASSWORD`, `*_PRIVATE_KEY`, etc.) are hard-blocked at both Zod schema validation and runtime `env-guard` layers.
- **Workspace Confinement & Git Worktrees:** Every local run resolves workspace paths via `realpathSync` against explicit `allowedWorkspaces` (failing closed on `..` traversal, prefix collisions, or symlink escapes) and isolates code edits inside per-session Git worktrees by default.
- **Permission Modes:** Supports `worktree_auto` (safe read-only & in-worktree edits auto-approved; sensitive paths and risky commands escalate), `ask_always`, `read_only`, and `full_auto_sandbox` (restricted strictly to container `sandbox` locality).
- **Vault Encryption & Dual-Factor Callbacks:** Outbound API tokens, webhook secrets, and device keys are encrypted at rest with `KEY_ENCRYPTION_KEY`. Active runs mint short-lived ephemeral bearer tokens paired with run assertions, and callback auth checks active owner status and sliding rate limits.

## Adding a New Background Agent (1-File Contributor DX)

You can contribute a new built-in Background Agent by adding a single manifest at `shared/background-agents/registry/<slug>/agent.json` and running `bun run scripts/build-background-agents-registry.ts`.

See [`shared/background-agents/README.md`](../shared/background-agents/README.md) for the complete manifest guide, schema rules, examples, and upstream ACP Registry import instructions.
