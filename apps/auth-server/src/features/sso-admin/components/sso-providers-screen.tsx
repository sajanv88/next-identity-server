import { BuildingIcon, ChevronRightIcon } from "@nuvui/icons";
import {
  Badge,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@nuvui/react";
import type { SsoProviderSummary } from "@repo/db";
import Link from "next/link";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { listProvidersForAdmin, ssoProviderPath } from "../server/providers";
import { AddProviderDialog } from "./add-provider-dialog/add-provider-dialog";

const PROTOCOLS = { oidc: "OpenID Connect", saml: "SAML" } as const;

function accountsText(count: number): string {
  if (count === 0) return "No accounts yet";
  return count === 1 ? "1 account" : `${count} accounts`;
}

export function ProviderStatus({
  provider,
}: {
  provider: Pick<SsoProviderSummary, "disabled" | "domainVerified" | "enforced">;
}) {
  if (provider.disabled) return <Badge>Disabled</Badge>;
  if (!provider.domainVerified) return <Badge intent="warning">Domains not verified</Badge>;
  return provider.enforced ? (
    <Badge intent="primary">Required</Badge>
  ) : (
    <Badge intent="success">On</Badge>
  );
}

/** /admin/sso: the companies whose people sign in through their own identity provider. */
export async function SsoProvidersScreen() {
  const providers = await listProvidersForAdmin();
  return (
    <>
      <PageHeader
        title="Single sign-on"
        description="Companies whose people sign in through their own identity provider."
        // Always here, never in the empty state: adding the first provider refreshes the page
        // into the list, and a dialog in the empty state would go with it, its answer unseen.
        action={<AddProviderDialog />}
      />
      {providers.length > 0 ? (
        <ItemGroup variant="outline" aria-label="Identity providers">
          {providers.map((provider) => (
            <Item key={provider.providerId} asChild>
              <Link href={ssoProviderPath(provider.providerId)}>
                <ItemContent>
                  <ItemTitle>{provider.name}</ItemTitle>
                  <ItemDescription>
                    {PROTOCOLS[provider.protocol]} · {provider.domains.join(", ")} ·{" "}
                    {accountsText(provider.accounts)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ProviderStatus provider={provider} />
                  <ChevronRightIcon size={16} aria-hidden="true" />
                </ItemActions>
              </Link>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Empty>
          <EmptyMedia>
            <BuildingIcon />
          </EmptyMedia>
          <EmptyTitle asChild>
            <h2>No identity providers yet</h2>
          </EmptyTitle>
          <EmptyDescription>
            Add a company's identity provider with New provider, and people with its email domains
            sign in through it instead of with a password.
          </EmptyDescription>
        </Empty>
      )}
    </>
  );
}
