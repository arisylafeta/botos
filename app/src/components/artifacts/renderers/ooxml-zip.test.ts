import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import {
  decodeXmlText,
  extractBase64Bytes,
  MAX_BASE64_BYTES,
  readZipEntries,
} from "./ooxml-zip";

interface TestZipEntry {
  name: string;
  content: Uint8Array;
  method?: 0 | 8 | 99;
  spoofUncompressedSize?: number;
}

function buildTestZip(entries: TestZipEntry[], comment = ""): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const method = entry.method ?? 0;
    const compressed =
      method === 8
        ? new Uint8Array(deflateRawSync(entry.content))
        : entry.content;
    const declaredUncompressed =
      entry.spoofUncompressedSize ?? entry.content.byteLength;

    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, declaredUncompressed, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, compressed);

    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, declaredUncompressed, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, localOffset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    localOffset += localHeader.byteLength + compressed.byteLength;
  }

  const centralDirSize = centralParts.reduce(
    (sum, part) => sum + part.byteLength,
    0,
  );
  const commentBytes = encoder.encode(comment);
  const eocd = new Uint8Array(22 + commentBytes.byteLength);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralDirSize, true);
  ev.setUint32(16, localOffset, true);
  ev.setUint16(20, commentBytes.byteLength, true);
  eocd.set(commentBytes, 22);

  const allParts = [...localParts, ...centralParts, eocd];
  const totalLen = allParts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of allParts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

describe("extractBase64Bytes", () => {
  test("extracts bytes from data URLs and raw base64", () => {
    const raw = extractBase64Bytes("SGVsbG8sIFdvcmxkIQ==");
    expect(raw).not.toBeNull();
    expect(decodeXmlText(raw!)).toBe("Hello, World!");

    const dataUrl = extractBase64Bytes(
      "data:application/pdf;base64, SGVsbG8s\nIFdvcmxkIQ==",
    );
    expect(dataUrl).not.toBeNull();
    expect(decodeXmlText(dataUrl!)).toBe("Hello, World!");

    // Unpadded base64
    const unpadded = extractBase64Bytes("SGVsbG8");
    expect(unpadded).not.toBeNull();
    expect(decodeXmlText(unpadded!)).toBe("Hello");
  });

  test("returns null for empty, non-base64 data URLs, and invalid strings", () => {
    expect(extractBase64Bytes("")).toBeNull();
    expect(extractBase64Bytes("   ")).toBeNull();
    expect(extractBase64Bytes("data:text/plain,hello")).toBeNull();
    expect(extractBase64Bytes("not valid base64!!!")).toBeNull();
    expect(extractBase64Bytes("a")).toBeNull();
  });

  test("enforces the 15 MiB safety cap", () => {
    // 4 chars of base64 decode to 3 bytes; construct a string exceeding MAX_BASE64_BYTES.
    const overLimitChars = Math.ceil(((MAX_BASE64_BYTES + 3) / 3) * 4);
    const hugeBase64 = "A".repeat(overLimitChars);
    expect(extractBase64Bytes(hugeBase64)).toBeNull();
  });
});

describe("readZipEntries", () => {
  const encoder = new TextEncoder();

  test("reads stored (method 0) and deflated (method 8) entries and skips directories", async () => {
    const zip = buildTestZip(
      [
        { name: "word/", content: new Uint8Array(0), method: 0 },
        {
          name: "word/document.xml",
          content: encoder.encode("<w:document>Hello — 世界</w:document>"),
          method: 8,
        },
        {
          name: "[Content_Types].xml",
          content: encoder.encode("<Types/>"),
          method: 0,
        },
      ],
      "Archive comment",
    );

    const entries = await readZipEntries(zip);
    expect(entries.size).toBe(2);
    expect(entries.has("word/")).toBe(false);
    expect(decodeXmlText(entries.get("word/document.xml")!)).toBe(
      "<w:document>Hello — 世界</w:document>",
    );
    expect(decodeXmlText(entries.get("[Content_Types].xml")!)).toBe("<Types/>");
  });

  test("enforces maxEntries cap", async () => {
    const zip = buildTestZip([
      { name: "a.xml", content: encoder.encode("<a/>") },
      { name: "b.xml", content: encoder.encode("<b/>") },
      { name: "c.xml", content: encoder.encode("<c/>") },
    ]);

    await expect(readZipEntries(zip, { maxEntries: 2 })).rejects.toThrow(
      /exceeding maximum of 2/i,
    );
  });

  test("enforces maxTotalBytes cap for both declared and spoofed deflate ZIP bombs", async () => {
    const payload = new Uint8Array(4096).fill(0x41); // highly compressible 'A's
    const normalZip = buildTestZip([
      { name: "big.xml", content: payload, method: 8 },
    ]);
    await expect(
      readZipEntries(normalZip, { maxTotalBytes: 1024 }),
    ).rejects.toThrow(/maximum uncompressed size/i);

    // Spoofed header claims only 10 bytes uncompressed, but deflate expands to 4096 bytes.
    const spoofedBomb = buildTestZip([
      {
        name: "bomb.xml",
        content: payload,
        method: 8,
        spoofUncompressedSize: 10,
      },
    ]);
    await expect(
      readZipEntries(spoofedBomb, { maxTotalBytes: 1024 }),
    ).rejects.toThrow(/maximum uncompressed size/i);
  });

  test("rejects invalid ZIP bytes and unsupported compression methods", async () => {
    await expect(
      readZipEntries(encoder.encode("not a zip file")),
    ).rejects.toThrow(/Invalid ZIP archive/i);

    const unsupportedZip = buildTestZip([
      { name: "x.xml", content: encoder.encode("<x/>"), method: 99 },
    ]);
    await expect(readZipEntries(unsupportedZip)).rejects.toThrow(
      /Unsupported ZIP compression method/i,
    );
  });
});
