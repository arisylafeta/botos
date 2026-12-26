import {
  type ChannelMessagePart,
  type ChannelMessageToolPart,
  type ChatStreamChunk,
  PAUSE_TOOLS,
} from "./types";

/**
 * Accumulates `ChannelMessagePart[]` from streamed `ChatStreamChunk`s
 * so completed, paused (`waiting_input`), and stopped turns persist cleanly.
 */
export function createMessagePartAccumulator() {
  const parts: ChannelMessagePart[] = [];
  const textPartIndex = new Map<string, number>();
  const reasoningPartIndex = new Map<string, number>();
  const toolPartIndex = new Map<string, number>();

  return {
    parts,
    push(chunk: ChatStreamChunk): void {
      switch (chunk.type) {
        case "text-start": {
          if (textPartIndex.has(chunk.id)) return;
          textPartIndex.set(chunk.id, parts.length);
          parts.push({ type: "text", text: "", state: "streaming" });
          return;
        }
        case "text-delta": {
          let idx = textPartIndex.get(chunk.id);
          if (idx === undefined) {
            idx = parts.length;
            textPartIndex.set(chunk.id, idx);
            parts.push({ type: "text", text: "", state: "streaming" });
          }
          const part = parts[idx];
          if (part?.type === "text") part.text += chunk.delta;
          return;
        }
        case "text-end": {
          const idx = textPartIndex.get(chunk.id);
          if (idx === undefined) return;
          const part = parts[idx];
          if (part?.type === "text") part.state = "done";
          return;
        }
        case "reasoning-start": {
          if (reasoningPartIndex.has(chunk.id)) return;
          reasoningPartIndex.set(chunk.id, parts.length);
          parts.push({ type: "reasoning", text: "", state: "streaming" });
          return;
        }
        case "reasoning-delta": {
          let idx = reasoningPartIndex.get(chunk.id);
          if (idx === undefined) {
            idx = parts.length;
            reasoningPartIndex.set(chunk.id, idx);
            parts.push({ type: "reasoning", text: "", state: "streaming" });
          }
          const part = parts[idx];
          if (part?.type === "reasoning") part.text += chunk.delta;
          return;
        }
        case "reasoning-end": {
          const idx = reasoningPartIndex.get(chunk.id);
          if (idx === undefined) return;
          const part = parts[idx];
          if (part?.type === "reasoning") part.state = "done";
          return;
        }
        case "file": {
          parts.push({
            type: "file",
            mediaType: chunk.mediaType,
            url: chunk.url,
            ...(chunk.filename ? { filename: chunk.filename } : {}),
          });
          return;
        }
        case "tool-input-start": {
          if (toolPartIndex.has(chunk.toolCallId)) return;
          toolPartIndex.set(chunk.toolCallId, parts.length);
          parts.push({
            type: `tool-${chunk.toolName}`,
            toolCallId: chunk.toolCallId,
            state: "input-streaming",
          });
          return;
        }
        case "tool-input-available": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx !== undefined && parts[idx]?.type.startsWith("tool-")) {
            parts[idx] = {
              type: `tool-${chunk.toolName}`,
              toolCallId: chunk.toolCallId,
              state: "input-available",
              input: chunk.input,
            };
            return;
          }
          toolPartIndex.set(chunk.toolCallId, parts.length);
          parts.push({
            type: `tool-${chunk.toolName}`,
            toolCallId: chunk.toolCallId,
            state: "input-available",
            input: chunk.input,
          });
          return;
        }
        case "tool-output-available": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx === undefined) return;
          const existing = parts[idx] as ChannelMessageToolPart | undefined;
          if (!existing?.type.startsWith("tool-")) return;
          parts[idx] = {
            ...existing,
            state: "output-available",
            output: chunk.output,
          };
          return;
        }
        case "tool-output-error": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx === undefined) return;
          const existing = parts[idx] as ChannelMessageToolPart | undefined;
          if (!existing?.type.startsWith("tool-")) return;
          parts[idx] = {
            ...existing,
            state: "output-error",
            errorText: chunk.errorText,
          };
          return;
        }
        case "tool-output-denied": {
          const idx = toolPartIndex.get(chunk.toolCallId);
          if (idx === undefined) return;
          const existing = parts[idx] as ChannelMessageToolPart | undefined;
          if (!existing?.type.startsWith("tool-")) return;
          parts[idx] = { ...existing, state: "output-denied" };
          return;
        }
        default:
          return;
      }
    },
    finalize(finalState: "done" | "streaming" = "done"): void {
      for (const part of parts) {
        if (part.type === "text" || part.type === "reasoning") {
          part.state = finalState;
        }
      }
    },
    hasPendingPauseTool(): boolean {
      return parts.some(
        (part) =>
          part.type.startsWith("tool-") &&
          "state" in part &&
          part.state === "input-available" &&
          PAUSE_TOOLS.has(part.type.slice("tool-".length)),
      );
    },
  };
}
