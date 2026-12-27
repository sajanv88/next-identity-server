import { decodeProtectedHeader, errors, type JWTVerifyGetKey, jwtVerify } from "jose";
import * as v from "valibot";
import type { ApiConfig } from "./config.js";
import type { Discovery } from "./discovery.js";
import { IdpError } from "./errors.js";
import type { Http } from "./http.js";
import { withoutTrailingSlashes } from "./slashes.js";

// Checking the access tokens an API is called with (RFC 6750 bearer tokens). A JWT (one
// asked for with `resource`, RFC 9068) is checked here against the issuer's keys; an opaque
// one is asked about at the introspection endpoint (RFC 7662).

/** An access token that checked out. */
export type AccessToken = {
  /** `sub`: the person, or for a service calling as itself, its client ID. */
  subject: string | undefined;
  /** The app the token was issued to. */
  clientId: string | undefined;
  /** A service calling as itself (client credentials), not on a person's behalf. */
  isService: boolean;
  scopes: string[];
  audience: string[];
  /** Seconds since the epoch. */
  expiresAt: number | undefined;
  /** Every claim, or every field of the introspection answer. */
  claims: Record<string, unknown>;
  /**
   * The token itself, as the caller sent it: for `exchangeToken`, never to pass on to
   * another API. Don't log it.
   */
  raw: string;
};

export type TokenRequirements = {
  /** Every one of these scopes must be granted. */
  scopes?: readonly string[] | undefined;
};

const ACCESS_TOKEN_TYPES = new Set(["at+jwt", "application/at+jwt"]);
// Ed25519 is RFC 9864's fully specified name; EdDSA, which it deprecates, still works.
const ALGORITHMS = ["RS256", "PS256", "ES256", "Ed25519", "EdDSA"];
/** RFC 6750 2.1: b64token. */
const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*)\s*$/i;

const invalid = (message: string, cause?: unknown) =>
  new IdpError("invalid_token", message, { status: 401, cause });

/** jose's codes for a key set that couldn't be fetched, as opposed to a token that doesn't match it. */
const KEYS_UNAVAILABLE = new Set(["ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID", "ERR_JOSE_GENERIC"]);

function keysUnavailable(error: unknown): boolean {
  return !(error instanceof errors.JOSEError) || KEYS_UNAVAILABLE.has(error.code);
}

/** The token in an `Authorization: Bearer …` header, or undefined. */
export function bearerToken(authorization: string | null | undefined): string | undefined {
  return authorization ? BEARER.exec(authorization)?.[1] : undefined;
}

function list(value: unknown): string[] {
  if (typeof value === "string") return value.split(" ").filter(Boolean);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** `aud` as RFC 7519 has it: a string is one audience, spaces and all. */
function audienceOf(value: unknown): string[] {
  return typeof value === "string" ? [value] : list(value);
}

function toAccessToken(claims: Record<string, unknown>): Omit<AccessToken, "raw"> {
  const subject = typeof claims.sub === "string" ? claims.sub : undefined;
  const clientId =
    typeof claims.client_id === "string"
      ? claims.client_id
      : typeof claims.azp === "string"
        ? claims.azp
        : undefined;
  return {
    subject,
    clientId,
    isService: subject !== undefined && subject === clientId,
    scopes: list(claims.scope),
    audience: audienceOf(claims.aud),
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    claims,
  };
}

/** Throws insufficient_scope (403) unless every required scope was granted. */
export function requireScopes<T extends Pick<AccessToken, "scopes">>(
  token: T,
  required: readonly string[] = [],
): T {
  const missing = required.filter((scope) => !token.scopes.includes(scope));
  if (missing.length > 0) {
    throw new IdpError("insufficient_scope", `The access token lacks: ${missing.join(" ")}.`, {
      status: 403,
      scopes: required,
    });
  }
  return token;
}

/** Whether a token is a JWT (three parts, a header that decodes) rather than opaque. */
export function isJwt(token: string): boolean {
  if (token.split(".").length !== 3) return false;
  try {
    decodeProtectedHeader(token);
    return true;
  } catch {
    return false;
  }
}

/**
 * A JWT access token (RFC 9068): `typ` at+jwt, so no other kind of JWT (an ID token, a logout
 * token) passes for one; a signature by one of the issuer's keys (asymmetric algorithms
 * only); `iss`; `aud` naming this API; and not expired (60 seconds of clock skew).
 */
export async function verifyJwtAccessToken(
  token: string,
  keys: JWTVerifyGetKey,
  config: Pick<ApiConfig, "issuer" | "audience">,
): Promise<Omit<AccessToken, "raw">> {
  const { typ } = decodeProtectedHeader(token);
  if (typ === undefined || !ACCESS_TOKEN_TYPES.has(typ.toLowerCase())) {
    throw invalid("The token isn't a JWT access token (its typ isn't at+jwt).");
  }
  let unavailable: unknown;
  const guarded: JWTVerifyGetKey = async (header, input) => {
    try {
      return await keys(header, input);
    } catch (error) {
      if (keysUnavailable(error)) unavailable = error;
      throw error;
    }
  };
  try {
    const { payload } = await jwtVerify(token, guarded, {
      algorithms: ALGORITHMS,
      issuer: config.issuer,
      audience: config.audience,
      requiredClaims: ["exp"],
      clockTolerance: 60,
    });
    return toAccessToken(payload as Record<string, unknown>);
  } catch (cause) {
    if (unavailable !== undefined) {
      throw new IdpError("discovery_failed", "The issuer's keys couldn't be fetched.", {
        cause: unavailable,
      });
    }
    throw invalid(
      "The access token didn't verify: expired, for another API, or not signed by the issuer.",
      cause,
    );
  }
}

const IntrospectionSchema = v.looseObject({
  active: v.boolean(),
  scope: v.optional(v.string()),
  client_id: v.optional(v.string()),
  sub: v.optional(v.string()),
  exp: v.optional(v.number()),
  aud: v.optional(v.union([v.string(), v.array(v.string())])),
  iss: v.optional(v.string()),
});

/**
 * Asks the auth server whether an opaque token is active, with this API's client
 * credentials. The auth server answers only for tokens this client issued, or tokens for an
 * API this client is linked to; to anything else it answers inactive.
 */
export async function introspect(
  http: Http,
  discovery: Discovery,
  config: ApiConfig,
  token: string,
): Promise<Omit<AccessToken, "raw">> {
  if (!discovery.introspection_endpoint) {
    throw invalid("The auth server has no introspection endpoint, and the token isn't a JWT.");
  }
  if (!config.clientId || !config.clientSecret) {
    throw invalid(
      "An opaque access token can only be checked by introspection, which needs clientId and clientSecret. Ask for tokens with `resource` to get JWTs instead.",
    );
  }
  const pair = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`;
  let answer: Awaited<ReturnType<Http["postForm"]>>;
  try {
    answer = await http.postForm(
      discovery.introspection_endpoint,
      new URLSearchParams({ token, token_type_hint: "access_token" }),
      { authorization: `Basic ${btoa(pair)}` },
    );
  } catch (cause) {
    throw new IdpError("discovery_failed", "The introspection endpoint didn't answer.", { cause });
  }
  if (!answer.ok) {
    throw new IdpError(
      "misconfigured",
      `Introspection answered ${answer.status}: check clientId and clientSecret.`,
      {
        status: answer.status,
      },
    );
  }
  const parsed = v.safeParse(IntrospectionSchema, answer.data);
  if (!parsed.success) throw invalid("The introspection answer isn't valid.");
  if (!parsed.output.active) throw invalid("The access token isn't active.");
  if (
    parsed.output.iss !== undefined &&
    withoutTrailingSlashes(parsed.output.iss) !== config.issuer
  ) {
    throw invalid("The access token is from another issuer.");
  }
  const checked = toAccessToken(parsed.output as Record<string, unknown>);
  // For this API; or, only when the API asked for it, issued to this very client.
  const own = config.acceptOwnTokens && checked.clientId === config.clientId;
  if (!checked.audience.includes(config.audience) && !own) {
    throw invalid("The access token is for another API.");
  }
  if (checked.expiresAt !== undefined && checked.expiresAt <= Math.floor(Date.now() / 1000)) {
    throw invalid("The access token has expired.");
  }
  return checked;
}

/** Escapes a value for a quoted-string in WWW-Authenticate. */
function quoted(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

/**
 * The WWW-Authenticate challenge for a refused request (RFC 6750 3): no error code when
 * there was no token at all, else invalid_token or insufficient_scope; then the scopes the
 * route needs, every one of them, and the protected resource metadata (RFC 9728 5.1) when
 * the API publishes it, which is how an MCP client finds the auth server.
 */
export function bearerChallenge(error: IdpError): string {
  const parts: string[] = [];
  if (error.code !== "missing_token") {
    parts.push(
      `error=${quoted(error.code === "insufficient_scope" ? "insufficient_scope" : "invalid_token")}`,
      `error_description=${quoted(error.message)}`,
    );
  }
  if (error.scopes?.length) parts.push(`scope=${quoted(error.scopes.join(" "))}`);
  if (error.resourceMetadata) parts.push(`resource_metadata=${quoted(error.resourceMetadata)}`);
  return parts.length > 0 ? `Bearer ${parts.join(", ")}` : "Bearer";
}

/** The protected resource metadata document (RFC 9728 2). */
export type ResourceMetadata = {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported: ["header"];
  scopes_supported?: string[];
  resource_name?: string;
};

export function resourceMetadataDocument(
  config: Pick<ApiConfig, "issuer" | "audience" | "resourceMetadata">,
): ResourceMetadata | undefined {
  const metadata = config.resourceMetadata;
  if (!metadata) return undefined;
  return {
    // Exactly as the auth server lists it: clients compare it as a string.
    resource: config.audience,
    authorization_servers: [config.issuer],
    bearer_methods_supported: ["header"],
    ...(metadata.scopes.length > 0 ? { scopes_supported: metadata.scopes } : {}),
    ...(metadata.name ? { resource_name: metadata.name } : {}),
  };
}

const METADATA_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "*",
};

/**
 * The answer for a request to the protected resource metadata's path, or undefined for any
 * other request (or while it's off). Public and the same for everyone, so any origin may read
 * it: MCP clients in a browser (the MCP Inspector) fetch it too.
 */
export function resourceMetadataResponse(
  config: Pick<ApiConfig, "issuer" | "audience" | "resourceMetadata">,
  request: { method: string; url: string },
): Response | undefined {
  const document = resourceMetadataDocument(config);
  if (!document || !config.resourceMetadata) return undefined;
  if (withoutTrailingSlashes(new URL(request.url).pathname) !== config.resourceMetadata.path) {
    return undefined;
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: METADATA_CORS });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD, OPTIONS" } });
  }
  return new Response(request.method === "HEAD" ? null : JSON.stringify(document), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=3600",
      ...METADATA_CORS,
    },
  });
}

/** The status, challenge and JSON body to answer a refused request with. */
export function tokenRefusal(error: IdpError): {
  status: 401 | 403;
  headers: Record<string, string>;
  body: { error: string; error_description: string };
} {
  const status = error.code === "insufficient_scope" ? 403 : 401;
  return {
    status,
    headers: {
      "www-authenticate": bearerChallenge(error),
      "content-type": "application/json",
      "cache-control": "no-store",
    },
    body: { error: error.code, error_description: error.message },
  };
}
