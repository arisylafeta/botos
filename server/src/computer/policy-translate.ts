import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import {
  type ModelAnswerSchema,
  type ModelCompleter,
  ModelNotConfiguredError,
} from "../routing/model";

export const TEXT_LIMIT = 1000;

export class PolicyTranslationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyTranslationError";
  }
}

export function objectIn(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function ask(
  complete: ModelCompleter,
  prompt: string,
  options: {
    schema: ModelAnswerSchema;
    signal: AbortSignal | undefined;
    unreachable?: string;
  },
): Promise<string> {
  try {
    return await complete(prompt, options.signal, { schema: options.schema });
  } catch (error) {
    if (error instanceof ModelNotConfiguredError) throw error;
    throw new PolicyTranslationError(
      options.unreachable ?? "Couldn't reach the model to translate this rule.",
    );
  }
}

export function createPolicyTranslateRoutes(_options?: unknown) {
  return new Hono<{ Variables: AppVariables }>().all("*", (c) =>
    c.json(
      { error: "Natural-language policy translation has been removed." },
      410,
    ),
  );
}
