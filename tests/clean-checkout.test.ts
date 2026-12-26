import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The example package must load before a fresh checkout has a .env file. */

const root = join(import.meta.dir, "..");

describe("a clone that has only run bun install", () => {
  test("can read the example tenant package with nothing set", () => {
    // Any `${VAR}` referenced in examples/fintech/agents.yaml must have a `:-` fallback
    // so a fresh clone with zero `.env` vars loads cleanly.
    const agents = readFileSync(
      join(root, "examples/fintech/agents.yaml"),
      "utf8",
    );
    expect(agents).toContain("general-assistant");
    const referenced = [
      ...agents.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)([^}]*)\}/g),
    ];

    for (const [, name, rest] of referenced) {
      expect(
        rest?.startsWith(":-"),
        `[Missing fallback for \${${name}} in examples/fintech/agents.yaml] — Fresh clones have no .env — Fix: use \${${name}:-default}`,
      ).toBe(true);
    }

    // `pretest` runs `scripts/generate-app-config.ts` with zero `.env` vars.
    const proc = Bun.spawnSync(
      [process.execPath, join(root, "scripts/generate-app-config.ts")],
      {
        cwd: root,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(0);
  });
});
