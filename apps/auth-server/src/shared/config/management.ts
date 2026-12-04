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
