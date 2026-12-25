import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

export type ZipEntries = Record<string, Uint8Array>;
export type ZipOptions = {
  mtime?: Date;
  level?: number;
};

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const UTF8_FLAG = 0x0800;

function dosTimestamp(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, date: dosDate };
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/**
 * Deterministic, in-memory PKWARE ZIP writer built on `node:zlib`.
 * Keeps signing material (such as `key.pem`) strictly in memory and never touches disk.
 */
export function zipSync(
  entries: ZipEntries,
  options: ZipOptions = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const { time, date } = dosTimestamp(options.mtime ?? new Date(1980, 0, 1));
  const level = options.level ?? 6;

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;
  let entryCount = 0;

  for (const [name, raw] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name);
    const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const checksum = crc32(data) >>> 0;

    let method = 0;
    let payload = data;
    if (level > 0 && data.byteLength > 0) {
      const deflated = deflateRawSync(data, { level });
      if (deflated.byteLength < data.byteLength) {
        method = 8;
        payload = new Uint8Array(
          deflated.buffer,
          deflated.byteOffset,
          deflated.byteLength,
        );
      }
    }

    const localHeader = new Uint8Array(30);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, 20, true); // version needed (2.0)
    lv.setUint16(6, UTF8_FLAG, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true); // extra length

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = new Uint8Array(46);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, UTF8_FLAG, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk number start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, localOffset, true);

    centralParts.push(centralHeader, nameBytes);
    localOffset +=
      localHeader.byteLength + nameBytes.byteLength + payload.byteLength;
    entryCount += 1;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.byteLength;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entryCount, true);
  ev.setUint16(10, entryCount, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, localOffset, true);
  ev.setUint16(20, 0, true);

  return concatBytes([...localParts, ...centralParts, eocd]);
}

/** In-memory PKWARE ZIP reader built on `node:zlib`, verifying CRC-32 on every entry. */
export function unzipSync(archive: Uint8Array): ZipEntries {
  const bytes =
    archive instanceof Uint8Array ? archive : new Uint8Array(archive);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory record (up to 65,535-byte comment).
  const minOffset = Math.max(0, bytes.byteLength - 22 - 0xffff);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: missing end of central directory.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);
  if (centralOffset > eocdOffset) {
    throw new Error("Invalid ZIP archive: central directory out of bounds.");
  }
  const decoder = new TextDecoder("utf-8");
  const out: ZipEntries = {};

  let cursor = centralOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (
      cursor + 46 > bytes.byteLength ||
      view.getUint32(cursor, true) !== SIG_CENTRAL
    ) {
      throw new Error("Invalid ZIP archive: corrupt central directory header.");
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > bytes.byteLength) {
      throw new Error(
        "Invalid ZIP archive: truncated central directory entry.",
      );
    }
    const name = decoder.decode(
      bytes.subarray(cursor + 46, cursor + 46 + nameLen),
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== SIG_LOCAL
    ) {
      throw new Error(`Invalid ZIP archive: corrupt local header for ${name}.`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataStart > bytes.byteLength || dataEnd > bytes.byteLength) {
      throw new Error(`Invalid ZIP archive: truncated entry ${name}.`);
    }
    const compressed = bytes.subarray(dataStart, dataEnd);
    let extracted: Uint8Array;
    if (method === 0) {
      extracted = compressed.slice();
    } else if (method === 8) {
      const inflated = inflateRawSync(compressed);
      extracted = new Uint8Array(
        inflated.buffer,
        inflated.byteOffset,
        inflated.byteLength,
      );
    } else {
      throw new Error(
        `Unsupported ZIP compression method ${method} for ${name}.`,
      );
    }
    if (extracted.byteLength !== uncompressedSize) {
      throw new Error(`ZIP uncompressed size mismatch for ${name}.`);
    }
    if (crc32(extracted) >>> 0 !== expectedCrc) {
      throw new Error(`ZIP CRC-32 mismatch for ${name}.`);
    }
    out[name] = extracted;
  }

  return out;
}
