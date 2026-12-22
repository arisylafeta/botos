import { IconAlertCircle, IconRefresh } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { SecondaryGlassButton, ShimmerBar } from "@/components/liquid";
import {
  type ArtifactDbBridgeEvent,
  type ArtifactSnapshot,
  type ArtifactSyncControllerDeps,
  type ArtifactSyncMetadata,
  mintArtifactFrameUrl,
  type SignedFrameUrlResponse,
  useArtifactSync,
} from "@/lib/artifacts";
import { cn } from "@/lib/utils";
import {
  createWidgetBridge,
  type SendToChannelFn,
  type WidgetBridgeApi,
  type WidgetBridgeHandle,
} from "./widget-bridge";

export type ArtifactWidgetFrameProps = {
  artifactId: string;
  title: string;
  /** Latest known snapshot (hydrates initial state and version). */
  snapshot?: ArtifactSnapshot | null;
  /**
   * When set, locks the iframe to a specific historical version instead of following
   * live `artifact.version` bumps automatically.
   */
  pinnedVersion?: number;
  /** Increment to force re-minting a fresh signed frame URL & remounting the iframe. */
  reloadKey?: number;
  /**
   * Caller's currently open channel ID.
   * Strictly bound to the open channel for `supabots.send()`; omit in standalone views.
   */
  channelId?: string | null;
  sendToChannel?: SendToChannelFn;
  onVersionBump?: (version: number) => void;
  onMetadataUpdated?: (meta: ArtifactSyncMetadata) => void;
  onDeleted?: () => void;
  className?: string;
  /** Optional injectable mint function for tests. */
  mintFrameUrl?: typeof mintArtifactFrameUrl;
  /** Optional injectable bridge DB/error API overrides for tests. */
  bridgeApi?: Partial<WidgetBridgeApi>;
  /** Optional injectable state patcher for tests. */
  patchState?: ArtifactSyncControllerDeps["patchState"];
  /** Optional injectable EventSource factory for tests. */
  createEventSource?: ArtifactSyncControllerDeps["createEventSource"];
};

/**
 * Hardened opaque-origin widget host.
 *
 * Security invariants:
 * - Always loads a short-lived HMAC-signed HTTP frame URL minted by `POST /api/artifacts/:id/frame-url`
 *   (NEVER `srcDoc`, NEVER `allow-same-origin`).
 * - Sandboxed strictly with `sandbox="allow-scripts allow-modals"` and `referrerPolicy="no-referrer"`.
 * - Verifies `event.source === iframeRef.current?.contentWindow && event.data?.channel === mountNonce`
 *   on every incoming `postMessage`.
 */
export function ArtifactWidgetFrame({
  artifactId,
  title,
  snapshot,
  pinnedVersion,
  reloadKey = 0,
  channelId,
  sendToChannel,
  onVersionBump,
  onMetadataUpdated,
  onDeleted,
  className,
  mintFrameUrl = mintArtifactFrameUrl,
  bridgeApi,
  patchState,
  createEventSource,
}: ArtifactWidgetFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<WidgetBridgeHandle | null>(null);
  const loadStateRef = useRef<{ url: string; count: number }>({
    url: "",
    count: 0,
  });

  const [liveVersionState, setLiveVersionState] = useState<{
    artifactId: string;
    version: number;
  }>({ artifactId, version: snapshot?.latestVersion ?? 1 });
  const [frameSessionState, setFrameSessionState] = useState<{
    artifactId: string;
    session: SignedFrameUrlResponse;
  } | null>(null);
  const [frameLoading, setFrameLoading] = useState(true);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [syncErrorState, setSyncErrorState] = useState<{
    artifactId: string;
    message: string;
  } | null>(null);
  const [localReload, setLocalReload] = useState(0);

  // Never expose a previous artifact's frameSession while a new artifact's frame URL is minting.
  const frameSession =
    frameSessionState?.artifactId === artifactId
      ? frameSessionState.session
      : null;

  const liveVersion = Math.max(
    snapshot?.latestVersion ?? 1,
    liveVersionState.artifactId === artifactId ? liveVersionState.version : 1,
  );
  const syncError =
    syncErrorState?.artifactId === artifactId ? syncErrorState.message : null;

  const effectiveVersion = pinnedVersion ?? liveVersion;

  const handleStateChange = useCallback(
    (state: Record<string, unknown>, revision: number) => {
      bridgeRef.current?.pushState(state, revision);
    },
    [],
  );

  const handleDbEvent = useCallback(
    (collection: string, event: ArtifactDbBridgeEvent) => {
      bridgeRef.current?.pushDbEvent(collection, event);
    },
    [],
  );

  const handleVersionBump = useCallback(
    (version: number) => {
      setLiveVersionState((prev) =>
        prev.artifactId === artifactId && prev.version >= version
          ? prev
          : { artifactId, version },
      );
      onVersionBump?.(version);
    },
    [artifactId, onVersionBump],
  );

  const handleSyncError = useCallback(
    (error: Error) => {
      setSyncErrorState({ artifactId, message: error.message });
    },
    [artifactId],
  );

  const { controller } = useArtifactSync({
    artifactId,
    initialSnapshot: snapshot,
    patchState,
    createEventSource,
    onStateChange: handleStateChange,
    onDbEvent: handleDbEvent,
    onVersionBump: handleVersionBump,
    onMetadataUpdated,
    onDeleted,
    onError: handleSyncError,
  });

  // Mint a fresh signed frame URL whenever artifactId, effectiveVersion, or reload triggers change.
  const mintGeneration = reloadKey + localReload;
  const lastMintGenerationRef = useRef(-1);
  useEffect(() => {
    lastMintGenerationRef.current = mintGeneration;
    const abort = new AbortController();
    // Immediately clear any stale frameSession & dispose any active bridge before minting.
    bridgeRef.current?.dispose();
    bridgeRef.current = null;
    loadStateRef.current = { url: "", count: 0 };
    setFrameSessionState(null);
    setFrameLoading(true);
    setFrameError(null);

    void mintFrameUrl(artifactId, {
      version: effectiveVersion,
      signal: abort.signal,
    })
      .then((minted) => {
        if (abort.signal.aborted) return;
        loadStateRef.current = { url: minted.url, count: 0 };
        setFrameSessionState({ artifactId, session: minted });
        setFrameLoading(false);
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        setFrameError(
          err instanceof Error && err.message.trim()
            ? err.message
            : "Couldn't load this widget.",
        );
        setFrameLoading(false);
      });

    return () => {
      abort.abort();
    };
  }, [artifactId, effectiveVersion, mintGeneration, mintFrameUrl]);

  // Attach hardened parent postMessage listener bound to the current mountNonce.
  useEffect(() => {
    if (!frameSession || !controller) {
      bridgeRef.current?.dispose();
      bridgeRef.current = null;
      return;
    }

    const bridge = createWidgetBridge({
      artifactId,
      title,
      mountNonce: frameSession.nonce,
      getTargetWindow: () => iframeRef.current?.contentWindow,
      sync: controller,
      channelId,
      sendToChannel,
      api: bridgeApi,
    });
    bridgeRef.current = bridge;

    const onMessage = (event: MessageEvent) => {
      void bridge.handleMessageEvent({
        source: event.source,
        data: event.data,
      });
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      bridge.dispose();
      if (bridgeRef.current === bridge) {
        bridgeRef.current = null;
      }
    };
  }, [
    artifactId,
    title,
    frameSession,
    controller,
    channelId,
    sendToChannel,
    bridgeApi,
  ]);

  // Tear down the bridge immediately if a second `load` fires on the same iframe mount
  // (unexpected self-navigation), preventing a navigated document from retaining RPC access.
  const handleIframeLoad = useCallback(() => {
    const activeUrl = frameSession?.url ?? "";
    if (!activeUrl) return;
    if (loadStateRef.current.url !== activeUrl) {
      loadStateRef.current = { url: activeUrl, count: 1 };
      return;
    }
    loadStateRef.current.count += 1;
    if (loadStateRef.current.count > 1) {
      bridgeRef.current?.dispose();
      bridgeRef.current = null;
      setFrameSessionState(null);
      setFrameError(
        "Widget navigation was blocked for security. Reload to reopen.",
      );
    }
  }, [frameSession?.url]);

  if (frameError) {
    return (
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center",
          className,
        )}
        data-slot="artifact-widget-error"
      >
        <IconAlertCircle
          aria-hidden="true"
          className="size-6 text-destructive"
          stroke={1.75}
        />
        <p className="max-w-xs text-muted-foreground text-sm">{frameError}</p>
        <SecondaryGlassButton
          onClick={() => setLocalReload((n) => n + 1)}
          size="sm"
        >
          <IconRefresh className="size-3.5" stroke={1.75} />
          Try again
        </SecondaryGlassButton>
      </div>
    );
  }

  return (
    <div
      className={cn("relative flex min-h-0 flex-1 flex-col", className)}
      data-slot="artifact-widget-host"
    >
      {syncError ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-destructive/20 border-b bg-destructive/8 px-3 py-1.5 text-destructive text-xs"
          role="alert"
        >
          <span className="min-w-0 truncate">{syncError}</span>
          <button
            className="shrink-0 rounded-full px-2 py-0.5 font-medium underline underline-offset-2 hover:text-destructive/80"
            onClick={() => setSyncErrorState(null)}
            type="button"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {frameLoading && !frameSession ? (
        <div className="flex flex-1 flex-col gap-3 p-5">
          <ShimmerBar h={16} round w="45%" />
          <ShimmerBar h={120} round w="100%" />
          <ShimmerBar h={14} round w="70%" />
        </div>
      ) : frameSession ? (
        <iframe
          className="block h-full min-h-0 w-full flex-1 border-0 bg-background"
          data-artifact-id={artifactId}
          data-artifact-version={frameSession.version}
          key={`${artifactId}:${frameSession.nonce}`}
          onLoad={handleIframeLoad}
          ref={iframeRef}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-modals"
          src={frameSession.url}
          title={title}
        />
      ) : null}
    </div>
  );
}
