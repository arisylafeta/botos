# Background Agents 1-File Registry

SupaBots discovers every built-in Background Agent from a single JSON manifest under `shared/background-agents/registry/<slug>/agent.json`. A build script validates every manifest against `BackgroundAgentManifestSchema` and generates the static barrel, compiled catalog, and JSON Schema shared by the server and web UI.

## Add a Background Agent in 1 File

1. **Create `shared/background-agents/registry/<slug>/agent.json`**
   - Choose a lowercase kebab-case directory name matching `"id"` (`^[a-z0-9-]+$`, max 64 chars).
   - Point `"$schema"` to `"../../agent.schema.json"` for live editor validation and autocomplete.
2. **Optional: add a monochrome SVG mark**
   - Place a clean monochrome SVG at `shared/marks/<mark>.svg` and reference `"mark": "<mark>"` (without `.svg`), or set `"mark": null`.
3. **Regenerate the catalog artifacts**
   ```sh
   bun run scripts/build-background-agents-registry.ts
   ```
   This updates:
   - `shared/background-agents/registry/index.ts` (generated barrel imported by `shared/background-agents/index.ts`)
   - `shared/background-agents/registry.json` (compiled OSS catalog)
   - `shared/background-agents/agent.schema.json` (Draft 2020-12 JSON Schema)
4. **Verify before opening a PR**
   ```sh
   bun run scripts/build-background-agents-registry.ts --check
   bun test shared/background-agents/
   ```
   CI runs both checks automatically.

## Drivers & Execution Localities

Every manifest declares a canonical `driver` and `locality` (`local_host`, `desktop_bridge`, `sandbox`, `remote_http`, or `hybrid`). At connection time, the server enforces the compatibility matrix in [`schema.ts`](schema.ts):

| Driver | Allowed Localities | Protocol / Transport |
| --- | --- | --- |
| `acp_stdio` | `local_host`, `desktop_bridge`, `sandbox` | Agent Client Protocol (ACP) over stdio JSON-RPC |
| `desktop_acp` | `desktop_bridge`, `sandbox` | ACP relayed via Desktop outbox bridge or container sandbox |
| `acp_remote` | `remote_http` | Remote ACP over HTTP/SSE |
| `a2a_http` | `remote_http` | Agent2Agent (A2A) JSON-RPC + streaming + push notifications |
| `hermes_gateway` | `remote_http` | Hermes Agent Gateway (`:8642`, `/p/<profile>`, `/v1/runs`, SSE `Last-Event-ID`) |
| `openclaw_gateway` | `remote_http` | OpenClaw Gateway (`ws://:18789` Ed25519 V3 pairing, `/v1/responses`, `/hooks/agent`) |
| `http_async` | `remote_http` | Declarative REST/webhook polling or SSE/NDJSON agent via `remote.endpoints` |
| `cli_jsonl` | `local_host` | Generic local CLI streaming line-delimited JSON (`local.spawn.jsonl`) |
| `codex_app_server` | `local_host` | Native OpenAI Codex `codex app-server` protocol |
| `claude_native` | `local_host` | Native Claude Code stream-json + zero-mutation HTTP push hooks |
| `pi_rpc` | `local_host` | Native External Pi LF-JSONL RPC protocol |

Set `nativeUpgradeDriver` on an `acp_stdio` manifest when a deeper native driver is available for the same CLI (for example, `claude-code` -> `claude_native`, `codex` -> `codex_app_server`, `pi` -> `pi_rpc`).

## Schema Rules & Security Guardrails

### `$DETECTED` Binary Placeholder
For local CLI agents installed on the host, set `"local.spawn.command": "$DETECTED"` so SupaBots resolves the executable path from `local.detect.binaries` and `local.detect.fallbackPaths`. For `npx`-distributed ACP adapters, set `"command": "npx"` with a pinned package version in `"args"` and declare the matching `distribution.npx` block.

### `envAllowlist` & Banned Server Secrets
Local subprocesses never inherit the server's `process.env`. Only baseline OS variables plus explicit `local.spawn.envAllowlist` keys are passed through.

Schema validation and the runtime env-guard reject any server secret in `envAllowlist` (case-insensitive):
- Exact server secrets in `BANNED_SUBPROCESS_ENV_VARS` (`DATABASE_URL`, `KEY_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, `REDIS_URL`, `AGENT_TOOL_TOKEN`, `AWS_SECRET_ACCESS_KEY`, `STRIPE_SECRET_KEY`, `SLACK_BOT_TOKEN`, etc.).
- Server infrastructure prefixes in `BANNED_SUBPROCESS_ENV_PREFIXES` (`SUPABOTS_`, `POSTGRES_`, `PG`, `DB_`, `REDIS_`, `VAULT_`, `KEY_ENCRYPTION_`, `BETTER_AUTH_`, `COMPOSIO_`, `ARCADE_`, `STRIPE_`, `GITHUB_APP_`, `SENTRY_`, `LANGFUSE_`, `SLACK_SIGNING_`, `TELEGRAM_BOT_`).
- Secret suffixes in `BANNED_SUBPROCESS_ENV_SUFFIXES` (`_SECRET`, `_PASSWORD`, `_PRIVATE_KEY`, `_DATABASE_URL`, `_SIGNING_SECRET`, `_ENCRYPTION_KEY`, `_MASTER_KEY`, `_SECRET_ACCESS_KEY`) and any `*_INTERNAL_*` key.

Only list safe non-secret runtime or CLI configuration variables (such as `PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `TERM`, `TMPDIR`, `XDG_CONFIG_HOME`, or tool-specific config dirs).

### `consumer_oauth` ToS Policy
If `supportedAuthModes` includes `"consumer_oauth"`, the manifest **must**:
- Set `"tosPolicy": { "allowConsumerOAuthInTeam": false, "notice": "..." }` with a clear, non-empty `notice`.
- Consumer OAuth sessions are restricted to single-owner private personal use; team/shared deployments require API keys or enterprise cloud credentials.

### Capability Accuracy
Ensure `capabilities` matches the actual driver behavior (for example, `nativeMidTurnSteer`, `sessionFork`, `httpPushHooks`, `costTelemetry`, and `resumableWatchCursor`).

## Example: Local ACP CLI Manifest

```json
{
  "$schema": "../../agent.schema.json",
  "schemaVersion": 1,
  "id": "acme-coder",
  "name": "Acme Coder",
  "version": "1.0.0",
  "description": "Open-source terminal coding agent speaking native ACP (`acme acp`).",
  "maintainer": "community",
  "category": "coding",
  "locality": "local_host",
  "driver": "acp_stdio",
  "mark": null,
  "website": "https://example.com/acme-coder",
  "repository": "https://github.com/example/acme-coder",
  "license": "MIT",
  "supportedAuthModes": ["api_key", "none"],
  "tosPolicy": {
    "allowConsumerOAuthInTeam": false
  },
  "local": {
    "detect": {
      "binaries": ["acme"],
      "fallbackPaths": ["~/.local/bin/acme", "/usr/local/bin/acme"],
      "versionArgs": ["--version"],
      "versionRegex": "([0-9]+\\.[0-9]+\\.[0-9]+)",
      "authCheck": {
        "envVarsAny": ["ACME_API_KEY"],
        "loginHint": "Set ACME_API_KEY or run `acme login`."
      },
      "installHints": {
        "npm": "npm install -g @example/acme-coder",
        "docsUrl": "https://example.com/acme-coder/docs"
      }
    },
    "spawn": {
      "command": "$DETECTED",
      "args": ["acp"],
      "cancelSignal": "acp_cancel",
      "envAllowlist": ["PATH", "HOME", "USER", "SHELL", "LANG", "TERM", "TMPDIR"]
    },
    "worktree": {
      "supported": true,
      "defaultEnabled": true
    }
  },
  "configFields": [
    {
      "key": "defaultWorkspace",
      "label": "Default workspace",
      "type": "directory",
      "required": false,
      "placeholder": "~/projects/my-app"
    }
  ],
  "capabilities": {
    "streaming": true,
    "nativeMidTurnSteer": false,
    "sessionResume": true,
    "sessionFork": false,
    "gitWorktree": true,
    "interactivePermissions": true,
    "structuredDiffs": true,
    "mcpInjection": true,
    "httpPushHooks": false,
    "pushWebhooks": false,
    "costTelemetry": "none",
    "resumableWatchCursor": false
  }
}
```

## Example: Remote `http_async` Manifest

```json
{
  "$schema": "../../agent.schema.json",
  "schemaVersion": 1,
  "id": "acme-cloud-agent",
  "name": "Acme Cloud Agent",
  "version": "1.0.0",
  "description": "Asynchronous remote coding agent using declarative HTTP endpoints.",
  "maintainer": "community",
  "category": "coding",
  "locality": "remote_http",
  "driver": "http_async",
  "mark": null,
  "website": "https://example.com/acme-cloud",
  "supportedAuthModes": ["api_key", "service_token"],
  "tosPolicy": {
    "allowConsumerOAuthInTeam": false
  },
  "remote": {
    "defaultBaseUrl": "https://api.example.com",
    "auth": {
      "type": "bearer",
      "headerName": "Authorization",
      "prefix": "Bearer "
    },
    "endpoints": {
      "health": { "method": "GET", "path": "/v1/health" },
      "createRun": {
        "method": "POST",
        "path": "/v1/runs",
        "bodyTemplate": { "prompt": "{{prompt}}", "callbackUrl": "{{webhookUrl}}" },
        "runIdPath": "data.id",
        "sessionIdPath": "data.session_id"
      },
      "getRun": {
        "method": "GET",
        "path": "/v1/runs/{{externalRunId}}",
        "statusPath": "data.status",
        "statusMap": {
          "queued": "queued",
          "running": "running",
          "succeeded": "completed",
          "failed": "failed",
          "cancelled": "cancelled"
        },
        "summaryPath": "data.summary",
        "outputPath": "data.output",
        "prUrlPath": "data.pr_url",
        "errorPath": "data.error.message"
      },
      "steerRun": {
        "method": "PATCH",
        "path": "/v1/runs/{{externalRunId}}",
        "bodyTemplate": { "instruction": "{{instruction}}" }
      },
      "cancelRun": { "method": "DELETE", "path": "/v1/runs/{{externalRunId}}" }
    }
  },
  "configFields": [
    {
      "key": "endpointUrl",
      "label": "Agent API URL",
      "type": "url",
      "required": true,
      "placeholder": "https://api.example.com"
    },
    {
      "key": "outboundSecret",
      "label": "API Token",
      "type": "secret",
      "required": true
    }
  ],
  "capabilities": {
    "streaming": false,
    "nativeMidTurnSteer": true,
    "sessionResume": true,
    "sessionFork": false,
    "gitWorktree": false,
    "interactivePermissions": false,
    "structuredDiffs": false,
    "mcpInjection": false,
    "httpPushHooks": false,
    "pushWebhooks": true,
    "costTelemetry": "none",
    "resumableWatchCursor": false
  }
}
```

## Upstream ACP Registry Import

SupaBots' `distribution` block (`npx`, `uvx`, `binary`) is 100% compatible with the official [Agent Client Protocol Registry](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json). `parseOrAdaptBackgroundAgentManifest()` in [`schema.ts`](schema.ts) validates both full SupaBots manifests and raw upstream ACP Registry entries with zero manual translation.
