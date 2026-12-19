import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { LiveVisualArtifact, LiveVisualHighlight } from "./live-sideband";

export const MAX_STAGE_PAYLOAD_BYTES = 65_536;
export const MAX_STAGE_TITLE_CHARS = 120;
export const MAX_STAGE_HIGHLIGHTS = 6;
export const MAX_STAGE_HIGHLIGHT_CHARS = 120;

const VALID_KINDS = new Set<LiveVisualArtifact["kind"]>([
  "html",
  "svg",
  "markdown",
  "code",
]);

const VALID_TONES = new Set<NonNullable<LiveVisualHighlight["tone"]>>([
  "info",
  "amber",
  "green",
]);

function isValidKind(value: unknown): value is LiveVisualArtifact["kind"] {
  return (
    typeof value === "string" &&
    VALID_KINDS.has(value as LiveVisualArtifact["kind"])
  );
}

function isValidTone(
  value: unknown,
): value is NonNullable<LiveVisualHighlight["tone"]> {
  return (
    typeof value === "string" &&
    VALID_TONES.has(value as NonNullable<LiveVisualHighlight["tone"]>)
  );
}

export function createPresentOnStageTool(
  onVisual: (artifact: LiveVisualArtifact) => void,
): HeadlessTool {
  return {
    definition: {
      name: "present_on_stage",
      description:
        "Display a live visual artifact (self-contained HTML, SVG, Markdown, or code) on the user's main stage during a voice call. Use whenever a visual beats spoken text, then speak a brief 1–2 sentence walkthrough.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "title", "payload"],
        properties: {
          kind: {
            type: "string",
            enum: ["html", "svg", "markdown", "code"],
            description: "Format of the visual to render on the main stage.",
          },
          title: {
            type: "string",
            description: `Concise heading for the stage (1–${MAX_STAGE_TITLE_CHARS} characters).`,
          },
          payload: {
            type: "string",
            description: `Self-contained content to render (max ${MAX_STAGE_PAYLOAD_BYTES} UTF-8 bytes, zero external URLs for html/svg).`,
          },
          language: {
            type: "string",
            description:
              "Optional syntax language when kind is 'code' (for example 'ts', 'python', or 'sql').",
          },
          highlights: {
            type: "array",
            maxItems: MAX_STAGE_HIGHLIGHTS,
            description: `Optional key takeaway pills shown alongside the stage (max ${MAX_STAGE_HIGHLIGHTS} items, <= ${MAX_STAGE_HIGHLIGHT_CHARS} chars each).`,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label"],
              properties: {
                label: { type: "string" },
                tone: {
                  type: "string",
                  enum: ["info", "amber", "green"],
                },
              },
            },
          },
        },
      },
    },
    execute: async (args, context) => {
      if (context.signal.aborted) {
        throw new Error("Stage presentation was aborted.");
      }

      if (!args || typeof args !== "object" || Array.isArray(args)) {
        return "Invalid arguments: expected an object with kind, title, and payload.";
      }

      const raw = args as Record<string, unknown>;

      if (!isValidKind(raw.kind)) {
        return 'Invalid kind: expected one of "html", "svg", "markdown", or "code".';
      }

      if (typeof raw.title !== "string" || raw.title.trim().length === 0) {
        return "Invalid title: title must be a non-empty string.";
      }
      const title = raw.title.trim().slice(0, MAX_STAGE_TITLE_CHARS).trim();

      if (typeof raw.payload !== "string" || raw.payload.trim().length === 0) {
        return "Invalid payload: payload must be a non-empty string.";
      }
      const bytes = Buffer.byteLength(raw.payload, "utf8");
      if (bytes > MAX_STAGE_PAYLOAD_BYTES) {
        return `Payload too large (${bytes} UTF-8 bytes; max is ${MAX_STAGE_PAYLOAD_BYTES} bytes). Simplify the visual and call present_on_stage again.`;
      }

      const language =
        typeof raw.language === "string" && raw.language.trim().length > 0
          ? raw.language.trim()
          : undefined;

      let highlights: LiveVisualHighlight[] | undefined;
      if (Array.isArray(raw.highlights)) {
        const parsed: LiveVisualHighlight[] = [];
        for (const item of raw.highlights) {
          if (parsed.length >= MAX_STAGE_HIGHLIGHTS) break;
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            continue;
          }
          const rec = item as Record<string, unknown>;
          if (typeof rec.label !== "string") continue;
          const label = rec.label
            .trim()
            .slice(0, MAX_STAGE_HIGHLIGHT_CHARS)
            .trim();
          if (label.length === 0) continue;
          parsed.push({
            id: crypto.randomUUID(),
            label,
            ...(isValidTone(rec.tone) ? { tone: rec.tone } : {}),
          });
        }
        if (parsed.length > 0) {
          highlights = parsed;
        }
      }

      const artifact: LiveVisualArtifact = {
        id: crypto.randomUUID(),
        kind: raw.kind,
        title,
        payload: raw.payload,
        ...(language !== undefined ? { language } : {}),
        ...(highlights !== undefined ? { highlights } : {}),
        updatedAt: new Date().toISOString(),
      };

      onVisual(artifact);

      return `Presented "${title}" on the main stage. Speak a brief 1–2 sentence walkthrough instead of reading the content aloud.`;
    },
  };
}
