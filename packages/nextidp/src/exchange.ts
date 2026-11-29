// Token exchange (RFC 8693), the API's side: an MCP server, called with a person's token,
// trades it for one meant for the API it calls next, instead of passing the person's token on
// (which the MCP spec forbids). Each exchanged token is kept until a minute before it expires,
// and never past the token it came from, per token, API and scopes; calls at the same time
// share one request, and a refusal isn't kept.
import type { ServiceConfig } from "./config.js";
import type { Discovery } from "./discovery.js";
import { IdpError } from "./errors.js";
import type { Http } from "./http.js";
import { resourceOf, scopeOf } from "./service.js";
import { createTokenCache, issued } from "./token-cache.js";
import { exchangeAccessToken } from "./tokens.js";

export type ExchangeTokenOptions = {
  /** The access token this API was called with (the person's). */
  subjectToken: string;
  /** The API to get a token for, exactly as the auth server lists it (RFC 8707). */
  resource: string;
  /** The scopes to pass on (default: all the policy allows of the subject's). */
  scopes?: readonly string[] | undefined;
  /** Ask again even if a token is kept. */
  fresh?: boolean | undefined;
};

/** Exchanged tokens kept at once; past this the expired, then the oldest, go. */
const MAX_KEPT = 500;

/** When a JWT says it expires, in seconds since the epoch, without checking it (it's ours). */
function expiryOf(token: string): number | undefined {
  const [, payload] = token.split(".");
  if (!payload) return undefined;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp : undefined;
  } catch {
    return undefined;
  }
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export type TokenExchange = {
  exchange(options: ExchangeTokenOptions): Promise<string>;
};

export function createTokenExchange(deps: {
  http: Http;
  discovery: () => Promise<Discovery>;
  config: ServiceConfig;
}): TokenExchange {
  const cache = createTokenCache(MAX_KEPT);
  const client = { clientId: deps.config.clientId, clientSecret: deps.config.clientSecret };
  return {
    async exchange(options) {
      const resource = resourceOf(options.resource);
      if (!resource) {
        throw new IdpError(
          "misconfigured",
          "nextidp is misconfigured: exchangeToken needs resource.",
        );
      }
      const scope = scopeOf(options.scopes);
      // By the token's hash: the kept map never holds the person's token itself.
      const key = JSON.stringify([await sha256(options.subjectToken), resource, scope ?? null]);
      return cache.get(
        key,
        async () =>
          issued(
            await exchangeAccessToken(deps.http, await deps.discovery(), client, {
              subjectToken: options.subjectToken,
              resource,
              scope,
            }),
            expiryOf(options.subjectToken),
          ),
        options.fresh,
      );
    },
  };
}
