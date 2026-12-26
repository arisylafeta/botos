const BLOCKED_PATH_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Safe dot-separated (and array index) property lookup that blocks prototype
 * chain segments (`__proto__`, `constructor`, `prototype`) and checks own properties.
 */
export function getByPath(obj: unknown, dotPath: string): unknown {
  if (!dotPath || !obj || typeof obj !== "object") return undefined;
  let current: unknown = obj;
  for (const segment of dotPath.split(".")) {
    if (!segment || BLOCKED_PATH_SEGMENTS.has(segment)) return undefined;
    if (current === null || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else {
      if (!Object.hasOwn(current, segment)) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
  }
  return current;
}

export type PermissionToolKind =
  | "command"
  | "edit"
  | "network"
  | "mcp"
  | "other";

export function inferPermissionToolKind(
  toolName: string | undefined,
  opts?: { hasCommand?: boolean; meta?: unknown },
): PermissionToolKind {
  if (opts?.meta && isRecord(opts.meta)) {
    const geminiMeta = opts.meta["gemini-cli"];
    if (isRecord(geminiMeta) && "mcp" in geminiMeta) {
      return "mcp";
    }
  }
  if (opts?.hasCommand) {
    return "command";
  }
  const lower = (toolName ?? "").toLowerCase();
  if (
    lower === "mcp" ||
    lower.startsWith("mcp__") ||
    lower.startsWith("mcp_")
  ) {
    return "mcp";
  }
  if (
    lower === "bash" ||
    lower === "execute" ||
    lower === "command" ||
    lower === "terminal" ||
    lower.includes("shell") ||
    lower.includes("exec") ||
    lower.includes("terminal")
  ) {
    return "command";
  }
  if (
    lower === "edit" ||
    lower === "write" ||
    lower === "delete" ||
    lower === "move" ||
    lower === "multiedit" ||
    lower === "notebookedit" ||
    lower.includes("write") ||
    lower.includes("edit") ||
    lower.includes("patch")
  ) {
    return "edit";
  }
  if (
    lower === "fetch" ||
    lower === "network" ||
    lower === "webfetch" ||
    lower === "websearch" ||
    lower.includes("http") ||
    lower.includes("fetch") ||
    lower.includes("web")
  ) {
    return "network";
  }
  return "other";
}

export function inferActivityToolKind(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (lower === "bash" || lower.includes("exec") || lower.includes("shell")) {
    return "command";
  }
  if (lower === "edit" || lower === "write") {
    return "edit";
  }
  if (
    lower === "read" ||
    lower === "grep" ||
    lower === "find" ||
    lower === "ls"
  ) {
    return "read";
  }
  return "tool";
}

export function createAbortError(
  message = "Background agent run aborted.",
): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}
