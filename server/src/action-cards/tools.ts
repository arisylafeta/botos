import {
  type ActionCard,
  DeleteActionCardInputSchema,
  ListActionCardsInputSchema,
  ProposeActionCardInputSchema,
  UpdateActionCardInputSchema,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import {
  brandOrgScope,
  type CompiledToolSpec,
  defineTool,
  type ToolInput,
  z,
} from "@openbot/toolkit/tool";
import type { ActionCardEventHub } from "./events";
import type { ChannelPresenceTracker } from "./presence";
import type { ActionCardStore } from "./store";

export type ActionCardPushNotifier = (
  card: ActionCard,
  ownerUserId: string,
) => void;

export const ACTION_CARD_PROMPT_GUIDANCE = [
  "## Action Board (`propose_action_card`, `list_action_cards`, `update_action_card`, `delete_action_card`)",
  "- **Cards are tool-authored only:** Chat replies are never auto-scraped onto `/board`. Call `propose_action_card` yourself whenever you finish a substantial deliverable, research brief, multi-step plan, code diff/PR, visual media deliverable, or need an explicit approval, decision, or set of structured answers.",
  "- **When NOT to call `propose_action_card`:** Quick back-and-forth small talk, single inline clarifying questions, or trivial acknowledgements in live chat.",
  "- **Pick the right archetype (`kind` + matching `preview.type`):**",
  '  - `kind: "approval"` — outbound message/email or side-effecting command awaiting confirmation. MUST include `preview.type: "draft"` or `preview.type: "command"` (`command`, `target?`, `impact`).',
  '  - `kind: "decision"` — owner must pick between 2–4 concrete options. MUST include `preview.type: "choices"` with 2–4 `options`; never dump choices into prose `rows`.',
  '  - `kind: "questions"` — blocked on 1–4 structured inputs from the owner. MUST include `preview.type: "questions"` with 1–4 concise `items`; never dump questions into prose `rows`. Omit `summary` unless genuinely needed. The owner answers `questions` cards via voice steer — when their reply answers the questions, act on them and clear the card (`update_action_card` with `status: "done", stopReason: "done"` or `delete_action_card`).',
  '  - `kind: "merge"` — code changes, branch, or PR ready to review/merge. MUST include `preview.type: "diff"` (`branch`, `filesChanged`, `insertions`, `deletions`, optional `baseBranch`, `prUrl`, `prNumber`, `commitCount`, `files`, `patchPreview`).',
  '  - `kind: "media"` — 1–4 generated or captured images/videos to inspect or approve. MUST include `preview.type: "media"` with 1–4 `items` (`url` as `/api/...` or `https://...`, `alt`, optional `mimeType`, `caption`, `width`, `height`, `artifactId`).',
  '  - `kind: "browser_control"` — browser session blocked awaiting human takeover, secret entry, or sign-in. MUST include `preview.type: "browser_control"` (`mode`, `reason`, optional `requestId`, `url`, `site`, `fieldLabel`, `screenshotUrl`).',
  '  - `kind: "briefing"` — completed deliverable, research summary, or status report (optional `preview` such as `steps`, `artifact`, or `error`).',
  "- **Keep cards tight, voice-first, and scannable:** `headline` <= 72 chars (4–8 word action title). `summary` is **optional** (<= 220 chars) and hidden behind a tooltip on compact cards — omit `summary` whenever `headline` + structured `preview` already say everything, and NEVER put internal tool checks, rule notes, or meta commentary in `summary`. Keep `rows` <= 4 with the cleanest payload per row — `details` (2-column KV grid) for metrics/metadata, `body` (short prose/bullets) for narrative/tradeoffs, or `table` (<= 6 cols × 10 rows) for comparisons. Omit `ref`, `topic`, and `stage` unless genuinely helpful.",
  "- **Keep the board tidy:** Pass a stable `sourceRef` on `propose_action_card` or call `update_action_card` with `cardId` to refine an existing card in place instead of creating duplicates. Call `list_action_cards` to inspect your open/recent cards and `delete_action_card` to remove obsolete or duplicate tool-authored cards.",
].join("\n");

export type ActionCardToolsDeps = {
  store: ActionCardStore;
  events?: ActionCardEventHub;
  presence?: ChannelPresenceTracker;
  notifyPush?: ActionCardPushNotifier;
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
};

const StrictProposeInput = ProposeActionCardInputSchema.strict();
const StrictUpdateInput = UpdateActionCardInputSchema.strict();
const StrictListInput = ListActionCardsInputSchema.strict();
const StrictDeleteInput = DeleteActionCardInputSchema.strict();

function formatToolError(error: unknown): { ok: false; error: string } {
  const raw = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    error: sanitizeRunError(raw),
  };
}

function formatZodValidationError(
  prefix: string,
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): string {
  const details = issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "input";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
  return `${prefix}: ${details || "validation failed"}`;
}

export const proposeActionCardTool = defineTool<
  typeof StrictProposeInput,
  ActionCardToolsDeps
>({
  name: "propose_action_card",
  label: "Propose action card",
  toolset: "action-cards",
  deferred: true,
  access: "write",
  actionKind: "publishing",
  promptSnippet:
    "Emit a scannable Action Card onto the owner's /board for approvals, decisions, questions, merges, media, or briefings.",
  description:
    'Emit a crisp, scannable Action Card onto the owner\'s /board. Pick one of 7 archetypes: "approval" (requires preview.type "draft" or "command"), "decision" (requires preview.type "choices" with 2–4 options), "questions" (requires preview.type "questions" with 1–4 items; answered via voice steer), "merge" (requires preview.type "diff"), "media" (requires preview.type "media" with 1–4 items), "browser_control" (requires preview.type "browser_control"), or "briefing" (completed deliverable/report). Keep headline <= 72 chars (4–8 word action title); summary is optional (<= 220 chars, hidden behind a tooltip — omit unless genuinely helpful, never include internal tool/rule notes); rows <= 4. Do NOT use for quick back-and-forth small talk in live chat; pass sourceRef to idempotently update the same logical card.',
  input: StrictProposeInput,
  async execute(args, ctx) {
    const {
      store,
      events,
      presence,
      notifyPush,
      ownerUserId,
      botId,
      channelId,
    } = ctx.deps;
    const { card, created } = await store.upsertCard({
      ...args,
      ownerUserId,
      botId,
      channelId: channelId ?? null,
      sourceKind: "tool",
    });
    events?.publish(ownerUserId, {
      type: created ? "card.created" : "card.updated",
      card,
    });
    if (
      notifyPush &&
      !presence?.isUserViewingChannel(ownerUserId, card.channelId)
    ) {
      try {
        notifyPush(card, ownerUserId);
      } catch {
        // Non-blocking: push errors must never fail tool execution.
      }
    }
    const details = { ok: true as const, created, card };
    return {
      content: `${created ? "Created" : "Updated"} action card ${card.ref} (${card.id}): ${card.headline}`,
      details,
    };
  },
});

export const updateActionCardTool = defineTool<
  typeof StrictUpdateInput,
  ActionCardToolsDeps
>({
  name: "update_action_card",
  label: "Update action card",
  toolset: "action-cards",
  deferred: true,
  access: "write",
  actionKind: "publishing",
  promptSnippet: "Update an existing tool-authored Action Card in place.",
  description:
    "Mutate an existing Action Card in place (status, stopReason, stage, headline, summary, rows, preview, verification, or recommendation) while steering or advancing work.",
  input: StrictUpdateInput,
  async execute(args, ctx) {
    const { store, events, ownerUserId, botId } = ctx.deps;
    const card = await store.updateCard(ownerUserId, args, {
      botId,
      sourceKind: "tool",
    });
    events?.publish(ownerUserId, {
      type: "card.updated",
      card,
    });
    const details = { ok: true as const, card };
    return {
      content: `Updated action card ${card.ref} (${card.id}): ${card.status}`,
      details,
    };
  },
});

export const listActionCardsTool = defineTool<
  typeof StrictListInput,
  ActionCardToolsDeps
>({
  name: "list_action_cards",
  label: "List action cards",
  toolset: "action-cards",
  deferred: true,
  access: "read",
  promptSnippet:
    "Inspect your open or recent Action Cards on the owner's /board.",
  description:
    "Inspect your own open (or recent, with includeResolved: true) Action Cards on the owner's /board so you can check statuses, refs, and resolutions before updating or removing stale cards.",
  input: StrictListInput,
  async execute(args, ctx) {
    const { store, ownerUserId, botId } = ctx.deps;
    const { cards, summary } = await store.listForOwner(ownerUserId, {
      botId,
      scopeSummaryToBot: true,
      ...(args.status ? { status: args.status } : {}),
      includeResolved: args.includeResolved,
      limit: args.limit,
    });
    const compact = cards.map((card) => ({
      id: card.id,
      ref: card.ref,
      sourceKind: card.sourceKind,
      sourceRef: card.sourceRef ?? null,
      kind: card.kind,
      status: card.status,
      stopReason: card.stopReason,
      headline: card.headline,
      summary: card.summary,
      updatedAt: card.updatedAt,
      resolvedAt: card.resolvedAt ?? null,
      resolution: card.resolution ?? null,
    }));
    const details = { ok: true as const, cards: compact, summary };
    return {
      content: `Listed ${compact.length} action card(s).`,
      details,
    };
  },
});

export const deleteActionCardTool = defineTool<
  typeof StrictDeleteInput,
  ActionCardToolsDeps
>({
  name: "delete_action_card",
  label: "Delete action card",
  toolset: "action-cards",
  deferred: true,
  access: "destructive",
  actionKind: "deleting",
  promptSnippet:
    "Delete one of your own obsolete or duplicate tool-authored Action Cards.",
  description:
    "Remove one of your own tool-authored Action Cards from the owner's /board when it is obsolete, superseded, or duplicated. Cannot delete approval, background agent, routine, or another Bot's cards.",
  input: StrictDeleteInput,
  async execute(args, ctx) {
    const { store, events, ownerUserId, botId } = ctx.deps;
    const { card } = await store.deleteCard(ownerUserId, args.cardId, {
      botId,
      sourceKind: "tool",
    });
    events?.publish(ownerUserId, {
      type: "card.deleted",
      cardId: card.id,
    });
    const details = { ok: true as const, deleted: true, cardId: card.id };
    return {
      content: `Deleted action card ${card.id}.`,
      details,
    };
  },
});

export const ACTION_CARD_TOOL_SPECS = [
  proposeActionCardTool,
  updateActionCardTool,
  listActionCardsTool,
  deleteActionCardTool,
] as const;

const UNREACHABLE_SAFE_FETCH = async () => {
  throw new Error(
    "Action card tools do not perform outbound network requests.",
  );
};

function bridgeActionCardTool<I extends ToolInput>(
  spec: CompiledToolSpec<I, ActionCardToolsDeps, unknown>,
  deps: ActionCardToolsDeps,
  errorPrefix: string,
  defaultEmpty: boolean,
): HeadlessTool {
  const schema = z.toJSONSchema(spec.input) as Record<string, unknown>;
  const definition: HeadlessTool["definition"] = Object.assign(
    { name: spec.name, description: spec.description },
    { parameters: schema },
  );
  return {
    definition,
    execute: async (rawArgs) => {
      try {
        const parsed = spec.input.safeParse(
          defaultEmpty ? (rawArgs ?? {}) : rawArgs,
        );
        if (!parsed.success) {
          return {
            ok: false,
            error: formatZodValidationError(errorPrefix, parsed.error.issues),
          };
        }
        const scope = brandOrgScope({
          orgId: "default",
          actorId: deps.ownerUserId || "system",
          role: "user",
        });
        const result = await spec.execute(parsed.data, {
          scope,
          signal: new AbortController().signal,
          deps,
          safeFetch: UNREACHABLE_SAFE_FETCH,
        });
        return result.details;
      } catch (error) {
        return formatToolError(error);
      }
    },
  };
}

export function createActionCardTools(
  deps: ActionCardToolsDeps,
): HeadlessTool[] {
  return [
    bridgeActionCardTool(
      proposeActionCardTool,
      deps,
      "Invalid action card payload",
      false,
    ),
    bridgeActionCardTool(
      updateActionCardTool,
      deps,
      "Invalid action card update",
      false,
    ),
    bridgeActionCardTool(
      listActionCardsTool,
      deps,
      "Invalid action card list filter",
      true,
    ),
    bridgeActionCardTool(
      deleteActionCardTool,
      deps,
      "Invalid action card delete request",
      false,
    ),
  ];
}
