import {
  IconBuildingBank,
  IconCertificate,
  IconDots,
  IconId,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
import { SignInSection } from "@/components/admin/controls/sign-in-section";
import { InsetNotice } from "@/components/boundaries/inset";
import { TeamPage } from "@/components/edition/for-a-team";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { PrimaryButton, SegmentedTabs } from "@/components/liquid";
import { InlineNotice } from "@/components/manage/liquid-parts";
import { GroupedListSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteIdentityProviderMutationOptions,
  type IdentityProviderInput,
  registerIdentityProviderMutationOptions,
} from "@/lib/identity-providers/mutations";
import { identityProviderListQueryOptions } from "@/lib/identity-providers/queries";
import { requireWorkspaceAdmin } from "@/lib/settings/admin-guard";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/settings/sso")({
  beforeLoad: ({ context }) => requireWorkspaceAdmin(context.queryClient),
  component: IdentityProvidersPageInEveryEdition,
});

const PROTOCOLS = [
  { value: "saml", label: "SAML" },
  { value: "oidc", label: "OpenID Connect" },
] as const;

const EMPTY = {
  protocol: "saml" as "saml" | "oidc",
  providerId: "",
  domain: "",
  issuer: "",
  entryPoint: "",
  metadata: "",
  clientId: "",
  clientSecret: "",
};

function IdentityProvidersPage() {
  const providers = useQuery(identityProviderListQueryOptions());
  const register = useMutation(
    registerIdentityProviderMutationOptions(queryClient),
  );
  const remove = useMutation(
    deleteIdentityProviderMutationOptions(queryClient),
  );
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const formId = useId();

  // A removal failure belongs on the page: there is no dialog to put it in. A registration failure
  // is shown inside the dialog instead, where the person who caused it is looking.
  const failure = remove.error;

  /*
   * Not this organization's: an admin of an organization that does not run Supabots reads why, and
   * is offered nothing to press. Sign-in is to Supabots as a whole, so its providers, requiring SSO
   * and directory provisioning are kept by the admins who run it (lib/identity-providers/queries.ts).
   */
  if (providers.data?.managedHere === false)
    return (
      <PageShell
        description="People sign in to Supabots as a whole, before they pick an organization."
        descriptionAsTooltip
        title="Identity providers"
      >
        <PageEmpty icon={IconBuildingBank} title="Set up for all of Supabots">
          Identity providers and SSO apply to everyone who signs in here, not to
          one organization. Ask whoever runs Supabots to add or change one.
        </PageEmpty>
      </PageShell>
    );
  const registered = providers.data?.managedHere
    ? providers.data.providers
    : [];

  function submit(submission: React.FormEvent) {
    submission.preventDefault();
    const input: IdentityProviderInput =
      draft.protocol === "saml"
        ? {
            protocol: "saml",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            entryPoint: draft.entryPoint,
            metadata: draft.metadata,
          }
        : {
            protocol: "oidc",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            clientId: draft.clientId,
            clientSecret: draft.clientSecret,
          };

    register.mutate(input, {
      onSuccess: () => {
        setDraft(EMPTY);
        setOpen(false);
      },
    });
  }

  /* The page's one primary action: in the header over a list, in the empty state when there is none. */
  const add = (
    <PrimaryButton size="sm" onClick={() => setOpen(true)}>
      <IconPlus aria-hidden="true" className="size-4" />
      Add a provider
    </PrimaryButton>
  );

  return (
    <PageShell
      action={
        // Offered once the server has said the providers are this organization's to change, and
        // over a list: with none, the empty state offers it instead.
        providers.data?.managedHere && registered.length > 0 ? add : undefined
      }
      description="Configure your company’s SAML or OpenID Connect provider. Email domains determine which provider people use to sign in."
      descriptionAsTooltip
      title="Identity providers"
    >
      <PageSection
        description="Google, Microsoft and Okta are set in the environment. They don't show here."
        descriptionAsTooltip
        title="Registered"
      >
        {failure ? (
          <InlineNotice className="mt-3">{failure.message}</InlineNotice>
        ) : null}
        {providers.isPending ? (
          <LoadingRows label="Loading identity providers" rows={2} />
        ) : providers.error ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => void providers.refetch()}
            retrying={providers.isRefetching}
            title="Couldn't load identity providers"
          >
            Check your connection, then try again.
          </InlineNotice>
        ) : registered.length === 0 ? (
          <PageEmpty
            action={add}
            icon={IconBuildingBank}
            title="No identity providers yet"
          >
            Use the metadata from your identity team.
          </PageEmpty>
        ) : (
          <PageRows>
            {registered.map((provider, index) => (
              <StaggerItem index={index} key={provider.providerId}>
                <Item size="sm">
                  <ItemMedia variant="icon">
                    {provider.protocol === "saml" ? (
                      <IconCertificate />
                    ) : (
                      <IconId />
                    )}
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{provider.providerId}</ItemTitle>
                    <ItemDescription>
                      {provider.protocol === "saml" ? "SAML" : "OpenID Connect"}{" "}
                      · {provider.domain} · {provider.issuer}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            aria-label={`More for ${provider.providerId}`}
                            size="icon-sm"
                            type="button"
                            variant="ghost"
                          >
                            <IconDots />
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end" className="w-auto">
                        <DropdownMenuItem
                          className="whitespace-nowrap"
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(provider.providerId)}
                          variant="destructive"
                        >
                          <IconTrash />
                          Remove provider
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </ItemActions>
                </Item>
                {index !== registered.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>
      {/* Requiring SSO is the deployment's too: drawn once the server has answered for the providers. */}
      {providers.isPending ? (
        <PageSection title="Sign-in">
          <GroupedListSkeleton
            label="Loading sign-in settings"
            rows={2}
            trailing="switch"
          />
        </PageSection>
      ) : (
        <SignInSection />
      )}

      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add an identity provider</DialogTitle>
            <DialogDescription>
              People at the email domain sign in through it.
            </DialogDescription>
          </DialogHeader>
          {/* Padded so a field's focus ring is not clipped by the scroller's edge. */}
          <DialogBody className="-mx-1 mt-4 overflow-y-auto px-1 pb-1">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form id={formId} onSubmit={submit}>
              <FieldGroup>
                <SegmentedTabs
                  aria-label="Protocol"
                  className="self-start"
                  onValueChange={(protocol) => setDraft({ ...draft, protocol })}
                  options={PROTOCOLS}
                  value={draft.protocol}
                />

                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-3">
                  <Field>
                    <FieldLabel htmlFor="providerId">Name</FieldLabel>
                    <Input
                      id="providerId"
                      onChange={(event) =>
                        setDraft({ ...draft, providerId: event.target.value })
                      }
                      placeholder="company-okta"
                      required
                      value={draft.providerId}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="domain">Email domain</FieldLabel>
                    <Input
                      id="domain"
                      onChange={(event) =>
                        setDraft({ ...draft, domain: event.target.value })
                      }
                      placeholder="company.example"
                      required
                      value={draft.domain}
                    />
                  </Field>
                  {/* Said out loud because it is the field that decides who this applies to. */}
                  <FieldDescription className="sm:col-span-2 sm:-mt-1">
                    Anybody with an address at this domain signs in here.
                    Separate several with commas.
                  </FieldDescription>
                </div>

                <Field>
                  <FieldLabel htmlFor="issuer">Issuer</FieldLabel>
                  <Input
                    id="issuer"
                    onChange={(event) =>
                      setDraft({ ...draft, issuer: event.target.value })
                    }
                    placeholder="https://company.okta.com"
                    required
                    type="url"
                    value={draft.issuer}
                  />
                </Field>

                {draft.protocol === "saml" ? (
                  <>
                    <Field>
                      <FieldLabel htmlFor="entryPoint">Sign-on URL</FieldLabel>
                      <Input
                        id="entryPoint"
                        onChange={(event) =>
                          setDraft({ ...draft, entryPoint: event.target.value })
                        }
                        placeholder="https://company.okta.com/app/.../sso/saml"
                        required
                        type="url"
                        value={draft.entryPoint}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="metadata">Metadata XML</FieldLabel>
                      <FieldDescription>
                        The file from your identity team. It includes the
                        signing certificate.
                      </FieldDescription>
                      <Textarea
                        className="max-h-48 min-h-28 font-mono text-xs leading-relaxed md:text-xs"
                        id="metadata"
                        onChange={(event) =>
                          setDraft({ ...draft, metadata: event.target.value })
                        }
                        placeholder="<EntityDescriptor …>"
                        required
                        rows={6}
                        spellCheck={false}
                        value={draft.metadata}
                      />
                    </Field>
                  </>
                ) : (
                  <>
                    <Field>
                      <FieldLabel htmlFor="clientId">Client ID</FieldLabel>
                      <Input
                        id="clientId"
                        onChange={(event) =>
                          setDraft({ ...draft, clientId: event.target.value })
                        }
                        required
                        value={draft.clientId}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="clientSecret">
                        Client secret
                      </FieldLabel>
                      <Input
                        autoComplete="off"
                        id="clientSecret"
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            clientSecret: event.target.value,
                          })
                        }
                        required
                        type="password"
                        value={draft.clientSecret}
                      />
                    </Field>
                  </>
                )}
              </FieldGroup>
            </form>
            {/*
                Here as well as on the page behind, because while this is open the page behind it is
                not visible. A registration refused by the identity provider or by Better Auth left
                the dialog sitting there unchanged, which reads as the button not working.
              */}
            {register.error ? (
              <InsetNotice className="mt-4">
                {register.error.message}
              </InsetNotice>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setOpen(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={register.isPending}
              form={formId}
              size="sm"
              type="submit"
            >
              {register.isPending ? "Adding…" : "Add provider"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function IdentityProvidersPageInEveryEdition() {
  return (
    <TeamPage
      description="Configure your company’s SAML or OpenID Connect provider. Email domains determine which provider people use to sign in."
      more="Here, nobody signs in."
      title="Identity providers"
    >
      <IdentityProvidersPage />
    </TeamPage>
  );
}
