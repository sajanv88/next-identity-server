import { getOAuthProviderApi, type OAuthOptions, type Scope } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import * as v from "valibot";

// What the APIs this server serves to services share (the management API, the organization
// API): who's calling, from a service's own Bearer token, and the shape of their refusals.

function audiences(aud: unknown): string[] {
  if (typeof aud === "string") return [aud];
  return Array.isArray(aud) ? aud.filter((item): item is string => typeof item === "string") : [];
}

/** A Bearer challenge (RFC 6750) naming the scope the call needs. */
function challenge(
  status: "UNAUTHORIZED" | "FORBIDDEN",
  error: "invalid_token" | "insufficient_scope",
  description: string,
  scope: string,
): APIError {
  return new APIError(
    status,
    { error, error_description: description },
    {
      "WWW-Authenticate": `Bearer error="${error}", error_description="${description}", scope="${scope}"`,
      "Cache-Control": "no-store",
    },
  );
}

export function refuse(
  status: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "TOO_MANY_REQUESTS",
  error: string,
  description: string,
) {
  return new APIError(status, { error, error_description: description });
}

/** The provider's own options, as its token endpoint validates tokens with them. */
function providerOptions(context: { getPlugin: (id: string) => unknown }): OAuthOptions<Scope[]> {
  const provider = context.getPlugin("oauth-provider") as {
    options?: OAuthOptions<Scope[]>;
  } | null;
  if (!provider?.options) throw new APIError("INTERNAL_SERVER_ERROR");
  return provider.options;
}

/** A Better Auth endpoint's context, as the OAuth plugin's API takes it. */
export type EndpointContext = Parameters<typeof getOAuthProviderApi>[0];

/**
 * The check every call of an API on `resource` starts with: the calling service, from its
 * Bearer token, or a 401/403 challenge naming the scope the call needs.
 */
export function serviceCaller(resource: string) {
  /**
   * The calling service, from its Bearer token: ours, active, for this API, a service's own
   * (not a person's), from a client that still exists and isn't disabled, with `scope`.
   */
  async function caller(
    ctx: EndpointContext,
    scope: string,
  ): Promise<{ clientId: string; scopes: readonly string[] }> {
    const header = ctx.request?.headers.get("authorization") ?? ctx.headers?.get("authorization");
    const token = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(header ?? "")?.[1];
    if (!token)
      throw challenge("UNAUTHORIZED", "invalid_token", "A Bearer token is required.", scope);

    const api = getOAuthProviderApi(ctx, providerOptions(ctx.context), "client_credentials");
    let payload: Record<string, unknown>;
    try {
      payload = await api.validateAccessToken(token);
    } catch {
      payload = { active: false };
    }
    if (payload.active !== true || !audiences(payload.aud).includes(resource)) {
      throw challenge(
        "UNAUTHORIZED",
        "invalid_token",
        "The token isn't active for this API.",
        scope,
      );
    }
    const clientId = typeof payload.client_id === "string" ? payload.client_id : payload.azp;
    if (typeof clientId !== "string") {
      throw challenge("UNAUTHORIZED", "invalid_token", "The token names no client.", scope);
    }
    // A person's token carries their id as `sub`; a service's own, none or its client id.
    if (payload.sub !== undefined && payload.sub !== clientId) {
      throw challenge(
        "FORBIDDEN",
        "insufficient_scope",
        "Only a service's own token (client credentials) may manage accounts.",
        scope,
      );
    }
    const client = await api.getClient(clientId);
    if (!client || client.disabled) {
      throw challenge("UNAUTHORIZED", "invalid_token", "The client is disabled.", scope);
    }
    const scopes = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    if (!scopes.includes(scope)) {
      throw challenge("FORBIDDEN", "insufficient_scope", `The token needs ${scope}.`, scope);
    }
    return { clientId, scopes };
  }
  return caller;
}

/** The input, checked; the first problem is a 400 naming the field. */
export function parse<T extends v.GenericSchema>(schema: T, input: unknown): v.InferOutput<T> {
  const result = v.safeParse(schema, input ?? {});
  if (!result.success) {
    const field = v.getDotPath(result.issues[0]) ?? "body";
    throw refuse("BAD_REQUEST", "invalid_request", `${field} ${result.issues[0].message}`);
  }
  return result.output;
}
