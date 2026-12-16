import { IconKey, IconPlug, IconPlus, IconSparkles } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { useConfirm } from "@/components/liquid";
import {
  InlineNotice,
  PrimaryAction,
  StatusPill,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { revokeCredentialMutationOptions } from "@/lib/credentials/mutations";
import { credentialListQueryOptions } from "@/lib/credentials/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { queryClient } from "@/query-client";

/** What a provider is called, where the stored name is the id a model key is filed under. */
const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
};

/**
 * Admin's keys and tokens for this deployment. The personal edition shows the same list as the
 * Vault's Keys section (`components/vault/vault-page.tsx`).
 */
export function CredentialsPage() {
  const paths = useManagePaths();
  // A key, as the personal edition's Vault and its Add key page call it, wherever this page shows.
  const noun = paths.edition === "personal" ? "key" : "credential";
  // The list's own read, shared by its key: only to know whether the list is empty.
  const credentials = useQuery(credentialListQueryOptions());
  // Its own screen, `credentials_.new.tsx`, which says why the form is not on this page.
  const add = (
    <PrimaryAction asChild>
      <Link {...paths.newCredential()}>
        <IconPlus aria-hidden="true" className="size-4" />
        Add {noun}
      </Link>
    </PrimaryAction>
  );
  return (
    <PageShell
      // The page's one primary action. An empty list offers it in the empty state instead.
      action={credentials.data?.length === 0 ? undefined : add}
      description="Manage this deployment’s keys and tokens. Saved secrets cannot be viewed again."
      title={paths.credentialsLabel}
    >
      <PageSection title={`Saved ${noun}s`}>
        <CredentialsList emptyAction={add} />
      </PageSection>
    </PageShell>
  );
}

/**
 * The saved keys and tokens, each with Revoke, or an empty state that offers to add one.
 *
 * `emptyAction` is the button the empty state offers. A page whose header would hold the same
 * button passes its primary action here and drops it from the header; without it the empty state
 * draws a plain Add button, for a page that has a primary action of its own.
 */
export function CredentialsList({
  emptyAction,
}: {
  emptyAction?: ReactNode;
} = {}) {
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  const noun = personal ? "key" : "credential";
  const credentials = useQuery(credentialListQueryOptions());
  const revokeCredential = useMutation(
    revokeCredentialMutationOptions(queryClient),
  );
  /* Revoking can't be taken back and whatever signs in with the key stops at once, so it is asked. */
  const { confirm, dialog } = useConfirm();
  const revoke = async (id: string, name: string) => {
    const yes = await confirm({
      title: `Revoke ${name}?`,
      description: personal
        ? "Anything that signs in with this key stops working at once. You can't undo this, but you can add a new key."
        : "Anything that signs in with this credential stops working at once. You can't undo this, but you can add a new credential.",
      confirmLabel: "Revoke",
      tone: "destructive",
    });
    if (yes) revokeCredential.mutate(id);
  };

  if (credentials.isPending)
    return <LoadingRows label={`Loading ${noun}s`} rows={3} />;
  if (credentials.error)
    return (
      <InlineNotice
        className="mt-3"
        onRetry={() => void credentials.refetch()}
        retrying={credentials.isRefetching}
        title={`Couldn't load ${noun}s`}
      >
        Check your connection, then try again.
      </InlineNotice>
    );
  if (credentials.data.length === 0)
    return (
      <PageEmpty
        action={
          emptyAction ?? (
            <Button
              render={(props) => <Link {...props} {...paths.newCredential()} />}
              size="sm"
              variant="secondary"
            >
              <IconPlus />
              Add {noun}
            </Button>
          )
        }
        icon={IconKey}
        title={`No ${noun}s yet`}
      >
        {personal
          ? "Keys and tokens for your models and apps are kept here."
          : "Keys and tokens for models and connectors are kept here."}
      </PageEmpty>
    );
  return (
    <>
      {revokeCredential.error ? (
        <InlineNotice className="mt-3">
          Couldn't revoke the {noun}. Try again.
        </InlineNotice>
      ) : null}
      <PageRows>
        {credentials.data.map((credential, index) => (
          <StaggerItem index={index} key={credential.id}>
            <Item size="sm">
              <ItemMedia variant="icon">
                {credential.kind === "model" ? <IconSparkles /> : <IconPlug />}
              </ItemMedia>
              <ItemContent className="min-w-0">
                {/* The status rides the name's line, so a phone row is two lines and one button. */}
                <div className="flex min-w-0 flex-row items-center gap-2">
                  <ItemTitle className="min-w-0">
                    <span
                      className="truncate"
                      title={
                        PROVIDER_NAMES[credential.provider] ??
                        credential.provider
                      }
                    >
                      {PROVIDER_NAMES[credential.provider] ??
                        credential.provider}
                    </span>
                  </ItemTitle>
                  <StatusPill
                    dot={!credential.revokedAt}
                    tone={credential.revokedAt ? "neutral" : "success"}
                  >
                    {credential.revokedAt ? "Revoked" : "Active"}
                  </StatusPill>
                </div>
                <ItemDescription className="line-clamp-1 break-all">
                  {credential.kind === "model" ? "Model key" : "Connector key"}{" "}
                  · {credential.keyId}
                </ItemDescription>
              </ItemContent>
              {/* A revoked key stays listed and has nothing left to do, so it offers nothing. */}
              {credential.revokedAt ? null : (
                <ItemActions>
                  <Button
                    aria-label={`Revoke ${PROVIDER_NAMES[credential.provider] ?? credential.provider} ${credential.keyId}`}
                    disabled={revokeCredential.isPending}
                    onClick={() =>
                      void revoke(
                        credential.id,
                        `${PROVIDER_NAMES[credential.provider] ?? credential.provider} ${credential.keyId}`,
                      )
                    }
                    size="sm"
                    variant="outline"
                  >
                    Revoke
                  </Button>
                </ItemActions>
              )}
            </Item>
            {index !== credentials.data.length - 1 && <Separator />}
          </StaggerItem>
        ))}
      </PageRows>
      {dialog}
    </>
  );
}
