# botos

Deploy and manage a self-hosted [BotOS](https://github.com/arisylafeta/supabots) multi-agent workspace on your laptop or a VPS.

```sh
npx botos setup
```

The setup wizard asks which model provider to use, writes your settings to `~/.botos/`, starts BotOS in Docker and prints the URL. BotOS needs no cloud account: the default stack is two containers, `postgres` (with pgvector) and `botos`.

**You need:** Docker with Compose v2, and Node.js 20 or newer (only to run this CLI).

## Commands

| Command | What it does |
| --- | --- |
| `botos setup` (or `init`) | Runs the wizard (or reads flags with `--yes`), writes `.env`, `compose.yaml` and, with a domain, `Caddyfile`, then starts BotOS |
| `botos up` | `docker compose up -d --remove-orphans`, waits for `/health`, prints the URL |
| `botos down` | Stops BotOS. Your data stays in Docker volumes |
| `botos status` | Container state, `/health`, and a summary from `/api/v2/organizations/default/deployment` |
| `botos logs [service]` | Follows the logs (`--tail <n>`, `--no-follow`). Services: `botos`, `postgres`, `caddy`, `agent-computer` |
| `botos update` | Pulls newer images (or rebuilds from `--source`) and restarts |
| `botos doctor` | Checks Docker, Compose v2, `.env` (exists, mode `600`, required keys), the port, container health, `/health` and the deployment route |

## Non-interactive setup

```sh
# On your own machine: http://127.0.0.1:3200, one administrator, no sign-in
ANTHROPIC_API_KEY=sk-ant-... npx botos setup --yes

# On a VPS: HTTPS through Caddy, with Google sign-in
npx botos setup --yes --provider openrouter --api-key sk-or-... \
  --domain bots.example.com \
  --google-client-id ... --google-client-secret ... \
  --with-computer
```

| Flag | Meaning |
| --- | --- |
| `--yes`, `-y` | Do not ask anything. Values come from the flags, then the existing `.env`, then the defaults |
| `--home <dir>` | Where settings live. Default: `$SUPABOTS_HOME`, else `~/.botos` |
| `--provider <id>` | `anthropic`, `claude-oauth`, `google`, `openai`, `openrouter` or `ollama` |
| `--api-key <key>` | The provider's key or token. If you leave it out, the matching environment variable is used (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `GOOGLE_API_KEY` or `GEMINI_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`), which keeps it out of your shell history |
| `--model <id>` | The model. Default: the provider's default |
| `--ollama-url <url>` | Ollama's address as the container sees it. Default: `http://host.docker.internal:11434/v1` |
| `--domain <host>` | Serve `https://<host>` through Caddy, which gets the certificate itself. Point DNS at the machine and open ports 80 and 443 |
| `--google-client-id`, `--google-client-secret` | Google sign-in for a domain. Without them BotOS refuses to start on a public address, so setup does not start it |
| `--port <port>` | The local port, bound to `127.0.0.1`. Default `3200` |
| `--image <ref>` | The BotOS server image. Default `ghcr.io/arisylafeta/supabots:latest` |
| `--source <dir>` | Build images from a BotOS checkout instead of pulling them |
| `--with-computer` | Add the agent computer: a browser and shell your Bots can use. `--no-with-computer` removes it |
| `--no-start` | Write the files without starting anything |

Claude subscription: run `claude setup-token` with Claude Code and pass the token with `--provider claude-oauth`.

## What setup writes

- **`.env`** (mode `600`): your settings and secrets. `POSTGRES_PASSWORD`, `KEY_ENCRYPTION_KEY` and the other secrets are generated with `crypto.randomBytes(32)` and are never printed. Running setup again keeps them, so your database and stored credentials stay readable. Telemetry is off (`COPILOTKIT_TELEMETRY_DISABLED=true`).
- **`compose.yaml`**: `postgres` and `botos`, plus `caddy` and `agent-computer` behind Compose profiles. `.env` turns those on through `COMPOSE_PROFILES`, so a plain `docker compose up -d` in `~/.botos` starts the same stack as `botos up`.
- **`Caddyfile`**, with `--domain` only.

On your own machine BotOS runs with one administrator and no sign-in (`SUPABOTS_SINGLE_USER=true`). That is safe only because the port is bound to `127.0.0.1`. With a domain, sign-in is required.

## License

MIT
