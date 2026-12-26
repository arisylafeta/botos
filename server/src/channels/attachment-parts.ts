import {
  attachmentUrl,
  classifyAttachment,
  MAX_EXTRACTED_CHARACTERS,
} from "@openbot/shared/attachments";

export type StoredAttachment = {
  mimeType: string;
  name: string;
  bytes: Buffer;
};

export type MissingAttachment = "fail" | "note";

/** Stored byte budget per run, charged per inlined part (not per distinct id). */
export const MAX_INLINED_BYTES_PER_RUN = 32 * 1024 * 1024;

export type InlineBudget = {
  remaining: number;
  limit: number;
};

export function newInlineBudget(
  remaining: number = MAX_INLINED_BYTES_PER_RUN,
): InlineBudget {
  return { remaining, limit: remaining };
}

const ATTACHMENT_URL_PREFIX = attachmentUrl("");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Extracts attachment id solely from `source.type === "url"` prefix; stored MIME decides modality. */
function attachmentIdFor(part: unknown): string | null {
  if (!isRecord(part) || !isRecord(part.source)) return null;
  const source = part.source;
  if (source.type !== "url" || typeof source.value !== "string") return null;
  if (!source.value.startsWith(ATTACHMENT_URL_PREFIX)) return null;
  return source.value.slice(ATTACHMENT_URL_PREFIX.length);
}

export function attachmentIdsIn(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const ids = new Set<string>();
  for (const part of content) {
    const id = attachmentIdFor(part);
    if (id !== null) ids.add(id);
  }
  return [...ids];
}

/** Truncates UTF-8 text at `MAX_EXTRACTED_CHARACTERS` without splitting a surrogate pair. */
function extractDocumentText(bytes: Buffer): string {
  const full = bytes.toString("utf8");
  if (full.length <= MAX_EXTRACTED_CHARACTERS) return full;
  const sliced = full.slice(0, MAX_EXTRACTED_CHARACTERS);
  const last = sliced.charCodeAt(sliced.length - 1);
  const splitAPair = last >= 0xd800 && last <= 0xdbff;
  const cut = splitAPair ? sliced.slice(0, -1) : sliced;
  return `${cut}\n\n[attachment truncated at ${cut.length} characters]`;
}

function displayName(part: Record<string, unknown>, id: string): string {
  const metadata = isRecord(part.metadata) ? part.metadata : undefined;
  return typeof metadata?.filename === "string" && metadata.filename.length > 0
    ? metadata.filename
    : id;
}

function namedForFailure(part: Record<string, unknown>, id: string): string {
  const name = displayName(part, id);
  return name === id ? `"${id}"` : `"${name}" (id "${id}")`;
}

function unavailableNote(part: Record<string, unknown>, id: string): unknown {
  return {
    type: "text",
    text: `[attachment "${displayName(part, id)}" is no longer available]`,
  };
}

function notIncludedNote(part: Record<string, unknown>, id: string): unknown {
  return {
    type: "text",
    text: `[attachment "${displayName(part, id)}" from an earlier message was not included in this turn]`,
  };
}

function tooMuchToInline(
  part: Record<string, unknown>,
  id: string,
  limit: number,
): never {
  throw new Error(
    `Attachment ${namedForFailure(part, id)} could not be included: this message's attachments come to more than the ${limit} bytes one turn may put in front of the model. Send fewer files, or ask about them across more than one message.`,
  );
}

function unreadableNote(
  part: Record<string, unknown>,
  id: string,
  mimeType: string,
): unknown {
  return {
    type: "text",
    text: `[attachment "${displayName(part, id)}" is a ${mimeType} file, which cannot be put in front of the model]`,
  };
}

async function resolvePart(
  part: Record<string, unknown>,
  id: string,
  load: (id: string) => Promise<StoredAttachment | null>,
  onMissing: MissingAttachment,
  budget: InlineBudget | undefined,
): Promise<unknown> {
  if (budget !== undefined && budget.remaining <= 0) {
    if (onMissing === "note") return notIncludedNote(part, id);
    tooMuchToInline(part, id, budget.limit);
  }

  const attachment = await load(id);
  if (!attachment) {
    if (onMissing === "note") return unavailableNote(part, id);
    throw new Error(
      `Attachment ${namedForFailure(part, id)} could not be loaded: it may have been deleted, or it may belong to another channel or to somebody whose files you cannot see.`,
    );
  }

  if (budget) {
    if (attachment.bytes.length > budget.remaining) {
      if (onMissing === "note") {
        budget.remaining = 0;
        return notIncludedNote(part, id);
      }
      tooMuchToInline(part, id, budget.limit);
    }
    budget.remaining = Math.max(0, budget.remaining - attachment.bytes.length);
  }

  const kind = classifyAttachment(attachment.mimeType);
  if (kind === "text") {
    const text = extractDocumentText(attachment.bytes);
    return {
      type: "text",
      text: `Attached file "${attachment.name}":\n\n${text}`,
    };
  }
  if (kind !== "image") return unreadableNote(part, id, attachment.mimeType);

  return {
    ...part,
    type: "image",
    source: {
      type: "data",
      value: attachment.bytes.toString("base64"),
      mimeType: attachment.mimeType,
    },
  };
}

/**
 * Resolves `/api/attachments/<id>` URL parts into inline image data or extracted text.
 * Returns `content` by identity when no part references an attachment.
 * Loads each distinct id once per message while charging `budget` per emitted part.
 */
export async function resolveAttachmentParts(
  content: unknown,
  load: (id: string) => Promise<StoredAttachment | null>,
  onMissing: MissingAttachment = "fail",
  budget?: InlineBudget,
): Promise<unknown> {
  if (!Array.isArray(content)) return content;

  const ids = content.map((part) => attachmentIdFor(part));
  if (ids.every((id) => id === null)) return content;

  const reads = new Map<string, Promise<StoredAttachment | null>>();
  const loadOnce = (id: string): Promise<StoredAttachment | null> => {
    const already = reads.get(id);
    if (already) return already;
    const reading = load(id);
    reads.set(id, reading);
    return reading;
  };

  const resolved: unknown[] = [];
  for (const [index, part] of content.entries()) {
    const id = ids[index];
    resolved.push(
      id === null
        ? part
        : await resolvePart(
            part as Record<string, unknown>,
            id,
            loadOnce,
            onMissing,
            budget,
          ),
    );
  }
  return resolved;
}
