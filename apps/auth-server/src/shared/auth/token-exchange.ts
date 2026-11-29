import {
  extendOAuthProvider,
  type OAuthExtensionGrantHandlerInput,
  type OAuthProviderExtension,
} from "@better-auth/oauth-provider";
import type { BetterAuthPlugin, User } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import {
  ACCESS_TOKEN_TYPE,
  MAX_ACTOR_DEPTH,
  TOKEN_EXCHANGE_GRANT,
  tokenExchangePolicyOf,
} from "./token-exchange-policy";

// Token exchange (RFC 8693) at /oauth2/token, for an MCP server, or any API, that has to call
// another API as the person: it trades the token it was sent for one meant for that API,
// instead of passing the person's token on (the MCP spec forbids that). Deny by default: a
// client exchanges only what its policy allows (`token_exchange` in its metadata, written by
// provisioning): from tokens for one API (its own), to the APIs listed, with the scopes
// listed. The new token is the person's, for that API alone, its scopes a subset of the
// token's and of the policy's, with `act` naming the client that exchanged it. No refresh
// token and no ID token. It lasts the target API's own lifetime (the plugin can't cap it at
// what's left of the token it came from), and carries the same session (`sid`), so the plugin
// reports it inactive once the person signs out.

type Actor = { sub: string; act?: Actor };

/** How many clients an `act` claim names, or undefined when it isn't one. */
function actorDepth(act: unknown): number | undefined {
  let depth = 0;
  let current: unknown = act;
  while (current !== undefined) {
    if (typeof current !== "object" || current === null) return undefined;
    const { sub, act: inner } = current as { sub?: unknown; act?: unknown };
    if (typeof sub !== "string") return undefined;
    depth += 1;
    if (depth > MAX_ACTOR_DEPTH) return depth;
    current = inner;
  }
  return depth;
}

/**
 * The new token's `act`: this client, with the token's own `act` (the clients it passed
 * through before) nested under it. Undefined when that would be deeper than MAX_ACTOR_DEPTH,
 * or the token's `act` isn't one.
 */
export function actorChain(clientId: string, subjectAct: unknown): Actor | undefined {
  const depth = actorDepth(subjectAct);
  if (depth === undefined || depth + 1 > MAX_ACTOR_DEPTH) return undefined;
  return subjectAct === undefined ? { sub: clientId } : { sub: clientId, act: subjectAct as Actor };
}

type ExchangeError =
  | "invalid_request"
  | "invalid_grant"
  | "invalid_target"
  | "invalid_scope"
  | "unauthorized_client";

type Refusal = { ok: false; problem: ExchangeError; description: string };

function refusal(problem: ExchangeError, description: string): Refusal {
  return { ok: false, problem, description };
}

function text(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function audiences(aud: unknown): string[] {
  if (typeof aud === "string") return [aud];
  return Array.isArray(aud) ? aud.filter((item): item is string => typeof item === "string") : [];
}

/** Whether the admin plugin has this account disabled now. */
function isDisabled(user: User): boolean {
  const { banned, banExpires } = user as User & {
    banned?: boolean | null;
    banExpires?: Date | null;
  };
  if (!banned) return false;
  return !banExpires || new Date(banExpires).getTime() > Date.now();
}

async function exchange({
  ctx,
  provider,
}: OAuthExtensionGrantHandlerInput): Promise<{ ok: true; response: unknown } | Refusal> {
  // A client with credentials (a secret, or a private_key_jwt assertion) that has the grant in
  // its grant_types: the plugin refuses anything else, a public client included.
  const { clientId, client } = await provider.authenticateClient();
  if (client.tokenEndpointAuthMethod === "none") {
    return refusal("unauthorized_client", "A public client can't exchange tokens.");
  }

  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const subjectToken = text(body, "subject_token");
  if (!subjectToken) return refusal("invalid_request", "subject_token is required.");
  if (text(body, "subject_token_type") !== ACCESS_TOKEN_TYPE) {
    return refusal("invalid_request", `subject_token_type must be ${ACCESS_TOKEN_TYPE}.`);
  }
  const requested = text(body, "requested_token_type");
  if (requested !== undefined && requested !== ACCESS_TOKEN_TYPE) {
    return refusal("invalid_request", `Only ${ACCESS_TOKEN_TYPE} can be issued.`);
  }
  if (body.actor_token !== undefined || body.actor_token_type !== undefined) {
    return refusal("invalid_request", "actor_token isn't supported: the client is the actor.");
  }
  // The target: `resource` (a URI) or `audience` (the same identifier), one of them, once.
  const targets = [
    ...new Set([...audiences(body.resource), ...audiences(body.audience)].filter(Boolean)),
  ];
  const [target] = targets;
  if (!target || targets.length > 1) {
    return refusal("invalid_target", "Name exactly one API, as resource or audience.");
  }

  const policy = tokenExchangePolicyOf(client.metadata);
  if (policy.length === 0) {
    return refusal("unauthorized_client", "This client has no token exchange policy.");
  }

  // Ours, active, for an API (not an ID token, a refresh token or another issuer's JWT), and
  // its session, when it has one, still going.
  // The plugin throws a bearer challenge for a token it can't read; to the client asking for an
  // exchange that's a bad grant, not a bad credential of its own.
  let subject: Record<string, unknown>;
  try {
    subject = await provider.validateAccessToken(subjectToken);
  } catch (error) {
    if (!isAPIError(error)) throw error;
    subject = { active: false };
  }
  if (subject.active !== true) return refusal("invalid_grant", "The subject token isn't active.");
  const from = audiences(subject.aud);
  const rules = policy.filter((rule) => from.includes(rule.from));
  if (rules.length === 0) {
    return refusal("invalid_grant", "This client may not exchange tokens for that API.");
  }
  const allowed = rules.filter((rule) => rule.to.includes(target));
  if (allowed.length === 0) {
    return refusal("invalid_target", "This client may not exchange a token for that API.");
  }

  // A person's token: a service's own token has nobody to act for.
  const user =
    typeof subject.sub === "string"
      ? await ctx.context.internalAdapter.findUserById(subject.sub)
      : null;
  if (!user || isDisabled(user)) {
    return refusal("invalid_grant", "The subject token isn't a person's.");
  }

  const subjectScopes = new Set(
    typeof subject.scope === "string" ? subject.scope.split(" ").filter(Boolean) : [],
  );
  const permitted = [...new Set(allowed.flatMap((rule) => rule.scopes))].filter((scope) =>
    subjectScopes.has(scope),
  );
  const asked = text(body, "scope")?.split(" ").filter(Boolean);
  const scopes = asked ? [...new Set(asked)] : permitted;
  if (scopes.length === 0) {
    return refusal("invalid_scope", "None of the token's scopes may be passed to that API.");
  }
  if (scopes.some((scope) => !permitted.includes(scope))) {
    return refusal("invalid_scope", "A scope asked for is wider than the token or the policy.");
  }

  const act = actorChain(clientId, subject.act);
  if (!act) {
    return refusal(
      "invalid_request",
      `A token can pass through at most ${MAX_ACTOR_DEPTH} clients.`,
    );
  }

  // The plugin checks the client is linked to the target (enforcePerClientResources) and the
  // scopes against it. No openid and no offline_access reach here (the policy's scopes are API
  // scopes), so there's no ID token and no refresh token.
  const response = await provider.issueTokens({
    client,
    user,
    scopes,
    resources: [target],
    ...(typeof subject.sid === "string" ? { sessionId: subject.sid } : {}),
    accessTokenClaims: { act },
    tokenResponse: { issued_token_type: ACCESS_TOKEN_TYPE },
  });
  return { ok: true, response };
}

/** The token exchange grant at /oauth2/token, and in discovery's grant_types_supported. */
export function tokenExchange(): BetterAuthPlugin {
  const extension: OAuthProviderExtension = {
    grants: {
      [TOKEN_EXCHANGE_GRANT]: async (input) => {
        const result = await traceFlow("oauth.token_exchange", () => exchange(input));
        if (!result.ok) {
          throw new APIError("BAD_REQUEST", {
            error: result.problem,
            error_description: result.description,
          });
        }
        return result.response as Awaited<
          ReturnType<NonNullable<OAuthProviderExtension["grants"]>[string]>
        >;
      },
    },
  };
  return {
    id: "token-exchange",
    init(ctx) {
      extendOAuthProvider(ctx, extension);
    },
  };
}
