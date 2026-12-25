export const MAX_BASE64_BYTES = 15 * 1024 * 1024; // 15 MiB
export const DEFAULT_MAX_ZIP_ENTRIES = 500;
export const DEFAULT_MAX_ZIP_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MiB

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const EOCD_MIN_LENGTH = 22;
const EOCD_MAX_COMMENT = 65535;

const utf8Decoder = new TextDecoder("utf-8");

export function extractBase64Bytes(input: string): Uint8Array | null {
  if (typeof input !== "string") {
    return null;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  let payload = trimmed;
  if (/^data:/i.test(trimmed)) {
    const markerMatch = /^data:[^,]*;base64,/i.exec(trimmed);
    if (!markerMatch) {
      return null;
    }
    payload = trimmed.slice(markerMatch[0].length);
  }

  const cleaned = payload.replace(/[\r\n\t ]+/g, "");
  if (!cleaned || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }

  // Standard base64 cannot have length % 4 === 1; pad 2 or 3 remainders safely.
  const remainder = cleaned.length % 4;
  if (remainder === 1) {
    return null;
  }
  const padded =
    remainder === 0 ? cleaned : cleaned + "=".repeat(4 - remainder);

  const paddingLength = padded.endsWith("==")
    ? 2
    : padded.endsWith("=")
      ? 1
      : 0;
  const decodedLength = (padded.length / 4) * 3 - paddingLength;
  if (decodedLength < 0 || decodedLength > MAX_BASE64_BYTES) {
    return null;
  }

  try {
    const binary = atob(padded);
    if (binary.length > MAX_BASE64_BYTES) {
      return null;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function inflateRawWithLimit(
  compressed: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      "DecompressionStream is unavailable in this runtime; cannot inflate ZIP entry",
    );
  }

  let stream: DecompressionStream;
  try {
    stream = new DecompressionStream("deflate-raw");
  } catch (err) {
    throw new Error(
      `Deflate decompression is unsupported in this runtime: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  // Copy into a standalone ArrayBuffer-backed Uint8Array for strict BufferSource typing.
  const payload = new Uint8Array(compressed.byteLength);
  payload.set(compressed);

  const writePromise = writer
    .write(payload)
    .then(() => writer.close())
    .catch(() => {
      // Errors during write are surfaced through the readable side or cancellation.
    });

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(
            `ZIP archive exceeds maximum uncompressed size of ${maxBytes} bytes`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
    await writePromise;
  }

  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.byteLength < EOCD_MIN_LENGTH) {
    return -1;
  }
  const minPos = Math.max(
    0,
    bytes.byteLength - EOCD_MIN_LENGTH - EOCD_MAX_COMMENT,
  );
  for (let pos = bytes.byteLength - EOCD_MIN_LENGTH; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      const commentLength = view.getUint16(pos + 20, true);
      if (pos + EOCD_MIN_LENGTH + commentLength === bytes.byteLength) {
        return pos;
      }
    }
  }
  return -1;
}

export async function readZipEntries(
  bytes: Uint8Array,
  options?: { maxEntries?: number; maxTotalBytes?: number },
): Promise<Map<string, Uint8Array>> {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_ZIP_TOTAL_BYTES;

  if (maxEntries <= 0 || maxTotalBytes <= 0) {
    throw new Error("ZIP limits must be positive numbers");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: end of central directory not found");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries > maxEntries) {
    throw new Error(
      `ZIP archive has ${totalEntries} entries, exceeding maximum of ${maxEntries}`,
    );
  }

  if (
    centralDirOffset > eocdOffset ||
    centralDirOffset + centralDirSize > eocdOffset
  ) {
    throw new Error("Invalid ZIP archive: central directory out of bounds");
  }

  const entries = new Map<string, Uint8Array>();
  let cursor = centralDirOffset;
  let totalDecodedBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > eocdOffset) {
      throw new Error(
        "Invalid ZIP archive: truncated central directory header",
      );
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error(
        "Invalid ZIP archive: malformed central directory entry signature",
      );
    }

    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nextCursor = nameStart + fileNameLength + extraLength + commentLength;
    if (nextCursor > eocdOffset) {
      throw new Error("Invalid ZIP archive: central directory entry overflow");
    }

    const fileName = utf8Decoder.decode(
      bytes.subarray(nameStart, nameStart + fileNameLength),
    );
    cursor = nextCursor;

    // Skip directory entries.
    if (fileName.endsWith("/")) {
      continue;
    }

    if (entries.size >= maxEntries) {
      throw new Error(`ZIP archive exceeds maximum of ${maxEntries} entries`);
    }

    // Reject obviously oversized entries before attempting decompression.
    if (
      uncompressedSize > maxTotalBytes ||
      totalDecodedBytes + uncompressedSize > maxTotalBytes
    ) {
      throw new Error(
        `ZIP archive exceeds maximum uncompressed size of ${maxTotalBytes} bytes`,
      );
    }

    if (localHeaderOffset + 30 > bytes.byteLength) {
      throw new Error("Invalid ZIP archive: local file header out of bounds");
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_SIGNATURE) {
      throw new Error(
        "Invalid ZIP archive: malformed local file header signature",
      );
    }

    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const dataStart =
      localHeaderOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > bytes.byteLength || dataStart > dataEnd) {
      throw new Error("Invalid ZIP archive: compressed data out of bounds");
    }

    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    const remainingBudget = maxTotalBytes - totalDecodedBytes;
    let decoded: Uint8Array;

    if (compressionMethod === 0) {
      if (compressedSlice.byteLength > remainingBudget) {
        throw new Error(
          `ZIP archive exceeds maximum uncompressed size of ${maxTotalBytes} bytes`,
        );
      }
      decoded = new Uint8Array(compressedSlice.byteLength);
      decoded.set(compressedSlice);
    } else if (compressionMethod === 8) {
      decoded = await inflateRawWithLimit(compressedSlice, remainingBudget);
    } else {
      throw new Error(
        `Unsupported ZIP compression method: ${compressionMethod}`,
      );
    }

    totalDecodedBytes += decoded.byteLength;
    if (totalDecodedBytes > maxTotalBytes) {
      throw new Error(
        `ZIP archive exceeds maximum uncompressed size of ${maxTotalBytes} bytes`,
      );
    }

    entries.set(fileName, decoded);
  }

  return entries;
}

export function decodeXmlText(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}
