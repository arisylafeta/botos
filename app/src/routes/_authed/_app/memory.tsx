import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { DetailPanel } from "@/components/layout/detail-panel";
import { PageShell } from "@/components/layout/page-shell";
import { MemoryList, RememberFact } from "@/components/memory/memories";
import { MemoryInspector } from "@/components/memory/memory-inspector";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { memoriesQueryOptions } from "@/lib/memory";

/**
 * Memory: what your Bots remember about you, and facts you add for all of them.
 */
export const Route = createFileRoute("/_authed/_app/memory")({
  component: MemoryPage,
});

function MemoryPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const memories = useQuery(memoriesQueryOptions());
  const agents = useQuery(agentListQueryOptions());

  const all = memories.data ?? [];
  const selectedMemory = selectedId
    ? (all.find((entry) => entry.id === selectedId) ?? null)
    : null;
  const selectedBotName = selectedMemory?.formedByBotId
    ? (agents.data?.find((agent) => agent.id === selectedMemory.formedByBotId)
        ?.name ?? "Bot")
    : "Bot";

  return (
    <DetailPanel
      detail={
        selectedMemory ? (
          <MemoryInspector
            botName={selectedBotName}
            key={selectedMemory.id}
            memories={all}
            memory={selectedMemory}
            onDeleted={() => setSelectedId(null)}
            onSelectMemory={(id) => setSelectedId(id)}
          />
        ) : null
      }
      detailWidth={400}
      onClose={() => setSelectedId(null)}
      open={selectedMemory !== null}
      title="Memory"
    >
      <PageShell
        action={<RememberFact />}
        className={`@container ${CAPABILITIES_SHELL_CLASS}`}
        info="What your Bots remember about you. Facts you add are shared with all Bots; facts a Bot learns stay with that Bot."
        title="Memory"
        width="wide"
      >
        <MemoryList
          onSelectMemory={setSelectedId}
          selectedMemoryId={selectedMemory?.id ?? null}
        />
      </PageShell>
    </DetailPanel>
  );
}
