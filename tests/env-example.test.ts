import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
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
import { collectEnvAndDepsMetrics } from "../scripts/scorecard/fs-scan";

/**
 * `.env.example` is the concise local quickstart (`<= 60 lines`, `<= 15 vars`).
 * Full production, SSO/OAuth, broker, and enterprise overrides live in `.env.production.example`.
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

test("root .env.example stays a concise local quickstart (<=60 lines, <=15 vars) with .env.production.example beside it", () => {
  const metrics = collectEnvAndDepsMetrics(root);
  expect(metrics.envExampleLines).toBeLessThanOrEqual(60);
  expect(metrics.envExampleVars).toBeLessThanOrEqual(15);
  expect(existsSync(join(root, ".env.production.example"))).toBe(true);
});

test("the example sets no Intelligence address, so the server runs its embedded engine", () => {
  const set = parseEnv(example);
  for (const name of EXTERNAL_INTELLIGENCE)
    expect({ name, value: set[name] }).toEqual({ name, value: undefined });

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
