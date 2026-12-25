import "server-only";
import {
  countOrganizations,
  countPlatformOrganizations,
  db,
  type Executor,
  endOrganizationSetupLinks,
  getOrganization,
  getPlatformClientId,
  listAdminServiceClients,
  listOrganizations,
  type OrganizationSummary,
  recordOrganizationAction,
  removeOrganizationDomain,
  setPlatformClient,
} from "@repo/db";
import {
  type DirectoryApi,
  type DirectoryToken,
  DirectoryTokenRace,
  directoryToken,
  issueDirectoryToken,
  revokeDirectoryToken,
} from "@/shared/auth/directory-tokens";
import type { PlatformClient } from "@/shared/auth/platform-client";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { ORGANIZATION_DIRECTORY_SCOPE, ORGANIZATION_SCOPES } from "@/shared/config/management";
import { type PageWindow, pageOffset, pageWindow } from "@/shared/validation/paging";

export const ORGANIZATIONS_PATH = "/admin/organizations";

/** Organizations a page of the list shows. */
export const ORGANIZATIONS_PER_PAGE = 10;

export type OrganizationsPage = PageWindow & {
  organizations: OrganizationSummary[];
  /** With SCIM=true: each one's directory sync token in force, or null. */
  directory: Map<string, DirectoryToken | null> | undefined;
};

/**
 * One page of the list, newest first. A page past the end is the last one, so the caller can
 * send the browser there. Checks the admin session itself.
 */
export async function listOrganizationsForAdmin(
  page: number,
  api?: DirectoryApi,
): Promise<OrganizationsPage> {
  await requireAdmin(ORGANIZATIONS_PATH);
  const window = pageWindow(page, await countOrganizations(db), ORGANIZATIONS_PER_PAGE);
  const organizations = await listOrganizations(db, {
    limit: ORGANIZATIONS_PER_PAGE,
    offset: pageOffset(window),
  });
  const directory = api
    ? await directoryTokens(
        api,
        organizations.map((organization) => organization.id),
      )
    : undefined;
  return { ...window, organizations, directory };
}

/**
 * A deployment admin's emergency brake: takes a domain off an organization (a wrong or disputed
 * claim). Its accounts stop being managed by it at once, and its SSO providers stop signing
 * people in there. Recorded in the organization's history.
 */
export async function removeDomainClaim(
  deps: { db: Executor; actorUserId: string },
  input: { organizationId: string; domain: string },
): Promise<{ kind: "removed" | "not-found" }> {
  if (!(await removeOrganizationDomain(deps.db, input.organizationId, input.domain))) {
    return { kind: "not-found" };
  }
  await recordOrganizationAction(deps.db, {
    organizationId: input.organizationId,
    action: "organization.domain_remove",
    actor: { userId: deps.actorUserId },
    detail: input.domain,
  });
  return { kind: "removed" };
}

/**
 * Ends every setup link of the organization and the setup sessions they started: a
 * deployment admin stopping a setup. Recorded, with how many were live.
 */
export async function endSetupLinks(
  deps: { db: Executor; actorUserId: string },
  organizationId: string,
): Promise<{ ended: number }> {
  const ended = await endOrganizationSetupLinks(deps.db, organizationId);
  await recordOrganizationAction(deps.db, {
    organizationId,
    action: "organization.setup_links_end",
    actor: { userId: deps.actorUserId },
    detail: String(ended),
  });
  return { ended };
}

/** A service client an admin may make the platform, and what it lacks to use the API. */
export type PlatformCandidate = {
  clientId: string;
  name: string;
  disabled: boolean;
  /** The organization scopes it isn't given. */
  missingScopes: string[];
  /** Whether it may ask tokens for the management API, where the organization API is. */
  linked: boolean;
};

export type PlatformView = {
  /** The chosen client; null while none is. */
  current: string | null;
  candidates: PlatformCandidate[];
  /** How many organizations the platform made: they go with it to another client. */
  organizations: number;
};

/** Who the platform is, and who it could be. Checks the admin session itself. */
export async function platformView(managementResource: string): Promise<PlatformView> {
  await requireAdmin(ORGANIZATIONS_PATH);
  const [current, services, organizations] = await Promise.all([
    getPlatformClientId(db),
    listAdminServiceClients(db),
    countPlatformOrganizations(db),
  ]);
  return {
    current,
    organizations,
    candidates: services.map((client) => ({
      clientId: client.clientId,
      name: client.name ?? client.clientId,
      disabled: client.disabled,
      missingScopes: [
        ...Object.values(ORGANIZATION_SCOPES),
        ...(env().scim ? [ORGANIZATION_DIRECTORY_SCOPE] : []),
      ].filter((scope) => !client.scopes?.includes(scope)),
      linked: client.resources.includes(managementResource),
    })),
  };
}

/**
 * Makes a service the admins made the platform, or none. The platform's organizations move to
 * it (recorded in each one's history), and this process reads it at once, others within 30
 * seconds.
 */
export async function choosePlatform(
  deps: { db: Executor; actorUserId: string; platformClient: PlatformClient },
  clientId: string | null,
): Promise<{ kind: "chosen"; moved: number } | { kind: "not-a-service" }> {
  if (clientId !== null) {
    const services = await listAdminServiceClients(deps.db);
    const service = services.find((client) => client.clientId === clientId);
    if (!service || service.disabled) return { kind: "not-a-service" };
  }
  const { moved } = await setPlatformClient(deps.db, { clientId, updatedBy: deps.actorUserId });
  deps.platformClient.clear();
  return { kind: "chosen", moved };
}

export type DirectoryDeps = { db: Executor; api: DirectoryApi; actorUserId: string };

/** The token in force for each of these organizations, for the list. */
export async function directoryTokens(
  api: DirectoryApi,
  organizationIds: readonly string[],
): Promise<Map<string, DirectoryToken | null>> {
  const tokens = await Promise.all(organizationIds.map((id) => directoryToken(api, id)));
  return new Map(organizationIds.map((id, index) => [id, tokens[index] ?? null]));
}

/**
 * A deployment admin's directory sync token for an organization, for support: any earlier one
 * stops working. Recorded in its history.
 */
export async function makeDirectoryToken(
  deps: DirectoryDeps,
  organizationId: string,
): Promise<
  { kind: "made"; token: string; expiresAt: Date } | { kind: "not-found" } | { kind: "race" }
> {
  if (!(await getOrganization(deps.db, organizationId))) return { kind: "not-found" };
  let issued: Awaited<ReturnType<typeof issueDirectoryToken>>;
  try {
    issued = await issueDirectoryToken(deps.api, organizationId, `user:${deps.actorUserId}`);
  } catch (error) {
    if (error instanceof DirectoryTokenRace) return { kind: "race" };
    throw error;
  }
  await recordOrganizationAction(deps.db, {
    organizationId,
    action: issued.replaced ? "organization.scim_token_rotate" : "organization.scim_token_create",
    actor: { userId: deps.actorUserId },
  });
  return { kind: "made", token: issued.token, expiresAt: issued.expiresAt };
}

/** Stops an organization's directory sync token, for an admin. Recorded when there was one. */
export async function revokeOrganizationDirectoryToken(
  deps: DirectoryDeps,
  organizationId: string,
): Promise<{ revoked: boolean }> {
  const revoked = await revokeDirectoryToken(deps.api, organizationId, `user:${deps.actorUserId}`);
  if (revoked) {
    await recordOrganizationAction(deps.db, {
      organizationId,
      action: "organization.scim_token_revoke",
      actor: { userId: deps.actorUserId },
    });
  }
  return { revoked };
}
