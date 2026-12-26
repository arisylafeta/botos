import { z } from "zod";
import { addressKey } from "../../agents/handoff";
import type { ApprovalGate } from "../../approvals/types";
import type { AuditInitiator } from "../../audit";
import type { BackgroundAgentRow } from "../../db/schema";
import type {
  CheckPrivateShare,
  ShareAudience,
} from "../../proactive/private-share";
import type { BgAgentActor } from "../actor-types";
import type { BackgroundAgentRuntime } from "../runtime";

export const MESSAGE_BACKGROUND_AGENT_TOOL = "message_background_agent";
export const CHECK_BACKGROUND_AGENT_TOOL = "check_background_agent";
export const CANCEL_BACKGROUND_AGENT_TOOL = "cancel_background_agent";

export const MessageBackgroundAgentSchema = z.object({
  agent: z
    .string()
    .describe("Exact name of the Background Agent from your roster."),
  session_id: z
    .string()
    .optional()
    .describe(
      "Omit to start a new session. Pass bgs_... to reply, steer an active run, or send follow-up work in the same workspace/worktree.",
    ),
  fork_from_session_id: z
    .string()
    .optional()
    .describe(
      "Optional existing bgs_... to branch into a new parallel session/worktree (Codex, Claude, Pi, Antigravity, OpenCode).",
    ),
  mode: z
    .enum(["auto", "steer", "follow_up"])
    .default("auto")
    .describe(
      "'auto': steers natively if running else starts next turn; 'steer': immediate mid-turn redirect; 'follow_up': queue after current turn.",
    ),
  in_reply_to: z
    .string()
    .optional()
    .describe("Message ID (bgm_...) when answering a pending question."),
  title: z
    .string()
    .max(80)
    .optional()
    .describe(
      "Short 3-7 word label when starting a new session (auto-derived if omitted).",
    ),
  message: z
    .string()
    .min(1)
    .max(8_000)
    .describe("Concrete task brief, steer instruction, or answer."),
  constraints: z
    .string()
    .max(2_000)
    .optional()
    .describe(
      "Hard bounds: repo/branch rules, forbidden paths, safety limits.",
    ),
  expecting: z
    .string()
    .max(1_000)
    .optional()
    .describe(
      "Concrete expected deliverable (PR URL, passing test output, patch summary).",
    ),
  workspace: z
    .string()
    .max(260)
    .optional()
    .describe(
      "Workspace alias/path when the agent serves multiple allowed workspaces.",
    ),
  max_budget_usd: z
    .number()
    .positive()
    .max(100)
    .optional()
    .describe("Optional per-run USD spend cap (clamped by agent/org limit)."),
  callback_mode: z
    .enum(["wake_bot", "notify_only", "action_card_only"])
    .default("wake_bot"),
  attachments: z
    .array(z.string())
    .max(5)
    .optional()
    .describe("Optional /api/attachments/<id> IDs."),
});

export const CheckBackgroundAgentSchema = z.object({
  session_id: z
    .string()
    .optional()
    .describe(
      "Optional bgs_... session id to inspect in detail. Omit to list your Background Agent sessions.",
    ),
  tail_messages: z
    .number()
    .int()
    .min(1)
    .max(30)
    .default(10)
    .describe(
      "How many recent timeline messages to return (1..30, default 10).",
    ),
  include_diff_stats: z
    .boolean()
    .default(true)
    .describe("Whether to include independent git diff ground-truth summary."),
});

export const CancelBackgroundAgentSchema = z.object({
  session_id: z
    .string()
    .min(1)
    .describe("The bgs_... session id to cancel immediately."),
  reason: z
    .string()
    .max(400)
    .optional()
    .describe("Brief reason for cancelling the session."),
  cleanup_worktree: z
    .boolean()
    .default(false)
    .describe(
      "Whether to delete the isolated git worktree after cancelling (default false so partial work stays inspectable).",
    ),
});

export type AddressedBackgroundAgent<
  Agent extends Pick<BackgroundAgentRow, "id" | "name" | "slug">,
> =
  | { kind: "found"; agent: Agent }
  | { kind: "ambiguous"; candidates: Agent[] }
  | { kind: "none" };

/**
 * Deterministic target resolution matching `resolveAddressedBot` in `handoff.ts`:
 * exact ID → exact name → exact slug → loose `addressKey`.
 */
export function resolveAddressedBackgroundAgent<
  Agent extends Pick<BackgroundAgentRow, "id" | "name" | "slug">,
>(roster: readonly Agent[], target: string): AddressedBackgroundAgent<Agent> {
  const wanted = target.trim().toLowerCase();
  if (!wanted) return { kind: "none" };

  const byId = roster.find((item) => item.id.toLowerCase() === wanted);
  if (byId) return { kind: "found", agent: byId };

  const byName = roster.filter((item) => item.name.toLowerCase() === wanted);
  if (byName.length > 1) return { kind: "ambiguous", candidates: byName };
  if (byName[0]) return { kind: "found", agent: byName[0] };

  const bySlug = roster.filter((item) => item.slug.toLowerCase() === wanted);
  if (bySlug.length > 1) return { kind: "ambiguous", candidates: bySlug };
  if (bySlug[0]) return { kind: "found", agent: bySlug[0] };

  const key = addressKey(target);
  if (!key) return { kind: "none" };
  const loose = roster.filter(
    (item) =>
      addressKey(item.name) === key ||
      addressKey(item.slug) === key ||
      addressKey(item.id) === key,
  );
  if (loose.length > 1) return { kind: "ambiguous", candidates: loose };
  return loose[0] ? { kind: "found", agent: loose[0] } : { kind: "none" };
}

export function narrowMessageAgentSchema(
  reachable: readonly Pick<BackgroundAgentRow, "id" | "name">[],
) {
  const counts = new Map<string, number>();
  for (const agent of reachable) {
    const key = agent.name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const choices = reachable.map((agent) =>
    (counts.get(agent.name.toLowerCase()) ?? 0) > 1 ? agent.id : agent.name,
  );
  const [first, ...rest] = choices;
  if (first === undefined) return MessageBackgroundAgentSchema;
  return MessageBackgroundAgentSchema.extend({
    agent: z
      .enum([first, ...rest])
      .describe(
        `Background Agent to dispatch or message. Available: ${choices.join(", ")}`,
      ),
  });
}

export type BgPrivateShareGate = {
  check: CheckPrivateShare;
  audienceFor: (
    actorId: string,
    agent: BackgroundAgentRow,
  ) => Promise<ShareAudience | null>;
};

export type CreateBackgroundAgentToolsOptions = {
  runtime: BackgroundAgentRuntime;
  actor: BgAgentActor;
  botId: string;
  threadId: string;
  channelId?: string | null;
  runId: string;
  initiator: AuditInitiator;
  depth: number;
  /** Maximum depth allowed for delegation (also clamped per agent's `limitsConfig.maxDepth`). */
  maxDepth?: number;
  /** Maximum Background Agents dispatched per origin turn (enforced atomically via `atMost`). */
  maxPerRun?: number;
  /** Suppresses `message_background_agent` and `cancel_background_agent` (e.g. proactive check-ins or multi-bot groups). */
  suppressMutations?: boolean;
  /** When true, represents a multi-bot group channel (Phase 1 direct-chat scope). */
  isMultiBotGroup?: boolean;
  approvalGate?: ApprovalGate;
  privateShare?: BgPrivateShareGate;
  validateAttachments?: (
    scope: { actorId: string; threadId: string },
    ids: readonly string[],
  ) => Promise<{ ok: true; ids: string[] } | { ok: false; refusal: string }>;
};
