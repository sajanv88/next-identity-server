// The management API's name and scopes (MANAGEMENT_API=true; shared/auth/management-api.ts):
// here, beside the settings, because env() adds them to the OAuth configuration.

/** Where the API is under /api/auth. Its resource identifier is that URL. */
export const MANAGEMENT_PATH = "/management";

/** The management API's resource identifier (RFC 8707): the `aud` of its tokens. */
export function managementResource(betterAuthUrl: string): string {
  return `${betterAuthUrl.replace(/\/+$/, "")}/api/auth${MANAGEMENT_PATH}`;
}

/** Where admins decide what services asked for: the requests screen. */
export const MANAGEMENT_REQUESTS_PAGE = "/admin/requests";

/** Reading accounts, and acting on them. `manage` doesn't imply `read`: give both. */
export const MANAGEMENT_SCOPES = {
  read: "management:users.read",
  manage: "management:users.manage",
} as const;

/** The scope prefix the management API keeps for itself: OAUTH_API_SCOPES can't use it. */
export const MANAGEMENT_SCOPE_PREFIX = "management:";

/**
 * The organization API's scopes (ORGANIZATION_API=true; shared/auth/organization-api.ts), on
 * the management API's resource, for the platform's own client only (chosen by an admin).
 * `manage` changes organizations and their domains; `accounts` acts on their managed accounts.
 */
export const ORGANIZATION_SCOPES = {
  manage: "organizations:manage",
  accounts: "organizations:accounts",
} as const;

export const ORGANIZATION_SCOPE_PREFIX = "organizations:";

/** The platform's say over an organization's directory sync token, with SCIM=true. */
export const ORGANIZATION_DIRECTORY_SCOPE = "organizations:directory";

/** Where the organization API is, under the management API. */
export const ORGANIZATIONS_API_PATH = `${MANAGEMENT_PATH}/organizations`;

/**
 * Scopes only a service's own token may carry: no person may hold one, OAUTH_API_SCOPES can't
 * use them, and only machine clients are given them.
 */
export function isServiceOnlyScope(scope: string): boolean {
  return scope.startsWith(MANAGEMENT_SCOPE_PREFIX) || scope.startsWith(ORGANIZATION_SCOPE_PREFIX);
}
