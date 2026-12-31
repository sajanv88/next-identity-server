import { decodeProtectedHeader, errors, type JWTVerifyGetKey, jwtVerify } from "jose";
import { IdpError, isIdpError } from "./errors.js";

// Receiving Next-Identity Server's webhooks: each one is a Security Event Token (RFC 8417)
// pushed as RFC 8935 says, signed with the issuer's keys and addressed to this service's
// client ID. Refusals answer with RFC 8935's error codes.

export const SECURITY_EVENT_CONTENT_TYPE = "application/secevent+jwt";
/** How old a token may be, in seconds: each retry is signed again, so 5 minutes is plenty. */
export const DEFAULT_WEBHOOK_MAX_AGE = 300;
const SKEW = 60;
const MAX_BODY_BYTES = 64 * 1024;
const ALGORITHMS = ["RS256", "PS256", "ES256", "Ed25519", "EdDSA"];
const TYPES = new Set(["secevent+jwt", "application/secevent+jwt"]);

/** RFC 8935 2.3's error codes, which a refusal answers with. */
export type WebhookErrorCode =
  | "invalid_request"
  | "invalid_key"
  | "invalid_issuer"
  | "invalid_audience"
  | "authentication_failed";

/** Next-Identity Server's events, and Shared Signals' verification event. */
export type WebhookEventType =
  | "user.created"
  | "user.updated"
  | "user.signed_in"
  | "user.signed_out_everywhere"
  | "user.disabled"
  | "user.enabled"
  | "user.deleted"
  | "user.credential_changed"
  | "access.removed"
  | "client.created"
  | "client.updated"
  | "client.disabled"
  | "client.enabled"
  | "client.deleted"
  | "trusted_origin.added"
  | "trusted_origin.removed"
  | "verification";

/** A webhook that checked out. */
export type WebhookEvent = {
  /** Its name, such as `user.created`; the URI itself for an event nextidp doesn't know. */
  type: WebhookEventType | (string & {});
  /** The event's URI in the token, as Shared Signals names it where it has one. */
  uri: string;
  /** What happened: ids and fixed words, and the person's email and name when the webhook asked. */
  payload: Record<string, unknown>;
  /** The event's id, the same on every retry: keep it a day to drop a repeat. */
  jti: string;
  /** The server's id for what caused it, when it gave one. */
  txn: string | undefined;
  /** When it was signed, in seconds. */
  issuedAt: number;
  claims: Record<string, unknown>;
};

const RISC = "https://schemas.openid.net/secevent/risc/event-type";
const CAEP = "https://schemas.openid.net/secevent/caep/event-type";
const STANDARD: Record<string, WebhookEventType> = {
  [`${RISC}/account-disabled`]: "user.disabled",
  [`${RISC}/account-enabled`]: "user.enabled",
  [`${RISC}/account-purged`]: "user.deleted",
  [`${CAEP}/session-revoked`]: "user.signed_out_everywhere",
  [`${CAEP}/credential-change`]: "user.credential_changed",
  "https://schemas.openid.net/secevent/ssf/event-type/verification": "verification",
};

function typeOf(uri: string, issuer: string): string {
  const own = `${issuer}/events/`;
  return STANDARD[uri] ?? (uri.startsWith(own) ? uri.slice(own.length) : uri);
}

export function refused(err: WebhookErrorCode, message: string, cause?: unknown): IdpError {
  return new IdpError("invalid_webhook", message, { status: 400, cause, webhookError: err });
}

/** jose's codes for a key set that couldn't be fetched, as opposed to a token that doesn't match it. */
const KEYS_UNAVAILABLE = new Set(["ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID", "ERR_JOSE_GENERIC"]);

function refusalOf(cause: unknown): IdpError {
  if (cause instanceof errors.JWKSNoMatchingKey) {
    return refused("invalid_key", "No key of the issuer's matches the token's.", cause);
  }
  if (cause instanceof errors.JWTClaimValidationFailed) {
    if (cause.claim === "iss") return refused("invalid_issuer", "It's from another issuer.", cause);
    if (cause.claim === "aud") {
      return refused("invalid_audience", "It's addressed to another service.", cause);
    }
    return refused("invalid_request", `Its ${cause.claim} claim is missing or wrong.`, cause);
  }
  if (
    cause instanceof errors.JWSSignatureVerificationFailed ||
    cause instanceof errors.JOSEAlgNotAllowed
  ) {
    return refused("authentication_failed", "Its signature doesn't check out.", cause);
  }
  return refused("invalid_request", "It isn't a valid Security Event Token.", cause);
}

/**
 * Checks a Security Event Token: `typ` secevent+jwt, a signature by one of the issuer's keys,
 * `iss` the issuer, `aud` this service's client ID, a `jti`, `iat` within `maxAge` and not
 * ahead (60 seconds of skew), and an event in `events`.
 */
export async function verifySecurityEvent(
  token: string,
  keys: JWTVerifyGetKey,
  check: { issuer: string; clientId: string; maxAge?: number | undefined },
): Promise<WebhookEvent> {
  let typ: string | undefined;
  try {
    typ = decodeProtectedHeader(token).typ;
  } catch (cause) {
    throw refused("invalid_request", "The body isn't a JWT.", cause);
  }
  if (typ !== undefined && typ.toLowerCase() === "none") typ = undefined;
  let unavailable: unknown;
  const guarded: JWTVerifyGetKey = async (header, input) => {
    try {
      return await keys(header, input);
    } catch (error) {
      if (!(error instanceof errors.JOSEError) || KEYS_UNAVAILABLE.has(error.code)) {
        unavailable = error;
      }
      throw error;
    }
  };
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, guarded, {
      algorithms: ALGORITHMS,
      issuer: check.issuer,
      audience: check.clientId,
      requiredClaims: ["iat", "jti"],
    }));
  } catch (cause) {
    if (unavailable !== undefined) {
      throw new IdpError("discovery_failed", "The issuer's keys couldn't be fetched.", {
        cause: unavailable,
      });
    }
    throw refusalOf(cause);
  }
  if (typ === undefined || !TYPES.has(typ.toLowerCase())) {
    throw refused(
      "invalid_request",
      "It isn't a Security Event Token (its typ isn't secevent+jwt).",
    );
  }
  const issuedAt = payload.iat as number;
  const now = Math.floor(Date.now() / 1000);
  const maxAge = check.maxAge ?? DEFAULT_WEBHOOK_MAX_AGE;
  if (issuedAt > now + SKEW) throw refused("invalid_request", "It was signed in the future.");
  if (now - issuedAt > maxAge + SKEW)
    throw refused("invalid_request", "It was signed too long ago.");
  if (typeof payload.jti !== "string" || payload.jti === "") {
    throw refused("invalid_request", "It has no jti.");
  }
  const events = payload.events;
  const [uri, event] =
    events && typeof events === "object" && !Array.isArray(events)
      ? (Object.entries(events as Record<string, unknown>)[0] ?? [])
      : [];
  if (uri === undefined || !event || typeof event !== "object" || Array.isArray(event)) {
    throw refused("invalid_request", "It carries no event.");
  }
  return {
    type: typeOf(uri, check.issuer),
    uri,
    payload: event as Record<string, unknown>,
    jti: payload.jti,
    txn: typeof payload.txn === "string" ? payload.txn : undefined,
    issuedAt,
    claims: payload,
  };
}

/** The token a webhook request carries: a POST with RFC 8935's content type, and a small body. */
export async function securityEventTokenOf(request: Request): Promise<string> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== SECURITY_EVENT_CONTENT_TYPE) {
    throw refused("invalid_request", `The content type isn't ${SECURITY_EVENT_CONTENT_TYPE}.`);
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    throw refused("invalid_request", "The body is too large.");
  }
  return (await boundedText(request)).trim();
}

/** The body as text, read no further than MAX_BODY_BYTES whatever Content-Length says. */
async function boundedText(request: Request): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw refused("invalid_request", "The body is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The answer to a webhook that wasn't taken: RFC 8935's 400 with `err` for a refusal, which
 * the server doesn't retry (but for invalid_key); 503 when the issuer's keys couldn't be
 * fetched, and 500 for anything else, which it does.
 */
export function webhookErrorResponse(error: unknown): Response {
  if (isIdpError(error) && error.code === "invalid_webhook" && error.webhookError) {
    return new Response(JSON.stringify({ err: error.webhookError, description: error.message }), {
      status: 400,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  const status = isIdpError(error) && error.code === "discovery_failed" ? 503 : 500;
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}
