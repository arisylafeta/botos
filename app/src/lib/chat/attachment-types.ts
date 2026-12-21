import { useCallback, useRef, useState } from "react";

export type AttachmentModality = "image" | "audio" | "video" | "document";

export type AttachmentSource =
  | { type: "url"; value: string; mimeType?: string }
  | { type: "data"; value: string; mimeType?: string };

export type Attachment = {
  id: string;
  type: AttachmentModality;
  source: AttachmentSource;
  filename?: string;
  size?: number;
  status: "uploading" | "ready" | "error";
  metadata?: Record<string, unknown>;
};

export type AttachmentUploadResult = {
  type: "url" | "data";
  value: string;
  mimeType?: string;
  filename?: string;
  size?: number;
  metadata?: Record<string, unknown>;
};

export type AttachmentUploadError = {
  reason: "invalid-type" | "file-too-large" | "upload-failed";
  file: File;
  message: string;
};

export type AttachmentsConfig = {
  enabled?: boolean;
  accept?: string;
  maxSize?: number;
  onUpload?: (file: File) => Promise<AttachmentUploadResult>;
  onUploadFailed?: (error: AttachmentUploadError) => void;
};

function modalityOf(mimeType: string): AttachmentModality {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "document";
}

function makeAttachmentId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `att-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Lightweight local replacement for `@copilotkit/react-core/v2`'s `useAttachments`.
 * Manages staged attachment chips, delegates upload bytes directly to `config.onUpload`,
 * and never installs duplicate global paste listeners or retains raw File buffers once uploaded.
 */
export function useAttachments({ config }: { config?: AttachmentsConfig }) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const enabled = config?.enabled === true;

  const processFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!config?.enabled || !config.onUpload) return;
      const list = Array.from(files);
      for (const file of list) {
        if (config.maxSize && file.size > config.maxSize) {
          config.onUploadFailed?.({
            reason: "file-too-large",
            file,
            message: `"${file.name}" is too large to upload.`,
          });
          continue;
        }
        const id = makeAttachmentId();
        const mimeType = file.type || "application/octet-stream";
        const placeholder: Attachment = {
          id,
          type: modalityOf(mimeType),
          source: { type: "url", value: "", mimeType },
          filename: file.name,
          size: file.size,
          status: "uploading",
        };
        setAttachments((prev) => [...prev, placeholder]);
        try {
          const uploaded = await config.onUpload(file);
          const resolvedMime = uploaded.mimeType || mimeType;
          setAttachments((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    type: modalityOf(resolvedMime),
                    source: {
                      type: uploaded.type,
                      value: uploaded.value,
                      mimeType: resolvedMime,
                    },
                    filename: uploaded.filename ?? item.filename,
                    size: uploaded.size ?? item.size,
                    status: "ready",
                    metadata: uploaded.metadata,
                  }
                : item,
            ),
          );
        } catch (error) {
          setAttachments((prev) => prev.filter((item) => item.id !== id));
          config.onUploadFailed?.({
            reason: "upload-failed",
            file,
            message:
              error instanceof Error
                ? error.message
                : `Couldn't upload "${file.name}". Try again.`,
          });
        }
      }
    },
    [config],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleDragOver = useCallback(
    (event: { preventDefault: () => void }) => {
      event.preventDefault();
    },
    [],
  );

  const handleDragLeave = useCallback(
    (event: { preventDefault: () => void }) => {
      event.preventDefault();
    },
    [],
  );

  return {
    attachments,
    enabled,
    fileInputRef,
    processFiles,
    handleDragOver,
    handleDragLeave,
    removeAttachment,
  };
}
