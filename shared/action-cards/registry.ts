import { computeActionCardDigest } from "../action-card-def";
import type { ActionCardPreview } from "./previews";
import type {
  ActionCardArchetype,
  ActionCardDataRow,
  ActionCardKind,
  ActionCardSourceKind,
  ActionCardStatus,
} from "./primitives";
import { REGISTERED_ACTION_CARDS } from "./registry.generated";

export type RegisteredActionCardSpec = (typeof REGISTERED_ACTION_CARDS)[number];

export const ACTION_CARD_SPECS: readonly RegisteredActionCardSpec[] =
  REGISTERED_ACTION_CARDS;

export const ACTION_CARD_SPEC_BY_KIND: ReadonlyMap<
  ActionCardArchetype,
  RegisteredActionCardSpec
> = new Map(REGISTERED_ACTION_CARDS.map((spec) => [spec.kind, spec]));

export function getActionCardSpec(
  archetype: ActionCardArchetype,
): RegisteredActionCardSpec {
  const spec = ACTION_CARD_SPEC_BY_KIND.get(archetype);
  if (!spec) {
    throw new Error(`Unknown action card archetype "${archetype}".`);
  }
  return spec;
}

export function isApprovalGateArchetype(
  archetype: ActionCardArchetype,
): boolean {
  return getActionCardSpec(archetype).requiresActionDigest;
}

export function resolveCardArchetype(card: {
  kind: ActionCardKind;
  preview?: ActionCardPreview | null;
  sourceKind?: ActionCardSourceKind;
  status?: ActionCardStatus;
}): ActionCardArchetype {
  switch (card.kind) {
    case "approval":
    case "draft":
      return "approval";
    case "decision":
    case "choice":
      return "decision";
    case "questions":
      return "questions";
    case "merge":
      return "merge";
    case "media":
      return "media";
    case "browser_control":
      return "browser_control";
    case "briefing":
    case "steps":
    case "artifact":
    case "error":
      if (
        (card.sourceKind === "approval" ||
          card.sourceKind === "background_agent") &&
        card.status === "needs_you"
      ) {
        return "approval";
      }
      if (
        card.sourceKind === "background_agent" &&
        (card.kind === "steps" || card.kind === "artifact")
      ) {
        return "approval";
      }
      return "briefing";
  }
}

export function isApprovalGateCard(card: {
  kind: ActionCardKind;
  preview?: ActionCardPreview | null;
  sourceKind?: ActionCardSourceKind;
  status?: ActionCardStatus;
}): boolean {
  return isApprovalGateArchetype(resolveCardArchetype(card));
}

export type ActionCardDigestSource = {
  kind: ActionCardKind;
  sourceKind?: ActionCardSourceKind;
  sourceRef?: string | null;
  status?: ActionCardStatus;
  headline: string;
  summary: string;
  ctaLabel: string;
  safetyFloor?: string | null;
  recipientLabel?: string | null;
  rows: readonly ActionCardDataRow[];
  preview?: ActionCardPreview | null;
};

/**
 * Computes the deterministic SHA-256 TOCTOU action digest bound to the
 * archetype, manifest version, and security-relevant action content.
 */
export async function computeCardActionDigest(
  card: ActionCardDigestSource,
): Promise<string> {
  const archetype = resolveCardArchetype(card);
  const spec = getActionCardSpec(archetype);
  const canonicalPayload = {
    kind: card.kind,
    sourceKind: card.sourceKind ?? null,
    sourceRef: card.sourceRef ?? null,
    headline: card.headline,
    summary: card.summary,
    ctaLabel: card.ctaLabel,
    safetyFloor: card.safetyFloor ?? null,
    recipientLabel: card.recipientLabel ?? null,
    rows: card.rows,
    preview: card.preview ?? null,
  };
  return computeActionCardDigest(archetype, spec.version, canonicalPayload);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

export type ActionCardDigestVerification =
  | { ok: true; expected: string; required: boolean }
  | {
      ok: false;
      reason: "missing_digest" | "digest_mismatch";
      expected: string;
      required: boolean;
    };

/**
 * Verifies a caller-supplied SHA-256 `actionDigest` against the live card payload.
 * When `options.required` is true on an `approval-gate` card, omitting `actionDigest` fails closed.
 */
export async function verifyCardActionDigest(
  card: ActionCardDigestSource,
  providedDigest: string | undefined,
  options: { required?: boolean } = {},
): Promise<ActionCardDigestVerification> {
  const requiresDigest = isApprovalGateCard(card);
  const expected = await computeCardActionDigest(card);
  if (providedDigest !== undefined) {
    if (!timingSafeHexEqual(providedDigest, expected)) {
      return {
        ok: false,
        reason: "digest_mismatch",
        expected,
        required: requiresDigest,
      };
    }
    return { ok: true, expected, required: requiresDigest };
  }
  if (requiresDigest && options.required) {
    return {
      ok: false,
      reason: "missing_digest",
      expected,
      required: true,
    };
  }
  return { ok: true, expected, required: requiresDigest };
}

export function buildActionCardPromptSnippets(): string {
  return REGISTERED_ACTION_CARDS.map(
    (spec) => `  - \`kind: "${spec.kind}"\` — ${spec.promptSnippet}`,
  ).join("\n");
}
