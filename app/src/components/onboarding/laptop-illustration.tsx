import { motion, useReducedMotion } from "motion/react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { BrandName } from "@/components/edition/brand-name";
import { appConfig } from "@/lib/generated/application-config";

/**
 * A laptop whose lid swings open, then whose screen lights up with the product: the orb the Welcome
 * slide opens on, and the product's name from the brand config, so a white-label build shows its own.
 *
 * Drawn here rather than loaded: a local install should not fetch artwork from somebody else's
 * server to say its data stays home. There is no logo file to use instead, so the orb stands in.
 *
 * Its colours are the theme's own (tints of the text colour over the card), so it follows dark mode
 * and every skin.
 *
 * The lid starts tilted back on mount and the screen fades in after it, so it plays each time the
 * slide arrives. Somebody who asks for reduced motion gets the laptop already open.
 */
export function LaptopIllustration() {
  const reduceMotion = useReducedMotion();
  return (
    <div className="mx-auto w-64 perspective-distant">
      <motion.div
        animate={{ rotateX: 0 }}
        className="mx-auto h-32 w-[90%] rounded-t-[10px] bg-foreground/8 p-1 ring-1 ring-foreground/10"
        initial={reduceMotion ? false : { rotateX: -60 }}
        style={{ transformOrigin: "center bottom" }}
        transition={{ delay: 0.35, duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="relative h-full w-full overflow-hidden rounded-t-[6px] rounded-b-xs bg-card">
          <div className="absolute inset-x-0 top-1 mx-auto h-2 w-7 rounded-full bg-foreground/85" />
          <motion.div
            animate={{ opacity: 1 }}
            className="flex h-full flex-col items-center justify-center gap-2 pt-2"
            initial={reduceMotion ? false : { opacity: 0 }}
            transition={{ delay: 1, duration: 0.6 }}
          >
            <AgentOrb size="44px" />
            <span className="text-xs font-semibold tracking-tight">
              <BrandName>{appConfig.brand.productName}</BrandName>
            </span>
          </motion.div>
        </div>
      </motion.div>
      <div className="relative h-3 w-full rounded-t-[6px] rounded-b-[22px] bg-foreground/15 ring-1 ring-foreground/5">
        <div className="absolute inset-x-0 top-0 mx-auto h-1.5 w-10 rounded-b-xs bg-foreground/20" />
      </div>
    </div>
  );
}
