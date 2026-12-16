import { PageRows } from "@/components/layout/page-shell";
import { ShimmerBar, ShimmerText } from "@/components/liquid";
import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";

/**
 * Title and description widths, as a share of the row. They differ from row to row the way real
 * names and sentences do, around 40% and 62%, so the list never reads as a barcode.
 */
const WIDTHS = [
  { title: "40%", description: "62%" },
  { title: "32%", description: "54%" },
  { title: "46%", description: "68%" },
  { title: "36%", description: "58%" },
  { title: "43%", description: "50%" },
] as const;

/**
 * The shape of a list that hasn't loaded yet: the same card of rows it will be, with glass bars
 * where the title and description go.
 *
 * Built from the real `PageRows`, `Item` and `Separator`, with the mark and the two lines of text
 * at a loaded row's own sizes, so a placeholder row is exactly as tall as a row with a title and a
 * one-line description and nothing jumps when the rows arrive. Shown only for a first load: a list that has data
 * keeps it while it refetches.
 *
 * One status for the whole list, named by `label`, with every bar hidden from a screen reader. A
 * dozen empty shapes read aloud says nothing. The light stops for reduced motion (`liquid.css`).
 */
export function LoadingRows({
  label,
  rows = 3,
  media = "icon",
  className,
}: {
  /** What is loading, read once: "Loading your Bots". */
  label: string;
  rows?: number;
  /** The leading mark the loaded rows have: a 32px icon tile, or a round avatar. */
  media?: "icon" | "avatar" | "none";
  className?: string;
}) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={className}
      role="status"
    >
      <PageRows>
        <div aria-hidden="true">
          {Array.from({ length: rows }, (_, index) => {
            const width = WIDTHS[index % WIDTHS.length] ?? WIDTHS[0];
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
              <div key={index}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  {media === "none" ? null : (
                    <ItemMedia>
                      {media === "avatar" ? (
                        <ShimmerBar h={28} round w={28} />
                      ) : (
                        <ShimmerBar className="rounded-sm" h={32} w={32} />
                      )}
                    </ItemMedia>
                  )}
                  {/* A title line (18px) and a description line (15px), 2px apart, as a loaded row's are. */}
                  <ItemContent className="min-w-0">
                    <ShimmerText h={10} lineHeight={18} w={width.title} />
                    <ShimmerText h={8} lineHeight={15} w={width.description} />
                  </ItemContent>
                </Item>
              </div>
            );
          })}
        </div>
      </PageRows>
    </div>
  );
}
