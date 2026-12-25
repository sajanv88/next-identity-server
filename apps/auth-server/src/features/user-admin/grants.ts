import type { OAuthGrant } from "@repo/db";
import type { GrantRow } from "./types";

/** OpenID Connect's own scopes say nothing an admin needs here: the API scopes do. */
const IDENTITY_SCOPES = new Set(["openid", "profile", "email", "offline_access"]);

export function toGrantRow(grant: OAuthGrant): GrantRow {
  return {
    userId: grant.userId,
    name: grant.name.trim() || grant.email,
    email: grant.email,
    clientId: grant.clientId,
    app: grant.clientName ?? grant.clientId,
    scopes: grant.scopes.filter((scope) => !IDENTITY_SCOPES.has(scope)).sort(),
    apis: [...grant.resources].sort(),
    grantedAt: grant.grantedAt.toISOString(),
    lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    offline: grant.offline,
  };
}
