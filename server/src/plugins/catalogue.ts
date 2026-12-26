import {
  type ResearchRole,
  researchRoleOfTool,
} from "@openbot/shared/research";
import { currentEdition } from "../edition";
import {
  CATALOGUE,
  type CatalogueAuth,
  type CatalogueEntry,
} from "./catalogue-entries";

export {
  classifyTool,
  customUrlRefusal,
  labelledRead,
  mightDestroy,
  reviewedRead,
} from "./catalogue-classify";
export { CATALOGUE, type CatalogueAuth, type CatalogueEntry };

const BY_KEY = new Map(CATALOGUE.map((entry) => [entry.key, entry]));
const PATTERNS = new Map(
  CATALOGUE.filter((entry) => entry.hostPattern !== undefined).map((entry) => [
    entry.key,
    new RegExp(entry.hostPattern as string),
  ]),
);

export function researchRoleFor(ref: string): ResearchRole | null {
  if (typeof ref !== "string") return null;
  const slash = ref.indexOf("/");
  if (slash <= 0) return null;
  return researchRoleOfTool(ref.slice(0, slash), ref.slice(slash + 1));
}

export function serverCredentialKind(entry: CatalogueEntry): "mcp" | null {
  return entry.auth.kind === "deployment-bearer" ? "mcp" : null;
}

export function tokenHeaderFor(
  entry: CatalogueEntry | null,
): string | undefined {
  return entry?.auth.kind === "deployment-bearer"
    ? entry.auth.header
    : undefined;
}

export function offeredHere(entry: CatalogueEntry): boolean {
  return !entry.teamOnly || currentEdition() !== "personal";
}

export function catalogueEntry(key: string): CatalogueEntry | null {
  return BY_KEY.get(key) ?? null;
}

export function summaryFor(entry: CatalogueEntry): string {
  return currentEdition() === "personal"
    ? (entry.personalSummary ?? entry.summary)
    : entry.summary;
}

export function hostAdmissible(entry: CatalogueEntry, host: string): boolean {
  if (entry.host !== null) return entry.host === host;
  const pattern = PATTERNS.get(entry.key);
  if (!pattern) return false;
  return pattern.test(host);
}

export function resolveServerUrl(
  key: string,
  instanceHost?: string,
): { url: string; entry: CatalogueEntry } | null {
  const entry = catalogueEntry(key);
  if (!entry) return null;
  const host = entry.host ?? instanceHost ?? null;
  if (host === null) return null;
  if (!hostAdmissible(entry, host)) return null;
  const path = entry.path === "/" ? "" : entry.path;
  return { url: `${host}${path}`, entry };
}
