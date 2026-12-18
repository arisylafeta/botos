import { IconDroplet, IconSparkles } from "@tabler/icons-react";
import { GlassTabs } from "@/components/liquid-glass";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useGlassTheme } from "@/hooks/use-glass-theme";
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
  const glassTheme = useGlassTheme();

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
          <GlassTabs
            aria-label="Glass finish"
            key={`glass-${glassTheme}`}
            onValueChange={setGlassLevel}
            options={GLASS_LEVELS}
            size="sm"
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
          <GlassTabs
            aria-label="Shimmer and sheen"
            key={`shimmer-${glassTheme}`}
            onValueChange={setShimmerLevel}
            options={SHIMMER_LEVELS}
            size="sm"
            value={shimmerLevel}
          />
        </ItemActions>
      </Item>
    </>
  );
}
