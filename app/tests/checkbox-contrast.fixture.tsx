import { createRoot } from "react-dom/client";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * Unticked tickboxes where the app draws them, as a page of its own for checkbox-contrast.test.tsx
 * to bundle and load in a browser: the tickbox on each surface the screens put it on — the page, a
 * card, a menu or dialog, and a row filled with `bg-muted/50` on a card.
 */
function OnSurface({ id, surface }: { id: string; surface: string }) {
  return (
    <div className={`flex items-center gap-3 rounded-lg p-3 ${surface}`}>
      <Checkbox data-surface={id} id={`on-${id}`} />
      <label className="text-sm" htmlFor={`on-${id}`}>
        On {id}
      </label>
    </div>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <main className="min-h-svh bg-background p-6 text-foreground">
      <div className="mx-auto mt-6 grid max-w-2xl gap-3" data-screen="surfaces">
        <OnSurface id="page" surface="bg-background" />
        <div className="rounded-xl bg-card p-3">
          <OnSurface id="card" surface="bg-card" />
          <OnSurface id="muted row" surface="bg-muted/50" />
        </div>
        <OnSurface id="popover" surface="bg-popover" />
      </div>
    </main>,
  );
