import { createFileRoute } from "@tanstack/react-router";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { PageShell } from "@/components/layout/page-shell";
import { MemoryList, RememberFact } from "@/components/memory/memories";

/**
 * Memory: what your Bots remember about you, and facts you add for all of them.
 */
export const Route = createFileRoute("/_authed/_app/memory")({
  component: MemoryPage,
});

function MemoryPage() {
  return (
    <PageShell
      action={<RememberFact />}
      className={`@container ${CAPABILITIES_SHELL_CLASS}`}
      info="What your Bots remember about you. Facts you add are shared with all Bots; facts a Bot learns stay with that Bot."
      title="Memory"
    >
      <MemoryList />
    </PageShell>
  );
}
