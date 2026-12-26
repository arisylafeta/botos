import type { WhatIfVocabulary } from "@openbot/shared/what-if";
import { Hono } from "hono";
import type { AuditEvent } from "./audit";
import type { AppVariables } from "./auth/guards";

export async function readWhatIfVocabulary(
  _database?: unknown,
): Promise<WhatIfVocabulary> {
  return { bots: [], people: [], groups: [], apps: [] };
}

export async function readAuditEvent(
  _database?: unknown,
  _id?: string,
): Promise<AuditEvent | null> {
  return null;
}

export function createWhatIfRoutes(_options?: unknown) {
  return new Hono<{ Variables: AppVariables }>().all("*", (c) =>
    c.json({ error: "What-if simulation has been removed." }, 410),
  );
}
