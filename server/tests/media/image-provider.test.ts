import { describe, expect, test } from "bun:test";
import {
  createCustomImageAdapter,
  createFalImageAdapter,
  createGoogleImageAdapter,
  createOpenAiImageAdapter,
  createXaiImageAdapter,
  IMAGE_PROVIDER_REGISTRY,
  ImageProviderError,
  isAllowedFalMediaUrl,
  resolveImageProvider,
  validateCustomImageBaseUrl,
} from "../../src/media/image-provider";

// Valid 1x1 PNG bytes (magic header + minimal payload).
const SAMPLE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02,
  0x00, 0x00, 0x00,
]);
const SAMPLE_PNG_B64 = Buffer.from(SAMPLE_PNG_BYTES).toString("base64");
const SAMPLE_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Google Gemini image adapter", () => {
  test("sends API key strictly via x-goog-api-key header (never ?key= in URL) and generates image", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};

    const adapter = createGoogleImageAdapter({
      apiKey: "goog-secret-key",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: SAMPLE_PNG_B64,
                    },
                  },
                ],
              },
            },
          ],
        });
      },
    });

    const result = await adapter.generate({
      prompt: "A minimalist ceramic teapot",
      aspectRatio: "16:9",
      resolution: "2K",
    });

    expect(seenUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
    );
    expect(seenUrl).not.toContain("key=");
    expect(seenUrl).not.toContain("goog-secret-key");
    expect(seenHeaders["x-goog-api-key"]).toBe("goog-secret-key");
    expect(seenBody.generationConfig).toEqual({
      responseModalities: ["IMAGE"],
      imageConfig: { aspectRatio: "16:9", imageSize: "2K" },
    });
    expect(result.provider).toBe("google");
    expect(result.model).toBe("gemini-2.5-flash-image");
    expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
  });

  test("supports multi-reference editing via inlineData parts", async () => {
    let seenBody: {
      contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
    } = {};

    const adapter = createGoogleImageAdapter({
      apiKey: "goog-secret-key",
      model: "gemini-3.1-flash-image",
      fetchImpl: async (_input, init) => {
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: SAMPLE_PNG_B64,
                    },
                  },
                ],
              },
            },
          ],
        });
      },
    });

    const result = await adapter.generate({
      prompt: "Combine both scenes in watercolor",
      referenceImages: [
        { bytes: SAMPLE_PNG_BYTES, mimeType: "image/png", name: "a.png" },
        { bytes: SAMPLE_JPEG_BYTES, mimeType: "image/jpeg", name: "b.jpg" },
      ],
    });

    const parts = seenBody.contents?.[0]?.parts ?? [];
    expect(parts).toHaveLength(3);
    expect(parts[0]).toEqual({
      inlineData: { mimeType: "image/png", data: SAMPLE_PNG_B64 },
    });
    expect(parts[1]).toEqual({
      inlineData: {
        mimeType: "image/jpeg",
        data: Buffer.from(SAMPLE_JPEG_BYTES).toString("base64"),
      },
    });
    expect(parts[2]).toEqual({ text: "Combine both scenes in watercolor" });
    expect(result.model).toBe("gemini-3.1-flash-image");
  });
});

describe("xAI Grok Imagine image adapter", () => {
  test("calls /v1/images/generations requesting b64_json", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    let seenAuth = "";

    const adapter = createXaiImageAdapter({
      apiKey: "xai-key",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenAuth =
          ((init?.headers ?? {}) as Record<string, string>).Authorization ?? "";
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ data: [{ b64_json: SAMPLE_PNG_B64 }] });
      },
    });

    const result = await adapter.generate({
      prompt: "A futuristic train station",
      aspectRatio: "4:3",
    });

    expect(seenUrl).toBe("https://api.x.ai/v1/images/generations");
    expect(seenAuth).toBe("Bearer xai-key");
    expect(seenBody).toEqual({
      model: "grok-imagine-image-2.0",
      prompt: "A futuristic train station",
      response_format: "b64_json",
      aspect_ratio: "4:3",
    });
    expect(result.provider).toBe("xai");
    expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
  });

  test("uses JSON /v1/images/edits with base64 data URIs in image_urls", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};

    const adapter = createXaiImageAdapter({
      apiKey: "xai-key",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ data: [{ b64_json: SAMPLE_PNG_B64 }] });
      },
    });

    await adapter.generate({
      prompt: "Make the sky sunset orange",
      referenceImages: [
        { bytes: SAMPLE_PNG_BYTES, mimeType: "image/png" },
        { bytes: SAMPLE_JPEG_BYTES, mimeType: "image/jpeg" },
      ],
    });

    expect(seenUrl).toBe("https://api.x.ai/v1/images/edits");
    expect(seenBody.response_format).toBe("b64_json");
    expect(seenBody.image_urls).toEqual([
      `data:image/png;base64,${SAMPLE_PNG_B64}`,
      `data:image/jpeg;base64,${Buffer.from(SAMPLE_JPEG_BYTES).toString("base64")}`,
    ]);
  });

  test("rejects URL-only responses", async () => {
    const adapter = createXaiImageAdapter({
      apiKey: "xai-key",
      fetchImpl: async () =>
        jsonResponse({ data: [{ url: "https://evil.example/img.png" }] }),
    });

    await expect(adapter.generate({ prompt: "test" })).rejects.toThrow(
      /b64_json/i,
    );
  });
});

describe("OpenAI gpt-image-1 adapter", () => {
  test("calls /v1/images/generations with b64_json and maps aspect ratio to size", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};

    const adapter = createOpenAiImageAdapter({
      apiKey: "sk-test",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({ data: [{ b64_json: SAMPLE_PNG_B64 }] });
      },
    });

    const result = await adapter.generate({
      prompt: "An isometric city block",
      aspectRatio: "16:9",
      resolution: "2K",
    });

    expect(seenUrl).toBe("https://api.openai.com/v1/images/generations");
    expect(seenBody).toEqual({
      model: "gpt-image-1",
      prompt: "An isometric city block",
      response_format: "b64_json",
      size: "1536x1024",
      quality: "high",
    });
    expect(result.provider).toBe("openai");
    expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
  });

  test("uses multipart FormData on /v1/images/edits for reference images", async () => {
    let seenUrl = "";
    let seenForm: FormData | null = null;

    const adapter = createOpenAiImageAdapter({
      apiKey: "sk-test",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenForm = init?.body instanceof FormData ? init.body : null;
        return jsonResponse({ data: [{ b64_json: SAMPLE_PNG_B64 }] });
      },
    });

    await adapter.generate({
      prompt: "Add morning mist",
      referenceImages: [
        { bytes: SAMPLE_PNG_BYTES, mimeType: "image/png", name: "scene.png" },
        { bytes: SAMPLE_JPEG_BYTES, mimeType: "image/jpeg", name: "style.jpg" },
      ],
    });

    expect(seenUrl).toBe("https://api.openai.com/v1/images/edits");
    expect(seenForm).not.toBeNull();
    expect(seenForm?.get("model")).toBe("gpt-image-1");
    expect(seenForm?.get("response_format")).toBe("b64_json");
    expect(seenForm?.getAll("image[]")).toHaveLength(2);
  });

  test("rejects URL-only responses", async () => {
    const adapter = createOpenAiImageAdapter({
      apiKey: "sk-test",
      fetchImpl: async () =>
        jsonResponse({ data: [{ url: "https://oai.example/file.png" }] }),
    });

    await expect(adapter.generate({ prompt: "test" })).rejects.toThrow(
      /b64_json/i,
    );
  });
});

describe("Fal.ai Flux / Kontext adapter", () => {
  test("uses flux-pro/v1.1 with Authorization: Key and sync_mode: true inline data URI", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody: Record<string, unknown> = {};

    const adapter = createFalImageAdapter({
      apiKey: "fal-secret",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenAuth =
          ((init?.headers ?? {}) as Record<string, string>).Authorization ?? "";
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          images: [{ url: `data:image/png;base64,${SAMPLE_PNG_B64}` }],
        });
      },
    });

    const result = await adapter.generate({
      prompt: "Brutalist library interior",
      aspectRatio: "3:4",
    });

    expect(seenUrl).toBe("https://fal.run/fal-ai/flux-pro/v1.1");
    expect(seenAuth).toBe("Key fal-secret");
    expect(seenBody.sync_mode).toBe(true);
    expect(seenBody.aspect_ratio).toBe("3:4");
    expect(result.model).toBe("fal-ai/flux-pro/v1.1");
    expect(result.bytes).toEqual(SAMPLE_PNG_BYTES);
  });

  test("switches to flux-kontext/pro when referenceImages are provided", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};

    const adapter = createFalImageAdapter({
      apiKey: "fal-secret",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          images: [{ url: `data:image/png;base64,${SAMPLE_PNG_B64}` }],
        });
      },
    });

    const result = await adapter.generate({
      prompt: "Change lighting to golden hour",
      referenceImages: [{ bytes: SAMPLE_PNG_BYTES, mimeType: "image/png" }],
    });

    expect(seenUrl).toBe("https://fal.run/fal-ai/flux-kontext/pro");
    expect(seenBody.image_url).toBe(`data:image/png;base64,${SAMPLE_PNG_B64}`);
    expect(result.model).toBe("fal-ai/flux-kontext/pro");
  });

  test("rejects non-data URLs outside *.fal.media / *.fal.ai", async () => {
    expect(isAllowedFalMediaUrl("https://v3.fal.media/files/img.png")).toBe(
      true,
    );
    expect(isAllowedFalMediaUrl("https://cdn.fal.ai/out.png")).toBe(true);
    expect(isAllowedFalMediaUrl("http://v3.fal.media/files/img.png")).toBe(
      false,
    );
    expect(isAllowedFalMediaUrl("https://evil-fal.media/x.png")).toBe(false);
    expect(isAllowedFalMediaUrl("https://169.254.169.254/latest")).toBe(false);

    let fetchCount = 0;
    const adapter = createFalImageAdapter({
      apiKey: "fal-secret",
      fetchImpl: async () => {
        fetchCount += 1;
        return jsonResponse({
          images: [{ url: "https://evil.example/ssrf.png" }],
        });
      },
    });

    await expect(adapter.generate({ prompt: "test" })).rejects.toThrow(
      /fal\.media/i,
    );
    expect(fetchCount).toBe(1);
  });
});

describe("Custom OpenAI-compatible image adapter", () => {
  test("works with optional API key and enforces b64_json only", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};

    const adapter = createCustomImageAdapter({
      baseUrl: "http://localhost:8188",
      model: "flux-local",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        return jsonResponse({ data: [{ b64_json: SAMPLE_PNG_B64 }] });
      },
    });

    const result = await adapter.generate({ prompt: "Local render" });
    expect(seenUrl).toBe("http://localhost:8188/v1/images/generations");
    expect(seenHeaders.Authorization).toBeUndefined();
    expect(result.provider).toBe("custom");
    expect(result.model).toBe("flux-local");
  });

  test("blocks cloud metadata hostnames via isNeverAllowedHostname", async () => {
    const blockedHosts = [
      "http://169.254.169.254/v1",
      "http://metadata.google.internal/v1",
      "http://metadata.goog./v1",
      "http://169.254.170.2/v1",
      "http://[::ffff:169.254.169.254]/v1",
    ];
    for (const url of blockedHosts) {
      expect(validateCustomImageBaseUrl(url).ok).toBe(false);
      let called = false;
      const adapter = createCustomImageAdapter({
        baseUrl: url,
        fetchImpl: async () => {
          called = true;
          return jsonResponse({ data: [{ b64_json: SAMPLE_PNG_B64 }] });
        },
      });
      await expect(adapter.generate({ prompt: "ssrf" })).rejects.toThrow(
        /blocked cloud metadata/i,
      );
      expect(called).toBe(false);
    }
  });

  test("rejects URL-only responses on custom endpoints", async () => {
    const adapter = createCustomImageAdapter({
      baseUrl: "https://images.example.com/v1",
      apiKey: "custom-key",
      fetchImpl: async () =>
        jsonResponse({ data: [{ url: "https://images.example.com/1.png" }] }),
    });

    await expect(adapter.generate({ prompt: "test" })).rejects.toThrow(
      /b64_json/i,
    );
  });
});

describe("Provider resolution & error/timeout handling", () => {
  test("registry exposes all 5 image adapters", () => {
    expect(Object.keys(IMAGE_PROVIDER_REGISTRY).sort()).toEqual([
      "custom",
      "fal",
      "google",
      "openai",
      "xai",
    ]);
  });

  test("auto-detects in order google -> xai -> openai -> fal -> custom", async () => {
    const allEnv = {
      GEMINI_API_KEY: "g",
      XAI_API_KEY: "x",
      OPENAI_API_KEY: "o",
      FAL_KEY: "f",
      SUPABOTS_IMAGE_BASE_URL: "http://localhost:8188",
    };
    expect((await resolveImageProvider({ env: allEnv }))?.id).toBe("google");
    expect(
      (await resolveImageProvider({ env: { ...allEnv, GEMINI_API_KEY: "" } }))
        ?.id,
    ).toBe("xai");
    expect(
      (
        await resolveImageProvider({
          env: { ...allEnv, GEMINI_API_KEY: "", XAI_API_KEY: "" },
        })
      )?.id,
    ).toBe("openai");
    expect(
      (
        await resolveImageProvider({
          env: {
            ...allEnv,
            GEMINI_API_KEY: "",
            XAI_API_KEY: "",
            OPENAI_API_KEY: "",
          },
        })
      )?.id,
    ).toBe("fal");
    expect(
      (
        await resolveImageProvider({
          env: { SUPABOTS_IMAGE_BASE_URL: "http://localhost:8188" },
        })
      )?.id,
    ).toBe("custom");
    expect(await resolveImageProvider({ env: {} })).toBeNull();
  });

  test("honors explicit SUPABOTS_IMAGE_PROVIDER override and Vault lookupSecret", async () => {
    const adapter = await resolveImageProvider({
      env: {
        GEMINI_API_KEY: "g",
        SUPABOTS_IMAGE_PROVIDER: "fal",
        SUPABOTS_IMAGE_MODEL: "fal-ai/flux-2/pro",
      },
      lookupSecret: async (provider) =>
        provider === "fal" ? "vault-fal-key" : null,
    });
    expect(adapter?.id).toBe("fal");
    expect(adapter?.model).toBe("fal-ai/flux-2/pro");
  });

  test("surfaces timeout/abort and HTTP errors cleanly as ImageProviderError", async () => {
    const abortingAdapter = createOpenAiImageAdapter({
      apiKey: "sk-test",
      timeoutMs: 20,
      fetchImpl: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Timed out", "TimeoutError"));
          });
        }),
    });

    await expect(
      abortingAdapter.generate({ prompt: "slow" }),
    ).rejects.toBeInstanceOf(ImageProviderError);

    const httpErrAdapter = createGoogleImageAdapter({
      apiKey: "goog-key",
      fetchImpl: async () =>
        jsonResponse({ error: { message: "Quota exceeded" } }, 429),
    });

    await expect(httpErrAdapter.generate({ prompt: "rate" })).rejects.toThrow(
      /HTTP 429: Quota exceeded/,
    );
  });
});
