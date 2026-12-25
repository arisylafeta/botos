# SupaBots

A self-hosted, open-source workspace for running AI agents ("Bots") with your team. It ships a
modern web UI, an Action Board for multi-agent supervision, a built-in multi-provider Pi agent
runtime, and a simple deploy of two containers: `postgres` and `supabots`.

Everything it needs builds from this repository. It does not need a CopilotKit Cloud account,
licence token, or closed image.

## What you get

- **Web app** (`app/`). Chat, Action Board, Bots, Bot Todos & Goals, routines, skills, connections
  (Composio, Treg, Monid, custom MCP), shared standing memory, approvals, and admin screens — served
  by the same process as the API.
- **One server process** (`server/`, Bun + Hono). It runs the HTTP API (`/api/v2`), auth, the
  embedded thread and WebSocket engine (`server/src/threads/`), database migrations at startup, and
  routine sweeps in-process.
- **Built-in Pi runtime** (`server/src/runtime/`). Bots run on
  [`pi-ai`](https://github.com/badlogic/pi-mono) bridged to AG-UI, with these providers:
  - Anthropic / Claude: API key or Claude subscription token
  - Google Gemini: API key or OAuth
  - OpenAI / ChatGPT: API key or ChatGPT subscription token
  - OpenRouter
  - Ollama and other OpenAI-compatible endpoints
- **Postgres 17 with pgvector** for everything that persists: users, Bots, threads, messages,
  memory and routines.
- **Optional extras:** [Background Agents](docs/background-agents.md) (supervise local coding CLIs
  like Claude Code, Codex, Antigravity, Pi, OpenCode, Gemini CLI, Goose, or remote Hermes/OpenClaw/A2A
  gateways), an `agent-computer` sandbox (a browser and shell for Bots), external AG-UI agents by URL,
  and the desktop (Tauri), mobile (Expo) and browser-extension clients.

## Quick start

Requirements: Docker with Compose, and a key or subscription token for one model provider.

```sh
git clone https://github.com/arisylafeta/supabots.git
cd supabots
cp .env.example .env
```

Edit `.env` and set one provider:

```sh
SUPABOTS_PROVIDER=anthropic          # anthropic | google | openai | openrouter | ollama
ANTHROPIC_API_KEY=...             # or CLAUDE_CODE_OAUTH_TOKEN, GOOGLE_API_KEY,
                                  #    OPENAI_API_KEY, OPENROUTER_API_KEY, OLLAMA_BASE_URL
# SUPABOTS_MODEL=...                 # optional; each provider has a default
```

Generate a real encryption key instead of the example one:

```sh
sed -i "s|^KEY_ENCRYPTION_KEY=.*|KEY_ENCRYPTION_KEY=$(openssl rand -base64 32)|" .env
```

Start the stack:

```sh
docker compose up -d --build      # builds supabots:latest and starts postgres + supabots
```

Open <http://localhost:3010>. The API is also on <http://localhost:3001>, and `/health` reports
readiness.

`.env.example` turns on `SUPABOTS_SINGLE_USER=true`, so you are signed in as the only
administrator with no login. Configure Google, Microsoft or Okta sign-in
([docs/configuration.md](docs/configuration.md)) and set `SUPABOTS_PUBLIC_URL` before anyone else can
reach the server. SupaBots refuses to start in single-user mode on a public address.

Optional services are Compose profiles:

```sh
docker compose --profile computer up -d   # adds the agent-computer sandbox
```

## Configuration

Settings come from environment variables. The common ones:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string |
| `KEY_ENCRYPTION_KEY` | Encrypts stored credentials (`openssl rand -base64 32`) |
| `SUPABOTS_PUBLIC_URL` | The public `https://` address of this server |
| `SUPABOTS_PROVIDER`, `SUPABOTS_MODEL` | Default provider and model for Bots |
| `SUPABOTS_PORT` | Port the server listens on (default `3001`) |
| `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` | Claude by API key or subscription |
| `GOOGLE_API_KEY` | Gemini |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | OpenAI, or any OpenAI-compatible endpoint |
| `OPENROUTER_API_KEY` | OpenRouter |
| `OLLAMA_BASE_URL` | Local Ollama (default `http://127.0.0.1:11434/v1`) |
| `SUPABOTS_BACKGROUND_AGENTS_ENABLED` | Enable Background Agents (`true` in `personal`, `false` in `team`) |
| `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS` | Allow local host CLI detection/spawning (`true` in `personal`, `false` in `team`) |

The generic names still work: `BOT_PROVIDER`, `BOT_MODEL` and
`PORT`/`SERVER_PORT`. If both are set, the `SUPABOTS_*` name wins. The full reference is
[docs/configuration.md](docs/configuration.md) and [`.env.example`](.env.example).

## Building the image

```sh
docker build -f server/Dockerfile -t supabots:latest .
```

The image contains the built web app, the Bun server, the embedded thread engine and the
migrations. When it starts it migrates the database, then serves the UI and API on port 3001. Point
`DATABASE_URL` at any Postgres 17 with the `vector` extension available.

## Development

Requirements: [Bun](https://bun.sh) 1.4+ and Docker.

```sh
bun install
docker compose up -d postgres
bun run dev                       # app on :3010 with hot reload, server on :3001
```

Checks:

```sh
bun run typecheck
bun run lint
bun test
```

## Repository layout

```text
app/             Web app (React, Vite)
server/          API, auth, runtime, threads, routines: the supabots process
  src/v2/          /api/v2 routes (contract: api/openapi.yaml)
  src/runtime/     Pi multi-provider runtime → AG-UI
  src/threads/     Embedded thread / WebSocket engine
shared/          Code shared by app and server (@openbot/shared)
toolkit/         Tool helpers (@openbot/toolkit)
api/             OpenAPI contract
agent-computer/  Optional sandbox for Bots (browser + shell)
desktop/ mobile/ extension/   Other clients
docs/            Design docs, plans and principles
```

The internal package names (`@openbot/shared`, `@openbot/toolkit`) are kept as they are so that
changes from upstream still merge cleanly.

## Documentation

- [docs/PRINCIPLES.md](docs/PRINCIPLES.md): engineering rules
- [docs/MASTERPLAN.md](docs/MASTERPLAN.md): roadmap
- [docs/configuration.md](docs/configuration.md): every setting
- [docs/deployment.md](docs/deployment.md): sizing and production notes
- [docs/architecture.md](docs/architecture.md): how the pieces fit
- [docs/background-agents.md](docs/background-agents.md): Background Agents architecture, protocols, security & setup
- [shared/background-agents/README.md](shared/background-agents/README.md): add a Background Agent in 1 file

## License and attribution

MIT. See [LICENSE](LICENSE).

SupaBots is a fork of [OpenBot](https://github.com/CopilotKit/OpenBot) by
[CopilotKit](https://github.com/CopilotKit), and it is built on
[AG-UI](https://github.com/ag-ui-protocol/ag-ui) and
[Pi](https://github.com/badlogic/pi-mono). The original copyright notice is kept in `LICENSE`.
