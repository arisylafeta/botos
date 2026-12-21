import { PageRows } from "@/components/layout/page-shell";
import { InfoTip } from "@/components/liquid";
import { CodeChip, StatusPill } from "@/components/manage/liquid-parts";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { ControlsSection } from "./controls-section";

/**
 * What the directory deactivating somebody does. Where everybody has an organization of their own
 * and may create others (`canCreate`, the server's verdict), it ends their membership of this
 * organization alone; where Supabots keeps one, it ends their access to Supabots.
 */
function deprovisioning(severalOrganizations: boolean): string {
  return severalOrganizations
    ? "Deprovisioning removes the person from this organization, retires the connector credentials they granted here and stops their computers. They keep their own organization and any other."
    : "Deprovisioning ends sessions, blocks the address, retires connector credentials and stops their computers.";
}

/**
 * Admin, Identity providers: whether SSO is the only way in, and directory provisioning.
 *
 * Two homogeneous rows, so no leading icon squares: the titles say what each is. The longer
 * explanations (the emergency way in, how SCIM is wired up) sit behind a `?` beside the title they
 * explain, and each row keeps only its one-line state.
 */
export function SignInSection() {
  const severalOrganizations = useOrganizationChoices()?.canCreate === true;
  return (
    <ControlsSection title="Sign-in">
      {({ data, setSetting, saving }) => (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle className="gap-1">
                Require SSO
                <InfoTip label="About the emergency way in">
                  Addresses in <CodeChip>INITIAL_ADMIN_EMAILS</CodeChip> can
                  always use social sign-in as an emergency way in. Each of
                  those sign-ins shows in Activity.
                </InfoTip>
              </ItemTitle>
              <ItemDescription>
                {data.settings.ssoRequired
                  ? "Only through a registered SAML or OIDC provider."
                  : "Google, Microsoft and Okta also allowed."}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="max-sm:self-start max-sm:pt-0.5">
              <Switch
                aria-label="Require SSO"
                checked={data.settings.ssoRequired}
                disabled={saving}
                onCheckedChange={(checked) =>
                  setSetting("ssoRequired", checked)
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemContent className="min-w-0">
              {/*
               * Read-only: it follows the environment, so it is a status and not a switch. On the
               * title's line, where it does not take a column from the sentence under it.
               */}
              <ItemTitle className="w-full justify-between">
                <span className="flex items-center gap-1">
                  SCIM provisioning
                  <InfoTip label="About SCIM provisioning">
                    {data.scim.configured ? (
                      <>
                        Point your directory at the base URL with the{" "}
                        <CodeChip>SCIM_BEARER_TOKEN</CodeChip> bearer token.{" "}
                        {deprovisioning(severalOrganizations)}
                      </>
                    ) : (
                      <>
                        Set <CodeChip>SCIM_BEARER_TOKEN</CodeChip> to accept
                        provisioning from Okta, Entra or another directory.{" "}
                        {deprovisioning(severalOrganizations)}
                      </>
                    )}
                  </InfoTip>
                </span>
                <StatusPill
                  dot={data.scim.configured}
                  tone={data.scim.configured ? "success" : "neutral"}
                >
                  {data.scim.configured ? "On" : "Not set up"}
                </StatusPill>
              </ItemTitle>
              <ItemDescription className="truncate">
                {data.scim.configured ? (
                  data.scim.baseUrl ? (
                    <CodeChip>{data.scim.baseUrl}</CodeChip>
                  ) : (
                    <>
                      Set <CodeChip>BETTER_AUTH_URL</CodeChip> for the base URL.
                    </>
                  )
                ) : (
                  <>
                    Set <CodeChip>SCIM_BEARER_TOKEN</CodeChip> to turn on.
                  </>
                )}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
