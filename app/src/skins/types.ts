import type { SkinId } from "@openbot/shared/user-preferences";

/*
 * The ids live in `shared/` because the choice is saved on the person's account and the server
 * checks it. They are re-exported here so a skin reads them from beside its own type.
 */
export {
  currentSkinId,
  DEFAULT_SKIN,
  SKIN_IDS,
  type SkinId,
} from "@openbot/shared/user-preferences";

export type Skin = {
  id: SkinId;
  /** The theme name shown in the picker. */
  name: string;
  /** One line for the picker. */
  description: string;
};
