import type * as T from "./types";

type K = T.ActionKind;
type C = T.ApprovalCandidate;

export const KIND_PHRASES: Record<K, string> = {
  deleting: "Deleting something",
  sending: "Sending something to other people",
  sharing: "Sharing something with other people",
  publishing: "Posting or publishing something",
  payments: "Paying, buying or moving money",
  credentials: "Changing a password or other sign-in detail",
  security_settings: "Changing security, sharing or access settings",
};

export const TYPED_CRED =
  "Changing a password or other sign-in detail on a website needs you to type it, so it's yours to do.";
export const NOT_ACCT =
  /^(computer_(write_file|read_file|list_files|run_command)|host\/)/;
export const OWN = /^memory\/|^bot\/[^/]*(settings|preferences)/i;

const SAFE: readonly [K, RegExp, 0 | 1, RegExp?][] = [
  [
    "credentials",
    /pass(word|code|phrase)|passwd|\b2fa\b|two[-_ ]?factor|\bmfa\b|one[-_ ]?time[-_ ]?code|\botp\b|recovery[-_ ]?(code|key|email|phone)|security[-_ ]?question|api[-_ ]?key|access[-_ ]?token|credential|sign[-_ ]?in[-_ ]?method/i,
    1,
  ],
  [
    "security_settings",
    /security[-_ ]?settings?|\/settings\/security|account[-_ ]?security|sharing[-_ ]?settings?|share[-_ ]?with[-_ ]?(anyone|public)|make[-_ ]?public|admin[-_ ]?role|grant[-_ ]?admin|permission[-_ ]?settings?|delete[-_ ]?(my[-_ ]?)?account|close[-_ ]?account/i,
    0,
  ],
  [
    "payments",
    /payment|refund|\bpay(ing)?\b|pay[-_ ]?now|checkout|purchase|place[-_ ]?order|buy[-_ ]?now|(?<!\b(business|news|press)[-_ ]?)\bwire\b|bank[-_ ]?transfer|transfer[-_ ]?(money|funds)|send[-_ ]?money|credit[-_ ]?card|card[-_ ]?number|\bcvv\b|\biban\b|routing[-_ ]?number|billing/i,
    0,
    /\b(payouts?|transfers?|withdraw(als?)?|charges?|buy|purchases?|remit|payrolls?)\b/,
  ],
];

const CONS: readonly [K, RegExp][] = [
  ["deleting", /\b(delete|deletes|trash|destroy|erase|purge|wipe|discard)\b/],
  [
    "sending",
    /\b(send|sends|reply|replies|forward|notify|broadcast|invite|invites)\b/,
  ],
  [
    "sharing",
    /\b(share|shares|sharing|shared link|permissions?|collaborators?|acl|grant (access|role))\b/,
  ],
  [
    "publishing",
    /\b(publish|publishes|go live|retweets?|reposts?|tweets?|posts?)\b/,
  ],
];

const FIRST_V =
  /\b(list|get|fetch|search|find|read|download|export|unarchive|remove|removes|archive|archives|delete|create|send|share|publish|update|edit)\b/;

const isRec = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === "object" && !Array.isArray(v));

export const flatWords = (v: unknown, d = 0): [string, boolean] => {
  if (v == null) return ["", false];
  if (d > 6) {
    const empty =
      v === "" ||
      (Array.isArray(v)
        ? v.length === 0
        : typeof v === "object" && Object.keys(v).length === 0);
    return ["", !empty];
  }
  if (typeof v !== "object") return [String(v), v !== ""];
  const parts = Array.isArray(v)
    ? v.map((x) => flatWords(x, d + 1))
    : Object.entries(v).map(([k, x]): [string, boolean] => {
        const y = flatWords(x, d + 1);
        return [y[1] ? `${k} ${y[0]}` : "", y[1]];
      });
  return [parts.map((x) => x[0]).join(" "), parts.some((x) => x[1])];
};

const stripPageQuery = (t: unknown) => {
  if (!isRec(t) || typeof t.pageUrl !== "string") return t;
  try {
    const u = new URL(t.pageUrl);
    return { ...t, pageUrl: `${u.origin}${u.pathname}` };
  } catch {
    return t;
  }
};

export function safetyRequirement(
  c: C,
): { id: K; reason: string; behaviour: "hand_off" | "ask" } | undefined {
  if (c.effect === "read" || NOT_ACCT.test(c.toolRef)) return undefined;
  const args =
    c.toolRef === "computer_type" && isRec(c.args)
      ? { ...c.args, text: undefined }
      : c.args;
  const txt = (t: unknown) =>
    `${c.toolRef} ${c.scope} ${flatWords(args)[0]} ${flatWords(t)[0]}`;
  const allW = txt(c.target);
  const pathW = txt(stripPageQuery(c.target));
  const isTool = !c.toolRef.startsWith("computer_");
  const nm = isTool
    ? (c.toolRef.split("/").pop() ?? "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[-_.\s]+/g, " ")
        .toLowerCase()
        .trim()
    : "";
  const acc = SAFE.find(
    ([, pat, po, tl]) =>
      pat.test(po ? pathW : allW) || (isTool && tl?.test(nm)),
  )?.[0];
  if (acc) {
    const webCred = acc === "credentials" && !isTool;
    return {
      id: acc,
      reason: webCred ? TYPED_CRED : `${KIND_PHRASES[acc]} asks you first.`,
      behaviour: webCred ? "hand_off" : "ask",
    };
  }
  if (OWN.test(c.toolRef) || !isTool) return undefined;
  const cid =
    CONS.find(([, re]) => re.test(nm))?.[0] ??
    (/^(removes?|archives?)$/.test(nm.match(FIRST_V)?.[1] ?? "")
      ? "deleting"
      : undefined);
  if (cid)
    return {
      id: cid,
      reason: `${KIND_PHRASES[cid]} asks you first.`,
      behaviour: "ask",
    };
  if (c.destructive)
    return {
      id: "deleting",
      reason:
        "The app marks this as deleting or overwriting something, so it asks you first.",
      behaviour: "ask",
    };
  return undefined;
}
