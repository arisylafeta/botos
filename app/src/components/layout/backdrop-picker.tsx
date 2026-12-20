import { IconSparkles } from "@tabler/icons-react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BACKDROP_IDS,
  BACKDROPS,
  isBackdropId,
  saveBackdrop,
  useBackdrop,
} from "@/lib/settings/backdrop";

/**
 * Choose an ambient backdrop. Applied at once behind this very page, and kept in this browser only.
 */
export function BackdropPicker() {
  const backdrop = useBackdrop();
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconSparkles />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Backdrop</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {BACKDROPS[backdrop].description}
        </ItemDescription>
      </ItemContent>
      {/* On a phone the select takes its own line, as Skin's does. */}
      <ItemActions className="max-sm:basis-full max-sm:pl-11">
        <Select
          onValueChange={(value) => {
            if (isBackdropId(value)) saveBackdrop(value);
          }}
          value={backdrop}
        >
          <SelectTrigger aria-label="Backdrop" className="w-48" variant="pill">
            <SelectValue>{BACKDROPS[backdrop].name}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false}>
            {BACKDROP_IDS.map((id) => (
              <SelectItem key={id} value={id}>
                {BACKDROPS[id].name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}
