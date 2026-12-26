import type { ActionCard } from "@openbot/shared/action-card";

export function formatResolutionAnswers(
  card: ActionCard,
  answers: Record<string, string>,
): string {
  const promptById = new Map<string, string>();
  if (card.preview?.type === "questions") {
    for (const item of card.preview.items) {
      promptById.set(item.id, item.prompt);
    }
  }
  return Object.entries(answers)
    .map(([id, value]) => `- ${promptById.get(id) ?? id}: ${value}`)
    .join("\n");
}

export function buildAnswerDecisionNote(
  card: ActionCard,
  formattedAnswers: string,
): string {
  return [
    `Human answered Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}").`,
    "Submitted answers:",
    formattedAnswers,
    "Continue with these answers and call `update_action_card` if further updates are needed.",
  ].join("\n");
}

export function buildChoiceDecisionNote(
  card: ActionCard,
  choiceId: string | undefined,
): string {
  const matchedOption =
    choiceId && card.preview?.type === "choices"
      ? card.preview.options.find((opt) => opt.id === choiceId)
      : undefined;
  const selectionLine = matchedOption
    ? `Selected option: ${matchedOption.title} (choiceId: ${matchedOption.id}${matchedOption.meta ? ` — ${matchedOption.meta}` : ""}).`
    : choiceId
      ? `Selected choiceId: ${choiceId}.`
      : "Owner confirmed the decision.";
  return [
    `Human made a decision on Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}").`,
    selectionLine,
    "Act on this choice and call `update_action_card` if further updates are needed.",
  ].join("\n");
}

export function buildApprovalDecisionNote(card: ActionCard): string {
  const lines = [
    `Human approved Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}", action: "${card.ctaLabel}").`,
  ];
  if (card.preview?.type === "draft") {
    lines.push(
      `Approved ${card.preview.channel} draft to ${card.preview.to}${card.preview.subject ? ` (subject: "${card.preview.subject}")` : ""}.`,
    );
  } else if (card.preview?.type === "command") {
    lines.push(
      `Approved command: \`${card.preview.command}\`${card.preview.target ? ` on ${card.preview.target}` : ""} (impact: ${card.preview.impact}).`,
    );
  }
  lines.push(
    "Proceed with the approved action and call `update_action_card` if further updates are needed.",
  );
  return lines.join("\n");
}

export function buildRejectionDecisionNote(card: ActionCard): string {
  return `Human rejected/dismissed Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}"). Do not perform the proposed action or re-propose the same card unless asked.`;
}

export function buildMergeApprovedNote(card: ActionCard): string {
  const lines = [
    `Human approved merging Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}", action: "${card.ctaLabel}").`,
  ];
  if (card.preview?.type === "diff") {
    const branchPart = card.preview.baseBranch
      ? `${card.preview.branch} -> ${card.preview.baseBranch}`
      : card.preview.branch;
    const prPart = card.preview.prUrl
      ? ` (PR${card.preview.prNumber ? ` #${card.preview.prNumber}` : ""}: ${card.preview.prUrl})`
      : card.preview.prNumber
        ? ` (PR #${card.preview.prNumber})`
        : "";
    lines.push(
      `Approved branch: ${branchPart}${prPart} (${card.preview.filesChanged} file(s), +${card.preview.insertions}/-${card.preview.deletions}).`,
    );
  }
  lines.push(
    "Proceed with merging these changes and call `update_action_card` if further updates are needed.",
  );
  return lines.join("\n");
}

export function buildMergeRejectedNote(card: ActionCard): string {
  const branchInfo =
    card.preview?.type === "diff"
      ? ` for branch "${card.preview.branch}"${card.preview.prUrl ? ` (${card.preview.prUrl})` : ""}`
      : "";
  return `Human rejected/requested changes on merge Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}")${branchInfo}. Do not merge yet; wait for feedback or address requested changes before re-proposing.`;
}

export function buildMediaApprovedNote(card: ActionCard): string {
  const count = card.preview?.type === "media" ? card.preview.items.length : 0;
  const mediaLine =
    count > 0
      ? `Approved ${count} media item${count === 1 ? "" : "s"}.`
      : "Approved media deliverable.";
  return [
    `Human approved Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}", action: "${card.ctaLabel}").`,
    mediaLine,
    "Proceed with the approved media and call `update_action_card` if further updates are needed.",
  ].join("\n");
}
