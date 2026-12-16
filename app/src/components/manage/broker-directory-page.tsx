import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageShell } from "@/components/layout/page-shell";
import { CodeChip, InlineNotice } from "@/components/manage/liquid-parts";
import { BrokerDirectory } from "@/components/plugins/broker-directory";
import {
  type BrokerDirectory as Broker,
  useManagePaths,
} from "@/lib/manage-paths";
import {
  directoryDescriptions,
  directoryRouteDecision,
  providerVocabulary,
} from "@/lib/plugins/provider-vocabulary";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";

/**
 * A broker's directory, searched rather than listed, behind its guard: it answers only on a
 * deployment running that broker.
 *
 * The screen itself is `components/plugins/broker-directory.tsx`, which draws whichever broker is
 * active and reads every vendor word from the vocabulary. This is the guard and the delegation, and
 * nothing else, shared by the Composio and Arcade routes under Admin and under Settings.
 *
 * A route answering for the wrong provider is how an enablement flow gets spent against the wrong
 * project. Nothing is drawn, and so no directory request is made, until the page has said which
 * provider this is.
 *
 * Adding an app is account-wide, and it still reads nothing. Every app here is reached as whoever is
 * asking, so a person's own connection is what makes their own mail or messages readable — which is
 * made on their settings page, not here.
 */
export function BrokerDirectoryPage({ provider }: { provider: Broker }) {
  const paths = useManagePaths();
  const plugins = useQuery(pluginsPageQueryOptions());
  /*
   * `data` stays undefined PERMANENTLY on a failed read, not only while loading, so the gate below
   * would answer "pending" forever and draw a blank page. A failure is said, and the directory is
   * not drawn: it would fire a request against a provider nobody has confirmed.
   */
  const { directoryLabel, envVar } = providerVocabulary(provider);
  const back = { label: paths.pluginsLabel, linkProps: paths.plugins() };
  if (plugins.isError) {
    return (
      <PageShell backButton={back} title={directoryLabel}>
        <InlineNotice
          onRetry={() => void plugins.refetch()}
          retrying={plugins.isRefetching}
        >
          Couldn't load the app settings. Reload the page.
        </InlineNotice>
      </PageShell>
    );
  }
  const decision = directoryRouteDecision(provider, plugins.data);
  if (decision === "redirect") return <Navigate replace {...paths.plugins()} />;
  /* The frame the directory will have, and the shape of its list, while the page says which provider this is. */
  if (decision === "pending") {
    return (
      <PageShell backButton={back} title={directoryLabel}>
        <LoadingRows label="Loading apps" rows={6} />
      </PageShell>
    );
  }
  /*
   * WITH NO KEY THERE IS NO DIRECTORY TO SEARCH, so the page says the one thing that is missing and
   * draws neither the search field nor the list. The directory's own request would only come back
   * refused, and a field over a refusal reads as a search that found nothing.
   */
  if (!plugins.data?.composioConfigured) {
    return (
      <PageShell
        backButton={back}
        description={directoryDescriptions(paths.edition).page}
        title={directoryLabel}
      >
        <InlineNotice title="Connecting apps isn't set up" tone="warning">
          {paths.edition === "personal" ? (
            "Set it up in Settings under Setup. Until then there are no apps to browse here."
          ) : (
            <>
              Set <CodeChip>{envVar}</CodeChip> on this deployment, then reload
              this page. Until then there are no apps to browse here, and
              nothing to connect.
            </>
          )}
        </InlineNotice>
      </PageShell>
    );
  }
  return <BrokerDirectory provider={provider} />;
}
