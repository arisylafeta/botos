import { describe, expect, test } from "bun:test";
import { defineProvider } from "../src/provider";
import {
  CorrectedError,
  DeniedError,
  getRefusalKind,
  isCorrectedError,
  isDeniedError,
  isRefusalError,
  isRejectedError,
  REFUSAL_SYMBOL,
  RejectedError,
} from "../src/refusal";
import {
  asExecutableTool,
  createOfflineSafeFetch,
  createTestAgent,
  createTestOrgScope,
  registerFauxProvider,
} from "../src/testing";
import { brandOrgScope, defineTool, z } from "../src/tool";

describe("defineTool — fail-closed presets and strict Zod 4 validation", () => {
  test("expands read preset to parallel, readOnlyHint, idempotentHint, internal-trusted", () => {
    const tool = defineTool({
      name: "list_decisions",
      label: "List Decisions",
      toolset: "board",
      category: "decisions",
      description: "List open action cards awaiting resolution.",
      promptSnippet: "List open decisions.",
      promptGuidelines: ["Use before asking the user for status."],
      access: "read",
      input: z.object({ limit: z.number().int().min(1).max(20) }).strict(),
      async execute({ limit }) {
        return { content: `Listed ${limit}`, details: { limit } };
      },
    });

    expect(Object.isFrozen(tool)).toBe(true);
    expect(Object.isFrozen(tool.annotations)).toBe(true);
    expect(tool.deferred).toBe(false);
    expect(tool.deferLoading).toBe(false);
    expect(tool.executionMode).toBe("parallel");
    expect(tool.dataTrust).toBe("internal-trusted");
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  test("expands write, destructive, and external presets fail-closed", () => {
    const writeTool = defineTool({
      name: "send_note",
      label: "Send Note",
      toolset: "messaging",
      description: "Send a note.",
      promptSnippet: "Send a short note.",
      deferred: true,
      access: "write",
      actionKind: "sending",
      input: z.object({ to: z.string() }).strict(),
      async execute({ to }) {
        return { content: `Sent to ${to}` };
      },
    });
    expect(writeTool.deferred).toBe(true);
    expect(writeTool.deferLoading).toBe(true);
    expect(writeTool.executionMode).toBe("sequential");
    expect(writeTool.dataTrust).toBe("internal-trusted");
    expect(writeTool.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });

    const deleteTool = defineTool({
      name: "delete_record",
      label: "Delete Record",
      toolset: "records",
      description: "Delete a record permanently.",
      promptSnippet: "Delete a record.",
      deferLoading: true,
      access: "destructive",
      actionKind: "deleting",
      input: z.strictObject({ id: z.string() }),
      async execute({ id }) {
        return { content: `Deleted ${id}` };
      },
    });
    expect(deleteTool.deferred).toBe(true);
    expect(deleteTool.executionMode).toBe("sequential");
    expect(deleteTool.dataTrust).toBe("internal-trusted");
    expect(deleteTool.annotations.destructiveHint).toBe(true);

    const externalTool = defineTool({
      name: "fetch_status",
      label: "Fetch Status",
      toolset: "network",
      description: "Call an external API.",
      promptSnippet: "Fetch remote status.",
      access: "external",
      actionKind: "sharing",
      input: z.object({ url: z.string().url() }).strict(),
      async execute({ url }, ctx) {
        const res = await ctx.safeFetch(url);
        return { content: await res.text() };
      },
    });
    expect(externalTool.executionMode).toBe("sequential");
    expect(externalTool.dataTrust).toBe("external-untrusted");
    expect(externalTool.annotations.openWorldHint).toBe(true);
  });

  test("rejects missing actionKind on non-read presets, non-strict Zod schemas, bad names, and oversized prompts", () => {
    const base = {
      name: "mutate_item",
      label: "Mutate Item",
      toolset: "items",
      description: "Mutate an item.",
      promptSnippet: "Mutate an item.",
      input: z.object({ id: z.string() }).strict(),
      async execute() {
        return { content: "ok" };
      },
    };

    for (const access of ["write", "destructive", "external"] as const) {
      expect(() => defineTool({ ...base, access })).toThrow(/actionKind/);
    }

    expect(() =>
      defineTool({
        ...base,
        access: "read",
        input: z.object({ id: z.string() }),
      }),
    ).toThrow(/\.strict\(\)/);

    expect(() =>
      defineTool({ ...base, name: "Bad-Name", access: "read" }),
    ).toThrow(/Invalid tool name/);

    expect(() =>
      defineTool({
        ...base,
        access: "read",
        promptSnippet: "x".repeat(161),
      }),
    ).toThrow(/promptSnippet/);

    expect(() =>
      defineTool({
        ...base,
        access: "read",
        promptGuidelines: ["1", "2", "3", "4"],
      }),
    ).toThrow(/promptGuidelines/);
  });

  test("brandOrgScope refuses blank orgId or actorId", () => {
    expect(() =>
      brandOrgScope({ orgId: "", actorId: "u1", role: "user" }),
    ).toThrow();
    expect(() =>
      brandOrgScope({ orgId: "org-1", actorId: "   ", role: "admin" }),
    ).toThrow();
  });
});

describe("refusal taxonomy — cross-bundle Symbol.for identity", () => {
  test("detects DeniedError, RejectedError, and CorrectedError via Symbol.for without relying on instanceof", () => {
    const denied = new DeniedError("Locked by org rule", { code: "ORG_LOCK" });
    const rejected = new RejectedError("User rejected");
    const corrected = new CorrectedError("Use staging instead");

    expect(isRefusalError(denied)).toBe(true);
    expect(isDeniedError(denied)).toBe(true);
    expect(denied.code).toBe("ORG_LOCK");
    expect(getRefusalKind(denied)).toBe("denied");

    expect(isRefusalError(rejected)).toBe(true);
    expect(isRejectedError(rejected)).toBe(true);
    expect(getRefusalKind(rejected)).toBe("rejected");

    expect(isRefusalError(corrected)).toBe(true);
    expect(isCorrectedError(corrected)).toBe(true);
    expect(corrected.steeringText).toBe("Use staging instead");
    expect(getRefusalKind(corrected)).toBe("corrected");

    // Cross-bundle plain object stamped with Symbol.for("supabots:refusal")
    const crossRealm = Object.assign(new Error("From another bundle"), {
      [Symbol.for("supabots:refusal")]: "denied",
    });
    expect(REFUSAL_SYMBOL).toBe(Symbol.for("supabots:refusal"));
    expect(isRefusalError(crossRealm)).toBe(true);
    expect(isDeniedError(crossRealm)).toBe(true);

    expect(isRefusalError(new Error("ordinary"))).toBe(false);
    expect(isRefusalError(null)).toBe(false);
    expect(isRefusalError("denied")).toBe(false);
  });
});

describe("defineProvider — pure L0 provider manifest validation", () => {
  test("validates kebab-case id, envKeys, strict configSchema, and https allowedBaseUrls", () => {
    const spec = defineProvider({
      id: "acme-llm",
      label: "Acme LLM",
      api: "acme-stream",
      envKeys: ["ACME_API_KEY"],
      allowedBaseUrls: ["https://api.acme.example/v1"],
      configSchema: z.object({ baseUrl: z.string().url().optional() }).strict(),
      createApiProvider: (cfg) => ({
        api: "acme-stream" as const,
        stream: () => cfg.baseUrl ?? "https://api.acme.example",
        streamSimple: () => cfg.baseUrl ?? "https://api.acme.example",
      }),
    });

    expect(Object.isFrozen(spec)).toBe(true);
    expect(spec.allowedBaseUrls).toEqual(["https://api.acme.example"]);
    expect(spec.createApiProvider({}).api).toBe("acme-stream");

    expect(() =>
      defineProvider({
        ...spec,
        allowedBaseUrls: ["http://insecure.example"],
      }),
    ).toThrow(/https:/);

    expect(() =>
      defineProvider({
        ...spec,
        configSchema: z.object({ baseUrl: z.string().optional() }),
      }),
    ).toThrow(/\.strict\(\)/);

    expect(() =>
      defineProvider({
        ...spec,
        envKeys: ["bad_lowercase"],
      }),
    ).toThrow(/invalid envKey/);
  });
});

describe("offline testing harness — registerFauxProvider & createTestAgent", () => {
  test("executes scripted turns offline, rejects unknown keys, marks external outputs untrusted, and propagates refusals", async () => {
    interface Deps {
      readonly notes: string[];
    }

    const readTool = defineTool<
      z.ZodObject<{ readonly filter: z.ZodString }>,
      Deps,
      { readonly count: number }
    >({
      name: "read_notes",
      label: "Read Notes",
      toolset: "notes",
      description: "Read org notes.",
      promptSnippet: "Read notes.",
      access: "read",
      input: z.object({ filter: z.string() }).strict(),
      async execute({ filter }, ctx) {
        ctx.emitCustomEvent?.("notes.read", {
          orgId: ctx.scope.orgId,
          filter,
        });
        const matches = ctx.deps.notes.filter((n) => n.includes(filter));
        return {
          content: matches.join(", "),
          details: { count: matches.length },
        };
      },
    });

    const externalTool = defineTool<
      z.ZodObject<{ readonly url: z.ZodString }>,
      Deps
    >({
      name: "fetch_remote",
      label: "Fetch Remote",
      toolset: "net",
      description: "Fetch remote payload.",
      promptSnippet: "Fetch remote URL.",
      access: "external",
      actionKind: "sharing",
      input: z.object({ url: z.string().url() }).strict(),
      async execute({ url }, ctx) {
        const res = await ctx.safeFetch(url);
        return { content: await res.text() };
      },
    });

    using faux = registerFauxProvider([
      {
        toolCalls: [
          { name: "read_notes", args: { filter: "alpha" } },
          {
            name: "fetch_remote",
            args: { url: "https://mock.example/status" },
          },
        ],
      },
      { text: "All done." },
    ]);

    const seenUntrusted: boolean[] = [];
    const agent = createTestAgent<Deps>({
      tools: [asExecutableTool(readTool), asExecutableTool(externalTool)],
      deps: { notes: ["alpha-1", "beta-2"] },
      scope: createTestOrgScope({ orgId: "org-42", actorId: "u-9" }),
      safeFetch: createOfflineSafeFetch({
        "https://mock.example/status": new Response("healthy"),
      }),
      afterToolCall: ({ untrusted }) => {
        seenUntrusted.push(untrusted);
      },
    });

    const run = await agent.prompt("Check notes and status");
    expect(run.text).toBe("All done.");
    expect(run.turns).toBe(2);
    expect(run.toolCalls).toHaveLength(2);
    expect(run.toolCalls[0]?.result).toEqual({
      content: "alpha-1",
      details: { count: 1 },
    });
    expect(run.toolCalls[1]?.untrusted).toBe(true);
    expect(seenUntrusted).toEqual([false, true]);
    expect(run.events).toEqual([
      { name: "notes.read", value: { orgId: "org-42", filter: "alpha" } },
    ]);
    expect(faux.remaining()).toBe(0);

    // Rejects unknown arguments via strict Zod 4 schema
    const badArgsAgent = createTestAgent<Deps>({
      tools: [asExecutableTool(readTool)],
      deps: { notes: [] },
      script: [
        {
          toolCalls: [
            { name: "read_notes", args: { filter: "x", injected: true } },
          ],
        },
      ],
    });
    await expect(badArgsAgent.prompt("bad")).rejects.toThrow(
      /Invalid arguments/,
    );

    // Blocks unmocked network calls fail-closed
    const offlineFetch = createOfflineSafeFetch();
    await expect(offlineFetch("https://unmocked.example")).rejects.toThrow(
      /Offline test blocked/,
    );

    // Propagates DeniedError unswallowed and records CorrectedError steering text
    const deniedAgent = createTestAgent<Deps>({
      tools: [asExecutableTool(readTool)],
      deps: { notes: [] },
      script: [{ toolCalls: [{ name: "read_notes", args: { filter: "a" } }] }],
      beforeToolCall: () => {
        throw new DeniedError("org policy denies");
      },
    });
    await expect(deniedAgent.prompt("deny")).rejects.toThrow(DeniedError);

    const correctedAgent = createTestAgent<Deps>({
      tools: [asExecutableTool(readTool)],
      deps: { notes: [] },
      script: [
        { toolCalls: [{ name: "read_notes", args: { filter: "a" } }] },
        { text: "Adjusted per steering." },
      ],
      beforeToolCall: () => {
        throw new CorrectedError("Filter by beta instead.");
      },
    });
    const steered = await correctedAgent.prompt("steer");
    expect(steered.steeringNotes).toEqual(["Filter by beta instead."]);
    expect(steered.text).toBe("Adjusted per steering.");
  });
});
