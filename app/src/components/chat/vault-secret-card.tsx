import { IconCheck, IconEye, IconEyeOff, IconLock } from "@tabler/icons-react";
import { useState } from "react";
import { GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  SubmitToolOutputPayload,
  SubmitToolOutputResult,
} from "@/lib/chat/types";
import { tryClient } from "@/lib/client";
import { credentialKeys } from "@/lib/credentials/queries";
import { queryClient } from "@/query-client";

const VAULT_SECRET_SAVED_NOTE =
  "Saved securely in Vault. You were not given the secret value and must never ask for it in plain text.";

export type VaultSecretToolPart = {
  type: string;
  toolCallId: string;
  state:
    | "input-streaming"
    | "input-available"
    | "output-available"
    | "output-error"
    | "output-denied";
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

export type VaultSecretCardProps = {
  part: VaultSecretToolPart;
  runId?: string | null;
  onSubmitToolOutput?: (
    payload: SubmitToolOutputPayload,
  ) => Promise<SubmitToolOutputResult>;
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Private password-masked card for `vault_request_secret`.
 * Saves the secret directly to `POST /api/vault/secrets` (encrypted at rest in Vault)
 * and resumes the paused chat turn with ONLY `{ saved, credentialId, keyName, note }`
 * — never sending the secret value through the transcript or LLM history.
 */
export function VaultSecretCard({
  part,
  runId,
  onSubmitToolOutput,
}: VaultSecretCardProps) {
  const args = asObject(part.input);
  const output = asObject(part.output);

  const keyName = asString(args.keyName);
  const label = asString(args.label);
  const provider = asString(args.provider);
  const description = asString(args.description);
  const requestId =
    typeof args.requestId === "string" ? args.requestId : undefined;

  const heading = label || keyName || "Vault key";
  const settledKeyName = asString(output.keyName) || keyName || "secret";

  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const done = part.state === "output-available";
  const waiting = part.state === "input-available";
  const saved = done && output.saved === true;
  const canInteract = waiting && Boolean(runId && onSubmitToolOutput);

  const handleSave = async () => {
    if (!canInteract || !runId || !onSubmitToolOutput) return;
    const secretValue = value.trim();
    if (!secretValue || !keyName) return;

    setSubmitting(true);
    setError(null);

    try {
      const response = await tryClient("/api/vault/secrets", {
        method: "POST",
        body: {
          keyName,
          value: secretValue,
          ...(provider ? { provider } : {}),
          ...(label ? { label } : {}),
          ...(description ? { description } : {}),
        },
      });

      const payload = (await response.json().catch(() => null)) as {
        id?: unknown;
        credentialId?: unknown;
        error?: unknown;
      } | null;

      if (!response.ok) {
        setError(
          typeof payload?.error === "string" && payload.error.trim()
            ? payload.error
            : "Couldn't save this key to Vault. Please try again.",
        );
        return;
      }

      const credentialId =
        typeof payload?.credentialId === "string" && payload.credentialId.trim()
          ? payload.credentialId.trim()
          : typeof payload?.id === "string" && payload.id.trim()
            ? payload.id.trim()
            : "";

      if (!credentialId) {
        setError(
          "Vault did not return a credential ID. Please try saving again.",
        );
        return;
      }

      // Immediately clear secret from local component state before resuming the chat turn.
      setValue("");
      setRevealed(false);
      void queryClient.invalidateQueries({ queryKey: credentialKeys.all });

      const resumed = await onSubmitToolOutput({
        runId,
        toolCallId: part.toolCallId,
        output: {
          saved: true,
          credentialId,
          keyName,
          note: VAULT_SECRET_SAVED_NOTE,
        },
        ...(requestId ? { requestId } : {}),
      });
      if (!resumed.ok) {
        setError(resumed.error);
      }
    } catch (err) {
      setError(
        err instanceof Error && err.message.trim()
          ? err.message
          : "Couldn't save this key to Vault. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!canInteract || !runId || !onSubmitToolOutput) return;

    setSubmitting(true);
    setError(null);
    setValue("");
    setRevealed(false);

    try {
      const resumed = await onSubmitToolOutput({
        runId,
        toolCallId: part.toolCallId,
        output: {
          saved: false,
          cancelled: true,
          keyName,
        },
        ...(requestId ? { requestId } : {}),
      });
      if (!resumed.ok) {
        setError(resumed.error);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <div className="my-2">
        <div className="liquid-card inline-flex max-w-2xl items-center gap-2 rounded-card px-3.5 py-2.5 text-sm">
          {saved ? (
            <>
              <IconLock
                aria-hidden="true"
                className="size-4 shrink-0 text-success"
              />
              <span className="min-w-0 truncate text-foreground">
                Saved{" "}
                <code className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs">
                  {settledKeyName}
                </code>{" "}
                to Vault
              </span>
              <IconCheck
                aria-hidden="true"
                className="size-4 shrink-0 text-success"
              />
            </>
          ) : (
            <>
              <IconLock
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 truncate text-muted-foreground">
                Declined to save{" "}
                <code className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  {settledKeyName}
                </code>
              </span>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="my-2">
      <GalleryFrame>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <IconLock
              aria-hidden="true"
              className="size-4 shrink-0 text-foreground"
            />
            <h3 className="min-w-0 truncate font-medium text-foreground text-sm">
              {heading}
            </h3>
            {keyName ? (
              <code className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium text-foreground">
                {keyName}
              </code>
            ) : null}
          </div>

          {description ? (
            <p className="text-muted-foreground text-sm leading-relaxed">
              {description}
            </p>
          ) : null}

          {canInteract ? (
            <form
              className="flex flex-col gap-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                void handleSave();
              }}
            >
              <div className="relative flex items-center">
                <Input
                  aria-label={heading}
                  autoComplete="off"
                  className="rounded-full pr-10 font-mono text-sm"
                  disabled={submitting}
                  onChange={(event) => {
                    setValue(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={`Paste ${keyName || "secret"}`}
                  spellCheck={false}
                  type={revealed ? "text" : "password"}
                  value={value}
                />
                <button
                  aria-label={revealed ? "Hide secret" : "Show secret"}
                  aria-pressed={revealed}
                  className="absolute right-1.5 inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  disabled={submitting}
                  onClick={() => setRevealed((prev) => !prev)}
                  type="button"
                >
                  {revealed ? (
                    <IconEyeOff aria-hidden="true" className="size-4" />
                  ) : (
                    <IconEye aria-hidden="true" className="size-4" />
                  )}
                </button>
              </div>

              <p className="text-muted-foreground text-xs">
                Encrypted in your Vault. Your Bot never sees the value.
              </p>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  className="rounded-full"
                  disabled={submitting || !value.trim() || !keyName}
                  size="sm"
                  type="submit"
                >
                  Save to Vault
                </Button>
                <Button
                  className="rounded-full"
                  disabled={submitting}
                  onClick={() => void handleCancel()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-muted-foreground text-xs">
              Waiting for your response…
            </p>
          )}

          {error ? (
            <p className="text-destructive text-xs" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </GalleryFrame>
    </div>
  );
}
