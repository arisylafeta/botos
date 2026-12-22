import type { SetupConfig } from "./config.js";

/** YAML double-quoted scalar. */
function q(value: string): string {
  return JSON.stringify(value);
}

/**
 * The stack `botos setup` writes to `<SUPABOTS_HOME>/compose.yaml`: `postgres` + `botos` by default,
 * `caddy` and `agent-computer` behind profiles. `.env` turns the profiles on (`COMPOSE_PROFILES`),
 * so plain `docker compose up -d` in SUPABOTS_HOME starts exactly what setup chose.
 */
export function renderCompose(
  config: Pick<SetupConfig, "source">,
  cliVersion: string,
): string {
  const serverBuild = config.source
    ? `    build:
      context: ${q(config.source)}
      dockerfile: server/Dockerfile
    pull_policy: build
`
    : "";
  const computerBuild = config.source
    ? `    build:
      context: ${q(config.source)}
      dockerfile: agent-computer/Dockerfile
    pull_policy: build
`
    : "";

  return `# BotOS — written by \`botos setup\` (botos CLI ${cliVersion}).
# Settings and secrets live in .env beside this file; re-run \`botos setup\` to change them.
#   botos up | botos down | botos status | botos logs | botos update | botos doctor
name: botos

services:
  postgres:
    image: pgvector/pgvector:pg17
    environment:
      POSTGRES_DB: botos
      POSTGRES_USER: botos
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is missing from .env - run botos setup}
    volumes:
      - postgres-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U botos -d botos"]
      interval: 5s
      timeout: 5s
      retries: 10
    restart: unless-stopped
    # Only the server shares this network: nothing a Bot can reach sees the database.
    networks: [data]

  botos:
    image: \${SUPABOTS_IMAGE:-ghcr.io/arisylafeta/supabots:latest}
${serverBuild}    env_file: [.env]
    environment:
      # The container always listens on 3001; SUPABOTS_HTTP_PORT is the host side of the mapping.
      PORT: "3001"
      SERVER_PORT: "3001"
      SUPABOTS_PORT: "3001"
      NODE_ENV: production
      DATABASE_URL: postgres://botos:\${POSTGRES_PASSWORD}@postgres:5432/botos
      COPILOTKIT_TELEMETRY_DISABLED: "true"
      # The embedded thread engine and built-in runtime, never an external service.
      INTELLIGENCE_API_URL: ""
      INTELLIGENCE_GATEWAY_WS_URL: ""
      PICKED_HARNESS_URL: ""
      COMPUTER_SUPERVISOR_URL: ""
    ports:
      # Loopback only. A public deployment is reached through caddy below.
      - "127.0.0.1:\${SUPABOTS_HTTP_PORT:-3200}:3001"
    extra_hosts:
      # So a model server on this machine (Ollama) is reachable as host.docker.internal.
      - "host.docker.internal:host-gateway"
    depends_on:
      postgres:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "bun -e \\"const r = await fetch('http://127.0.0.1:3001/health'); process.exit(r.ok ? 0 : 1)\\""]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 30s
    restart: unless-stopped
    networks: [data, default]

  # HTTPS for SUPABOTS_DOMAIN with automatic certificates (profile: caddy).
  caddy:
    profiles: ["caddy"]
    image: caddy:2-alpine
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on: [botos]
    restart: unless-stopped
    networks: [default]

  # A long-lived browser and shell for Bots (profile: computer).
  agent-computer:
    profiles: ["computer"]
    image: \${SUPABOTS_COMPUTER_IMAGE:-ghcr.io/arisylafeta/supabots-agent-computer:latest}
${computerBuild}    cap_add: [NET_RAW]
    environment:
      COMPUTER_TOKEN: \${COMPUTER_TOKEN:-}
      COMPUTER_BROWSER_MODE: headed
      COMPUTER_SEPARATE_WORKSPACES: "on"
    volumes:
      - agent-workspace:/workspace
      - agent-profiles:/profiles
    stop_grace_period: 30s
    healthcheck:
      test: ["CMD-SHELL", "bun -e \\"await fetch('http://localhost:4100/health')\\""]
      interval: 10s
      timeout: 5s
      retries: 5
    restart: unless-stopped
    networks: [default]

networks:
  data:
  default:

volumes:
  postgres-data:
  caddy-data:
  caddy-config:
  agent-workspace:
  agent-profiles:
`;
}

/** Caddy terminates TLS for the domain and proxies everything, WebSocket upgrades included. */
export function renderCaddyfile(domain: string): string {
  return `# BotOS — written by \`botos setup\`. Caddy obtains and renews the certificate for ${domain}.
# Point an A/AAAA record for ${domain} at this machine and open ports 80 and 443.
${domain} {
	encode zstd gzip
	# reverse_proxy carries WebSocket upgrades (the thread stream) as-is.
	reverse_proxy botos:3001
}
`;
}
