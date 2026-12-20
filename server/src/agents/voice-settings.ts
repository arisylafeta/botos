/**
 * A Bot's optional live-voice settings, kept in `agents.configuration` next to its other run
 * settings (no column, no migration).
 *
 * - `voiceInstructions`: how the Bot should sound and behave on a call, added to its live brain
 *   prompt. Owner-written text, bounded so it cannot crowd out the rules around it.
 * - `voice`: the output voice the live provider speaks with. An identifier sent upstream, so it is
 *   held to a safe charset and never passed through as free text.
 */

export const VOICE_INSTRUCTIONS_MAX_CHARS = 2_000;
export const VOICE_ID_PATTERN = /^[a-z0-9_-]{1,32}$/i;

/** A safe voice identifier, trimmed and lowercased, or null when absent or unsafe. */
export function normalizeVoiceId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return VOICE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Trimmed voice instructions within the bound, or null when absent, blank, or oversized. */
export function normalizeVoiceInstructions(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > VOICE_INSTRUCTIONS_MAX_CHARS) return null;
  return trimmed;
}

export type VoiceSettingsInput = {
  /** Absent leaves it as it is; null clears it. */
  voiceInstructions?: string | null;
  /** Absent leaves it as it is; null clears it. */
  voice?: string | null;
};

/**
 * Validates the voice fields of an agent form. Absent stays absent ("leave it alone"), null or a
 * blank string clears, anything else must be valid or the whole request is refused.
 */
export function parseVoiceSettings(input: {
  voiceInstructions?: unknown;
  voice?: unknown;
}): { ok: true; value: VoiceSettingsInput } | { ok: false; error: string } {
  const value: VoiceSettingsInput = {};

  if (input.voiceInstructions !== undefined) {
    if (input.voiceInstructions === null) {
      value.voiceInstructions = null;
    } else if (typeof input.voiceInstructions !== "string") {
      return { ok: false, error: "Voice instructions must be text." };
    } else {
      const trimmed = input.voiceInstructions.trim();
      if (trimmed.length > VOICE_INSTRUCTIONS_MAX_CHARS) {
        return {
          ok: false,
          error: `Voice instructions must be ${VOICE_INSTRUCTIONS_MAX_CHARS.toLocaleString("en-US")} characters or fewer.`,
        };
      }
      value.voiceInstructions = trimmed || null;
    }
  }

  if (input.voice !== undefined) {
    const invalid = {
      ok: false as const,
      error:
        "Voice must be a voice name of 1 to 32 letters, digits, dashes, or underscores.",
    };
    if (input.voice === null) {
      value.voice = null;
    } else if (typeof input.voice !== "string") {
      return invalid;
    } else if (input.voice.trim() === "") {
      value.voice = null;
    } else {
      const voice = normalizeVoiceId(input.voice);
      if (!voice) return invalid;
      value.voice = voice;
    }
  }

  return { ok: true, value };
}

/** The voice settings stored in a Bot's configuration, read defensively. */
export function voiceSettingsOf(configuration: unknown): {
  voiceInstructions: string | null;
  voice: string | null;
} {
  if (!configuration || typeof configuration !== "object") {
    return { voiceInstructions: null, voice: null };
  }
  const record = configuration as Record<string, unknown>;
  return {
    voiceInstructions: normalizeVoiceInstructions(record.voiceInstructions),
    voice: normalizeVoiceId(record.voice),
  };
}

/** Writes the given voice settings into a configuration object: a value sets, null removes. */
export function applyVoiceSettings(
  configuration: Record<string, unknown>,
  input: VoiceSettingsInput,
): void {
  for (const key of ["voiceInstructions", "voice"] as const) {
    const next = input[key];
    if (next === undefined) continue;
    if (next === null) delete configuration[key];
    else configuration[key] = next;
  }
}

/** The voice settings a new Bot is created with: only the ones that were given a value. */
export function voiceConfigurationOf(
  input: VoiceSettingsInput,
): Record<string, string> {
  const configuration: Record<string, unknown> = {};
  applyVoiceSettings(configuration, input);
  return configuration as Record<string, string>;
}
