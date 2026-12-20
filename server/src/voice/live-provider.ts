import { normalizeVoiceId } from "../agents/voice-settings";
import type { VoiceConfig } from "./config";
import { loadVoicePrompt } from "./prompts";
import {
  isVoiceSdp,
  MAX_VOICE_SDP_BYTES,
  VoiceError,
  type VoiceProvider,
  type VoiceTransport,
} from "./provider";

const MAX_SESSION_ID_LENGTH = 256;

async function readBoundedText(
  response: Response,
  maxBytes: number,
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

async function requireSuccess(response: Response): Promise<void> {
  if (response.ok) return;
  let errorType: string | undefined;
  let errorCode: string | undefined;
  let errorParam: string | undefined;
  try {
    const raw = await readBoundedText(response, 4096);
    const parsed = JSON.parse(raw) as {
      error?: { type?: unknown; code?: unknown; param?: unknown };
    };
    if (typeof parsed?.error?.type === "string") errorType = parsed.error.type;
    if (typeof parsed?.error?.code === "string") errorCode = parsed.error.code;
    if (typeof parsed?.error?.param === "string")
      errorParam = parsed.error.param;
  } catch {
    await response.body?.cancel().catch(() => {});
  }
  console.error(
    JSON.stringify({
      type: "live-voice-upstream-error",
      status: response.status,
      ...(errorType ? { errorType } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(errorParam ? { errorParam } : {}),
    }),
  );
  throw new VoiceError(
    response.status === 429
      ? "The voice service is busy. Please retry shortly."
      : "The voice service could not start a call. Retry or contact your administrator.",
  );
}

function parseLiveSessionResponse(raw: string): {
  sessionId: string;
  sdp: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new VoiceError("The voice service returned an invalid response.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new VoiceError("The voice service returned an invalid response.");
  }
  const record = parsed as Record<string, unknown>;
  const session = record.session;
  const transport = record.transport;
  if (
    !session ||
    typeof session !== "object" ||
    !transport ||
    typeof transport !== "object"
  ) {
    throw new VoiceError("The voice service returned an invalid response.");
  }
  const sessionId = (session as Record<string, unknown>).id;
  const sdp = (transport as Record<string, unknown>).sdp;
  if (
    typeof sessionId !== "string" ||
    sessionId.trim().length === 0 ||
    sessionId.length > MAX_SESSION_ID_LENGTH ||
    !isVoiceSdp(sdp)
  ) {
    throw new VoiceError("The voice service returned an invalid response.");
  }
  return { sessionId, sdp };
}

export function createOpenAiLiveProvider(
  config: VoiceConfig,
  transport: VoiceTransport = fetch,
): VoiceProvider {
  return {
    transport: "webrtc",
    async connect({
      sdp,
      agentName,
      agentTitle,
      agentRole,
      recentChat,
      voice,
      signal,
    }) {
      signal.throwIfAborted();
      if (!isVoiceSdp(sdp)) {
        throw new VoiceError("The voice service requires an audio SDP offer.");
      }
      const instructions = loadVoicePrompt("live-voice-system", {
        agentName,
        agentTitle,
        agentRole,
        recentChat,
      });
      try {
        const response = await transport(
          "https://api.openai.com/v1/live/sessions",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              session: {
                model: config.model,
                instructions,
                audio: {
                  output: { voice: normalizeVoiceId(voice) ?? config.voice },
                },
                delegation: { type: "client", acknowledgement_delay_ms: 0 },
              },
              transport: { type: "webrtc", sdp },
            }),
            signal,
            redirect: "error",
          },
        );
        await requireSuccess(response);
        const raw = await readBoundedText(
          response,
          MAX_VOICE_SDP_BYTES + 64 * 1024,
        );
        const { sessionId, sdp: answerSdp } = parseLiveSessionResponse(raw);
        return {
          transport: "webrtc",
          sdp: answerSdp,
          sessionId,
        };
      } catch (error) {
        if (error instanceof VoiceError) throw error;
        throw new VoiceError(
          "The voice service could not be reached. Please retry.",
        );
      }
    },
  };
}
