import { getOAuthProviderApi, type OAuthOptions, type Scope } from "@better-auth/oauth-provider";
import {
  activeAdminEmails,
  countClientManagementRequests,
  countPendingManagementRequests,
  createManagementRequest,
  type Executor,
  filedRecently,
  getManagementRequest,
  getUserDetail,
  getUserSecurityByEmail,
  latestAdminAction,
  listClientManagementRequests,
  type ManagementRequest,
  type ManagementRequestAction,
  type UserDetail,
  userStatus,
} from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import * as v from "valibot";
import type { ServerEnv } from "@/shared/config/env";
import {
  MANAGEMENT_PATH,
  MANAGEMENT_REQUESTS_PAGE,
  MANAGEMENT_SCOPE_PREFIX,
  MANAGEMENT_SCOPES,
  managementResource,
} from "@/shared/config/management";
import { type EmailContent, managementRequestTemplate } from "@/shared/email";

// The management API: what a service may ask to have done to people's accounts, with its own
// token, for a product built on this server whose operators manage accounts from their own
// screens. Off unless MANAGEMENT_API=true; then it's an API like any in OAUTH_RESOURCES, at
// <BETTER_AUTH_URL>/api/auth/management, with two scopes. A client gets a token for it only
// when an admin linked the client to it and gave it the scopes (client credentials).
//
// Nothing a service asks for happens by itself: signing out, disabling and enabling are filed
// as requests, answered 202, and done only once an admin approves them on /admin/requests
// (features/user-admin, server/requests.ts). The service asks how its request went at
// /management/requests/<id>. Looking an account up is answered at once: it changes nothing.
//
// Only a service's own token: a person's token, even with the scope, is refused, and the
// scopes and the API can't be asked for by any flow that signs a person in (the before hook).
// Admin accounts are refused too: another admin manages them on the admin pages.

/** How long a request waits for an admin before it expires. */
export const REQUEST_DAYS = 7;

/** How many requests one service may have waiting at a time. */
export const MAX_PENDING_PER_CLIENT = 100;

/** How long a disabled account can be kept out by one request: a year, as the admin pages. */
const LONGEST_DISABLE_SECONDS = 365 * 24 * 60 * 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** After a request's email to the admins, how long the same service's next ones send none. */
export const NOTIFY_QUIET_MINUTES = 5;

/** Dates as the emails write them, in UTC like the admin screens. */
const emailDay = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const emailMoment = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

const UserIdSchema = v.pipe(v.string(), v.uuid("must be a user id"));

const LookupSchema = v.union([
  v.object({ id: UserIdSchema }),
  v.object({ email: v.pipe(v.string(), v.trim(), v.email(), v.maxLength(320)) }),
]);

const UserActionSchema = v.object({ userId: UserIdSchema });

const DisableSchema = v.object({
  userId: UserIdSchema,
  /** When the account opens again (ISO 8601, in the future, within a year); none: until enabled. */
  until: v.optional(v.pipe(v.string(), v.isoTimestamp("must be an ISO 8601 time"))),
  /** Why, for the admins who decide: never shown to the person. */
  reason: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
});

const RequestIdSchema = v.pipe(v.string(), v.uuid("must be a request id"));

/** How many requests one page of the service's list holds. */
export const REQUESTS_PER_PAGE = 50;

const REQUEST_STATUSES = ["pending", "approved", "denied", "expired", "failed"] as const;

const RequestListSchema = v.object({
  status: v.optional(v.picklist(REQUEST_STATUSES, "must be a request status")),
  userId: v.optional(UserIdSchema),
  /** Only requests decided or expired at or after this time (ISO 8601). */
  since: v.optional(v.pipe(v.string(), v.isoTimestamp("must be an ISO 8601 time"))),
  page: v.optional(
    v.pipe(v.string(), v.regex(/^[1-9][0-9]{0,5}$/, "must be a page number"), v.transform(Number)),
    "1",
  ),
});

/** An account as the API shows it: no secrets, no reason the admins wrote. */
export type ManagedUser = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  status: "active" | "disabled" | "unconfirmed";
  /** When a disabled account opens again; null when it's disabled until enabled, or not disabled. */
  disabledUntil: string | null;
  twoFactorEnabled: boolean;
  createdAt: string;
  /** When one of its sessions was last used; null when none is left. */
  lastActiveAt: string | null;
};

/** A request as the service that filed it sees it. */
export type ManagedRequest = {
  id: string;
  action: ManagementRequestAction;
  userId: string;
  status: ManagementRequest["status"];
  /** For a disable: when the account opens again; null is until enabled. */
  until: string | null;
  /** What the deciding admin wrote, if anything. */
  note: string | null;
  /** Why an approved request couldn't be done (a fixed word), when it failed. */
  problem: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
};

function managed(user: UserDetail): ManagedUser {
  const status = userStatus(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    status,
    disabledUntil: status === "disabled" && user.banExpires ? user.banExpires.toISOString() : null,
    twoFactorEnabled: user.twoFactorEnabled ?? false,
    createdAt: user.createdAt.toISOString(),
    lastActiveAt: user.lastActiveAt ? user.lastActiveAt.toISOString() : null,
  };
}

function requestView(request: ManagementRequest): ManagedRequest {
  return {
    id: request.id,
    action: request.action,
    userId: request.targetUserId,
    status: request.status,
    until: request.disableUntil?.toISOString() ?? null,
    note: request.note,
    problem: request.problem,
    createdAt: request.createdAt.toISOString(),
    expiresAt: request.expiresAt.toISOString(),
    decidedAt: request.decidedAt?.toISOString() ?? null,
  };
}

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

function refuse(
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
type EndpointContext = Parameters<typeof getOAuthProviderApi>[0];

/** Space-separated values in a query or form field, which may be repeated. */
function values(field: unknown): string[] {
  const list = Array.isArray(field) ? field : [field];
  return list.flatMap((item) => (typeof item === "string" ? item.split(" ") : []));
}

/** Where a person signs in or an app is registered: no management scope or API there. */
const PERSON_FLOW_PATHS = new Set([
  "/oauth2/authorize",
  "/oauth2/par",
  "/oauth2/consent",
  "/oauth2/register",
]);

export type ManagementDeps = {
  env: Pick<ServerEnv, "betterAuthUrl" | "appName" | "emailLogoUrl">;
  database: Executor;
  /** createAuth's sendEmail: renders and sends after the response. */
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
};

/** The management API's endpoints. Only with MANAGEMENT_API=true; after oauthProvider. */
export function managementApi({ env, database, sendEmail }: ManagementDeps): BetterAuthPlugin {
  const resource = managementResource(env.betterAuthUrl);

  /**
   * Tells every admin who can sign in that a new request waits, unless this service already
   * filed one in the last NOTIFY_QUIET_MINUTES: that email brought them to the requests
   * screen, which lists everything, so a service filing many at once sends one email.
   */
  async function notifyAdmins(filed: ManagementRequest, now: Date): Promise<void> {
    const since = new Date(now.getTime() - NOTIFY_QUIET_MINUTES * MINUTE_MS);
    if (await filedRecently(database, { clientId: filed.clientId, since, exceptId: filed.id })) {
      return;
    }
    const [request, admins, waiting] = await Promise.all([
      getManagementRequest(database, filed.id, now),
      activeAdminEmails(database, now),
      countPendingManagementRequests(database, {}, now),
    ]);
    if (!request) return;
    const who = `${request.targetName.trim() || request.targetEmail} (${request.targetEmail})`;
    const until = request.disableUntil
      ? ` until ${emailMoment.format(request.disableUntil)} UTC`
      : ", until an admin enables it";
    const asked = {
      "user.sign_out": `sign ${who} out everywhere`,
      "user.disable": `disable ${who}${until}`,
      "user.enable": `enable ${who} again`,
    }[request.action];
    for (const admin of admins) {
      sendEmail(
        admin,
        managementRequestTemplate({
          appName: env.appName,
          logoUrl: env.emailLogoUrl,
          service: request.clientName ?? "A service",
          asked,
          reason: request.reason ?? undefined,
          waiting,
          expires: emailDay.format(request.expiresAt),
          requestsUrl: `${env.betterAuthUrl.replace(/\/+$/, "")}${MANAGEMENT_REQUESTS_PAGE}`,
        }),
      );
    }
  }

  /**
   * The management scopes and API in a request for a person's token (authorize, PAR, consent,
   * registration, or any grant but client credentials). The API refuses a person's token
   * anyway; this keeps one from ever being issued, so that check isn't the only guard.
   */
  function asksForManagement(
    path: string,
    query: unknown,
    body: unknown,
  ): "invalid_scope" | "invalid_target" | undefined {
    const q = (query ?? {}) as Record<string, unknown>;
    const b = (body ?? {}) as Record<string, unknown>;
    if (path === "/oauth2/token" && b.grant_type === "client_credentials") return undefined;
    const scopes = [...values(q.scope), ...values(b.scope)];
    if (scopes.some((scope) => scope.startsWith(MANAGEMENT_SCOPE_PREFIX))) return "invalid_scope";
    const targets = [q.resource, b.resource, b.resources, b.audience].flatMap(values);
    return targets.includes(resource) ? "invalid_target" : undefined;
  }

  /**
   * The calling service, from its Bearer token: ours, active, for this API, a service's own
   * (not a person's), from a client that still exists and isn't disabled, with `scope`.
   */
  async function caller(ctx: EndpointContext, scope: string): Promise<{ clientId: string }> {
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
    return { clientId };
  }

  /** The account to act on: it exists, and isn't an admin's. */
  async function target(userId: string): Promise<UserDetail> {
    const user = await getUserDetail(database, userId);
    if (!user) throw refuse("NOT_FOUND", "not_found", "There's no such account.");
    if (user.role === "admin") {
      throw refuse(
        "FORBIDDEN",
        "admin_account",
        "Admin accounts are managed on this server's admin pages.",
      );
    }
    return user;
  }

  function parse<T extends v.GenericSchema>(schema: T, input: unknown): v.InferOutput<T> {
    const result = v.safeParse(schema, input ?? {});
    if (!result.success) {
      const field = v.getDotPath(result.issues[0]) ?? "body";
      throw refuse("BAD_REQUEST", "invalid_request", `${field} ${result.issues[0].message}`);
    }
    return result.output;
  }

  /** Files the request for an admin, or finds the same one waiting. */
  async function file(
    clientId: string,
    request: {
      action: ManagementRequestAction;
      targetUserId: string;
      disableUntil?: Date | undefined;
      reason?: string | undefined;
    },
  ): Promise<{ request: ManagedRequest }> {
    const now = new Date();
    const pending = await countPendingManagementRequests(database, { clientId }, now);
    if (pending >= MAX_PENDING_PER_CLIENT) {
      throw refuse(
        "TOO_MANY_REQUESTS",
        "too_many_pending",
        `This service already has ${MAX_PENDING_PER_CLIENT} requests waiting for an admin.`,
      );
    }
    const { request: filed, created } = await createManagementRequest(
      database,
      { ...request, clientId, expiresAt: new Date(now.getTime() + REQUEST_DAYS * DAY_MS) },
      now,
    );
    if (created) await notifyAdmins(filed, now);
    return { request: requestView(filed) };
  }

  /** 202 Accepted: filed, not done. */
  function accepted<T extends object>(
    ctx: { setStatus: (status: 202) => void; json: (body: T) => unknown },
    body: T,
  ) {
    ctx.setStatus(202);
    return ctx.json(body);
  }

  const json = { method: "POST" as const, metadata: { allowedMediaTypes: ["application/json"] } };

  return {
    id: "management-api",
    hooks: {
      before: [
        {
          matcher: (context) =>
            PERSON_FLOW_PATHS.has(context.path ?? "") || context.path === "/oauth2/token",
          handler: createAuthMiddleware(async (ctx) => {
            const error = asksForManagement(ctx.path, ctx.query, ctx.body);
            if (!error) return;
            throw new APIError("BAD_REQUEST", {
              error,
              error_description:
                "The management API is for services' own tokens (client credentials) only.",
            });
          }),
        },
      ],
    },
    endpoints: {
      managementFindUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users`,
        { method: "GET" },
        async (ctx) => {
          await caller(ctx, MANAGEMENT_SCOPES.read);
          const query = parse(LookupSchema, ctx.query);
          const id =
            "id" in query ? query.id : (await getUserSecurityByEmail(database, query.email))?.id;
          const user = id ? await getUserDetail(database, id) : undefined;
          if (!user) throw refuse("NOT_FOUND", "not_found", "There's no such account.");
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({ user: managed(user) });
        },
      ),

      managementListRequests: createAuthEndpoint(
        `${MANAGEMENT_PATH}/requests`,
        { method: "GET" },
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const query = parse(RequestListSchema, ctx.query);
          const now = new Date();
          const filter = {
            clientId,
            status: query.status,
            targetUserId: query.userId,
            settledSince: query.since ? new Date(query.since) : undefined,
          };
          const total = await countClientManagementRequests(database, filter, now);
          const pageCount = Math.max(1, Math.ceil(total / REQUESTS_PER_PAGE));
          const requests = await listClientManagementRequests(
            database,
            { ...filter, limit: REQUESTS_PER_PAGE, offset: (query.page - 1) * REQUESTS_PER_PAGE },
            now,
          );
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({
            requests: requests.map(requestView),
            page: query.page,
            pageCount,
            total,
          });
        },
      ),

      managementRequestStatus: createAuthEndpoint(
        `${MANAGEMENT_PATH}/requests/:id`,
        { method: "GET" },
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const id = parse(RequestIdSchema, ctx.params.id);
          const request = await getManagementRequest(database, id);
          // Another service's request is as good as none.
          if (!request || request.clientId !== clientId) {
            throw refuse("NOT_FOUND", "not_found", "There's no such request.");
          }
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({ request: requestView(request) });
        },
      ),

      managementSignOutUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users/sign-out`,
        json,
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const { userId } = parse(UserActionSchema, ctx.body);
          await target(userId);
          return accepted(
            ctx,
            await file(clientId, { action: "user.sign_out", targetUserId: userId }),
          );
        },
      ),

      managementDisableUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users/disable`,
        json,
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const input = parse(DisableSchema, ctx.body);
          await target(input.userId);
          const until = input.until ? new Date(input.until) : undefined;
          if (until) {
            const seconds = (until.getTime() - Date.now()) / 1000;
            if (seconds <= 0 || seconds > LONGEST_DISABLE_SECONDS) {
              throw refuse("BAD_REQUEST", "invalid_request", "until must be within the next year.");
            }
          }
          return accepted(
            ctx,
            await file(clientId, {
              action: "user.disable",
              targetUserId: input.userId,
              disableUntil: until,
              reason: input.reason || undefined,
            }),
          );
        },
      ),

      managementEnableUser: createAuthEndpoint(
        `${MANAGEMENT_PATH}/users/enable`,
        json,
        async (ctx) => {
          const { clientId } = await caller(ctx, MANAGEMENT_SCOPES.manage);
          const { userId } = parse(UserActionSchema, ctx.body);
          const user = await target(userId);
          if (userStatus(user) !== "disabled") {
            throw refuse("CONFLICT", "not_disabled", "The account isn't disabled.");
          }
          // A service may only ask to lift a disable that came from a service's request: one
          // an admin made on the admin pages stays until an admin lifts it there.
          const disabled = await latestAdminAction(database, userId, "user.disable");
          if (!disabled?.actorClientId) {
            throw refuse(
              "CONFLICT",
              "disabled_by_admin",
              "An admin disabled this account; only an admin can enable it.",
            );
          }
          return accepted(
            ctx,
            await file(clientId, { action: "user.enable", targetUserId: userId }),
          );
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
