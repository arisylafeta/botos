import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { type Check, runDoctor } from "../src/commands/doctor.ts";
import { loadStack } from "../src/stack.ts";
import {
  DEPLOYMENT_BODY,
  type FakeRuntime,
  fakeRuntime,
  healthyDocker,
  jsonResponse,
  tempHome,
} from "./helpers.ts";

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

async function setUpHome(extra: string[] = []): Promise<string> {
  const t = tempHome();
  cleanups.push(t.cleanup);
  await main(
    [
      "setup",
      "--yes",
      "--no-start",
      "--home",
      t.home,
      "--api-key",
      "k",
      ...extra,
    ],
    fakeRuntime(),
  );
  return t.home;
}

const running = [
  { Service: "botos", State: "running", Health: "healthy" },
  { Service: "postgres", State: "running", Health: "healthy" },
];

function servingRuntime(
  overrides: Parameters<typeof fakeRuntime>[0] = {},
): FakeRuntime {
  return fakeRuntime({
    docker: healthyDocker(running),
    fetch: (url) =>
      url.endsWith("/health")
        ? new Response("ok")
        : jsonResponse(DEPLOYMENT_BODY),
    ...overrides,
  });
}

const byName = (checks: Check[], name: string) =>
  checks.find((c) => c.name === name);

describe("botos doctor", () => {
  test("a healthy running stack passes every check", async () => {
    const dir = await setUpHome();
    const runtime = servingRuntime();
    const code = await main(["doctor", "--home", dir], runtime);
    expect(code).toBe(0);
    const text = runtime.stdout.join("\n");
    expect(text).toContain("All checks passed.");
    expect(text).toContain("edition team");
    expect(runtime.fetched).toEqual([
      "http://127.0.0.1:3200/health",
      "http://127.0.0.1:3200/api/v2/organizations/default/deployment",
    ]);
  });

  test("no Docker, or Compose v1, fails", async () => {
    const dir = await setUpHome();
    const missing = await runDoctor(
      loadStack(dir),
      fakeRuntime({ docker: () => ({ code: 127, stderr: "ENOENT" }) }),
    );
    expect(byName(missing, "Docker daemon")?.status).toBe("fail");
    expect(byName(missing, "Docker daemon")?.detail).toContain("not installed");
    expect(byName(missing, "Docker Compose")?.status).toBe("fail");

    const old = await runDoctor(
      loadStack(dir),
      fakeRuntime({
        docker: (args) =>
          args[1] === "version" ? { stdout: "1.29.2" } : healthyDocker()(args),
      }),
    );
    expect(byName(old, "Docker Compose")?.detail).toContain("v2 or newer");
  });

  test("a readable .env fails with the chmod to fix it", async () => {
    const dir = await setUpHome();
    chmodSync(join(dir, ".env"), 0o644);
    const checks = await runDoctor(loadStack(dir), servingRuntime());
    expect(byName(checks, ".env permissions")).toMatchObject({
      status: "fail",
    });
    expect(byName(checks, ".env permissions")?.detail).toContain("chmod 600");
  });

  test("no setup at all: .env and compose.yaml are reported missing", async () => {
    const t = tempHome();
    cleanups.push(t.cleanup);
    const runtime = fakeRuntime({ docker: healthyDocker() });
    expect(await main(["doctor", "--home", t.home], runtime)).toBe(1);
    const text = runtime.stdout.join("\n");
    expect(text).toContain(".env");
    expect(text).toContain("not found");
  });

  test("missing keys and a bad KEY_ENCRYPTION_KEY fail; a missing provider key only warns", async () => {
    const dir = await setUpHome();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(dir, ".env"),
      "SUPABOTS_PROVIDER=openai\nKEY_ENCRYPTION_KEY=short\n",
      { mode: 0o600 },
    );
    const checks = await runDoctor(loadStack(dir), servingRuntime());
    expect(byName(checks, "required settings")).toMatchObject({
      status: "fail",
    });
    expect(byName(checks, "required settings")?.detail).toContain(
      "POSTGRES_PASSWORD",
    );
    expect(byName(checks, "KEY_ENCRYPTION_KEY")).toMatchObject({
      status: "fail",
    });
    expect(byName(checks, "model provider")).toMatchObject({ status: "warn" });
  });

  test("accepts both canonical GOOGLE_API_KEY and legacy GEMINI_API_KEY for google", async () => {
    const dir = await setUpHome(["--provider", "google"]);
    const canonical = await runDoctor(loadStack(dir), servingRuntime());
    expect(byName(canonical, "model provider")).toMatchObject({ status: "ok" });
    expect(byName(canonical, "model provider")?.detail).toContain(
      "GOOGLE_API_KEY set",
    );

    const { readFileSync, writeFileSync } = await import("node:fs");
    const envPath = join(dir, ".env");
    const legacyText = readFileSync(envPath, "utf8").replace(
      "GOOGLE_API_KEY=",
      "GEMINI_API_KEY=",
    );
    writeFileSync(envPath, legacyText, { mode: 0o600 });
    const legacy = await runDoctor(loadStack(dir), servingRuntime());
    expect(byName(legacy, "model provider")).toMatchObject({ status: "ok" });
    expect(byName(legacy, "model provider")?.detail).toContain(
      "GEMINI_API_KEY set",
    );

    writeFileSync(
      envPath,
      legacyText.replace(/^GEMINI_API_KEY=.*$/m, "# GOOGLE_API_KEY="),
      { mode: 0o600 },
    );
    const missing = await runDoctor(loadStack(dir), servingRuntime());
    expect(byName(missing, "model provider")).toMatchObject({ status: "warn" });
    expect(byName(missing, "model provider")?.detail).toContain(
      "GOOGLE_API_KEY is empty",
    );
  });

  test("a domain without sign-in fails, because the server would refuse to start", async () => {
    const dir = await setUpHome(["--domain", "bots.example.com"]);
    const checks = await runDoctor(loadStack(dir), servingRuntime());
    expect(byName(checks, "sign-in")).toMatchObject({ status: "fail" });

    const signedIn = await setUpHome([
      "--domain",
      "bots.example.com",
      "--google-client-id",
      "id",
      "--google-client-secret",
      "s",
    ]);
    expect(
      byName(await runDoctor(loadStack(signedIn), servingRuntime()), "sign-in")
        ?.status,
    ).toBe("ok");
  });

  test("a stopped stack warns and checks the port instead of probing", async () => {
    const dir = await setUpHome();
    const free = servingRuntime({ docker: healthyDocker([]) });
    const checks = await runDoctor(loadStack(dir), free);
    expect(byName(checks, "containers")?.status).toBe("warn");
    expect(byName(checks, "port 3200")?.status).toBe("ok");
    expect(free.fetched).toEqual([]);
    expect(
      await main(
        ["doctor", "--home", dir],
        servingRuntime({ docker: healthyDocker([]) }),
      ),
    ).toBe(0);

    const taken = await runDoctor(
      loadStack(dir),
      servingRuntime({ docker: healthyDocker([]), portFree: false }),
    );
    expect(byName(taken, "port 3200")?.status).toBe("fail");
  });

  test("an unhealthy container, a failing /health or a failing deployment route fail", async () => {
    const dir = await setUpHome();
    const unhealthy = await runDoctor(
      loadStack(dir),
      servingRuntime({
        docker: healthyDocker([
          { Service: "botos", State: "running", Health: "unhealthy" },
          { Service: "postgres", State: "running", Health: "healthy" },
        ]),
        fetch: (url) =>
          url.endsWith("/health")
            ? new Response("no", { status: 503 })
            : jsonResponse({}, 500),
      }),
    );
    expect(byName(unhealthy, "containers")?.detail).toContain(
      "botos running/unhealthy",
    );
    expect(byName(unhealthy, "/health")?.status).toBe("fail");
    expect(byName(unhealthy, "deployment")?.detail).toContain("500");
  });

  test("reads Compose's older array output too", async () => {
    const dir = await setUpHome();
    const runtime = servingRuntime({
      docker: (args) =>
        args.includes("ps")
          ? { stdout: JSON.stringify(running) }
          : healthyDocker()(args),
    });
    expect(
      byName(await runDoctor(loadStack(dir), runtime), "containers")?.status,
    ).toBe("ok");
  });

  test("works against a real HTTP server on loopback", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new URL(request.url).pathname === "/health"
          ? new Response("ok")
          : Response.json(DEPLOYMENT_BODY),
    });
    try {
      const dir = await setUpHome(["--port", String(server.port)]);
      const { nodeRuntime } = await import("../src/runtime.ts");
      const runtime = {
        ...nodeRuntime(),
        run: fakeRuntime({ docker: healthyDocker(running) }).run,
      };
      const checks = await runDoctor(loadStack(dir), runtime);
      expect(byName(checks, "/health")?.status).toBe("ok");
      expect(byName(checks, "deployment")?.detail).toContain(
        "built-in Bots: yes",
      );
    } finally {
      server.stop(true);
    }
  });
});

describe("the other commands", () => {
  test("need a setup first", async () => {
    const t = tempHome();
    cleanups.push(t.cleanup);
    for (const command of ["up", "down", "status", "logs", "update"]) {
      const runtime = fakeRuntime();
      expect(await main([command, "--home", t.home], runtime)).toBe(1);
      expect(runtime.stderr.join("\n")).toContain("botos setup");
    }
  });

  test("down, logs, update and status drive docker compose in SUPABOTS_HOME", async () => {
    const dir = await setUpHome();
    const runtime = servingRuntime();
    await main(["down", "--home", dir], runtime);
    await main(["logs", "botos", "--tail", "20", "--home", dir], runtime);
    await main(["logs", "--no-follow", "--home", dir], runtime);
    await main(["update", "--home", dir], runtime);
    const compose = runtime.calls
      .filter((c) => c.inherit)
      .map((c) => c.args.slice(5).join(" "));
    expect(compose).toEqual([
      "down",
      "logs -f --tail=20 botos",
      "logs --tail=100",
      "pull",
      "up -d --remove-orphans",
    ]);

    const status = servingRuntime();
    expect(await main(["status", "--home", dir], status)).toBe(0);
    const text = status.stdout.join("\n");
    expect(text).toContain("botos");
    expect(text).toContain("Health:     ok");
    expect(text).toContain("edition team");
  });

  test("update rebuilds instead of pulling when a source checkout is configured", async () => {
    const repo = join(import.meta.dir, "..", "..");
    const dir = await setUpHome(["--source", repo]);
    const runtime = servingRuntime();
    expect(await main(["update", "--home", dir], runtime)).toBe(0);
    expect(
      runtime.calls
        .filter((c) => c.inherit)
        .map((c) => c.args.slice(5).join(" ")),
    ).toEqual(["build --pull", "up -d --remove-orphans"]);
  });

  test("up reports a stack that never becomes healthy, and a failed compose exit", async () => {
    const dir = await setUpHome();
    const unhealthy = fakeRuntime({
      fetch: () => new Response("no", { status: 503 }),
    });
    expect(await main(["up", "--timeout", "0", "--home", dir], unhealthy)).toBe(
      1,
    );
    expect(unhealthy.stderr.join("\n")).toContain("did not become healthy");

    const failing = fakeRuntime({ inheritCode: () => 18 });
    expect(await main(["up", "--home", dir], failing)).toBe(18);
  });
});
