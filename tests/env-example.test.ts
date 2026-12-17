import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { parse } from "yaml";

/**
 * `.env.example` is what a fresh clone copies to `.env`, so what it sets is the default.
 *
 * In this fork the default Intelligence is intelligence-lite, which docker-compose.yml runs beside
 * the database. The example names its published loopback port for a host process
 * (`scripts/start.sh` runs the server on the host with `--env-file=../.env`) and its service name
 * for the server container, and names the managed service nowhere a reader would take it from.
 */

const root = join(import.meta.dir, "..");
const example = readFileSync(join(root, ".env.example"), "utf8");
const lines = example.split("\n");
const composeText = readFileSync(join(root, "docker-compose.yml"), "utf8");

const HOSTED = /intelligence\.copilotkit\.ai/;

const compose =
  spawnSync("docker", ["compose", "version"], {
    stdio: "ignore",
  }).status === 0;

test("the example points at no managed Intelligence, and at intelligence-lite until somebody chooses otherwise", () => {
  const set = parseEnv(example);
  expect(set.INTELLIGENCE_API_URL).toBe("http://127.0.0.1:7100");
  expect(set.INTELLIGENCE_GATEWAY_WS_URL).toBe("ws://127.0.0.1:7100");
  expect(set.INTELLIGENCE_CONTAINER_API_URL).toBe(
    "http://intelligence-lite:7100",
  );
  expect(set.INTELLIGENCE_CONTAINER_GATEWAY_WS_URL).toBe(
    "ws://intelligence-lite:7100",
  );

  // Each is written once, so the line somebody edits is the line every reader takes.
  for (const name of [
    "INTELLIGENCE_API_URL",
    "INTELLIGENCE_GATEWAY_WS_URL",
    "INTELLIGENCE_CONTAINER_API_URL",
    "INTELLIGENCE_CONTAINER_GATEWAY_WS_URL",
    "CPK_INTELLIGENCE_API_KEY",
  ])
    expect({
      name,
      written: lines.filter((line) => line.startsWith(`${name}=`)).length,
    }).toEqual({ name, written: 1 });

  // A managed address is never a setting, only ever a comment.
  expect(
    lines.filter(
      (line) => HOSTED.test(line) && !line.trimStart().startsWith("#"),
    ),
  ).toEqual([]);
});

test("the example's addresses and key are the ones Compose runs intelligence-lite with", () => {
  const services = (
    parse(composeText) as {
      services: Record<
        string,
        { ports?: string[]; environment?: Record<string, string> }
      >;
    }
  ).services;
  const lite = services["intelligence-lite"];
  expect(lite?.environment?.PORT).toBe("7100");
  // The loopback port a host process reaches it on, at the default the example names.
  expect(lite?.ports).toContain(
    `127.0.0.1:${"$"}{INTELLIGENCE_PORT:-7100}:7100`,
  );
  // The development key Compose falls back to, so a copy of the example and a bare
  // `docker compose up` agree until somebody replaces it.
  expect(parseEnv(example).CPK_INTELLIGENCE_API_KEY).toBe(
    "openbot-dev-intelligence-key",
  );
  expect(lite?.environment?.INTELLIGENCE_API_KEY).toContain(
    ":-openbot-dev-intelligence-key",
  );
});

/**
 * The real path for a server in a container: Compose reads a copy of the example as `.env`, and the
 * server's environment names intelligence-lite by service, never the loopback port, which inside
 * that container is the container itself.
 */
test.skipIf(!compose)(
  "addresses in a copy of the example reach the server's container by service name",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "openbot-env-example-"));
    try {
      writeFileSync(join(directory, "docker-compose.yml"), composeText);
      writeFileSync(join(directory, ".env"), example);
      mkdirSync(join(directory, ".openbot"));
      const result = spawnSync(
        "docker",
        [
          "compose",
          "--project-directory",
          directory,
          "--profile",
          "openbot",
          "config",
          "--format",
          "json",
        ],
        {
          cwd: directory,
          env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(0);
      const handed = (
        JSON.parse(result.stdout) as {
          services: { server: { environment: Record<string, string> } };
        }
      ).services.server.environment;
      expect(handed.INTELLIGENCE_API_URL).toBe("http://intelligence-lite:7100");
      expect(handed.INTELLIGENCE_GATEWAY_WS_URL).toBe(
        "ws://intelligence-lite:7100",
      );
      expect(handed.CPK_INTELLIGENCE_API_KEY).toBe(
        "openbot-dev-intelligence-key",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);

/**
 * A line for a setting nothing reads hands somebody a setting nothing reads. These two are read by
 * this fork's Compose file (the routines worker, the LangGraph Bot), so where the example lists
 * them, Compose must hand them on.
 */
test("the example lists no setting that nothing reads", () => {
  for (const name of ["BOT_REASONING_EFFORT", "WORKER_SHARED_SECRET"])
    if (example.includes(name))
      expect({ name, read: composeText.includes(`\${${name}`) }).toEqual({
        name,
        read: true,
      });
});
