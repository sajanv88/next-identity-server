import { BriefcaseIcon } from "@nuvui/icons";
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
import type { OrganizationSummary } from "@repo/db";
import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Fragment } from "react";
import * as v from "valibot";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { PageNumberSchema } from "@/shared/validation/paging";
import { listOrganizationsForAdmin, ORGANIZATIONS_PATH } from "../server/organizations";

/** The address of a page of the list; page 1 is the list's own. */
function organizationsPageHref(page: number) {
  return page > 1
    ? (`${ORGANIZATIONS_PATH}?page=${page}` as const)
    : (ORGANIZATIONS_PATH as typeof ORGANIZATIONS_PATH);
}

function domainsText(domains: OrganizationSummary["domains"]): string {
  if (domains.length === 0) return "No domains";
  return domains
    .map(({ domain, verified }) => `${domain} (${verified ? "verified" : "not verified"})`)
    .join(", ");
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

/**
 * /admin/organizations: the companies this server knows, read only. Their members and roles
 * are the platform's; here are their domains and their company sign-in. Checks the admin itself.
 * `page` is the list's `?page=`, as the URL has it.
 */
export async function OrganizationsScreen({ page }: { page: string | string[] | undefined }) {
  const requested = v.parse(PageNumberSchema, page);
  const { organizations, ...pages } = await listOrganizationsForAdmin(requested);
  if (pages.page !== requested) redirect(organizationsPageHref(pages.page));
  return (
    <>
      <PageHeader
        title="Organizations"
        description="Customer companies: the email domains each has proven it owns, and its company sign-in. Their members and roles are kept in the platform."
      />
      {organizations.length > 0 ? (
        <>
          <ItemGroup variant="outline" aria-label="Organizations">
            {organizations.map((organization) => (
              <Item key={organization.id}>
                <ItemContent>
                  <ItemTitle>{organization.name}</ItemTitle>
                  <ItemDescription>{domainsText(organization.domains)}</ItemDescription>
                  <ItemDescription>
                    <Providers providers={organization.providers} />
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {organization.createdByClient ? (
                    <Badge variant="outline">From the platform</Badge>
                  ) : (
                    <Badge variant="outline">Made with its SSO provider</Badge>
                  )}
                </ItemActions>
              </Item>
            ))}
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
