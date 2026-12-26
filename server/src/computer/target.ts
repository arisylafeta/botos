/**
 * What a Bot's browser or computer provider may target.
 *
 * Thin domain adapter over the canonical SSRF primitives in `server/src/net/safe-fetch.ts`
 * so navigation checks, computer address checks, agent endpoints, and push endpoints share
 * ONE single IP/metadata classification table.
 */
import { isIP } from "node:net";
import {
  canonicalHostname,
  isLocalhostHostname,
  isNeverAllowedHostname,
  isPrivateIp,
} from "../net/safe-fetch";

export { isNeverAllowedHostname };

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export type TargetVerdict =
  | { allowed: true; url: string }
  | { allowed: false; reason: string };

/**
 * Decide whether an address a supervisor or hosted computer provider handed back may be called.
 * Permits private/loopback supervisor addresses while unconditionally refusing cloud metadata.
 */
export function checkComputerAddress(raw: string): TargetVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      allowed: false,
      reason: `The computer's address is not a URL: ${raw}`,
    };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return {
      allowed: false,
      reason: `A computer must be reached over http or https, not ${url.protocol.replace(":", "")}.`,
    };
  }

  if (isNeverAllowedHostname(url.hostname)) {
    return {
      allowed: false,
      reason:
        "That address holds this deployment's own cloud credentials, so it is never called as a computer.",
    };
  }

  return { allowed: true, url: url.toString() };
}

/**
 * Decide whether a Bot may navigate here.
 *
 * Refuses cloud metadata unconditionally (ahead of `allowPrivateHosts`), and refuses loopback,
 * RFC1918, CGNAT, 0.0.0.0/8, link-local, multicast, and IPv6 private/embedded ranges unless
 * `allowPrivateHosts` is explicitly opted into.
 */
export function checkNavigationTarget(
  raw: string,
  options: { allowPrivateHosts?: boolean } = {},
): TargetVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { allowed: false, reason: "That is not a web address." };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return {
      allowed: false,
      reason: `Only web addresses are allowed, and that one is ${url.protocol.replace(":", "")}.`,
    };
  }

  const hostname = canonicalHostname(url.hostname);

  if (isNeverAllowedHostname(hostname)) {
    return {
      allowed: false,
      reason:
        "That address holds Supabots' own cloud keys, so the Bot can never open it.",
    };
  }

  if (options.allowPrivateHosts) {
    return { allowed: true, url: url.toString() };
  }

  if (
    isLocalhostHostname(hostname) ||
    (isIP(hostname) !== 0 && isPrivateIp(hostname))
  ) {
    return {
      allowed: false,
      reason:
        "That address is inside Supabots' own network, so the Bot can't open it.",
    };
  }

  return { allowed: true, url: url.toString() };
}
