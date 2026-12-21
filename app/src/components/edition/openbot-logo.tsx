import type { Icon, IconProps } from "@tabler/icons-react";
import { forwardRef } from "react";
import { SupabotsMark } from "@/components/brand/supabots-mark";

/**
 * The product's own mark (Supabots Twin Blobs), drawn where a navigation icon goes. Shaped like a
 * Tabler icon, so every frame sizes it with the same rules it sizes its Tabler icons by; `stroke`
 * is accepted and ignored, because there is no line to draw.
 */
export const OpenBotLogo = forwardRef<SVGSVGElement, IconProps>(
  ({ size = 24, stroke: _stroke, title, ...props }, ref) => (
    <SupabotsMark ref={ref} size={size} title={title} {...props} />
  ),
) as unknown as Icon;
OpenBotLogo.displayName = "OpenBotLogo";
