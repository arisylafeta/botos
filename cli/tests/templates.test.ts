import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { renderCaddyfile, renderCompose } from "../src/templates.ts";

type Service = {
  image: string;
  profiles?: string[];
  ports?: string[];
  build?: { context: string; dockerfile: string };
  environment?: Record<string, string>;
  networks?: string[];
  depends_on?: unknown;
  volumes?: string[];
};

function services(source?: string): Record<string, Service> {
  return parse(renderCompose({ source }, "0.1.0")).services;
}

describe("compose.yaml", () => {
  test("is valid YAML with postgres + botos by default and caddy/agent-computer behind profiles", () => {
    const s = services();
    expect(Object.keys(s).sort()).toEqual([
      "agent-computer",
      "botos",
      "caddy",
      "postgres",
    ]);
    const unprofiled = Object.entries(s)
      .filter(([, svc]) => !svc.profiles)
      .map(([name]) => name);
    expect(unprofiled.sort()).toEqual(["botos", "postgres"]);
    expect(s.caddy?.profiles).toEqual(["caddy"]);
    expect(s["agent-computer"]?.profiles).toEqual(["computer"]);
  });

  test("botos listens on loopback only, with the database reached by service name", () => {
    const botos = services().botos as Service;
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Compose interpolation, not a JS template
    expect(botos.ports).toEqual(["127.0.0.1:${SUPABOTS_HTTP_PORT:-3200}:3001"]);
    expect(botos.environment?.DATABASE_URL).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Compose interpolation, not a JS template
      "postgres://botos:${POSTGRES_PASSWORD}@postgres:5432/botos",
    );
    expect(botos.environment?.COPILOTKIT_TELEMETRY_DISABLED).toBe("true");
    expect(botos.environment?.SUPABOTS_PORT).toBe("3001");
    expect(botos.image).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Compose interpolation, not a JS template
      "${SUPABOTS_IMAGE:-ghcr.io/arisylafeta/supabots:latest}",
    );
    expect(botos.build).toBeUndefined();
  });

  test("the database is on a network nothing a Bot can reach is on", () => {
    const s = services();
    expect(s.postgres?.networks).toEqual(["data"]);
    expect(s["agent-computer"]?.networks).toEqual(["default"]);
    expect(s.caddy?.networks).toEqual(["default"]);
    expect(s.botos?.networks).toEqual(["data", "default"]);
    expect(s.postgres?.ports).toBeUndefined();
  });

  test("caddy serves 80/443 with the generated Caddyfile", () => {
    const caddy = services().caddy as Service;
    expect(caddy.image).toBe("caddy:2-alpine");
    expect(caddy.ports).toContain("443:443");
    expect(caddy.volumes).toContain("./Caddyfile:/etc/caddy/Caddyfile:ro");
  });

  test("--source builds both images from the checkout", () => {
    const s = services("/src/botos");
    expect(s.botos?.build).toEqual({
      context: "/src/botos",
      dockerfile: "server/Dockerfile",
    });
    expect(s["agent-computer"]?.build).toEqual({
      context: "/src/botos",
      dockerfile: "agent-computer/Dockerfile",
    });
  });
});

describe("Caddyfile", () => {
  test("proxies the domain to the botos service", () => {
    const text = renderCaddyfile("bots.example.com");
    expect(text).toContain("bots.example.com {");
    expect(text).toContain("reverse_proxy botos:3001");
    // Balanced braces: one site block.
    expect(text.split("{").length).toBe(text.split("}").length);
  });
});
