import { z } from "zod";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EYEWEAR,
  BOT_AVATAR_FINISHES,
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_TOPPERS,
  type BotAvatarDesign,
  normalizeBotAvatarFinish,
} from "./bot-avatar-core";

export * from "./bot-avatar-core";

export const botAvatarDesignSchema = z
  .object({
    shape: z.enum(BOT_AVATAR_SHAPES),
    color: z.enum(BOT_AVATAR_COLORS),
    finish: z.enum(BOT_AVATAR_FINISHES),
    eyewear: z.enum(BOT_AVATAR_EYEWEAR),
    topper: z.enum(BOT_AVATAR_TOPPERS),
  })
  .strict();

export function parseStoredBotAvatarDesign(
  value: unknown,
): BotAvatarDesign | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const parsed = botAvatarDesignSchema.safeParse({
    shape: v.shape,
    color: v.color,
    finish: normalizeBotAvatarFinish(v.finish),
    eyewear: v.eyewear,
    topper: v.topper,
  });
  return parsed.success ? parsed.data : null;
}

export function parseBotAvatarDesignInput(
  value: unknown,
):
  | { ok: true; value: BotAvatarDesign | null | undefined }
  | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };
  const parsed = botAvatarDesignSchema.safeParse(value);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : {
        ok: false,
        error:
          "Avatar design must be a valid object with shape, color, finish, eyewear, and topper.",
      };
}
