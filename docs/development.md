# Development

For the 15-minute contributor quickstart, 1-file extension playbooks, and placement decision table,
start with [CONTRIBUTING.md](../CONTRIBUTING.md).

## Setup

Requirements: [Bun](https://bun.sh) 1.4+ and Docker (only when running Postgres locally).

```sh
bun install --frozen-lockfile
bun run test:offline
```

To run the full local web app and API server against Postgres:

```sh
cp .env.example .env
docker compose up -d postgres
bun run dev
```

Edit `.env` to set one LLM provider key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`,
`OPENROUTER_API_KEY`, or `OLLAMA_BASE_URL`). SupaBots runs its embedded Pi runtime, thread/WebSocket
engine, database migrations, and routine sweeps inside the single Bun server process — zero external
cloud accounts or licenses are required.

Full production, OAuth/SSO, voice, image, and broker variables are documented in
[`.env.production.example`](../.env.production.example) and [configuration.md](configuration.md).

## Windows (WSL 2)

On Windows, run the repository inside WSL 2 with Ubuntu:

1. Install WSL 2 and Ubuntu (`wsl --install` in an administrator PowerShell).
2. Install base tools and Bun inside Ubuntu:
   ```sh
   sudo apt-get update
   sudo apt-get install -y ca-certificates curl git lsof openssl unzip
   curl -fsSL https://bun.sh/install | bash
   ```
3. Install Docker Engine with the Compose plugin and add your user to the `docker` group.
4. Clone SupaBots into your Ubuntu home directory and run `bun install --frozen-lockfile`.
5. Open <http://127.0.0.1:3010> from your Windows browser.

## Running services

| Service | Default port | Purpose |
| --- | --- | --- |
| `app` | `3010` | Vite dev server (Liquid Glass web UI) |
| `server` | `3001` | Bun + Hono API, Pi runtime, embedded threads & routine sweeps |
| `agent-computer` | `4100` | Optional Bot browser & shell sandbox |
| `supervisor` | `4500` | Optional per-Bot container supervisor |
| `postgres` | `5432` | PostgreSQL 17 with `pgvector` |

Use `bash scripts/start.sh` to start the full local Compose + host stack, and `bash scripts/stop.sh`
(or `--keep-computers`) to stop it cleanly.

## Scaffolding & Static Registries

```sh
bun run scaffold tool board/list_open_decisions
bun run scaffold agent code-reviewer
bun run scaffold card merge_request
bun run scaffold provider my-provider
bun run scaffold skill ops/release-checklist
bun run scaffold route action-board
```

Keep compiled static barrels in sync after adding or editing manifests:

```sh
bun run sync:registries
bun run sync:registries --check
```

## Migrations

The server applies pending Drizzle migrations automatically at startup under a Postgres advisory
lock (`server/src/db/apply-migrations.ts`). Committed `server/drizzle/*.sql` files are immutable;
all schema changes must be append-only and expand-and-contract.

## Quality checks

Run these before opening a pull request:

```sh
bun run sync:registries --check
bun run scorecard:check
bun run format:check
bun run lint
bun run typecheck
bun run test:offline
```

For full smoke verification against a running stack:

```sh
bash scripts/start.sh
export SUPABOTS_SMOKE_COOKIE='better-auth.session_token=...'
bun run test:smoke
```
