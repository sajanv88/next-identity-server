import { OIDC_SCOPES } from "./auth-config";

type GrantType = "authorization_code" | "client_credentials" | "refresh_token";

/**
 * What every app that signs people in is registered with, whoever registers it (the admin
 * screen, the seed, the provisioning script): the code flow with PKCE required, refresh
 * tokens, the OpenID Connect scopes plus any API scopes it was given, and RP-initiated logout:
 * the app may send someone to the end-session endpoint to sign out here too, and its ID
 * tokens carry the `sid` that request names. Without it the plugin refuses that request.
 */
export function oidcClientDefaults(apiScopes: readonly string[] = []) {
  const grantTypes: GrantType[] = ["authorization_code", "refresh_token"];
  const responseTypes: "code"[] = ["code"];
  return {
    grant_types: grantTypes,
    response_types: responseTypes,
    require_pkce: true,
    enable_end_session: true,
    scope: [...OIDC_SCOPES, ...apiScopes].join(" "),
  };
}

/**
 * A service that calls APIs as itself (a job, a queue consumer): client credentials only,
 * always with a secret, no redirect URIs and no user. `scopes` is the ceiling of what its
 * tokens may carry; the token request picks from it.
 */
export function machineClientDefaults(scopes: readonly string[]) {
  const grantTypes: GrantType[] = ["client_credentials"];
  return {
    grant_types: grantTypes,
    token_endpoint_auth_method: "client_secret_basic" as const,
    scope: scopes.join(" "),
    client_credentials_scopes: [...scopes],
  };
}

/**
 * The mark `pnpm clients:provision` keeps in the metadata of the clients it made. It writes
 * them whole on every run, so the admin screen leaves them to the file.
 */
export const PROVISIONED_BY = "clients:provision";

export function isProvisioned(metadata: Record<string, unknown> | null): boolean {
  return metadata?.provisioned_by === PROVISIONED_BY;
}
