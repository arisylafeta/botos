/** Why Connect with OpenBot Desktop did not connect this browser, one plain sentence per code: OpenBot Desktop's own
 * error codes, and the Recorder's (no answer, the policy, an address it cannot use, OpenBot not taking Desktop's code,
 * OpenBot serving only newer Recorders, for a security problem or not). */
const SENTENCES: Record<string, string> = {
  "origin-not-allowed":
    "Supabots Desktop does not recognise this copy of the Recorder. Connect from Supabots in your browser instead.",
  "not-installed":
    "Supabots Desktop has not set up Supabots on this computer yet. Finish setting it up in Supabots Desktop, then try again.",
  "not-running":
    "Supabots is not running in Supabots Desktop. Open Supabots Desktop, then try again.",
  "not-signed-in":
    "Supabots Desktop is not signed in to your organization. Sign in again in Supabots Desktop, then try again.",
  "organization-unavailable":
    "Supabots Desktop cannot hand over your organization sign-in right now. Try again later.",
  "handoff-failed":
    "Supabots did not give Supabots Desktop a code to connect with. Try again.",
  "timed-out": "Supabots Desktop did not answer in time. Try again.",
  "no-answer": "Supabots Desktop did not answer. Open it, then try again.",
  "host-failed":
    "Supabots Desktop ran into a problem while answering. Try again, or connect from Supabots in your browser.",
  "unknown-message":
    "This version of Supabots Desktop does not understand the Recorder. Update Supabots Desktop, then try again.",
  "policy-invalid":
    "Your organization's Recorder policy names an Supabots address the Recorder cannot use. Ask your IT team.",
  "pinned-elsewhere":
    "Your organization connects the Recorder to a different Supabots. Connect from that Supabots instead.",
  "invalid-address":
    "Supabots Desktop answered with an address the Recorder cannot use. Connect from Supabots in your browser instead.",
  "exchange-refused":
    "Supabots did not accept the code Supabots Desktop gave the Recorder. Try again.",
  "client-update-required":
    "This Supabots needs a newer Supabots Recorder. Update Supabots, then try again.",
  "client-security-update-required":
    "This version of Supabots has a security problem. Update to keep using it.",
  "openbot-unreachable":
    "Supabots did not answer. Make sure Supabots is running in Supabots Desktop, then try again.",
};

const UNKNOWN =
  "Supabots Desktop could not connect this browser. Try again, or connect from Supabots in your browser.";

export function desktopSentence(code: string): string {
  return Object.hasOwn(SENTENCES, code) ? (SENTENCES[code] as string) : UNKNOWN;
}
