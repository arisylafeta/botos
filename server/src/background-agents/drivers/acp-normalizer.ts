import {
  asNumber,
  asString,
  inferPermissionToolKind,
  isRecord,
} from "./shared/json-utils";
import type { BgAgentEvent, DriverStartInput } from "./types";

export function preferredModesForPermission(
  mode: DriverStartInput["permissionMode"],
): readonly string[] {
  switch (mode) {
    case "read_only":
      return ["plan", "ask", "read-only", "default"];
    case "worktree_auto":
      return ["accept-edits", "auto_edit", "acceptEdits", "code", "default"];
    case "full_auto_sandbox":
      return ["auto", "yolo", "bypassPermissions", "accept-edits", "default"];
    case "ask_always":
      return ["default", "ask"];
  }
}

export function pickFirstMatchingValue(
  preferred: readonly string[],
  available: readonly string[],
): string | undefined {
  const lowerMap = new Map(available.map((v) => [v.toLowerCase(), v]));
  for (const candidate of preferred) {
    const exact = lowerMap.get(candidate.toLowerCase());
    if (exact) return exact;
  }
  return undefined;
}

export function extractAutoReview(meta: unknown): boolean | undefined {
  if (!isRecord(meta)) return undefined;
  const ag = meta.antigravity;
  if (!isRecord(ag)) return undefined;
  const ar = ag.autoReview;
  if (typeof ar === "boolean") return ar;
  if (isRecord(ar)) {
    if (typeof ar.autoApproved === "boolean") return ar.autoApproved;
    if (typeof ar.approved === "boolean") return ar.approved;
    const decision = String(
      ar.decision ?? ar.outcome ?? ar.status ?? "",
    ).toLowerCase();
    if (
      decision === "approve" ||
      decision === "approved" ||
      decision === "auto_approved" ||
      decision === "allow"
    ) {
      return true;
    }
    if (
      decision === "escalate" ||
      decision === "deny" ||
      decision === "rejected"
    ) {
      return false;
    }
  }
  return undefined;
}

export function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(extractTextFromContent).filter(Boolean).join("");
  }
  if (!isRecord(content)) return "";
  if (content.type === "text" && typeof content.text === "string") {
    return content.text;
  }
  if (content.type === "content" && content.content) {
    return extractTextFromContent(content.content);
  }
  if (typeof content.text === "string") return content.text;
  return "";
}

export function extractDiffFromContent(
  content: unknown,
):
  | { path: string; oldText?: string; newText?: string; unified?: string }
  | undefined {
  const items = Array.isArray(content) ? content : content ? [content] : [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (item.type === "diff" && typeof item.path === "string") {
      return {
        path: item.path,
        ...(typeof item.oldText === "string" ? { oldText: item.oldText } : {}),
        ...(typeof item.newText === "string" ? { newText: item.newText } : {}),
        ...(typeof item.unified === "string" ? { unified: item.unified } : {}),
      };
    }
  }
  return undefined;
}

export function mapToolKindToPermissionKind(
  kind: string | undefined,
  meta: unknown,
): "command" | "edit" | "network" | "mcp" | "other" {
  return inferPermissionToolKind(kind, { meta });
}

export function mapPermissionOptionKind(
  kind: string | undefined,
): "allow_once" | "allow_always" | "deny" {
  switch ((kind ?? "").toLowerCase()) {
    case "allow_always":
      return "allow_always";
    case "allow_once":
      return "allow_once";
    default:
      return "deny";
  }
}

export function normalizeAcpUpdate(
  update: Record<string, unknown>,
  ts: number,
): BgAgentEvent[] {
  const variant = String(update.sessionUpdate ?? update.type ?? "");
  switch (variant) {
    case "agent_message_chunk": {
      const delta = extractTextFromContent(update.content ?? update.text);
      return delta
        ? [{ type: "text.delta", channel: "output", delta, ts }]
        : [];
    }
    case "agent_thought_chunk": {
      const delta = extractTextFromContent(update.content ?? update.text);
      return delta
        ? [{ type: "text.delta", channel: "thought", delta, ts }]
        : [];
    }
    case "tool_call":
    case "tool_call_update": {
      const callId = String(update.toolCallId ?? update.id ?? "tool");
      const name = String(update.name ?? update.title ?? "tool");
      const kind = asString(update.kind);
      const rawStatus = String(update.status ?? "").toLowerCase();
      let phase: "started" | "updated" | "completed" | "failed";
      if (rawStatus === "completed" || rawStatus === "done") {
        phase = "completed";
      } else if (rawStatus === "failed" || rawStatus === "error") {
        phase = "failed";
      } else if (variant === "tool_call" || rawStatus === "pending") {
        phase = "started";
      } else {
        phase = "updated";
      }

      const diff = extractDiffFromContent(update.content);
      const output =
        extractTextFromContent(update.content) ||
        (typeof update.rawOutput === "string"
          ? update.rawOutput
          : update.rawOutput !== undefined
            ? JSON.stringify(update.rawOutput)
            : undefined);
      const autoReviewed = extractAutoReview(update._meta);

      return [
        {
          type: "tool.activity",
          callId,
          name,
          ...(kind ? { kind } : {}),
          phase,
          ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
          ...(output ? { output } : {}),
          ...(diff ? { diff } : {}),
          ...(autoReviewed !== undefined ? { autoReviewed } : {}),
          ts,
        },
      ];
    }
    case "plan": {
      const rawSteps = Array.isArray(update.entries)
        ? update.entries
        : Array.isArray(update.steps)
          ? update.steps
          : [];
      const steps = rawSteps.map((s, idx) => {
        const rec = isRecord(s) ? s : {};
        const rawSt = String(rec.status ?? "pending").toLowerCase();
        const status: "pending" | "in_progress" | "completed" | "failed" =
          rawSt === "in_progress" || rawSt === "running"
            ? "in_progress"
            : rawSt === "completed" || rawSt === "done"
              ? "completed"
              : rawSt === "failed" || rawSt === "error"
                ? "failed"
                : "pending";
        return {
          id: String(rec.id ?? `step_${idx + 1}`),
          title: String(rec.content ?? rec.title ?? ""),
          status,
        };
      });
      return [{ type: "plan.updated", steps, ts }];
    }
    case "usage_update": {
      const usageObj = isRecord(update.usage) ? update.usage : update;
      const costObj = isRecord(update.cost) ? update.cost : undefined;
      const rawCostUsd =
        asNumber(costObj?.amount) ??
        asNumber(usageObj.costUsd) ??
        asNumber(usageObj.cost_usd);
      const costUsdMicros =
        asNumber(usageObj.costUsdMicros) ??
        (rawCostUsd !== undefined
          ? Math.round(rawCostUsd * 1_000_000)
          : undefined);

      return [
        {
          type: "usage",
          inputTokens: asNumber(usageObj.inputTokens ?? usageObj.input_tokens),
          outputTokens: asNumber(
            usageObj.outputTokens ?? usageObj.output_tokens,
          ),
          cachedTokens: asNumber(
            usageObj.cachedTokens ??
              usageObj.cached_tokens ??
              usageObj.cacheReadTokens,
          ),
          reasoningTokens: asNumber(
            usageObj.reasoningTokens ??
              usageObj.thinkingTokens ??
              usageObj.thinking_tokens,
          ),
          ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
          contextWindow: asNumber(
            usageObj.contextWindow ?? usageObj.context_window ?? update.size,
          ),
          ...(typeof update.model === "string" ? { model: update.model } : {}),
          ts,
        },
      ];
    }
    case "state_update": {
      const st = String(update.state ?? "").toLowerCase();
      if (st === "waiting_permission") {
        return [{ type: "status", status: "waiting_permission", ts }];
      }
      if (st === "waiting_input") {
        return [{ type: "status", status: "waiting_input", ts }];
      }
      return [];
    }
    default:
      return [];
  }
}
