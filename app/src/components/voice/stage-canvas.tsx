import { IconPresentation } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useMemo } from "react";
import { Pill, type PillTone } from "@/components/liquid";
import { cn } from "@/lib/utils";
import type { LiveVisualArtifact, LiveVisualHighlight } from "@/lib/voice/live";

export type StageCanvasProps = {
  artifact: LiveVisualArtifact | null;
  theme: "light" | "dark";
  botName?: string;
  isUpdating?: boolean;
  className?: string;
};

type StageThemeVars = {
  bg: string;
  fg: string;
  muted: string;
  border: string;
  accent: string;
};

const SVG_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:;";

const HTML_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

const KIND_LABELS: Record<LiveVisualArtifact["kind"], string> = {
  html: "HTML",
  svg: "SVG",
  markdown: "Markdown",
  code: "Code",
};

const HIGHLIGHT_TONE_MAP: Record<
  NonNullable<LiveVisualHighlight["tone"]>,
  PillTone
> = {
  info: "accent",
  amber: "warning",
  green: "success",
};

function sanitizeCssValue(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[<>;\r\n]/.test(trimmed)) return fallback;
  return trimmed;
}

/**
 * Reads live computed semantic tokens from `document.documentElement` so
 * sandboxed `srcDoc` visuals inherit BotOS's active light/dark palette without
 * scattering hardcoded hex colors in JSX.
 */
function readStageThemeVars(): StageThemeVars {
  const fallback: StageThemeVars = {
    bg: "Canvas",
    fg: "CanvasText",
    muted: "GrayText",
    border: "ButtonBorder",
    accent: "Highlight",
  };
  if (typeof window === "undefined" || typeof document === "undefined") {
    return fallback;
  }
  const styles = window.getComputedStyle(document.documentElement);
  return {
    bg: sanitizeCssValue(styles.getPropertyValue("--background"), fallback.bg),
    fg: sanitizeCssValue(styles.getPropertyValue("--foreground"), fallback.fg),
    muted: sanitizeCssValue(
      styles.getPropertyValue("--muted-foreground"),
      fallback.muted,
    ),
    border: sanitizeCssValue(
      styles.getPropertyValue("--border"),
      fallback.border,
    ),
    accent: sanitizeCssValue(
      styles.getPropertyValue("--ring"),
      fallback.accent,
    ),
  };
}

function stripDangerousHeadTags(input: string): string {
  return input
    .replace(/<base\b[^>]*>/gi, "")
    .replace(
      /<meta\b[^>]*http-equiv\s*=\s*["']?(?:refresh|content-security-policy)["']?[^>]*>/gi,
      "",
    );
}

function buildBaseThemeCss(
  vars: StageThemeVars,
  theme: "light" | "dark",
): string {
  return `:root {
  color-scheme: ${theme};
  --bg: ${vars.bg};
  --fg: ${vars.fg};
  --muted: ${vars.muted};
  --border: ${vars.border};
  --accent: ${vars.accent};
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  min-height: 100%;
  background: var(--bg);
  color: var(--fg);
  font-family: "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased;
}`;
}

function buildSvgDoc(
  payload: string,
  vars: StageThemeVars,
  theme: "light" | "dark",
): string {
  const sanitized = stripDangerousHeadTags(payload).replace(
    /<script\b[\s\S]*?<\/script>/gi,
    "",
  );
  return `<!DOCTYPE html>
<html lang="en">
<head><meta http-equiv="Content-Security-Policy" content="${SVG_CSP}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${buildBaseThemeCss(vars, theme)}
body {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 1.5rem;
}
svg {
  max-width: 100%;
  max-height: calc(100vh - 3rem);
  height: auto;
  display: block;
}</style></head>
<body>${sanitized}</body>
</html>`;
}

function unwrapHtmlDocument(raw: string): { head: string; body: string } {
  const cleaned = stripDangerousHeadTags(raw)
    .replace(/^\s*<!doctype\b[^>]*>/i, "")
    .trim();

  const headMatch = cleaned.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);

  if (headMatch || bodyMatch) {
    const head = headMatch?.[1]?.trim() ?? "";
    const body =
      bodyMatch?.[1]?.trim() ??
      cleaned
        .replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, "")
        .replace(/<\/?html\b[^>]*>/gi, "")
        .trim();
    return { head, body };
  }

  return {
    head: "",
    body: cleaned.replace(/<\/?html\b[^>]*>/gi, "").trim(),
  };
}

function buildHtmlDoc(
  payload: string,
  vars: StageThemeVars,
  theme: "light" | "dark",
): string {
  const { head, body } = unwrapHtmlDocument(payload);
  return `<!DOCTYPE html>
<html lang="en">
<head><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${buildBaseThemeCss(vars, theme)}
body {
  padding: 1.25rem;
  line-height: 1.55;
}</style>${head}</head>
<body>${body}</body>
</html>`;
}

type MarkdownLineItem = {
  id: string;
  text: string;
};

type MarkdownBlock =
  | { id: string; type: "heading"; level: 1 | 2 | 3; text: string }
  | { id: string; type: "code"; language?: string; code: string }
  | { id: string; type: "quote"; lines: MarkdownLineItem[] }
  | { id: string; type: "list"; ordered: boolean; items: MarkdownLineItem[] }
  | { id: string; type: "paragraph"; text: string };

function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const startLine = i;
      const language = trimmed.slice(3).trim() || undefined;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({
        id: `code-${startLine}`,
        type: "code",
        ...(language ? { language } : {}),
        code: codeLines.join("\n"),
      });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1]?.length ?? 1) as 1 | 2 | 3;
      blocks.push({
        id: `heading-${i}`,
        type: "heading",
        level,
        text: headingMatch[2] ?? "",
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const startLine = i;
      const quoteLines: MarkdownLineItem[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push({
          id: `q-${i}`,
          text: (lines[i] ?? "").trim().replace(/^>\s?/, ""),
        });
        i += 1;
      }
      blocks.push({
        id: `quote-${startLine}`,
        type: "quote",
        lines: quoteLines,
      });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const startLine = i;
      const ordered = /^\d+\.\s+/.test(trimmed);
      const pattern = ordered ? /^\d+\.\s+/ : /^[-*+]\s+/;
      const items: MarkdownLineItem[] = [];
      while (i < lines.length && pattern.test((lines[i] ?? "").trim())) {
        items.push({
          id: `li-${i}`,
          text: (lines[i] ?? "").trim().replace(pattern, ""),
        });
        i += 1;
      }
      blocks.push({
        id: `list-${startLine}`,
        type: "list",
        ordered,
        items,
      });
      continue;
    }

    const startLine = i;
    const paraLines: string[] = [];
    while (i < lines.length) {
      const next = (lines[i] ?? "").trim();
      if (
        !next ||
        next.startsWith("```") ||
        /^#{1,3}\s+/.test(next) ||
        next.startsWith(">") ||
        /^[-*+]\s+/.test(next) ||
        /^\d+\.\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({
      id: `para-${startLine}`,
      type: "paragraph",
      text: paraLines.join(" "),
    });
  }

  return blocks;
}

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      nodes.push(text.slice(lastIndex, matchIndex));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground"
          key={`${keyPrefix}-code-${matchIndex}`}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong
          className="font-semibold text-foreground"
          key={`${keyPrefix}-bold-${matchIndex}`}
        >
          {token.slice(2, -2)}
        </strong>,
      );
    }
    lastIndex = matchIndex + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function MarkdownStageView({ content }: { content: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div className="h-full w-full overflow-y-auto px-6 py-5 sm:px-8 sm:py-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 pb-20 text-foreground text-sm leading-relaxed">
        {blocks.map((block) => {
          switch (block.type) {
            case "heading": {
              if (block.level === 1) {
                return (
                  <h1
                    className="font-semibold text-foreground text-xl tracking-tight"
                    key={block.id}
                  >
                    {renderInlineMarkdown(block.text, block.id)}
                  </h1>
                );
              }
              if (block.level === 2) {
                return (
                  <h2
                    className="pt-1 font-semibold text-foreground text-lg tracking-tight"
                    key={block.id}
                  >
                    {renderInlineMarkdown(block.text, block.id)}
                  </h2>
                );
              }
              return (
                <h3
                  className="pt-1 font-medium text-base text-foreground tracking-tight"
                  key={block.id}
                >
                  {renderInlineMarkdown(block.text, block.id)}
                </h3>
              );
            }
            case "code":
              return (
                <div
                  className="overflow-hidden rounded-xl border border-border/60 bg-background/80"
                  key={block.id}
                >
                  {block.language ? (
                    <div className="border-border/50 border-b px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                      {block.language}
                    </div>
                  ) : null}
                  <pre className="overflow-x-auto p-3.5 font-mono text-foreground text-xs leading-relaxed">
                    <code>{block.code}</code>
                  </pre>
                </div>
              );
            case "quote":
              return (
                <blockquote
                  className="border-ring/50 border-l-2 pl-4 text-muted-foreground italic"
                  key={block.id}
                >
                  {block.lines.map((line) => (
                    <p key={line.id}>
                      {renderInlineMarkdown(line.text, line.id)}
                    </p>
                  ))}
                </blockquote>
              );
            case "list": {
              const ListTag = block.ordered ? "ol" : "ul";
              return (
                <ListTag
                  className={cn(
                    "flex flex-col gap-1.5 pl-5 text-foreground/90",
                    block.ordered ? "list-decimal" : "list-disc",
                  )}
                  key={block.id}
                >
                  {block.items.map((item) => (
                    <li key={item.id}>
                      {renderInlineMarkdown(item.text, item.id)}
                    </li>
                  ))}
                </ListTag>
              );
            }
            default:
              return (
                <p className="text-foreground/90" key={block.id}>
                  {renderInlineMarkdown(block.text, block.id)}
                </p>
              );
          }
        })}
      </div>
    </div>
  );
}

const STAGE_EASE = [0.22, 1, 0.36, 1] as const;

export function StageCanvas({
  artifact,
  theme,
  botName,
  isUpdating = false,
  className,
}: StageCanvasProps) {
  const reducedMotion = useReducedMotion();

  const srcDoc = useMemo(() => {
    if (!artifact || (artifact.kind !== "svg" && artifact.kind !== "html")) {
      return null;
    }
    const themeVars = readStageThemeVars();
    return artifact.kind === "svg"
      ? buildSvgDoc(artifact.payload, themeVars, theme)
      : buildHtmlDoc(artifact.payload, themeVars, theme);
  }, [artifact, theme]);

  const kindLabel = artifact
    ? artifact.kind === "code" && artifact.language
      ? `${KIND_LABELS.code} · ${artifact.language}`
      : KIND_LABELS[artifact.kind]
    : "Ready";

  const stageKey = artifact?.id ?? "empty";
  const displayBotName = botName?.trim() || "your Bot";

  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-border/60 bg-card/60",
        className,
      )}
      data-stage-artifact-id={artifact?.id ?? "empty"}
      data-stage-kind={artifact?.kind ?? "empty"}
    >
      {/* Subtle top progress/shimmer bar while stage is updating */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden transition-opacity duration-200",
          isUpdating ? "opacity-100" : "opacity-0",
        )}
      >
        {isUpdating ? (
          reducedMotion ? (
            <div className="h-full w-full bg-ring/60" />
          ) : (
            <motion.div
              animate={{ x: ["-100%", "260%"] }}
              className="h-full w-2/5 rounded-full bg-ring/85"
              initial={{ x: "-100%" }}
              transition={{
                duration: 1.35,
                ease: "easeInOut",
                repeat: Number.POSITIVE_INFINITY,
              }}
            />
          )
        ) : null}
      </div>

      {/* Subtle, crisp stage header bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/50 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate font-medium text-foreground text-sm tracking-tight">
            {artifact ? artifact.title : "Stage"}
          </h2>
          <Pill className="h-5 px-2 text-[11px]" tone="neutral">
            {kindLabel}
          </Pill>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isUpdating ? (
            <Pill
              className={cn(
                "h-5 px-2.5 text-[11px]",
                !reducedMotion && "animate-pulse",
              )}
              dot
              tone="accent"
            >
              Updating stage…
            </Pill>
          ) : null}

          {artifact?.highlights && artifact.highlights.length > 0
            ? artifact.highlights.map((highlight) => (
                <Pill
                  className="h-5 max-w-[14rem] truncate px-2 text-[11px]"
                  dot
                  key={highlight.id}
                  tone={HIGHLIGHT_TONE_MAP[highlight.tone ?? "info"]}
                >
                  {highlight.label}
                </Pill>
              ))
            : null}
        </div>
      </div>

      {/* Sandboxed / native / empty stage body with fluid crossfade */}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-background/50">
        <AnimatePresence initial={false} mode="wait">
          <motion.div
            animate={
              reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }
            }
            className="h-full w-full"
            exit={
              reducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.99, y: -4 }
            }
            initial={
              reducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.985, y: 6 }
            }
            key={stageKey}
            transition={
              reducedMotion
                ? { duration: 0.12 }
                : { duration: 0.28, ease: STAGE_EASE }
            }
          >
            {artifact === null ? (
              <div
                className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center"
                style={{
                  backgroundImage:
                    "radial-gradient(circle, color-mix(in oklab, var(--border) 55%, transparent) 1px, transparent 1px)",
                  backgroundSize: "20px 20px",
                }}
              >
                <div className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-card/80 text-muted-foreground/70">
                  <IconPresentation className="size-5" />
                </div>
                <p className="max-w-md text-balance text-muted-foreground text-sm leading-relaxed">
                  Stage ready — ask {displayBotName} to sketch a diagram,
                  compare options, or walk through a plan.
                </p>
              </div>
            ) : artifact.kind === "svg" && srcDoc !== null ? (
              <iframe
                className="h-full w-full border-0 bg-transparent"
                key={artifact.id}
                referrerPolicy="no-referrer"
                sandbox=""
                srcDoc={srcDoc}
                title={artifact.title}
              />
            ) : artifact.kind === "html" && srcDoc !== null ? (
              <iframe
                className="h-full w-full border-0 bg-transparent"
                key={artifact.id}
                referrerPolicy="no-referrer"
                sandbox="allow-scripts"
                srcDoc={srcDoc}
                title={artifact.title}
              />
            ) : artifact.kind === "markdown" ? (
              <MarkdownStageView content={artifact.payload} />
            ) : (
              <div className="h-full w-full overflow-auto px-5 py-4 pb-24">
                <pre className="font-mono text-foreground text-xs leading-relaxed">
                  <code>{artifact.payload}</code>
                </pre>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
