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
 * The default Intelligence is the server's own embedded engine (server/src/threads/), which runs
 * when no external address is set. So the example sets none, and names the managed service nowhere
 * a reader would take it from.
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

const EXTERNAL_INTELLIGENCE = [
  "INTELLIGENCE_API_URL",
  "INTELLIGENCE_GATEWAY_WS_URL",
  "INTELLIGENCE_CONTAINER_API_URL",
  "INTELLIGENCE_CONTAINER_GATEWAY_WS_URL",
  "CPK_INTELLIGENCE_API_KEY",
];

test("the example sets no Intelligence address, so the server runs its embedded engine", () => {
  const set = parseEnv(example);
  for (const name of EXTERNAL_INTELLIGENCE)
    expect({ name, value: set[name] }).toEqual({ name, value: undefined });

  // Each is still documented once, so the line somebody uncomments is the line every reader takes.
  for (const name of EXTERNAL_INTELLIGENCE)
    expect({
      name,
      written: lines.filter((line) => line.startsWith(`# ${name}=`)).length,
    }).toEqual({ name, written: 1 });

  // A managed address is never a setting, only ever a comment.
  expect(
    lines.filter(
      (line) => HOSTED.test(line) && !line.trimStart().startsWith("#"),
    ),
  ).toEqual([]);
});

test("Compose runs no Intelligence beside the server and names none by default", () => {
  const services = (
    parse(composeText) as {
      services: Record<string, { environment?: Record<string, string> }>;
    }
  ).services;
  expect(Object.keys(services)).not.toContain("intelligence-lite");
  const environment = services.server?.environment ?? {};
  expect(environment.INTELLIGENCE_API_URL).toBe(
    `${"$"}{INTELLIGENCE_CONTAINER_API_URL:-${"$"}{INTELLIGENCE_API_URL:-}}`,
  );
  expect(environment.INTELLIGENCE_GATEWAY_WS_URL).toBe(
    `${"$"}{INTELLIGENCE_CONTAINER_GATEWAY_WS_URL:-${"$"}{INTELLIGENCE_GATEWAY_WS_URL:-}}`,
  );
  expect(composeText).not.toContain("openbot-dev-intelligence-key");
});

/**
 * The real path for a server in a container: Compose reads a copy of the example as `.env`, and the
 * server is handed no Intelligence address, which is what boots the embedded engine.
 */
test.skipIf(!compose)(
  "a copy of the example hands the server's container no Intelligence address",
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
      expect(handed.INTELLIGENCE_API_URL ?? "").toBe("");
      expect(handed.INTELLIGENCE_GATEWAY_WS_URL ?? "").toBe("");
      expect(handed.CPK_INTELLIGENCE_API_KEY ?? "").toBe("");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);

/**
 * A line for a setting nothing reads hands somebody a setting nothing reads. This one is read by
 * this fork's Compose file, so where the example lists it, Compose must hand it on.
 */
test("the example lists no setting that nothing reads", () => {
  for (const name of ["WORKER_SHARED_SECRET"])
    if (example.includes(name))
      expect({ name, read: composeText.includes(`\${${name}`) }).toEqual({
        name,
        read: true,
      });
});
