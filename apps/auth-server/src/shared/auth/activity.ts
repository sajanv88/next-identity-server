import { createHash } from "node:crypto";
import type { GenericEndpointContext } from "@better-auth/core";
import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import {
  decodeBasicCredentials,
  stripAccessTokenAuthorizationScheme,
} from "@better-auth/core/oauth2";
import { getIP } from "@better-auth/core/utils/ip";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import {
  deleteActivityBefore,
  type Executor,
  getUserSecurityByEmail,
  type NewActivityEvent,
  recordActivity,
  sessionEvidence,
  ssoProviderOrganization,
  storedAccessToken,
  storedRefreshToken,
} from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";

// The activity log (activity_events in @repo/db): sign-ins and sign-outs, consent, and what the
// token endpoint gave or refused. Written after the response, so a slow insert never slows a
// sign-in or a token; a failed write is logged by its code and dropped. Nothing typed is kept:
// no email, password, code, token or reason, only ids, fixed words and the request's address.

type Pending = NewActivityEvent | undefined;

export type ActivityLog = {
  record(build: () => Pending | Promise<Pending>): void;
  settled(): Promise<void>;
};

export function createActivityLog(database: Executor): ActivityLog {
  const pending = new Set<Promise<void>>();
  return {
    record(build) {
      const task = (async () => {
        const event = await build();
        if (event) await recordActivity(database, [event]);
      })()
        .catch((error: unknown) => {
          const code =
            error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
          console.error(JSON.stringify({ level: "error", msg: "activity write failed", code }));
        })
        .finally(() => pending.delete(task));
      pending.add(task);
    },
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

const RETENTION_SWEEP_MS = 60 * 60 * 1000;

/** Deletes events older than the retention, now and hourly, in every replica. */
export function scheduleActivityCleanup(database: Executor, retentionDays: number): void {
  const sweep = async () => {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    let deleted = 0;
    for (;;) {
      const batch = await deleteActivityBefore(database, cutoff);
      deleted += batch;
      if (batch === 0) break;
    }
    if (deleted > 0)
      console.warn(JSON.stringify({ level: "info", msg: "activity cleaned", deleted }));
  };
  const run = () =>
    sweep().catch((error: unknown) => {
      const code =
        error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
      console.error(JSON.stringify({ level: "error", msg: "activity cleanup failed", code }));
    });
  void run();
  setInterval(run, RETENTION_SWEEP_MS).unref();
}

const GRANTS: Record<string, string> = {
  authorization_code: "authorization_code",
  refresh_token: "refresh_token",
  client_credentials: "client_credentials",
  "urn:ietf:params:oauth:grant-type:token-exchange": "token_exchange",
};

// Refusals that say something about access: an API the client isn't linked to, a code or
// refresh token that no longer works, scopes it can't have.
const RECORDED_REFUSALS = new Set(["invalid_target", "invalid_grant", "invalid_scope"]);

const SIGN_IN_PATHS = new Set([
  "/sign-in/email",
  "/two-factor/verify-totp",
  "/two-factor/verify-otp",
  "/two-factor/verify-backup-code",
  "/passkey/verify-authentication",
]);

const SIGN_OUT_DETAIL: Record<string, string> = {
  "/sign-out": "self",
  "/oauth2/end-session": "app",
  "/revoke-session": "revoked",
  "/revoke-sessions": "revoked",
  "/revoke-other-sessions": "revoked",
  "/change-password": "revoked",
  "/admin/revoke-user-sessions": "admin",
  "/admin/ban-user": "admin",
  "/admin/remove-user": "admin",
  "/delete-user": "deleted",
  "/multi-session/revoke": "removed",
};

const storedValue = (token: string) => createHash("sha256").update(token).digest("base64url");

const words = (value: unknown) =>
  typeof value === "string" ? value.split(" ").filter(Boolean) : [];

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];

function claimsOf(token: unknown): Record<string, unknown> | undefined {
  if (typeof token !== "string") return undefined;
  const [, payload, , extra] = token.split(".");
  if (!payload || extra !== undefined) return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function requestOf(ctx: GenericEndpointContext) {
  const source = ctx.request ?? ctx.headers;
  return {
    ip: source ? (getIP(source, ctx.context.options) ?? undefined) : undefined,
    userAgent: ctx.headers?.get("user-agent") ?? undefined,
  };
}

/**
 * The parameters the plugin authenticates a client by, read as it reads them: empty values
 * don't count, and a form's raw body wins over the parsed one, taking its first non-empty
 * `client_id`.
 */
async function clientParameters(ctx: GenericEndpointContext) {
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const effective = {
    clientId: text(body.client_id),
    assertion: text(body.client_assertion),
    assertionType: text(body.client_assertion_type),
  };
  const contentType = ctx.request?.headers.get("content-type")?.toLowerCase() ?? "";
  if (ctx.request && contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(await ctx.request.clone().text());
    const first = (name: string) => form.getAll(name).find((value) => value.length > 0);
    effective.clientId = first("client_id");
    effective.assertion = first("client_assertion") ?? effective.assertion;
    effective.assertionType = first("client_assertion_type") ?? effective.assertionType;
  }
  return effective;
}

/**
 * The client a request authenticated as, in the plugin's order: a client assertion
 * (`private_key_jwt`: its `sub`, else `iss`), then HTTP Basic, then `client_id`. Read only for
 * a request the endpoint went on with, so the client had authenticated as this one. Never its
 * secret.
 */
export async function requestedClientId(ctx: GenericEndpointContext): Promise<string | undefined> {
  const parameters = await clientParameters(ctx);
  if (parameters.assertion || parameters.assertionType) {
    const claims = claimsOf(parameters.assertion);
    return text(claims?.sub) ?? text(claims?.iss);
  }
  // With an Authorization header, the plugin takes the client from it alone, decoded by Better
  // Auth's own decoder; the body never counts then.
  const authorization = ctx.request?.headers.get("authorization");
  if (authorization) {
    try {
      return decodeBasicCredentials(authorization).clientId;
    } catch {
      return undefined;
    }
  }
  return parameters.clientId;
}

function refusalCode(returned: unknown): string | undefined {
  if (!isAPIError(returned)) return undefined;
  const body = returned.body as { code?: unknown; error?: unknown } | undefined;
  return text(body?.error) ?? text(body?.code) ?? returned.status.toString().toLowerCase();
}

async function organizationOfSession(database: Executor, sessionId: string | undefined) {
  return sessionId ? (await sessionEvidence(database, sessionId))?.ssoOrganizationId : undefined;
}

/**
 * What a before hook read, for the after hook of the same request only: kept by the request
 * object, so two requests naming the same token at once each see their own.
 */
function remembered<T>() {
  const entries = new WeakMap<object, { key: string; value: T }>();
  return {
    set(request: object, key: string, value: T) {
      entries.set(request, { key, value });
    },
    take(request: object | undefined, key: string): T | undefined {
      if (!request) return undefined;
      const entry = entries.get(request);
      entries.delete(request);
      return entry?.key === key ? entry.value : undefined;
    },
  };
}

/**
 * The app's signed request a switch is for, in set-active's body: for the log only. Under
 * `oauth_query` the OAuth plugin would take the new session cookie for a sign-in and go on with
 * the request itself, prompt=login dropped.
 */
export const SWITCH_APP_QUERY = "app_query";

type Switch = { previousUserId: string | undefined; clientId: string | undefined };

type RevokeTarget = { kind: "access" | "refresh"; userId: string | null; clientId: string };

/**
 * Read before the endpoints run. A refresh token's person: when a revoked one comes back, the
 * plugin deletes its whole family before an after hook could look. A token about to be revoked:
 * the plugin deletes an opaque access token, and answers 200 when it revoked nothing.
 */
function beforeEndpoints(database: Executor) {
  const refreshOwners = remembered<string>();
  const revokeTargets = remembered<RevokeTarget>();
  const switches = remembered<Switch>();
  return {
    refreshOwners,
    revokeTargets,
    switches,
    /** Who was active before, and the app whose sign-in it is when the query is vouched for. */
    async rememberSwitch(ctx: GenericEndpointContext, request: object, token: string) {
      const cookie = ctx.context.authCookies.sessionToken.name;
      const active = await ctx.getSignedCookie(cookie, ctx.context.secret);
      const session = active ? await ctx.context.internalAdapter.findSession(active) : null;
      const query = text((ctx.body as Record<string, unknown> | undefined)?.[SWITCH_APP_QUERY]);
      const vouched = query ? await verifyOAuthQueryParams(query, ctx.context.secret) : false;
      switches.set(request, token, {
        previousUserId: session?.user.id,
        clientId: vouched ? (new URLSearchParams(query).get("client_id") ?? undefined) : undefined,
      });
    },
    async rememberRefresh(request: object, token: string) {
      const key = storedValue(token);
      const owner = await storedRefreshToken(database, key).catch(() => undefined);
      if (owner) refreshOwners.set(request, key, owner.userId);
    },
    async rememberRevoke(request: object, token: string) {
      const key = storedValue(token);
      const access = await storedAccessToken(database, key).catch(() => undefined);
      if (access && !access.revoked) {
        revokeTargets.set(request, key, {
          kind: "access",
          userId: access.userId,
          clientId: access.clientId,
        });
        return;
      }
      const refresh = await storedRefreshToken(database, key).catch(() => undefined);
      if (refresh && !refresh.revoked) {
        revokeTargets.set(request, key, {
          kind: "refresh",
          userId: refresh.userId,
          clientId: refresh.clientId,
        });
      }
    },
  };
}

type Memory = ReturnType<typeof beforeEndpoints>;

/** The token a revocation names, as the plugin reads it: without an authorization scheme. */
const revokedToken = (body: unknown) => {
  const token = text((body as Record<string, unknown> | undefined)?.token);
  return token ? stripAccessTokenAuthorizationScheme(token) : undefined;
};

function tokenEvent(
  ctx: GenericEndpointContext,
  database: Executor,
  returned: unknown,
  memory: Memory,
) {
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const grant = GRANTS[String(body.grant_type)] ?? "other";
  const request = requestOf(ctx);
  const refusal = refusalCode(returned);
  const userinfo = `${ctx.context.baseURL}/oauth2/userinfo`;

  const refreshToken = grant === "refresh_token" ? text(body.refresh_token) : undefined;
  const refreshOwner = refreshToken
    ? memory.refreshOwners.take(ctx.request, storedValue(refreshToken))
    : undefined;
  if (refusal) {
    if (!RECORDED_REFUSALS.has(refusal)) return undefined;
    return async (): Promise<Pending> => {
      return {
        type: "token_refused",
        userId: refreshOwner,
        clientId: await requestedClientId(ctx),
        resources: strings(body.resource),
        scopes: words(body.scope),
        outcome: refusal,
        detail: grant,
        ...request,
      };
    };
  }

  const answer = (returned ?? {}) as Record<string, unknown>;
  const accessToken = text(answer.access_token);
  if (!accessToken) return undefined;
  const scopes = words(answer.scope);
  const claims = claimsOf(accessToken);
  return async (): Promise<Pending> => {
    if (claims) {
      const clientId = text(claims.client_id) ?? text(claims.azp) ?? (await requestedClientId(ctx));
      const subject = text(claims.sub);
      const act = claims.act as { sub?: unknown } | undefined;
      return {
        type: "token_issued",
        userId: grant === "client_credentials" || subject === clientId ? undefined : subject,
        clientId,
        organizationId: await organizationOfSession(database, text(claims.sid)),
        resources: strings(claims.aud).filter((audience) => audience !== userinfo),
        scopes,
        outcome: "ok",
        detail: grant,
        actorClientId: text(act?.sub),
        ...request,
      };
    }
    const stored = await storedAccessToken(database, storedValue(accessToken));
    return {
      type: "token_issued",
      userId: stored?.userId,
      clientId: stored?.clientId ?? (await requestedClientId(ctx)),
      organizationId: await organizationOfSession(database, stored?.sessionId ?? undefined),
      resources: stored?.resources ?? [],
      scopes,
      outcome: "ok",
      detail: grant,
      ...request,
    };
  };
}

function revokeEvent(
  ctx: GenericEndpointContext,
  database: Executor,
  returned: unknown,
  memory: Memory,
) {
  const token = revokedToken(ctx.body);
  if (!token) return undefined;
  const key = storedValue(token);
  const target = memory.revokeTargets.take(ctx.request, key);
  if (!target || refusalCode(returned)) return undefined;
  const request = requestOf(ctx);
  // Recorded only if the token was usable before and isn't now: the plugin changes it only for
  // the client it belongs to, so nothing else this request says needs believing.
  return async (): Promise<Pending> => {
    if ((await requestedClientId(ctx)) !== target.clientId) return undefined;
    const now =
      target.kind === "access"
        ? await storedAccessToken(database, key)
        : await storedRefreshToken(database, key);
    if (now && !now.revoked) return undefined;
    return {
      type: "token_revoked",
      userId: target.userId,
      clientId: target.clientId,
      outcome: "ok",
      detail: target.kind,
      ...request,
    };
  };
}

function consentEvent(ctx: GenericEndpointContext, _database: Executor, returned: unknown) {
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const userId = ctx.context.session?.user.id;
  // A refused answer may carry a query whose signature didn't hold: nothing in it is vouched for.
  if (!userId || typeof body.accept !== "boolean" || refusalCode(returned)) return undefined;
  const query = new URLSearchParams(text(body.oauth_query) ?? "");
  const event: NewActivityEvent = {
    type: body.accept ? "consent_granted" : "consent_denied",
    userId,
    clientId: query.get("client_id"),
    resources: query.getAll("resource"),
    scopes: body.accept ? words(body.scope ?? query.get("scope")) : words(query.get("scope")),
    outcome: "ok",
    ...requestOf(ctx),
  };
  return () => event;
}

/** The browser made another of its remembered accounts the active one. */
function switchEvent(
  ctx: GenericEndpointContext,
  _database: Executor,
  returned: unknown,
  memory: Memory,
) {
  const token = text((ctx.body as Record<string, unknown> | undefined)?.sessionToken);
  const before = token ? memory.switches.take(ctx.request, token) : undefined;
  if (!before || refusalCode(returned)) return undefined;
  const userId = text((returned as { user?: { id?: unknown } } | undefined)?.user?.id);
  if (!userId || userId === before.previousUserId) return undefined;
  const event: NewActivityEvent = {
    type: "account_switched",
    userId,
    previousUserId: before.previousUserId,
    clientId: before.clientId,
    outcome: "ok",
    ...requestOf(ctx),
  };
  return () => event;
}

function signInFailure(ctx: GenericEndpointContext, database: Executor, returned: unknown) {
  const outcome = refusalCode(returned);
  if (!outcome) return undefined;
  const request = requestOf(ctx);
  const email =
    ctx.path === "/sign-in/email"
      ? text((ctx.body as Record<string, unknown> | undefined)?.email)
      : undefined;
  return async (): Promise<Pending> => ({
    type: "sign_in_failed",
    // The account it was for, when there is one; never the address typed.
    userId: email ? (await getUserSecurityByEmail(database, email))?.id : undefined,
    outcome,
    detail: ctx.path?.split("/").filter(Boolean).join("."),
    ...request,
  });
}

export function activityRecording(database: Executor, log: ActivityLog): BetterAuthPlugin {
  const memory = beforeEndpoints(database);
  const record = (
    event: (
      ctx: GenericEndpointContext,
      database: Executor,
      returned: unknown,
      memory: Memory,
    ) => (() => Pending | Promise<Pending>) | undefined,
  ) =>
    createAuthMiddleware(async (ctx) => {
      const build = event(ctx, database, ctx.context.returned, memory);
      if (build) log.record(build);
    });
  return {
    id: "activity-recording",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/oauth2/token",
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as Record<string, unknown>;
            const token = text(body.refresh_token);
            if (ctx.request && body.grant_type === "refresh_token" && token) {
              await memory.rememberRefresh(ctx.request, token);
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/oauth2/revoke",
          handler: createAuthMiddleware(async (ctx) => {
            const token = revokedToken(ctx.body);
            if (ctx.request && token) await memory.rememberRevoke(ctx.request, token);
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/multi-session/set-active",
          handler: createAuthMiddleware(async (ctx) => {
            const token = text((ctx.body as Record<string, unknown> | undefined)?.sessionToken);
            if (ctx.request && token) await memory.rememberSwitch(ctx, ctx.request, token);
          }),
        },
      ],
      after: [
        { matcher: (ctx) => ctx.path === "/oauth2/token", handler: record(tokenEvent) },
        { matcher: (ctx) => ctx.path === "/oauth2/revoke", handler: record(revokeEvent) },
        { matcher: (ctx) => ctx.path === "/oauth2/consent", handler: record(consentEvent) },
        { matcher: (ctx) => SIGN_IN_PATHS.has(ctx.path ?? ""), handler: record(signInFailure) },
        {
          matcher: (ctx) => ctx.path === "/multi-session/set-active",
          handler: record(switchEvent),
        },
      ],
    },
  };
}

/** Someone deleted their own account (Better Auth's afterDelete, inside /delete-user). */
export function recordAccountDeleted(log: ActivityLog, userId: string): void {
  const ctx = tryGetCurrentAuthEndpointContext() as GenericEndpointContext | undefined;
  const request = ctx ? requestOf(ctx) : {};
  log.record(() => ({ type: "account_deleted", userId, outcome: "ok", ...request }));
}

type SessionRow = {
  id: string;
  userId: string;
  ipAddress?: string | null | undefined;
  userAgent?: string | null | undefined;
  authMethods?: unknown;
  ssoProviderId?: unknown;
};

/**
 * A new session is a sign-in, unless it replaces this browser's own session for the same
 * person (a password change, two-factor turned on). Sessions made without a request (the
 * provisioning script's) aren't anyone signing in.
 */
export function recordSessionCreated(
  log: ActivityLog,
  database: Executor,
  session: SessionRow,
  ctx: GenericEndpointContext | null,
): void {
  if (!ctx?.path) return;
  if (ctx.context.session?.session.userId === session.userId) return;
  const providerId = text(session.ssoProviderId);
  log.record(async () => ({
    type: "sign_in",
    userId: session.userId,
    organizationId: providerId ? await ssoProviderOrganization(database, providerId) : undefined,
    outcome: "ok",
    detail: text(session.authMethods),
    ip: session.ipAddress,
    userAgent: session.userAgent,
  }));
}

export function recordSessionDeleted(
  log: ActivityLog,
  session: SessionRow,
  ctx: GenericEndpointContext | null,
): void {
  if (!ctx?.path || ctx.path === "/get-session") return;
  // A sign-in in a browser that remembers this person's older session ends that one.
  const replacing = ctx.context.newSession?.session;
  const replaced = replacing?.userId === session.userId && replacing.id !== session.id;
  const detail = replaced ? "replaced" : (SIGN_OUT_DETAIL[ctx.path] ?? "ended");
  const request = requestOf(ctx);
  log.record(() => ({
    type: "sign_out",
    userId: session.userId,
    outcome: "ok",
    detail,
    ...request,
  }));
}
