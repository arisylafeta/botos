import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { ActionBoardPage } from "@/components/action-board/action-board-page";
import {
  ARTIFACT_PANEL_DEFAULT_WIDTH,
  ARTIFACT_PANEL_MAX_WIDTH,
  ARTIFACT_PANEL_MIN_WIDTH,
  ARTIFACT_PANEL_WIDTH_STORAGE_KEY,
  ArtifactPane,
} from "@/components/artifacts/artifact-pane";
import { DetailPanel } from "@/components/layout/detail-panel";

export type BoardRouteSearch = {
  card?: string;
  artifact?: string;
  pane?: "artifacts";
};

export function parseBoardSearch(
  search: Record<string, unknown>,
): BoardRouteSearch {
  return {
    card:
      typeof search.card === "string" && search.card.trim()
        ? search.card.trim()
        : undefined,
    artifact:
      typeof search.artifact === "string" && search.artifact.trim()
        ? search.artifact.trim()
        : undefined,
    pane: search.pane === "artifacts" ? "artifacts" : undefined,
  };
}

function BoardRouteComponent() {
  const { card, artifact, pane } = Route.useSearch();
  const navigate = Route.useNavigate();

  const activeArtifactId = artifact ?? null;
  const isPaneOpen = activeArtifactId !== null || pane === "artifacts";

  const closePane = useCallback(
    () =>
      void navigate({
        search: (previous) => ({
          ...previous,
          artifact: undefined,
          pane: undefined,
        }),
      }),
    [navigate],
  );

  const openArtifact = useCallback(
    (artifactId: string) =>
      void navigate({
        search: (previous) => ({
          ...previous,
          artifact: artifactId,
          pane: undefined,
        }),
      }),
    [navigate],
  );

  const openLauncher = useCallback(
    () =>
      void navigate({
        search: (previous) => ({
          ...previous,
          artifact: undefined,
          pane: "artifacts",
        }),
      }),
    [navigate],
  );

  const togglePane = useCallback(() => {
    if (isPaneOpen) {
      closePane();
    } else {
      openLauncher();
    }
  }, [closePane, isPaneOpen, openLauncher]);

  return (
    <DetailPanel
      accessibleTitle="Pages"
      detail={
        isPaneOpen ? (
          <ArtifactPane
            activeTab={
              activeArtifactId
                ? { kind: "artifact", artifactId: activeArtifactId }
                : { kind: "launcher" }
            }
            agentId={undefined}
            channelId=""
            onClose={closePane}
            onSelectArtifact={openArtifact}
            onSelectBrowser={() => {}}
            onSelectLauncher={openLauncher}
            onSelectTerminal={() => {}}
            pinnedArtifacts={[]}
          />
        ) : null
      }
      detailWidth={ARTIFACT_PANEL_DEFAULT_WIDTH}
      fillHeight={isPaneOpen}
      hideHeader={isPaneOpen}
      maxWidth={ARTIFACT_PANEL_MAX_WIDTH}
      minWidth={ARTIFACT_PANEL_MIN_WIDTH}
      mobileSide="right"
      onClose={closePane}
      open={isPaneOpen}
      resizable
      storageKey={isPaneOpen ? ARTIFACT_PANEL_WIDTH_STORAGE_KEY : undefined}
    >
      <ActionBoardPage
        initialCardId={card}
        isPagesOpen={isPaneOpen}
        onOpenArtifact={openArtifact}
        onTogglePages={togglePane}
      />
    </DetailPanel>
  );
}

export const Route = createFileRoute("/_authed/_app/board")({
  validateSearch: parseBoardSearch,
  component: BoardRouteComponent,
});
