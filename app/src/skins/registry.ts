import { appConfig } from "@/lib/generated/application-config";
import { useSkinId } from "./store";
import type { Skin, SkinId } from "./types";

/*
 * The default is the product as `brand.yaml` names it, so a deployment that renames OpenBot sees
 * its own name here too. The description says nothing a rename could make untrue.
 */
const openbot: Skin = {
  id: "openbot",
  name: appConfig.brand.productName,
  description: "The standard palette, tuned for light and dark mode.",
};

/** Keyed by every id in `SKIN_IDS`, so a skin cannot be listed without being registered. */
export const SKINS: Record<SkinId, Skin> = {
  openbot,
  synthwave84: {
    id: "synthwave84",
    name: "SynthWave '84",
    description: "Neon magenta and electric cyan over deep retro-purple.",
  },
  "tokyo-night": {
    id: "tokyo-night",
    name: "Tokyo Night",
    description: "Cool midnight indigo with luminous blue and violet accents.",
  },
  "catppuccin-mocha": {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    description: "Soothing pastel mauve and lavender on warm velvet tones.",
  },
  dracula: {
    id: "dracula",
    name: "Dracula",
    description:
      "Crisp violet, pink, and cyan on a high-contrast slate canvas.",
  },
  nord: {
    id: "nord",
    name: "Nord",
    description: "Arctic polar blues and frost accents with calm contrast.",
  },
  "one-dark-pro": {
    id: "one-dark-pro",
    name: "One Dark Pro",
    description: "Balanced charcoal neutrals paired with clear sky-blue focus.",
  },
  gruvbox: {
    id: "gruvbox",
    name: "Gruvbox",
    description:
      "Retro earthy warmth with amber, terracotta, and sage accents.",
  },
};

export function useActiveSkin(): Skin {
  return SKINS[useSkinId()];
}
