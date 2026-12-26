import {
  AuthModeSchema,
  BackgroundAgentCommandConfigSchema,
  BackgroundAgentDriverSchema,
  BackgroundAgentRemoteConfigSchema,
  ExecutionLocalitySchema,
} from "@openbot/shared/background-agents";
import { z } from "zod";
import { HttpAsyncRemoteConfigExtrasSchema } from "./driver-context";

const NonEmptyTrimmed = z.string().trim().min(1);
const OptionalNote = z.string().max(400).optional();
const PendingDecisionFields = {
  requestId: NonEmptyTrimmed.optional(),
  optionId: NonEmptyTrimmed.optional(),
  note: OptionalNote,
  text: OptionalNote,
};

export const ImportRequestSchema = z
  .object({
    url: NonEmptyTrimmed.max(2048).optional(),
    agentId: NonEmptyTrimmed.max(64).optional(),
    manifest: z.unknown().optional(),
  })
  .refine((data) => data.url !== undefined || data.manifest !== undefined, {
    message: "Provide either a manifest JSON object or an import URL.",
  });

export const TokenActionSchema = z.object({
  action: z.enum(["rotate", "revoke"]),
  target: z.enum(["callback_token", "webhook_secret"]),
  secret: z.string().min(1).max(8192).optional(),
});

export const ReplaceBotGrantsSchema = z.object({
  backgroundAgentIds: z.array(NonEmptyTrimmed).max(100),
});

export const GrantBotBodySchema = z.object({
  policy: z.enum(["auto", "ask"]).default("auto"),
});

export const SessionActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("steer"),
    text: NonEmptyTrimmed.max(8_000),
    mode: z.enum(["auto", "steer", "follow_up"]).default("steer"),
  }),
  z.object({
    action: z.literal("cancel"),
    reason: OptionalNote,
    cleanupWorktree: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("permission"),
    requestId: NonEmptyTrimmed,
    decision: z.enum([
      "allow_once",
      "allow_session",
      "allow_always",
      "deny",
      "cancel",
    ]),
    optionId: NonEmptyTrimmed.optional(),
    note: OptionalNote,
  }),
  z.object({
    action: z.literal("approve"),
    ...PendingDecisionFields,
    decision: z
      .enum(["allow_once", "allow_session", "allow_always"])
      .default("allow_once"),
  }),
  z.object({ action: z.literal("deny"), ...PendingDecisionFields }),
  z.object({
    action: z.literal("input"),
    requestId: NonEmptyTrimmed,
    text: NonEmptyTrimmed.max(8_000).optional(),
    answer: NonEmptyTrimmed.max(8_000).optional(),
    optionId: NonEmptyTrimmed.optional(),
  }),
  z.object({
    action: z.literal("cleanup_worktree"),
    force: z.boolean().default(true),
  }),
]);

export const BgAgentEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.bound"),
    externalSessionId: z.string().min(1),
    externalRunId: z.string().min(1),
    model: z.string().optional(),
    sessionFilePath: z.string().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("status"),
    status: z.enum([
      "running",
      "waiting_permission",
      "waiting_input",
      "completed",
      "failed",
      "cancelled",
    ]),
    label: z.string().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("text.delta"),
    channel: z.enum(["output", "thought"]),
    delta: z.string(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("tool.activity"),
    callId: z.string().min(1),
    name: z.string().min(1),
    kind: z.string().optional(),
    phase: z.enum(["started", "updated", "completed", "failed"]),
    input: z.unknown().optional(),
    output: z.string().optional(),
    diff: z
      .object({
        path: z.string(),
        oldText: z.string().optional(),
        newText: z.string().optional(),
        unified: z.string().optional(),
      })
      .optional(),
    autoReviewed: z.boolean().optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("plan.updated"),
    steps: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: z.enum(["pending", "in_progress", "completed", "failed"]),
      }),
    ),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("permission.requested"),
    requestId: z.string().min(1),
    toolName: z.string().min(1),
    kind: z.enum(["command", "edit", "network", "mcp", "other"]),
    title: z.string().min(1),
    command: z.string().optional(),
    filePath: z.string().optional(),
    diff: z.string().optional(),
    rawInput: z.unknown().optional(),
    options: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        kind: z.enum(["allow_once", "allow_always", "deny"]),
      }),
    ),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("input.requested"),
    requestId: z.string().min(1),
    prompt: z.string().min(1),
    choices: z.array(z.string()).optional(),
    inputKind: z.enum(["question", "select", "confirm", "text", "auth"]),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("artifact"),
    kind: z.enum(["pr", "commit", "diff", "file", "url"]),
    title: z.string().min(1),
    uri: z.string().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("usage"),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cachedTokens: z.number().optional(),
    reasoningTokens: z.number().optional(),
    costUsdMicros: z.number().optional(),
    contextWindow: z.number().optional(),
    model: z.string().optional(),
    ts: z.number(),
  }),
  z.object({ type: z.literal("cursor"), cursor: z.string(), ts: z.number() }),
  z.object({
    type: z.literal("run.terminal"),
    outcome: z.enum(["completed", "failed", "cancelled"]),
    summary: z.string().optional(),
    error: z.string().optional(),
    exitCode: z.number().optional(),
    structuredOutput: z.unknown().optional(),
    ts: z.number(),
  }),
]);

export const DesktopEventSchema = z.object({
  hostId: NonEmptyTrimmed.max(128),
  commandId: NonEmptyTrimmed.optional(),
  commandStatus: z.enum(["acked", "failed"]).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  sessionId: NonEmptyTrimmed.optional(),
  runId: NonEmptyTrimmed.optional(),
  event: BgAgentEventSchema.optional(),
});

export const PreSaveProbeSchema = z.object({
  driver: BackgroundAgentDriverSchema,
  executionLocality: ExecutionLocalitySchema,
  name: NonEmptyTrimmed.max(80).default("Draft Agent"),
  slug: NonEmptyTrimmed.max(64).default("draft-agent"),
  authMode: AuthModeSchema.default("api_key"),
  endpointUrl: z
    .preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? null : value,
      NonEmptyTrimmed.max(2048).nullable().optional(),
    )
    .optional(),
  commandConfig: BackgroundAgentCommandConfigSchema.nullable().optional(),
  remoteConfig: BackgroundAgentRemoteConfigSchema.extend(
    HttpAsyncRemoteConfigExtrasSchema.shape,
  )
    .nullable()
    .optional(),
  outboundSecret: z.string().min(1).max(8192).optional(),
  webhookSecret: z.string().min(1).max(8192).optional(),
  deviceKey: z.string().min(1).max(16_384).optional(),
});
