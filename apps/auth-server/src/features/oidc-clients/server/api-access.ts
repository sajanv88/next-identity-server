import { OIDC_SCOPES } from "@/shared/auth/auth-config";
import type { OAuthApiConfig } from "@/shared/config/env-schema";
import { isServiceOnlyScope } from "@/shared/config/management";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { ApiChoices, ClientKind } from "../types";

// Which APIs (OAUTH_RESOURCES) and API scopes (OAUTH_API_SCOPES) a client made on the admin
// screen may have. The same rules as the provisioning file's (scripts/provision-core.ts): only
// what the server offers now, and the management API only for a service, as no person may hold
// a token for it. The same goes for the organization API's scopes.

const isManagementScope = isServiceOnlyScope;

/** What the form offers, in the order the settings list them. */
export function apiChoices(oauth: OAuthApiConfig): ApiChoices {
  return {
    apis: oauth.resources.map((identifier) => ({
      identifier,
      mcp: oauth.mcpResources.includes(identifier),
      management: identifier === oauth.managementResource,
    })),
    scopes: oauth.apiScopes.map((name) => ({ name, management: isManagementScope(name) })),
  };
}

/** A client's API scopes: its scopes without the OpenID Connect ones every app has. */
export function apiScopesOf(scopes: readonly string[] | null): string[] {
  const oidc: readonly string[] = OIDC_SCOPES;
  return (scopes ?? []).filter((scope) => !oidc.includes(scope));
}

/** What's wrong with the picked APIs and scopes, by field; empty when nothing is. */
export function apiAccessProblems(
  kind: ClientKind,
  picked: { apis: readonly string[]; scopes: readonly string[] },
  oauth: OAuthApiConfig,
): FieldErrors<"apis" | "scopes"> {
  const errors: FieldErrors<"apis" | "scopes"> = {};
  const reload = "Reload the page: the server's settings have changed since it was loaded.";
  if (picked.apis.some((api) => !oauth.resources.includes(api))) errors.apis = reload;
  else if (
    kind !== "service" &&
    oauth.managementResource !== undefined &&
    picked.apis.includes(oauth.managementResource)
  ) {
    errors.apis = "The management API is for services only: no person may hold its tokens.";
  }
  if (picked.scopes.some((scope) => !oauth.apiScopes.includes(scope))) errors.scopes = reload;
  else if (kind !== "service" && picked.scopes.some(isManagementScope)) {
    errors.scopes = "Management scopes are for services only: no person may hold them.";
  }
  return errors;
}
