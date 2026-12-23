import { describe, expect, test } from "bun:test";
import {
  classifyRunError,
  isRunErrorCategory,
  sanitizeRunError,
} from "./run-error";

describe("sanitizeRunError", () => {
  test("redacts Bearer tokens, Authorization headers, API keys, JWTs, cookies, and URL secrets", () => {
    const raw = [
      "HTTP 401 Authorization: Bearer sk-proj-abc123def456ghi789",
      "x-api-key: sk-ant-api03-secretvalue1234567890",
      "Set-Cookie: session_id=supersecretcookie; HttpOnly",
      "Google key AIzaSyD-1234567890abcdefghijk",
      "JWT eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "https://api.example.com/v1/chat?api_key=my_secret_query&model=gpt-5",
      '{"api_key":"sk_live_99999999999999","password":"hunter2"}',
    ].join("\n");

    const sanitized = sanitizeRunError(raw);

    expect(sanitized).not.toContain("sk-proj-abc123def456ghi789");
    expect(sanitized).not.toContain("sk-ant-api03-secretvalue1234567890");
    expect(sanitized).not.toContain("supersecretcookie");
    expect(sanitized).not.toContain("AIzaSyD-1234567890abcdefghijk");
    expect(sanitized).not.toContain(
      "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    );
    expect(sanitized).not.toContain("my_secret_query");
    expect(sanitized).not.toContain("sk_live_99999999999999");
    expect(sanitized).not.toContain("hunter2");
    expect(sanitized).toContain("[REDACTED]");
    expect(sanitized).toContain("model=gpt-5");
  });

  test("preserves clean non-secret error messages untouched", () => {
    const clean = "429 Too Many Requests: Rate limit reached for model gpt-5";
    expect(sanitizeRunError(clean)).toBe(clean);
  });

  test("truncates excessively long raw error payloads", () => {
    const huge = "x".repeat(5_000);
    const sanitized = sanitizeRunError(huge);
    expect(sanitized.length).toBeLessThan(4_050);
    expect(sanitized).toEndWith("… [truncated]");
  });
});

describe("classifyRunError", () => {
  test("classifies rate limits", () => {
    const res = classifyRunError(
      "429 Too Many Requests: Rate limit reached for requests per min",
    );
    expect(res.category).toBe("rate_limit");
    expect(res.summary).toBe("the model provider hit a rate limit");
  });

  test("classifies timeouts including 504 gateway timeout", () => {
    expect(classifyRunError("Request timed out after 60000ms").category).toBe(
      "timeout",
    );
    const gateway = classifyRunError("504 Gateway Timeout from upstream");
    expect(gateway.category).toBe("timeout");
    expect(gateway.summary).toBe("the model took too long to respond");
  });

  test("classifies authentication errors and redacts leaked key", () => {
    const res = classifyRunError(
      "401 Unauthorized: Incorrect API key provided: sk-proj-secret1234567890",
    );
    expect(res.category).toBe("auth");
    expect(res.summary).toBe("the provider returned an authentication error");
    expect(res.sanitizedMessage).not.toContain("sk-proj-secret1234567890");
    expect(res.sanitizedMessage).toContain("[REDACTED]");
  });

  test("classifies context length errors", () => {
    const res = classifyRunError(
      "This model's maximum context length is 200000 tokens. Prompt is too long.",
    );
    expect(res.category).toBe("context_length");
    expect(res.summary).toBe(
      "the conversation exceeded the model's context limit",
    );
  });

  test("classifies network interruptions", () => {
    const res = classifyRunError(
      new Error("fetch failed: socket hang up (ECONNRESET)"),
    );
    expect(res.category).toBe("network");
    expect(res.summary).toBe(
      "the connection to the model provider was interrupted",
    );
  });

  test("classifies provider 5xx and overloaded errors", () => {
    expect(classifyRunError("503 Service Unavailable").category).toBe(
      "provider_5xx",
    );
    const overloaded = classifyRunError(
      '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    );
    expect(overloaded.category).toBe("provider_5xx");
    expect(overloaded.summary).toBe(
      "the model provider is temporarily unavailable",
    );
  });

  test("falls back cleanly to unknown", () => {
    const res = classifyRunError("Something completely novel broke");
    expect(res.category).toBe("unknown");
    expect(res.summary).toBe("the model returned an unexpected error");
    expect(res.sanitizedMessage).toBe("Something completely novel broke");
  });

  test("validates categories via isRunErrorCategory", () => {
    expect(isRunErrorCategory("rate_limit")).toBe(true);
    expect(isRunErrorCategory("provider_5xx")).toBe(true);
    expect(isRunErrorCategory("bogus")).toBe(false);
    expect(isRunErrorCategory(null)).toBe(false);
  });
});
