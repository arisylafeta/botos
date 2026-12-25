import { IconTrash } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

/**
 * The last row of a goal's, a schedule's or a check-in's actions card: delete it, after a
 * confirmation the page opens. A row in the card with the page's other actions, never a button left
 * on its own under the page, which reads as something that fell out of the layout.
 *
 * The row says what deleting takes with it and its button asks for it: a destructive button, tinted
 * rather than filled, so the row is not mistaken for one more link in the card.
 */
export function DeleteRow({
  title,
  description,
  label,
  onClick,
  pending = false,
}: {
  title: string;
  /** What deleting takes with it, said before the confirmation asks. */
  description?: string;
  /** The accessible name, where the title alone doesn't say which one. */
  label?: string;
  onClick: () => void;
  /** The delete is on its way: the button says so and takes no second press. */
  pending?: boolean;
}) {
  // The title's own verb: Delete, or Remove for a check-in.
  const verb = title.split(" ", 1)[0] ?? title;
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconTrash />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {description ? <ItemDescription>{description}</ItemDescription> : null}
      </ItemContent>
      <ItemActions>
        <Button
          aria-busy={pending || undefined}
          aria-label={label ?? title}
          disabled={pending}
          onClick={onClick}
          size="sm"
          type="button"
          variant="destructive"
        >
          {pending ? `${verb.replace(/e$/, "")}ing…` : verb}
        </Button>
      </ItemActions>
    </Item>
  );
}
