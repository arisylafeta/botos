import type * as PiCore from "@mariozechner/pi-agent-core";
import type * as Pi from "@mariozechner/pi-ai";
import type { AgUiMessage } from "@openbot/toolkit/turn";
import { ZERO_USAGE } from "./pi-turn";

type R = Record<string, unknown>;

export function getAgMessageText(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .flatMap((p) => (p?.type === "text" && p.text ? [String(p.text)] : []))
    .join("\n");
}

function toParts(c: unknown): (Pi.TextContent | Pi.ImageContent)[] {
  if (typeof c === "string") return [{ type: "text", text: c }];
  const out: (Pi.TextContent | Pi.ImageContent)[] = [];
  for (const p of Array.isArray(c) ? c : []) {
    if (p?.type === "text" && p.text !== undefined) {
      out.push({ type: "text", text: String(p.text) });
    } else if (p?.type === "image" && p.source?.type === "data") {
      out.push({
        type: "image",
        data: String(p.source.value),
        mimeType: p.source.mimeType ?? "image/png",
      });
    } else if (p?.type === "image" && p.source?.type === "url") {
      out.push({ type: "text", text: `[Image URL: ${p.source.value}]` });
    }
  }
  return out.length ? out : [{ type: "text", text: "" }];
}

function parseArgs(raw?: string): R {
  if (!raw?.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as R)
      : { value: v };
  } catch {
    return {};
  }
}

export function agMessagesToPi(
  msgs: readonly AgUiMessage[],
  m: Pi.Model<Pi.Api>,
): PiCore.AgentMessage[] {
  const now = Date.now();
  const names = new Map<string, string>();
  const out: PiCore.AgentMessage[] = [];
  for (const x of msgs) {
    if (x.role === "user") {
      const content =
        typeof x.content === "string" ? x.content : toParts(x.content);
      out.push({ role: "user", content, timestamp: now });
    } else if (x.role === "assistant") {
      const content: (Pi.TextContent | Pi.ToolCall)[] = [];
      const t = getAgMessageText(x.content);
      if (t) content.push({ type: "text", text: t });
      for (const tc of x.toolCalls ?? []) {
        names.set(tc.id, tc.function.name);
        content.push({
          type: "toolCall",
          id: tc.id,
          name: tc.function.name,
          arguments: parseArgs(tc.function.arguments),
        });
      }
      if (content.length) {
        out.push({
          role: "assistant",
          content,
          api: m.api,
          provider: m.provider,
          model: m.id,
          usage: ZERO_USAGE,
          stopReason: x.toolCalls?.length ? "toolUse" : "stop",
          timestamp: now,
        });
      }
    } else if (x.role === "tool" && x.toolCallId) {
      out.push({
        role: "toolResult",
        toolCallId: x.toolCallId,
        toolName: names.get(x.toolCallId) ?? "tool",
        content: toParts(x.content),
        isError: Boolean(x.error),
        timestamp: now,
      });
    }
  }
  return out;
}
