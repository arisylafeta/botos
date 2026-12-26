/**
 * Recursive audit payload secret & sensitive-content redaction.
 *
 * Pure leaf module — zero database dependencies.
 */
const sensitiveKeys = new Set([
  "access_token",
  "accesstoken",
  "api_key",
  "apikey",
  "authorization",
  "callback_token",
  "callbacktoken",
  "client_secret",
  "clientsecret",
  "content",
  "credential",
  "credentials",
  "device_key",
  "devicekey",
  "document_content",
  "documentcontent",
  "encrypted_value",
  "encryptedvalue",
  "ephemeral_token",
  "ephemeraltoken",
  "hook_token",
  "hooktoken",
  "id_token",
  "idtoken",
  "password",
  "private_key",
  "privatekey",
  "prompt",
  "refresh_token",
  "refreshtoken",
  "result",
  "run_assertion",
  "runassertion",
  "secret",
  "secrets",
  "token",
  "tokens",
  "tool_arguments",
  "toolarguments",
  "tool_result",
  "toolresult",
  "webhook_secret",
  "webhooksecret",
]);

function normalizedKey(key: string): string {
  return key.replaceAll(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function isSensitiveKey(key: string): boolean {
  return (
    sensitiveKeys.has(key.toLowerCase()) ||
    sensitiveKeys.has(normalizedKey(key))
  );
}

export function redactAuditPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactAuditPayload);
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, nestedValue]) => [
      key,
      isSensitiveKey(key) ? "[REDACTED]" : redactAuditPayload(nestedValue),
    ]),
  );
}
