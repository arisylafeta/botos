/** The OpenAI live voice model used when `SUPABOTS_VOICE_MODEL` / `VOICE_MODEL` names none. */
export const DEFAULT_OPENAI_LIVE_MODEL = "gpt-live-1.2";

export type VoiceConfig = {
  provider: "openai-live" | "openai-realtime" | "xai-realtime";
  model: string;
  apiKey: string;
  voice: string;
};

/** Live voice is separately opted in; chat and dictation credentials never enable it. */
export function voiceConfig(
  environment: Record<string, string | undefined>,
): VoiceConfig | undefined {
  const provider =
    environment.SUPABOTS_VOICE_PROVIDER?.trim() ||
    environment.VOICE_PROVIDER?.trim();
  const model =
    environment.SUPABOTS_VOICE_MODEL?.trim() || environment.VOICE_MODEL?.trim();
  const apiKey =
    environment.SUPABOTS_VOICE_API_KEY?.trim() ||
    environment.VOICE_API_KEY?.trim();
  const voice =
    environment.SUPABOTS_VOICE_NAME?.trim() || environment.VOICE_NAME?.trim();
  if (!provider && !model && !apiKey && !voice) return undefined;
  if (
    provider !== "openai-live" &&
    provider !== "openai-realtime" &&
    provider !== "xai-realtime"
  ) {
    throw new Error(
      "VOICE_PROVIDER must be openai-live, openai-realtime, or xai-realtime.",
    );
  }
  const resolvedModel =
    model ||
    (provider === "openai-live" ? DEFAULT_OPENAI_LIVE_MODEL : undefined);
  if (!resolvedModel || !apiKey) {
    throw new Error(
      provider === "openai-live"
        ? "VOICE_API_KEY is required."
        : "VOICE_MODEL and VOICE_API_KEY are required.",
    );
  }
  return {
    provider,
    model: resolvedModel,
    apiKey,
    voice: voice || (provider === "xai-realtime" ? "ara" : "marin"),
  };
}
