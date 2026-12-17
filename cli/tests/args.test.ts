import { describe, expect, test } from "bun:test";
import { CliError, parseArgs } from "../src/args.ts";

describe("parseArgs", () => {
  test("splits the command from its positionals", () => {
    const parsed = parseArgs(["logs", "botos", "postgres"]);
    expect(parsed.command).toBe("logs");
    expect(parsed.positionals).toEqual(["botos", "postgres"]);
  });

  test("reads every setup flag, in both --flag value and --flag=value forms", () => {
    const parsed = parseArgs([
      "setup",
      "--yes",
      "--home",
      "/tmp/x",
      "--provider=openrouter",
      "--model",
      "anthropic/claude-sonnet-4.5",
      "--api-key",
      "sk-or-1",
      "--domain",
      "bots.example.com",
      "--port=4000",
      "--image",
      "ghcr.io/me/botos:1",
      "--with-computer",
      "--no-start",
    ]);
    expect(parsed.command).toBe("setup");
    expect(parsed.values).toEqual({
      home: "/tmp/x",
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4.5",
      "api-key": "sk-or-1",
      domain: "bots.example.com",
      port: "4000",
      image: "ghcr.io/me/botos:1",
    });
    expect(parsed.flags).toEqual({
      yes: true,
      "with-computer": true,
      start: false,
    });
  });

  test("short flags, combined", () => {
    expect(parseArgs(["-hv"]).flags).toEqual({ help: true, version: true });
    expect(parseArgs(["setup", "-y"]).flags.yes).toBe(true);
  });

  test("an empty inline value is kept, so --domain= clears a domain", () => {
    expect(parseArgs(["setup", "--domain="]).values.domain).toBe("");
  });

  test("everything after -- is positional", () => {
    expect(parseArgs(["logs", "--", "--yes"]).positionals).toEqual(["--yes"]);
  });

  test("refuses unknown options, missing values and values on switches", () => {
    expect(() => parseArgs(["setup", "--bogus"])).toThrow(CliError);
    expect(() => parseArgs(["setup", "-x"])).toThrow(CliError);
    expect(() => parseArgs(["setup", "--home"])).toThrow(
      "--home needs a value",
    );
    expect(() => parseArgs(["setup", "--home", "--yes"])).toThrow(
      "--home needs a value",
    );
    expect(() => parseArgs(["setup", "--yes=no"])).toThrow(
      "does not take a value",
    );
  });
});
