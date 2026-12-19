import { IconPalette } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GlassSelect } from "@/components/liquid-glass/glass-select";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { appConfig } from "@/lib/generated/application-config";
import {
  saveSkinMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { SKINS } from "./registry";
import { useSkinId } from "./store";
import { SKIN_IDS } from "./types";

/**
 * Choose a skin. It is drawn at once and saved on the person's account, so it follows them to every
 * device. Until the account's preferences have loaded there is nothing to save against, so the
 * control waits for them.
 */
export function SkinPicker() {
  const skin = useSkinId();
  const glassTheme = useGlassTheme();
  const preferences = useUserPreferences();
  const queryClient = useQueryClient();
  const save = useMutation(
    saveSkinMutationOptions(queryClient, preferences.userId),
  );

  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconPalette />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Skin</ItemTitle>
          <ItemDescription className="line-clamp-none">
            Change how {appConfig.brand.productName} looks for you, on every
            device. Every skin keeps everything {appConfig.brand.productName}{" "}
            does.
          </ItemDescription>
        </ItemContent>
        {/* On a phone the select takes its own line, so the sentence beside it is never cut. */}
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          <GlassSelect
            className="w-44! gap-0! [&_button]:h-9! [&_button]:text-sm!"
            disabled={!preferences.data || save.isPending}
            key={glassTheme}
            label={<span className="sr-only">Skin</span>}
            onValueChange={(value) => {
              const id = SKIN_IDS.find((known) => known === value);
              if (id && id !== skin) save.mutate(id);
            }}
            options={SKIN_IDS.map((id) => ({
              value: id,
              label: SKINS[id].name,
            }))}
            tempo="quick"
            value={skin}
          />
        </ItemActions>
      </Item>
      {save.isError ? (
        <p className="px-3 pb-3 text-sm text-destructive" role="alert">
          Couldn't save that skin to your account, so {SKINS[skin].name} is
          back. Try again.
        </p>
      ) : null}
    </>
  );
}
