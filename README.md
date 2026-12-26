# SupaBots

A self-hosted, open-source workspace for running AI agents ("Bots") with your team. It ships a
modern Liquid Glass web UI, an Action Board for multi-agent supervision, a built-in multi-provider
Pi agent runtime, and a simple deploy of two containers: `postgres` and `supabots`.

Everything it needs builds from this repository — zero proprietary cloud accounts, zero license
tokens, and zero closed images.

## What you get

- **Web app** (`app/`). Chat, Action Board, Bots, Bot Todos & Goals, routines, skills, connections
  (custom MCP and opt-in connectors), shared standing memory, approvals, and admin screens — served
  by the same process as the API.
- **One server process** (`server/`, Bun + Hono). Runs the HTTP API, auth, the embedded thread and
  WebSocket engine (`server/src/threads/`), database migrations at startup, and routine sweeps
  in-process.
- **Built-in Pi runtime** (`server/src/runtime/`). Bots run on
  [`pi-ai`](https://github.com/badlogic/pi-mono) + `@mariozechner/pi-agent-core`, supporting:
  - Anthropic / Claude: API key or Claude subscription token
  - Google Gemini: API key or OAuth
  - OpenAI / ChatGPT: API key or ChatGPT subscription token
  - OpenRouter
  - Ollama and other OpenAI-compatible endpoints
- **Postgres 17 with pgvector** for durable persistence: users, Bots, threads, messages, memory,
  audit logs, and routines.
- **Optional extras:** [Background Agents](docs/background-agents.md) (supervise local coding CLIs
  like Claude Code, Codex, Antigravity, Pi, OpenCode, Gemini CLI, Goose, or remote Hermes/OpenClaw/A2A
  gateways), an `agent-computer` sandbox (a browser and shell for Bots), external AG-UI agents by URL,
  and desktop (Tauri), mobile (Expo), and browser-extension clients.

## Quick start (Docker Compose)

Requirements: Docker with Compose, and a key or subscription token for one model provider.

```sh
git clone https://github.com/arisylafeta/supabots.git
cd supabots
cp .env.example .env
```

Edit `.env` (a concise quickstart with `<= 15` variables) and configure one provider:

```sh
SUPABOTS_PROVIDER=anthropic          # openai | anthropic | google | openrouter | ollama
ANTHROPIC_API_KEY=...                # or OPENAI_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, OLLAMA_BASE_URL
# SUPABOTS_MODEL=...                 # optional; each provider has a default
```

Generate a real encryption key instead of the local example value:

```sh
sed -i "s|^KEY_ENCRYPTION_KEY=.*|KEY_ENCRYPTION_KEY=$(openssl rand -base64 32)|" .env
```

Start the stack:

```sh
docker compose up -d --build         # builds supabots:latest and starts postgres + supabots
```

Open <http://localhost:3010>. The API is also on <http://localhost:3001>, and `/health` reports
readiness.

`.env.example` enables `SUPABOTS_SINGLE_USER=true` for loopback-only local use (no login required).
Before exposing SupaBots on a public URL, configure Google, Microsoft, or Okta sign-in (see
[`.env.production.example`](.env.production.example) and [docs/configuration.md](docs/configuration.md))
and set `SUPABOTS_PUBLIC_URL`. SupaBots refuses to start in single-user mode on a public address.

Optional services are Compose profiles:

```sh
docker compose --profile computer up -d   # adds the agent-computer sandbox
```

## Local Development & 1-File Contributing

Requirements: [Bun](https://bun.sh) 1.4+ (and Docker only when running Postgres locally).

Run offline Tier-1 unit, guardrail, and characterization tests with **zero `.env` vars and zero network**:

```sh
bun install --frozen-lockfile
bun run test:offline
```

Start the local dev server:

```sh
cp .env.example .env
docker compose up -d postgres
bun run dev                          # app on :3010 with hot reload, server on :3001
```

Scaffold a new 1-file Tool, Background Agent, Action Card, Provider, Skill, or Route in `< 2s`:

```sh
bun run scaffold tool board/list_open_decisions
bun run sync:registries --check
bun run scorecard:check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the 15-minute contributor quickstart, placement decision
matrix, and architectural scorecard rules.

## Configuration

Common local variables live in [`.env.example`](.env.example). Production, SSO/OAuth, voice, image,
and enterprise knobs live in [`.env.production.example`](.env.production.example) and
[docs/configuration.md](docs/configuration.md).

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string |
| `KEY_ENCRYPTION_KEY` | Encrypts stored credentials (`openssl rand -base64 32`) |
| `SUPABOTS_PUBLIC_URL` | Public `https://` address of this server |
| `SUPABOTS_PROVIDER`, `SUPABOTS_MODEL` | Default provider and model for Bots |
| `PORT` / `SERVER_PORT` | Port the server listens on (default `3001`) |
| `OPENAI_API_KEY` | OpenAI (or OpenAI-compatible gateway) |
| `ANTHROPIC_API_KEY` | Anthropic Claude |
| `GEMINI_API_KEY` | Google Gemini |
| `OPENROUTER_API_KEY` | OpenRouter |
| `OLLAMA_BASE_URL` | Local Ollama (`http://127.0.0.1:11434/v1`) |

## Building the image

```sh
docker build -f server/Dockerfile -t supabots:latest .
```

The image contains the built web app, the Bun server, the embedded thread engine, and migrations.
When it starts, it migrates the database and serves the UI and API on port `3001`.

## Repository layout

```text
app/             Web app (React, Vite, Liquid Glass UI)
server/          API, auth, Pi runtime, threads, routines (Bun + Hono)
shared/          Layer-0 shared schemas & registries (@openbot/shared)
toolkit/         Layer-0 tool & provider contracts (@openbot/toolkit)
cli/             SupaBots CLI (botos npm package)
packages/avatars Expressive SVG Bot avatars (supabots-avatars)
scripts/         Registry compiler (sync-registries), scaffold, OSS scorecard
templates/       1-file extension starter templates
infra/           Declarative single-host Compose, Caddyfile & Terraform
agent-computer/  Optional sandbox for Bots (browser + shell)
supervisor/      Optional per-Bot container supervisor
docs/            Architecture, configuration, onboarding & guides
```

## Documentation

- [CONTRIBUTING.md](CONTRIBUTING.md): 15-minute contributor quickstart & 1-file playbooks
- [docs/PRINCIPLES.md](docs/PRINCIPLES.md): engineering rules
- [docs/MASTERPLAN.md](docs/MASTERPLAN.md): roadmap
- [docs/configuration.md](docs/configuration.md): full settings reference
- [docs/deployment.md](docs/deployment.md): sizing and production deployment
- [docs/architecture.md](docs/architecture.md): system architecture
- [docs/background-agents.md](docs/background-agents.md): Background Agents architecture & security
- [docs/ONBOARDING.md](docs/ONBOARDING.md): AI provider onboarding (chat, voice, image)

## License and attribution

MIT. See [LICENSE](LICENSE).

SupaBots is a fork of [OpenBot](https://github.com/CopilotKit/OpenBot) by
[CopilotKit](https://github.com/CopilotKit), and is built on
[AG-UI](https://github.com/ag-ui-protocol/ag-ui) and
[Pi](https://github.com/badlogic/pi-mono). The original copyright notice is kept in `LICENSE`.
