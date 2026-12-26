# Contributing to SupaBots

Ship a new **Skill, Tool, Background Agent, Action Card, or LLM Provider** in **15 minutes** touching **1 manifest file** and **0 boot files** (`index.ts`, `app.ts`, `agent-builder.ts`, `model-catalogue.ts`).

## 1. Two-Command Offline Verification (<= 15s, Zero `.env`, Zero Docker, Zero Network)

Requirements: [Bun](https://bun.sh) 1.4+.

```sh
bun install --frozen-lockfile
bun run test:offline
```

`bun run test:offline` executes with `scripts/block-network-preload.ts` closing all non-loopback network egress, zero `.env` variables, and zero external services.

## 2. Local Loopback Stack (Optional, for Full UI + Postgres)

```sh
cp .env.example .env                    # <= 15 local vars (full prod ref: .env.production.example)
docker compose up -d postgres           # Postgres 17 + pgvector
bun run dev                             # Web app on :3010 + API server on :3001
```

## 3. Contribution Triage Decision Table (Where Does My Change Belong?)

| What You Are Adding | Right Surface | Files Touched | Boot Files Edited | Target Time |
| :--- | :--- | :---: | :---: | :---: |
| Reusable workflow instructions, checklists, or CLI recipes | **Skill** (`skills/<cat>/<slug>/SKILL.md`) | **1 Markdown file** | **0** | **5 min** |
| Deterministic server capability, DB read/write, or Action Card producer | **Tool** (`server/src/tools/<toolset>/<name>.tool.ts`) | **1 TS file** (+ test) | **0** | **10 min** |
| Specialist subagent or background worker persona | **Agent** (`shared/background-agents/registry/<slug>/agent.json`) | **1 JSON file** | **0** | **10 min** |
| Interactive approval / decision / rich preview card on `/board` | **Action Card** (`shared/action-cards/archetypes/<kind>.card.ts`) | **1 shared file** (+ optional UI) | **0** | **15 min** |
| OpenAI / Anthropic / Google / Bedrock-compatible LLM vendor | **Catalog Entry** (`models.dev` or `shared/model-providers.json`) | **0 TS files** (1 JSON block) | **0** | **5 min** |
| Custom wire protocol or custom Web OAuth LLM provider | **Provider** (`server/src/runtime/providers/<id>.provider.ts`) | **1 TS file** (+ SSE test) | **0** | **15 min** |
| Third-party SaaS integration (CRM, ticketing, vendor broker) | **Out-of-Tree MCP Server / Plugin** (`plugin-catalog/<vendor>.yaml`) | **1 YAML pin** (0 core TS) | **0** | **15 min** |

## 4. Scaffold in < 2 Seconds & Compile Static Registries

```sh
bun run scaffold tool board/list_open_decisions
bun run scaffold agent code-reviewer
bun run scaffold card merge_request
bun run scaffold provider my-provider
bun run scaffold skill ops/release-checklist
bun run scaffold route action-board
```

After adding or modifying a 1-file manifest, regenerate and verify static barrels:

```sh
bun run sync:registries
bun run sync:registries --check
```

Never add top-level `registry.register()` side effects or manual `z.toJSONSchema()` calls in manifests — `scripts/sync-registries.ts` compiles pure default-exported manifests deterministically and fails CI on drift.

## 5. 1-File Extension Playbooks

### Adding a Built-In Tool (`<= 10 min`, `<= 35 LOC` for minimal read tools)

1. Run `bun run scaffold tool <toolset>/<snake_name>`.
2. Implement `export default defineTool({ name, label, toolset, description, promptSnippet, access, input: z.object(...).strict(), execute })`.
   - Use `access: "read" | "write" | "destructive" | "external"` (`actionKind` required when `access !== "read"`).
   - Throw plain `Error` on failure; never catch/swallow refusal errors (`DeniedError`, `RejectedError`, `CorrectedError`).
3. Add an offline co-located `.tool.test.ts` verifying strict schema rejection and org-scope isolation.
4. Run `bun run sync:registries --check && bun test <your-test> && bun run lint`.

### Adding a Background Agent (`<= 10 min`, `1 JSON file`)

1. Run `bun run scaffold agent <kebab-slug>`.
2. Fill in `shared/background-agents/registry/<kebab-slug>/agent.json` (validates against `shared/background-agents/agent.schema.json`).
3. Run `bun run sync:registries && bun test shared/background-agents/`.

### Adding an Action Card (`<= 15 min`, `1 shared file` + optional UI renderer)

1. Run `bun run scaffold card <snake_kind>`.
2. Define strict `payloadSchema` and `resolutionSchema` plus `summarizeForVoice` / `summarizeForLlm` in `shared/action-cards/archetypes/<kind>.card.ts`.
3. Backend PRs require **0 UI edits** (the generic Action Board renderer handles every registered card safely). Optional custom Liquid Glass renderers follow [DESIGN.md](DESIGN.md) and never edit vendored `app/src/components/liquid-glass/`.

### Adding a Custom LLM Provider (`<= 15 min`, `1 TS file`)

1. For OpenAI / Anthropic / Google / Bedrock-compatible vendors, add a catalog entry only (0 TS files).
2. For custom wire protocols, run `bun run scaffold provider <kebab-id>`, use lazy dynamic SDK imports inside `stream()`, validate config with `z.object(...).strict()`, and test offline with canned SSE fixtures.

## 6. Architecture Rules & Scorecard Ratchet

SupaBots enforces its architectural invariants mechanically via `bun run scorecard:check`:

- **Strict 5-Layer DAG:** `L0` (`shared/`, `toolkit/`) -> `L1` (`server/src/runtime/`, `server/src/db/` — mutually disjoint) -> `L2` (`server/src/<domain>/` — no sibling cross-imports) -> `L3` (`server/src/transport/` — no Drizzle/DB) -> `L4` (`app/`, `cli/`, clients).
- **Modularity & Type Soundness:** New non-test TS/TSX files warn at `> 350 LOC` and hard-fail at `> 500 LOC`. Zero `: any`, `as any`, `as never`, `as unknown as`, or `@ts-ignore`.
- **Fail-Closed Security:** Every tool call traverses one `beforeToolCall` / `afterToolCall` chokepoint; SSRF checks live in one canonical `safeFetch`; Drizzle SQL migrations in `server/drizzle/*.sql` are append-only and immutable.
- **One-Way Ratchet:** CI runs `bun run scorecard:check` and fails if any tracked metric regresses above `scripts/oss-scorecard.baseline.json`.

## 7. Pre-PR Verification Checklist

```sh
bun run sync:registries --check
bun run scorecard:check
bun run format:check
bun run lint
bun run typecheck
bun run test:offline
```
