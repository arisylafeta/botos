import { IconDroplet, IconSparkles } from "@tabler/icons-react";
import { SegmentedTabs } from "@/components/liquid";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type GlassLevel,
  type ShimmerLevel,
  useGlassPreferences,
} from "@/lib/settings/glass";

const GLASS_LEVELS = [
  { value: "matte", label: "Matte" },
  { value: "subtle", label: "Subtle" },
  { value: "liquid", label: "Liquid" },
] as const satisfies ReadonlyArray<{ value: GlassLevel; label: string }>;

const SHIMMER_LEVELS = [
  { value: "off", label: "Off" },
  { value: "subtle", label: "Subtle" },
  { value: "high", label: "High" },
] as const satisfies ReadonlyArray<{ value: ShimmerLevel; label: string }>;

export function GlassPreference() {
  const { glassLevel, shimmerLevel, setGlassLevel, setShimmerLevel } =
    useGlassPreferences();

  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconDroplet />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Glass finish</ItemTitle>
          <ItemDescription>
            Choose matte surfaces, subtle floating gloss, or full Liquid glass.
          </ItemDescription>
        </ItemContent>
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          <SegmentedTabs
            aria-label="Glass finish"
            onValueChange={setGlassLevel}
            options={GLASS_LEVELS}
            value={glassLevel}
          />
        </ItemActions>
      </Item>
      <Separator />
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconSparkles />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Shimmer & sheen</ItemTitle>
          <ItemDescription>
            Turn off pointer sheen and loading shimmer or dial up the light.
          </ItemDescription>
        </ItemContent>
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          <SegmentedTabs
            aria-label="Shimmer and sheen"
            onValueChange={setShimmerLevel}
            options={SHIMMER_LEVELS}
            value={shimmerLevel}
          />
        </ItemActions>
      </Item>
    </>
  );
}
