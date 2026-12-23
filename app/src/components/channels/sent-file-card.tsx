import { IconAlertTriangle, IconDownload } from "@tabler/icons-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { attachmentAddress } from "@/lib/channels/attachments";
import { fileSize, kindLabel, type SentFile } from "@/lib/computers/sent-file";
import {
  ImageAttachmentBubble,
  unavailableSentence,
  useDocumentIsGone,
} from "./attachment-view";
import { FileTypeIcon } from "./file-icon";

/**
 * A file sent in a conversation (from a person or from a Bot's computer).
 *
 * Image attachments render as a clean rounded preview bubble ({@link ImageAttachmentBubble}) with
 * click-to-enlarge lightbox and a subtle hover-only download icon — no filename/bytes metadata
 * clutter. Non-image files (PDF, CSV, Office docs, archives, etc.) render as a card showing the
 * file's icon, name, kind/size, and a Download button.
 *
 * COMPACT omits outer vertical margin (for flex rows and approval lists) and hides the "Download"
 * text label on narrow screens for non-image file cards.
 */
export function SentFileCard({
  file,
  compact = false,
}: {
  file: SentFile;
  compact?: boolean;
}) {
  const address = attachmentAddress(file.url);
  const picture = file.mimeType.toLowerCase().startsWith("image/");
  const [failedToLoad, setFailedToLoad] = useState(false);
  const gone = useDocumentIsGone(address, !picture);

  if (failedToLoad || gone) {
    return (
      <div
        className={`${compact ? "" : "my-2 "}flex w-full max-w-sm items-center gap-3 rounded-card border border-destructive border-dashed p-3 text-destructive`}
        role="note"
      >
        <IconAlertTriangle aria-hidden className="size-5 shrink-0" />
        <p className="min-w-0 text-sm">{unavailableSentence(file.name)}</p>
      </div>
    );
  }

  if (picture) {
    return (
      <ImageAttachmentBubble
        alt={file.name}
        className={compact ? undefined : "my-2"}
        filename={file.name}
        onError={() => setFailedToLoad(true)}
        url={address}
      />
    );
  }

  return (
    <figure
      aria-label={`File from the Bot: ${file.name}`}
      className={`${compact ? "" : "my-2 "}flex w-full max-w-sm flex-col overflow-hidden liquid-card rounded-card`}
      data-slot="sent-file-card"
    >
      <figcaption className="flex items-center gap-3 p-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground">
          <FileTypeIcon className="size-5" mimeType={file.mimeType} />
        </span>
        <span className="min-w-0 flex-1">
          {/* `title` because a long name is cut, not wrapped, in the narrow column. */}
          <span
            className="block truncate font-medium text-sm"
            title={file.name}
          >
            {file.name}
          </span>
          <span className="block text-muted-foreground text-xs">
            {kindLabel(file.mimeType, file.name)} · {fileSize(file.sizeBytes)}
          </span>
        </span>
        <Button
          aria-label={`Download ${file.name}`}
          nativeButton={false}
          render={<a download={file.name} href={address} />}
          size="sm"
          variant="outline"
        >
          <IconDownload data-icon="inline-start" />
          {/* In a list on a phone the button is its icon, so the file's name and size keep the room. */}
          <span className={compact ? "max-sm:sr-only" : undefined}>
            Download
          </span>
        </Button>
      </figcaption>
    </figure>
  );
}
