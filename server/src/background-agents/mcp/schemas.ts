import {
  ACTION_CARD_LIMITS,
  ActionCardDataRowSchema,
  ActionCardPreviewDiffSchema,
  ActionCardPreviewMediaItemSchema,
  ActionCardPreviewQuestionItemSchema,
} from "@openbot/shared/action-card";
import { z } from "zod";

const PROACTIVE_SOURCE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const trimmedStr = (max: number) => z.string().trim().min(1).max(max);

function createChoicesField() {
  return z
    .array(
      z.object({
        id: trimmedStr(64),
        title: trimmedStr(120),
        meta: z.string().trim().max(160).default(""),
      }),
    )
    .min(2, "choices requires at least 2 options.")
    .max(4, "choices allows at most 4 options.")
    .optional();
}

export const ReportProgressSchema = z.object({
  summary: z.string().trim().min(1).max(4_000),
  step: z.number().int().min(1).optional(),
  total_steps: z.number().int().min(1).optional(),
  percent: z.number().min(0).max(100).optional(),
});

export const AskBotSchema = z.object({
  question: z.string().trim().min(1).max(8_000),
  context: z.string().max(8_000).optional(),
  options: z.array(z.string().min(1).max(200)).max(6).optional(),
  blocking: z.boolean().default(false),
});

export const DeliverResultSchema = z.object({
  status: z.enum(["completed", "failed", "cancelled"]).default("completed"),
  headline: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(16_000),
  deliverables: z.array(z.string().max(500)).max(20).optional(),
  verification: z.string().max(4_000).optional(),
  recommend_action_card: z.boolean().optional(),
});

export const RequestHumanDecisionSchema = z.object({
  headline: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(1_000),
  choices: createChoicesField(),
  recommendation: z.string().max(400).optional(),
  safety_note: z.string().max(400).optional(),
});

export const PostProactiveActionCardSchema = z
  .object({
    kind: z
      .enum(["briefing", "decision", "questions", "approval", "merge", "media"])
      .default("briefing"),
    headline: trimmedStr(ACTION_CARD_LIMITS.headlineMax),
    summary: trimmedStr(ACTION_CARD_LIMITS.summaryMax),
    source_ref: trimmedStr(80)
      .regex(
        PROACTIVE_SOURCE_REF_RE,
        "source_ref must start with an alphanumeric character and use only letters, digits, '.', '_', or '-'.",
      )
      .optional(),
    choices: createChoicesField(),
    questions: z
      .array(ActionCardPreviewQuestionItemSchema)
      .min(1, "questions requires at least 1 item.")
      .max(4, "questions allows at most 4 items.")
      .optional(),
    draft: z
      .object({
        channel: z.enum(["email", "message"]),
        to: trimmedStr(160),
        subject: z.string().trim().max(160).optional(),
        body: trimmedStr(4000),
      })
      .optional(),
    command: z
      .object({
        command: trimmedStr(500),
        target: trimmedStr(160).optional(),
        impact: trimmedStr(240),
      })
      .optional(),
    diff: ActionCardPreviewDiffSchema.omit({ type: true }).optional(),
    media: z
      .array(ActionCardPreviewMediaItemSchema)
      .min(1, "media requires at least 1 item.")
      .max(4, "media allows at most 4 items.")
      .optional(),
    rows: z
      .array(ActionCardDataRowSchema)
      .max(ACTION_CARD_LIMITS.rowsMax)
      .optional(),
    recommendation: trimmedStr(ACTION_CARD_LIMITS.recommendationMax).optional(),
    safety_note: trimmedStr(ACTION_CARD_LIMITS.safetyFloorMax).optional(),
    cta_label: trimmedStr(ACTION_CARD_LIMITS.ctaLabelMax).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === "decision" && !data.choices) {
      ctx.addIssue({
        code: "custom",
        path: ["choices"],
        message: 'kind "decision" requires 2–4 choices.',
      });
    } else if (data.kind === "questions" && !data.questions) {
      ctx.addIssue({
        code: "custom",
        path: ["questions"],
        message: 'kind "questions" requires 1–4 questions.',
      });
    } else if (data.kind === "approval") {
      if (!data.draft && !data.command) {
        ctx.addIssue({
          code: "custom",
          path: ["draft"],
          message: 'kind "approval" requires either "draft" or "command".',
        });
      } else if (data.draft && data.command) {
        ctx.addIssue({
          code: "custom",
          path: ["draft"],
          message: 'Provide either "draft" or "command", not both.',
        });
      }
    } else if (data.kind === "merge" && !data.diff) {
      ctx.addIssue({
        code: "custom",
        path: ["diff"],
        message: 'kind "merge" requires "diff".',
      });
    } else if (data.kind === "media" && !data.media) {
      ctx.addIssue({
        code: "custom",
        path: ["media"],
        message: 'kind "media" requires 1–4 media items.',
      });
    }
  });

export const NotifyBotSchema = z.object({
  message: z.string().trim().min(1).max(16_000),
  title: z.string().trim().max(160).optional(),
  severity: z.enum(["info", "warn", "urgent"]).default("info"),
  session_id: z.string().trim().min(1).optional(),
});

export const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const SESSION_MCP_DESCRIPTORS = [
  {
    name: "report_progress",
    description:
      "Stream a non-blocking progress update to the user and Action Board without waking the Bot.",
    inputSchema: {
      type: "object",
      required: ["summary"],
      properties: {
        summary: { type: "string" },
        step: { type: "integer" },
        total_steps: { type: "integer" },
        percent: { type: "number" },
      },
    },
  },
  {
    name: "ask_bot",
    description:
      "Ask the supervising SupaBots Bot a question mid-run. Set blocking=true to wait up to 90s for an inline reply.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string" },
        context: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        blocking: { type: "boolean" },
      },
    },
  },
  {
    name: "deliver_result",
    description:
      "Deliver your final outcome for this run. Triggers independent git diff verification and wakes the Bot once.",
    inputSchema: {
      type: "object",
      required: ["headline", "summary"],
      properties: {
        status: { type: "string", enum: ["completed", "failed", "cancelled"] },
        headline: { type: "string" },
        summary: { type: "string" },
        deliverables: { type: "array", items: { type: "string" } },
        verification: { type: "string" },
        recommend_action_card: { type: "boolean" },
      },
    },
  },
  {
    name: "request_human_decision",
    description:
      "Escalate a boundary or product decision directly to the human on the /board Action Board.",
    inputSchema: {
      type: "object",
      required: ["headline", "summary"],
      properties: {
        headline: { type: "string" },
        summary: { type: "string" },
        choices: {
          type: "array",
          minItems: 2,
          maxItems: 4,
          items: {
            type: "object",
            required: ["id", "title"],
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              meta: { type: "string" },
            },
          },
        },
        recommendation: { type: "string" },
        safety_note: { type: "string" },
      },
    },
  },
] as const;

export const CONNECTION_MCP_DESCRIPTORS = [
  {
    name: "notify_bot",
    description:
      "Send a proactive message or reply to the SupaBots Bot bound to this Background Agent (or to a specific session_id belonging to this agent).",
    inputSchema: {
      type: "object",
      required: ["message"],
      properties: {
        message: { type: "string" },
        title: { type: "string" },
        severity: { type: "string", enum: ["info", "warn", "urgent"] },
        session_id: { type: "string" },
      },
    },
  },
  {
    name: "post_action_card",
    description:
      'Proactively post or update an Action Card on the owner\'s /board (requires allow_proactive_notify and a bound default Bot). Pick kind: "briefing", "decision" (requires 2–4 choices), "questions" (requires 1–4 questions), "approval" (requires draft or command), "merge" (requires diff), or "media" (requires 1–4 media items). Pass source_ref to update the same card idempotently.',
    inputSchema: z.toJSONSchema(PostProactiveActionCardSchema),
  },
] as const;
