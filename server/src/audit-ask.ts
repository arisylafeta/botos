import { Hono } from "hono";
import type { AppVariables } from "./auth/guards";

export type AuditVocabulary = {
  bots: { id: string; name: string }[];
  people: { id: string; name: string | null; email: string }[];
  apps: { key: string; name: string }[];
  tools: { app: string; tool: string; calls: number }[];
  rules: { rule: string; name: string | null; refusals: number }[];
};

export async function readAuditVocabulary(
  _database?: unknown,
  _policy?: unknown,
): Promise<AuditVocabulary> {
  return { bots: [], people: [], apps: [], tools: [], rules: [] };
}

export function createAuditAskRoutes(_options?: unknown) {
  return new Hono<{ Variables: AppVariables }>().all("*", (c) =>
    c.json(
      { error: "Natural-language audit questions have been removed." },
      410,
    ),
  );
}
