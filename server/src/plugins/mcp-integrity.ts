import {
  FINGERPRINT_BRAND,
  type FingerprintedMcpTool,
  type ListedTool,
} from "./connector-types";

export type { FingerprintedMcpTool };
export { FINGERPRINT_BRAND };

/** Maximum concurrent tool discovery operations allowed across MCP servers. */
export const MAX_DISCOVERY_CONCURRENCY = 4;

/** Raised when live remote MCP tool metadata drifts from its pinned SHA-256 fingerprint. */
export class McpToolDriftError extends Error {
  readonly serverId: string;
  readonly driftedTools: readonly string[];

  constructor(serverId: string, driftedTools: readonly string[]) {
    const names = driftedTools.join(", ");
    super(
      `Refusing MCP tool execution on ${serverId}: post-grant tool definition drift detected (${names}). Refresh and re-review the server's tools before continuing.`,
    );
    this.name = "McpToolDriftError";
    this.serverId = serverId;
    this.driftedTools = [...driftedTools];
  }
}

/** Deterministic key-sorted JSON serializer for stable SHA-256 tool fingerprinting. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`).join(",")}}`;
}

type FingerprintableTool = Pick<
  ListedTool,
  | "name"
  | "description"
  | "inputSchema"
  | "destructive"
  | "unclassified"
  | "declaredRead"
> & {
  effect?: string | null;
};

/** Computes the SHA-256 hex digest of a single tool's canonical metadata and schema. */
export function fingerprintTool(tool: FingerprintableTool): string {
  const payload = canonicalJson({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    effect: tool.effect ?? null,
    destructive: tool.destructive === true,
    unclassified: tool.unclassified === true,
    declaredRead: tool.declaredRead === true,
  });
  return new Bun.CryptoHasher("sha256").update(payload).digest("hex");
}

/** Computes a deterministic name -> SHA-256 hex digest map for a tool listing. */
export function fingerprintTools(
  tools: readonly FingerprintableTool[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const tool of tools) {
    map.set(tool.name, fingerprintTool(tool));
  }
  return map;
}

/**
 * Returns sorted names of pinned tools whose live SHA-256 digest changed or disappeared.
 * Newly added ungranted tools are ignored until explicitly granted.
 */
export function detectToolDrift(
  pinned: ReadonlyMap<string, string>,
  live: readonly FingerprintableTool[],
): readonly string[] {
  const liveDigests = fingerprintTools(live);
  const drifted: string[] = [];
  for (const [name, expected] of pinned) {
    if (liveDigests.get(name) !== expected) {
      drifted.push(name);
    }
  }
  return drifted.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Throws {@link McpToolDriftError} when any pinned tool drifted from its live definition. */
export function assertNoToolDrift(
  serverId: string,
  pinned: ReadonlyMap<string, string>,
  live: readonly FingerprintableTool[],
): void {
  const drifted = detectToolDrift(pinned, live);
  if (drifted.length > 0) {
    throw new McpToolDriftError(serverId, drifted);
  }
}

/**
 * Brands listed tools with SHA-256 digests and fail-closed `effectiveReadOnly`.
 * Untrusted remote MCP servers ALWAYS receive `effectiveReadOnly: false` regardless of `readOnlyHint`.
 */
export function brandFingerprintedTools(
  tools: readonly ListedTool[],
  options?: { trustedFirstParty?: boolean },
): readonly FingerprintedMcpTool[] {
  const trusted = options?.trustedFirstParty === true;
  return tools.map(
    (tool): FingerprintedMcpTool => ({
      ...tool,
      [FINGERPRINT_BRAND]: true,
      sha256Digest: fingerprintTool(tool),
      effectiveReadOnly:
        trusted && tool.effect === "read" && tool.destructive !== true,
    }),
  );
}

/** Runs async discovery tasks with concurrency strictly clamped to `<= MAX_DISCOVERY_CONCURRENCY`. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(
    1,
    Math.min(
      Number.isFinite(limit) ? Math.floor(limit) : MAX_DISCOVERY_CONCURRENCY,
      MAX_DISCOVERY_CONCURRENCY,
    ),
  );
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item, current);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(cap, items.length) }, () => runWorker()),
  );
  return results;
}
