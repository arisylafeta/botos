import {
  type CommandSummary,
  summarizeShellCommand,
} from "@openbot/shared/command-summary";
import {
  type ConnectPrompt,
  REQUEST_APP_CONNECT_TOOL,
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { HANDED_OVER } from "@openbot/shared/handoff-markers";
import { readToolName } from "@openbot/shared/tool-name";
import {
  IconAlertCircle,
  IconArrowForwardUp,
  IconCheck,
  IconFileText,
  IconKey,
  IconLock,
  IconSearch,
  IconTerminal2,
  IconTool,
  IconWorld,
} from "@tabler/icons-react";
import { useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  ArtifactCreateCard,
  ArtifactEditCard,
} from "@/components/artifacts/artifact-chat-card";
import { AppAccessCard } from "@/components/channels/app-access-card";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ToolLine } from "@/components/channels/tool-line";
import { ActivityReportCard } from "@/components/gallery/activity";
import {
  ChecklistCard,
  MetricsCard,
  NoticeCard,
  RecordCard,
} from "@/components/gallery/cards";
import {
  AreaChartCard,
  BarChartCard,
  LineChartCard,
  PieChartCard,
  ProgressChartCard,
} from "@/components/gallery/charts";
import { ApprovalCard, ChoiceCard } from "@/components/gallery/decisions";
import { FormCard } from "@/components/gallery/form";
import { GalleryFrame } from "@/components/gallery/frame";
import { QuoteCard } from "@/components/gallery/quote";
import { RefusedCard } from "@/components/gallery/refused";
import { DataTable } from "@/components/gallery/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  SubmitToolOutputPayload,
  SubmitToolOutputResult,
} from "@/lib/chat/types";
import { showComputerView } from "@/lib/computers/panel-view";
import { sentFileOf } from "@/lib/computers/sent-file";
import { cutOffStep, flaggedFailure } from "@/lib/plugins/tool-result";
import { AppConnectPauseCard } from "./app-connect-pause-card";
import { GeneratedImageCard } from "./generated-image-card";
import { SandboxedHtmlFrame } from "./sandboxed-html-frame";
import { VaultSecretCard } from "./vault-secret-card";

const NOT_SHOWN_PREFIX = "[not shown]";

export type ToolPartLike = {
  type: string;
  toolName?: string;
  toolCallId: string;
  state:
    | "input-streaming"
    | "input-available"
    | "output-available"
    | "output-error"
    | "output-denied";
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

export type ToolBotInfo = {
  id: string;
  name: string;
  avatarSeed: string;
  href?: string;
};

export type ToolPartRendererProps = {
  part: ToolPartLike;
  agentId?: string;
  runId?: string | null;
  computerId?: string;
  /** True only when this part is still the latest item in the thread. */
  isLatest?: boolean;
  /** Optional lookup so `message_bot` rows can show the target Bot's avatar, name, and link. */
  botOf?: (botIdOrName: string) => ToolBotInfo | undefined;
  onSubmitToolOutput?: (
    payload: SubmitToolOutputPayload,
  ) => Promise<SubmitToolOutputResult>;
  /** Opens or focuses a workspace artifact tab in the Artifact Pane. */
  onOpenArtifact?: (artifactId: string) => void;
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringifyResult(output: unknown): string | undefined {
  if (output === undefined) return undefined;
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output);
  } catch {
    return String(output);
  }
}

function refusalReason(output: unknown): string | null {
  if (typeof output !== "string") return null;
  if (!output.startsWith(NOT_SHOWN_PREFIX)) return null;
  return output.slice(NOT_SHOWN_PREFIX.length).trim() || "Not available.";
}

function toolDisplayLabel(toolName: string, running: boolean): string {
  const friendly = readToolName(toolName, running).label;
  return friendly || toolName;
}

function toolInputDetail(input: Record<string, unknown>): string | undefined {
  for (const key of [
    "url",
    "path",
    "command",
    "cmd",
    "query",
    "title",
    "site",
  ]) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

function isCommandTool(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  return (
    lower === "computer_run_command" ||
    lower === "host_run_command" ||
    lower === "run_command" ||
    lower === "execute_command" ||
    lower === "bash" ||
    lower === "shell" ||
    lower.endsWith("_run_command") ||
    lower.endsWith("_execute_command")
  );
}

/**
 * Whether a tool call failed, timed out, was stopped, denied, or exited with a non-zero code.
 * Used to tint its single tool-rail line red (`text-destructive`) and count failures in summaries.
 */
export function isFailedToolPart(part: ToolPartLike): boolean {
  if (part.state === "output-error" || part.state === "output-denied") {
    return true;
  }
  if (part.state !== "output-available") {
    return false;
  }
  const out = asObject(part.output);
  if (
    out.timedOut === true ||
    out.stopped === true ||
    out.aborted === true ||
    out.ok === false ||
    out.error === true ||
    (typeof out.exitCode === "number" && out.exitCode !== 0)
  ) {
    return true;
  }
  if (typeof part.output === "string") {
    const trimmed = part.output.trim();
    if (
      /^Exit code [1-9]\d*\b/i.test(trimmed) ||
      /^Stopped:\s*/i.test(trimmed) ||
      cutOffStep(part.output) ||
      flaggedFailure(part.output) !== undefined
    ) {
      return true;
    }
  }
  return false;
}

function toolNameOf(part: Pick<ToolPartLike, "type" | "toolName">): string {
  if (part.type === "dynamic-tool" && typeof part.toolName === "string") {
    return part.toolName;
  }
  return part.type.startsWith("tool-")
    ? part.type.slice("tool-".length)
    : part.type;
}

function connectPromptOf(output: unknown): ConnectPrompt | null {
  const text =
    typeof output === "string"
      ? output
      : output &&
          typeof output === "object" &&
          !Array.isArray(output) &&
          typeof (output as { raw?: unknown }).raw === "string"
        ? (output as { raw: string }).raw
        : null;
  if (!text) return null;
  const trimmed = text.replace(/^Refused\.\s*/i, "");
  return readConnectPrompt(trimmed);
}

const DECISION_TOOLS = new Set(["askApproval", "askChoice", "askForm"]);
const HUMAN_WAIT_TOOLS = new Set([
  "computer_request_secret",
  "computer_request_help",
  "computer_request_sign_in",
  "vault_request_secret",
  REQUEST_APP_CONNECT_TOOL,
]);
const GALLERY_TOOLS = new Set([
  "showTable",
  "showBarChart",
  "showLineChart",
  "showAreaChart",
  "showPieChart",
  "showProgressChart",
  "showMetrics",
  "showChecklist",
  "showNotice",
  "showQuote",
  "showRecordCard",
  "showActivityReport",
]);
const INLINE_TOOLS = new Set([
  "generateSandboxedUi",
  "generate_image",
  "computer_send_file",
  "message_bot",
  "artifact_create",
  "artifact_edit",
]);

/**
 * Whether a tool call is background work — a search, a fetch, a shell command, an MCP call — that
 * can be folded into the working bar while it runs and into one quiet disclosure once it is done.
 * Questions for the person, drawn cards, sent files and refusals are the reply itself and stay inline.
 */
export function isFoldableToolPart(part: ToolPartLike): boolean {
  const name = toolNameOf(part);
  if (
    DECISION_TOOLS.has(name) ||
    HUMAN_WAIT_TOOLS.has(name) ||
    GALLERY_TOOLS.has(name) ||
    INLINE_TOOLS.has(name) ||
    name === SHOW_APP_ACCESS_TOOL
  ) {
    return false;
  }
  if (connectPromptOf(part.output) !== null) {
    return false;
  }
  return refusalReason(part.output) === null;
}

const DETAIL_MAX = 48;

function shortDetail(input: Record<string, unknown>): string | undefined {
  const raw = toolInputDetail(input);
  if (!raw) return undefined;
  let text = raw.replace(/\s+/g, " ");
  if (/^https?:\/\//i.test(text)) {
    try {
      text = new URL(text).hostname.replace(/^www\./, "");
    } catch {
      // Not a URL after all: keep the text.
    }
  }
  return text.length > DETAIL_MAX
    ? `${text.slice(0, DETAIL_MAX - 1).trimEnd()}…`
    : text;
}

function summarizeCommandPart(
  part: ToolPartLike,
  running: boolean,
): CommandSummary | null {
  if (!isCommandTool(toolNameOf(part))) return null;
  const input = asObject(part.input);
  const command =
    asString(input.command) ||
    asString(input.cmd) ||
    toolInputDetail(input) ||
    "";
  const explicitSummary =
    asString(input.summary).trim() ||
    asString(input.description).trim() ||
    undefined;
  return summarizeShellCommand(command, running, explicitSummary);
}

/** One line for what a tool call is doing (or did): "Searching the web · Bitcoin price today". */
export function describeToolActivity(
  part: ToolPartLike,
  running: boolean,
): string {
  const commandSummary = summarizeCommandPart(part, running);
  if (commandSummary) {
    return commandSummary.detail
      ? `${commandSummary.label} · ${commandSummary.detail}`
      : commandSummary.label;
  }
  const label = toolDisplayLabel(toolNameOf(part), running).replace(/…$/, "");
  const detail = shortDetail(asObject(part.input));
  return detail ? `${label} · ${detail}` : label;
}

/** The disclosure line for a finished run of folded tool calls. */
export function summarizeToolRun(parts: readonly ToolPartLike[]): string {
  const labels = [
    ...new Set(
      parts.map((p) => {
        const commandSummary = summarizeCommandPart(p, false);
        if (commandSummary) return commandSummary.label;
        return toolDisplayLabel(toolNameOf(p), false).replace(/…$/, "");
      }),
    ),
  ];
  const failed = parts.filter(isFailedToolPart).length;
  const base =
    parts.length === 1 && parts[0]
      ? describeToolActivity(parts[0], false)
      : labels.length <= 2
        ? labels.join(" · ")
        : `Used ${parts.length} tools`;
  return failed > 0 ? `${base} · ${failed} failed` : base;
}

function DecisionToolCard({
  toolName,
  part,
  runId,
  onSubmitToolOutput,
}: {
  toolName: "askApproval" | "askChoice" | "askForm";
  part: ToolPartLike;
  runId?: string | null;
  onSubmitToolOutput?: ToolPartRendererProps["onSubmitToolOutput"];
}) {
  const args = asObject(part.input);
  const [error, setError] = useState<string | null>(null);
  const status =
    part.state === "input-streaming"
      ? "inProgress"
      : part.state === "input-available"
        ? "executing"
        : "complete";

  const canRespond =
    part.state === "input-available" && Boolean(runId && onSubmitToolOutput);
  const requestId =
    typeof args.requestId === "string" ? args.requestId : undefined;

  const respond = canRespond
    ? async (value: unknown) => {
        if (!runId || !onSubmitToolOutput) return;
        setError(null);
        const result = await onSubmitToolOutput({
          runId,
          toolCallId: part.toolCallId,
          output: value,
          ...(requestId ? { requestId } : {}),
        });
        if (!result.ok) {
          setError(result.error);
        }
      }
    : undefined;

  const result = stringifyResult(part.output);
  type ApprovalExecArgs = Extract<
    Parameters<typeof ApprovalCard>[0],
    { status: "executing" }
  >["args"];
  type ChoiceExecArgs = Extract<
    Parameters<typeof ChoiceCard>[0],
    { status: "executing" }
  >["args"];

  return (
    <div className="my-2">
      {toolName === "askApproval" ? (
        status === "inProgress" ? (
          <ApprovalCard
            args={args as Partial<ApprovalExecArgs>}
            respond={undefined}
            result={undefined}
            status="inProgress"
          />
        ) : status === "executing" ? (
          <ApprovalCard
            args={args as unknown as ApprovalExecArgs}
            respond={respond as never}
            result={undefined}
            status="executing"
          />
        ) : (
          <ApprovalCard
            args={args as unknown as ApprovalExecArgs}
            respond={undefined}
            result={result ?? ""}
            status="complete"
          />
        )
      ) : toolName === "askChoice" ? (
        status === "inProgress" ? (
          <ChoiceCard
            args={args as Partial<ChoiceExecArgs>}
            respond={undefined}
            result={undefined}
            status="inProgress"
          />
        ) : status === "executing" ? (
          <ChoiceCard
            args={args as unknown as ChoiceExecArgs}
            respond={respond as never}
            result={undefined}
            status="executing"
          />
        ) : (
          <ChoiceCard
            args={args as unknown as ChoiceExecArgs}
            respond={undefined}
            result={result ?? ""}
            status="complete"
          />
        )
      ) : (
        <FormCard
          args={args}
          respond={respond}
          result={result}
          status={status}
        />
      )}
      {error ? (
        <p className="mt-1.5 text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ComputerHumanWaitCard({
  toolName,
  part,
  runId,
  onSubmitToolOutput,
}: {
  toolName:
    | "computer_request_secret"
    | "computer_request_help"
    | "computer_request_sign_in";
  part: ToolPartLike;
  runId?: string | null;
  onSubmitToolOutput?: ToolPartRendererProps["onSubmitToolOutput"];
}) {
  const args = asObject(part.input);
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = part.state === "output-available";
  const waiting = part.state === "input-available";
  const requestId =
    typeof args.requestId === "string" ? args.requestId : undefined;

  const title =
    toolName === "computer_request_secret"
      ? `Secret requested${typeof args.ref === "string" ? `: ${args.ref}` : ""}`
      : toolName === "computer_request_sign_in"
        ? `Sign in required${typeof args.site === "string" ? `: ${args.site}` : ""}`
        : "Your help is needed";
  const reason =
    typeof args.reason === "string" && args.reason.trim()
      ? args.reason.trim()
      : "Complete this step and continue when ready.";

  const submit = async (output: unknown) => {
    if (!runId || !onSubmitToolOutput) return;
    setSubmitting(true);
    setError(null);
    const res = await onSubmitToolOutput({
      runId,
      toolCallId: part.toolCallId,
      output,
      ...(requestId ? { requestId } : {}),
    });
    setSubmitting(false);
    if (!res.ok) setError(res.error);
  };

  return (
    <div className="my-2">
      <GalleryFrame title={title}>
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-2 text-muted-foreground text-sm">
            {toolName === "computer_request_secret" ? (
              <IconKey className="mt-0.5 size-4 shrink-0" />
            ) : (
              <IconLock className="mt-0.5 size-4 shrink-0" />
            )}
            <p className="min-w-0 leading-relaxed">{reason}</p>
          </div>
          {done ? (
            <p className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
              <IconCheck className="size-3.5" />
              Completed
            </p>
          ) : waiting && runId && onSubmitToolOutput ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              {toolName === "computer_request_secret" ? (
                <Input
                  autoComplete="off"
                  className="rounded-full"
                  onChange={(event) => setValue(event.target.value)}
                  placeholder={
                    typeof args.field === "string"
                      ? args.field
                      : "Enter secret value"
                  }
                  type="password"
                  value={value}
                />
              ) : null}
              <Button
                className="rounded-full"
                disabled={
                  submitting ||
                  (toolName === "computer_request_secret" && !value.trim())
                }
                onClick={() =>
                  void submit(
                    toolName === "computer_request_secret"
                      ? { provided: true, secret: value }
                      : { status: "done" },
                  )
                }
                size="sm"
                type="button"
              >
                {toolName === "computer_request_secret"
                  ? "Send privately"
                  : "I'm done — continue"}
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">
              Waiting for your response…
            </p>
          )}
          {error ? (
            <p className="text-destructive text-xs" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </GalleryFrame>
    </div>
  );
}

function formatToolDetail(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  }
  return trimmed;
}

function iconForTool(toolName: string) {
  const lower = toolName.toLowerCase();
  if (
    lower.startsWith("computer_") ||
    lower.includes("command") ||
    lower.includes("shell") ||
    lower === "bash"
  ) {
    return <IconTerminal2 aria-hidden className="size-3.5" stroke={1.75} />;
  }
  if (lower.includes("search")) {
    return <IconSearch aria-hidden className="size-3.5" stroke={1.75} />;
  }
  if (
    lower.includes("web") ||
    lower.includes("fetch") ||
    lower.includes("browse") ||
    lower.includes("page") ||
    lower.includes("url")
  ) {
    return <IconWorld aria-hidden className="size-3.5" stroke={1.75} />;
  }
  if (
    lower.includes("file") ||
    lower.includes("read") ||
    lower.includes("write") ||
    lower.includes("doc")
  ) {
    return <IconFileText aria-hidden className="size-3.5" stroke={1.75} />;
  }
  return <IconTool aria-hidden className="size-3.5" stroke={1.75} />;
}

/**
 * Pure, stateless renderer mapping typed AI SDK `tool-<name>` parts to:
 * - 9 Native Gallery components (plus `showAreaChart`, `showProgressChart`, `showRecordCard`)
 * - `<SandboxedHtmlFrame>` for `generateSandboxedUi`
 * - Read-only computer displays (`SentFileCard`, `ToolLine`)
 * - Interactive reload-safe decision & computer human-wait cards
 * - Expandable `<ToolLine>` fallback for shell commands and every other tool call.
 */
export function ToolPartRenderer({
  part,
  agentId,
  runId,
  computerId,
  isLatest,
  botOf,
  onSubmitToolOutput,
  onOpenArtifact,
}: ToolPartRendererProps) {
  const toolName = toolNameOf(part);
  const input = asObject(part.input);
  const running =
    part.state === "input-streaming" || part.state === "input-available";
  const failed = isFailedToolPart(part);
  const refused = refusalReason(part.output);

  if (refused) {
    return (
      <div className="my-2">
        <RefusedCard
          reason={refused}
          title={toolDisplayLabel(toolName, false)}
        />
      </div>
    );
  }

  // Interactive decision & computer human-wait tools (pause_tools -> waiting_input).
  if (
    toolName === "askApproval" ||
    toolName === "askChoice" ||
    toolName === "askForm"
  ) {
    return (
      <DecisionToolCard
        onSubmitToolOutput={onSubmitToolOutput}
        part={part}
        runId={runId}
        toolName={toolName}
      />
    );
  }
  if (
    toolName === "computer_request_secret" ||
    toolName === "computer_request_help" ||
    toolName === "computer_request_sign_in"
  ) {
    return (
      <ComputerHumanWaitCard
        onSubmitToolOutput={onSubmitToolOutput}
        part={part}
        runId={runId}
        toolName={toolName}
      />
    );
  }
  if (toolName === "vault_request_secret") {
    return (
      <VaultSecretCard
        onSubmitToolOutput={onSubmitToolOutput}
        part={part}
        runId={runId}
      />
    );
  }
  if (toolName === REQUEST_APP_CONNECT_TOOL) {
    return (
      <AppConnectPauseCard
        agentId={agentId ?? computerId}
        isLatest={isLatest}
        onSubmitToolOutput={onSubmitToolOutput}
        part={part}
        runId={runId}
      />
    );
  }

  // Un-folded app access card for `show_app_access` and `[connect-app]` refusal outputs.
  const connectPrompt = connectPromptOf(part.output);
  if (connectPrompt) {
    const resolvedAgentId = connectPrompt.agentId ?? agentId ?? computerId;
    return (
      <AppAccessCard
        place={{
          toolCallId: part.toolCallId,
          latest: Boolean(isLatest),
        }}
        prompt={
          resolvedAgentId
            ? { ...connectPrompt, agentId: resolvedAgentId }
            : connectPrompt
        }
      />
    );
  }

  // Native Gallery Components — single-pass render directly from `part.input`.
  const isGallery = GALLERY_TOOLS.has(toolName);

  if (isGallery) {
    if (part.state === "input-streaming") {
      return (
        <ToolLine
          detail={typeof input.title === "string" ? input.title : toolName}
          label="Drawing"
          running
        />
      );
    }
    return (
      <div className="my-2">
        {toolName === "showTable" ? (
          <DataTable {...input} />
        ) : toolName === "showBarChart" ? (
          <BarChartCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showLineChart" ? (
          <LineChartCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showAreaChart" ? (
          <AreaChartCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showPieChart" ? (
          <PieChartCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showProgressChart" ? (
          <ProgressChartCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showMetrics" ? (
          <MetricsCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showChecklist" ? (
          <ChecklistCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showNotice" ? (
          <NoticeCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showQuote" ? (
          <QuoteCard {...(input as Record<string, unknown>)} />
        ) : toolName === "showRecordCard" ? (
          <RecordCard {...(input as Record<string, unknown>)} />
        ) : (
          <ActivityReportCard {...(input as Record<string, unknown>)} />
        )}
      </div>
    );
  }

  // Sandboxed HTML UI component (replaces OpenGenerativeUIActivityRenderer).
  if (toolName === "generateSandboxedUi") {
    if (part.state === "input-streaming") {
      return (
        <ToolLine
          detail={typeof input.title === "string" ? input.title : "Component"}
          label="Drawing"
          running
        />
      );
    }
    const html =
      typeof input.html === "string"
        ? input.html
        : Array.isArray(input.html)
          ? input.html.join("\n")
          : "";
    const css = typeof input.css === "string" ? input.css : "";
    const jsFunctions =
      typeof input.jsFunctions === "string" ? input.jsFunctions : "";
    const frameArgs = asObject(input.args);
    return (
      <div className="my-2 overflow-hidden rounded-card border border-hairline shadow-glass-1">
        <SandboxedHtmlFrame
          args={frameArgs}
          css={css}
          html={html}
          jsFunctions={jsFunctions}
          title={
            typeof input.title === "string"
              ? input.title
              : "Generated component"
          }
        />
      </div>
    );
  }

  // Shell / command tool calls -> calm folded ToolLine (red when failed/stopped/timed out).
  if (isCommandTool(toolName)) {
    const out = asObject(part.output);
    const command =
      asString(input.command) ||
      asString(input.cmd) ||
      toolInputDetail(input) ||
      "";
    const explicitSummary =
      asString(input.summary).trim() ||
      asString(input.description).trim() ||
      undefined;
    const stdout = asString(out.stdout);
    const stderr = asString(out.stderr);
    const combinedOutput =
      typeof part.output === "string"
        ? part.output
        : [stdout, stderr].filter(Boolean).join("\n") ||
          (failed ? (part.errorText ?? asString(out.error) ?? "") : "");
    const exitCode =
      typeof out.exitCode === "number" ? out.exitCode : undefined;
    const timedOut = out.timedOut === true;
    const truncated = out.truncated === true;
    const commandSummary = summarizeShellCommand(
      command,
      running,
      explicitSummary,
    );
    const label = commandSummary.label;
    const detail = commandSummary.detail;

    const statusParts: string[] = [];
    if (timedOut) {
      statusParts.push("Timed out");
    } else if (typeof exitCode === "number" && exitCode !== 0) {
      statusParts.push(`Exit ${exitCode}`);
    } else if (part.state === "output-denied") {
      statusParts.push("Denied");
    }
    if (truncated) {
      statusParts.push("Output truncated");
    }
    const statusNote = statusParts.join(" · ");
    const openTerminal =
      computerId && toolName === "computer_run_command"
        ? () => showComputerView(computerId, "terminal")
        : undefined;
    const hasBody = Boolean(
      command || combinedOutput || statusNote || openTerminal,
    );

    return (
      <ToolLine
        detail={detail}
        failed={failed}
        failedLabel={label}
        icon={iconForTool(toolName)}
        label={label}
        running={running}
        truncateDetail
      >
        {hasBody ? (
          <div className="flex flex-col gap-2 font-mono text-[11px]">
            {command ? (
              <pre className="overflow-x-auto whitespace-pre-wrap break-words text-muted-foreground">
                {`$ ${command}`}
              </pre>
            ) : null}
            {combinedOutput ? (
              <pre
                className={
                  failed
                    ? "overflow-x-auto whitespace-pre-wrap break-words text-destructive"
                    : "overflow-x-auto whitespace-pre-wrap break-words text-foreground/90"
                }
              >
                {combinedOutput}
              </pre>
            ) : null}
            {statusNote || openTerminal ? (
              <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                {statusNote ? (
                  <span
                    className={
                      failed ? "text-destructive" : "text-muted-foreground"
                    }
                  >
                    {statusNote}
                  </span>
                ) : (
                  <span />
                )}
                {openTerminal ? (
                  <button
                    className="cursor-pointer font-sans text-muted-foreground underline decoration-border underline-offset-2 transition-colors hover:text-foreground"
                    onClick={openTerminal}
                    type="button"
                  >
                    Open terminal
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </ToolLine>
    );
  }

  // Server-side computer file transfer -> SentFileCard.
  if (toolName === "computer_send_file") {
    const sent = sentFileOf(part.output);
    if (sent) return <SentFileCard file={sent} />;
  }

  // Built-in image generation & reference editing -> GeneratedImageCard.
  if (toolName === "generate_image") {
    return <GeneratedImageCard part={part} />;
  }

  // Persistent workspace artifacts -> inline creation card & compact edit chip.
  if (toolName === "artifact_create") {
    return <ArtifactCreateCard onOpenArtifact={onOpenArtifact} part={part} />;
  }
  if (toolName === "artifact_edit") {
    return <ArtifactEditCard onOpenArtifact={onOpenArtifact} part={part} />;
  }

  // Bot-to-bot handoff -> compact inline status row/pill with link to the target Bot's chat.
  if (toolName === "message_bot") {
    const targetRaw = asString(input.bot).trim() || "another Bot";
    const resolved = botOf?.(targetRaw);
    const targetName = resolved?.name ?? targetRaw;
    const outputText = typeof part.output === "string" ? part.output : "";
    const accepted =
      part.state === "output-available" && outputText.startsWith(HANDED_OVER);
    const refusedHandoff =
      part.state === "output-error" ||
      part.state === "output-denied" ||
      (part.state === "output-available" && outputText.length > 0 && !accepted);
    const statusLabel = running
      ? `Handing off to ${targetName}…`
      : accepted
        ? `Handed to ${targetName}`
        : refusedHandoff
          ? `Couldn't hand off to ${targetName}`
          : `Asked ${targetName}`;
    const refusalDetail =
      part.state === "output-error"
        ? (part.errorText ?? "The handoff could not be sent.")
        : part.state === "output-denied"
          ? "The handoff was denied."
          : refusedHandoff
            ? outputText
            : "";
    const targetLabel = resolved?.href ? (
      <a
        className="underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-foreground/60"
        href={resolved.href}
      >
        {statusLabel}
      </a>
    ) : (
      <span>{statusLabel}</span>
    );

    return (
      <div
        className="my-1.5 flex flex-col items-start gap-1"
        data-handoff-status={
          running
            ? "running"
            : accepted
              ? "accepted"
              : refusedHandoff
                ? "refused"
                : "pending"
        }
        data-slot="handoff-pill"
      >
        <div
          className={`inline-flex max-w-full items-center gap-2 rounded-full border px-2.5 py-1 text-xs leading-4 ${
            refusedHandoff
              ? "border-destructive/40 bg-destructive/5 text-destructive"
              : "border-hairline bg-muted/40 text-muted-foreground"
          }`}
        >
          {resolved ? (
            <AbstractAvatar
              botId={resolved.id}
              name={targetName}
              seed={resolved.avatarSeed}
              size={16}
            />
          ) : refusedHandoff ? (
            <IconAlertCircle aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <IconArrowForwardUp aria-hidden className="size-3.5 shrink-0" />
          )}
          <span
            className={`truncate font-medium ${running ? "tool-line-running" : ""}`}
          >
            {targetLabel}
          </span>
          {accepted ? (
            <IconCheck
              aria-hidden
              className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
            />
          ) : null}
        </div>
        {refusalDetail ? (
          <p className="pl-2 text-muted-foreground text-xs">{refusalDetail}</p>
        ) : null}
      </div>
    );
  }

  // Standard server-side computer tools & generic tools -> clean columnar ToolLine disclosure.
  const detail = failed
    ? (part.errorText ?? formatToolDetail(toolInputDetail(input)))
    : formatToolDetail(toolInputDetail(input));
  const formattedOutput = stringifyResult(part.output);
  const errorOutput =
    failed && !formattedOutput && part.errorText ? part.errorText : undefined;
  const hasDetailBody =
    Object.keys(input).length > 0 ||
    Boolean(formattedOutput) ||
    Boolean(errorOutput);

  return (
    <ToolLine
      detail={detail}
      failed={failed}
      icon={iconForTool(toolName)}
      label={toolDisplayLabel(toolName, running)}
      running={running}
    >
      {hasDetailBody ? (
        <div className="flex flex-col gap-2 font-mono text-[11px]">
          {Object.keys(input).length > 0 ? (
            <pre className="overflow-x-auto whitespace-pre-wrap break-words text-muted-foreground">
              {JSON.stringify(input, null, 2)}
            </pre>
          ) : null}
          {formattedOutput ? (
            <pre className="overflow-x-auto whitespace-pre-wrap break-words text-foreground/90">
              {formattedOutput}
            </pre>
          ) : null}
          {errorOutput ? (
            <pre className="overflow-x-auto whitespace-pre-wrap break-words text-destructive">
              {errorOutput}
            </pre>
          ) : null}
        </div>
      ) : null}
    </ToolLine>
  );
}
