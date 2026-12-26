/**
 * Leaf types and read-only allowlist shared by `scope.ts` and `restriction.ts`.
 * Kept free of imports from either module to prevent import cycles.
 */

/** OpenBot's own built-in reads a proactive check-in may call by bare name. */
export const PROACTIVE_OWN_READS: ReadonlySet<string> = new Set([
  "recall_personal_memory",
]);

/** Server projection read by check-in scope resolution. */
export type ScopeServer = {
  id: string;
  title: string;
  ownCredential: boolean;
  tools: { ref: string; labelledRead: boolean }[];
};

export type CheckInScopeDeps = {
  catalogue: { listServers(): Promise<ScopeServer[]> };
  /** Servers this person connected with their own account. */
  ownConnections(userId: string): Promise<ReadonlySet<string>>;
  /** For a Team Bot published by someone else: which tools land in this person's own account without asking. */
  unaskedOwnAccount?(
    ownerUserId: string,
    agentId: string,
  ): Promise<((ref: string) => Promise<boolean>) | null>;
};

/** Connector reads a check-in may call, keyed by ref with the app title as value. */
export type CheckInReads = ReadonlyMap<string, string>;

/** Resolves what a check-in for this person and Bot may read, asked fresh each time. */
export type CheckInScope = (
  ownerUserId: string,
  agentId: string,
) => Promise<CheckInReads>;

/** One app a check-in can read, by user-facing title and tool refs. */
export type CheckInApp = { title: string; refs: string[] };
