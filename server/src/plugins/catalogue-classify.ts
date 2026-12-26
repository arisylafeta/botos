import { isNeverAllowedHostname } from "../computer/target";
import type { CatalogueEntry } from "./catalogue-entries";

/** Classifies a tool as `"read"` or `"write"` with fail-closed `"write"` defaults. */
export function classifyTool(
  entry: CatalogueEntry | null,
  toolName: string,
  advertised: boolean,
  recorded?: string | null,
): "read" | "write" {
  if (!advertised) return "write";
  if (entry?.writeTools.includes(toolName)) return "write";
  if (entry?.readTools && !entry.readTools.includes(toolName)) return "write";
  if (typeof recorded === "string")
    return recorded === "read" ? "read" : "write";
  if (!entry) return "write";
  return "read";
}

export function mightDestroy(tool: {
  destructive: boolean;
  unclassified?: boolean;
}): boolean {
  return tool.destructive || tool.unclassified === true;
}

export function labelledRead(
  entry: CatalogueEntry | null,
  toolName: string,
  tool: {
    effect: string | null;
    destructive: boolean;
    unclassified?: boolean;
    declaredRead: boolean;
  },
): boolean {
  if (mightDestroy(tool)) return false;
  if (entry?.writeTools.includes(toolName)) return false;
  if (classifyTool(entry, toolName, true, tool.effect) === "read") return true;
  return tool.declaredRead;
}

export function reviewedRead(
  entry: CatalogueEntry | null,
  toolName: string,
  tool: { destructive: boolean; unclassified?: boolean },
): boolean {
  if (mightDestroy(tool) || !entry?.readTools) return false;
  if (entry.writeTools.includes(toolName)) return false;
  return entry.readTools.includes(toolName);
}

const CREDENTIAL_WORDS = [
  "token",
  "secret",
  "password",
  "passwd",
  "credential",
  "signature",
  "bearer",
];
const CREDENTIAL_NAMES = new Set([
  "auth",
  "authorization",
  "pass",
  "pwd",
  "sig",
]);

function readsAsCredential(name: string): boolean {
  const normalized = name.replaceAll(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (CREDENTIAL_NAMES.has(normalized) || normalized.endsWith("key")) {
    return true;
  }
  return CREDENTIAL_WORDS.some((word) => normalized.includes(word));
}

function loopbackServerAdmitted(url: URL): boolean {
  if (process.env.SUPABOTS_ALLOW_LOOPBACK_MCP !== "1") return false;
  if (url.username || url.password) return false;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return url.hostname === "127.0.0.1" || url.hostname === "[::1]";
}

/** Validates a custom MCP server URL, returning a user-facing refusal or null if allowed. */
export function customUrlRefusal(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a URL.";
  }
  if (loopbackServerAdmitted(url)) return null;
  if (url.protocol !== "https:") {
    return "An MCP server must be reached over https.";
  }
  if (url.username || url.password) {
    return "Put the credential in the token field rather than in the address.";
  }
  const hash = url.hash.replace(/^#/, "");
  const marker = hash.indexOf("?");
  const fragment =
    marker === -1 ? [hash] : [hash.slice(0, marker), hash.slice(marker + 1)];
  const named = [
    ...url.searchParams.keys(),
    ...fragment.flatMap((part) => [...new URLSearchParams(part).keys()]),
  ];
  if (named.some(readsAsCredential)) {
    return "Put the credential in the token field rather than in the address.";
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (host.includes(":") || /^[0-9.]+$/.test(host)) {
    return "Give a hostname rather than an IP address.";
  }
  if (isNeverAllowedHostname(host)) {
    return "That address holds this deployment's own cloud credentials.";
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "That address is local to the deployment.";
  }
  if (
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".svc") ||
    !host.includes(".")
  ) {
    return "That address is not reachable from outside this network.";
  }
  return null;
}
