import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  ResponsibilityRefusedError,
  type ResponsibilitySource,
  type ResponsibilityStatus,
} from "./types";

export const triggerKinds = [
  "webhook",
  "github",
  "linear",
  "sentry",
  "pagerduty",
  "email",
  "slack",
] as const;
export type TriggerKind = (typeof triggerKinds)[number];

export const GENERATED_SECRET: ReadonlySet<TriggerKind> = new Set([
  "webhook",
  "github",
]);
export const SECRET_KINDS: ReadonlySet<TriggerKind> = new Set([
  "webhook",
  "github",
  "linear",
  "sentry",
  "pagerduty",
]);

const shortText = (maximum: number) => z.string().trim().min(1).max(maximum);
export const triggerFilterSchema = z
  .object({
    eventTypes: z.array(shortText(128)).max(20).default([]),
    field: z
      .object({
        path: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,7}$/, {
            message: "Use a dotted field path such as data.team.key.",
          }),
        equals: shortText(256),
      })
      .strict()
      .optional(),
  })
  .strict();
export type TriggerFilter = z.infer<typeof triggerFilterSchema>;

const slackMode = z.enum(["mention", "phrase", "reaction", "message"]);
export const triggerConfigSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("webhook"),
      filter: triggerFilterSchema.default({ eventTypes: [] }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("github"),
      repository: z
        .string()
        .trim()
        .regex(/^[\w.-]+\/[\w.-]+$/, {
          message: "Use the GitHub repository owner/name.",
        })
        .max(256)
        .optional(),
      filter: triggerFilterSchema.default({ eventTypes: [] }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("linear"),
      filter: triggerFilterSchema.default({ eventTypes: [] }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("sentry"),
      filter: triggerFilterSchema.default({ eventTypes: [] }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("pagerduty"),
      filter: triggerFilterSchema.default({ eventTypes: [] }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("email"),
      allowedSenders: z.array(shortText(254)).max(20).default([]),
      filter: triggerFilterSchema.default({ eventTypes: [] }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("slack"),
      teamId: z
        .string()
        .trim()
        .regex(/^[A-Z0-9]{2,32}$/, {
          message: "Use the Slack team ID, e.g. T0123ABCD.",
        }),
      mode: slackMode,
      phrases: z.array(shortText(200)).max(20).default([]),
      reactions: z
        .array(
          z
            .string()
            .trim()
            .regex(/^[a-z0-9_+'-]{1,100}$/),
        )
        .max(20)
        .default([]),
      channels: z
        .array(
          z
            .string()
            .trim()
            .regex(/^[CDG][A-Z0-9]{2,32}$/),
        )
        .max(50)
        .default([]),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.mode === "phrase" && value.phrases.length === 0)
        context.addIssue({
          code: "custom",
          message: "Give at least one phrase to listen for.",
        });
    }),
]);
export type TriggerConfig = z.infer<typeof triggerConfigSchema>;

export function parseTriggerConfig(input: unknown): TriggerConfig {
  const result = triggerConfigSchema.safeParse(input);
  if (!result.success)
    throw new ResponsibilityRefusedError(
      result.error.issues[0]?.message ?? "Invalid trigger.",
    );
  return result.data;
}

export function sourceForKind(kind: TriggerKind): ResponsibilitySource {
  return kind;
}

function valueAt(payload: unknown, path: string): unknown {
  let value: unknown = payload;
  for (const segment of path.split(".")) {
    if (!value || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

export function matchesFilter(
  filter: TriggerFilter,
  eventType: string,
  payload: unknown,
): boolean {
  const type = eventType.toLowerCase();
  if (
    filter.eventTypes.length > 0 &&
    !filter.eventTypes.some((pattern) => {
      const wanted = pattern.toLowerCase();
      return wanted === "*" || type === wanted || type.startsWith(`${wanted}.`);
    })
  )
    return false;
  if (filter.field) {
    const actual = valueAt(payload, filter.field.path);
    if (
      actual === undefined ||
      actual === null ||
      typeof actual === "object" ||
      String(actual).toLowerCase() !== filter.field.equals.toLowerCase()
    )
      return false;
  }
  return true;
}

export const MAX_EVENT_PAYLOAD = 32_768;

export function fitPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const whole = JSON.stringify(payload);
  if (whole.length <= MAX_EVENT_PAYLOAD) return payload;
  const scalars: Record<string, unknown> = {};
  let kept = 0;
  for (const [key, value] of Object.entries(payload))
    if (
      value === null ||
      ["string", "number", "boolean"].includes(typeof value)
    ) {
      const scalar = typeof value === "string" ? value.slice(0, 1000) : value;
      const size = JSON.stringify({ [key]: scalar }).length;
      if (kept + size > MAX_EVENT_PAYLOAD / 2) continue;
      scalars[key] = scalar;
      kept += size;
    }
  const fitted: Record<string, unknown> = {
    truncated: true,
    ...scalars,
    excerpt: "",
  };
  const room = MAX_EVENT_PAYLOAD - JSON.stringify(fitted).length - 64;
  fitted.excerpt = Array.from(whole).slice(0, Math.max(0, room)).join("");
  while (JSON.stringify(fitted).length > MAX_EVENT_PAYLOAD)
    fitted.excerpt = String(fitted.excerpt).slice(0, -1024);
  return fitted;
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

export type TriggerRecord = {
  id: string;
  responsibilityId: string;
  kind: TriggerKind;
  config: TriggerConfig;
  hasSecret: boolean;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type ResolvedTrigger = {
  id: string;
  ownerUserId: string;
  responsibilityId: string;
  responsibilityStatus: ResponsibilityStatus;
  kind: TriggerKind;
  config: TriggerConfig;
  secret: string | null;
  enabled: boolean;
  createdAt: Date;
};

export type SlackAccess = {
  linkedIdentity(ownerUserId: string, teamId: string): Promise<string | null>;
  isMember:
    | ((input: {
        teamId: string;
        slackUserId: string;
        channelId: string;
      }) => Promise<boolean>)
    | null;
};

export async function slackAccessAllows(
  access: SlackAccess | undefined,
  ownerUserId: string,
  teamId: string,
  channelIds: string[],
): Promise<string | null> {
  if (!access)
    return "Slack triggers are not available on this deployment: the Slack pairing is not connected.";
  const slackUserId = await access.linkedIdentity(ownerUserId, teamId);
  if (!slackUserId)
    return "Link your own Slack account in that workspace first (the Bot's Reaching you page in Supabots), so the trigger only hears channels you are in.";
  if (!access.isMember)
    return "Slack channel membership cannot be checked on this deployment yet, so Slack triggers are refused.";
  for (const channelId of channelIds)
    if (!(await access.isMember({ teamId, slackUserId, channelId })))
      return `You are not a member of Slack channel ${channelId}, so a trigger cannot listen there.`;
  return null;
}

export type TriggerDirectory = {
  resolve(id: string): Promise<ResolvedTrigger | null>;
  slackTriggers(
    teamId: string,
  ): Promise<(ResolvedTrigger & { agentId: string })[]>;
};
