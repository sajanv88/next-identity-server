import { BriefcaseIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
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
import type { OrganizationSummary } from "@repo/db";
import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Fragment } from "react";
import * as v from "valibot";
import { getAuth } from "@/shared/auth/auth";
import { type DirectoryToken, directoryBaseUrl } from "@/shared/auth/directory-tokens";
import { env } from "@/shared/config/env";
import {
  MakeDirectoryToken,
  RevokeDirectoryToken,
} from "@/shared/ui/directory-token/directory-token";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { PageNumberSchema } from "@/shared/validation/paging";
import { makeDirectoryTokenAction, revokeDirectoryTokenAction } from "../actions/organizations";
import {
  listOrganizationsForAdmin,
  ORGANIZATIONS_PATH,
  type PlatformView,
  platformView,
} from "../server/organizations";
import { EndSetupLinksButton } from "./end-setup-links-button";
import { PlatformForm } from "./platform-form/platform-form";
import { RemoveDomainButton } from "./remove-domain-button";
import "./organizations-screen.scss";

/** The address of a page of the list; page 1 is the list's own. */
function organizationsPageHref(page: number) {
  return page > 1
    ? (`${ORGANIZATIONS_PATH}?page=${page}` as const)
    : (ORGANIZATIONS_PATH as typeof ORGANIZATIONS_PATH);
}

/** Its domains, each with its status and a deployment admin's way to take it away. */
function Domains({ organization }: { organization: OrganizationSummary }) {
  if (organization.domains.length === 0) return <ItemDescription>No domains</ItemDescription>;
  return (
    <ul className="organizations-screen__domains" aria-label={`${organization.name}'s domains`}>
      {organization.domains.map(({ domain, verified }) => (
        <li key={domain} className="organizations-screen__domain">
          <span className="organizations-screen__domain-name">{domain}</span>
          {verified ? (
            <Badge intent="success">Verified</Badge>
          ) : (
            <Badge intent="warning">Not verified</Badge>
          )}
          <RemoveDomainButton
            organizationId={organization.id}
            organizationName={organization.name}
            domain={domain}
          />
        </li>
      ))}
    </ul>
  );
}

/** Its SSO providers, each a link to its page: a plain row may hold links, a link row may not. */
function Providers({ providers }: { providers: OrganizationSummary["providers"] }) {
  if (providers.length === 0) return <>No single sign-on</>;
  return (
    <>
      Signs in through{" "}
      {providers.map((provider, index) => (
        <Fragment key={provider.providerId}>
          {index > 0 ? ", " : null}
          <Link href={`/admin/sso/${provider.providerId}` as Route}>{provider.name}</Link>
          {provider.disabled ? " (off)" : null}
        </Fragment>
      ))}
    </>
  );
}

const CLIENTS_PAGE = "/admin/clients" as Route;

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/** Whether its directory sync has a token in force, and when the IdP last used it. */
function DirectorySyncBadge({ token }: { token: DirectoryToken }) {
  return (
    <Badge variant="outline" title={`Token works until ${day.format(token.expiresAt)} UTC`}>
      {token.lastUsedAt
        ? `Directory sync, last used ${day.format(token.lastUsedAt)}`
        : "Directory sync, not used yet"}
    </Badge>
  );
}

/** Its directory sync's token: make one, replace it, or revoke it, for support. */
function DirectorySync({
  organization,
  token,
}: {
  organization: OrganizationSummary;
  token: DirectoryToken | null;
}) {
  return (
    <>
      <MakeDirectoryToken
        make={makeDirectoryTokenAction.bind(null, organization.id)}
        url={directoryBaseUrl(env().betterAuthUrl)}
        organizationName={organization.name}
        replacing={token !== null}
        size="sm"
      />
      {token ? (
        <RevokeDirectoryToken
          revoke={revokeDirectoryTokenAction.bind(null, organization.id)}
          organizationName={organization.name}
          size="sm"
        />
      ) : null}
    </>
  );
}

/** Why the chosen client can't use the organization API yet, if it can't. */
function platformProblems({ current, candidates }: PlatformView): string[] {
  if (current === null) return [];
  const chosen = candidates.find((client) => client.clientId === current);
  if (!chosen) return ["It isn't a service the admins made any more."];
  return [
    ...(chosen.disabled ? ["It's disabled."] : []),
    ...(chosen.linked ? [] : ["It can't ask for tokens for the management API."]),
    ...(chosen.missingScopes.length > 0
      ? [`It isn't given ${chosen.missingScopes.join(" and ")}.`]
      : []),
  ];
}

/** Which service is the platform, when the deployment serves the organization API. */
async function PlatformSection() {
  const { oauth } = env();
  if (!oauth.organizationApi || !oauth.managementResource) {
    return (
      <Alert intent="info" role="note">
        <AlertTitle>The organization API is off</AlertTitle>
        <AlertDescription>
          The deployment turns it on with ORGANIZATION_API=true and MANAGEMENT_API=true. Then you
          choose here which service is your platform.
        </AlertDescription>
      </Alert>
    );
  }
  const view = await platformView(oauth.managementResource);
  const problems = platformProblems(view);
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>The platform</h2>
        </CardTitle>
        <CardDescription>
          The one service that may use the organization API: it creates organizations, sets their
          domains and manages the accounts at them.
        </CardDescription>
      </CardHeader>
      <CardContent className="organizations-screen__platform">
        {problems.length > 0 ? (
          <Alert intent="warning">
            <AlertTitle>The platform can't use the organization API yet</AlertTitle>
            <AlertDescription>
              {problems.join(" ")} Change that on <Link href={CLIENTS_PAGE}>OIDC clients</Link>.
            </AlertDescription>
          </Alert>
        ) : null}
        {view.candidates.length > 0 ? (
          <PlatformForm {...view} />
        ) : (
          <p className="organizations-screen__note">
            There's no service yet. Add one on <Link href={CLIENTS_PAGE}>OIDC clients</Link>, with
            the management API and the organizations:manage and organizations:accounts scopes, then
            choose it here.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * /admin/organizations: the companies this server knows, read only. Their members and roles
 * are the platform's; here are their domains and their company sign-in. Checks the admin itself.
 * `page` is the list's `?page=`, as the URL has it.
 */
export async function OrganizationsScreen({ page }: { page: string | string[] | undefined }) {
  const requested = v.parse(PageNumberSchema, page);
  const { organizations, directory, ...pages } = await listOrganizationsForAdmin(
    requested,
    env().scim ? getAuth().api : undefined,
  );
  if (pages.page !== requested) redirect(organizationsPageHref(pages.page));
  return (
    <>
      <PageHeader
        title="Organizations"
        description="Customer companies: the email domains each has proven it owns, and its company sign-in. Their members and roles are kept in the platform."
      />
      <PlatformSection />
      {organizations.length > 0 ? (
        <>
          <ItemGroup variant="outline" aria-label="Organizations">
            {organizations.map((organization) => {
              const token = directory?.get(organization.id) ?? null;
              return (
                <Item key={organization.id}>
                  <ItemContent>
                    <ItemTitle>{organization.name}</ItemTitle>
                    <ItemDescription>
                      <Providers providers={organization.providers} />
                    </ItemDescription>
                    <Domains organization={organization} />
                    <div className="organizations-screen__badges">
                      {organization.requireSso ? (
                        <Badge
                          intent="primary"
                          title="Its people at its domains sign in through its SSO"
                        >
                          Requires single sign-on
                        </Badge>
                      ) : null}
                      {organization.requireTwoFactor ? (
                        <Badge
                          intent="primary"
                          title="Its people at its domains must have two-factor, unless they use its SSO"
                        >
                          Requires two-factor
                        </Badge>
                      ) : null}
                      {organization.createdByClient ? (
                        <Badge variant="outline">From the platform</Badge>
                      ) : (
                        <Badge variant="outline">Made with its SSO provider</Badge>
                      )}
                      {token ? <DirectorySyncBadge token={token} /> : null}
                    </div>
                  </ItemContent>
                  <ItemActions className="organizations-screen__actions">
                    {organization.createdByClient ? (
                      <EndSetupLinksButton
                        organizationId={organization.id}
                        organizationName={organization.name}
                      />
                    ) : null}
                    {directory ? <DirectorySync organization={organization} token={token} /> : null}
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
          {pages.pageCount > 1 ? (
            <ListPagination {...pages} things="organizations" hrefFor={organizationsPageHref} />
          ) : null}
        </>
      ) : (
        <Empty>
          <EmptyMedia>
            <BriefcaseIcon />
          </EmptyMedia>
          <EmptyTitle asChild>
            <h2>No organizations yet</h2>
          </EmptyTitle>
          <EmptyDescription>
            An organization appears here when an admin adds a company's identity provider on Single
            sign-on, or when the platform adds one.
          </EmptyDescription>
        </Empty>
      )}
    </>
  );
}
