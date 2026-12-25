import {
  IconCloudDownload,
  IconDownload,
  IconSearch,
} from "@tabler/icons-react";
import { useState } from "react";
import {
  PageEmpty,
  PageSection,
  SurfaceCard,
} from "@/components/layout/page-parts";
import { SecondaryGlassButton } from "@/components/liquid";
import {
  type BackgroundAgentManifest,
  driverTransportLabel,
  FALLBACK_REGISTRY_MANIFESTS,
  OFFICIAL_ACP_REGISTRY_PREFIX,
} from "@/lib/background-agents";
import { AgentMarkPlate, inferMarkForAgent, TransportChip } from "./bg-parts";

export interface RegistryTabProps {
  manifests: readonly BackgroundAgentManifest[];
  searchQuery: string;
  loadingUpstream?: boolean;
  onFetchUpstreamAcp?: (url: string) => void;
  onImportManifest: (manifest: BackgroundAgentManifest) => void;
}

const DEFAULT_UPSTREAM_ACP_URL = `${OFFICIAL_ACP_REGISTRY_PREFIX}v1/latest/registry.json`;

/**
 * Searchable 1-file OSS manifest catalog (`agent.json · schemaVersion 1`) + upstream ACP Registry browser.
 */
export function RegistryTab({
  manifests,
  searchQuery,
  loadingUpstream = false,
  onFetchUpstreamAcp,
  onImportManifest,
}: RegistryTabProps) {
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  const catalog =
    manifests.length > 0 ? manifests : FALLBACK_REGISTRY_MANIFESTS;
  const q = searchQuery.trim().toLowerCase();

  const filtered = catalog.filter((item) => {
    if (categoryFilter !== "all" && item.category !== categoryFilter) {
      return false;
    }
    if (q) {
      const hay =
        `${item.name} ${item.id} ${item.description} ${driverTransportLabel(item.driver)} ${item.maintainer}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <PageSection
      action={
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-muted-foreground">
            agent.json · schemaVersion 1
          </span>
          {onFetchUpstreamAcp ? (
            <SecondaryGlassButton
              className="h-7 px-2.5 text-[12px]"
              disabled={loadingUpstream}
              icon={<IconCloudDownload className="size-3.5" stroke={1.85} />}
              onClick={() => onFetchUpstreamAcp(DEFAULT_UPSTREAM_ACP_URL)}
              size="sm"
            >
              {loadingUpstream ? "Syncing ACP…" : "Sync ACP Registry"}
            </SecondaryGlassButton>
          ) : null}
        </div>
      }
      className="mt-6 md:mt-7"
      title="Open-source ACP & Cloud Registry"
    >
      <div className="mt-3 mb-3 flex flex-wrap items-center gap-1.5">
        {(["all", "coding", "ops", "research", "general"] as const).map(
          (cat) => {
            const active = categoryFilter === cat;
            return (
              <button
                aria-pressed={active}
                className={
                  active
                    ? "inline-flex h-7 cursor-pointer items-center rounded-full border border-transparent bg-foreground px-3 font-medium text-[12px] text-background outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
                    : "inline-flex h-7 cursor-pointer items-center rounded-full border border-hairline bg-inset px-3 font-medium text-[12px] text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
                }
                key={cat}
                onClick={() => setCategoryFilter(cat)}
                type="button"
              >
                {cat === "all"
                  ? "All"
                  : `${cat.slice(0, 1).toUpperCase()}${cat.slice(1)}`}
              </button>
            );
          },
        )}
      </div>

      {filtered.length === 0 ? (
        <PageEmpty
          icon={IconSearch}
          title="No matching manifests in the registry"
        >
          Clear your search or paste a custom 1-file{" "}
          <code className="font-mono text-[12px]">agent.json</code> inside Add
          background agent.
        </PageEmpty>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {filtered.map((item) => (
            <SurfaceCard
              className="flex min-w-0 items-center gap-3 px-3.5 py-2.5"
              key={item.id}
            >
              <AgentMarkPlate
                mark={inferMarkForAgent({
                  mark: item.mark,
                  manifestId: item.id,
                  driver: item.driver,
                })}
                name={item.name}
                size="md"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate font-semibold text-[13.5px] text-foreground">
                    {item.name}
                  </span>
                  <TransportChip>
                    {driverTransportLabel(item.driver)}
                  </TransportChip>
                </div>
                <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                  {item.description}
                </p>
              </div>
              <SecondaryGlassButton
                className="h-7 shrink-0 px-2.5 text-[12px]"
                icon={<IconDownload className="size-3.5" stroke={1.85} />}
                onClick={() => onImportManifest(item)}
                size="sm"
              >
                Import
              </SecondaryGlassButton>
            </SurfaceCard>
          ))}
        </div>
      )}
    </PageSection>
  );
}
