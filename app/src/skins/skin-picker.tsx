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
            Change the color theme for {appConfig.brand.productName} on every
            device while keeping the same layout.
          </ItemDescription>
        </ItemContent>
        {/* On a phone the select takes its own line, so the sentence beside it is never cut. */}
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          <Select
            disabled={!preferences.data || save.isPending}
            onValueChange={(value) => {
              const id = SKIN_IDS.find((known) => known === value);
              if (id && id !== skin) save.mutate(id);
            }}
            value={skin}
          >
            <SelectTrigger
              aria-label="Skin"
              className="h-8! w-48 rounded-full border border-foreground/[0.08] bg-card/90 px-3.5 text-[13px] font-medium shadow-xs hover:bg-foreground/[0.06] dark:bg-secondary/90"
            >
              <SelectValue>{SKINS[skin].name}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false}>
              {SKIN_IDS.map((id) => (
                <SelectItem key={id} value={id}>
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
