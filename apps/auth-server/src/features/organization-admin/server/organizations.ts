import "server-only";
import { countOrganizations, db, listOrganizations, type OrganizationSummary } from "@repo/db";
import { requireAdmin } from "@/shared/auth/session";
import { type PageWindow, pageOffset, pageWindow } from "@/shared/validation/paging";

export const ORGANIZATIONS_PATH = "/admin/organizations";

/** Organizations a page of the list shows. */
export const ORGANIZATIONS_PER_PAGE = 10;

export type OrganizationsPage = PageWindow & { organizations: OrganizationSummary[] };

/**
 * One page of the list, newest first. A page past the end is the last one, so the caller can
 * send the browser there. Checks the admin session itself.
 */
export async function listOrganizationsForAdmin(page: number): Promise<OrganizationsPage> {
  await requireAdmin(ORGANIZATIONS_PATH);
  const window = pageWindow(page, await countOrganizations(db), ORGANIZATIONS_PER_PAGE);
  const organizations = await listOrganizations(db, {
    limit: ORGANIZATIONS_PER_PAGE,
    offset: pageOffset(window),
  });
  return { ...window, organizations };
}
