import {
  IconChartBar,
  IconCloudComputing,
  IconDeviceLaptop,
  IconTerminal2,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import {
  CodeChip,
  InlineNotice,
  StatusPill,
} from "@/components/manage/liquid-parts";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useBotNames } from "@/lib/agents/bot-names";
import { actionRecordsQueryOptions } from "@/lib/enterprise/queries";
import { ControlsSection } from "./controls-section";

/** Admin, Audit: Action Recording, its recent commands, and the OpenTelemetry export. */
export function RecordingSection() {
  return (
    <ControlsSection
      description={
        <>
          Set <CodeChip>OTEL_EXPORTER_OTLP_ENDPOINT</CodeChip> to stream audit
          events and Bot actions to your OpenTelemetry collector or SIEM. They
          are tagged <CodeChip>openbot.surface</CodeChip>.
        </>
      }
      title="Recording and export"
    >
      {({ data, setSetting, saving }) => (
        <>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconTerminal2 />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Action Recording</ItemTitle>
                <ItemDescription>
                  {data.settings.actionRecording
                    ? `Shell commands Bots run are recorded with secrets removed, and kept ${data.actionRecordRetentionDays} days.`
                    : "Off. Commands show in Activity only."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label="Action Recording"
                  checked={data.settings.actionRecording}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setSetting("actionRecording", checked)
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconChartBar />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>OpenTelemetry export</ItemTitle>
                <ItemDescription>
                  {data.otel.configured
                    ? "Exporting over OTLP/HTTP."
                    : "Not set up. Set the endpoint on the server."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <StatusPill
                  dot={data.otel.configured}
                  tone={data.otel.configured ? "success" : "neutral"}
                >
                  {data.otel.configured ? "On" : "Off"}
                </StatusPill>
              </ItemActions>
            </Item>
          </PageRows>
          {data.settings.actionRecording ? <RecordedActions /> : null}
        </>
      )}
    </ControlsSection>
  );
}

function RecordedActions() {
  const actions = useQuery(actionRecordsQueryOptions());
  const nameFor = useBotNames();
  if (actions.isPending)
    return (
      <LoadingRows
        className="mt-6"
        label="Loading recorded commands"
        media="none"
      />
    );
  if (actions.error)
    return (
      <InlineNotice
        className="mt-6"
        onRetry={() => actions.refetch()}
        retrying={actions.isRefetching}
        title="Couldn't load recorded commands"
      >
        The settings above still work. Try again in a moment.
      </InlineNotice>
    );
  if (actions.data.length === 0)
    return (
      <PageEmpty icon={IconTerminal2} title="No commands recorded yet">
        Shell commands your Bots run show here as they happen.
      </PageEmpty>
    );
  return (
    <PageRows>
      {actions.data.map((action, index) => (
        <div key={action.id}>
          {index > 0 ? <Separator /> : null}
          <Item size="sm">
            {/* Where it ran: on a Bot's own computer, or on a member's machine. */}
            <ItemMedia variant="icon">
              {action.surface === "local" ? (
                <IconDeviceLaptop />
              ) : (
                <IconCloudComputing />
              )}
            </ItemMedia>
            <ItemContent>
              <ItemTitle className="line-clamp-none font-mono text-xs [overflow-wrap:anywhere]">
                {action.command}
              </ItemTitle>
              <ItemDescription className="tabular-nums">
                {action.surface === "local"
                  ? "Member's machine"
                  : // By name: a person never reads a Bot's id.
                    (action.botId && nameFor(action.botId)) || "A Bot"}{" "}
                · {action.outcome} ·{" "}
                {new Date(action.createdAt).toLocaleString()}
              </ItemDescription>
            </ItemContent>
          </Item>
        </div>
      ))}
    </PageRows>
  );
}
