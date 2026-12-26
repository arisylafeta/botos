import type { RecentChatMessage } from "./prompts";

export type VoiceConnection =
  | { transport: "webrtc"; sdp: string; sessionId?: string }
  | {
      transport: "websocket";
      url: string;
      clientSecret: string;
      session: Record<string, unknown>;
    };

export interface VoiceProvider {
  readonly transport: VoiceConnection["transport"];
  connect(input: {
    sdp?: string;
    agentName: string;
    agentTitle?: string;
    agentRole?: string;
    learningEnabled?: boolean;
    /** Recent turns from the shared 1-on-1 chat thread, oldest first (live voice only). */
    recentChat?: readonly RecentChatMessage[];
    /**
     * The Bot's own output voice (live voice only). Re-validated by the provider, which falls back
     * to `config.voice` when it is absent or not a safe identifier.
     */
    voice?: string | null;
    userId: string;
    signal: AbortSignal;
  }): Promise<VoiceConnection>;
}

/** Only fixed, safe messages belong here: upstream bodies may contain secrets. */
export class VoiceError extends Error {}

export const MAX_VOICE_SDP_BYTES = 128 * 1024;

export function isVoiceSdp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^v=0\r?\n/.test(value) &&
    /(?:^|\n)m=audio /.test(value)
  );
}

export type VoiceTransport = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export async function readBoundedText(
  response: Response,
  maxBytes: number = MAX_VOICE_SDP_BYTES,
): Promise<string> {
  if (!response.body) {
    throw new VoiceError("The voice service returned an invalid response.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new VoiceError("The voice service returned an invalid response.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return text;
}
