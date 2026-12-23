/**
 * Compact, uniform Activity log shown in the docked collapsible tray beneath the Browser or
 * Terminal viewport. Keeps scannable 32px rows with expandable output and a direct jump to Terminal,
 * while always surfacing failure/refusal reasons, saved sizes, and approval decisions inline.
 */
import { ownToolLabel } from "@openbot/shared/tool-name";
import {
  IconArrowsVertical,
  IconArrowUpRight,
  IconCamera,
  IconChevronRight,
  IconFile,
  IconFileText,
  IconFolder,
  IconKeyboard,
  IconListDetails,
  IconPointer,
  IconSend,
  IconTerminal2,
  IconWorld,
} from "@tabler/icons-react";
import { useState, useSyncExternalStore } from "react";
import {
  type AllowedDecision,
  activityFor,
  type BrowserStepName,
  type ComputerActivity,
  subscribeToActivity,
} from "@/lib/computers/activity";
import { showComputerView } from "@/lib/computers/panel-view";
import { cn } from "@/lib/utils";
import { CommandOutput } from "./command-output";
import { TERMINAL_BACKGROUND, TERMINAL_TEXT } from "./terminal-theme";

const ICONS = {
  command: IconTerminal2,
  read_file: IconFile,
  write_file: IconFile,
  list_files: IconFolder,
  send_file: IconSend,
} as const;

const LABELS = {
  command: "Ran",
  read_file: "Read",
  write_file: "Saved",
  list_files: "Listed",
  send_file: "Sent",
} as const;

const NOT_DONE_LABELS = {
  read_file: "Didn't read",
  write_file: "Didn't save",
  list_files: "Didn't list",
  send_file: "Didn't send",
} as const;

const BROWSER_ICONS: Record<BrowserStepName, typeof IconWorld> = {
  computer_navigate: IconWorld,
  computer_read: IconFileText,
  computer_snapshot: IconListDetails,
  computer_screenshot: IconCamera,
  computer_click: IconPointer,
  computer_type: IconKeyboard,
  computer_key: IconKeyboard,
  computer_scroll: IconArrowsVertical,
};

const ALLOWED: Record<AllowedDecision, string> = {
  allow_once: "Allowed once.",
  allow_conversation: "Allowed for this conversation.",
  allow_always: "Always allowed here.",
};

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function statusPillOf(
  entry: ComputerActivity,
): { label: string; tone: "negative" | "warning" | "muted" } | null {
  if (entry.declined) return { label: "Declined", tone: "muted" };
  if (entry.refused) return { label: "Blocked", tone: "negative" };
  if (entry.timedOut) return { label: "Timed out", tone: "warning" };
  if (entry.kind === "command" && typeof entry.exitCode === "number") {
    if (entry.exitCode !== 0) {
      return { label: `Exit ${entry.exitCode}`, tone: "negative" };
    }
    return null;
  }
  if (entry.failed) return { label: "Failed", tone: "negative" };
  return null;
}

/**
 * Short summary shown directly beneath a collapsed row so failure reasons, saved sizes, and
 * human-completed notices are never hidden behind a click.
 */
function inlineSummaryOf(
  entry: ComputerActivity,
  notDone: boolean,
): { text: string; negative: boolean } | null {
  if (entry.kind === "command") return null;
  if (entry.refused === true) {
    return {
      text: entry.output || "A boundary refused it.",
      negative: true,
    };
  }
  if (notDone || (entry.kind === "browser" && entry.failed === true)) {
    return {
      text: entry.output || "It did not work.",
      negative: true,
    };
  }
  if (entry.doneByPerson === true) {
    return {
      text: entry.output || "You did it yourself.",
      negative: false,
    };
  }
  if (entry.kind === "write_file" && entry.output) {
    return { text: entry.output, negative: false };
  }
  if (entry.kind === "browser" && entry.output) {
    return { text: entry.output, negative: false };
  }
  return null;
}

function ActivityRow({
  computerId,
  entry,
}: {
  computerId: string;
  entry: ComputerActivity;
}) {
  const isCommand = entry.kind === "command";
  const notDone = entry.failed === true && !isCommand;
  const failed =
    entry.refused === true ||
    notDone ||
    entry.failed === true ||
    (typeof entry.exitCode === "number" && entry.exitCode !== 0);

  const inlineSummary = inlineSummaryOf(entry, notDone);
  // Expandable detail is for commands and non-inline file reads/listings with output.
  const hasExpandableDetail =
    isCommand || (!inlineSummary && Boolean(entry.output));
  const [expanded, setExpanded] = useState(false);

  const Icon =
    entry.kind === "browser"
      ? BROWSER_ICONS[entry.step ?? "computer_navigate"]
      : ICONS[entry.kind];

  const verb = entry.declined
    ? "Declined"
    : entry.kind === "browser"
      ? ownToolLabel(entry.step ?? "computer_navigate")
      : notDone && entry.kind !== "command"
        ? NOT_DONE_LABELS[entry.kind]
        : LABELS[entry.kind];

  const pill = statusPillOf(entry);
  const commandRan =
    isCommand &&
    entry.refused !== true &&
    entry.declined !== true &&
    entry.doneByPerson !== true &&
    entry.failed !== true;

  const rowInner = (
    <>
      <Icon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0",
          failed ? "text-destructive" : "text-muted-foreground",
        )}
        stroke={1.75}
      />
      <span className="shrink-0 text-muted-foreground text-xs">{verb}</span>
      {entry.subject ? (
        <code className="min-w-0 flex-1 truncate text-left font-mono text-[11.5px] text-foreground/90">
          {entry.subject}
        </code>
      ) : (
        <span className="flex-1" />
      )}
      {pill ? (
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-0.5 font-medium text-[10.5px] tabular-nums",
            pill.tone === "negative"
              ? "bg-destructive/12 text-destructive"
              : pill.tone === "warning"
                ? "bg-warning/15 text-warning"
                : "bg-foreground/[0.06] text-muted-foreground",
          )}
        >
          {pill.label}
        </span>
      ) : null}
      {entry.at === undefined ? null : (
        <time
          className="shrink-0 text-[11px] text-muted-foreground/80 tabular-nums"
          dateTime={new Date(entry.at).toISOString()}
        >
          {timeOf(entry.at)}
        </time>
      )}
      {hasExpandableDetail ? (
        <IconChevronRight
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-150",
            expanded && "rotate-90",
          )}
          stroke={1.75}
        />
      ) : null}
    </>
  );

  return (
    <li className="min-w-0">
      {hasExpandableDetail ? (
        <button
          aria-expanded={expanded}
          className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left outline-none transition-colors hover:bg-foreground/[0.045] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)"
          onClick={() => setExpanded((was) => !was)}
          type="button"
        >
          {rowInner}
        </button>
      ) : (
        <div className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1">
          {rowInner}
        </div>
      )}

      {/* Always-visible inline summary for failures, refusals, saved sizes, and approval notes. */}
      {inlineSummary ? (
        <p
          className={cn(
            "break-words pb-1 pl-7 text-xs",
            inlineSummary.negative
              ? "text-destructive"
              : "text-muted-foreground",
          )}
        >
          {inlineSummary.text}
        </p>
      ) : null}

      {expanded && hasExpandableDetail ? (
        <div className="mt-1 mb-1.5 ml-5 space-y-1.5">
          {isCommand ? (
            <div
              className="overflow-hidden rounded-lg border border-white/[0.08] px-2.5 py-2 font-mono text-[11.5px] leading-relaxed"
              style={{
                background: TERMINAL_BACKGROUND,
                color: TERMINAL_TEXT.foreground,
              }}
            >
              <div className="flex min-w-0 gap-1.5">
                <span
                  aria-hidden="true"
                  className="shrink-0 select-none"
                  style={{ color: TERMINAL_TEXT.prompt }}
                >
                  $
                </span>
                <span className="min-w-0 whitespace-pre-wrap break-all">
                  {entry.subject}
                </span>
              </div>
              {entry.output ? (
                <pre
                  className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]"
                  style={{
                    color: commandRan
                      ? TERMINAL_TEXT.foreground
                      : TERMINAL_TEXT.muted,
                  }}
                >
                  {entry.output}
                </pre>
              ) : entry.doneByPerson ? (
                <p
                  className="mt-1 text-[11px]"
                  style={{ color: TERMINAL_TEXT.muted }}
                >
                  You did it yourself.
                </p>
              ) : entry.refused ? (
                <p
                  className="mt-1 text-[11px]"
                  style={{ color: TERMINAL_TEXT.muted }}
                >
                  A boundary refused it.
                </p>
              ) : entry.declined ? (
                <p
                  className="mt-1 text-[11px]"
                  style={{ color: TERMINAL_TEXT.muted }}
                >
                  You declined it.
                </p>
              ) : commandRan ? (
                <p
                  className="mt-1 text-[11px] italic"
                  style={{ color: TERMINAL_TEXT.muted }}
                >
                  It printed nothing.
                </p>
              ) : null}
              {entry.truncated ? (
                <p
                  className="mt-1.5 text-[11px]"
                  style={{ color: TERMINAL_TEXT.muted }}
                >
                  Long output. This is the end of it.
                </p>
              ) : null}
              <div className="mt-2 flex items-center justify-between gap-2 border-white/[0.08] border-t pt-1.5">
                <span
                  className="text-[11px] tabular-nums"
                  style={{ color: TERMINAL_TEXT.muted }}
                >
                  {entry.refused
                    ? "Blocked"
                    : entry.declined
                      ? "Declined"
                      : entry.timedOut
                        ? "Timed out"
                        : typeof entry.exitCode === "number"
                          ? `Exit ${entry.exitCode}`
                          : "Done"}
                </span>
                <button
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-white/10 px-2 font-sans font-medium text-[11px] text-white/85 outline-none transition-colors hover:bg-white/15 focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)"
                  onClick={() => showComputerView(computerId, "terminal")}
                  type="button"
                >
                  <span>Terminal</span>
                  <IconArrowUpRight aria-hidden="true" className="size-3" />
                </button>
              </div>
            </div>
          ) : (
            <div className="max-h-40 overflow-auto rounded-lg bg-foreground/[0.03] p-2">
              <CommandOutput
                {...(entry.exitCode !== undefined
                  ? { exitCode: entry.exitCode }
                  : {})}
                output={entry.output}
                timedOut={entry.timedOut === true}
                truncated={entry.truncated === true}
              />
            </div>
          )}
        </div>
      ) : null}

      {entry.allowed ? (
        <p className="pb-1 pl-7 text-[11.5px] text-muted-foreground">
          {ALLOWED[entry.allowed]}
        </p>
      ) : null}
    </li>
  );
}

export function ActivityLog({ computerId }: { computerId: string }) {
  const entries = useSyncExternalStore(
    subscribeToActivity,
    () => activityFor(computerId),
    () => activityFor(computerId),
  );

  if (entries.length === 0) {
    return (
      <p className="px-2 py-2 text-muted-foreground text-xs">
        No activity yet. Pages, commands, and files appear here.
      </p>
    );
  }

  const newestFirst = [...entries].reverse();

  return (
    <ul className="flex min-w-0 flex-col gap-0.5">
      {newestFirst.map((entry) => (
        <ActivityRow computerId={computerId} entry={entry} key={entry.id} />
      ))}
    </ul>
  );
}
