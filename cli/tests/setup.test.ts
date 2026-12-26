import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/args.ts";
import { main } from "../src/cli.ts";
import { configFromArgs } from "../src/commands/setup.ts";
import { parseEnv } from "../src/env-file.ts";
import {
  fakeRuntime,
  healthyDocker,
  jsonResponse,
  scriptedPrompter,
  tempHome,
} from "./helpers.ts";

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

function home() {
  const t = tempHome();
  cleanups.push(t.cleanup);
  return t.home;
}

const mode = (path: string) => statSync(path).mode & 0o777;

describe("botos setup --yes", () => {
  test("writes .env (0600) and compose.yaml, and never prints a secret", async () => {
    const dir = home();
    const runtime = fakeRuntime({ docker: healthyDocker() });
    const code = await main(
      [
        "setup",
        "--yes",
        "--no-start",
        "--home",
        dir,
        "--api-key",
        "sk-ant-TOPSECRET",
      ],
      runtime,
    );
    expect(code).toBe(0);

    const envPath = join(dir, ".env");
    expect(mode(envPath)).toBe(0o600);
    expect(mode(dir)).toBe(0o700);
    expect(existsSync(join(dir, "compose.yaml"))).toBe(true);
    expect(existsSync(join(dir, "Caddyfile"))).toBe(false);

    const env = parseEnv(readFileSync(envPath, "utf8"));
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-TOPSECRET");
    const printed = [...runtime.stdout, ...runtime.stderr].join("\n");
    for (const secret of [
      env.ANTHROPIC_API_KEY,
      env.POSTGRES_PASSWORD,
      env.KEY_ENCRYPTION_KEY,
    ]) {
      expect(printed).not.toContain(secret as string);
    }
    expect(printed).toContain("ANTHROPIC_API_KEY configured");
    // --no-start: Docker was only asked for its version.
    expect(runtime.calls.filter((c) => c.inherit)).toEqual([]);
  });

  test("tightens an existing .env that was world-readable", async () => {
    const dir = home();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), "POSTGRES_PASSWORD=keep\n", {
      mode: 0o644,
    });
    chmodSync(join(dir, ".env"), 0o644);
    await main(["setup", "--yes", "--no-start", "--home", dir], fakeRuntime());
    expect(mode(join(dir, ".env"))).toBe(0o600);
  });

  test("a re-run keeps the secrets and settings, and only changes what the flags say", async () => {
    const dir = home();
    const runtime = fakeRuntime();
    await main(
      [
        "setup",
        "--yes",
        "--no-start",
        "--home",
        dir,
        "--api-key",
        "k1",
        "--port",
        "4100",
        "--with-computer",
      ],
      runtime,
    );
    const first = parseEnv(readFileSync(join(dir, ".env"), "utf8"));

    await main(
      [
        "setup",
        "--yes",
        "--no-start",
        "--home",
        dir,
        "--model",
        "claude-opus-5-5",
      ],
      runtime,
    );
    const second = parseEnv(readFileSync(join(dir, ".env"), "utf8"));

    expect(second.POSTGRES_PASSWORD).toBe(first.POSTGRES_PASSWORD as string);
    expect(second.KEY_ENCRYPTION_KEY).toBe(first.KEY_ENCRYPTION_KEY as string);
    expect(second.COMPUTER_TOKEN).toBe(first.COMPUTER_TOKEN as string);
    expect(second.ANTHROPIC_API_KEY).toBe("k1");
    expect(second.SUPABOTS_HTTP_PORT).toBe("4100");
    expect(second.COMPOSE_PROFILES).toBe("computer");
    expect(second.SUPABOTS_MODEL).toBe("claude-opus-5-5");

    await main(
      ["setup", "--yes", "--no-start", "--home", dir, "--no-with-computer"],
      runtime,
    );
    expect(
      parseEnv(readFileSync(join(dir, ".env"), "utf8")).COMPOSE_PROFILES,
    ).toBe("");
  });

  test("switching provider never carries the old vendor's key or model across", async () => {
    const dir = home();
    const runtime = fakeRuntime();
    await main(
      [
        "setup",
        "--yes",
        "--no-start",
        "--home",
        dir,
        "--api-key",
        "ant",
        "--model",
        "m",
      ],
      runtime,
    );
    await main(
      ["setup", "--yes", "--no-start", "--home", dir, "--provider", "openai"],
      runtime,
    );
    const env = parseEnv(readFileSync(join(dir, ".env"), "utf8"));
    expect(env.SUPABOTS_PROVIDER).toBe("openai");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.SUPABOTS_MODEL).toBeUndefined();
  });

  test("takes the key from the shell environment (canonical GOOGLE_API_KEY and GEMINI_API_KEY fallback)", () => {
    const dir = home();
    const canonical = configFromArgs(
      parseArgs(["setup", "--provider", "google"]),
      { env: { GOOGLE_API_KEY: "from-google-env" } },
      {},
      dir,
    );
    expect(canonical.provider).toBe("google");
    expect(canonical.credential).toBe("from-google-env");

    const fallback = configFromArgs(
      parseArgs(["setup", "--provider", "gemini"]),
      { env: { GEMINI_API_KEY: "from-gemini-env" } },
      {},
      dir,
    );
    expect(fallback.provider).toBe("google");
    expect(fallback.credential).toBe("from-gemini-env");

    const preferred = configFromArgs(
      parseArgs(["setup", "--provider", "google"]),
      {
        env: {
          GOOGLE_API_KEY: "canonical-key",
          GEMINI_API_KEY: "legacy-key",
        },
      },
      {},
      dir,
    );
    expect(preferred.credential).toBe("canonical-key");
  });

  test("upgrades an existing .env with legacy GEMINI_API_KEY to canonical GOOGLE_API_KEY", async () => {
    const dir = home();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, ".env"),
      "SUPABOTS_PROVIDER=google\nGEMINI_API_KEY=legacy-google-key\n",
      { mode: 0o600 },
    );
    const code = await main(
      ["setup", "--yes", "--no-start", "--home", dir],
      fakeRuntime(),
    );
    expect(code).toBe(0);
    const env = parseEnv(readFileSync(join(dir, ".env"), "utf8"));
    expect(env.SUPABOTS_PROVIDER).toBe("google");
    expect(env.GOOGLE_API_KEY).toBe("legacy-google-key");
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  test("claude-oauth is recognised again from an existing .env", () => {
    const config = configFromArgs(
      parseArgs(["setup"]),
      { env: {} },
      { SUPABOTS_PROVIDER: "anthropic", CLAUDE_CODE_OAUTH_TOKEN: "oat" },
      "/x",
    );
    expect(config.provider).toBe("claude-oauth");
    expect(config.credential).toBe("oat");
  });

  test("a domain writes a Caddyfile, and without sign-in does not try to start", async () => {
    const dir = home();
    const runtime = fakeRuntime({ docker: healthyDocker() });
    const code = await main(
      ["setup", "--yes", "--home", dir, "--domain", "bots.example.com"],
      runtime,
    );
    expect(code).toBe(0);
    expect(readFileSync(join(dir, "Caddyfile"), "utf8")).toContain(
      "bots.example.com {",
    );
    expect(runtime.stdout.join("\n")).toContain("needs a sign-in provider");
    expect(runtime.calls.filter((c) => c.inherit)).toEqual([]);
  });

  test("rejects a bad provider, port or source before writing anything", async () => {
    const dir = home();
    for (const argv of [
      ["--provider", "nope"],
      ["--port", "99999"],
      ["--source", "/definitely/not/here"],
      ["--domain", "not a domain"],
    ]) {
      const runtime = fakeRuntime();
      expect(
        await main(["setup", "--yes", "--home", dir, ...argv], runtime),
      ).toBe(1);
      expect(runtime.stderr.join("\n")).toMatch(/✖/);
    }
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("without --no-start: compose up, wait for /health, print the URL", async () => {
    const dir = home();
    let healthCalls = 0;
    const runtime = fakeRuntime({
      docker: healthyDocker(),
      fetch: (url) => {
        if (url.endsWith("/health")) {
          healthCalls++;
          return new Response("starting", {
            status: healthCalls < 3 ? 503 : 200,
          });
        }
        return jsonResponse({});
      },
    });
    const code = await main(
      ["setup", "--yes", "--home", dir, "--port", "3999"],
      runtime,
    );
    expect(code).toBe(0);
    const up = runtime.calls.find((c) => c.inherit);
    expect(up?.args).toEqual([
      "compose",
      "--project-directory",
      dir,
      "-f",
      join(dir, "compose.yaml"),
      "up",
      "-d",
      "--remove-orphans",
    ]);
    expect(healthCalls).toBe(3);
    expect(runtime.stdout.join("\n")).toContain(
      "BotOS is up: http://127.0.0.1:3999",
    );
  });

  test("refuses to start when Docker is missing, but keeps the files it wrote", async () => {
    const dir = home();
    const runtime = fakeRuntime({
      docker: () => ({ code: 127, stderr: "spawn docker ENOENT" }),
    });
    expect(await main(["setup", "--yes", "--home", dir], runtime)).toBe(1);
    expect(existsSync(join(dir, ".env"))).toBe(true);
    expect(runtime.stderr.join("\n")).toContain("Docker");
  });
});

describe("the interactive wizard", () => {
  test("asks for provider, key, model, location, port and computer, then writes them", async () => {
    const dir = home();
    const { prompter, asked } = scriptedPrompter([
      4, // provider: openrouter
      "sk-or-WIZARD", // key (hidden)
      "", // model: default
      1, // public domain
      "https://bots.example.com", // domain
      "gid", // google client id
      "gsecret", // google client secret (hidden)
      "4321", // port
      true, // agent computer
      false, // start now
    ]);
    const runtime = fakeRuntime({ docker: healthyDocker(), interactive: true });
    const code = await main(["setup", "--home", dir], runtime, {
      prompter: () => prompter,
    });
    expect(code).toBe(0);
    expect(asked).toHaveLength(10);

    const env = parseEnv(readFileSync(join(dir, ".env"), "utf8"));
    expect(env.SUPABOTS_PROVIDER).toBe("openrouter");
    expect(env.OPENROUTER_API_KEY).toBe("sk-or-WIZARD");
    expect(env.SUPABOTS_MODEL).toBeUndefined();
    expect(env.SUPABOTS_DOMAIN).toBe("bots.example.com");
    expect(env.GOOGLE_OAUTH_CLIENT_ID).toBe("gid");
    expect(env.GOOGLE_OAUTH_CLIENT_SECRET).toBe("gsecret");
    expect(env.SUPABOTS_HTTP_PORT).toBe("4321");
    expect(env.COMPOSE_PROFILES).toBe("caddy,computer");
    expect(runtime.stdout.join("\n")).not.toContain("sk-or-WIZARD");
    expect(runtime.stdout.join("\n")).not.toContain("gsecret");
  });

  test("ollama asks for its URL instead of a key; --yes skips the wizard entirely", async () => {
    const dir = home();
    const { prompter, asked } = scriptedPrompter([
      5,
      "http://10.0.0.5:11434/v1",
      "llama3.2",
      0,
      "",
      false,
      false,
    ]);
    await main(["setup", "--home", dir], fakeRuntime({ interactive: true }), {
      prompter: () => prompter,
    });
    const env = parseEnv(readFileSync(join(dir, ".env"), "utf8"));
    expect(env.SUPABOTS_PROVIDER).toBe("ollama");
    expect(env.OLLAMA_BASE_URL).toBe("http://10.0.0.5:11434/v1");
    expect(env.SUPABOTS_MODEL).toBe("llama3.2");
    expect(env.SUPABOTS_SINGLE_USER).toBe("true");
    expect(asked.some((q) => q.includes("Ollama URL"))).toBe(true);

    const untouched = scriptedPrompter([]);
    expect(
      await main(
        ["setup", "--yes", "--no-start", "--home", dir],
        fakeRuntime({ interactive: true }),
        {
          prompter: () => untouched.prompter,
        },
      ),
    ).toBe(0);
    expect(untouched.asked).toEqual([]);
  });
});
