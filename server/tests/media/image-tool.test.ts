import { describe, expect, test } from "bun:test";
import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import type { StoredAttachment } from "../../src/channels/attachment-parts";
import { saveGeneratedAttachment } from "../../src/channels/attachments";
import type { Database } from "../../src/db/client";
import type { ImageProviderAdapter } from "../../src/media/image-provider";
import {
  createGenerateImageTool,
  GENERATE_IMAGE_TOOL,
  MAX_TOTAL_REFERENCE_BYTES,
} from "../../src/media/image-tool";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
  0x50, 0x38, 0x20,
]);

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_MISSING = "99999999-9999-4999-8999-999999999999";

function createStubProvider(
  generateFn: ImageProviderAdapter["generate"],
): ImageProviderAdapter {
  return {
    id: "google",
    model: "gemini-2.5-flash-image",
    generate: generateFn,
  };
}

describe("generate_image tool", () => {
  test("enforces synchronous pre-await parallel fan-out cap (default 4)", async () => {
    let providerCalls = 0;
    let saveCalls = 0;

    const tool = createGenerateImageTool({
      provider: createStubProvider(async (req) => {
        providerCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          bytes: VALID_PNG,
          mimeType: "image/png",
          provider: "google",
          model: "gemini-2.5-flash-image",
          revisedPrompt: req.prompt,
        };
      }),
      loadReferenceAttachment: async () => null,
      saveAttachment: async ({ filename, bytes }) => {
        saveCalls += 1;
        return {
          id: `00000000-0000-4000-8000-00000000000${saveCalls}`,
          url: `/api/attachments/00000000-0000-4000-8000-00000000000${saveCalls}`,
          name: filename,
          mimeType: "image/png",
          sizeBytes: bytes.byteLength,
        };
      },
    });

    expect(tool.name).toBe(GENERATE_IMAGE_TOOL);

    // Launch 6 parallel calls simultaneously in the same microtask tick.
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        tool.execute({ prompt: `Concept sketch ${i + 1}` }),
      ),
    );
    const parsed = results.map(
      (r) => JSON.parse(r) as { ok: boolean; error?: string },
    );

    expect(providerCalls).toBe(4);
    expect(saveCalls).toBe(4);
    expect(parsed.filter((p) => p.ok)).toHaveLength(4);
    expect(parsed.filter((p) => !p.ok)).toHaveLength(2);
    expect(parsed[4]?.error).toMatch(/maximum 4 images per turn/i);
    expect(parsed[5]?.error).toMatch(/maximum 4 images per turn/i);
  });

  test("validates reference image isolation, MIME type, count, and 20 MiB total budget", async () => {
    const attachmentsById = new Map<string, StoredAttachment>([
      [
        UUID_1,
        {
          name: "sketch.png",
          mimeType: "image/png",
          bytes: VALID_PNG,
        },
      ],
      [
        UUID_2,
        {
          name: "notes.txt",
          mimeType: "text/plain",
          bytes: new TextEncoder().encode("not an image"),
        },
      ],
    ]);

    let receivedRefs = 0;
    const makeTool = () =>
      createGenerateImageTool({
        provider: createStubProvider(async (req) => {
          receivedRefs = req.referenceImages?.length ?? 0;
          return {
            bytes: VALID_PNG,
            mimeType: "image/png",
            provider: "google",
            model: "gemini-2.5-flash-image",
          };
        }),
        loadReferenceAttachment: async (id) => attachmentsById.get(id) ?? null,
        saveAttachment: async ({ filename, bytes }) => ({
          id: UUID_1,
          url: `/api/attachments/${UUID_1}`,
          name: filename,
          mimeType: "image/png",
          sizeBytes: bytes.byteLength,
        }),
      });

    // Missing / foreign attachment fails closed without invoking provider.
    const missingRes = JSON.parse(
      await makeTool().execute({
        prompt: "Edit this",
        referenceImages: [UUID_MISSING],
      }),
    ) as { ok: boolean; error?: string };
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toMatch(/not found or is not accessible/i);
    expect(receivedRefs).toBe(0);

    // Non-image MIME is rejected.
    const nonImageRes = JSON.parse(
      await makeTool().execute({
        prompt: "Edit text file",
        referenceImages: [UUID_2],
      }),
    ) as { ok: boolean; error?: string };
    expect(nonImageRes.ok).toBe(false);
    expect(nonImageRes.error).toMatch(/not an image/i);
    expect(receivedRefs).toBe(0);

    // Non-UUID reference rejected by schema.
    const badIdRes = JSON.parse(
      await makeTool().execute({
        prompt: "Edit URL",
        referenceImages: ["https://evil.example/a.png"],
      }),
    ) as { ok: boolean; error?: string };
    expect(badIdRes.ok).toBe(false);

    // Oversized total reference payload (> 20 MiB) rejected.
    const hugeTool = createGenerateImageTool({
      provider: createStubProvider(async () => {
        throw new Error("should not call provider");
      }),
      loadReferenceAttachment: async () => ({
        name: "huge.png",
        mimeType: "image/png",
        bytes: new Uint8Array(Math.floor(MAX_TOTAL_REFERENCE_BYTES / 2) + 1024),
      }),
      saveAttachment: async () => {
        throw new Error("should not save");
      },
    });
    const hugeRes = JSON.parse(
      await hugeTool.execute({
        prompt: "Combine huge images",
        referenceImages: [UUID_1, UUID_2],
      }),
    ) as { ok: boolean; error?: string };
    expect(hugeRes.ok).toBe(false);
    expect(hugeRes.error).toMatch(/20 MiB/i);

    // Valid reference UUID succeeds and passes bytes to provider.
    const okRes = JSON.parse(
      await makeTool().execute({
        prompt: "Refine lines",
        referenceImages: [UUID_1],
      }),
    ) as { ok: boolean };
    expect(okRes.ok).toBe(true);
    expect(receivedRefs).toBe(1);
  });

  test("sniffs generated image bytes (PNG/JPEG/WebP only) and returns compact JSON with zero base64", async () => {
    const svgBytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const svgTool = createGenerateImageTool({
      provider: createStubProvider(async () => ({
        bytes: svgBytes,
        mimeType: "image/png", // lied MIME claim
        provider: "google",
        model: "gemini-2.5-flash-image",
      })),
      loadReferenceAttachment: async () => null,
      saveAttachment: async () => {
        throw new Error("SVG must never be saved");
      },
    });
    const svgOut = JSON.parse(await svgTool.execute({ prompt: "Draw icon" }));
    expect(svgOut.ok).toBe(false);
    expect(svgOut.error).toMatch(/not supported/i);

    // JPEG & WebP accepted with matching extensions and zero base64 in output.
    for (const [bytes, expectedMime, expectedExt] of [
      [VALID_JPEG, "image/jpeg", ".jpg"],
      [VALID_WEBP, "image/webp", ".webp"],
    ] as const) {
      let savedName = "";
      const tool = createGenerateImageTool({
        provider: createStubProvider(async () => ({
          bytes,
          mimeType: "application/octet-stream",
          provider: "xai",
          model: "grok-imagine-image-2.0",
        })),
        loadReferenceAttachment: async () => null,
        saveAttachment: async ({ filename, bytes: savedBytes }) => {
          savedName = filename;
          return {
            id: UUID_1,
            url: `/api/attachments/${UUID_1}`,
            name: filename,
            mimeType: expectedMime,
            sizeBytes: savedBytes.byteLength,
          };
        },
      });
      const rawOutput = await tool.execute({
        prompt: "Hero banner",
        title: "Autumn Hero!",
      });
      expect(rawOutput).not.toContain("data:image");
      expect(rawOutput).not.toContain(Buffer.from(bytes).toString("base64"));
      const parsed = JSON.parse(rawOutput) as Record<string, unknown>;
      expect(savedName).toBe(`autumn-hero${expectedExt}`);
      expect(parsed).toEqual({
        ok: true,
        attachmentId: UUID_1,
        url: `/api/attachments/${UUID_1}`,
        filename: `autumn-hero${expectedExt}`,
        mimeType: expectedMime,
        sizeBytes: bytes.byteLength,
        title: "Autumn Hero!",
        provider: "xai",
        model: "grok-imagine-image-2.0",
      });
    }
  });
});

describe("saveGeneratedAttachment safety guards", () => {
  const emptySelectDb = {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: async () => [],
            }),
          }),
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    }),
  } as unknown as Database;

  test("rejects empty, oversized, and non-PNG/JPEG/WebP bytes before touching DB", async () => {
    await expect(
      saveGeneratedAttachment(emptySelectDb, {
        actorId: "user-1",
        threadId: "thread-1",
        filename: "empty.png",
        bytes: new Uint8Array(0),
      }),
    ).rejects.toThrow(/empty/i);

    await expect(
      saveGeneratedAttachment(emptySelectDb, {
        actorId: "user-1",
        threadId: "thread-1",
        filename: "huge.png",
        bytes: new Uint8Array(MAX_IMAGE_BYTES + 1),
      }),
    ).rejects.toThrow(/image limit/i);

    // GIF magic bytes are disallowed for generated attachments (strict PNG/JPEG/WebP).
    await expect(
      saveGeneratedAttachment(emptySelectDb, {
        actorId: "user-1",
        threadId: "thread-1",
        filename: "anim.gif",
        bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
      }),
    ).rejects.toThrow(/Only PNG, JPEG, and WebP/i);
  });

  test("fails closed when actor has no live member channel for the thread", async () => {
    await expect(
      saveGeneratedAttachment(emptySelectDb, {
        actorId: "user-1",
        threadId: "unmapped-thread",
        filename: "out.png",
        bytes: VALID_PNG,
      }),
    ).rejects.toThrow(/live channel/i);
  });
});
