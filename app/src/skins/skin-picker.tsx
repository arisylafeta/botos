import { IconPalette } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { appConfig } from "@/lib/generated/application-config";
import {
  saveSkinMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { setActivePack, useActiveThemePack } from "@/lib/themes/store";
import { SKINS } from "./registry";
import { useSkinId } from "./store";
import { SKIN_IDS } from "./types";

/**
 * Choose a skin. It is drawn at once and saved on the person's account, so it follows them to every
 * device. Until the account's preferences have loaded there is nothing to save against, so the
 * control waits for them.
 *
 * A theme pack paints over any skin, so while one is active the picker says so, and choosing a skin
 * (even the one already saved) switches the pack back to Default so the pick shows at once.
 */
export function SkinPicker() {
  const skin = useSkinId();
  const activePack = useActiveThemePack();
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
            {activePack
              ? `Currently overridden by ${activePack.name}. Choosing a skin switches Theme pack back to Default.`
              : `Change the color theme for ${appConfig.brand.productName} on every device while keeping the same layout.`}
          </ItemDescription>
        </ItemContent>
        {/* On a phone the select takes its own line, so the sentence beside it is never cut. */}
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          <Select
            disabled={!preferences.data || save.isPending}
            onValueChange={(value) => {
              const id = SKIN_IDS.find((known) => known === value);
              if (!id) return;
              if (activePack) setActivePack(null);
              if (id !== skin) save.mutate(id);
            }}
            value={skin}
          >
            <SelectTrigger aria-label="Skin" className="w-48" variant="pill">
              <SelectValue>{SKINS[skin].name}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false}>
              {SKIN_IDS.map((id) => (
                <SelectItem
                  key={id}
                  // Picking the skin already saved fires no value change, but should still clear a pack.
                  onClick={() => {
                    if (activePack) setActivePack(null);
                  }}
                  value={id}
                >
                  {SKINS[id].name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
