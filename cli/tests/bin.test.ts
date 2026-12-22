/**
 * The published artifact: `dist/index.js`, built the way `npm pack` ships it and run under Node,
 * which is what `npx botos` does.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { parseEnv } from "../src/env-file.ts";

const cliDir = join(import.meta.dir, "..");
const bin = join(cliDir, "dist", "index.js");
let scratch: string;

// A clean environment: no provider keys from the developer's shell, no SUPABOTS_HOME.
const childEnv = { PATH: process.env.PATH ?? "", HOME: tmpdir() };

function botos(...args: string[]) {
  const result = spawnSync("node", [bin, ...args], {
    encoding: "utf8",
    env: childEnv,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

beforeAll(() => {
  const build = spawnSync("bun", ["run", "build"], {
    cwd: cliDir,
    encoding: "utf8",
  });
  if (build.status !== 0) throw new Error(`build failed:\n${build.stderr}`);
  scratch = mkdtempSync(join(tmpdir(), "botos-bin-"));
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("dist/index.js under node", () => {
  test("is an executable with a node shebang", () => {
    expect(readFileSync(bin, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(
      true,
    );
    expect(statSync(bin).mode & 0o111).not.toBe(0);
  });

  test("imports nothing outside Node's built-ins", () => {
    const source = readFileSync(bin, "utf8");
    const specifiers = [
      ...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
    ].map((m) => m[1] as string);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) expect(specifier).toMatch(/^node:/);
  });

  test("--help and --version", () => {
    const help = botos("--help");
    expect(help.code).toBe(0);
    for (const command of [
      "setup",
      "up",
      "down",
      "status",
      "logs",
      "update",
      "doctor",
    ]) {
      expect(help.stdout).toContain(command);
    }
    expect(botos("--version").stdout.trim()).toBe(pkg.version);
  });

  test("an unknown command exits 1 with a pointer to --help", () => {
    const result = botos("frobnicate");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("botos --help");
  });

  test("setup --yes --no-start --home <tmp> writes a private .env and a compose file", () => {
    const home = join(scratch, "home");
    const result = botos(
      "setup",
      "--yes",
      "--no-start",
      "--home",
      home,
      "--provider",
      "openai",
      "--api-key",
      "sk-BINSECRET",
      "--with-computer",
    );
    expect(result.code).toBe(0);
    expect(statSync(join(home, ".env")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(home, "compose.yaml"))).toBe(true);

    const env = parseEnv(readFileSync(join(home, ".env"), "utf8"));
    expect(env.OPENAI_API_KEY).toBe("sk-BINSECRET");
    for (const secret of [
      "sk-BINSECRET",
      env.POSTGRES_PASSWORD,
      env.KEY_ENCRYPTION_KEY,
      env.COMPUTER_TOKEN,
    ]) {
      expect(result.stdout + result.stderr).not.toContain(secret as string);
    }
  });

  test("doctor on an empty home explains what is missing and exits 1", () => {
    const result = botos("doctor", "--home", join(scratch, "empty"));
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("botos setup");
  });
});
