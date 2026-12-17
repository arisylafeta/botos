# Spec: Milestone 2 — `botos` npm CLI, Declarative `infra/`, & Self-Hosted Clients

**Status:** Approved (kicked off by operator)  
**References:** `docs/PRINCIPLES.md`, `docs/MASTERPLAN.md`, `docs/plans/botos-open-core.md`.

## 1. Outcome
Anyone can install and run BotOS on a laptop or VPS in under 2 minutes with `npx botos setup` (or `npm i -g botos && botos up`), provision reproducible VPS + domain infrastructure from `infra/`, and connect self-hosted Desktop (`desktop/`) and Mobile (`mobile/`) builds directly to any BotOS URL (starting with `https://bots.arisylafeta.com`) with zero `open.bot` cloud relay.

## 2. Locked Decisions
- **D1 (`botos` npm package):** Create `cli/` workspace with package name `"botos"`, `bin: { "botos": "./dist/index.js" }`, zero heavy native deps, runnable via `npx botos`, `bunx botos`, or `npm i -g botos`.
- **D2 (CLI commands):** Support `botos setup` (interactive Hermes-style wizard: provider selection for Claude API / Claude OAuth / Gemini / OpenAI / OpenRouter / Ollama, auto-generated `POSTGRES_PASSWORD` & `KEY_ENCRYPTION_KEY`, local vs VPS domain/Caddy HTTPS, optional `agent-computer`), `botos up`, `botos down`, `botos status`, `botos logs`, `botos update`, and `botos doctor`. State lives in `~/.botos/` (overridable via `BOTOS_HOME`).
- **D3 (Declarative `infra/`):** Self-contained `infra/` directory with:
  - `infra/compose.yaml` (`postgres` + `botos`, plus optional `caddy` and `computer` profiles)
  - `infra/Caddyfile` (automatic HTTPS + WebSocket upgrades for `BOTOS_DOMAIN`)
  - `infra/terraform/` (OpenTofu/Terraform for Hetzner Cloud VPS + Cloudflare DNS + cloud-init bootstrap)
- **D4 (Self-hosted Desktop & Mobile):** Allow pointing `desktop/` (Tauri) and `mobile/` (Expo) directly at any self-hosted BotOS server URL (`BOTOS_SERVER_URL` / server-URL input screen) without requiring `open.bot` cloud relay or `downloads.copilotkit.ai`.
- **D5 (Publish safety):** Verify `npm pack` produces a clean, minimal tarball (`dist/`, `templates/`, `README.md`, `LICENSE`) and stop before `npm publish` unless the operator explicitly authorizes publishing to the public npm registry.

## 3. Schema Gate
**0 new DB tables / 0 new columns.**

## 4. Contracts
- **CLI package (`cli/package.json`):** `"name": "botos"`, `"bin": { "botos": "./dist/index.js" }`, `"engines": { "node": ">=20" }`, bundled with `bun build --target=node` so it runs cleanly under both Node (`npx botos`) and Bun (`bunx botos`).
- **Generated runtime config (`~/.botos/`):** `.env` (`mode 600`), `compose.yaml`, and optional `Caddyfile`. Secrets are generated with `crypto.randomBytes(32)` and never printed to stdout.
- **`infra/compose.yaml` profiles:** default (`postgres` + `botos`), `--profile caddy` (adds `caddy:2-alpine` mounting `infra/Caddyfile`), `--profile computer` (adds `agent-computer`).

## 5. Flows & Invariants
1. `npx botos setup` → checks Docker/Compose → prompts for provider & key/OAuth → prompts for local (`127.0.0.1:3200`) vs public domain (`BOTOS_DOMAIN` + Caddy) → writes `~/.botos/.env` (`0600`) + `~/.botos/compose.yaml` → optionally runs `botos up` and waits for `/health` `200`.
2. `botos doctor` → checks Docker daemon, Compose v2, `~/.botos/.env` permissions & required keys, container health, `/health`, and `/api/v2/organizations/default/deployment`.
3. `infra/terraform` → provisions VPS + firewall (22/80/443) + DNS A record + cloud-init that installs Docker and starts BotOS.

## 6. Acceptance Checks
1. `cli/`: `bun run --filter botos build`, `bun run --filter botos typecheck`, `bun test cli/tests/`, `node cli/dist/index.js --help` & `doctor` & non-interactive `setup --yes --home /tmp/botos-cli-test` pass, and `npm pack --dry-run` produces a clean publishable tarball.
2. `infra/`: `docker compose -f infra/compose.yaml config` (default, `--profile caddy`, `--profile computer`) validates cleanly; Caddyfile & Terraform HCL syntax verified.
3. `desktop/` & `mobile/`: typecheck passes and custom self-hosted server URL connects cleanly without `open.bot` cloud relay.

## 7. Tickets
| ID | Title | Owns | Depends on | Status |
| --- | --- | --- | --- | --- |
| M2-T1 | `botos` npm CLI package (`cli/`) | `cli/*`, root `package.json` workspaces, `tests/workspace.test.ts` | — | In Progress |
| M2-T2 | Declarative `infra/` (Compose, Caddyfile, Terraform) | `infra/*` | — | In Progress |
| M2-T3 | Self-hosted Desktop & Mobile server URL support | `desktop/src/*`, `mobile/src/*` | — | Pending |
| M2-T4 | M2 Verification & npm publish readiness check | End-to-end CLI smoke + `npm pack` + `infra/` validation | M2-T1..M2-T3 | Pending |
