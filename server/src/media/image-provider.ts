/**
 * Multi-provider image generation & reference-based editing adapters for Supabots.
 *
 * Security invariants enforced by every adapter:
 * - Zero new npm dependencies; native `fetch` with a bounded timeout (`90s`) + caller `AbortSignal`.
 * - API keys travel exclusively in headers (`x-goog-api-key`, `Authorization`) — never in URLs.
 * - OpenAI, xAI, and Custom OpenAI-compatible adapters explicitly request `b64_json` and reject
 *   URL-only responses (zero SSRF).
 * - Fal.ai requests `sync_mode: true` (inline data URIs) and rejects any non-`data:` URL outside
 *   `https://*.fal.media/` or `https://*.fal.ai/`.
 * - Custom endpoints validate `baseUrl` against `isNeverAllowedHostname` (cloud metadata deny-list).
 */

import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import {
  IMAGE_PROVIDER_IDS,
  type ImageAspectRatio,
  type ImageProviderId,
  type ImageResolution,
  isImageProviderId,
  PROVIDER_REGISTRY,
} from "@openbot/shared/provider-registry";
import { isNeverAllowedHostname, safeFetch } from "../net/safe-fetch";

export const DEFAULT_IMAGE_TIMEOUT_MS = 90_000;

export type ReferenceImageInput = {
  bytes: Uint8Array;
  mimeType: string;
  name?: string;
};

export type ImageGenerateRequest = {
  prompt: string;
  referenceImages?: readonly ReferenceImageInput[];
  aspectRatio?: ImageAspectRatio;
  resolution?: ImageResolution;
  signal?: AbortSignal;
};

export type ImageGenerateResult = {
  bytes: Uint8Array;
  mimeType: string;
  provider: ImageProviderId;
  model: string;
  revisedPrompt?: string;
};

export interface ImageProviderAdapter {
  readonly id: ImageProviderId;
  readonly model: string;
  generate(request: ImageGenerateRequest): Promise<ImageGenerateResult>;
}

/** Fixed, safe error class for image provider failures (never includes secrets). */
export class ImageProviderError extends Error {
  readonly provider: ImageProviderId;
  readonly status?: number;

  constructor(provider: ImageProviderId, message: string, status?: number) {
    super(message);
    this.name = "ImageProviderError";
    this.provider = provider;
    this.status = status;
  }
}

export type ImageFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type ImageAdapterBaseOptions = {
  apiKey?: string;
  model?: string;
  editModel?: string;
  baseUrl?: string;
  fetchImpl?: ImageFetch;
  timeoutMs?: number;
};

export type ImageProviderFactory = (
  options: ImageAdapterBaseOptions,
) => ImageProviderAdapter;

function defaultImageFetch(allowPrivateHosts: boolean): ImageFetch {
  return (input, init) =>
    safeFetch(typeof input === "string" ? input : input.toString(), init, {
      allowPrivateHosts,
      maxRedirects: 0,
    });
}

function buildTimeoutSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return timeoutSignal;
  return AbortSignal.any([timeoutSignal, callerSignal]);
}

function decodeBase64Bytes(
  provider: ImageProviderId,
  encoded: string,
): Uint8Array {
  const trimmed = encoded.trim();
  if (!trimmed) {
    throw new ImageProviderError(
      provider,
      "Image provider returned empty base64 image data.",
    );
  }
  const buf = Buffer.from(trimmed, "base64");
  if (buf.byteLength === 0) {
    throw new ImageProviderError(
      provider,
      "Image provider returned invalid base64 image data.",
    );
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function toDataUri(ref: ReferenceImageInput): string {
  const b64 = Buffer.from(ref.bytes).toString("base64");
  return `data:${ref.mimeType};base64,${b64}`;
}

function parseDataUri(
  provider: ImageProviderId,
  uri: string,
): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    uri.trim(),
  );
  if (!match) return null;
  const mimeType = (match[1] ?? "image/png").toLowerCase();
  const payload = (match[2] ?? "").replace(/\s+/g, "");
  return {
    mimeType,
    bytes: decodeBase64Bytes(provider, payload),
  };
}

function openAiSizeForAspectRatio(
  aspectRatio?: ImageAspectRatio,
): string | undefined {
  switch (aspectRatio) {
    case "1:1":
      return "1024x1024";
    case "16:9":
    case "4:3":
      return "1536x1024";
    case "9:16":
    case "3:4":
      return "1024x1536";
    default:
      return undefined;
  }
}

async function readErrorSnippet(response: Response): Promise<string> {
  try {
    const raw = (await response.text()).slice(0, 512);
    try {
      const parsed = JSON.parse(raw) as {
        error?: { message?: unknown } | string;
        message?: unknown;
        detail?: unknown;
      };
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return parsed.error.trim().slice(0, 200);
      }
      if (
        parsed.error &&
        typeof parsed.error === "object" &&
        typeof parsed.error.message === "string" &&
        parsed.error.message.trim()
      ) {
        return parsed.error.message.trim().slice(0, 200);
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim().slice(0, 200);
      }
      if (typeof parsed.detail === "string" && parsed.detail.trim()) {
        return parsed.detail.trim().slice(0, 200);
      }
    } catch {
      // Not JSON — fall back to raw snippet.
    }
    return raw.replace(/\s+/g, " ").trim().slice(0, 200);
  } catch {
    return "";
  }
}

async function parseJsonResponse(
  provider: ImageProviderId,
  response: Response,
): Promise<Record<string, unknown>> {
  if (!response.ok) {
    const detail = await readErrorSnippet(response);
    throw new ImageProviderError(
      provider,
      detail
        ? `Image provider returned HTTP ${response.status}: ${detail}`
        : `Image provider returned HTTP ${response.status}.`,
      response.status,
    );
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new ImageProviderError(
      provider,
      "Image provider returned a non-JSON response.",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ImageProviderError(
      provider,
      "Image provider returned an unexpected response structure.",
    );
  }
  return parsed as Record<string, unknown>;
}

async function performFetch(
  provider: ImageProviderId,
  fetchImpl: ImageFetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    if (error instanceof ImageProviderError) throw error;
    const isTimeout =
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    const isAbort = error instanceof Error && error.name === "AbortError";
    if (isTimeout || isAbort) {
      throw new ImageProviderError(
        provider,
        "Image generation timed out or was cancelled.",
      );
    }
    throw new ImageProviderError(
      provider,
      `Image provider request failed: ${error instanceof Error ? error.message : "network error"}.`,
    );
  }
}

function extractOpenAiB64Result(
  provider: ImageProviderId,
  model: string,
  payload: Record<string, unknown>,
): ImageGenerateResult {
  const data = payload.data;
  if (!Array.isArray(data) || data.length === 0) {
    throw new ImageProviderError(
      provider,
      "Image provider response did not include any images.",
    );
  }
  const first = data[0];
  if (!first || typeof first !== "object" || Array.isArray(first)) {
    throw new ImageProviderError(
      provider,
      "Image provider response contained an invalid image entry.",
    );
  }
  const entry = first as Record<string, unknown>;
  const b64 = entry.b64_json;
  if (typeof b64 !== "string" || !b64.trim()) {
    if (typeof entry.url === "string" && entry.url.trim()) {
      throw new ImageProviderError(
        provider,
        "Image provider returned a URL-only response; only inline base64 (b64_json) responses are accepted.",
      );
    }
    throw new ImageProviderError(
      provider,
      "Image provider response did not contain base64 image data (b64_json).",
    );
  }
  const bytes = decodeBase64Bytes(provider, b64);
  const revisedPrompt =
    typeof entry.revised_prompt === "string" && entry.revised_prompt.trim()
      ? entry.revised_prompt.trim()
      : undefined;
  return {
    bytes,
    mimeType: "image/png",
    provider,
    model,
    ...(revisedPrompt ? { revisedPrompt } : {}),
  };
}

/**
 * Validates that a Custom OpenAI-compatible base URL uses HTTP(S) and never targets cloud
 * metadata endpoints (`isNeverAllowedHostname`).
 */
export function validateCustomImageBaseUrl(
  rawBaseUrl: string,
): { ok: true; baseUrl: string } | { ok: false; reason: string } {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "Custom image endpoint base URL is required." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: "Custom image endpoint base URL is not a valid URL.",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: `Custom image endpoint must use http or https, not ${parsed.protocol.replace(":", "")}.`,
    };
  }
  if (isNeverAllowedHostname(parsed.hostname)) {
    return {
      ok: false,
      reason:
        "Custom image endpoint targets a blocked cloud metadata address and is not allowed.",
    };
  }
  return { ok: true, baseUrl: parsed.toString().replace(/\/+$/, "") };
}

/**
 * Validates whether a remote image URL returned by Fal.ai is inside the strictly allowed
 * `https://*.fal.media/` or `https://*.fal.ai/` hosts.
 */
export function isAllowedFalMediaUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  return (
    host === "fal.media" ||
    host.endsWith(".fal.media") ||
    host === "fal.ai" ||
    host.endsWith(".fal.ai")
  );
}

async function readBoundedBytes(
  provider: ImageProviderId,
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new ImageProviderError(
        provider,
        `Generated image exceeds maximum allowed size (${maxBytes} bytes).`,
      );
    }
    return new Uint8Array(ab);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ImageProviderError(
          provider,
          `Generated image exceeds maximum allowed size (${maxBytes} bytes).`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * 1. Google Gemini / Nano Banana adapter.
 *
 * Auth is sent ONLY via the `x-goog-api-key` header (never `?key=` in URL).
 * Supports text-to-image and multi-reference image editing via `inlineData` parts.
 */
export function createGoogleImageAdapter(
  options: ImageAdapterBaseOptions,
): ImageProviderAdapter {
  const apiKey = options.apiKey?.trim() ?? "";
  const model =
    options.model?.trim() ||
    PROVIDER_REGISTRY.google.defaultModels.image ||
    "gemini-2.5-flash-image";
  const fetchImpl = options.fetchImpl ?? defaultImageFetch(false);
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const baseUrl = (
    options.baseUrl?.trim() || "https://generativelanguage.googleapis.com"
  ).replace(/\/+$/, "");

  return {
    id: "google",
    model,
    async generate(request) {
      if (!apiKey) {
        throw new ImageProviderError(
          "google",
          "Google Gemini API key is not configured.",
        );
      }
      const endpoint = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const parts: Array<Record<string, unknown>> = [];
      for (const ref of request.referenceImages ?? []) {
        parts.push({
          inlineData: {
            mimeType: ref.mimeType,
            data: Buffer.from(ref.bytes).toString("base64"),
          },
        });
      }
      parts.push({ text: request.prompt });

      const imageConfig: Record<string, string> = {};
      if (request.aspectRatio) imageConfig.aspectRatio = request.aspectRatio;
      if (request.resolution) imageConfig.imageSize = request.resolution;

      const body: Record<string, unknown> = {
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          ...(Object.keys(imageConfig).length > 0 ? { imageConfig } : {}),
        },
      };

      const response = await performFetch("google", fetchImpl, endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(body),
        signal: buildTimeoutSignal(timeoutMs, request.signal),
      });

      const payload = await parseJsonResponse("google", response);
      const candidates = Array.isArray(payload.candidates)
        ? payload.candidates
        : [];
      for (const candidate of candidates) {
        if (!candidate || typeof candidate !== "object") continue;
        const content = (candidate as Record<string, unknown>).content;
        if (!content || typeof content !== "object") continue;
        const responseParts = (content as Record<string, unknown>).parts;
        if (!Array.isArray(responseParts)) continue;
        for (const part of responseParts) {
          if (!part || typeof part !== "object") continue;
          const record = part as Record<string, unknown>;
          const inline = (record.inlineData ?? record.inline_data) as
            | Record<string, unknown>
            | undefined;
          if (
            inline &&
            typeof inline === "object" &&
            typeof inline.data === "string" &&
            inline.data.trim()
          ) {
            const mimeType =
              typeof inline.mimeType === "string"
                ? inline.mimeType
                : typeof inline.mime_type === "string"
                  ? inline.mime_type
                  : "image/png";
            return {
              bytes: decodeBase64Bytes("google", inline.data),
              mimeType,
              provider: "google",
              model,
            };
          }
        }
      }
      throw new ImageProviderError(
        "google",
        "Google Gemini did not return an image in its response.",
      );
    },
  };
}

/**
 * 2. xAI Grok Imagine adapter.
 *
 * Uses `/v1/images/generations` and JSON `/v1/images/edits` with base64 data URIs in
 * `image_urls`, strictly requesting `b64_json` and rejecting URL-only responses.
 */
export function createXaiImageAdapter(
  options: ImageAdapterBaseOptions,
): ImageProviderAdapter {
  const apiKey = options.apiKey?.trim() ?? "";
  const model =
    options.model?.trim() ||
    PROVIDER_REGISTRY.xai.defaultModels.image ||
    "grok-imagine-image-2.0";
  const fetchImpl = options.fetchImpl ?? defaultImageFetch(false);
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const baseUrl = (options.baseUrl?.trim() || "https://api.x.ai").replace(
    /\/+$/,
    "",
  );

  return {
    id: "xai",
    model,
    async generate(request) {
      if (!apiKey) {
        throw new ImageProviderError("xai", "xAI API key is not configured.");
      }
      const refs = request.referenceImages ?? [];
      const isEdit = refs.length > 0;
      const endpoint = isEdit
        ? `${baseUrl}/v1/images/edits`
        : `${baseUrl}/v1/images/generations`;

      const body: Record<string, unknown> = {
        model,
        prompt: request.prompt,
        response_format: "b64_json",
        ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
        ...(isEdit ? { image_urls: refs.map(toDataUri) } : {}),
      };

      const response = await performFetch("xai", fetchImpl, endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: buildTimeoutSignal(timeoutMs, request.signal),
      });

      const payload = await parseJsonResponse("xai", response);
      return extractOpenAiB64Result("xai", model, payload);
    },
  };
}

/**
 * Shared OpenAI-compatible request runner used by both the official `openai` adapter and the
 * `custom` OpenAI-compatible adapter.
 */
async function runOpenAiCompatibleImageRequest(input: {
  provider: "openai" | "custom";
  baseUrl: string;
  apiKey?: string;
  model: string;
  request: ImageGenerateRequest;
  fetchImpl: ImageFetch;
  timeoutMs: number;
}): Promise<ImageGenerateResult> {
  const refs = input.request.referenceImages ?? [];
  const isEdit = refs.length > 0;
  const normalizedBase = input.baseUrl.replace(/\/+$/, "");
  const versionedBase = /\/v\d+$/i.test(normalizedBase)
    ? normalizedBase
    : `${normalizedBase}/v1`;
  const endpoint = isEdit
    ? `${versionedBase}/images/edits`
    : `${versionedBase}/images/generations`;

  const size = openAiSizeForAspectRatio(input.request.aspectRatio);
  const headers: Record<string, string> = {};
  if (input.apiKey?.trim()) {
    headers.Authorization = `Bearer ${input.apiKey.trim()}`;
  }

  let body: string | FormData;
  if (isEdit) {
    const form = new FormData();
    form.append("model", input.model);
    form.append("prompt", input.request.prompt);
    form.append("response_format", "b64_json");
    if (size) form.append("size", size);
    if (input.request.resolution === "2K") form.append("quality", "high");
    const fieldName = refs.length === 1 ? "image" : "image[]";
    refs.forEach((ref, idx) => {
      const copy = new Uint8Array(ref.bytes.byteLength);
      copy.set(ref.bytes);
      const blob = new Blob([copy], { type: ref.mimeType });
      form.append(fieldName, blob, ref.name || `reference-${idx + 1}.png`);
    });
    body = form;
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({
      model: input.model,
      prompt: input.request.prompt,
      response_format: "b64_json",
      ...(size ? { size } : {}),
      ...(input.request.resolution === "2K" ? { quality: "high" } : {}),
    });
  }

  const response = await performFetch(
    input.provider,
    input.fetchImpl,
    endpoint,
    {
      method: "POST",
      headers,
      body,
      signal: buildTimeoutSignal(input.timeoutMs, input.request.signal),
    },
  );

  const payload = await parseJsonResponse(input.provider, response);
  return extractOpenAiB64Result(input.provider, input.model, payload);
}

/**
 * 3. OpenAI (`gpt-image-1`) adapter.
 *
 * Uses `/v1/images/generations` and multipart `FormData` `/v1/images/edits` for reference images,
 * requesting `b64_json` and rejecting URL-only responses.
 */
export function createOpenAiImageAdapter(
  options: ImageAdapterBaseOptions,
): ImageProviderAdapter {
  const apiKey = options.apiKey?.trim() ?? "";
  const model =
    options.model?.trim() ||
    PROVIDER_REGISTRY.openai.defaultModels.image ||
    "gpt-image-1";
  const fetchImpl = options.fetchImpl ?? defaultImageFetch(false);
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const baseUrl = options.baseUrl?.trim() || "https://api.openai.com";

  return {
    id: "openai",
    model,
    async generate(request) {
      if (!apiKey) {
        throw new ImageProviderError(
          "openai",
          "OpenAI API key is not configured.",
        );
      }
      return runOpenAiCompatibleImageRequest({
        provider: "openai",
        baseUrl,
        apiKey,
        model,
        request,
        fetchImpl,
        timeoutMs,
      });
    },
  };
}

/**
 * 4. Fal.ai Flux / Kontext adapter.
 *
 * Defaults to `fal-ai/flux-pro/v1.1` for generation and `fal-ai/flux-kontext/pro` for reference
 * editing via `https://fal.run/<model>` with `Authorization: Key <key>` and `sync_mode: true`.
 * Rejects any non-`data:` URL outside `https://*.fal.media/` or `https://*.fal.ai/`.
 */
export function createFalImageAdapter(
  options: ImageAdapterBaseOptions,
): ImageProviderAdapter {
  const apiKey = options.apiKey?.trim() ?? "";
  const genModel =
    options.model?.trim() ||
    PROVIDER_REGISTRY.fal.defaultModels.image ||
    "fal-ai/flux-pro/v1.1";
  const editModel =
    options.editModel?.trim() ||
    PROVIDER_REGISTRY.fal.editModels?.image ||
    "fal-ai/flux-kontext/pro";
  const fetchImpl = options.fetchImpl ?? defaultImageFetch(false);
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const baseUrl = (options.baseUrl?.trim() || "https://fal.run").replace(
    /\/+$/,
    "",
  );

  return {
    id: "fal",
    model: genModel,
    async generate(request) {
      if (!apiKey) {
        throw new ImageProviderError(
          "fal",
          "Fal.ai API key is not configured.",
        );
      }
      const refs = request.referenceImages ?? [];
      const isEdit = refs.length > 0;
      const effectiveModel = isEdit ? editModel : genModel;
      const endpoint = `${baseUrl}/${effectiveModel.replace(/^\/+/, "")}`;

      const body: Record<string, unknown> = {
        prompt: request.prompt,
        sync_mode: true,
        num_images: 1,
        ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
      };
      if (isEdit) {
        const dataUris = refs.map(toDataUri);
        body.image_url = dataUris[0];
        if (dataUris.length > 1) {
          body.image_urls = dataUris;
        }
      }

      const signal = buildTimeoutSignal(timeoutMs, request.signal);
      const response = await performFetch("fal", fetchImpl, endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Key ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
      });

      const payload = await parseJsonResponse("fal", response);
      const images = Array.isArray(payload.images) ? payload.images : [];
      const firstImage =
        (images[0] as Record<string, unknown> | undefined) ??
        (payload.image && typeof payload.image === "object"
          ? (payload.image as Record<string, unknown>)
          : undefined);
      const rawUrl =
        firstImage && typeof firstImage.url === "string"
          ? firstImage.url.trim()
          : "";
      if (!rawUrl) {
        throw new ImageProviderError(
          "fal",
          "Fal.ai did not return an image in its response.",
        );
      }

      if (rawUrl.startsWith("data:")) {
        const parsed = parseDataUri("fal", rawUrl);
        if (!parsed) {
          throw new ImageProviderError(
            "fal",
            "Fal.ai returned an invalid inline image data URI.",
          );
        }
        return {
          bytes: parsed.bytes,
          mimeType: parsed.mimeType,
          provider: "fal",
          model: effectiveModel,
        };
      }

      if (!isAllowedFalMediaUrl(rawUrl)) {
        throw new ImageProviderError(
          "fal",
          "Fal.ai returned an image URL outside the allowed fal.media / fal.ai domains.",
        );
      }

      const mediaResponse = await performFetch(
        "fal",
        options.fetchImpl ?? defaultImageFetch(false),
        rawUrl,
        {
          method: "GET",
          ...(options.fetchImpl ? { redirect: "error" as const } : {}),
          signal,
        },
      );
      if (!mediaResponse.ok) {
        throw new ImageProviderError(
          "fal",
          `Failed to download Fal.ai image (HTTP ${mediaResponse.status}).`,
          mediaResponse.status,
        );
      }
      const bytes = await readBoundedBytes(
        "fal",
        mediaResponse,
        MAX_IMAGE_BYTES,
      );
      const contentType =
        mediaResponse.headers.get("content-type")?.split(";")[0]?.trim() ||
        "image/png";
      return {
        bytes,
        mimeType: contentType,
        provider: "fal",
        model: effectiveModel,
      };
    },
  };
}

/**
 * 5. Custom OpenAI-compatible image endpoint adapter.
 *
 * Configured via `SUPABOTS_IMAGE_BASE_URL` + optional `SUPABOTS_IMAGE_API_KEY` + `SUPABOTS_IMAGE_MODEL`.
 * Rejects cloud metadata endpoints via `isNeverAllowedHostname` and enforces `b64_json`-only responses.
 */
export function createCustomImageAdapter(
  options: ImageAdapterBaseOptions,
): ImageProviderAdapter {
  const rawBaseUrl = options.baseUrl?.trim() ?? "";
  const apiKey = options.apiKey?.trim() || undefined;
  const model =
    options.model?.trim() ||
    PROVIDER_REGISTRY.custom.defaultModels.image ||
    "gpt-image-1";
  const fetchImpl = options.fetchImpl ?? defaultImageFetch(true);
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;

  return {
    id: "custom",
    model,
    async generate(request) {
      const check = validateCustomImageBaseUrl(rawBaseUrl);
      if (!check.ok) {
        throw new ImageProviderError("custom", check.reason);
      }
      return runOpenAiCompatibleImageRequest({
        provider: "custom",
        baseUrl: check.baseUrl,
        apiKey,
        model,
        request,
        fetchImpl,
        timeoutMs,
      });
    },
  };
}

export const IMAGE_PROVIDER_REGISTRY: Readonly<
  Record<ImageProviderId, ImageProviderFactory>
> = {
  google: createGoogleImageAdapter,
  xai: createXaiImageAdapter,
  openai: createOpenAiImageAdapter,
  fal: createFalImageAdapter,
  custom: createCustomImageAdapter,
};

export type ImageSecretLookup = (
  provider: ImageProviderId,
) => Promise<string | null> | string | null;

export type ResolveImageProviderOptions = {
  env?: Readonly<Record<string, string | undefined>>;
  lookupSecret?: ImageSecretLookup;
  fetchImpl?: ImageFetch;
  providerOverride?: ImageProviderId;
  modelOverride?: string;
  customBaseUrlOverride?: string;
  timeoutMs?: number;
};

function firstEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  keys: readonly string[] | undefined,
): string | null {
  if (!keys) return null;
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return null;
}

async function resolveKeyForProvider(
  provider: ImageProviderId,
  env: Readonly<Record<string, string | undefined>>,
  lookupSecret?: ImageSecretLookup,
): Promise<string | null> {
  if (lookupSecret) {
    const fromVault = (await lookupSecret(provider))?.trim();
    if (fromVault) return fromVault;
  }
  return firstEnvValue(env, PROVIDER_REGISTRY[provider].envVars.apiKey);
}

/**
 * Resolves the active image provider adapter for a turn:
 * 1. Explicit `providerOverride` or `SUPABOTS_IMAGE_PROVIDER` env override
 * 2. Otherwise auto-detect the first configured provider in priority order:
 *    `google` -> `xai` -> `openai` -> `fal` -> `custom`
 *
 * Returns `null` when no image provider is configured so callers can omit `generate_image`.
 */
export async function resolveImageProvider(
  options: ResolveImageProviderOptions = {},
): Promise<ImageProviderAdapter | null> {
  const env = options.env ?? process.env;
  const explicitRaw =
    options.providerOverride ??
    env.SUPABOTS_IMAGE_PROVIDER?.trim().toLowerCase();
  const modelOverride =
    options.modelOverride?.trim() ||
    env.SUPABOTS_IMAGE_MODEL?.trim() ||
    undefined;
  const customBaseUrl =
    options.customBaseUrlOverride?.trim() ||
    env.SUPABOTS_IMAGE_BASE_URL?.trim() ||
    undefined;

  const tryBuild = async (
    id: ImageProviderId,
  ): Promise<ImageProviderAdapter | null> => {
    if (id === "custom") {
      if (!customBaseUrl) return null;
      const check = validateCustomImageBaseUrl(customBaseUrl);
      if (!check.ok) {
        if (explicitRaw === "custom") {
          throw new ImageProviderError("custom", check.reason);
        }
        return null;
      }
      const apiKey =
        (await resolveKeyForProvider("custom", env, options.lookupSecret)) ??
        undefined;
      return IMAGE_PROVIDER_REGISTRY.custom({
        baseUrl: check.baseUrl,
        apiKey,
        model: modelOverride,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
      });
    }

    const apiKey = await resolveKeyForProvider(id, env, options.lookupSecret);
    if (!apiKey) return null;
    return IMAGE_PROVIDER_REGISTRY[id]({
      apiKey,
      model: modelOverride,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
  };

  if (explicitRaw) {
    if (!isImageProviderId(explicitRaw)) {
      return null;
    }
    return tryBuild(explicitRaw);
  }

  for (const id of IMAGE_PROVIDER_IDS) {
    const adapter = await tryBuild(id);
    if (adapter) return adapter;
  }
  return null;
}
