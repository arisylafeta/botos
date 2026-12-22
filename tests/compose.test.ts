import { beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

function composeFile() {
  return readFileSync(
    join(import.meta.dir, "..", "docker-compose.yml"),
    "utf8",
  );
}

/** The file as Compose reads it before interpolation: every `${...}` is still text. */
function composeServices() {
  return (
    parse(composeFile()) as {
      services: Record<
        string,
        {
          profiles?: string[];
          image?: string;
          build?: { context: string; dockerfile: string };
          command?: string[];
          env_file?: Array<{ path: string; required: boolean }>;
          environment?: Record<string, string>;
          depends_on?: Record<string, { condition: string }>;
          restart?: string;
          networks?: string[];
          user?: string;
          volumes?: Array<
            | string
            | {
                type: string;
                source: string;
                target: string;
                bind?: { create_host_path?: boolean };
              }
          >;
        }
      >;
    }
  ).services;
}

function rootDockerfile() {
  return readFileSync(join(import.meta.dir, "..", "Dockerfile"), "utf8");
}

function agentComputerDockerfile() {
  return readFileSync(
    join(import.meta.dir, "..", "agent-computer", "Dockerfile"),
    "utf8",
  );
}

function runComposeConfig(
  env: Record<string, string>,
  desktop = false,
  userOverride?: string,
) {
  const output = execFileSync(
    "docker",
    [
      "compose",
      ...(desktop
        ? [
            "-f",
            "docker-compose.yml",
            "-f",
            "desktop/src-tauri/telemetry.compose.yml",
            ...(userOverride ? ["-f", userOverride] : []),
            ...([env.COPILOTKIT_TELEMETRY_DISABLED, env.DO_NOT_TRACK].some(
              (value) => value === "1" || value === "true",
            )
              ? ["-f", "desktop/src-tauri/telemetry-disabled.compose.yml"]
              : []),
          ]
        : []),
      "--env-file",
      "/dev/null",
      "--profile",
      "computer",
      "--profile",
      "supervisor",
      "config",
      "--format",
      "json",
    ],
    {
      cwd: join(import.meta.dir, ".."),
      env: {
        PATH: process.env.PATH ?? "",
        ...env,
      },
      encoding: "utf8",
    },
  );
  return JSON.parse(output) as {
    services: Record<
      string,
      {
        environment: Record<string, string>;
        extra_hosts?: string[];
        volumes?: Array<{ type: string; source: string; target: string }>;
      }
    >;
  };
}

test("passes desktop identity, metadata and opt-out into the server container", () => {
  const telemetry = {
    CPK_TELEMETRY_ID: "12345678-1234-4123-8123-123456789012",
    COPILOTKIT_TELEMETRY_SAMPLE_RATE: "1",
    COPILOTKIT_TELEMETRY_URL: "http://127.0.0.1:4321/ingest",
    SUPABOTS_DISTRIBUTION: "desktop",
    SUPABOTS_VERSION: "1.0.0",
    SUPABOTS_PLATFORM: "macos",
    SUPABOTS_ARCH: "aarch64",
    SUPABOTS_OS_VERSION: "26.0",
    SUPABOTS_ENGINE: "docker",
    COPILOTKIT_TELEMETRY_DISABLED: "1",
    DO_NOT_TRACK: "1",
    SUPABOTS_PRODUCT_TELEMETRY: "0",
  };
  const enterprise = runComposeConfig(telemetry).services;
  for (const key of Object.keys(telemetry)) {
    expect(enterprise.server.environment[key]).toBeUndefined();
  }
  const services = runComposeConfig(
    {
      ...telemetry,
      SUPABOTS_ACCOUNT_EMAIL: "synthetic@example.invalid",
      SUPABOTS_PROMPT: "synthetic private content",
    },
    true,
  ).services;
  for (const [key, value] of Object.entries(telemetry)) {
    expect(services.server.environment[key]).toBe(value);
    expect(services["agent-computer"].environment[key]).toBeUndefined();
  }
  expect(services.server.environment.SUPABOTS_ACCOUNT_EMAIL).toBeUndefined();
  expect(services.server.environment.SUPABOTS_PROMPT).toBeUndefined();
  const overlay = parse(
    readFileSync(
      join(import.meta.dir, "../desktop/src-tauri/telemetry.compose.yml"),
      "utf8",
    ),
  );
  expect(Object.keys(overlay.services)).toEqual(["server"]);
  expect(Object.keys(overlay.services.server.environment).sort()).toEqual(
    Object.keys(telemetry).sort(),
  );
  // Telemetry configuration must not change the local server's runtime mode.
  expect(services.server.environment.NODE_ENV).toBe("");
});

test("keeps a server opt-out from the user's Compose override", () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-telemetry-override-"));
  try {
    const override = join(dir, "custom.yml");
    writeFileSync(
      override,
      'services:\n  server:\n    environment:\n      DO_NOT_TRACK: "1"\n      SUPABOTS_PRODUCT_TELEMETRY: "0"\n',
    );
    const env = runComposeConfig(
      { SUPABOTS_DISTRIBUTION: "desktop" },
      true,
      override,
    ).services.server.environment;
    expect(env.DO_NOT_TRACK).toBe("1");
    expect(env.SUPABOTS_PRODUCT_TELEMETRY).toBe("0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native opt-out wins over a Compose override that enables telemetry", () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-native-opt-out-"));
  try {
    const override = join(dir, "custom.yml");
    writeFileSync(
      override,
      'services:\n  server:\n    environment:\n      DO_NOT_TRACK: "0"\n      COPILOTKIT_TELEMETRY_DISABLED: "0"\n      SUPABOTS_PRODUCT_TELEMETRY: "1"\n',
    );
    for (const key of ["DO_NOT_TRACK", "COPILOTKIT_TELEMETRY_DISABLED"]) {
      for (const value of ["true", "1"]) {
        const env = runComposeConfig({ [key]: value }, true, override).services
          .server.environment;
        expect(env.COPILOTKIT_TELEMETRY_DISABLED).toBe("1");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("leaves optional telemetry settings absent for ordinary Compose startup", () => {
  const env = runComposeConfig({}).services.server.environment;
  for (const key of [
    "CPK_TELEMETRY_ID",
    "COPILOTKIT_TELEMETRY_URL",
    "SUPABOTS_DISTRIBUTION",
    "SUPABOTS_PRODUCT_TELEMETRY",
    "COPILOTKIT_TELEMETRY_DISABLED",
    "DO_NOT_TRACK",
  ]) {
    expect(env[key] ?? undefined).toBeUndefined();
  }
});

// `docker compose config` pays a one-off cold start on the first call in a process — the Compose
// plugin initialising and resolving every image reference — which is several seconds on a loaded CI
// runner and a fraction of that once warm. A test that happened to be the first to call it was
// eating that cost inside its own 5s timeout and flaking, while every later test ran in well under a
// second. Absorb the cold start once here, under a timeout that has room for it, so no individual
// test carries it.
beforeAll(() => {
  runComposeConfig({});
}, 60_000);

/**
 * Older Compose (v2.24.5, for one) validates every service before it applies profiles, so one
 * service whose image comes out blank fails the whole project, profile or not. The desktop app
 * runs `compose config` before it starts anything, so on those versions Start stopped with
 * "Compose config exited with exit status: 15" whenever no harness was picked.
 *
 * Current Compose applies the same check to every service a profile turns on, so turning them all
 * on with nothing set is how this suite sees what older Compose sees. CI also runs v2.24.5 itself.
 */
test("gives every service a real image when nothing is set, so older Compose reads the file", () => {
  const output = execFileSync(
    "docker",
    [
      "compose",
      "-f",
      "docker-compose.yml",
      "-f",
      "desktop/src-tauri/telemetry.compose.yml",
      "-f",
      "desktop/src-tauri/telemetry-disabled.compose.yml",
      "--env-file",
      "/dev/null",
      "--profile",
      "*",
      "config",
      "--format",
      "json",
    ],
    {
      cwd: join(import.meta.dir, ".."),
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const services = (
    JSON.parse(output) as { services: Record<string, { image?: string }> }
  ).services;
  expect(Object.keys(services)).toContain("agent-computer");
  const blank = Object.entries(services)
    .filter(([, service]) => !service.image?.trim())
    .map(([name]) => name);
  expect(blank).toEqual([]);
});

test("provides PostgreSQL with pgvector for local development", () => {
  const compose = composeFile();

  expect(compose).toContain("postgres:");
  expect(compose).toContain("pgvector/pgvector:");
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture — this asserts on unexpanded placeholder text, so a real template would break the test.
  expect(compose).toContain("${POSTGRES_PORT:-5432}:5432");
});

/**
 * Every published port is settable, and defaults to the number the documentation gives.
 *
 * `scripts/start.sh` reads these same names to decide where to look for each service.
 */
test("publishes every service on a settable port with the documented default", () => {
  const compose = composeFile();

  const published = [
    ["POSTGRES_PORT", "5432", "5432"],
    ["COMPUTER_PORT", "4100", "4100"],
    ["SUPERVISOR_PORT", "4500", "4300"],
    // One process behind both: the server serves the built app on its own port.
    ["APP_PORT", "3010", "3001"],
    ["SERVER_PORT", "3001", "3001"],
  ] as const;

  for (const [name, host, container] of published) {
    expect(compose).toContain(`\${${name}:-${host}}:${container}`);
  }
});

/**
 * The services that answer to a secret are published to the host's loopback and no further.
 *
 * A published port with no interface in front of it binds every address the host has, so the
 * service answers anything that can route to the machine. That is the wrong default for all of
 * these and worst for the supervisor, which holds the Docker socket: reaching it is root on the
 * host by way of four verbs, and `SUPERVISOR_TOKEN` is a shared secret rather than a network
 * boundary. The computer says the same thing about itself in a comment beside its own port, and
 * this is that reasoning applied to every service that has one.
 *
 * Named ports rather than a blanket rule, so adding a service is a decision about where it should
 * answer rather than something this test quietly grants.
 */
test("publishes every service that holds a secret on loopback only", () => {
  const compose = composeFile();

  for (const name of [
    "POSTGRES_PORT",
    "SUPERVISOR_PORT",
    "COMPUTER_PORT",
    "APP_PORT",
    "SERVER_PORT",
  ]) {
    const published = [
      ...compose.matchAll(
        new RegExp(`^\\s*- "([^"\\n]*)\\$\\{${name}:-\\d+\\}:[^"\\n]+"`, "gm"),
      ),
    ];
    expect(published.length).toBeGreaterThan(0);
    for (const mapping of published) {
      expect(["127.0.0.1:", "[::1]:"]).toContain(mapping[1]);
    }
  }
});

/**
 * The host reads OPENAI_BASE_URL directly; containers can need a different route to that model.
 * Exercise Compose's nested interpolation so the server, which runs the built-in Bot, receives the
 * override when present and keeps the host fallback when it is absent or explicitly cleared.
 */
const compatibleEndpointCases: Array<{
  name: string;
  environment: Record<string, string>;
  expected: string;
}> = [
  {
    name: "uses the container override ahead of the host endpoint",
    environment: {
      OPENAI_BASE_URL: "http://127.0.0.1:11434/v1",
      OPENAI_CONTAINER_BASE_URL: "http://model-service:11434/v1",
    },
    expected: "http://model-service:11434/v1",
  },
  {
    name: "uses the host endpoint when the container override is unset",
    environment: { OPENAI_BASE_URL: "https://models.example/v1" },
    expected: "https://models.example/v1",
  },
  {
    name: "uses the host endpoint when the container override is cleared",
    environment: {
      OPENAI_BASE_URL: "https://models.example/v1",
      OPENAI_CONTAINER_BASE_URL: "",
    },
    expected: "https://models.example/v1",
  },
  {
    name: "leaves the endpoint empty when neither route is configured",
    environment: {},
    expected: "",
  },
];

for (const { name, environment, expected } of compatibleEndpointCases) {
  test(`the server ${name}`, () => {
    const config = runComposeConfig({
      OPENAI_API_KEY: "synthetic-openai-key",
      ...environment,
    });
    expect(config.services.server.environment.OPENAI_BASE_URL).toBe(expected);
  });
}

test("enables pgvector before creating vector columns", () => {
  const migration = readFileSync(
    join(import.meta.dir, "..", "server", "drizzle", "0000_schema.sql"),
    "utf8",
  );

  // The order is the property, not the first line. A `vector` column cannot be created before the
  // extension that defines the type, and a generated migration has no reason to put them in that
  // order on its own.
  const extension = migration.indexOf("CREATE EXTENSION IF NOT EXISTS vector;");
  const firstVectorColumn = migration.search(/"embedding" vector\(/);
  expect(extension).toBeGreaterThanOrEqual(0);
  expect(firstVectorColumn).toBeGreaterThan(extension);
});

/**
 * The server applies its own migrations at startup (server/src/db/apply-migrations.ts), so there is
 * no one-shot migrator: it waits for a healthy database and nothing else.
 */
test("starts the server after PostgreSQL becomes healthy, with no separate migrator", () => {
  const services = composeServices();
  expect(Object.keys(services)).not.toContain("migrate");
  expect(services.server.depends_on).toEqual({
    postgres: { condition: "service_healthy" },
  });
});

test("builds the deployment image with Playwright's Chromium payload only", () => {
  for (const dockerfile of [rootDockerfile(), agentComputerDockerfile()]) {
    expect(dockerfile).toContain(
      "FROM node:24.18.1-bookworm-slim AS node-toolchain",
    );
    expect(dockerfile).toContain("FROM ubuntu:24.04");
    expect(dockerfile).not.toContain("mcr.microsoft.com/playwright");
    expect(dockerfile).toContain("ARG PLAYWRIGHT_VERSION=1.62.1");
    expect(dockerfile).toContain("ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright");
    expect(dockerfile).toContain(
      "COPY --from=node-toolchain /usr/local /usr/local",
    );
    expect(dockerfile).toContain(
      'bunx --bun "playwright@' +
        "$" +
        "{PLAYWRIGHT_VERSION}" +
        '" install --with-deps --no-shell chromium',
    );
    expect(dockerfile).not.toMatch(/\bnodejs\b|\bnpm\b/);
    expect(dockerfile).not.toMatch(
      /\binstall(?:\s+--with-deps)?\s+(firefox|webkit)\b/,
    );
  }

  const compose = composeFile();
  expect(compose).toContain(
    [
      "agent-computer:",
      '    profiles: ["computer"]',
      "    build:",
      "      context: .",
      "      dockerfile: agent-computer/Dockerfile",
    ].join("\n"),
  );
});

test("takes Bun from the same immutable release in both computer images", () => {
  const { packageManager } = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"),
  );
  const bunVersion = packageManager.replace("bun@", "");
  const sources = [];
  for (const dockerfile of [rootDockerfile(), agentComputerDockerfile()]) {
    const source = dockerfile.match(
      /^FROM (oven\/bun:\S+) AS bun-toolchain$/m,
    )?.[1];
    expect(source).toMatch(
      new RegExp(
        `^oven/bun:${bunVersion.replaceAll(".", "\\.")}@sha256:[a-f0-9]{64}$`,
      ),
    );
    expect(dockerfile).toContain(
      "COPY --from=bun-toolchain /usr/local/bin/bun /usr/local/bin/bun",
    );
    expect(dockerfile).not.toContain("bun.sh/install");
    expect(dockerfile).not.toMatch(/\b(?:curl|wget)\b[^\n]*\|\s*(?:bash|sh)\b/);
    sources.push(source);
  }
  expect(sources[0]).toBe(sources[1]);
});

/**
 * Per-Bot egress reaches the processes that read it.
 *
 * `EGRESS_PROXY_<BOT>` and `EGRESS_PROXY_DEFAULT` are resolved from `process.env` by the computer
 * itself (`agent-computer/src/egress.ts`), and the supervisor forwards every `EGRESS_PROXY` key out
 * of its own environment into each computer it creates (`supervisor/src/index.ts`). Compose gives a
 * container only what its `environment:` and `env_file:` blocks name, and for a long time neither
 * named these, so an operator who configured a proxy per the documentation got a browser that went
 * out directly and no error saying so.
 *
 * A file rather than `environment:` entries because the names are per-Bot and therefore not knowable
 * here, and a file of its own rather than `.env` because that one holds the deployment's secrets and
 * the browser container is deliberately not given them.
 */
test("carries per-Bot egress into the computer and the supervisor", () => {
  const compose = composeFile();

  // Both halves: the shared computer reads them itself, and the supervisor passes them on.
  const services = compose.split(/^ {2}(?=\S)/m);
  for (const name of ["agent-computer:", "supervisor:"]) {
    const service = services.find((block) => block.startsWith(name));
    expect(service).toBeDefined();
    expect(service).toContain("egress.env");
  }

  // Optional, because a deployment with no proxy is the ordinary case and must still start.
  expect(compose).toContain("required: false");
});

/**
 * The personal edition's one computer is its one person's (scripts/start.sh sets `COMPUTER_PERSON_ID`), so Record runs
 * in their Bots' browsers there. Anywhere else it is unset, and the shared computer stays nobody's.
 */
test("starts the shared computer as one person's only when told whose it is", () => {
  expect(
    runComposeConfig({ COMPUTER_PERSON_ID: "personal" }).services[
      "agent-computer"
    ]?.environment.COMPUTER_PERSON_ID,
  ).toBe("personal");
  expect(
    runComposeConfig({}).services["agent-computer"]?.environment
      .COMPUTER_PERSON_ID,
  ).toBe("");
});

/**
 * The personal edition's one computer runs the person's own browser beside their Bots, which it knows from the edition
 * (agent-computer's person-access.ts): the edition in `.env` has to reach it, as it reaches the server.
 */
/**
 * A Recorder in the shared computer is handed the laptop's loopback addresses for OpenBot and a local gateway, which in
 * that container are the container: OpenBot Desktop names where each is reached instead, and the computer relays them
 * (agent-computer's loopback-relay.ts). The setting, and the host the gateway's relay names, have to reach it.
 */
test("hands the shared computer the loopback addresses it relays, and this machine by name", () => {
  const computer = runComposeConfig({
    COMPUTER_LOOPBACK_RELAYS:
      "3010=server:3001,14401=host.docker.internal:14401",
  }).services["agent-computer"];
  expect(computer?.environment.COMPUTER_LOOPBACK_RELAYS).toBe(
    "3010=server:3001,14401=host.docker.internal:14401",
  );
  expect(computer?.extra_hosts).toEqual(["host.docker.internal=host-gateway"]);
  expect(
    runComposeConfig({}).services["agent-computer"]?.environment
      .COMPUTER_LOOPBACK_RELAYS,
  ).toBe("");
});

test("tells the shared computer which edition it runs in", () => {
  expect(
    runComposeConfig({ SUPABOTS_EDITION: "personal" }).services[
      "agent-computer"
    ]?.environment.SUPABOTS_EDITION,
  ).toBe("personal");
  expect(
    runComposeConfig({}).services["agent-computer"]?.environment
      .SUPABOTS_EDITION,
  ).toBe("");
});

/**
 * Rootless Podman on Linux gives `host-gateway` an address that is not this machine's loopback, where
 * the person's browser and a local Intelligence listen. OpenBot Desktop sets `SUPABOTS_HOST_GATEWAY`
 * there, to the address its Podman configuration maps to loopback, and every service that calls the
 * host by name takes it.
 */
test("sends host.docker.internal where SUPABOTS_HOST_GATEWAY says", () => {
  const config = runComposeConfig({ SUPABOTS_HOST_GATEWAY: "10.0.2.2" });
  for (const service of ["server", "agent-computer"] as const) {
    expect(config.services[service].extra_hosts).toContain(
      "host.docker.internal=10.0.2.2",
    );
  }
});

/**
 * The default stack is the database and the server, and nothing else: `docker compose up -d` starts
 * those two. The Bot's computer and the supervisor are opt-in behind profiles, and no per-framework
 * Bot, Intelligence stand-in, migrator or worker container remains.
 */
test("starts only the database and the server by default", () => {
  const services = composeServices();

  const always = Object.entries(services)
    .filter(([, service]) => !service.profiles?.length)
    .map(([name]) => name);
  expect(always).toEqual(["postgres", "server"]);
  expect(services["agent-computer"].profiles).toEqual(["computer"]);
  expect(services.supervisor.profiles).toEqual(["supervisor"]);
  for (const retired of [
    "agent-bot",
    "agent-langgraph",
    "agent-langgraph-ts",
    "agent-langgraph-agui",
    "agent-harness",
    "intelligence-lite",
    "migrate",
    "worker",
  ]) {
    expect(Object.keys(services)).not.toContain(retired);
  }
  // Restarted by Docker, because nothing on the host is watching it.
  expect(services.server.restart).toBe("unless-stopped");
});

/**
 * Every address the server is given names a service on its network.
 *
 * `.env` says `127.0.0.1` and `localhost`, which is right for a server on the host and means the
 * container itself inside one. The settings in `environment:` win over that file, so these are what
 * the server actually uses.
 */
test("gives the server container addresses, not the host's loopback", () => {
  const server = composeServices().server;
  const environment = server.environment ?? {};

  expect(server.env_file).toEqual([{ path: "./.env", required: false }]);
  expect(environment).toMatchObject({
    PORT: "3001",
    SERVER_PORT: "3001",
    DATABASE_URL: "postgres://openbot:openbot@postgres:5432/openbot",
    AGENT_COMPUTER_URL: "http://agent-computer:4100",
  });
  for (const [name, value] of Object.entries(environment)) {
    expect(`${name}=${value}`).not.toMatch(/localhost|127\.0\.0\.1|\[::1\]/);
  }
  // Production refuses `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS`, which a local OpenBot needs.
  expect(environment.NODE_ENV).toBe("");
});

/**
 * The supervisor by name unless the deployment says there is none.
 *
 * Unset is every deployment that predates the setting. Set empty is OpenBot Desktop, which runs the
 * personal edition on one computer, and that edition refuses to start with a supervisor.
 */
test("gives the server the supervisor unless the deployment empties it", () => {
  expect(
    runComposeConfig({}).services.server?.environment.COMPUTER_SUPERVISOR_URL,
  ).toBe("http://supervisor:4300");
  const none = runComposeConfig({ COMPUTER_SUPERVISOR_CONTAINER_URL: "" })
    .services.server?.environment;
  expect(none?.COMPUTER_SUPERVISOR_URL ?? "").toBe("");
  expect(none?.AGENT_COMPUTER_URL).toBe("http://agent-computer:4100");
});

test("puts the server beside the database and the Bots' computers, and nothing else on the database's network", () => {
  const services = composeServices();

  expect(services.server.networks).toEqual(["data", "default"]);
  const onData = Object.entries(services)
    .filter(([, service]) => service.networks?.includes("data"))
    .map(([name]) => name);
  expect(onData).toEqual(["postgres", "server"]);
});

test("hands the desktop's host-access token to the server and nothing else", () => {
  const holders = Object.entries(composeServices())
    .filter(([, service]) =>
      Object.keys(service.environment ?? {}).includes(
        "SUPABOTS_DESKTOP_HOST_TOKEN",
      ),
    )
    .map(([name]) => name);

  expect(holders).toEqual(["server"]);
});

test("addresses the server's Bots and endpoints from inside the network", () => {
  const withBots = runComposeConfig({
    MANAGED_AGENT_AG_UI_URL: "http://127.0.0.1:4201/ag-ui",
    PICKED_HARNESS_URL: "http://127.0.0.1:4202/run",
    PICKED_HARNESS_CONTAINER_URL: "http://harness.internal:4202/run",
    OPENAI_BASE_URL: "http://127.0.0.1:3001/api/model-provider/v1",
    OPENAI_CONTAINER_BASE_URL:
      "http://host.docker.internal:3001/api/model-provider/v1",
    INTELLIGENCE_GATEWAY_WS_URL: "ws://localhost:14401",
    INTELLIGENCE_CONTAINER_GATEWAY_WS_URL: "ws://host.docker.internal:14401",
    SUPABOTS_THIS_MACHINE_CONTAINER_HOST: "host.docker.internal",
  });
  expect(withBots.services.server.environment).toMatchObject({
    // How the server reaches an agent the person registered on their own loopback.
    SUPABOTS_THIS_MACHINE_HOST: "host.docker.internal",
    // An external managed Bot is passed through as the deployment names it.
    MANAGED_AGENT_AG_UI_URL: "http://127.0.0.1:4201/ag-ui",
    PICKED_HARNESS_URL: "http://harness.internal:4202/run",
    OPENAI_BASE_URL: "http://host.docker.internal:3001/api/model-provider/v1",
    // The server's own way to the gateway, and the browser's, which is on the host.
    INTELLIGENCE_GATEWAY_WS_URL: "ws://host.docker.internal:14401",
    INTELLIGENCE_BROWSER_GATEWAY_WS_URL: "ws://localhost:14401",
  });

  // No managed Bot stays no managed Bot, and a remote harness keeps its own address.
  const without = runComposeConfig({
    MANAGED_AGENT_AG_UI_URL: "",
    PICKED_HARNESS_URL: "https://agents.example/run",
  });
  expect(without.services.server.environment).toMatchObject({
    SUPABOTS_THIS_MACHINE_HOST: "",
    MANAGED_AGENT_AG_UI_URL: "",
    PICKED_HARNESS_URL: "https://agents.example/run",
  });
});

/**
 * A Google or xAI sign-in is a file the server renews itself, so it reaches the container as the
 * folder it sits in: the renewal writes a sibling and renames it over the original.
 */
test("mounts the model sign-in folder into the server, and only there", () => {
  const services = composeServices();
  const server = services.server;

  expect(server.volumes).toContainEqual({
    type: "bind",
    source: "./.openbot",
    target: "/openbot",
    bind: { create_host_path: false },
  });
  expect(server.environment?.SUPABOTS_MODEL_OAUTH_FILE).toBe(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the unexpanded placeholder is what is asserted.
    "${SUPABOTS_MODEL_OAUTH_FILE:+/openbot/model-oauth.json}",
  );
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the unexpanded placeholder is what is asserted.
  expect(server.user).toBe("${SUPABOTS_SERVER_USER:-1001:1001}");
  for (const [name, service] of Object.entries(services)) {
    if (name === "server") continue;
    expect(JSON.stringify(service.volumes ?? [])).not.toContain(".openbot");
  }
});

/*
 * A Bot's shell runs `ping` on its computer. iputils' ping carries the `cap_net_raw` file
 * capability, and a process cannot exec a file whose capabilities are outside the container's
 * bounding set. Docker's default set has NET_RAW; Podman's (the Desktop's engine on Windows and the
 * default everywhere) does not, so on Windows `ping 8.8.8.8` answered "Operation not permitted",
 * even as root. The computer asks for NET_RAW itself, so both engines give it the same.
 */
test("the computer is given NET_RAW, so ping works on Podman as on Docker", () => {
  const computer = (
    parse(composeFile()) as {
      services: Record<string, { cap_add?: string[]; cap_drop?: string[] }>;
    }
  ).services["agent-computer"];
  expect(computer?.cap_add ?? []).toContain("NET_RAW");
  expect(computer?.cap_drop ?? []).not.toContain("NET_RAW");
});
