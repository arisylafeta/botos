import { createHmac, timingSafeEqual } from "node:crypto";
import { cutAtCodeUnits } from "../channels/text";
import { DELIVERY_REQUEST_TIMEOUT_MS } from "../timeouts";
import {
  DeliveryProviderError,
  type ProviderFetch,
  providerJson,
} from "./types";

function twilioUrlCandidates(rawUrl: string): string[] {
  const candidates = new Set<string>([rawUrl]);
  const match = rawUrl.match(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]+)(.*)$/i);
  if (!match) return [...candidates];
  const [, scheme, authority, rest] = match;
  const lowerScheme = scheme.toLowerCase();
  const atIndex = authority.lastIndexOf("@");
  const userinfo = atIndex >= 0 ? authority.slice(0, atIndex + 1) : "";
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  // Bracketed IPv6 (`[::1]:443`) vs IPv4/hostname (`example.com:443`).
  const portMatch = hostPort.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  if (!portMatch) return [...candidates];
  const [, host, port] = portMatch;
  if (port) {
    // Strip explicit port (matching Twilio SDK's removePort fallback).
    candidates.add(`${scheme}${userinfo}${host}${rest}`);
  } else if (lowerScheme === "https://") {
    // Add default TLS port (matching Twilio SDK's addPort fallback).
    candidates.add(`${scheme}${userinfo}${host}:443${rest}`);
  } else if (lowerScheme === "http://") {
    candidates.add(`${scheme}${userinfo}${host}:80${rest}`);
  }
  return [...candidates];
}

/**
 * Twilio webhook HMAC-SHA1 request verification (https://www.twilio.com/docs/usage/security):
 * sort POST form keys lexicographically, append `key + value` to the canonical webhook URL,
 * compute HMAC-SHA1 with the auth token, and compare decoded digests in constant time.
 * Matches Twilio's official SDK by also checking the port-added / port-stripped URL variant.
 */
export function verifyTwilioRequest(input: {
  url: string;
  params: URLSearchParams;
  signature: string | null;
  token: string;
}): boolean {
  if (!input.signature || !/^[A-Za-z0-9+/]{27}=$/.test(input.signature))
    return false;
  const keys = [...input.params.keys()];
  if (new Set(keys).size !== keys.length) return false;
  const actual = Buffer.from(input.signature, "base64");
  let suffix = "";
  for (const key of keys.sort()) {
    suffix += key + (input.params.get(key) ?? "");
  }
  for (const candidateUrl of twilioUrlCandidates(input.url)) {
    const expected = createHmac("sha1", input.token)
      .update(candidateUrl + suffix)
      .digest();
    if (actual.length === expected.length && timingSafeEqual(actual, expected))
      return true;
  }
  return false;
}
/**
 * Twilio's default Advanced Opt-Out keywords. Twilio itself replies to them and blocks sends to an
 * opted-out number, so the application records the state and stays quiet (no second reply).
 * https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out
 */
const OPT_OUT = new Set([
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "REVOKE",
  "OPTOUT",
]);
const OPT_IN = new Set(["START", "YES", "UNSTOP"]);
const HELP = new Set(["HELP", "INFO"]);
/** `OptOutType` when Twilio sent it, otherwise the default keyword the whole body matches. */
export function smsOptKeyword(
  optOutType: string | null,
  body: string | null,
): "STOP" | "START" | "HELP" | null {
  const typed = optOutType?.trim().toUpperCase();
  if (typed === "STOP" || typed === "START" || typed === "HELP") return typed;
  const word = body?.trim().toUpperCase() ?? "";
  if (OPT_OUT.has(word)) return "STOP";
  if (OPT_IN.has(word)) return "START";
  if (HELP.has(word)) return "HELP";
  return null;
}
export type TwilioConfig = {
  accountSid: string;
  authToken: string;
  verifyServiceSid: string;
  from: string;
  webhookUrl: string;
  statusUrl?: string;
  fetch?: ProviderFetch;
};
export function createTwilioTransport(config: TwilioConfig) {
  const wire = config.fetch ?? fetch;
  async function post(url: string, values: Record<string, string>) {
    let response: Response;
    try {
      response = await wire(url, {
        method: "POST",
        signal: AbortSignal.timeout(DELIVERY_REQUEST_TIMEOUT_MS),
        headers: {
          authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(values).toString(),
      });
    } catch {
      throw new DeliveryProviderError("Twilio", "network_error", true);
    }
    if (!response.ok && response.status < 500) {
      // Twilio's error body names the refusal; 21610 (opted-out recipient) has to be told apart.
      let code: unknown;
      try {
        code = ((await response.clone().json()) as { code?: unknown }).code;
      } catch {}
      if (
        typeof code === "number" ||
        (typeof code === "string" && /^\d{5}$/.test(code))
      )
        throw new DeliveryProviderError("Twilio", String(code));
    }
    return providerJson("Twilio", response);
  }
  const verifyUrl = `https://verify.twilio.com/v2/Services/${encodeURIComponent(config.verifyServiceSid)}`;
  return {
    config,
    async startVerification(phone: string) {
      const result = await post(`${verifyUrl}/Verifications`, {
        To: phone,
        Channel: "sms",
      });
      if (result.status !== "pending")
        throw new DeliveryProviderError("Twilio", "verification_not_pending");
    },
    async checkVerification(phone: string, code: string) {
      const result = await post(`${verifyUrl}/VerificationCheck`, {
        To: phone,
        Code: code,
      });
      return result.status === "approved" && result.to === phone;
    },
    async send(input: { id: string; address: string; text: string }) {
      const result = await post(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`,
        {
          To: input.address,
          From: config.from,
          Body:
            input.text.length <= 1500
              ? input.text
              : `${cutAtCodeUnits(input.text, 1400)}…\nOpen Supabots to read the full message.`,
          ...(config.statusUrl ? { StatusCallback: config.statusUrl } : {}),
        },
      );
      if (typeof result.sid !== "string")
        throw new DeliveryProviderError("Twilio", "missing_message_id", true);
      return { id: result.sid, status: "queued" as const };
    },
  };
}
export type TwilioTransport = ReturnType<typeof createTwilioTransport>;
