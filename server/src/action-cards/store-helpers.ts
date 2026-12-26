import {
  type ActionCard,
  type ActionCardSourceKind,
  type ActionCardStatus,
  type ActionCardStopReason,
  type AwaySummaryCounts,
  computeCardActionDigest,
  isApprovalGateCard,
  type ProposeActionCardInput,
  type UpdateActionCardInput,
  verifyCardActionDigest,
} from "@openbot/shared/action-card";
import { redactSecrets } from "@openbot/shared/run-error";
import type {
  ActionCardRow,
  NewActionCardRow,
} from "../db/schema/action-cards";
import {
  ActionCardConflictError,
  ActionCardValidationError,
  type UpsertActionCardInput,
} from "./store-types";

export * from "./store-types";

export function computeAwaySummary(
  rows: ReadonlyArray<Pick<ActionCard, "status" | "resolvedAt" | "updatedAt">>,
  now = new Date(),
): AwaySummaryCounts {
  const dayStartMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const counts: AwaySummaryCounts = {
    needsYou: 0,
    ready: 0,
    failed: 0,
    working: 0,
    doneToday: 0,
  };
  for (const row of rows) {
    if (row.status === "needs_you") counts.needsYou += 1;
    else if (row.status === "ready") counts.ready += 1;
    else if (row.status === "failed") counts.failed += 1;
    else if (row.status === "working") counts.working += 1;
    else if (row.status === "done") {
      const ts = Date.parse(row.resolvedAt ?? row.updatedAt);
      if (Number.isFinite(ts) && ts >= dayStartMs) counts.doneToday += 1;
    }
  }
  return counts;
}

export function resolutionVerb(
  outcome: "approved" | "rejected",
  ctaLabel: string,
): string {
  if (outcome === "rejected") return "Dismissed";
  const cleaned = ctaLabel.replace(/^slide to\s+/i, "").trim();
  return cleaned
    ? `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`
    : "Approved";
}

export function reopenedStateFor(
  card: Pick<ActionCard, "kind" | "sourceKind">,
): { status: ActionCardStatus; stopReason: ActionCardStopReason } {
  if (card.kind === "error" || card.sourceKind === "failed_run")
    return { status: "failed", stopReason: "failed" };
  if (card.kind === "browser_control")
    return { status: "needs_you", stopReason: "blocked" };
  if (
    card.sourceKind === "routine" ||
    (card.sourceKind === "background_agent" &&
      (card.kind === "artifact" ||
        card.kind === "briefing" ||
        card.kind === "media"))
  ) {
    return { status: "ready", stopReason: "review" };
  }
  return { status: "needs_you", stopReason: "decision" };
}

const PREFIX_BY_SOURCE: Record<ActionCardSourceKind, string> = {
  tool: "ACT",
  routine: "RTN",
  approval: "APR",
  failed_run: "RUN",
  trigger: "TRG",
  background_agent: "BGA",
};

export function formatAutoRef(
  sourceKind: ActionCardSourceKind,
  sequenceNumber: number,
): string {
  return `${PREFIX_BY_SOURCE[sourceKind]}-${String(sequenceNumber).padStart(3, "0")}`;
}

export function rowToActionCard(row: ActionCardRow): ActionCard {
  return {
    id: row.id,
    botId: row.botId,
    channelId: row.channelId ?? null,
    sourceKind: row.sourceKind,
    sourceRef: row.sourceRef ?? null,
    ref: row.ref,
    ...(row.topic ? { topic: row.topic } : {}),
    ...(row.stage ? { stage: row.stage } : {}),
    status: row.status,
    stopReason: row.stopReason,
    kind: row.kind,
    ...(row.icons && row.icons.length > 0 ? { icons: row.icons } : {}),
    headline: row.headline,
    summary: row.summary,
    ...(row.recommendation ? { recommendation: row.recommendation } : {}),
    ...(row.verification ? { verification: row.verification } : {}),
    rows: Array.isArray(row.rows) ? row.rows : [],
    ...(row.preview ? { preview: row.preview } : {}),
    ctaLabel: row.ctaLabel,
    ...(row.safetyFloor ? { safetyFloor: row.safetyFloor } : {}),
    ...(row.recipientLabel ? { recipientLabel: row.recipientLabel } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolution: row.resolution ?? null,
  };
}

export async function attachActionDigest(
  card: ActionCard,
): Promise<ActionCard> {
  if (!isApprovalGateCard(card)) return card;
  return { ...card, actionDigest: await computeCardActionDigest(card) };
}

export function assertNonEmptyId(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ActionCardValidationError(`${label} is required.`);
  return trimmed;
}

export function parseOrThrow<T>(
  parsed:
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: Array<{ path: PropertyKey[]; message: string }> };
      },
): T {
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const path =
    issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  throw new ActionCardValidationError(
    `${path}${issue?.message ?? "Invalid action card input."}`,
  );
}

const PREVIEW_INVARIANTS: Partial<
  Record<ActionCard["kind"], { allowed: readonly string[]; message: string }>
> = {
  choice: {
    allowed: ["choices"],
    message:
      'preview: Decision/choice cards require preview.type === "choices" with 2–4 options.',
  },
  decision: {
    allowed: ["choices"],
    message:
      'preview: Decision/choice cards require preview.type === "choices" with 2–4 options.',
  },
  questions: {
    allowed: ["questions"],
    message:
      'preview: Questions cards require preview.type === "questions" with 1–4 items.',
  },
  approval: {
    allowed: ["draft", "command"],
    message:
      'preview: Approval cards require preview.type === "draft" or "command".',
  },
  merge: {
    allowed: ["diff"],
    message: 'preview: Merge cards require preview.type === "diff".',
  },
  media: {
    allowed: ["media"],
    message:
      'preview: Media cards require preview.type === "media" with 1–4 items.',
  },
  browser_control: {
    allowed: ["browser_control"],
    message:
      'preview: Browser control cards require preview.type === "browser_control".',
  },
};

export function assertKindPreviewInvariant(
  kind: ActionCard["kind"],
  preview: ActionCard["preview"] | null | undefined,
): void {
  const rule = PREVIEW_INVARIANTS[kind];
  if (rule && !rule.allowed.includes(preview?.type ?? "")) {
    throw new ActionCardValidationError(rule.message);
  }
}

export function assertValidChoiceSelection(
  card: Pick<ActionCard, "kind" | "preview">,
  outcome: "approved" | "rejected",
  choiceId?: string,
): void {
  if (outcome !== "approved") return;
  const isChoiceCard = card.kind === "choice" || card.kind === "decision";
  if (card.preview?.type === "choices") {
    const validIds = new Set(card.preview.options.map((opt) => opt.id));
    if (isChoiceCard && !choiceId) {
      throw new ActionCardValidationError(
        "choiceId: A choiceId matching one of the card options is required to approve a choice card.",
      );
    }
    if (choiceId && !validIds.has(choiceId)) {
      throw new ActionCardValidationError(
        `choiceId: "${choiceId}" is not a valid option for this card.`,
      );
    }
  } else if (isChoiceCard) {
    throw new ActionCardValidationError(
      'Choice card is missing preview.type === "choices" options.',
    );
  }
}

export function assertValidAnswers(
  card: Pick<ActionCard, "kind" | "preview">,
  outcome: "approved" | "rejected",
  answers?: Record<string, string>,
): void {
  if (outcome !== "approved" || !answers || Object.keys(answers).length === 0)
    return;
  if (card.preview?.type !== "questions") {
    throw new ActionCardValidationError(
      'answers: Answers can only be submitted for cards with preview.type === "questions".',
    );
  }
  const validIds = new Set(card.preview.items.map((item) => item.id));
  for (const key of Object.keys(answers)) {
    if (!validIds.has(key)) {
      throw new ActionCardValidationError(
        `answers: "${key}" is not a valid question id for this card.`,
      );
    }
  }
}

export async function assertValidActionDigest(
  card: ActionCard,
  outcome: "approved" | "rejected",
  providedDigest: string | undefined,
  requireApprovalDigest: boolean,
): Promise<void> {
  if (outcome !== "approved") return;
  const result = await verifyCardActionDigest(card, providedDigest, {
    required: requireApprovalDigest,
  });
  if (result.ok) return;
  if (result.reason === "missing_digest") {
    throw new ActionCardValidationError(
      "actionDigest: A SHA-256 actionDigest is required to approve an approval-gate card.",
    );
  }
  throw new ActionCardConflictError(
    `Action card ${card.id} changed since review (TOCTOU actionDigest mismatch).`,
  );
}

export function sanitizePreview(
  preview: ActionCard["preview"] | null | undefined,
): ActionCard["preview"] | null | undefined {
  if (!preview) return preview;
  if (preview.type === "command") {
    return {
      ...preview,
      command: redactSecrets(preview.command),
      ...(preview.target !== undefined
        ? { target: redactSecrets(preview.target) }
        : {}),
      impact: redactSecrets(preview.impact),
    };
  }
  if (preview.type === "diff" && preview.patchPreview !== undefined) {
    return {
      ...preview,
      patchPreview: redactSecrets(preview.patchPreview).slice(0, 4000),
    };
  }
  if (preview.type === "browser_control") {
    return {
      ...preview,
      reason: redactSecrets(preview.reason).slice(0, 300),
    };
  }
  return preview;
}

export function buildActionCardInsertRow(params: {
  id: string;
  ownerUserId: string;
  botId: string;
  rawInput: UpsertActionCardInput;
  validated: ProposeActionCardInput;
  sourceRef: string | null;
  ref: string;
  sanitizedPreview: NewActionCardRow["preview"];
  timestamp: Date;
}): NewActionCardRow {
  const { rawInput, validated } = params;
  return {
    id: params.id,
    ownerUserId: params.ownerUserId,
    botId: params.botId,
    channelId: rawInput.channelId ?? null,
    sourceKind: rawInput.sourceKind,
    sourceRef: params.sourceRef,
    ref: params.ref,
    topic: validated.topic ?? null,
    stage: validated.stage ?? null,
    status: validated.status,
    stopReason: validated.stopReason,
    kind: validated.kind,
    icons: validated.icons ?? null,
    headline: validated.headline,
    summary: validated.summary,
    recommendation: validated.recommendation ?? null,
    verification: validated.verification ?? null,
    rows: validated.rows,
    preview: params.sanitizedPreview,
    ctaLabel: validated.ctaLabel,
    safetyFloor: validated.safetyFloor ?? null,
    recipientLabel: validated.recipientLabel ?? null,
    resolution: null,
    resolvedAt: null,
    createdAt: params.timestamp,
    updatedAt: params.timestamp,
  };
}

export function buildActionCardUpdatePatch(
  validated: UpdateActionCardInput,
  timestamp: Date,
): Partial<NewActionCardRow> {
  const patch: Partial<NewActionCardRow> = { updatedAt: timestamp };
  if (validated.topic !== undefined) patch.topic = validated.topic;
  if (validated.stage !== undefined) patch.stage = validated.stage;
  if (validated.status !== undefined) {
    patch.status = validated.status;
    if (validated.status !== "done") {
      patch.resolution = null;
      patch.resolvedAt = null;
    }
  }
  if (validated.stopReason !== undefined)
    patch.stopReason = validated.stopReason;
  if (validated.kind !== undefined) patch.kind = validated.kind;
  if (validated.icons !== undefined) patch.icons = validated.icons;
  if (validated.headline !== undefined) patch.headline = validated.headline;
  if (validated.summary !== undefined) patch.summary = validated.summary;
  if (validated.recommendation !== undefined)
    patch.recommendation = validated.recommendation;
  if (validated.verification !== undefined)
    patch.verification = validated.verification;
  if (validated.rows !== undefined) patch.rows = validated.rows;
  if (validated.preview !== undefined)
    patch.preview = sanitizePreview(validated.preview) ?? null;
  if (validated.ctaLabel !== undefined) patch.ctaLabel = validated.ctaLabel;
  if (validated.safetyFloor !== undefined)
    patch.safetyFloor = validated.safetyFloor;
  if (validated.recipientLabel !== undefined)
    patch.recipientLabel = validated.recipientLabel;
  return patch;
}

export function buildActionCardUpsertSet(
  values: NewActionCardRow,
  status: ProposeActionCardInput["status"],
  timestamp: Date,
): Partial<NewActionCardRow> {
  const {
    id: _id,
    ownerUserId: _owner,
    sourceKind: _sk,
    sourceRef: _sr,
    createdAt: _ca,
    resolution: _res,
    resolvedAt: _ra,
    ...updatable
  } = values;
  return {
    ...updatable,
    ...(status !== "done" ? { resolution: null, resolvedAt: null } : {}),
    updatedAt: timestamp,
  };
}
