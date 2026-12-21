import { NOT_SHOWN, NOT_SHOWN_TAIL } from "@openbot/shared/component-markers";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";

const MAX_SANDBOXED_UI_BYTES = 64 * 1024;
const RENDERED_CONFIRMATION = "The interactive UI widget is rendered in chat.";

export const generateSandboxedUiSchema = z.object({
  html: z
    .string()
    .describe(
      "HTML markup to render inside the sandboxed iframe (no script tags needed if jsFunctions is provided).",
    ),
  css: z
    .string()
    .optional()
    .describe("Optional CSS styles scoped inside the sandboxed iframe."),
  jsFunctions: z
    .string()
    .optional()
    .describe("Optional JavaScript code executed inside the sandboxed iframe."),
  initialHeight: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe("Optional initial height in pixels for the rendered frame."),
  title: z
    .string()
    .optional()
    .describe("Short human-readable title for the interactive widget."),
});

export type GenerateSandboxedUiInput = z.infer<
  typeof generateSandboxedUiSchema
>;

function byteSize(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/**
 * Server-side `HeadlessTool` for `generateSandboxedUi`, matching `<SandboxedHtmlFrame>`
 * in `app/src/components/chat/tool-part-renderer.tsx`.
 */
export function createGenerateSandboxedUiTool(): HeadlessTool {
  return {
    definition: {
      name: "generateSandboxedUi",
      description:
        "Render a custom interactive HTML/CSS/JS UI widget inside a sandboxed iframe in chat. Use when a native gallery card (showTable, showBarChart, showLineChart, showMetrics, etc.) cannot express the visual or interactive widget the person asked for. Keep total html + css + jsFunctions under 64 KB.",
      parameters: z.toJSONSchema(generateSandboxedUiSchema) as Record<
        string,
        unknown
      >,
    },
    component: true,
    async execute(args) {
      const parsed = generateSandboxedUiSchema.safeParse(args);
      if (!parsed.success) {
        return `${NOT_SHOWN}Interactive UI widget. Invalid input: ${z.prettifyError(parsed.error)}.${NOT_SHOWN_TAIL}`;
      }
      const totalBytes =
        byteSize(parsed.data.html) +
        byteSize(parsed.data.css ?? "") +
        byteSize(parsed.data.jsFunctions ?? "");
      if (totalBytes > MAX_SANDBOXED_UI_BYTES) {
        return `${NOT_SHOWN}Interactive UI widget. Total size of html + css + jsFunctions (${totalBytes} bytes) exceeds the 64 KB limit.${NOT_SHOWN_TAIL}`;
      }
      return RENDERED_CONFIRMATION;
    },
  };
}
