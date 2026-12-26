import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/args.ts";
import {
  DEFAULT_COMPUTER_IMAGE,
  DEFAULT_IMAGE,
  generateSecrets,
  normalizeDomain,
  PROVIDER_IDS,
  PROVIDERS,
  parsePort,
  resolveHome,
  resolveSecrets,
  type SetupConfig,
} from "../src/config.ts";
import { formatEnvValue, parseEnv, renderEnv } from "../src/env-file.ts";

const secrets = {
  POSTGRES_PASSWORD: "a".repeat(64),
  KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  BETTER_AUTH_SECRET: "b".repeat(43),
  COMPUTER_TOKEN: "c".repeat(64),
};

function config(overrides: Partial<SetupConfig> = {}): SetupConfig {
  return {
    home: "/tmp/botos",
    provider: "anthropic",
    port: 3200,
    image: DEFAULT_IMAGE,
    computerImage: DEFAULT_COMPUTER_IMAGE,
    withComputer: false,
    ...overrides,
  };
}

describe("generated secrets", () => {
  test("are 32 random bytes each, in the encodings the stack needs", () => {
    const a = generateSecrets();
    const b = generateSecrets();
    expect(a.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(a.KEY_ENCRYPTION_KEY, "base64")).toHaveLength(32);
    expect(Buffer.from(a.BETTER_AUTH_SECRET, "base64url")).toHaveLength(32);
    expect(a.COMPUTER_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(a.POSTGRES_PASSWORD).not.toBe(b.POSTGRES_PASSWORD);
    expect(a.KEY_ENCRYPTION_KEY).not.toBe(b.KEY_ENCRYPTION_KEY);
  });

  test("an existing .env's secrets survive a re-run; missing ones are generated", () => {
    const kept = resolveSecrets({
      POSTGRES_PASSWORD: "existing-pw",
      KEY_ENCRYPTION_KEY: "existing-kek",
    });
    expect(kept.POSTGRES_PASSWORD).toBe("existing-pw");
    expect(kept.KEY_ENCRYPTION_KEY).toBe("existing-kek");
    expect(kept.COMPUTER_TOKEN).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("renderEnv", () => {
  const credentialFor = {
    anthropic: ["ANTHROPIC_API_KEY", "anthropic"],
    "claude-oauth": ["CLAUDE_CODE_OAUTH_TOKEN", "anthropic"],
    google: ["GOOGLE_API_KEY", "google"],
    openai: ["OPENAI_API_KEY", "openai"],
    openrouter: ["OPENROUTER_API_KEY", "openrouter"],
  } as const;

  test("google exposes canonical GOOGLE_API_KEY with GEMINI_API_KEY fallback", () => {
    expect(PROVIDERS.google.credentialKey).toBe("GOOGLE_API_KEY");
    expect(PROVIDERS.google.credentialEnvKeys).toEqual([
      "GOOGLE_API_KEY",
      "GEMINI_API_KEY",
    ]);
  });

  for (const provider of PROVIDER_IDS) {
    test(`${provider}: names the runtime provider and its credential`, () => {
      const env = parseEnv(
        renderEnv(
          config({ provider, credential: "key-123", model: "some-model" }),
          secrets,
        ),
      );
      expect(env.SUPABOTS_PROVIDER).toBe(PROVIDERS[provider].runtimeProvider);
      expect(env.SUPABOTS_MODEL).toBe("some-model");
      if (provider === "ollama") {
        expect(env.OLLAMA_BASE_URL).toBe(
          "http://host.docker.internal:11434/v1",
        );
        expect(
          Object.keys(env).filter((k) => /_API_KEY$|_OAUTH_TOKEN$/.test(k)),
        ).toEqual([]);
      } else {
        const [key, runtimeProvider] = credentialFor[provider];
        expect(env[key]).toBe("key-123");
        expect(env.SUPABOTS_PROVIDER).toBe(runtimeProvider);
        // Exactly one provider credential, so the server cannot infer a different provider.
        expect(
          Object.keys(env).filter((k) => /_API_KEY$|_OAUTH_TOKEN$/.test(k)),
        ).toEqual([key]);
      }
      expect(env.POSTGRES_PASSWORD).toBe(secrets.POSTGRES_PASSWORD);
      expect(env.KEY_ENCRYPTION_KEY).toBe(secrets.KEY_ENCRYPTION_KEY);
      expect(env.COPILOTKIT_TELEMETRY_DISABLED).toBe("true");
      expect(env.SUPABOTS_SINGLE_USER).toBe("true");
      expect(env.SUPABOTS_HTTP_PORT).toBe("3200");
      expect(env.COMPOSE_PROFILES).toBe("");
    });
  }

  test("a missing key leaves a commented placeholder rather than an empty value", () => {
    const text = renderEnv(config({ provider: "openai" }), secrets);
    expect(parseEnv(text).OPENAI_API_KEY).toBeUndefined();
    expect(text).toContain("# OPENAI_API_KEY=");
  });

  test("a domain drops single-user and turns on caddy; sign-in is active only with a Google client", () => {
    const without = parseEnv(
      renderEnv(config({ domain: "bots.example.com" }), secrets),
    );
    expect(without.SUPABOTS_SINGLE_USER).toBeUndefined();
    expect(without.SUPABOTS_PUBLIC_URL).toBe("https://bots.example.com");
    expect(without.SUPABOTS_DOMAIN).toBe("bots.example.com");
    expect(without.COMPOSE_PROFILES).toBe("caddy");
    // Half a sign-in config makes the server refuse to start, so none of it is active yet.
    expect(without.BETTER_AUTH_SECRET).toBeUndefined();
    expect(without.BETTER_AUTH_URL).toBeUndefined();

    const withSignIn = parseEnv(
      renderEnv(
        config({
          domain: "bots.example.com",
          googleClientId: "id",
          googleClientSecret: "sec",
        }),
        secrets,
      ),
    );
    expect(withSignIn.BETTER_AUTH_URL).toBe("https://bots.example.com");
    expect(withSignIn.BETTER_AUTH_SECRET).toBe(secrets.BETTER_AUTH_SECRET);
    expect(withSignIn.GOOGLE_OAUTH_CLIENT_ID).toBe("id");
    expect(withSignIn.GOOGLE_OAUTH_CLIENT_SECRET).toBe("sec");
  });

  test("--with-computer turns on the computer profile and wires its token", () => {
    const env = parseEnv(
      renderEnv(
        config({ withComputer: true, domain: "a.example.com" }),
        secrets,
      ),
    );
    expect(env.COMPOSE_PROFILES).toBe("caddy,computer");
    expect(env.AGENT_COMPUTER_URL).toBe("http://agent-computer:4100");
    expect(env.COMPUTER_TOKEN).toBe(secrets.COMPUTER_TOKEN);
    expect(
      parseEnv(renderEnv(config(), secrets)).COMPUTER_TOKEN,
    ).toBeUndefined();
  });

  test("records a local source checkout and a custom image", () => {
    const env = parseEnv(
      renderEnv(
        config({ source: "/src/botos", image: "me/botos:dev" }),
        secrets,
      ),
    );
    expect(env.SUPABOTS_SOURCE).toBe("/src/botos");
    expect(env.SUPABOTS_IMAGE).toBe("me/botos:dev");
  });
});

describe(".env values", () => {
  test("plain when safe, single-quoted (literal for Compose) when not", () => {
    expect(formatEnvValue("K", "abc+/=")).toBe("abc+/=");
    expect(formatEnvValue("K", "has $dollar")).toBe("'has $dollar'");
    expect(formatEnvValue("K", "a#b")).toBe("'a#b'");
    expect(() => formatEnvValue("K", "it's")).toThrow(CliError);
    expect(() => formatEnvValue("K", "a\nb")).toThrow(CliError);
  });

  test("parseEnv reads what renderEnv writes, plus quotes, comments and export", () => {
    expect(
      parseEnv(
        `# c\nA=1\nexport B=two\nC='lit $x'\nD="q"\nE=v # trailing\n  \nnot a line\n`,
      ),
    ).toEqual({ A: "1", B: "two", C: "lit $x", D: "q", E: "v" });
  });
});

describe("inputs", () => {
  test("ports", () => {
    expect(parsePort(undefined)).toBe(3200);
    expect(parsePort("8080")).toBe(8080);
    for (const bad of ["0", "65536", "80a", "-1", "1.5"]) {
      expect(() => parsePort(bad)).toThrow(CliError);
    }
  });

  test("domains: bare hosts, with a pasted scheme forgiven", () => {
    expect(normalizeDomain("Bots.Example.com")).toBe("bots.example.com");
    expect(normalizeDomain("https://bots.example.com/")).toBe(
      "bots.example.com",
    );
    expect(normalizeDomain("")).toBeUndefined();
    expect(normalizeDomain(undefined)).toBeUndefined();
    for (const bad of [
      "localhost",
      "bots example.com",
      "bots.example.com/path",
      "-a.com",
    ]) {
      expect(() => normalizeDomain(bad)).toThrow(CliError);
    }
  });

  test("home: --home, then SUPABOTS_HOME, then ~/.botos", () => {
    expect(resolveHome("/x", { SUPABOTS_HOME: "/y" })).toBe("/x");
    expect(resolveHome(undefined, { SUPABOTS_HOME: "/y" })).toBe("/y");
    expect(resolveHome(undefined, {})).toBe(join(homedir(), ".botos"));
    expect(resolveHome("~/b", {})).toBe(join(homedir(), "b"));
    expect(resolveHome("rel", {}, "/base")).toBe("/base/rel");
  });
});
